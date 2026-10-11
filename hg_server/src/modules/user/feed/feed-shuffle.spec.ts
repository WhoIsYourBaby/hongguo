import { describe, expect, it } from 'vitest';

import {
  FEED_SHUFFLE_TIER,
  FEED_SHUFFLE_WINDOW,
  MAX_FEED_SEED,
  hash32,
  spreadBySession,
} from './feed-shuffle.js';
import { sliceFeedPage } from './feed-page.js';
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
  firstEpisodeId: null,
  description: null,
};

/** 「已按用户分降序排好」的池：**数组下标 = 排名**，`id = 下标 + 1` */
function poolOfSize(n: number): ScoredDrama[] {
  return Array.from({ length: n }, (_, index) => ({
    ...CANDIDATE,
    id: index + 1,
    baseScore: n - index,
    score: n - index,
    watchedPenalty: 0,
  }));
}

const POOL_SIZE = 200;
const POOL = poolOfSize(POOL_SIZE);
/** 固定的 64 个种子 —— 测试必须可复现，不能真随机 */
const SEEDS = Array.from({ length: 64 }, (_, i) => 1000 + i);
const SEED_A = 1000;
const SEED_B = 1001;

describe('hash32 —— 稳定哈希键', () => {
  it('⚠️ 输出值钉死：改这个函数等于给全体用户换一次流（feed-shuffle.ts 的告示）', () => {
    // 若这几行断了，说明哈希算法被动过 —— 先改 docs/c04-feed.md §5.10 再改这里
    expect(hash32(1, 1)).toBe(2980047484);
    expect(hash32(1, 2)).toBe(232174035);
    expect(hash32(1, 4485)).toBe(3149213025);
    expect(hash32(42, 4485)).toBe(419177843);
    expect(hash32(0, 1)).toBe(301794027);
    expect(hash32(123456789, 6708)).toBe(2545198089);
  });

  it('只依赖 (seed, id)：换 seed / 换 id 都换键', () => {
    // ⚠️ 不写 `expect(hash32(A, 7)).toBe(hash32(A, 7))` —— 同一纯函数同参数比自身是恒真断言，
    //    「同参数恒同值」靠上面那组**具体输出值**钉住才有意义。
    expect(hash32(SEED_A, 7)).not.toBe(hash32(SEED_B, 7)); // 换 seed 必须换置换
    expect(hash32(SEED_A, 7)).not.toBe(hash32(SEED_A, 8)); // 换 id 必须换键
  });

  it('输出恒为 uint32（排序键不能出现负数 / 溢出）', () => {
    for (const seed of [0, 1, MAX_FEED_SEED, 0x7fffffff, 0x80000000]) {
      for (const id of [1, 2, 4485, 6708, 2 ** 31]) {
        const h = hash32(seed, id);
        expect(Number.isInteger(h)).toBe(true);
        expect(h).toBeGreaterThanOrEqual(0);
        expect(h).toBeLessThanOrEqual(MAX_FEED_SEED);
      }
    }
  });
});

describe('spreadBySession —— 兼容锚点（缺省 seed = 加参数之前的行为）', () => {
  it('⚠️ null → 原样返回**同一引用**（70 条既有单测与线上回滚开关都靠它）', () => {
    const ranked = poolOfSize(20);

    // 连引用都不换：既零成本，也证明这条分支**一次排序都没做**
    expect(spreadBySession(ranked, null)).toBe(ranked);
  });
});

describe('spreadBySession —— 会话内稳定 / 跨会话不同（§5.10 性质 2）', () => {
  it('同一个 seed 连调两次 → 完全相同的序列（翻页稳定的前提）', () => {
    const a = spreadBySession(POOL, SEED_A).map((d) => d.id);
    const b = spreadBySession(POOL, SEED_A).map((d) => d.id);

    expect(a).toEqual(b);
  });

  it('不同 seed → 首屏首条不同（64 个 seed 跑出 19 个不同首条，这里卡 15 的下限）', () => {
    const firstIds = SEEDS.map((seed) => spreadBySession(POOL, seed)[0]!.id);

    expect(new Set(firstIds).size).toBeGreaterThanOrEqual(15);
    // 且首条**不再恒为原第 1 名**：实测 64 个 seed 里只有 2 次落在它身上
    // （不写死 2：那会把「窗口/层」这类可调参数的正常调整也判红）
    expect(firstIds.filter((id) => id === POOL[0]!.id).length).toBeLessThan(10);
  });

  it('换 seed 后首条确实是另一条（同池同用户，只有 seed 不同）', () => {
    const a = spreadBySession(POOL, SEED_A)
      .map((d) => d.id)
      .slice(0, 10);
    const b = spreadBySession(POOL, SEED_B)
      .map((d) => d.id)
      .slice(0, 10);

    expect(a).not.toEqual(b);
  });
});

describe('spreadBySession —— 质量下限：不越层（§5.10 性质 1）', () => {
  it('⚠️ 任意 seed 下首屏(limit=10)恒为原 Top 20 内的条目，长尾剧不得被推上首屏', () => {
    const top20 = new Set(POOL.slice(0, FEED_SHUFFLE_TIER).map((d) => d.id));

    for (const seed of SEEDS) {
      for (const limit of [1, 10, 20]) {
        const firstPage = spreadBySession(POOL, seed).slice(0, limit);
        for (const drama of firstPage) {
          expect(
            top20.has(drama.id),
            `seed=${seed} 把 id=${drama.id} 推上了首屏`,
          ).toBe(true);
        }
      }
    }
  });

  it('层内成员集合与原序列同层的集合完全相同，且不跨层', () => {
    for (const seed of SEEDS) {
      const result = spreadBySession(POOL, seed);
      for (
        let tier = 0;
        tier * FEED_SHUFFLE_TIER < FEED_SHUFFLE_WINDOW;
        tier++
      ) {
        const from = tier * FEED_SHUFFLE_TIER;
        const to = from + FEED_SHUFFLE_TIER;
        const originalIds = POOL.slice(from, to).map((d) => d.id);
        const shuffledIds = result.slice(from, to).map((d) => d.id);

        // 同一层的成员集合不变（层序不变，只是层内换了顺序）
        expect(new Set(shuffledIds)).toEqual(new Set(originalIds));
        expect(shuffledIds).toHaveLength(FEED_SHUFFLE_TIER);
      }
    }
  });

  it('窗口外（第 60 名之后）保持分数序不动', () => {
    for (const seed of SEEDS) {
      const result = spreadBySession(POOL, seed);

      expect(result.slice(FEED_SHUFFLE_WINDOW).map((d) => d.id)).toEqual(
        POOL.slice(FEED_SHUFFLE_WINDOW).map((d) => d.id),
      );
    }
  });

  it('池比窗口小 → 整池参与打散：成员不增不减，**且顺序确实变了**（不是恒等退化）', () => {
    const small = poolOfSize(30);
    const result = spreadBySession(small, SEED_A);

    expect(result).toHaveLength(30);
    expect(new Set(result.map((d) => d.id))).toEqual(
      new Set(small.map((d) => d.id)),
    );
    // 「参与打散」必须是可观测的：至少有一项换了位置（否则本用例对恒等实现也会绿）
    expect(result.map((d) => d.id)).not.toEqual(small.map((d) => d.id));
  });

  it('池只有 1 部剧 → 原样返回（无处可打散）', () => {
    const one = poolOfSize(1);
    expect(spreadBySession(one, SEED_A).map((d) => d.id)).toEqual([1]);
  });

  it('空池 → 空列表（不造数据）', () => {
    expect(spreadBySession([], SEED_A)).toEqual([]);
  });
});

describe('spreadBySession —— 纯函数（不修改入参）', () => {
  it('入参数组的顺序与内容都不被改动', () => {
    const ranked = poolOfSize(80);
    const before = ranked.map((d) => d.id);

    spreadBySession(ranked, SEED_A);

    expect(ranked.map((d) => d.id)).toEqual(before);
  });
});

describe('与 sliceFeedPage 的协作（§5.10 验收）', () => {
  it('同 seed 连翻 5 页：无重复、无漏项', () => {
    const ranked = spreadBySession(POOL, SEED_A);
    const seen: number[] = [];
    let cursor: number | null = null;

    // 恰翻 5 页（池有 200 条，5×10=50 远未耗尽，游标不会提前收尾）
    for (let page = 0; page < 5; page++) {
      const result = sliceFeedPage(ranked, cursor, 10);
      seen.push(...result.items.map((d) => d.id));
      cursor = result.nextCursorId;
      expect(cursor).not.toBeNull();
    }

    expect(seen).toHaveLength(50);
    expect(new Set(seen).size).toBe(seen.length); // 无重复
    expect(seen).toEqual(ranked.slice(0, 50).map((d) => d.id)); // 无漏项
  });

  it('⚠️ 窗口之外新增一部剧 → 窗口内（前 60 名）顺序逐个相同（hash 键与列表成员解耦）', () => {
    // 这是选 hash(seed,id) 而不是 Fisher–Yates 的核心理由：
    // F-Y 的置换依赖整个列表的下标，池里多一部剧会把**全体**重排；
    // hash 键只依赖 (seed, id)，窗口内的顺序与列表成员无关。
    const grown = [
      ...POOL.slice(0, 100),
      { ...CANDIDATE, id: 999, baseScore: 0.5, score: 0.5, watchedPenalty: 0 },
      ...POOL.slice(100),
    ];

    const before = spreadBySession(POOL, SEED_A)
      .slice(0, FEED_SHUFFLE_WINDOW)
      .map((d) => d.id);
    const after = spreadBySession(grown, SEED_A)
      .slice(0, FEED_SHUFFLE_WINDOW)
      .map((d) => d.id);

    expect(after).toEqual(before);
  });

  it('⚠️ 在窗口之内新增一部剧 → 只影响它所在层及其后，**前面的层逐个不变**（影响是局部的，不是全表重排）', () => {
    // 新剧插在第 30 名（第 2 层内）：第 1 层必须完全不受影响
    const grown = [
      ...POOL.slice(0, 30),
      { ...CANDIDATE, id: 999, baseScore: 0.5, score: 0.5, watchedPenalty: 0 },
      ...POOL.slice(30),
    ];

    const before = spreadBySession(POOL, SEED_A)
      .slice(0, FEED_SHUFFLE_TIER)
      .map((d) => d.id);
    const after = spreadBySession(grown, SEED_A)
      .slice(0, FEED_SHUFFLE_TIER)
      .map((d) => d.id);

    expect(after).toEqual(before);

    // 新剧只会落在它自己的那一层里，不会窜进第 1 层
    const newTierB = spreadBySession(grown, SEED_A)
      .slice(FEED_SHUFFLE_TIER, FEED_SHUFFLE_TIER * 2)
      .map((d) => d.id);
    expect(newTierB).toContain(999);

    // ⚠️ 真正的稳定性主张（文档里那条「同层幸存成员相对次序不变」）：
    //    把新剧滤掉之后，第 2 层幸存成员的相对次序与原第 2 层**逐项相同** ——
    //    被挤走的那一条（原第 40 名 → 第 3 层）不在此列，这正是「层边界会动」。
    const originalTierB = spreadBySession(POOL, SEED_A)
      .slice(FEED_SHUFFLE_TIER, FEED_SHUFFLE_TIER * 2)
      .map((d) => d.id);
    const survivors = newTierB.filter((id) => id !== 999);

    expect(survivors).toEqual(
      originalTierB.filter((id) => survivors.includes(id)),
    );
  });
});

describe('spreadBySession —— 用户历史降权项在**层内沉底**（§5.5 降权不排除 × §七 验收）', () => {
  /** 造一个池，并把 `demoted` 里的 id 标成「本用户看过」（有 w4 降权） */
  function poolWithDemoted(
    size: number,
    demoted: readonly number[],
    /** 降权量：`0.25` = 看完（强降权）、`0.1` = 看了一小段（轻降权） */
    penalty = 0.25,
  ): ScoredDrama[] {
    const set = new Set(demoted);
    return Array.from({ length: size }, (_, index) => ({
      ...CANDIDATE,
      id: index + 1,
      baseScore: size - index,
      score: size - index,
      watchedPenalty: set.has(index + 1) ? penalty : 0,
    }));
  }

  it('⚠️ 轻降权（只看了一小段，`w4×0.4 = 0.1`）**同样**沉底 —— 判据是「有降权」而非「已看完」', () => {
    // 这是**有意的产品口径**（见 `docs/c04-feed.md` §5.10 的「判据是『有任何 w4 降权』」）：
    // 本页不消费观看记录，把「用户碰过的剧」排到首屏第 1 条，只会让他从第 1 集重看一遍。
    const ranked = poolWithDemoted(200, [5], 0.1);

    for (const seed of SEEDS) {
      const result = spreadBySession(ranked, seed);
      expect(result[0]!.id).not.toBe(5);
      expect(result[FEED_SHUFFLE_TIER - 1]!.id).toBe(5); // 沉到第 1 层末位
    }
  });

  it('⚠️ 降权项在本层内退到末尾：任何 seed 下都**不会**成为首屏第 1 条', () => {
    const ranked = poolWithDemoted(200, [5]);

    for (const seed of SEEDS) {
      const result = spreadBySession(ranked, seed);
      expect(result[0]!.id).not.toBe(5);
      // 它仍在这一层里（降权不排除），只是沉到层末 —— 前 20 名内、且不在首位
      expect(result.slice(0, FEED_SHUFFLE_TIER).map((d) => d.id)).toContain(5);
      // 层 A 的末位正好是第 20 名（`limit=10` 时不在首屏）
      expect(result[FEED_SHUFFLE_TIER - 1]!.id).toBe(5);
    }
  });

  it('未降权的条目**照旧打散**（沉底不等于把整层变成静态顺序）', () => {
    const ranked = poolWithDemoted(200, [5]);
    const firsts = SEEDS.map((seed) => spreadBySession(ranked, seed)[0]!.id);

    expect(new Set(firsts).size).toBeGreaterThanOrEqual(15);
  });

  it('降权项沉底**不改变层归属**：它既没被排除，也没被挪出本层', () => {
    const ranked = poolWithDemoted(200, [3, 25, 61]);
    const demotedIds = new Set([3, 25, 61]);

    const result = spreadBySession(ranked, SEED_A);
    for (const id of demotedIds) {
      const originalIndex = ranked.findIndex((d) => d.id === id);
      const tierStart =
        Math.floor(originalIndex / FEED_SHUFFLE_TIER) * FEED_SHUFFLE_TIER;
      const tierEnd = Math.min(tierStart + FEED_SHUFFLE_TIER, result.length);
      const tierIds = result.slice(tierStart, tierEnd).map((d) => d.id);

      expect(tierIds).toContain(id); // 还在本层（不排除）
    }
  });

  it('降权项多于层容量时也不越层：沉底只在本层内生效', () => {
    // 第 1 层 20 条里 5 条被降权 → 它们占据本层末 5 位，其余条目照旧打散
    const demoted = [1, 2, 3, 4, 5];
    const ranked = poolWithDemoted(60, demoted);
    const result = spreadBySession(ranked, SEED_A);

    const tailOfTierA = result
      .slice(FEED_SHUFFLE_TIER - demoted.length, FEED_SHUFFLE_TIER)
      .map((d) => d.id);
    expect(new Set(tailOfTierA)).toEqual(new Set(demoted));
  });
});
