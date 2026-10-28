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

const freeEp = { isFree: true, id: 1, epNo: 1 };
const paidEp = { isFree: false, id: 2, epNo: 2 };
const none = new Set<number>();

/**
 * 会员免费（0 折）—— 变更前的等价形态。
 *
 * 所有既有夹具都显式带 `vipFreeEpisodeCount: 0`（= 关闭）：这是存量剧的默认值，
 * 也是「新增字段不改变旧行为」的回归基线。
 */
const FREE_FOR_VIP = {
  episodePriceCoin: 15,
  vipDiscount: 0,
  vipFreeEpisodeCount: 0,
};
/** 9 折：15 → 13（13.5 截断） */
const NINE = { episodePriceCoin: 15, vipDiscount: 9, vipFreeEpisodeCount: 0 };
/** 10 折：会员无优惠 */
const FULL = { episodePriceCoin: 15, vipDiscount: 10, vipFreeEpisodeCount: 0 };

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
    expect(
      canPlay(null, { isFree: true, id: 99, epNo: 99 }, none, FREE_FOR_VIP, NOW),
    ).toBe(true);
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

describe('canPlay —— VIP 免费窗口（`vipFreeEpisodeCount`）', () => {
  /**
   * 需求实例：`freeEpisodeCount=2, vipFreeEpisodeCount=4, episodePriceCoin=88,
   * vipDiscount=10` → 1-2 免费；3-4 VIP 免费（非 VIP 每集 88）；
   * 5-10 所有人（含 VIP）每集 88。
   */
  const WINDOW = {
    episodePriceCoin: 88,
    vipDiscount: 10,
    vipFreeEpisodeCount: 4,
  };

  const ep = (epNo: number) => ({ isFree: false, id: 100 + epNo, epNo });

  it('窗口内（epNo 3）的 VIP → 放行', () => {
    expect(canPlay({ vipExpireAt: FUTURE }, ep(3), none, WINDOW, NOW)).toBe(true);
  });

  it('窗口边界（epNo 4 = vipFreeEpisodeCount）→ 放行', () => {
    expect(canPlay({ vipExpireAt: FUTURE }, ep(4), none, WINDOW, NOW)).toBe(true);
  });

  it('窗口外一集（epNo 5）的 VIP → 拒绝（10 折，无任何会员优惠）', () => {
    expect(canPlay({ vipExpireAt: FUTURE }, ep(5), none, WINDOW, NOW)).toBe(false);
  });

  it('⚠️ 非会员在窗口内也**不**放行（窗口只对有效 VIP 生效）', () => {
    expect(canPlay(null, ep(3), none, WINDOW, NOW)).toBe(false);
  });

  it('⚠️ VIP 到期后窗口立即失效（只读实时校验，不写解锁记录）', () => {
    expect(canPlay({ vipExpireAt: PAST }, ep(3), none, WINDOW, NOW)).toBe(false);
  });

  it('⚠️ `vipFreeEpisodeCount = 0` = 关闭：10 折时 VIP 在 epNo 1 也不放行', () => {
    const OFF = { episodePriceCoin: 88, vipDiscount: 10, vipFreeEpisodeCount: 0 };
    expect(canPlay({ vipExpireAt: FUTURE }, ep(1), none, OFF, NOW)).toBe(false);
  });

  it('窗口内 + 已解锁 → 放行（已解锁优先，但结果一致）', () => {
    expect(
      canPlay({ vipExpireAt: FUTURE }, ep(3), new Set([103]), WINDOW, NOW),
    ).toBe(true);
  });

  it('窗口外的集买过 → 仍放行（金币解锁不受窗口影响）', () => {
    expect(
      canPlay({ vipExpireAt: FUTURE }, ep(9), new Set([109]), WINDOW, NOW),
    ).toBe(true);
  });

  it('窗口内 + 折后价也为 0（0 折）→ 放行（两条规则都命中）', () => {
    const BOTH = { episodePriceCoin: 88, vipDiscount: 0, vipFreeEpisodeCount: 4 };
    expect(canPlay({ vipExpireAt: FUTURE }, ep(3), none, BOTH, NOW)).toBe(true);
  });

  it('免费集优先于窗口：isFree 集即便 epNo 超出窗口也放行', () => {
    const freeOutOfWindow = { isFree: true, id: 9, epNo: 9 };
    expect(
      canPlay(null, freeOutOfWindow, none, WINDOW, NOW),
    ).toBe(true);
  });

  it('⚠️ 旧行为回归：`vipFreeEpisodeCount = 0` 时 VIP 在 epNo 1（未解锁、非免费）仍被拒', () => {
    const LEGACY = { episodePriceCoin: 15, vipDiscount: 10, vipFreeEpisodeCount: 0 };
    expect(canPlay({ vipExpireAt: FUTURE }, ep(1), none, LEGACY, NOW)).toBe(false);
  });
});

describe('vipCoinPrice', () => {
  it('⚠️ 向下取整：15 × 9 折 = 13.5 → 13', () => {
    expect(
      vipCoinPrice({ episodePriceCoin: 15, vipDiscount: 9, vipFreeEpisodeCount: 0 }),
    ).toBe(13);
  });

  it('38 × 9 折 = 34.2 → 34', () => {
    expect(
      vipCoinPrice({ episodePriceCoin: 38, vipDiscount: 9, vipFreeEpisodeCount: 0 }),
    ).toBe(34);
  });

  it('10 折 = 原价', () => {
    expect(
      vipCoinPrice({
        episodePriceCoin: 15,
        vipDiscount: 10,
        vipFreeEpisodeCount: 0,
      }),
    ).toBe(15);
  });

  it('0 折 = 0（会员免费）', () => {
    expect(
      vipCoinPrice({
        episodePriceCoin: 15,
        vipDiscount: 0,
        vipFreeEpisodeCount: 0,
      }),
    ).toBe(0);
  });

  it('折后不足 1 金币也归 0：8 × 1 折 = 0.8 → 0', () => {
    expect(
      vipCoinPrice({ episodePriceCoin: 8, vipDiscount: 1, vipFreeEpisodeCount: 0 }),
    ).toBe(0);
  });

  it('⚠️ 窗口不影响折后单价（窗口是「哪几集能看」，不是「每集多少钱」）', () => {
    expect(
      vipCoinPrice({ episodePriceCoin: 88, vipDiscount: 10, vipFreeEpisodeCount: 4 }),
    ).toBe(88);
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
