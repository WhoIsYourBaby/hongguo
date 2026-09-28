/**
 * 付费闸门判定 —— **纯函数，不是 Service**。
 *
 * 被 `c03-content`（详情页锁图标）与 `c05-play`（播放闸门）共用。
 * 做成纯函数而非 Service，是为了让两个模块互不依赖、各自查自己需要的表。
 *
 * ⚠️ 判定顺序不能调换：isFree → VIP → 金币解锁。
 *    结果一样，但顺序固定便于日后加调试日志。
 *
 * ⚠️ VIP 判定**只读不写** —— 绝不能因为用户是 VIP 就往 `episode_unlock`
 *    写一条记录，否则会员到期后这些集会变成「永久已解锁」。
 */
export function canPlay(
  user: { vipExpireAt: Date | null } | null,
  episode: { isFree: boolean; id: number },
  unlockedEpisodeIds: Set<number>,
  now: Date = new Date(),
): boolean {
  if (episode.isFree) return true;
  if (user?.vipExpireAt && user.vipExpireAt > now) return true;
  if (unlockedEpisodeIds.has(episode.id)) return true;
  return false;
}

/** VIP 是否在有效期内。与 canPlay 里的判定保持一致 */
export function isVip(
  user: { vipExpireAt: Date | null } | null,
  now: Date = new Date(),
): boolean {
  return !!user?.vipExpireAt && user.vipExpireAt > now;
}
