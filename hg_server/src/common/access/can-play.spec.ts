import { describe, expect, it } from 'vitest';

import { canPlay, isVip } from './can-play.js';

const NOW = new Date('2026-09-28T12:00:00Z');
const FUTURE = new Date('2026-10-28T12:00:00Z');
const PAST = new Date('2026-08-28T12:00:00Z');

const freeEp = { isFree: true, id: 1 };
const paidEp = { isFree: false, id: 2 };
const none = new Set<number>();

describe('canPlay', () => {
  it('免费集放行，即使未登录', () => {
    expect(canPlay(null, freeEp, none, NOW)).toBe(true);
  });

  it('未登录看付费集 → 拒绝', () => {
    expect(canPlay(null, paidEp, none, NOW)).toBe(false);
  });

  it('VIP 有效期内看付费集 → 放行', () => {
    expect(canPlay({ vipExpireAt: FUTURE }, paidEp, none, NOW)).toBe(true);
  });

  it('VIP 到期后看付费集 → 拒绝（判定是实时的，不看历史）', () => {
    expect(canPlay({ vipExpireAt: PAST }, paidEp, none, NOW)).toBe(false);
  });

  it('从未开通 VIP（null）→ 拒绝', () => {
    expect(canPlay({ vipExpireAt: null }, paidEp, none, NOW)).toBe(false);
  });

  it('已用金币解锁 → 放行', () => {
    expect(canPlay(null, paidEp, new Set([2]), NOW)).toBe(true);
  });

  it('金币解锁不受 VIP 到期影响（永久有效）', () => {
    const expiredVip = { vipExpireAt: PAST };
    expect(canPlay(expiredVip, paidEp, new Set([2]), NOW)).toBe(true);
  });

  it('免费集优先于一切 —— 免费集即便未登录也放行', () => {
    expect(canPlay(null, { isFree: true, id: 99 }, none, NOW)).toBe(true);
  });

  it('解锁的是别的集 → 不放行', () => {
    expect(canPlay(null, paidEp, new Set([999]), NOW)).toBe(false);
  });
});

describe('isVip', () => {
  it('未登录不是 VIP', () => {
    expect(isVip(null, NOW)).toBe(false);
  });

  it('到期时间正好等于当前时刻 → 已过期', () => {
    expect(isVip({ vipExpireAt: NOW }, NOW)).toBe(false);
  });

  it('到期时间晚于当前时刻 → 有效', () => {
    expect(isVip({ vipExpireAt: FUTURE }, NOW)).toBe(true);
  });
});
