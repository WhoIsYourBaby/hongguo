import { describe, expect, it } from 'vitest';

import {
  canPlay,
  coinPriceForUser,
  isVip,
  vipCoinPrice,
} from './can-play.js';

const NOW = new Date('2026-09-28T12:00:00Z');
const FUTURE = new Date('2026-10-28T12:00:00Z');
const PAST = new Date('2026-08-28T12:00:00Z');

const freeEp = { isFree: true, id: 1 };
const paidEp = { isFree: false, id: 2 };
const none = new Set<number>();

/** 会员免费（0 折）—— 变更前的等价形态 */
const FREE_FOR_VIP = { episodePriceCoin: 15, vipDiscount: 0 };
/** 9 折：15 → 13（13.5 截断） */
const NINE = { episodePriceCoin: 15, vipDiscount: 9 };
/** 10 折：会员无优惠 */
const FULL = { episodePriceCoin: 15, vipDiscount: 10 };

describe('canPlay', () => {
  it('免费集放行，即使未登录', () => {
    expect(canPlay(null, freeEp, none, FREE_FOR_VIP, NOW)).toBe(true);
  });

  it('未登录看付费集 → 拒绝', () => {
    expect(canPlay(null, paidEp, none, FREE_FOR_VIP, NOW)).toBe(false);
  });

  it('VIP 有效期内看付费集 → 放行', () => {
    expect(canPlay({ vipExpireAt: FUTURE }, paidEp, none, FREE_FOR_VIP, NOW)).toBe(
      true,
    );
  });

  it('VIP 到期后看付费集 → 拒绝（判定是实时的，不看历史）', () => {
    expect(canPlay({ vipExpireAt: PAST }, paidEp, none, FREE_FOR_VIP, NOW)).toBe(
      false,
    );
  });

  it('从未开通 VIP（null）→ 拒绝', () => {
    expect(canPlay({ vipExpireAt: null }, paidEp, none, FREE_FOR_VIP, NOW)).toBe(
      false,
    );
  });

  it('已用金币解锁 → 放行', () => {
    expect(canPlay(null, paidEp, new Set([2]), FREE_FOR_VIP, NOW)).toBe(true);
  });

  it('金币解锁不受 VIP 到期影响（永久有效）', () => {
    const expiredVip = { vipExpireAt: PAST };
    expect(canPlay(expiredVip, paidEp, new Set([2]), FREE_FOR_VIP, NOW)).toBe(true);
  });

  it('免费集优先于一切 —— 免费集即便未登录也放行', () => {
    expect(canPlay(null, { isFree: true, id: 99 }, none, FREE_FOR_VIP, NOW)).toBe(
      true,
    );
  });

  it('解锁的是别的集 → 不放行', () => {
    expect(canPlay(null, paidEp, new Set([999]), FREE_FOR_VIP, NOW)).toBe(false);
  });

  it('VIP + 0 折（折后价为 0）→ 放行', () => {
    expect(canPlay({ vipExpireAt: FUTURE }, paidEp, none, FREE_FOR_VIP, NOW)).toBe(
      true,
    );
  });

  it('⚠️ VIP + 9 折（折后价 13 > 0）→ **不放行**，必须自己用金币买', () => {
    expect(canPlay({ vipExpireAt: FUTURE }, paidEp, none, NINE, NOW)).toBe(false);
  });

  it('⚠️ VIP + 10 折（无优惠）→ 不放行', () => {
    expect(canPlay({ vipExpireAt: FUTURE }, paidEp, none, FULL, NOW)).toBe(false);
  });

  it('非会员永远不放行付费集（0 折也一样）', () => {
    expect(canPlay(null, paidEp, none, FREE_FOR_VIP, NOW)).toBe(false);
  });

  it('会员 + 已解锁 → 放行（折后价 > 0 时买过的集永久有效）', () => {
    expect(canPlay({ vipExpireAt: FUTURE }, paidEp, new Set([2]), NINE, NOW)).toBe(
      true,
    );
  });
});

describe('vipCoinPrice', () => {
  it('⚠️ 向下取整：15 × 9 折 = 13.5 → 13', () => {
    expect(vipCoinPrice({ episodePriceCoin: 15, vipDiscount: 9 })).toBe(13);
  });

  it('38 × 9 折 = 34.2 → 34', () => {
    expect(vipCoinPrice({ episodePriceCoin: 38, vipDiscount: 9 })).toBe(34);
  });

  it('10 折 = 原价', () => {
    expect(vipCoinPrice({ episodePriceCoin: 15, vipDiscount: 10 })).toBe(15);
  });

  it('0 折 = 0（会员免费）', () => {
    expect(vipCoinPrice({ episodePriceCoin: 15, vipDiscount: 0 })).toBe(0);
  });

  it('折后不足 1 金币也归 0：8 × 1 折 = 0.8 → 0', () => {
    expect(vipCoinPrice({ episodePriceCoin: 8, vipDiscount: 1 })).toBe(0);
  });
});

describe('coinPriceForUser', () => {
  it('非会员恒为原价（折扣与他们无关）', () => {
    expect(coinPriceForUser(NINE, false)).toBe(15);
  });

  it('会员按折后价', () => {
    expect(coinPriceForUser(NINE, true)).toBe(13);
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
