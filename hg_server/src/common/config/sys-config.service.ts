import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service.js';
import {
  coerceConfig,
  type ConfigKey,
  type ConfigValue,
} from './config-schema.js';

/** 兜底过期：即使某处忘了调 `invalidate()`，最多这么久也会生效 */
const FALLBACK_TTL_MS = 5 * 60 * 1000;

/**
 * `sys_config` 的读取与缓存。
 *
 * **双保险缓存策略**：写操作后立即 `invalidate()` + 兜底 TTL 过期。
 * 即使调用方漏了 `invalidate`，最多 5 分钟也会生效。
 *
 * 转型与边界校验全部交给 `config-schema.ts` —— 本服务只负责缓存。
 */
@Injectable()
export class SysConfigService implements OnModuleInit {
  private readonly logger = new Logger(SysConfigService.name);
  private cache = new Map<string, string>();
  private loadedAt = 0;
  /**
   * 在途的刷新 Promise —— **防缓存击穿**。
   *
   * TTL 到期瞬间会有大量并发请求同时发现缓存过期，没有这个的话
   * 每个请求都会各查一次全表。全项目 16 个模块都会照抄这个模式。
   */
  private inflight: Promise<void> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.reload();
    } catch (e) {
      // 启动时数据库不可用不该让进程起不来 —— TTL 到点会自动重试
      this.logger.warn('初始化系统配置缓存失败，将在首次读取时重试', e as Error);
    }
  }

  /** 读取单项。库里缺 key 或值非法时返回 schema 里的默认值 */
  async get<K extends ConfigKey>(key: K): Promise<ConfigValue<K>> {
    await this.ensureFresh();
    return coerceConfig(key, this.cache.get(key));
  }

  /** 批量读取，避免多次 await */
  async getMany<K extends ConfigKey>(
    keys: readonly K[],
  ): Promise<{ [P in K]: ConfigValue<P> }> {
    await this.ensureFresh();
    const out = {} as { [P in K]: ConfigValue<P> };
    for (const k of keys) {
      out[k] = coerceConfig(k, this.cache.get(k));
    }
    return out;
  }

  /**
   * 写操作后必须调用，否则最多 5 分钟才生效。
   *
   * ⚠️ **这里绝不能再走 `ensureFresh()` 的 single-flight**。
   *
   * `invalidate()` 的语义是「库里已经改完了，把缓存对齐到改完之后」。
   * 但 `ensureFresh()` 会 join 一个**在写之前就启动**的在途刷新 ——
   * 那个查询读到的可能是写之前的旧值，于是「失效」反而把旧值又写回缓存，
   * 并且要再等一个完整 TTL 才纠正。b08 的验收标准是「改配置 5 秒内生效」，
   * 这条路径会让它偶发失败，且只在并发时才复现。
   *
   * 所以：**显式 invalidate 一律自己发起一次全新查询**，不 join 别人的。
   */
  async invalidate(): Promise<void> {
    this.loadedAt = 0;
    try {
      await this.reload();
    } catch (e) {
      // ⚠️ **不要往外抛** —— 调用方是「写配置」的接口，而写**已经提交了**。
      //    抛出去会让运营看到 90002 以为没保存成功，实际上保存成功、
      //    只是缓存没预热。`loadedAt` 已置 0，下一次读取会自动重试。
      this.logger.warn('刷新配置缓存失败，将在下次读取时重试', e as Error);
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
    const rows = await this.prisma.sysConfig.findMany({
      select: { key: true, value: true },
    });
    this.cache = new Map(rows.map((r) => [r.key, r.value]));
    this.loadedAt = Date.now();
  }
}
