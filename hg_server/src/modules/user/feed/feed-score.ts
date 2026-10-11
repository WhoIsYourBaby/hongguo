import type { FinishStatus } from '../../../generated/prisma/enums.js';

/**
 * `c04-feed` 的规则打分 —— **纯函数，无 IO、不注入任何依赖**。
 *
 * ⚠️ **公式与权重照抄 `docs/c04-feed.md` §5.1，不要自创推荐算法**
 *    （`hg_app/docs/09-agent-team-plan.md` 第七节红线）。文档原文：
 *
 * ```
 * score = w1 × 播放量归一化
 *       + w2 × 收藏率(收藏/播放)
 *       + w3 × 新鲜度衰减
 *       - w4 × 已看过惩罚
 *       + w5 × 人工加权(sort 字段)
 * ```
 *
 * 文档未写死、由本模块补的三处口径（都只做「把该项收敛到 [0,1]」，
 * 不改变公式形态；若产品要调，改这里一处即可）：
 *
 * 1. **播放量归一化** = `playCount / 池内最大 playCount`（池内最大值为 0 → 全 0）
 * 2. **收藏率** = `favoriteCount / playCount`，播放为 0 记 0（避免除零），上限截到 1
 *    （favoriteCount > playCount 的脏数据不应让这一项盖过其余四项）
 * 3. **人工加权** = `sort / 池内最大 sort`（`PUT /admin/content/dramas/:id/sort`
 *    是公式里唯一的人工项，见 `s00-common.md` 3.4）
 */

/** `c04-feed.md` §5.1 的建议权重起点 —— **照抄，不要改数** */
export const FEED_WEIGHTS = {
  w1: 0.3, // 播放量归一化
  w2: 0.2, // 收藏率
  w3: 0.2, // 新鲜度衰减
  w4: 0.25, // 已看过惩罚
  w5: 0.05, // 人工加权（sort）
} as const;

/** `c04-feed.md` §5.1 的 30 天半衰期 */
export const FRESHNESS_HALF_LIFE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const FRESHNESS_HALF_LIFE_MS = FRESHNESS_HALF_LIFE_DAYS * DAY_MS;

/** 候选池容量：`c04-feed.md` §5.6 「构建候选池 Top 500」 */
export const FEED_POOL_SIZE = 500;

/** 候选池刷新周期：`c04-feed.md` §5.6 「定时任务(5min)」 */
export const FEED_POOL_TTL_MS = 5 * 60 * 1000;

/** 看完判据：`c04-feed.md` §5.5 「progress/duration > 0.9」→ 强降权 */
export const FINISHED_PROGRESS_RATIO = 0.9;

/**
 * 「已看过惩罚」这一项的取值（公式里的 `- w4 × 已看过惩罚`）。
 *
 * 文档只说了强弱两档、没给数：看完的 → 强降权，看了一部分的 → 轻降权
 * （`c04-feed.md` §5.5）。这里取 `1` 与 `0.4` —— 乘上 `w4=0.25`
 * 后分别扣 0.25 / 0.1，与其余四项（各自 ≤ 0.3 / 0.2 / 0.2 / 0.05）同量级，
 * **不会把已看过的剧直接挤出候选池**（降权不排除，`c04-feed.md` §5.5）。
 */
export const WATCHED_FINISHED_PENALTY = 1;
export const WATCHED_PARTIAL_PENALTY = 0.4;

/** 候选剧（`drama` 表里参与打分的列 + 分类名 + 首集 id） */
export interface FeedCandidate {
  id: number;
  title: string;
  cover: string;
  categoryName: string | null;
  totalEpisodes: number;
  freeEpisodeCount: number;
  finishStatus: FinishStatus;
  playCount: number;
  favoriteCount: number;
  sort: number;
  publishedAt: Date | null;
  /**
   * 「无观看记录时从第 1 集起播」所需的集 id。
   *
   * ⚠️ **在候选池构建时一次取到**（`buildPool()` 的嵌套 select；口径与 c03 详情
   *    完全一致：`shelfStatus = ONLINE` + `epNo` 升序取第一条），
   *    **绝不在响应阶段逐条 join** —— 池是「启动预构建 + 5 分钟缓存」，
   *    所以每屏请求的额外查询数是 **0**。
   *
   * 该剧当前没有 `ONLINE` 的集 → `null`（`null` 不等于「剧不可见」，只是暂时取不到可播的集）。
   */
  firstEpisodeId: number | null;
  /**
   * 剧简介 —— 与 `drama` 行上的其它标量列**在同一批里读出来**
   * （`buildPool()` 的 `select` 多取一列），**查询数不变**。
   *
   * 存在的理由：首页信息区按规格（`feed_home.yaml` 的 `page_structure.info_panel`）必须显示
   * 「简介摘要（可展开）」；若 App 为此单独打一次 c03 详情，
   * 就把 `firstEpisodeId` 换来的「零额外查询」收益吃掉了。
   *
   * ⚠️ 只加 `description`，**不加 tags** —— 规格没要求标签（`:83` 逐字列出的
   *    内容是剧名/简介/集号/连载状态/续播提示/详情入口）。
   */
  description: string | null;
}

/** 用户在某部剧上的观看进度（`play_history` 每 (user, drama) 唯一一行） */
export interface FeedWatchState {
  episodeId: number;
  progressMs: number;
  durationMs: number;
}

export interface ScoredDrama extends FeedCandidate {
  /**
   * 候选池分数：**只含与用户无关的四项**（w1/w2/w3/w5）。
   *
   * ⚠️ 为什么池里不含 `- w4 × 已看过惩罚`：它是**按用户**算的，
   *    而候选池是**全局共享**的一份缓存（`c04-feed.md` §5.6：
   *    「用户请求 → 从候选池取 → 内存中做已看去重 + 分页」）。
   *    把用户维的惩罚写进共享池，会让 A 用户的历史影响 B 用户的排序。
   */
  baseScore: number;
  /** 用户维分数 = `baseScore - w4 × 已看过惩罚`；由 {@link rankForUser} 填 */
  score: number;
  /**
   * 当前用户在这部剧上的降权量（`w4 × watchedPenalty`）；**候选池里恒为 `0`**。
   *
   * ⚠️ 存在的理由：会话打散（`feed-shuffle.ts`）要能识别「这条被用户历史降过权」，
   *    好让它在**层内沉底**。否则打散会把一部**已看完**的剧随机排到首屏第 1 条 ——
   *    与 §5.5「降权不排除」+ §七「已看完的剧排在明显靠后的位置」直接冲突
   *    （w4=0.25 的惩罚只改**层级归属**，层内次序被 hash 完全随机化）。
   *
   * ⚠️ 用显式字段而不是比较 `score < baseScore`：不依赖浮点、也不靠隐式约定。
   *    **必填**：它只有两个生产点（`buildCandidatePool` 恒写 `0`、`rankForUser` 写实际降权），
   *    手搓 `ScoredDrama` 的单测显式给出；将来新增生产点忘写会**编译报错**，
   *    而不是被 `?? 0` 静默当成「没降权」。
   */
  watchedPenalty: number;
}

export interface ScoreContext {
  maxPlayCount: number;
  maxSort: number;
  now: Date;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1 ? 1 : n;
}

/** 播放量归一化：除以池内最大值 */
export function normalizePlayCount(
  playCount: number,
  maxPlayCount: number,
): number {
  if (maxPlayCount <= 0 || playCount <= 0) return 0;
  return clamp01(playCount / maxPlayCount);
}

/** 收藏率 = 收藏 / 播放（播放为 0 记 0，避免除零） */
export function favoriteRate(
  drama: Pick<FeedCandidate, 'playCount' | 'favoriteCount'>,
): number {
  if (drama.playCount <= 0 || drama.favoriteCount <= 0) return 0;
  return clamp01(drama.favoriteCount / drama.playCount);
}

/**
 * 新鲜度衰减：`exp(-(now - publishedAt) / 30天)`（`c04-feed.md` §5.1）。
 *
 * `publishedAt` 为 null（从未上线过）→ 0：**没有上线时间就不给新鲜度加成**，
 * 拿 `now` 兜底会让它反而拿到满分，那是反的。
 * 处于未来时间（时钟漂移 / 预排期）→ 按「刚上线」记 1，不产生 >1 的项。
 */
export function freshness(publishedAt: Date | null, now: Date): number {
  if (!publishedAt) return 0;
  const age = now.getTime() - publishedAt.getTime();
  if (age <= 0) return 1;
  return Math.exp(-age / FRESHNESS_HALF_LIFE_MS);
}

/** 人工加权：`sort` 归一化到 [0,1] */
export function manualBoost(sort: number, maxSort: number): number {
  if (maxSort <= 0 || sort <= 0) return 0;
  return clamp01(sort / maxSort);
}

/**
 * 已看过惩罚。
 * - 无历史 → 0
 * - `durationMs` 为 0（进度不可判）→ 按「看了一部分」轻降权，而不是当看完
 * - `progress/duration > 0.9` → 强降权
 * - 其余有历史 → 轻降权
 */
export function watchedPenalty(
  watch: FeedWatchState | null | undefined,
): number {
  if (!watch) return 0;
  const ratio = watch.durationMs > 0 ? watch.progressMs / watch.durationMs : 0;
  return ratio > FINISHED_PROGRESS_RATIO
    ? WATCHED_FINISHED_PENALTY
    : WATCHED_PARTIAL_PENALTY;
}

/** 单部剧的候选池分数（不含用户维的 w4 项） */
export function scoreCandidate(
  drama: FeedCandidate,
  ctx: ScoreContext,
): number {
  return (
    FEED_WEIGHTS.w1 *
      normalizePlayCount(drama.playCount, ctx.maxPlayCount) +
    FEED_WEIGHTS.w2 * favoriteRate(drama) +
    FEED_WEIGHTS.w3 * freshness(drama.publishedAt, ctx.now) +
    FEED_WEIGHTS.w5 * manualBoost(drama.sort, ctx.maxSort)
  );
}

/**
 * 排序：分数降序；同分按 `id` 降序。
 *
 * 同分的兜底顺序是**为了确定性**（游标翻页期间池不刷新时必须可复现），
 * 不表达任何产品偏好。
 */
export function compareScored(a: ScoredDrama, b: ScoredDrama): number {
  return b.score - a.score || b.id - a.id;
}

/** 构建候选池：全量打分 → 降序 → 截 Top {@link FEED_POOL_SIZE} */
export function buildCandidatePool(
  candidates: FeedCandidate[],
  now: Date,
): ScoredDrama[] {
  const ctx: ScoreContext = {
    maxPlayCount: candidates.reduce((m, c) => Math.max(m, c.playCount), 0),
    maxSort: candidates.reduce((m, c) => Math.max(m, c.sort), 0),
    now,
  };

  return candidates
    .map((candidate) => {
      const baseScore = scoreCandidate(candidate, ctx);
      // 池里没有「用户」这个概念 → 降权量恒为 0（用户维惩罚在 `rankForUser` 里才套）
      return { ...candidate, baseScore, score: baseScore, watchedPenalty: 0 };
    })
    .sort(compareScored)
    .slice(0, FEED_POOL_SIZE);
}

/**
 * 在池上套用**当前用户**的已看过惩罚，得到本次请求的排序。
 *
 * 只减不排他 —— 看完的剧也仍在池里，只是明显靠后（`c04-feed.md` §5.5）。
 *
 * ⚠️ 同时把降权量写进 {@link ScoredDrama.watchedPenalty}：会话打散要靠它把
 *    「看过」的条目在**层内沉底**，否则打散会把已看完的剧随机推到首屏第 1 条。
 */
export function rankForUser(
  pool: readonly ScoredDrama[],
  watchByDrama: ReadonlyMap<number, FeedWatchState>,
): ScoredDrama[] {
  return pool
    .map((drama) => {
      const penalty =
        FEED_WEIGHTS.w4 * watchedPenalty(watchByDrama.get(drama.id));
      return {
        ...drama,
        watchedPenalty: penalty,
        score: drama.baseScore - penalty,
      };
    })
    .sort(compareScored);
}
