import { describe, expect, it, vi } from 'vitest';

import { SensitiveWordService } from './sensitive-word.service.js';

type Level = 'REPLACE' | 'BLOCK';

function makeService(rows: Array<{ word: string; level: Level }>) {
  const findMany = vi.fn(async () => rows);
  return new SensitiveWordService({ sensitiveWord: { findMany } } as never);
}

/**
 * 评论和昵称都要过这个服务，它放行一条违规内容就是线上事故。
 *
 * ⚠️ 这里守的是一个**真实的绕过路径**（`filter()` 曾经是单趟就地替换）：
 *    REPLACE 词若是 BLOCK 词的子串，先命中的 REPLACE 会把文本改掉，
 *    后面的 BLOCK 就再也匹配不上 —— 含 BLOCK 词的评论被正常发布。
 */
describe('SensitiveWordService.filter', () => {
  it('命中 BLOCK → blocked，且原样返回文本', async () => {
    const svc = makeService([{ word: '赌博', level: 'BLOCK' }]);
    const r = await svc.filter('一起来赌博吧');
    expect(r.blocked).toBe(true);
    expect(r.text).toBe('一起来赌博吧'); // 不替换，由调用方整条拒绝
  });

  it('命中 REPLACE → 替换为等长 *', async () => {
    const svc = makeService([{ word: '微信', level: 'REPLACE' }]);
    const r = await svc.filter('加我微信聊');
    expect(r.blocked).toBe(false);
    expect(r.text).toBe('加我**聊');
  });

  it('无命中 → 原样返回', async () => {
    const svc = makeService([{ word: '赌博', level: 'BLOCK' }]);
    const r = await svc.filter('今天天气不错');
    expect(r).toEqual({ text: '今天天气不错', blocked: false });
  });

  /**
   * ⚠️ **回归断言**：REPLACE 词是 BLOCK 词的子串时，BLOCK 必须仍然生效。
   *
   * `findMany` 没有 `orderBy`，词序由数据库决定 —— 所以这个 bug 是
   * 「取决于入库顺序」的偶发放行，靠人工测试极难发现。
   */
  it('REPLACE 词是 BLOCK 词的子串时，BLOCK 仍然拦得住', async () => {
    // 两种顺序都要过 —— bug 只在「REPLACE 在前」时出现
    for (const rows of [
      [
        { word: '微信', level: 'REPLACE' as Level },
        { word: '加微信', level: 'BLOCK' as Level },
      ],
      [
        { word: '加微信', level: 'BLOCK' as Level },
        { word: '微信', level: 'REPLACE' as Level },
      ],
    ]) {
      const r = await makeService(rows).filter('加微信');
      expect(r.blocked, `词序 ${rows.map((x) => x.level).join(',')}`).toBe(true);
    }
  });

  it('多个 REPLACE 词都能替换', async () => {
    const svc = makeService([
      { word: '微信', level: 'REPLACE' },
      { word: '电话', level: 'REPLACE' },
    ]);
    expect((await svc.filter('微信和电话')).text).toBe('**和**');
  });

  it('BLOCK 命中时不做部分替换（整条拒绝，不产出半成品）', async () => {
    const svc = makeService([
      { word: '广告', level: 'REPLACE' },
      { word: '赌博', level: 'BLOCK' },
    ]);
    const r = await svc.filter('广告和赌博');
    expect(r.blocked).toBe(true);
    expect(r.text).toBe('广告和赌博');
  });
});

describe('SensitiveWordService.isBlocked', () => {
  /**
   * ⚠️ 两个方法必须对同一输入给出一致答案。
   *    不一致就是绕过路径：搜索接口拦了、发评论接口放行。
   */
  it('与 filter().blocked 对同一输入结论一致', async () => {
    const rows: Array<{ word: string; level: Level }> = [
      { word: '微信', level: 'REPLACE' },
      { word: '加微信', level: 'BLOCK' },
    ];
    const svc = makeService(rows);

    for (const text of ['加微信', '微信', '正常内容', '']) {
      const { blocked } = await svc.filter(text);
      expect(await svc.isBlocked(text), `输入「${text}」`).toBe(blocked);
    }
  });

  it('REPLACE 词不算 blocked', async () => {
    const svc = makeService([{ word: '微信', level: 'REPLACE' }]);
    expect(await svc.isBlocked('加我微信')).toBe(false);
  });
});

describe('SensitiveWordService 缓存', () => {
  it('多次调用只查一次库', async () => {
    const findMany = vi.fn(async () => [{ word: 'a', level: 'BLOCK' as Level }]);
    const svc = new SensitiveWordService({ sensitiveWord: { findMany } } as never);

    await svc.filter('a');
    await svc.isBlocked('a');
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  /**
   * ⚠️ 与 `SysConfigService` 同一个坑：`invalidate()` 若走 `ensureFresh()`
   *    的 single-flight，会 join 一个「写词库之前」启动的在途刷新，
   *    把旧词库写回内存 —— 运营删掉的违规词还生效 60 秒。
   */
  it('invalidate 后立即生效，且不 join 在途刷新', async () => {
    const findMany = vi.fn(async () => [{ word: '旧词', level: 'BLOCK' as Level }]);
    const svc = new SensitiveWordService({ sensitiveWord: { findMany } } as never);

    expect(await svc.isBlocked('旧词')).toBe(true);

    findMany.mockResolvedValue([{ word: '新词', level: 'BLOCK' as Level }]);
    await svc.invalidate();

    expect(await svc.isBlocked('旧词')).toBe(false);
    expect(await svc.isBlocked('新词')).toBe(true);
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('刷新失败不抛（写词库的接口不该因此报错），且下次读取会重试', async () => {
    const findMany = vi.fn(async () => {
      throw new Error('数据库不可用');
    });
    const svc = new SensitiveWordService({ sensitiveWord: { findMany } } as never);

    // 写已提交，缓存预热失败不能报成业务失败
    await expect(svc.invalidate()).resolves.toBeUndefined();

    // loadedAt 已置 0 → 下次读取会重试（而不是一直吃空词库）
    await expect(svc.isBlocked('任意')).rejects.toThrow();
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
