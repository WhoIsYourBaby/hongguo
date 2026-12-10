import { describe, expect, it } from 'vitest';

import { EC } from '../../../common/constants/error-code.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import {
  encodeFeedCursor,
  padFirstPage,
  parseFeedCursor,
  sliceFeedPage,
} from './feed-page.js';
import type { FeedCandidate, ScoredDrama } from './feed-score.js';

const CANDIDATE: FeedCandidate = {
  id: 0,
  title: '剧',
  cover: 'https://cdn/cover.jpg',
  categoryName: null,
  totalEpisodes: 10,
  freeEpisodeCount: 2,
  finishStatus: 'ONGOING',
  playCount: 0,
  favoriteCount: 0,
  sort: 0,
  publishedAt: null,
  // 首集 id / 简介都与分页无关（只透传），这里给固定值
  firstEpisodeId: null,
  description: null,
};

/** 造一个「已按 score 降序排好」的候选池：id 顺序即排名顺序 */
function poolOf(ids: number[]): ScoredDrama[] {
  return ids.map((id, index) => ({
    ...CANDIDATE,
    id,
    baseScore: ids.length - index,
    score: ids.length - index,
    // 打散要靠它识别「被用户历史降权」的条目（必填；池里恒 0）
    watchedPenalty: 0,
  }));
}

function catchCode(fn: () => unknown): number {
  try {
    fn();
  } catch (error) {
    if (error instanceof BizException) return error.code;
    throw error;
  }
  throw new Error('预期抛 BizException，但没有抛出');
}

describe('游标编解码（base64url 不透明串）', () => {
  it('编码 → 解析 往返一致（不带种子 = 不打散）', () => {
    expect(parseFeedCursor(encodeFeedCursor(40))).toEqual({
      id: 40,
      sessionSeed: null,
    });
    expect(parseFeedCursor(encodeFeedCursor(4485))).toEqual({
      id: 4485,
      sessionSeed: null,
    });
  });

  it('带会话种子的往返一致（§5.10）', () => {
    expect(parseFeedCursor(encodeFeedCursor(40, 123456789))).toEqual({
      id: 40,
      sessionSeed: 123456789,
    });
    // 边界：uint32 两端都合法
    expect(parseFeedCursor(encodeFeedCursor(1, 0))).toEqual({
      id: 1,
      sessionSeed: 0,
    });
    expect(parseFeedCursor(encodeFeedCursor(1, 0xffffffff))).toEqual({
      id: 1,
      sessionSeed: 0xffffffff,
    });
  });

  it('不带种子时编码结果就是**老格式**（与 §二 的示例逐字相同）', () => {
    // 不能写成 {"id":40,"s":null} —— 老客户端与新客户端要能互相读懂
    expect(encodeFeedCursor(40)).toBe('eyJpZCI6NDB9');
  });

  it('与 §二 的示例游标兼容（eyJpZCI6NDB9 → id 40，无种子）', () => {
    expect(parseFeedCursor('eyJpZCI6NDB9')).toEqual({ id: 40, sessionSeed: null });
  });

  it('缺省 / 空串 / 纯空白 → null（首页）', () => {
    // ⚠️ App 首屏模板就是 `?cursor=&limit=`（`feed_home.yaml` 的 `data_model.mutations`），空串不能当 20701
    expect(parseFeedCursor(undefined)).toBeNull();
    expect(parseFeedCursor(null)).toBeNull();
    expect(parseFeedCursor('')).toBeNull();
    expect(parseFeedCursor('   ')).toBeNull();
  });

  it('非 base64 / 非 JSON / 非对象 → 20701', () => {
    expect(catchCode(() => parseFeedCursor('!!!!'))).toBe(
      EC.FEED_CURSOR_INVALID,
    );
    expect(catchCode(() => parseFeedCursor('eyJpZCI6'))).toBe(
      EC.FEED_CURSOR_INVALID,
    );
    expect(catchCode(() => parseFeedCursor(Buffer.from('[1,2]').toString('base64url')))).toBe(
      EC.FEED_CURSOR_INVALID,
    );
    expect(catchCode(() => parseFeedCursor(Buffer.from('null').toString('base64url')))).toBe(
      EC.FEED_CURSOR_INVALID,
    );
  });

  it('id 不是正整数 → 20701（别让客户端构造任意游标）', () => {
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

    expect(catchCode(() => parseFeedCursor(encode({ id: '40' })))).toBe(
      EC.FEED_CURSOR_INVALID,
    );
    expect(catchCode(() => parseFeedCursor(encode({ id: 0 })))).toBe(
      EC.FEED_CURSOR_INVALID,
    );
    expect(catchCode(() => parseFeedCursor(encode({ id: -3 })))).toBe(
      EC.FEED_CURSOR_INVALID,
    );
    expect(catchCode(() => parseFeedCursor(encode({ id: 1.5 })))).toBe(
      EC.FEED_CURSOR_INVALID,
    );
    expect(catchCode(() => parseFeedCursor(encode({ foo: 1 })))).toBe(
      EC.FEED_CURSOR_INVALID,
    );
  });

  it('⚠️ 种子存在但类型 / 范围不合法 → 20701（不宽容成「不打散」，否则坏游标会静默打乱翻页）', () => {
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

    for (const s of [-1, 1.5, '7', 0x1_0000_0000, {}, true]) {
      expect(catchCode(() => parseFeedCursor(encode({ id: 40, s }))), String(s)).toBe(
        EC.FEED_CURSOR_INVALID,
      );
    }
  });

  it('`s` 缺省（老游标）或显式 `null` → sessionSeed 为 null，走不打散', () => {
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

    // ⚠️ 显式 `null` 与「缺省」语义相同（都是「无种子」）：
    //    JSON 里 `NaN` 也会被序列化成 `null`，两者无法区分，索性都按无种子处理。
    for (const payload of [{ id: 40 }, { id: 40, s: null }]) {
      expect(parseFeedCursor(encode(payload))).toEqual({
        id: 40,
        sessionSeed: null,
      });
    }
  });
});

describe('池内截取（不是数据库游标）', () => {
  it('空池 + 首页 → 空列表、无游标（不造数据）', () => {
    const page = sliceFeedPage([], null, 10);
    expect(page.items).toEqual([]);
    expect(page.fromPoolCount).toBe(0);
    expect(page.nextCursorId).toBeNull();
  });

  it('池比 limit 小（3 部剧 + limit=10）→ 首屏循环填充，但 nextCursor 为 null', () => {
    // §5.7 的验收用例
    const pool = poolOf([101, 102, 103]);
    const page = sliceFeedPage(pool, null, 10);

    expect(page.items).toHaveLength(10);
    expect(page.fromPoolCount).toBe(3);
    expect(page.nextCursorId).toBeNull();
    // 填充项取自池内、循环取（前 3 项是池内真实顺序）
    expect(page.items.slice(0, 3).map((d) => d.id)).toEqual([101, 102, 103]);
    expect(new Set(page.items.map((d) => d.id))).toEqual(
      new Set([101, 102, 103]),
    );
  });

  it('池里只有 1 部剧 → 如实返回 1 条，不填充成 limit 条（裁定 A）', () => {
    const page = sliceFeedPage(poolOf([4485]), null, 20);
    expect(page.items.map((d) => d.id)).toEqual([4485]);
    expect(page.fromPoolCount).toBe(1);
    expect(page.nextCursorId).toBeNull();
  });

  it('池恰好等于 limit → 不多给一页（nextCursor 为 null）', () => {
    const page = sliceFeedPage(poolOf([1, 2, 3]), null, 3);
    expect(page.items).toHaveLength(3);
    expect(page.nextCursorId).toBeNull();
  });

  it('池比 limit 多 → 给出下一页游标，且指向本页最后一项', () => {
    const pool = poolOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const page = sliceFeedPage(pool, null, 10);
    expect(page.items.map((d) => d.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(page.nextCursorId).toBe(10);

    const second = sliceFeedPage(pool, page.nextCursorId, 10);
    expect(second.items.map((d) => d.id)).toEqual([11]);
    expect(second.nextCursorId).toBeNull(); // 池耗尽，如实收尾
  });

  it('游标指向池内某一项 → 从它的下一项开始，不重复', () => {
    const pool = poolOf([1, 2, 3, 4, 5]);
    const page = sliceFeedPage(pool, 3, 2);
    expect(page.items.map((d) => d.id)).toEqual([4, 5]);
    expect(page.fromPoolCount).toBe(2);
    expect(page.nextCursorId).toBeNull();
  });

  it('游标在池里找不到（池已刷新 / 该剧下架）→ 从头开始，宁可重复不要漏', () => {
    const pool = poolOf([1, 2, 3]);
    const page = sliceFeedPage(pool, 999, 10);
    expect(page.items.map((d) => d.id)).toEqual([1, 2, 3]);
    expect(page.nextCursorId).toBeNull();
  });

  it('非首屏绝不掺 filler（游标为 null 才是首屏）', () => {
    const pool = poolOf([1, 2, 3]);
    const page = sliceFeedPage(pool, 999, 10); // 游标失效 → 从头，但仍是"翻页请求"
    expect(page.items).toHaveLength(3); // 没有被填充到 10
    expect(page.items.map((d) => d.id)).toEqual([1, 2, 3]);
  });

  it('⚠️ filler 绝不进游标：3 部剧 limit=10 取到游标必然是 null，拿池内最后一项再翻也回不去', () => {
    const pool = poolOf([1, 2, 3]);
    const first = sliceFeedPage(pool, null, 10);
    expect(first.nextCursorId).toBeNull();

    // 就算客户端硬造一个「池内最后一项」的游标，只会得到空页（不循环推荐）
    const second = sliceFeedPage(pool, 3, 10);
    expect(second.items).toEqual([]);
    expect(second.nextCursorId).toBeNull();
  });

  it('连续翻页拼接后不重复、不漏（池 7 部，limit 2）', () => {
    const pool = poolOf([1, 2, 3, 4, 5, 6, 7]);
    const seen: number[] = [];
    let cursor: number | null = null;

    for (let guard = 0; guard < 10; guard++) {
      const page = sliceFeedPage(pool, cursor, 2);
      seen.push(...page.items.map((d) => d.id));
      cursor = page.nextCursorId;
      if (cursor === null) break;
    }

    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe('padFirstPage 边界', () => {
  it('空池 → 原样返回（不造数据）', () => {
    expect(padFirstPage([], 10)).toEqual([]);
  });

  it('单剧池 → 原样返回 1 条', () => {
    expect(padFirstPage(poolOf([4485]), 20)).toHaveLength(1);
  });

  it('≥2 部且少于 limit → 循环填充到 limit', () => {
    const padded = padFirstPage(poolOf([1, 2]), 5);
    expect(padded.map((d) => d.id)).toEqual([1, 2, 1, 2, 1]);
  });

  it('已满或超出 limit → 不改动', () => {
    expect(padFirstPage(poolOf([1, 2, 3]), 3)).toHaveLength(3);
    expect(padFirstPage(poolOf([1, 2, 3]), 2)).toHaveLength(3);
  });
});
