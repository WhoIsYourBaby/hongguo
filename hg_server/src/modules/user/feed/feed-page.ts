import { EC } from '../../../common/constants/error-code.js';
import {
  decodeCursor,
  encodeCursor,
} from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import type { ScoredDrama } from './feed-score.js';

/**
 * `c04-feed` 的游标分页 —— **在内存候选池的有序数组上截取，不是数据库游标**
 * （`c04-feed.md:91-149`）。纯函数，无 IO。
 *
 * ⚠️ 三条不可动摇的语义：
 * 1. 游标只存**上一页最后一项的 id**（列表已按 score 排好序）；
 * 2. **游标只由「池内是否还有剩余」决定**，与首屏 filler 无关；
 * 3. **池耗尽就 `nextCursor: null`**，不做循环推荐（`c04-feed.md:162`）。
 */

/** 游标内部结构（`c04-feed.md:115`）：`{ id: number }`，对外是 base64url 不透明串 */
export interface FeedCursorPayload {
  id: number;
}

/** 编码游标。用共享的 `encodeCursor`（base64url），保证对客户端不透明 */
export function encodeFeedCursor(dramaId: number): string {
  return encodeCursor({ id: dramaId } satisfies FeedCursorPayload);
}

/**
 * 解析游标 → 上一页最后一项的剧 id。
 *
 * - `undefined` / `null` / **空串** → `null`，表示首页
 *   ⚠️ 空串必须当首页：App 首屏的请求模板就是 `?cursor=&limit=`（`feed_home.yaml:64`），
 *   若把空串按格式非法处理，**每一次首屏请求都会白拿一个 20701**。
 * - 其余无法解出「正整数 id」的输入 → 抛 `20701`（`c04-feed.md` 第六节）
 */
export function parseFeedCursor(raw: string | null | undefined): number | null {
  if (raw == null || raw.trim() === '') return null;

  const parsed = decodeCursor(raw.trim());
  const id = parsed?.id;
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
    throw new BizException(EC.FEED_CURSOR_INVALID);
  }
  return id;
}

export interface FeedPage {
  /** 本页条目。首屏可能含池内重复的填充项（filler） */
  items: ScoredDrama[];
  /** `items` 中前 N 项来自池内；`index >= fromPoolCount` 的是 filler */
  fromPoolCount: number;
  /** 下一页游标指向的剧 id；`null` = 没有下一页 */
  nextCursorId: number | null;
}

/**
 * 在候选池上取一页（`c04-feed.md:118-141` 的逐步实现）。
 *
 * @param pool     已按 score 降序排好的候选池（用户维已套用）
 * @param cursorId 上一页最后一项的 id；`null` = 首页
 * @param limit    本页条数，1..100（由 `CursorQueryDto` 夹取）
 */
export function sliceFeedPage(
  pool: readonly ScoredDrama[],
  cursorId: number | null,
  limit: number,
): FeedPage {
  // ① 用 id 定位（id 唯一且稳定；score 会随播放量漂移）。
  //    找不到（候选池已刷新 / 该剧已下架）= 从头开始，宁可重复也不要漏 —— c04-feed.md:121-125
  let startIndex = 0;
  if (cursorId !== null) {
    const index = pool.findIndex((drama) => drama.id === cursorId);
    startIndex = index >= 0 ? index + 1 : 0;
  }

  // ② 尽力从池里取
  const fromPool = pool.slice(startIndex, startIndex + limit);

  // ③ 游标由「池内是否还有剩余」唯一决定 —— 与 filler 无关
  const poolExhausted = startIndex + fromPool.length >= pool.length;
  const nextCursorId =
    fromPool.length === limit && !poolExhausted
      ? fromPool[fromPool.length - 1].id
      : null;

  // ④ filler 只用于首屏美化，且**绝不参与游标**（`c04-feed.md:136-139`）
  const items =
    nextCursorId === null && cursorId === null
      ? padFirstPage(fromPool, limit)
      : fromPool;

  return { items, fromPoolCount: fromPool.length, nextCursorId };
}

/**
 * 首屏填充（`c04-feed.md:199-215`）：内容库还小时，把首屏补足到 `limit` 条，
 * 从池内循环取（会重复），**仅首屏、且不参与游标**。
 *
 * ⚠️ 两处边界：
 * - `fromPool` 为空（内容库一部剧都没有）→ **返回空列表，不造数据**（`c04-feed.md:219`）
 * - 池里**只有 1 部剧**时**不填充**：那只会把同一部剧重复 `limit` 次，
 *   正是 `c04-feed.md:222-228` 明确批评的「伪装成无限流、实则反复推同样的内容」。
 *   5.7 的填充本意是让「几部剧混排」的首屏不稀疏，对单剧池没有意义 ——
 *   此时如实返回这 1 条（`nextCursor` 本来就是 `null`）。
 *   ≥2 部剧时照抄文档的循环填充行为。
 */
export function padFirstPage(
  fromPool: readonly ScoredDrama[],
  limit: number,
): ScoredDrama[] {
  if (fromPool.length === 0 || fromPool.length >= limit) return [...fromPool];
  if (fromPool.length === 1) return [...fromPool];

  const padded = [...fromPool];
  for (let i = 0; padded.length < limit; i++) {
    padded.push(fromPool[i % fromPool.length]);
  }
  return padded;
}
