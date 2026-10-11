import type { ScoredDrama } from './feed-score.js';

/**
 * `c04-feed` 的**会话打散** —— 纯函数，无 IO、不注入任何依赖。
 * 口径与理由见 `docs/c04-feed.md` §5.10（那是事实来源，本文件是它的实现）。
 *
 * ## 它解决什么
 *
 * 推荐流原先没有**任何**随机项：打分只看变化极慢的库列、排序 `score desc, id desc` 是全序、
 * 首页恒取 `pool.slice(0, limit)` —— 所以**每次启动拿到的都是同一份「全站分数榜前 N 名」**。
 * 这与剧集数量、用户数量无关（规模无关的确定性），加内容只会把尾巴拉长。
 *
 * ## 它怎么做
 *
 * **打分公式与权重一个字不改**（`w1..w5` 照旧，见 `feed-score.ts`）。
 * 只在「已按用户分排好序的池」与「分页切片」之间插入一层打散：
 *
 * ```
 * rankForUser(pool, watch)  →  按用户分降序
 *   ↓
 * spreadBySession(ranked, sessionSeed)   ← 本文件
 *   ↓
 * sliceFeedPage(...)  →  游标分页（不变）
 * ```
 *
 * ⚠️ **窗口外不动**：只有前 {@link FEED_SHUFFLE_WINDOW} 名参与打散，之后保持分数序 ——
 *    深翻（第 7 屏起）仍是有质量的确定性顺序，「连翻 5 页无重复」的验收不受影响。
 *
 * ⚠️ **随机性挂在「会话」上，不是「请求」上**：同一个 seed 必须给出同一个序列，
 *    否则翻页会重复 / 漏项。每次请求都换 seed 是**错的**。
 */

/** 参与打散的窗口：前 60 名（约 6 屏 @ `limit=10`） */
export const FEED_SHUFFLE_WINDOW = 60;

/**
 * 层大小：窗口内每 20 名一层（A/B/C），**层内**打散、**层序不变**。
 *
 * 于是「首屏（`limit=10`）恒来自原 Top 20」是一条**可断言**的性质 ——
 * 任何 seed 都不会把长尾剧推上首屏，质量下限可控。
 *
 * 若产品认为首条价值极高，把这个数调小即可（例如 5 → 首屏只在原 Top 5 内洗牌）；
 * 调到 ≥ 窗口大小则退化为「整个窗口均匀洗牌」。
 */
export const FEED_SHUFFLE_TIER = 20;

/** `seed` 的合法上限（uint32）。入参与游标都夹取 / 校验到这个范围 */
export const MAX_FEED_SEED = 0xffff_ffff;

/**
 * 稳定哈希键：**只依赖 `(seed, id)`**，与列表成员无关。
 *
 * ⚠️ 这正是它优于「Fisher–Yates 整段洗牌」的原因：F-Y 的置换依赖**整个列表的下标**，
 *    候选池每 5 分钟刷新时增删一部剧，会把其余剧**全部重排** → 翻页重复率上升；
 *    而 `hash(seed, id)` 只依赖 `(seed, id)`，**留在同一层里的成员相对次序不变**。
 *
 * ⚠️ 但**层边界会动**：一层的**成员**由「该剧在序列里的下标」决定，所以新剧插进窗口中间时，
 *    边界上的条目会**换层**（甚至被挤出窗口、落回分数序）。这不是缺陷，是「分层」的固有代价 ——
 *    翻页遇到这种情况按 §5.4 的老规矩处理：**宁可重复不可漏**。
 *    多实例部署时判定也一致（F-Y 依赖各实例自己的列表快照）。
 *
 * 算法是 murmur3 的 finalizer（雪崩好、纯整数运算、无浮点误差）。
 *
 * ⚠️ **它一旦上线就是线上顺序的一部分**：改这个函数等于给**全体用户**换一次流。
 *    `feed-shuffle.spec.ts` 钉死了它的具体输出值，改算法必须先改文档。
 */
export function hash32(seed: number, id: number): number {
  let h = ((seed >>> 0) ^ Math.imul(id, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * 会话打散。
 *
 * @param ranked      {@link import('./feed-score.js').rankForUser} 的输出（已按用户分降序）
 * @param sessionSeed 会话种子；**`null` = 不打散**（兼容锚点，见下）
 * @returns           打散后的序列（**不修改入参**）
 *
 * ⚠️ **`null` 必须原样返回「不打散」的顺序**，而不是套一个默认种子 ——
 *    这是加 `seed` 之前的线上行为，也是回滚开关：出问题只需让 service 传 `null`，无需回滚发版。
 *
 * ⚠️ **被用户历史降过权的条目在层内沉底**（`watchedPenalty > 0`，即「看过」）：
 *    `w4` 惩罚只改**层级归属**，层内次序会被 hash 完全随机化，于是一部**已看完**的剧
 *    只要降权后仍落在原 Top 20，就有约 1/20 的会话被排到**首屏第 1 条** ——
 *    与 §5.5「降权不排除」+ §七「已看完的剧排在明显靠后的位置」冲突。
 *    沉底之后：打散只在「这个用户没看过的那批」之间发生（用户要的多样性不受损），
 *    而看过的条目在本层内退到末尾（`limit=10` 时层 A 的末位在第 11-20 位 → 不在首屏）。
 */
export function spreadBySession(
  ranked: readonly ScoredDrama[],
  sessionSeed: number | null,
): readonly ScoredDrama[] {
  // 兼容锚点：缺省 seed 时与加这个参数之前**逐项一致**
  if (sessionSeed === null) return ranked;

  const head = ranked.slice(0, FEED_SHUFFLE_WINDOW);
  const tail = ranked.slice(FEED_SHUFFLE_WINDOW); // 窗口外：保持分数序

  const shuffled: ScoredDrama[] = [];
  for (let start = 0; start < head.length; start += FEED_SHUFFLE_TIER) {
    // `slice` 已是一份拷贝，`sort` 原地排序不影响入参
    const tier = head.slice(start, start + FEED_SHUFFLE_TIER);
    tier.sort(
      (a, b) =>
        demotedRank(a) - demotedRank(b) ||
        hash32(sessionSeed, a.id) - hash32(sessionSeed, b.id) ||
        a.id - b.id,
    );
    shuffled.push(...tier);
  }
  shuffled.push(...tail); // 层序：A 层整体在 B 层之前

  return shuffled;
}

/** `0` = 未被用户历史降权；`1` = 降过权（看过）→ 层内沉底 */
function demotedRank(drama: ScoredDrama): number {
  return (drama.watchedPenalty ?? 0) > 0 ? 1 : 0;
}
