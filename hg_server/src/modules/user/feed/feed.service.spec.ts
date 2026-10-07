import { describe, expect, it, vi } from 'vitest';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import type { CursorQueryDto } from '../../../common/dto/pagination.dto.js';
import { EC } from '../../../common/constants/error-code.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import type { CosService } from '../../../common/storage/cos.service.js';
import { FeedService } from './feed.service.js';
import { FEED_POOL_TTL_MS } from './feed-score.js';

interface DramaRow {
  id: number;
  title: string;
  cover: string;
  totalEpisodes: number;
  freeEpisodeCount: number;
  finishStatus: string;
  description: string | null;
  playCount: number;
  favoriteCount: number;
  sort: number;
  publishedAt: Date | null;
  category: { name: string } | null;
  /** 池构建时的嵌套 select：`shelfStatus=ONLINE` + `epNo` 升序 + take 1 */
  // select 里多了 likeCount / commentCount（首页 rail 要显示集维度的两个计数）
  episodes: { id: number; likeCount: number; commentCount: number }[];
}

interface HistoryRow {
  dramaId: number;
  episodeId: number;
  progressMs: number;
  durationMs: number;
}

const ANONYMOUS = null;
const USER = { id: 7 } as unknown as CurrentUserEntity;

/** 响应条目的完整字段集 —— 多一个少一个都要在这里被发现 */
const ITEM_KEYS = [
  'categoryName',
  'commentCount',
  'cover',
  'description',
  'favoriteCount',
  'finishStatus',
  'firstEpisodeId',
  'freeEpisodeCount',
  'id',
  'isFavorite',
  'isLiked',
  'likeCount',
  'reason',
  'resumeEpisodeId',
  'resumeProgressMs',
  'title',
  'totalEpisodes',
];

/**
 * 只数「**候选池构建**」对 `drama.findMany` 的调用次数。
 *
 * ⚠️ 同一条 `drama.findMany` 现在有**两个调用方**：池构建（select 带 `episodes`）
 * 与**每请求的计数现查**（select 只有 `{ id, favoriteCount }`）。
 * 老断言 `toHaveBeenCalledTimes(1)` 的本意是「池只构建一次」，
 * 直接数总次数会把计数现查也算进去 —— 所以按 select 形状过滤。
 */
function poolCalls(mock: { mock: { calls: unknown[][] } }): number {
  return mock.mock.calls.filter((c) => {
    const sel = (c[0] as { select?: Record<string, unknown> } | undefined)?.select;
    return !!sel && 'episodes' in sel;
  }).length;
}

function dramaRow(overrides: Partial<DramaRow> = {}): DramaRow {
  return {
    id: 1,
    title: '逆袭人生',
    // ⚠️ 库内是**桶内相对 key**（不是 URL）—— 输出层才签名
    cover: 'cover/1.jpg',
    totalEpisodes: 100,
    freeEpisodeCount: 2,
    finishStatus: 'FINISHED',
    description: '逆袭人生的简介',
    playCount: 0,
    favoriteCount: 0,
    sort: 0,
    publishedAt: new Date('2026-10-01T00:00:00.000Z'),
    category: { name: '逆袭' },
    episodes: [{ id: 101, likeCount: 5, commentCount: 3 }],
    ...overrides,
  };
}

/** 假签名器：把桶内 key 变成绝对 URL（单测不碰真 COS） */
const fakeSigner = (key: string): string => `https://cos.test/${key}?sign=fake`;

function makeService(
  rows: DramaRow[],
  history: HistoryRow[] = [],
  sign: (key: string) => string = fakeSigner,
) {
  // ⚠️ `drama.findMany` 现在有**两个调用方**，靠 `select` 形状区分：
  //   · 候选池构建 → select 里带 `category` + `episodes`（要整行）
  //   · 计数现查（每请求）→ select 只有 `{ id, favoriteCount }`
  // 用一个函数按形状返回不同结果，而不是让计数复用池的缓存值 ——
  // 后者恰好就是我们要防的那个 bug（显示计数取池快照 → 与实时态自相矛盾）。
  const dramaFindMany = vi.fn(
    async (args: { where?: unknown; select?: Record<string, unknown> }) => {
      if (args?.select && 'episodes' in args.select) return rows;
      return rows.map((r) => ({ id: r.id, favoriteCount: r.favoriteCount }));
    },
  );
  const historyFindMany = vi.fn(
    async (_args: { where?: unknown; select?: unknown }) => history,
  );
  // 首集的点赞/评论数 —— 每请求现查（不是池快照）
  const episodeFindMany = vi.fn(async (args: { where?: { id?: { in?: number[] } } }) => {
    const wanted = new Set(args?.where?.id?.in ?? []);
    return rows
      .flatMap((r) => r.episodes)
      .filter((ep) => wanted.size === 0 || wanted.has(ep.id))
      .map((ep) => ({
        id: ep.id,
        likeCount: ep.likeCount,
        commentCount: ep.commentCount,
      }));
  });
  const prisma = {
    drama: { findMany: dramaFindMany },
    dramaEpisode: { findMany: episodeFindMany },
    playHistory: { findMany: historyFindMany },
    // 「看人而变」的互动状态按页批查（未登录时**不该被调到**，有用例守着）
    userFavorite: { findMany: vi.fn(async () => []) },
    userLike: { findMany: vi.fn(async () => []) },
  } as unknown as PrismaService;
  const cos = { getSignedUrl: sign } as unknown as CosService;

  return {
    service: new FeedService(prisma, cos),
    dramaFindMany,
    historyFindMany,
    episodeFindMany,
    // 供「匿名不查互动状态表」那类用例断言调用次数
    prisma,
  };
}

function query(limit: number, cursor?: string): CursorQueryDto {
  return { limit, cursor } as CursorQueryDto;
}

describe('候选池构建（可见性口径与启动预构建）', () => {
  it('只取 APPROVED + ONLINE —— 与 c03 同一口径', async () => {
    const { service, dramaFindMany } = makeService([dramaRow()]);
    await service.getFeed(ANONYMOUS, query(10));

    expect(poolCalls(dramaFindMany)).toBe(1);
    expect(dramaFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { auditStatus: 'APPROVED', shelfStatus: 'ONLINE' },
      }),
    );
  });

  it('候选查询**不 select videoUrl**（feed 不下发播放地址）', async () => {
    const { service, dramaFindMany } = makeService([dramaRow()]);
    await service.getFeed(ANONYMOUS, query(10));

    const args = dramaFindMany.mock.calls[0]![0] as {
      select: Record<string, unknown>;
    };
    expect(args.select).not.toHaveProperty('videoUrl');
    expect(args.select).not.toHaveProperty('categoryId');
    expect(Object.keys(args.select)).toEqual(
      expect.arrayContaining([
        'id',
        'title',
        'cover',
        'totalEpisodes',
        'freeEpisodeCount',
        'finishStatus',
        'playCount',
        'favoriteCount',
        'sort',
        'publishedAt',
        'category',
        'episodes',
      ]),
    );
    expect(args.select['episodes']).toEqual({
      where: { shelfStatus: 'ONLINE' },
      orderBy: { epNo: 'asc' },
      take: 1,
      // ⚠️ 池里**只取首集 id**，不取它的计数 ——
      //    计数必须**每请求现查**（见下面那条回归用例）：
      //    池有 5 分钟 TTL，而 `isLiked` 是实时的，混用会出现「已点赞 · 0 赞」的自相矛盾。
      select: { id: true },
    });
  });

  it('⚠️ 显示计数**每请求现查**，不吃候选池的 5 分钟快照（本用例锁死这个 bug）', async () => {
    // 背景：池有 `FEED_POOL_TTL_MS = 5min`，若计数从池取，
    // 用户点赞/收藏后会出现「态是 true、计数还是旧值」——界面显示「已点赞 · 0 赞」。
    // 实测复现过（App 侧同学用「干等 330 秒让池过期」证明了是池快照滞后）。
    const rows = [dramaRow({ id: 1, favoriteCount: 0 })];
    const { service, prisma } = makeService(rows);

    const first = await service.getFeed(ANONYMOUS, query(10));
    expect(first.list[0]!.favoriteCount).toBe(0);

    // 模拟「别人收藏了 / 计数变了」：改掉 mock 里的行（**池不会重建**，仍在 TTL 内）
    rows[0]!.favoriteCount = 7;
    rows[0]!.episodes[0]!.likeCount = 9;

    const second = await service.getFeed(ANONYMOUS, query(10));

    // 池内的 `favoriteCount` 仍是 0（它只用于打分），但**显示值必须是最新的**
    expect(second.list[0]!.favoriteCount).toBe(7);
    expect(second.list[0]!.likeCount).toBe(9);
    // 每请求各查一次（按主键批量）
    expect(prisma.drama.findMany).toHaveBeenCalled();
    expect(prisma.dramaEpisode.findMany).toHaveBeenCalledTimes(2);
  });

  it('⚠️ 未登录**不查**互动状态表（`user_favorite` / `user_like`）', async () => {
    const { service, prisma } = makeService([dramaRow()]);
    await service.getFeed(ANONYMOUS, query(10));

    // 匿名时「看人而变」的两个字段必须是 `null`，不需要任何查询
    expect(prisma.userFavorite.findMany).not.toHaveBeenCalled();
    expect(prisma.userLike.findMany).not.toHaveBeenCalled();
  });

  it('⚠️ 首集 id 在**池构建**时取（响应阶段零额外查询）', async () => {
    const { service, dramaFindMany } = makeService([
      dramaRow({ id: 1 }),
      dramaRow({ id: 2 }),
    ]);

    // 同一池内的两次请求
    await service.getFeed(ANONYMOUS, query(10));
    await service.getFeed(ANONYMOUS, query(10));

    // 只构建一次池 → 只查一次库（首集的嵌套 select 就在这一次里）
    expect(poolCalls(dramaFindMany)).toBe(1);
  });

  it('响应里的 firstEpisodeId 取自池内已算好的值；没有 ONLINE 的集时为 null', async () => {
    const { service, dramaFindMany } = makeService([
      dramaRow({ id: 1, episodes: [{ id: 7279, likeCount: 0, commentCount: 0 }] }),
      dramaRow({ id: 2, episodes: [] }),
    ]);

    const { list } = await service.getFeed(ANONYMOUS, query(10));

    const withEpisode = list.find((item) => item.id === 1);
    const withoutEpisode = list.find((item) => item.id === 2);
    expect(withEpisode?.firstEpisodeId).toBe(7279);
    expect(withoutEpisode?.firstEpisodeId).toBeNull();
    // 拿 firstEpisodeId 没有再查任何库
    expect(poolCalls(dramaFindMany)).toBe(1);
  });

  it('简介：池构建时与其它标量列同批读出（同一个 SELECT 多一列，查询数不变）', async () => {
    const { service, dramaFindMany } = makeService([
      dramaRow({ id: 1, description: '阿斌学习不好，很早就辍学了' }),
      dramaRow({ id: 2, description: null }),
      dramaRow({ id: 3, description: '' }),
    ]);

    const { list } = await service.getFeed(ANONYMOUS, query(10));

    expect(list.find((item) => item.id === 1)?.description).toBe(
      '阿斌学习不好，很早就辍学了',
    );
    expect(list.find((item) => item.id === 2)?.description).toBeNull();
    // 库内空串按契约统一给 null（§8.1），不吐空串
    expect(list.find((item) => item.id === 3)?.description).toBeNull();

    // 简介没有额外查询：仍是池构建那一次
    expect(poolCalls(dramaFindMany)).toBe(1);
    const args = dramaFindMany.mock.calls[0]![0] as {
      select: Record<string, unknown>;
    };
    expect(args.select['description']).toBe(true);
  });

  it('启动时先构建一次候选池（否则冷启动首个请求全表扫描）', async () => {
    const { service, dramaFindMany } = makeService([dramaRow()]);

    await service.onModuleInit();
    expect(poolCalls(dramaFindMany)).toBe(1);

    // TTL 内再请求不再查库
    await service.getFeed(ANONYMOUS, query(10));
    expect(poolCalls(dramaFindMany)).toBe(1);

    service.onModuleDestroy();
  });

  it('启动构建失败不拒绝启动，首个请求会重试', async () => {
    const dramaFindMany = vi
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      // ⚠️ 用**非 Once** 的成功值：同一个 `drama.findMany` 现在还会被
      //    「计数现查」调用（每次请求一次），只给一个 `Once` 会让它拿到 undefined
      .mockResolvedValue([dramaRow({ id: 42 })]);
    const prisma = {
      drama: { findMany: dramaFindMany },
      // 计数现查要用（首集的点赞/评论数）—— 本用例只关心池的重试，这里给空即可
      dramaEpisode: { findMany: vi.fn(async () => []) },
      playHistory: { findMany: vi.fn(async () => []) },
      userFavorite: { findMany: vi.fn(async () => []) },
      userLike: { findMany: vi.fn(async () => []) },
    } as unknown as PrismaService;
    const service = new FeedService(prisma, {
      getSignedUrl: fakeSigner,
    } as unknown as CosService);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    const result = await service.getFeed(ANONYMOUS, query(10));
    expect(result.list.map((item) => item.id)).toEqual([42]);

    service.onModuleDestroy();
  });

  it('池空也是"已构建"：TTL 内不重复查库', async () => {
    const { service, dramaFindMany } = makeService([]);

    const first = await service.getFeed(ANONYMOUS, query(10));
    const second = await service.getFeed(ANONYMOUS, query(10));

    expect(first).toEqual({ list: [], nextCursor: null, hasMore: false });
    expect(second).toEqual({ list: [], nextCursor: null, hasMore: false });
    expect(poolCalls(dramaFindMany)).toBe(1);
  });

  it('候选池 5 分钟后刷新（c04-feed.md:190）', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { service, dramaFindMany } = makeService([dramaRow()]);

      await service.getFeed(ANONYMOUS, query(10));
      expect(poolCalls(dramaFindMany)).toBe(1);

      vi.setSystemTime(Date.now() + FEED_POOL_TTL_MS + 1_000);
      await service.getFeed(ANONYMOUS, query(10));
      expect(poolCalls(dramaFindMany)).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('返回「剧」不是「集」', () => {
  it('条目字段与 c04-feed.md:22-32 完全一致，且绝不含 videoUrl', async () => {
    const { service } = makeService([
      dramaRow({ id: 4485, category: { name: '逆袭' } }),
    ]);
    const { list } = await service.getFeed(ANONYMOUS, query(10));

    expect(list).toHaveLength(1);
    expect(Object.keys(list[0]!).sort()).toEqual(ITEM_KEYS);
    expect(list[0]).toEqual({
      id: 4485,
      title: '逆袭人生',
      cover: 'https://cos.test/cover/1.jpg?sign=fake',
      categoryName: '逆袭',
      totalEpisodes: 100,
      freeEpisodeCount: 2,
      finishStatus: 'FINISHED',
      description: '逆袭人生的简介',
      resumeEpisodeId: null,
      resumeProgressMs: null,
      firstEpisodeId: 101,
      // 计数来自池（`favoriteCount` 与 `playCount` 同批读出；首集两个来自嵌套 select）
      favoriteCount: 0,
      likeCount: 5,
      commentCount: 3,
      // ⚠️ 匿名必须是 **null**（不是 false）—— 客户端据此区分「没登录」与「没收藏」
      isFavorite: null,
      isLiked: null,
      reason: '热门',
    });
  });

  it('剧没有分类时 categoryName 为 null（不是空串）', async () => {
    const { service } = makeService([dramaRow({ category: null })]);
    const { list } = await service.getFeed(ANONYMOUS, query(10));
    expect(list[0]!.categoryName).toBeNull();
  });
});

/**
 * task-11（跨模块缺陷）：`cover` 必须是**带签名的绝对 URL**。
 *
 * 桶是私有读写，直接吐桶内 key（`cover/162/xxx.jpg`）客户端会全部裂图。
 * 口径与 `c05-play` 完全一致（`common/play/slice-url.ts` 的 `buildSliceSigner`）。
 */
describe('cover 签名（输出层，不进候选池）', () => {
  it('cover 是绝对 URL，且签名器收到的是桶内原始 key', async () => {
    const sign = vi.fn((key: string) => `https://cos.test/${key}?sign=x`);
    const { service } = makeService(
      [dramaRow({ cover: 'cover/162/murs9srw-n0ggm5.jpg' })],
      [],
      sign,
    );

    const { list } = await service.getFeed(ANONYMOUS, query(10));

    expect(sign).toHaveBeenCalledWith('cover/162/murs9srw-n0ggm5.jpg');
    expect(list[0]!.cover).toBe(
      'https://cos.test/cover/162/murs9srw-n0ggm5.jpg?sign=x',
    );
    expect(list[0]!.cover!.startsWith('http')).toBe(true);
  });

  it('库内 cover 为空串 → null（不是空串、也不是裸 key）', async () => {
    const { service } = makeService([dramaRow({ cover: '' })]);
    const { list } = await service.getFeed(ANONYMOUS, query(10));
    expect(list[0]!.cover).toBeNull();
  });

  it('每次请求现签：候选池缓存的是原始 key，不缓存签名 URL', async () => {
    // 签名带一个自增值 —— 若把签名结果缓存进池，第二次请求会拿到同一个值
    let calls = 0;
    const sign = (key: string) => `https://cos.test/${key}?sig=${++calls}`;
    const { service } = makeService([dramaRow()], [], sign);

    const first = await service.getFeed(ANONYMOUS, query(10));
    const second = await service.getFeed(ANONYMOUS, query(10));

    expect(first.list[0]!.cover).toBe('https://cos.test/cover/1.jpg?sig=1');
    expect(second.list[0]!.cover).toBe('https://cos.test/cover/1.jpg?sig=2');
  });

  it('首屏 filler 项同样带签名（所有输出出口都过签名）', async () => {
    const { service } = makeService([
      dramaRow({ id: 1, cover: 'cover/1.jpg', playCount: 300 }),
      dramaRow({ id: 2, cover: 'cover/2.jpg', playCount: 200 }),
    ]);
    const { list } = await service.getFeed(ANONYMOUS, query(5));

    expect(list).toHaveLength(5); // 2 部真实 + 3 条 filler
    for (const item of list) {
      expect(item.cover!.startsWith('http')).toBe(true);
      expect(item.cover).not.toMatch(/^cover\//);
    }
  });
});

describe('已看过的处理（降权不排除 + 续播位置）', () => {
  it('匿名不查 play_history，续播字段全为 null', async () => {
    const { service, historyFindMany } = makeService([dramaRow()]);
    const { list } = await service.getFeed(ANONYMOUS, query(10));

    expect(historyFindMany).not.toHaveBeenCalled();
    expect(list[0]!.resumeEpisodeId).toBeNull();
    expect(list[0]!.resumeProgressMs).toBeNull();
  });

  it('⚠️ 登录后按页批查互动态：收藏（剧维度）与点赞（集维度）各一次，不在循环里查库', async () => {
    const { service, prisma } = makeService([
      dramaRow({ id: 1, episodes: [{ id: 101, likeCount: 5, commentCount: 3 }] }),
      dramaRow({ id: 2, episodes: [{ id: 102, likeCount: 0, commentCount: 0 }] }),
    ]);
    // 只收藏了剧 1；只赞了剧 1 的首集
    (prisma.userFavorite.findMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { dramaId: 1 },
    ]);
    (prisma.userLike.findMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { episodeId: 101 },
    ]);

    const { list } = await service.getFeed(USER, query(10));

    expect(prisma.userFavorite.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.userLike.findMany).toHaveBeenCalledTimes(1);
    // ⚠️ 必须是 `in` 批量，不是逐条查
    // ⚠️ 断言「**批量** `in` 而不是逐条查」，但**不比数组顺序** ——
    //    页面顺序由打分决定，比顺序会让用例变脆。
    const favArgs = (prisma.userFavorite.findMany as ReturnType<typeof vi.fn>).mock
      .calls[0]![0] as { where: { userId: number; dramaId: { in: number[] } } };
    expect(favArgs.where.userId).toBe(7);
    // ⚠️ 池里有 filler 会复用剧 → 必须**去重**后再发 `IN`
    expect([...new Set(favArgs.where.dramaId.in)].sort((a, b) => a - b)).toEqual([1, 2]);
    expect(favArgs.where.dramaId.in.length).toBe(new Set(favArgs.where.dramaId.in).size);

    expect(list.find((i) => i.id === 1)).toMatchObject({
      isFavorite: true,
      isLiked: true,
    });
    expect(list.find((i) => i.id === 2)).toMatchObject({
      isFavorite: false,
      isLiked: false,
    });
  });

  it('登录后按 userId 取历史，看过的一半给续播位置，没看过的给 null', async () => {
    const { service, historyFindMany } = makeService(
      [
        dramaRow({ id: 1, playCount: 100 }),
        dramaRow({ id: 2, playCount: 50 }),
      ],
      [{ dramaId: 1, episodeId: 5, progressMs: 42_000, durationMs: 100_000 }],
    );

    const { list } = await service.getFeed(USER, query(10));

    expect(historyFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 7 } }),
    );
    const watched = list.find((item) => item.id === 1);
    const untouched = list.find((item) => item.id === 2);
    expect(watched).toMatchObject({
      resumeEpisodeId: 5,
      resumeProgressMs: 42_000,
    });
    expect(untouched).toMatchObject({
      resumeEpisodeId: null,
      resumeProgressMs: null,
    });
  });

  it('看完的剧被降权但**仍在列表里**（不排除）', async () => {
    const { service } = makeService(
      [
        dramaRow({ id: 1, playCount: 200 }),
        dramaRow({ id: 2, playCount: 100 }),
      ],
      [{ dramaId: 1, episodeId: 99, progressMs: 100_000, durationMs: 100_000 }],
    );

    const { list } = await service.getFeed(USER, query(10));

    // 首屏会被 filler 补足到 limit（池内 ≥2 部），所以按「去重后的顺序」断言
    const order = [...new Set(list.map((item) => item.id))];
    expect(order).toEqual([2, 1]); // 看过的掉到后面
    expect(list.map((item) => item.id)).toContain(1); // 但**没被排除**
  });
});

describe('游标分页（内存候选池 + 如实 hasMore）', () => {
  it('空池 → 空列表 + nextCursor null + hasMore false（不造数据）', async () => {
    const { service } = makeService([]);
    await expect(service.getFeed(ANONYMOUS, query(10))).resolves.toEqual({
      list: [],
      nextCursor: null,
      hasMore: false,
    });
  });

  it('只有 1 部剧 → 首页 1 条、nextCursor null、hasMore false（裁定 A）', async () => {
    const { service } = makeService([dramaRow({ id: 4485 })]);
    const result = await service.getFeed(ANONYMOUS, query(20));

    expect(result.list.map((item) => item.id)).toEqual([4485]);
    expect(result.nextCursor).toBeNull();
    expect(result.hasMore).toBe(false);
  });

  it('连续翻页不重复，且最后一步如实收尾', async () => {
    const { service } = makeService([
      dramaRow({ id: 1, playCount: 300 }),
      dramaRow({ id: 2, playCount: 200 }),
      dramaRow({ id: 3, playCount: 100 }),
    ]);

    const seen: number[] = [];
    let cursor: string | null | undefined = undefined;

    for (let guard = 0; guard < 10; guard++) {
      const page = await service.getFeed(ANONYMOUS, query(1, cursor));
      const ids = page.list.map((item) => item.id);
      seen.push(...ids);
      // hasMore 由游标唯一决定
      expect(page.hasMore).toBe(page.nextCursor !== null);
      cursor = page.nextCursor;
      if (cursor === null) break;
    }

    expect(seen).toEqual([1, 2, 3]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('非法游标 → 20701，且一个库都不查', async () => {
    const { service, dramaFindMany, historyFindMany } = makeService([
      dramaRow(),
    ]);

    await expect(service.getFeed(USER, query(10, 'not-a-cursor'))).rejects.toThrow(
      BizException,
    );
    await expect(service.getFeed(USER, query(10, 'not-a-cursor'))).rejects.toMatchObject(
      { code: EC.FEED_CURSOR_INVALID },
    );
    expect(dramaFindMany).not.toHaveBeenCalled();
    expect(historyFindMany).not.toHaveBeenCalled();
  });

  it('空串游标按首页处理（App 首屏模板就是 cursor=）', async () => {
    const { service } = makeService([dramaRow({ id: 4485 })]);
    const result = await service.getFeed(ANONYMOUS, query(20, ''));
    expect(result.list.map((item) => item.id)).toEqual([4485]);
  });

  it('首屏填充项标 reason=随机推荐，且不参与游标', async () => {
    const { service } = makeService([
      dramaRow({ id: 1, playCount: 300 }),
      dramaRow({ id: 2, playCount: 200 }),
    ]);
    const first = await service.getFeed(ANONYMOUS, query(5));

    expect(first.list).toHaveLength(5);
    expect(first.list.slice(0, 2).map((item) => item.reason)).toEqual([
      '热门',
      '热门',
    ]);
    expect(first.list.slice(2).map((item) => item.reason)).toEqual([
      '随机推荐',
      '随机推荐',
      '随机推荐',
    ]);
    // 池耗尽 → 游标为 null（填充项绝不进游标）
    expect(first.nextCursor).toBeNull();
    expect(first.hasMore).toBe(false);
  });

  it('池够大时不掺 filler，第二页接着池内顺序', async () => {
    const { service } = makeService(
      Array.from({ length: 5 }, (_, i) =>
        dramaRow({ id: i + 1, playCount: 500 - i * 10 }),
      ),
    );

    const first = await service.getFeed(ANONYMOUS, query(2));
    expect(first.list.map((item) => item.id)).toEqual([1, 2]);
    expect(first.list.every((item) => item.reason === '热门')).toBe(true);

    const second = await service.getFeed(ANONYMOUS, query(2, first.nextCursor!));
    expect(second.list.map((item) => item.id)).toEqual([3, 4]);
    expect(second.hasMore).toBe(true);

    const third = await service.getFeed(ANONYMOUS, query(2, second.nextCursor!));
    expect(third.list.map((item) => item.id)).toEqual([5]);
    expect(third.nextCursor).toBeNull();
    expect(third.hasMore).toBe(false);
  });
});
