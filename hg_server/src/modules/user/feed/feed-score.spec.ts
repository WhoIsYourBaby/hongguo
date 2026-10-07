import { describe, expect, it } from 'vitest';

import {
  buildCandidatePool,
  compareScored,
  favoriteRate,
  FEED_POOL_SIZE,
  FEED_WEIGHTS,
  FINISHED_PROGRESS_RATIO,
  FRESHNESS_HALF_LIFE_DAYS,
  freshness,
  manualBoost,
  normalizePlayCount,
  rankForUser,
  scoreCandidate,
  WATCHED_FINISHED_PENALTY,
  WATCHED_PARTIAL_PENALTY,
  watchedPenalty,
  type FeedCandidate,
  type FeedWatchState,
  type ScoredDrama,
} from './feed-score.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-10-05T00:00:00.000Z');

function candidate(overrides: Partial<FeedCandidate> = {}): FeedCandidate {
  return {
    id: 1,
    title: '剧',
    cover: 'https://cdn/cover.jpg',
    categoryName: '逆袭',
    totalEpisodes: 10,
    freeEpisodeCount: 2,
    finishStatus: 'ONGOING',
    playCount: 0,
    favoriteCount: 0,
    sort: 0,
    publishedAt: NOW,
    // 首集 id 只透传、**不参与打分**（池构建时取到，见 `FeedCandidate.firstEpisodeId`）
    firstEpisodeId: 101,
    firstEpisodeLikeCount: 0,
    firstEpisodeCommentCount: 0,
    description: '剧简介',
    ...overrides,
  };
}

function scored(overrides: Partial<ScoredDrama> = {}): ScoredDrama {
  return {
    ...candidate(),
    baseScore: 0,
    score: 0,
    ...overrides,
  };
}

describe('c04-feed 打分权重（照抄 docs/c04-feed.md:59-69，不得自创）', () => {
  it('w1..w5 与文档建议起点逐字一致', () => {
    expect(FEED_WEIGHTS).toEqual({
      w1: 0.3,
      w2: 0.2,
      w3: 0.2,
      w4: 0.25,
      w5: 0.05,
    });
  });

  it('新鲜度衰减常量是 30 天', () => {
    expect(FRESHNESS_HALF_LIFE_DAYS).toBe(30);
  });

  it('看完判据是 progress/duration > 0.9', () => {
    expect(FINISHED_PROGRESS_RATIO).toBe(0.9);
  });
});

describe('打分各项归一化', () => {
  it('播放量归一化 = playCount / 池内最大值，并夹到 [0,1]', () => {
    expect(normalizePlayCount(50, 200)).toBe(0.25);
    expect(normalizePlayCount(200, 200)).toBe(1);
    expect(normalizePlayCount(999, 200)).toBe(1);
  });

  it('池内最大播放量为 0（或负）时全部记 0，不产生除零', () => {
    expect(normalizePlayCount(0, 0)).toBe(0);
    expect(normalizePlayCount(10, 0)).toBe(0);
    expect(normalizePlayCount(-1, 100)).toBe(0);
  });

  it('收藏率 = 收藏/播放；播放为 0 记 0；脏数据（收藏 > 播放）截到 1', () => {
    expect(favoriteRate({ playCount: 100, favoriteCount: 10 })).toBe(0.1);
    expect(favoriteRate({ playCount: 0, favoriteCount: 5 })).toBe(0);
    expect(favoriteRate({ playCount: 100, favoriteCount: 0 })).toBe(0);
    expect(favoriteRate({ playCount: 2, favoriteCount: 10 })).toBe(1);
  });

  it('人工加权 = sort / 池内最大 sort，夹到 [0,1]', () => {
    expect(manualBoost(5, 10)).toBe(0.5);
    expect(manualBoost(0, 10)).toBe(0);
    expect(manualBoost(10, 0)).toBe(0);
    expect(manualBoost(30, 10)).toBe(1);
  });
});

describe('新鲜度衰减 exp(-(now - publishedAt) / 30天)', () => {
  it('刚上线 = 1；30 天后 = e^-1（⚠️ 公式就是 e^-1，不是 0.5）', () => {
    expect(freshness(NOW, NOW)).toBe(1);
    expect(freshness(new Date(NOW.getTime() - 30 * DAY), NOW)).toBeCloseTo(
      Math.exp(-1),
      12,
    );
    expect(freshness(new Date(NOW.getTime() - 60 * DAY), NOW)).toBeCloseTo(
      Math.exp(-2),
      12,
    );
  });

  it('publishedAt 为 null 记 0（没有上线时间不给新鲜度加成）', () => {
    expect(freshness(null, NOW)).toBe(0);
  });

  it('未来时间（时钟漂移 / 预排期）按刚上线记 1，不产生 >1 的项', () => {
    expect(freshness(new Date(NOW.getTime() + DAY), NOW)).toBe(1);
  });
});

describe('已看过惩罚（降权不排除，docs/c04-feed.md:171-180）', () => {
  it('没看过 = 0；看完 = 强降权；看了一部分 = 轻降权', () => {
    expect(watchedPenalty(null)).toBe(0);
    expect(
      watchedPenalty({ episodeId: 3, progressMs: 95_000, durationMs: 100_000 }),
    ).toBe(WATCHED_FINISHED_PENALTY);
    expect(
      watchedPenalty({ episodeId: 3, progressMs: 40_000, durationMs: 100_000 }),
    ).toBe(WATCHED_PARTIAL_PENALTY);
    expect(WATCHED_FINISHED_PENALTY).toBeGreaterThan(WATCHED_PARTIAL_PENALTY);
  });

  it('恰好 0.9 不算看完（判据是 > 0.9）', () => {
    expect(
      watchedPenalty({ episodeId: 3, progressMs: 90_000, durationMs: 100_000 }),
    ).toBe(WATCHED_PARTIAL_PENALTY);
  });

  it('durationMs 为 0（进度不可判）按轻降权，而不是当看完', () => {
    expect(
      watchedPenalty({ episodeId: 3, progressMs: 5_000, durationMs: 0 }),
    ).toBe(WATCHED_PARTIAL_PENALTY);
  });
});

describe('单剧分数：五项加权求和', () => {
  it('逐项数值可复算', () => {
    const drama = candidate({
      playCount: 100,
      favoriteCount: 10,
      publishedAt: NOW,
      sort: 0,
    });
    // 0.3×0.5 + 0.2×0.1 + 0.2×1 + 0.05×0 = 0.37
    expect(scoreCandidate(drama, { maxPlayCount: 200, maxSort: 0, now: NOW })).toBeCloseTo(
      0.37,
      12,
    );
  });

  it('人工加权（sort）单独生效：同一部剧 sort 拉满 + w5', () => {
    const base = candidate({ playCount: 200, publishedAt: null });
    const bumped = candidate({ playCount: 200, publishedAt: null, sort: 10 });
    const ctx = { maxPlayCount: 200, maxSort: 10, now: NOW };
    expect(
      scoreCandidate(bumped, ctx) - scoreCandidate(base, ctx),
    ).toBeCloseTo(FEED_WEIGHTS.w5, 12);
  });
});

describe('候选池构建', () => {
  it('按分数降序：新鲜的 100 播放 > 60 天前的 200 播放', () => {
    const fresh = candidate({
      id: 1,
      playCount: 100,
      favoriteCount: 10,
      publishedAt: NOW,
    });
    const oldPopular = candidate({
      id: 2,
      playCount: 200,
      favoriteCount: 0,
      publishedAt: new Date(NOW.getTime() - 60 * DAY),
    });

    const pool = buildCandidatePool([oldPopular, fresh], NOW);
    expect(pool.map((d) => d.id)).toEqual([1, 2]);
    expect(pool[0].baseScore).toBeCloseTo(0.37, 12);
    expect(pool[1].baseScore).toBeCloseTo(0.3 + 0.2 * Math.exp(-2), 12);
  });

  it('同分按 id 降序（只为确定性，翻页期间顺序必须可复现）', () => {
    const a = candidate({ id: 3 });
    const b = candidate({ id: 9 });
    const pool = buildCandidatePool([a, b], NOW);
    expect(pool.map((d) => d.id)).toEqual([9, 3]);
    expect(compareScored(scored({ id: 3, score: 1 }), scored({ id: 9, score: 1 }))).toBeGreaterThan(0);
  });

  it('截断到 Top 500', () => {
    const many = Array.from({ length: FEED_POOL_SIZE + 25 }, (_, i) =>
      candidate({ id: i + 1, playCount: i }),
    );
    const pool = buildCandidatePool(many, NOW);
    expect(FEED_POOL_SIZE).toBe(500);
    expect(pool).toHaveLength(FEED_POOL_SIZE);
    // 播放量最高的那个必须在池里（截断的是尾部而不是头部）
    expect(pool[0].id).toBe(FEED_POOL_SIZE + 25);
  });

  it('空候选集 → 空池（不造数据）', () => {
    expect(buildCandidatePool([], NOW)).toEqual([]);
  });
});

describe('用户维排序（rankForUser）', () => {
  it('看完的剧被强降权、掉到靠后，但**仍在池里**（不排除）', () => {
    const hot = candidate({ id: 1, playCount: 200, publishedAt: NOW }); // 0.5
    const cold = candidate({ id: 2, playCount: 100, publishedAt: NOW }); // 0.35
    const pool = buildCandidatePool([hot, cold], NOW);
    expect(pool.map((d) => d.id)).toEqual([1, 2]);

    const watch = new Map<number, FeedWatchState>([
      [1, { episodeId: 11, progressMs: 100_000, durationMs: 100_000 }],
    ]);
    const ranked = rankForUser(pool, watch);

    expect(ranked.map((d) => d.id)).toEqual([2, 1]);
    expect(ranked).toHaveLength(2); // 降权不是排除
    // 被看过的那部恰好扣掉 w4 × 强降权；没看过的分数不变
    expect(ranked[1].score).toBeCloseTo(
      ranked[1].baseScore - FEED_WEIGHTS.w4 * WATCHED_FINISHED_PENALTY,
      12,
    );
    expect(ranked[0].score).toBe(ranked[0].baseScore);
  });

  it('看了一部分的降权幅度小于看完的', () => {
    const pool = buildCandidatePool([candidate({ id: 1 })], NOW);
    const finished = rankForUser(
      pool,
      new Map([[1, { episodeId: 1, progressMs: 99, durationMs: 100 }]]),
    );
    const partial = rankForUser(
      pool,
      new Map([[1, { episodeId: 1, progressMs: 10, durationMs: 100 }]]),
    );
    expect(finished[0].score).toBeLessThan(partial[0].score);
    expect(partial[0].score).toBeLessThan(pool[0].baseScore);
  });

  it('匿名（空表）→ 顺序与池内 baseScore 序一致', () => {
    const pool = buildCandidatePool(
      [candidate({ id: 1, playCount: 200 }), candidate({ id: 2, playCount: 20 })],
      NOW,
    );
    const ranked = rankForUser(pool, new Map());
    expect(ranked.map((d) => d.id)).toEqual(pool.map((d) => d.id));
  });

  it('不改写共享池本身（池是跨用户复用的缓存）', () => {
    const pool = buildCandidatePool([candidate({ id: 1, playCount: 10 })], NOW);
    rankForUser(
      pool,
      new Map([[1, { episodeId: 1, progressMs: 100, durationMs: 100 }]]),
    );
    expect(pool[0].score).toBe(pool[0].baseScore);
  });
});
