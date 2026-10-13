import { describe, expect, it } from 'vitest';

import {
  SHANGHAI_OFFSET_MS,
  addDays,
  nextDayKey,
  shanghaiDayKey,
  shanghaiDayStart,
  shanghaiDayStartOfKey,
  shanghaiDayWindow,
  toDayKey,
} from './stats-time.js';

/**
 * 看板时区工具的边界用例。
 *
 * ⚠️ 这一组用例的存在理由是**验收标准**（`b08-system.md` §七）：
 * 「时区为 Asia/Shanghai，**早上 8 点前**查『今日新增』结果正确」。
 * 用 UTC / 进程本地时区判「今天」，早上 8 点前会整体算到前一天，
 * 而且没有任何报错 —— 只能靠这里的固定断言钉住。
 */
describe('stats-time · 上海日历日', () => {
  it('上海时间 07:00（UTC 前一天的 23:00）仍算「今天」', () => {
    // 2026-10-13 07:00 +08:00 === 2026-10-12T23:00:00Z
    const at = new Date('2026-10-13T07:00:00+08:00');
    expect(at.toISOString()).toBe('2026-10-12T23:00:00.000Z');
    expect(shanghaiDayKey(at)).toBe('2026-10-13');
  });

  it('上海时间 00:30（UTC 前一天 16:30）算「今天」，不是前一天', () => {
    const at = new Date('2026-10-13T00:30:00+08:00');
    expect(at.toISOString()).toBe('2026-10-12T16:30:00.000Z');
    expect(shanghaiDayKey(at)).toBe('2026-10-13');
  });

  it('上海时间 23:59:59 仍算今天，次日 00:00 才翻篇', () => {
    expect(shanghaiDayKey(new Date('2026-10-13T23:59:59.999+08:00'))).toBe(
      '2026-10-13',
    );
    expect(shanghaiDayKey(new Date('2026-10-14T00:00:00.000+08:00'))).toBe(
      '2026-10-14',
    );
  });

  it('UTC 与上海相差固定的 8 小时', () => {
    expect(SHANGHAI_OFFSET_MS).toBe(8 * 60 * 60 * 1000);
  });
});

describe('stats-time · 日界（UTC 瞬间）', () => {
  it('上海 2026-10-13 的日界是 2026-10-12T16:00Z', () => {
    expect(shanghaiDayStartOfKey('2026-10-13').toISOString()).toBe(
      '2026-10-12T16:00:00.000Z',
    );
  });

  it('任意瞬间取日界，结果一致', () => {
    const a = shanghaiDayStart(new Date('2026-10-13T00:00:00+08:00'));
    const b = shanghaiDayStart(new Date('2026-10-13T23:59:59+08:00'));
    expect(a.toISOString()).toBe(b.toISOString());
  });

  it('非法日期键直接抛，不做静默兜底', () => {
    expect(() => shanghaiDayStartOfKey('2026/10/13')).toThrow('非法日期键');
    expect(() => shanghaiDayStartOfKey('today')).toThrow('非法日期键');
  });

  it('跨月 / 跨年的下一天', () => {
    expect(nextDayKey('2026-10-31')).toBe('2026-11-01');
    expect(nextDayKey('2026-12-31')).toBe('2027-01-01');
    expect(
      shanghaiDayKey(addDays(shanghaiDayStartOfKey('2026-02-28'), 1)),
    ).toBe('2026-03-01');
  });
});

describe('stats-time · 窗口', () => {
  const now = new Date('2026-10-13T15:37:00+08:00');

  it('days=1 只有今天', () => {
    const { start, end, keys } = shanghaiDayWindow(1, now);
    expect(keys).toEqual(['2026-10-13']);
    expect(start.toISOString()).toBe('2026-10-12T16:00:00.000Z');
    // 右端点是**明天 00:00（不含）**，不是今天 23:59:59.999
    expect(end.toISOString()).toBe('2026-10-13T16:00:00.000Z');
  });

  it('days=30 首日在 30 天前、末日是今天，且严格升序', () => {
    const { keys } = shanghaiDayWindow(30, now);
    expect(keys).toHaveLength(30);
    expect(keys[29]).toBe('2026-10-13');
    expect(keys[0]).toBe('2026-09-14');
    expect([...keys].sort()).toEqual(keys);
  });

  it('窗口是半开区间：[start, end) 恰好覆盖 days 个上海日', () => {
    const { start, end } = shanghaiDayWindow(7, now);
    expect(end.getTime() - start.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

describe('stats-time · toDayKey', () => {
  it('字符串：截前 10 位并可识别', () => {
    expect(toDayKey('2026-09-14')).toBe('2026-09-14');
    expect(toDayKey('2026-09-14 00:00:00')).toBe('2026-09-14');
  });

  it('Date（驱动可能回这种）：取 UTC 日期部分', () => {
    expect(toDayKey(new Date('2026-09-14T00:00:00.000Z'))).toBe('2026-09-14');
  });

  it('认不出来返回 null —— 调用方据此跳过，而不是塞一个脏键进桶', () => {
    // 分桶补零靠键相等，脏键只会凭空多出一个不在窗口内的点
    expect(toDayKey('Mon Sep 14 2026')).toBeNull();
    expect(toDayKey(null)).toBeNull();
    expect(toDayKey(123)).toBeNull();
  });
});
