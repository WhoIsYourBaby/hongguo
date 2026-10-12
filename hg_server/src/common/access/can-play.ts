/**
 * 付费闸门判定 —— **纯函数，不是 Service**。
 *
 * 被 `c03-content`（详情页锁图标）、`c05-play`（播放闸门）、`c07-trade`（金币解锁）
 * 共用。做成纯函数而非 Service，是为了让各模块互不依赖、各自查自己需要的表。
 *
 * ⚠️ 判定顺序不能调换：isFree → 已解锁 → 会员（**仅当折后价为 0**）。
 * ⚠️ 会员判定**只读不写** —— 折后价为 0 的会员放行时绝不写 `episode_unlock`；
 *    折后价 > 0 的会员与普通用户一样走 c07 的金币解锁（那时才写 `COIN` 记录）。
 */

/** 剧级定价上下文（整剧统一，不是逐集） */
export interface DramaPricing {
  /** 单集原价（金币），即 `drama.episode_price_coin` */
  episodePriceCoin: number;
  /** 会员折扣（折，0–10）：0 = 会员免费，10 = 会员全额 */
  vipDiscount: number;
}

/**
 * 会员实付单价 = `floor(原价 × 折扣 / 10)`。
 *
 * ⚠️ 金币**不接受小数**：15 × 9 / 10 = 13.5 **向下取整成 13**，不是四舍五入。
 *    `0` 折与「折后不足 1 金币」（如 8 × 1 折 = 0.8）都归 0 ⇒ 会员免费。
 */
export function vipCoinPrice(pricing: DramaPricing): number {
  return Math.floor((pricing.episodePriceCoin * pricing.vipDiscount) / 10);
}

/** 当前用户在该剧的实付单价：非会员恒为原价；会员按折扣向下取整 */
export function coinPriceForUser(
  pricing: DramaPricing,
  userIsVip: boolean,
): number {
  return userIsVip ? vipCoinPrice(pricing) : pricing.episodePriceCoin;
}

export function canPlay(
  user: { vipExpireAt: Date | null } | null,
  episode: { isFree: boolean; id: number },
  unlockedEpisodeIds: Set<number>,
  pricing: DramaPricing,
  now: Date = new Date(),
): boolean {
  if (episode.isFree) return true;
  if (unlockedEpisodeIds.has(episode.id)) return true;
  // 会员只在「折后价为 0」时免费；折后价 > 0 时**不放行**，由 c07 按折后价扣币
  if (isVip(user, now) && vipCoinPrice(pricing) === 0) return true;
  return false;
}

/** VIP 是否在有效期内。与 canPlay 里的判定保持一致 */
export function isVip(
  user: { vipExpireAt: Date | null } | null,
  now: Date = new Date(),
): boolean {
  return !!user?.vipExpireAt && user.vipExpireAt > now;
}
