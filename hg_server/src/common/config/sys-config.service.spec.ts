import { describe, expect, it, vi } from 'vitest';

import { SysConfigService } from './sys-config.service.js';

/**
 * 造一个可控的 PrismaService 替身。
 *
 * `resolve` 让测试自己决定每次 `findMany` 什么时候返回、返回什么 ——
 * 缓存击穿测试需要「多个请求同时卡在查询上」这个状态。
 */
function makeService(rows: Array<{ key: string; value: string }> = []) {
  const findMany = vi.fn(async () => rows);
  const prisma = { sysConfig: { findMany } } as never;
  return { service: new SysConfigService(prisma), findMany };
}

describe('SysConfigService 缓存', () => {
  it('首次读取会查库，后续命中缓存', async () => {
    const { service, findMany } = makeService([
      { key: 'register_enabled', value: 'false' },
    ]);

    expect(await service.get('register_enabled')).toBe(false);
    expect(await service.get('register_enabled')).toBe(false);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('库里的值非法时回退到 schema 默认值', async () => {
    const { service } = makeService([{ key: 'register_enabled', value: '不是布尔' }]);
    // 默认值是 true —— 值脏了也不能让注册功能整个瘫掉
    expect(await service.get('register_enabled')).toBe(true);
  });

  it('库里缺 key 时返回 schema 默认值', async () => {
    const { service } = makeService([]);
    expect(await service.get('register_enabled')).toBe(true);
  });

  it('getMany 批量读取只查一次库', async () => {
    const { service, findMany } = makeService([]);
    const many = await service.getMany(['register_enabled']);
    expect(Object.keys(many)).toEqual(['register_enabled']);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('invalidate 后重新查库，改动立即生效', async () => {
    const { service, findMany } = makeService([{ key: 'register_enabled', value: 'true' }]);
    expect(await service.get('register_enabled')).toBe(true);

    findMany.mockResolvedValue([{ key: 'register_enabled', value: 'false' }]);
    await service.invalidate();
    expect(await service.get('register_enabled')).toBe(false);
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  /**
   * TTL 兜底：即使某处写完配置忘了调 `invalidate()`，最迟 5 分钟也会生效。
   *
   * ⚠️ 它守的是「TTL 到期必须刷新」。**不守**「TTL 被调成 0」——
   *    那属于常量的取值问题，需要单独断言 `FALLBACK_TTL_MS > 0`。
   */
  it('超过兜底 TTL 后自动刷新', async () => {
    const { service, findMany } = makeService([{ key: 'register_enabled', value: 'true' }]);
    expect(await service.get('register_enabled')).toBe(true);
    expect(findMany).toHaveBeenCalledTimes(1);

    // 5 分钟 TTL 的边界：刚到期还不用刷
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValue(Date.now() + 4 * 60 * 1000);
    await service.get('register_enabled');
    expect(findMany).toHaveBeenCalledTimes(1);

    nowSpy.mockReturnValue(Date.now() + 6 * 60 * 1000);
    await service.get('register_enabled');
    expect(findMany).toHaveBeenCalledTimes(2);
    nowSpy.mockRestore();
  });

  /**
   * ⚠️ **缓存击穿（惊群）**：TTL 到期的瞬间，并发请求会同时发现缓存过期。
   *
   * 没有 single-flight 的话，100 个并发请求 = 100 次全表查询，
   * 而 TTL 到期是**周期性**发生的 —— 每次到期都是一次小规模雪崩。
   */
  it('并发读取共享同一次刷新（single-flight）', async () => {
    let release: (rows: Array<{ key: string; value: string }>) => void = () => {};
    const gate = new Promise<Array<{ key: string; value: string }>>((r) => {
      release = r;
    });

    const findMany = vi.fn(() => gate);
    const service = new SysConfigService({ sysConfig: { findMany } } as never);

    // 50 个并发请求，全部卡在未完成的 findMany 上
    const all = Promise.all(
      Array.from({ length: 50 }, () => service.get('register_enabled')),
    );
    release([{ key: 'register_enabled', value: 'false' }]);
    await all;

    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('刷新失败时 in-flight 被清掉，下次还能重试', async () => {
    const findMany = vi.fn(async () => {
      throw new Error('数据库不可用');
    });
    const service = new SysConfigService({ sysConfig: { findMany } } as never);

    // 第一次失败要把 inflight 清空，否则后续所有请求都会 join 到一个
    // 永远 reject 的 Promise 上，缓存再也刷不出来
    await expect(service.get('register_enabled')).rejects.toThrow();
    await expect(service.get('register_enabled')).rejects.toThrow();
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
