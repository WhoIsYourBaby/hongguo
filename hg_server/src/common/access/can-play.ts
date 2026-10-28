/**
 * 付费闸门判定 —— **纯函数，不是 Service**。
 *
 * 被 `c03-content`（详情页锁图标）、`c05-play`（播放闸门）、`c07-trade`（金币解锁）
 * 共用。做成纯函数而非 Service，是为了让各模块互不依赖、各自查自己需要的表。
 *
 * ⚠️ 判定顺序不能调换：isFree → 已解锁 → **会员且在 VIP 免费窗口内**
 *    （`epNo <= vipFreeEpisodeCount`） → 会员（**仅当折后价为 0**）。
 *    顺序是契约冻结的（`docs/superpowers/plans/2026-10-28-vip-free-episodes-field.md` §1）：
 *    VIP 窗口是「会员福利」的**更具体**规则，排在「折后价为 0」之前 ——
 *    前者由 `epNo` 决定、后者由整剧折扣决定，先判具体规则让语义不依赖
 *    折扣取值的巧合（`vipDiscount = 0` 时两条都放行，但只有前者解释了「为什么是这一集」）。
 *    两者任一命中结果都是「会员可看、不写解锁记录」；而 `vipFreeEpisodeCount = 0`
 *    时窗口恒为空，整体逐字回落到旧行为。
 *
 * ⚠️ 会员判定**只读不写** —— 折后价为 0、或在 VIP 免费窗口内放行时，
 *    绝不写 `episode_unlock`；折后价 > 0 且不在窗口内的会员与普通用户一样
 *    走 c07 的金币解锁（那时才写 `COIN` 记录）。
 */

/** 剧级定价上下文（整剧统一，不是逐集） */
export interface DramaPricing {
  /** 单集原价（金币），即 `drama.episode_price_coin` */
  episodePriceCoin: number;
  /** 会员折扣（折，0–10）：0 = 会员免费，10 = 会员全额 */
  vipDiscount: number;
  /**
   * VIP 免费截止集数，即 `drama.vip_free_episode_count`。
   *
   * `0` = **关闭**该功能（存量剧默认 0，行为与加字段前逐字一致）；
   * 有效 VIP 且 `episode.epNo <= 本值` 的付费集可看，**不写** `episode_unlock`。
   */
  vipFreeEpisodeCount: number;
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

/**
 * 当前用户能否播放这一集。
 *
 * `epNo` 是**必填**参数（不给默认值兜底）：VIP 免费窗口的判定离不开集号，
 * 漏传在编译期就会报错，不会被静默当成「不在窗口内」。
 */
export function canPlay(
  user: { vipExpireAt: Date | null } | null,
  episode: { isFree: boolean; id: number; epNo: number },
  unlockedEpisodeIds: Set<number>,
  pricing: DramaPricing,
  now: Date = new Date(),
): boolean {
  if (episode.isFree) return true;
  if (unlockedEpisodeIds.has(episode.id)) return true;
  // ③ 会员 + VIP 免费窗口：`vipFreeEpisodeCount = 0` 时窗口为空（关闭），
  //    逐字回落到旧行为。只读判定，不写 `episode_unlock`。
  if (
    isVip(user, now) &&
    pricing.vipFreeEpisodeCount > 0 &&
    episode.epNo <= pricing.vipFreeEpisodeCount
  ) {
    return true;
  }
  // ④ 会员只在「折后价为 0」时免费；折后价 > 0 时**不放行**，由 c07 按折后价扣币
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
