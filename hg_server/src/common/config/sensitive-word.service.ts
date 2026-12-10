import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service.js';

/** 兜底过期：词库变更后即使忘了 invalidate，最多 60 秒也会生效 */
const FALLBACK_TTL_MS = 60 * 1000;

interface Word {
  word: string;
  level: 'REPLACE' | 'BLOCK';
}

export interface FilterResult {
  /** 处理后的文本（REPLACE 级命中已替换为 *） */
  text: string;
  /** 是否命中 BLOCK 级词 —— 为 true 时调用方应拒绝本次提交 */
  blocked: boolean;
}

/**
 * 敏感词过滤。被 `c06-interaction`（评论）与 `c02-account`（昵称）共用。
 *
 * 词库加载进内存，**不要每条评论查一次库**。
 * 词库量级在几千以内时，`includes` 足够；上万再考虑 Aho-Corasick。
 *
 * **双保险**：`b07-interaction` 增删词后立即 `invalidate()`，
 * 同时保留 60 秒兜底过期。
 */
@Injectable()
export class SensitiveWordService implements OnModuleInit {
  private readonly logger = new Logger(SensitiveWordService.name);
  private words: Word[] = [];
  private loadedAt = 0;
  /**
   * 在途的刷新 Promise —— **防缓存击穿**。
   *
   * 这个服务尤其需要：TTL 只有 60 秒，而**每条评论都要过一遍过滤**，
   * 到期瞬间的并发量远高于配置服务。没有 single-flight 就是
   * 「每秒几十次全表查询」。
   */
  private inflight: Promise<void> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.reload();
    } catch (e) {
      this.logger.warn('初始化敏感词缓存失败，将在首次过滤时重试', e as Error);
    }
  }

  /**
   * 过滤文本。
   *
   * - 命中 `BLOCK` 级 → `blocked: true`，调用方应抛业务错误
   * - 命中 `REPLACE` 级 → 替换为等长 `*`
   *
   * ⚠️ **BLOCK 必须在替换之前、对「原始文本」判定，两趟走**。
   *
   * 单趟就地替换的写法有一个真实的绕过：REPLACE 词若是 BLOCK 词的子串，
   * 先命中的 REPLACE 会把文本改掉，后面的 BLOCK 就再也匹配不上。
   *
   *   词库：`微信`(REPLACE)、`加微信`(BLOCK)（`findMany` 无 orderBy，顺序由库定）
   *   输入：`加微信`
   *   → 先替换成 `加**` → `includes('加微信')` 为 false → **放行**
   *
   * 结果是含 BLOCK 词的评论被正常发布，而且 `filter()` 与 `isBlocked()`
   * 对同一输入给出**相反**的答案。两趟走同时也让这两个方法天然一致。
   */
  async filter(text: string): Promise<FilterResult> {
    await this.ensureFresh();

    // ① 先对原文判 BLOCK —— 此时文本未被任何替换污染
    for (const { word, level } of this.words) {
      if (level === 'BLOCK' && text.includes(word)) {
        return { text, blocked: true };
      }
    }

    // ② 再对原文做 REPLACE。同样基于原文匹配，避免替换结果影响后续判断
    let result = text;
    for (const { word, level } of this.words) {
      if (level !== 'REPLACE' || !text.includes(word)) continue;
      result = result.split(word).join('*'.repeat(word.length));
    }
    return { text: result, blocked: false };
  }

  /**
   * 只判断是否命中 BLOCK 级，不做替换。用于搜索关键词这类不需要改写的场景。
   *
   * ⚠️ 必须与 `filter().blocked` 对同一输入给出**相同**答案 ——
   * 否则「搜索被拦、评论放行」这类不一致会成为绕过路径。
   * `sensitive-word.service.spec.ts` 有一条断言守着两个方法的一致性。
   */
  async isBlocked(text: string): Promise<boolean> {
    await this.ensureFresh();
    return this.words.some((w) => w.level === 'BLOCK' && text.includes(w.word));
  }

  /**
   * 词库增删后由 `b07-interaction` 调用。
   *
   * ⚠️ **不能走 `ensureFresh()` 的 single-flight** —— 它会 join 一个在
   * 「写词库之前」就启动的在途刷新，把旧词库又写回内存。运营删掉一个违规词
   * 却发现它还生效 60 秒，是最容易被投诉的那类 bug。
   * 显式失效必须自己发起一次全新查询，见 `sys-config.service.ts` 的同名说明。
   */
  async invalidate(): Promise<void> {
    this.loadedAt = 0;
    try {
      await this.reload();
    } catch (e) {
      // ⚠️ **不要往外抛** —— 调用方是「写词库」的接口，而写**已经提交了**。
      //    抛出去会让运营看到 90002 以为没保存成功，实际上保存成功、
      //    只是缓存没预热。`loadedAt` 已置 0，下一次读取会自动重试。
      this.logger.warn('刷新词库缓存失败，将在下次读取时重试', e as Error);
    }
  }

  private async ensureFresh(): Promise<void> {
    if (Date.now() - this.loadedAt <= FALLBACK_TTL_MS) return;

    // single-flight：并发请求共享同一次刷新
    this.inflight ??= this.reload().finally(() => {
      this.inflight = null;
    });
    await this.inflight;
  }

  private async reload(): Promise<void> {
    const rows = await this.prisma.sensitiveWord.findMany({
      select: { word: true, level: true },
    });
    this.words = rows as Word[];
    this.loadedAt = Date.now();
  }
}
