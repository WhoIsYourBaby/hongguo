import { plainToInstance } from 'class-transformer';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { BizException } from '../../../common/exceptions/biz.exception.js';
import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import type { CosService } from '../../../common/storage/cos.service.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { ContentService } from './content.service.js';
import {
  ListDramasDto,
  RANKING_TYPES,
  type RankingType,
} from './dto/content.dto.js';

/**
 * `c03-content` 的单测。
 *
 * 断言重点不是「SQL 能不能跑」——那要靠 e2e —— 而是**契约里最容易写错的几处**：
 *
 * 1. 每个读查询都带可见性（漏一个就是把未过审内容暴露给用户）
 * 2. 详情页绝不出现 `videoUrl`、只给 `ONLINE` 的集、`episodes` 不按
 *    `totalEpisodes` 补齐
 * 3. 未登录 `isFavorite` 是 `null` 而不是 `false`
 * 4. 榜单是裸数组、不返回 `rank`、`hot`/`newest` 与 `/dramas?sort=` 同口径
 */

// ────────────────────────── mock ──────────────────────────

/**
 * ⚠️ **必须钉死 `CDN_BASE` / `CDN_AUTH_KEY` 为空。**
 *
 * `buildSliceSigner` 按环境变量二选一（CDN TypeD / COS 预签名）。
 * 如果开发机的 `.env` 配了 CDN，签名器就会走 CDN 分支，
 * 下面「cover === 假 COS 签出来的 URL」的断言会**随环境红绿**。
 * 钉成 COS 模式后，签名结果只由 `fakeCos` 决定。
 */
beforeAll(() => {
  vi.stubEnv('CDN_BASE', '');
  vi.stubEnv('CDN_AUTH_KEY', '');
});

afterAll(() => {
  vi.unstubAllEnvs();
});

type CardRow = {
  id: number;
  title: string;
  cover: string;
  description: string | null;
  totalEpisodes: number;
  freeEpisodeCount: number;
  playCount: number;
  favoriteCount: number;
  likeCount: number;
  finishStatus: 'ONGOING' | 'FINISHED';
  category: { name: string } | null;
  /** 只有 `rising` 榜单用得上，卡片 VO 不返回它 */
  publishedAt: Date | null;
};

type DetailRow = {
  id: number;
  title: string;
  cover: string;
  description: string | null;
  categoryId: number | null;
  totalEpisodes: number;
  freeEpisodeCount: number;
  episodePriceCoin: number;
  vipDiscount: number;
  /** VIP 免费截止集数；`0` = 关闭（存量剧默认值） */
  vipFreeEpisodeCount: number;
  finishStatus: 'ONGOING' | 'FINISHED';
  playCount: number;
  favoriteCount: number;
  category: { name: string } | null;
  creator: { nickname: string };
  tags: { tag: { id: number; name: string } }[];
};

function makePrisma() {
  return {
    category: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    tag: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    drama: {
      findMany: vi.fn(async (): Promise<unknown[]> => []),
      count: vi.fn(async (): Promise<number> => 0),
      findFirst: vi.fn(async (): Promise<unknown> => null),
    },
    dramaEpisode: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    userFavorite: { findUnique: vi.fn(async (): Promise<unknown> => null) },
    episodeUnlock: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    playHistory: { findUnique: vi.fn(async (): Promise<unknown> => null) },
    // 点赞（集维度）—— 详情用它给每集算 `isLiked` 初值。
    // ⚠️ `user_like` **没有** `dramaId` 列，所以服务端走 `episode: { dramaId }` 关系过滤
    //    （不像 `episodeUnlock` 能直接按 `dramaId` 查）；同样一次查全装 Set。
    userLike: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  };
}

type PrismaMock = ReturnType<typeof makePrisma>;

/**
 * 当前登录用户的最小测试替身。
 *
 * ⚠️ `ContentService` 只读 `id` 与 `vipExpireAt` 两个字段（`canPlay` 也只用后者），
 *    所以这里不构造完整实体 —— 用 cast 明确这是替身，避免以后 User 表加列时
 *    这条测试莫名其妙地红掉。
 */
function currentUser(
  over: Partial<{ id: number; vipExpireAt: Date | null }> = {},
): CurrentUserEntity {
  return { id: 7, vipExpireAt: null, ...over } as unknown as CurrentUserEntity;
}

/**
 * 假的 `CosService` —— 只实现 `getSignedUrl`（`ContentService` 只用它一个）。
 *
 * 返回**绝对 URL**，形状与真实 COS 预签名一致（`https://<bucket>.cos...?sign=...`）。
 */
const fakeCos = {
  getSignedUrl: (key: string): string =>
    `https://cos.example.com/${key}?sign=test`,
};

/** `cover` 出口的期望值（走假 COS → 绝对 URL） */
const signedCover = (key: string): string => fakeCos.getSignedUrl(key);

function makeService(prisma: PrismaMock = makePrisma()) {
  return {
    prisma,
    service: new ContentService(
      prisma as unknown as PrismaService,
      fakeCos as unknown as CosService,
    ),
  };
}

/** 模拟 ValidationPipe：query 的字符串 → DTO */
function asQuery(raw: Record<string, unknown>): ListDramasDto {
  return plainToInstance(ListDramasDto, raw, { enableImplicitConversion: true });
}

function cardRow(over: Partial<CardRow> = {}): CardRow {
  return {
    id: 1,
    title: '逆袭人生',
    cover: 'cover/1/pic.jpg',
    description: '……',
    totalEpisodes: 100,
    freeEpisodeCount: 2,
    playCount: 15230,
    favoriteCount: 320,
    likeCount: 8900,
    finishStatus: 'FINISHED',
    category: { name: '逆袭' },
    publishedAt: new Date('2026-01-01T00:00:00Z'),
    ...over,
  };
}

function detailRow(over: Partial<DetailRow> = {}): DetailRow {
  return {
    id: 4485,
    title: '你好少年',
    cover: 'cover/4485/pic.jpg',
    description: null,
    categoryId: 1,
    totalEpisodes: 2,
    freeEpisodeCount: 1,
    episodePriceCoin: 38,
    // 0 折 = 会员免费 —— 保持既有「会员通看」断言的语义不变
    vipDiscount: 0,
    // 0 = 关闭 VIP 免费窗口（存量剧默认值，不改变既有断言语义）
    vipFreeEpisodeCount: 0,
    finishStatus: 'ONGOING',
    playCount: 1234,
    favoriteCount: 320,
    category: { name: '都市' },
    creator: { nickname: '某某工作室' },
    tags: [{ tag: { id: 3, name: '爽剧' } }],
    ...over,
  };
}

function episodeRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: 7279,
    epNo: 1,
    title: '第1集',
    durationMs: 95_000,
    isFree: true,
    likeCount: 120,
    commentCount: 8,
    ...over,
  };
}

/** 取某次 mock 调用的第一个参数（Prisma 的 args） */
function argOf(fn: { mock: { calls: unknown[][] } }, index = 0): any {
  return fn.mock.calls[index]?.[0];
}

// ────────────────────────── 分类 / 标签 ──────────────────────────

describe('ContentService.listCategories', () => {
  it('只查 ENABLED，排序 sort ASC, id ASC（与后台同口径）', async () => {
    const { prisma, service } = makeService();

    await service.listCategories();

    expect(prisma.category.findMany).toHaveBeenCalledWith({
      where: { status: 'ENABLED' },
      orderBy: [{ sort: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, icon: true, sort: true },
    });
  });

  it('字段只有 id/name/icon/sort —— **不返回 status**', async () => {
    const { prisma, service } = makeService();
    prisma.category.findMany.mockResolvedValueOnce([
      { id: 1, name: '逆袭', icon: 'https://x/1.png', sort: 0 },
      { id: 2, name: '都市', icon: null, sort: 1 },
    ]);

    const list = await service.listCategories();

    expect(list).toEqual([
      { id: 1, name: '逆袭', icon: 'https://x/1.png', sort: 0 },
      { id: 2, name: '都市', icon: null, sort: 1 },
    ]);
    expect(list[0]).not.toHaveProperty('status');
  });

  it('分类为空 → []（不是 null，也不报错）', async () => {
    const { service } = makeService();
    await expect(service.listCategories()).resolves.toEqual([]);
  });
});

describe('ContentService.listTags', () => {
  it('只查 ENABLED，排序 sort ASC, id ASC', async () => {
    const { prisma, service } = makeService();

    await service.listTags();

    expect(prisma.tag.findMany).toHaveBeenCalledWith({
      where: { status: 'ENABLED' },
      orderBy: [{ sort: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, sort: true },
    });
  });

  it('⚠️ **没有 `icon` 字段**（tag 表无该列）—— 连 null 占位都不给', async () => {
    const { prisma, service } = makeService();
    prisma.tag.findMany.mockResolvedValueOnce([{ id: 3, name: '爽剧', sort: 0 }]);

    const list = await service.listTags();

    expect(list).toEqual([{ id: 3, name: '爽剧', sort: 0 }]);
    expect(list[0]).not.toHaveProperty('icon');
    expect(Object.keys(list[0]!)).toEqual(['id', 'name', 'sort']);
  });
});

// ────────────────────────── 剧列表 ──────────────────────────

describe('ContentService.listDramas', () => {
  it('⚠️ 必须带可见性：APPROVED + ONLINE（findMany 与 count 同一份 where）', async () => {
    const { prisma, service } = makeService();

    await service.listDramas(asQuery({}));

    const where = argOf(prisma.drama.findMany).where;
    expect(where).toMatchObject({
      auditStatus: 'APPROVED',
      shelfStatus: 'ONLINE',
    });
    expect(argOf(prisma.drama.count).where).toEqual(where);
  });

  it('不传筛选条件时 where 里**没有** categoryId / tags', async () => {
    const { prisma, service } = makeService();

    await service.listDramas(asQuery({}));

    const where = argOf(prisma.drama.findMany).where;
    expect(where).not.toHaveProperty('categoryId');
    expect(where).not.toHaveProperty('tags');
  });

  it('categoryId 生效（直接过滤 drama 列）', async () => {
    const { prisma, service } = makeService();

    await service.listDramas(asQuery({ categoryId: '3' }));

    expect(argOf(prisma.drama.findMany).where).toMatchObject({
      categoryId: 3,
      auditStatus: 'APPROVED',
      shelfStatus: 'ONLINE',
    });
  });

  it('tagId 生效（走多对多关系条件 `tags.some`，不是 drama 表的列）', async () => {
    const { prisma, service } = makeService();

    await service.listDramas(asQuery({ tagId: '7' }));

    expect(argOf(prisma.drama.findMany).where).toMatchObject({
      tags: { some: { tagId: 7 } },
    });
  });

  it('筛选与分页正交：categoryId + tagId + sort + 分页同时生效', async () => {
    const { prisma, service } = makeService();

    await service.listDramas(
      asQuery({
        categoryId: '1',
        tagId: '3',
        sort: 'hot',
        page: '2',
        pageSize: '10',
      }),
    );

    const args = argOf(prisma.drama.findMany);
    expect(args.where).toMatchObject({
      auditStatus: 'APPROVED',
      shelfStatus: 'ONLINE',
      categoryId: 1,
      tags: { some: { tagId: 3 } },
    });
    expect(args.orderBy).toEqual([{ playCount: 'desc' }, { id: 'desc' }]);
    expect(args.skip).toBe(10);
    expect(args.take).toBe(10);
  });

  describe('sort 三档口径（§2.2）', () => {
    it('不传 = default：sort DESC, publishedAt DESC, id DESC', async () => {
      const { prisma, service } = makeService();

      await service.listDramas(asQuery({}));

      expect(argOf(prisma.drama.findMany).orderBy).toEqual([
        { sort: 'desc' },
        { publishedAt: 'desc' },
        { id: 'desc' },
      ]);
    });

    it('hot：playCount DESC, id DESC', async () => {
      const { prisma, service } = makeService();

      await service.listDramas(asQuery({ sort: 'hot' }));

      expect(argOf(prisma.drama.findMany).orderBy).toEqual([
        { playCount: 'desc' },
        { id: 'desc' },
      ]);
    });

    it('newest：publishedAt DESC, id DESC', async () => {
      const { prisma, service } = makeService();

      await service.listDramas(asQuery({ sort: 'newest' }));

      expect(argOf(prisma.drama.findMany).orderBy).toEqual([
        { publishedAt: 'desc' },
        { id: 'desc' },
      ]);
    });

    it('⚠️ 每个口径都有 `id DESC` 兜底（没有它翻页会重复/漏项）', async () => {
      const { prisma, service } = makeService();

      for (const sort of ['default', 'hot', 'newest'] as const) {
        prisma.drama.findMany.mockClear();
        await service.listDramas(asQuery({ sort }));
        const orderBy = argOf(prisma.drama.findMany).orderBy as unknown[];
        expect(orderBy[orderBy.length - 1]).toEqual({ id: 'desc' });
      }
    });

    it('⚠️ 不是后台口径（后台是 sort DESC, createdAt DESC）', async () => {
      const { prisma, service } = makeService();

      await service.listDramas(asQuery({}));

      expect(argOf(prisma.drama.findMany).orderBy).not.toContainEqual({
        createdAt: 'desc',
      });
    });
  });

  it('响应是 {list,total,page,pageSize}，**无 totalPages**；total 来自 count 不是数组长度', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findMany.mockResolvedValueOnce([
      cardRow({ id: 1 }),
      cardRow({ id: 2, title: '都市神医', category: null, description: null }),
    ]);
    prisma.drama.count.mockResolvedValueOnce(137);

    const result = await service.listDramas(asQuery({ page: '1', pageSize: '20' }));

    expect(result).toEqual({
      list: [
        {
          id: 1,
          title: '逆袭人生',
          cover: signedCover('cover/1/pic.jpg'),
          description: '……',
          categoryName: '逆袭',
          totalEpisodes: 100,
          freeEpisodeCount: 2,
          playCount: 15230,
          favoriteCount: 320,
          likeCount: 8900,
          finishStatus: 'FINISHED',
        },
        {
          id: 2,
          title: '都市神医',
          cover: signedCover('cover/1/pic.jpg'),
          description: null,
          categoryName: null,
          totalEpisodes: 100,
          freeEpisodeCount: 2,
          playCount: 15230,
          favoriteCount: 320,
          likeCount: 8900,
          finishStatus: 'FINISHED',
        },
      ],
      total: 137,
      page: 1,
      pageSize: 20,
    });
    expect(result).not.toHaveProperty('totalPages');
  });

  it('⚠️ 卡片里**没有 videoUrl / 单集定价 / 剧集数据**', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findMany.mockResolvedValueOnce([cardRow()]);

    const result = await service.listDramas(asQuery({}));

    const json = JSON.stringify(result);
    expect(json).not.toContain('videoUrl');
    expect(json).not.toContain('episodePriceCoin');
    expect(json).not.toContain('hlsKey');
  });

  it('categoryName 用 include 取（不是逐条查分类 → 无 N+1）', async () => {
    const { prisma, service } = makeService();

    await service.listDramas(asQuery({}));

    expect(argOf(prisma.drama.findMany).include).toEqual({
      category: { select: { name: true } },
    });
  });
});

// ────────────────────────── 剧详情 ──────────────────────────

describe('ContentService.getDrama', () => {
  it('⚠️ 不存在 / 未过审 / 已下架统一 20601（where 里带可见性）', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValue(null);

    await expect(service.getDrama(null, 4485)).rejects.toBeInstanceOf(
      BizException,
    );
    await expect(service.getDrama(null, 4485)).rejects.toMatchObject({
      code: 20601,
    });

    expect(argOf(prisma.drama.findFirst).where).toEqual({
      id: 4485,
      auditStatus: 'APPROVED',
      shelfStatus: 'ONLINE',
    });
  });

  it('未上线（OFFLINE）的剧查不到 → 20601（判据是 where，不是事后 if）', async () => {
    const { prisma, service } = makeService();
    // 未上线剧的 where 不匹配 → 返回 null
    prisma.drama.findFirst.mockResolvedValueOnce(null);

    await expect(service.getDrama(null, 99)).rejects.toMatchObject({
      code: 20601,
    });
  });

  it('⚠️ 剧集只查 `shelfStatus: ONLINE`，且 select 里没有 videoUrl / hlsKey / videoSize', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([episodeRow()]);

    await service.getDrama(null, 4485);

    const args = argOf(prisma.dramaEpisode.findMany);
    expect(args.where).toEqual({ dramaId: 4485, shelfStatus: 'ONLINE' });
    expect(args.orderBy).toEqual({ epNo: 'asc' });
    expect(args.select).not.toHaveProperty('videoUrl');
    expect(args.select).not.toHaveProperty('hlsKey');
    expect(args.select).not.toHaveProperty('videoSize');
  });

  it('响应体里**绝不出现 videoUrl**', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([
      episodeRow({ id: 7279, epNo: 1, isFree: true }),
      episodeRow({ id: 7280, epNo: 2, isFree: false }),
    ]);

    const vo = await service.getDrama(null, 4485);

    expect(JSON.stringify(vo)).not.toContain('videoUrl');
  });

  it('⚠️ episodes 不按 totalEpisodes 补齐（增量集未过审 → 数组比 totalEpisodes 短）', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(
      detailRow({ totalEpisodes: 100, freeEpisodeCount: 1 }),
    );
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([
      episodeRow({ id: 7279, epNo: 1, isFree: true }),
    ]);

    const vo = await service.getDrama(null, 4485);

    expect(vo.totalEpisodes).toBe(100);
    expect(vo.episodes).toHaveLength(1);
    expect(vo.episodes.map((e) => e.id)).toEqual([7279]);
  });

  it('episodes 元素字段与契约一致（含 canPlay），无多余字段', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([episodeRow()]);

    const vo = await service.getDrama(null, 4485);

    expect(Object.keys(vo.episodes[0]!).sort()).toEqual(
      [
        'canPlay',
        'commentCount',
        'durationMs',
        'epNo',
        'id',
        'isFree',
        'isLiked',
        'likeCount',
        'title',
      ].sort(),
    );
  });

  it('⚠️ `episodes[].isLiked` 未登录为 null（不是 false）—— 与 isFavorite 同口径', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([episodeRow()]);

    const vo = await service.getDrama(null, 4485);

    // `null` 才能让客户端区分「没登录」与「没点赞」；给 `false` 会渲染成「未点赞」
    expect(vo.episodes[0]!.isLiked).toBeNull();
    // 匿名时**不该**去查点赞表（少一次无意义的库往返）
    expect(prisma.userLike.findMany).not.toHaveBeenCalled();
  });

  it('⚠️ `episodes[].isLiked` 已登录时按 user_like 逐集判定（初值来源）', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([
      episodeRow({ id: 7279 }),
      episodeRow({ id: 7280, epNo: 2 }),
    ]);
    // 只赞过第 1 集
    prisma.userLike.findMany.mockResolvedValueOnce([{ episodeId: 7279 }]);

    const vo = await service.getDrama(currentUser(), 4485);

    expect(vo.episodes[0]!.isLiked).toBe(true);
    expect(vo.episodes[1]!.isLiked).toBe(false);
    // 装 Set 一次查全：**不按集数发查询**（2 集也只有 1 次）
    expect(prisma.userLike.findMany).toHaveBeenCalledTimes(1);
  });

  it('tags 只映射 {id,name}（不是整行 tag）', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([]);

    const vo = await service.getDrama(null, 4485);

    expect(vo.tags).toEqual([{ id: 3, name: '爽剧' }]);
    expect(vo.tags[0]).not.toHaveProperty('icon');
  });

  describe('未登录（匿名）', () => {
    it('⚠️ isFavorite 是 `null` **不是 false**；resume 为 null', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
      prisma.dramaEpisode.findMany.mockResolvedValueOnce([]);

      const vo = await service.getDrama(null, 4485);

      expect(vo.isFavorite).toBeNull();
      expect(vo.resumeEpisodeId).toBeNull();
      expect(vo.resumeProgressMs).toBeNull();
    });

    it('不查任何用户维度的表（favorite / unlock / history 一次都不调）', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
      prisma.dramaEpisode.findMany.mockResolvedValueOnce([]);

      await service.getDrama(null, 4485);

      expect(prisma.userFavorite.findUnique).not.toHaveBeenCalled();
      expect(prisma.episodeUnlock.findMany).not.toHaveBeenCalled();
      expect(prisma.playHistory.findUnique).not.toHaveBeenCalled();
    });

    it('免费集 canPlay=true，非免费集 canPlay=false', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
      prisma.dramaEpisode.findMany.mockResolvedValueOnce([
        episodeRow({ id: 7279, epNo: 1, isFree: true }),
        episodeRow({ id: 7280, epNo: 2, isFree: false }),
      ]);

      const vo = await service.getDrama(null, 4485);

      expect(vo.episodes[0]!.canPlay).toBe(true);
      expect(vo.episodes[1]!.canPlay).toBe(false);
    });
  });

  describe('已登录', () => {
    const user = currentUser();

    it('收藏过 → true；没收藏 → false（不是 null）', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findFirst.mockResolvedValue(detailRow());
      prisma.dramaEpisode.findMany.mockResolvedValue([]);
      prisma.userFavorite.findUnique
        .mockResolvedValueOnce({ id: 1 })
        .mockResolvedValueOnce(null);

      const favorited = await service.getDrama(user, 4485);
      expect(favorited.isFavorite).toBe(true);

      const notFavorited = await service.getDrama(user, 4485);
      expect(notFavorited.isFavorite).toBe(false);
    });

    it('金币解锁过的集 → canPlay=true（一次查全 Set，不在循环里查库）', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
      prisma.dramaEpisode.findMany.mockResolvedValueOnce([
        episodeRow({ id: 7279, epNo: 1, isFree: true }),
        episodeRow({ id: 7280, epNo: 2, isFree: false }),
      ]);
      prisma.episodeUnlock.findMany.mockResolvedValueOnce([{ episodeId: 7280 }]);

      const vo = await service.getDrama(user, 4485);

      expect(vo.episodes[1]!.canPlay).toBe(true);
      expect(prisma.episodeUnlock.findMany).toHaveBeenCalledTimes(1);
      expect(argOf(prisma.episodeUnlock.findMany)).toEqual({
        where: { userId: 7, dramaId: 4485 },
        select: { episodeId: true },
      });
    });

    it('VIP 有效期内 → 所有非免费集 canPlay=true', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
      prisma.dramaEpisode.findMany.mockResolvedValueOnce([
        episodeRow({ id: 7280, epNo: 2, isFree: false }),
      ]);

      const vo = await service.getDrama(
        currentUser({ vipExpireAt: new Date(Date.now() + 86_400_000) }),
        4485,
      );

      expect(vo.episodes[0]!.canPlay).toBe(true);
    });

    it('⚠️ VIP 已过期 → canPlay=false（实时判定，不缓存）', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
      prisma.dramaEpisode.findMany.mockResolvedValueOnce([
        episodeRow({ id: 7280, epNo: 2, isFree: false }),
      ]);

      const vo = await service.getDrama(
        currentUser({ vipExpireAt: new Date(Date.now() - 86_400_000) }),
        4485,
      );

      expect(vo.episodes[0]!.canPlay).toBe(false);
    });

    it('⚠️ VIP 免费窗口（vipFreeEpisodeCount=4）：epNo 3 会员可看、非会员不可看', async () => {
      const { prisma, service } = makeService();
      // 10 折 = 会员无折扣 → 只有窗口能放行（证明不是旧的 0 折分支在起作用）
      prisma.drama.findFirst.mockResolvedValue(
        detailRow({
          episodePriceCoin: 88,
          vipDiscount: 10,
          vipFreeEpisodeCount: 4,
        }),
      );
      prisma.dramaEpisode.findMany.mockResolvedValue([
        episodeRow({ id: 7281, epNo: 3, isFree: false }),
      ]);

      const vip = await service.getDrama(
        currentUser({ vipExpireAt: new Date(Date.now() + 86_400_000) }),
        4485,
      );
      const anon = await service.getDrama(null, 4485);

      expect(vip.episodes[0]!.canPlay).toBe(true);
      expect(anon.episodes[0]!.canPlay).toBe(false);
    });

    it('⚠️ VIP 窗口外（epNo 5 > vipFreeEpisodeCount=4）→ 会员也锁', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findFirst.mockResolvedValue(
        detailRow({
          episodePriceCoin: 88,
          vipDiscount: 10,
          vipFreeEpisodeCount: 4,
        }),
      );
      prisma.dramaEpisode.findMany.mockResolvedValue([
        episodeRow({ id: 7283, epNo: 5, isFree: false }),
      ]);

      const vo = await service.getDrama(
        currentUser({ vipExpireAt: new Date(Date.now() + 86_400_000) }),
        4485,
      );

      expect(vo.episodes[0]!.canPlay).toBe(false);
    });

    it('续播位置来自 play_history（无记录时 null）', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
      prisma.dramaEpisode.findMany.mockResolvedValueOnce([]);
      prisma.playHistory.findUnique.mockResolvedValueOnce({
        episodeId: 7279,
        progressMs: 42_000,
      });

      const vo = await service.getDrama(user, 4485);

      expect(vo.resumeEpisodeId).toBe(7279);
      expect(vo.resumeProgressMs).toBe(42_000);
      expect(argOf(prisma.playHistory.findUnique)).toEqual({
        where: { userId_dramaId: { userId: 7, dramaId: 4485 } },
        select: { episodeId: true, progressMs: true },
      });
    });
  });

  it('⚠️ 详情下发会员折扣与会员价：vipDiscount=9、episodePriceCoin=38 → vipPriceCoin=34', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(
      detailRow({ episodePriceCoin: 38, vipDiscount: 9 }),
    );
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([]);

    const vo = await service.getDrama(null, 4485);

    expect(vo.vipDiscount).toBe(9);
    // floor(38 × 9 / 10) = 34.2 → **向下取整** 34（不是四舍五入的 34 之外任何值）
    expect(vo.vipPriceCoin).toBe(34);
    expect(vo.episodePriceCoin).toBe(38); // 原价字段语义不变
  });

  it('⚠️ 详情下发 VIP 免费截止集数（客户端据此渲染「会员免费」标记）', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(
      detailRow({ vipFreeEpisodeCount: 4 }),
    );
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([]);

    const vo = await service.getDrama(null, 4485);

    expect(vo.vipFreeEpisodeCount).toBe(4);
  });

  it('详情字段与契约一一对应（不多不少）', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([]);

    const vo = await service.getDrama(null, 4485);

    expect(vo).toEqual({
      id: 4485,
      title: '你好少年',
      cover: signedCover('cover/4485/pic.jpg'),
      description: null,
      categoryId: 1,
      categoryName: '都市',
      tags: [{ id: 3, name: '爽剧' }],
      totalEpisodes: 2,
      freeEpisodeCount: 1,
      episodePriceCoin: 38,
      // 存量 / 未配置折扣的剧：0 折 = 会员免费（上线前后体验一致）
      vipDiscount: 0,
      vipFreeEpisodeCount: 0,
      vipPriceCoin: 0,
      finishStatus: 'ONGOING',
      playCount: 1234,
      favoriteCount: 320,
      isFavorite: null,
      creatorName: '某某工作室',
      resumeEpisodeId: null,
      resumeProgressMs: null,
      episodes: [],
    });
    // 详情**没有** likeCount / commentCount（那是列表卡片与集维度的字段）
    expect(vo).not.toHaveProperty('likeCount');
    expect(vo).not.toHaveProperty('commentCount');
  });

  it('⚠️ `favoriteCount` 与列表卡片**同源同值**（都是 `drama.favorite_count`）', async () => {
    const { prisma, service } = makeService();
    // 同一部剧：列表卡片 vs 详情，两边都取 320
    prisma.drama.findMany.mockResolvedValueOnce([
      cardRow({ id: 4485, favoriteCount: 320 }),
    ]);
    prisma.drama.findFirst.mockResolvedValueOnce(detailRow({ favoriteCount: 320 }));
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([]);

    const { list } = await service.listDramas(asQuery({}));
    const detail = await service.getDrama(null, 4485);

    expect(list[0]!.favoriteCount).toBe(320);
    expect(detail.favoriteCount).toBe(320);
    expect(detail.favoriteCount).toBe(list[0]!.favoriteCount);

    // ⚠️ 恒为整数、**无 null**（`null` 语义只属于 `isFavorite`）
    expect(Number.isInteger(detail.favoriteCount)).toBe(true);
    expect(detail.favoriteCount).not.toBeNull();
  });

  it('`favoriteCount` 与登录态无关（匿名 / 已登录都得同一份整剧总数）', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValue(detailRow({ favoriteCount: 7 }));
    prisma.dramaEpisode.findMany.mockResolvedValue([]);

    const anon = await service.getDrama(null, 4485);
    const loggedIn = await service.getDrama(currentUser(), 4485);

    expect(anon.favoriteCount).toBe(7);
    expect(loggedIn.favoriteCount).toBe(7);
    // 登录态只影响 isFavorite，不影响 favoriteCount
    expect(anon.isFavorite).toBeNull();
    expect(loggedIn.isFavorite).toBe(false);
  });
});

// ────────────────────────── 榜单 ──────────────────────────

describe('ContentService.listRankings', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('返回**裸数组**，元素与列表卡片同构，且**没有 rank**', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findMany.mockResolvedValueOnce([cardRow({ id: 1 })]);

    const list = await service.listRankings('hot', 20);

    expect(Array.isArray(list)).toBe(true);
    expect(list[0]).not.toHaveProperty('rank');
    expect(list[0]).toEqual({
      id: 1,
      title: '逆袭人生',
      cover: signedCover('cover/1/pic.jpg'),
      description: '……',
      categoryName: '逆袭',
      totalEpisodes: 100,
      freeEpisodeCount: 2,
      playCount: 15230,
      favoriteCount: 320,
      likeCount: 8900,
      finishStatus: 'FINISHED',
    });
  });

  it('⚠️ hot 口径 = playCount DESC, id DESC（与 /dramas?sort=hot 逐字相同）', async () => {
    const { prisma, service } = makeService();
    const query = asQuery({ sort: 'hot' });
    prisma.drama.findMany.mockResolvedValue([]);

    await service.listDramas(query);
    const listOrder = argOf(prisma.drama.findMany).orderBy;

    prisma.drama.findMany.mockClear();
    await service.listRankings('hot', 20);
    const rankOrder = argOf(prisma.drama.findMany).orderBy;

    expect(rankOrder).toEqual(listOrder);
    expect(rankOrder).toEqual([{ playCount: 'desc' }, { id: 'desc' }]);
  });

  it('⚠️ newest 口径 = publishedAt DESC, id DESC（与 /dramas?sort=newest 逐字相同）', async () => {
    const { prisma, service } = makeService();
    const query = asQuery({ sort: 'newest' });
    prisma.drama.findMany.mockResolvedValue([]);

    await service.listDramas(query);
    const listOrder = argOf(prisma.drama.findMany).orderBy;

    prisma.drama.findMany.mockClear();
    await service.listRankings('newest', 20);
    const rankOrder = argOf(prisma.drama.findMany).orderBy;

    expect(rankOrder).toEqual(listOrder);
  });

  it('每个榜单都带可见性（只含已上线已过审）', async () => {
    const { prisma, service } = makeService();

    for (const type of ['hot', 'newest', 'finished', 'rising'] as const) {
      prisma.drama.findMany.mockClear();
      await service.listRankings(type, 20);
      expect(argOf(prisma.drama.findMany).where).toMatchObject({
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });
    }
  });

  it('finished 只取 finishStatus = FINISHED，排序 playCount DESC', async () => {
    const { prisma, service } = makeService();

    await service.listRankings('finished', 20);

    expect(argOf(prisma.drama.findMany).where).toEqual({
      auditStatus: 'APPROVED',
      shelfStatus: 'ONLINE',
      finishStatus: 'FINISHED',
    });
    expect(argOf(prisma.drama.findMany).orderBy).toEqual([
      { playCount: 'desc' },
      { id: 'desc' },
    ]);
  });

  it('只取前 100 名入库缓存（limit 只做切片）', async () => {
    const { prisma, service } = makeService();

    await service.listRankings('hot', 20);

    expect(argOf(prisma.drama.findMany).take).toBe(100);
  });

  it('limit 生效：只返回前 limit 条', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findMany.mockResolvedValueOnce(
      Array.from({ length: 10 }, (_, i) => cardRow({ id: i + 1 })),
    );

    await expect(service.listRankings('hot', 3)).resolves.toHaveLength(3);
  });

  it('limit 超过上限 100 → 夹到 100（不是报错）', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findMany.mockResolvedValueOnce(
      Array.from({ length: 150 }, (_, i) => cardRow({ id: i + 1 })),
    );

    await expect(service.listRankings('hot', 999)).resolves.toHaveLength(100);
  });

  describe('rising：历史日均速度（§5.5，只此一处定义）', () => {
    it('按 playCount / max(1, daysSince(publishedAt)) 降序', async () => {
      const { prisma, service } = makeService();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-11T00:00:00Z'));

      const day = 24 * 60 * 60 * 1000;
      const now = Date.now();
      prisma.drama.findMany.mockResolvedValueOnce([
        // 上线 100 天、总播放 1000 → 日均 10
        cardRow({
          id: 1,
          playCount: 1000,
          publishedAt: new Date(now - 100 * day),
        }),
        // 上线 3 天、总播放 900 → 日均 300（应排第一）
        cardRow({
          id: 2,
          playCount: 900,
          publishedAt: new Date(now - 3 * day),
        }),
        // 没有发布日期 → 0（不霸榜）
        cardRow({ id: 3, playCount: 9999, publishedAt: null }),
      ]);

      const list = await service.listRankings('rising', 20);

      expect(list.map((d) => d.id)).toEqual([2, 1, 3]);
    });

    it('日均相同时按 id DESC 兜底（保证翻页/重复请求次序稳定）', async () => {
      const { prisma, service } = makeService();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-11T00:00:00Z'));

      const day = 24 * 60 * 60 * 1000;
      const now = Date.now();
      prisma.drama.findMany.mockResolvedValueOnce([
        cardRow({
          id: 10,
          playCount: 100,
          publishedAt: new Date(now - 10 * day),
        }),
        cardRow({
          id: 20,
          playCount: 100,
          publishedAt: new Date(now - 10 * day),
        }),
      ]);

      const list = await service.listRankings('rising', 20);

      expect(list.map((d) => d.id)).toEqual([20, 10]);
    });

    it('⚠️ 是「历史日均」不是「近 7 天增量」：老剧日均更高就排在前面', async () => {
      const { prisma, service } = makeService();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-11T00:00:00Z'));

      const day = 24 * 60 * 60 * 1000;
      const now = Date.now();
      prisma.drama.findMany.mockResolvedValueOnce([
        // 上线 100 天、总播放 10 万 → 日均 1000
        cardRow({
          id: 1,
          playCount: 100_000,
          publishedAt: new Date(now - 100 * day),
        }),
        // 上线 3 天、总播放 2000 → 日均 667
        cardRow({
          id: 2,
          playCount: 2000,
          publishedAt: new Date(now - 3 * day),
        }),
      ]);

      const list = await service.listRankings('rising', 20);

      expect(list.map((d) => d.id)).toEqual([1, 2]);
    });

    it('刚上线（<1 天）按 1 天算，不除以 0', async () => {
      const { prisma, service } = makeService();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-11T12:00:00Z'));

      const now = Date.now();
      prisma.drama.findMany.mockResolvedValueOnce([
        cardRow({ id: 1, playCount: 100, publishedAt: new Date(now - 1000) }),
        cardRow({
          id: 2,
          playCount: 99,
          publishedAt: new Date(now - 10 * 24 * 60 * 60 * 1000),
        }),
      ]);

      const list = await service.listRankings('rising', 20);

      expect(list.map((d) => d.id)).toEqual([1, 2]);
    });
  });

  describe('5 分钟缓存', () => {
    it('TTL 内重复请求不查库', async () => {
      const { prisma, service } = makeService();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-11T00:00:00Z'));
      prisma.drama.findMany.mockResolvedValue([cardRow()]);

      await service.listRankings('hot', 20);
      await service.listRankings('hot', 20);

      expect(prisma.drama.findMany).toHaveBeenCalledTimes(1);
    });

    it('超过 5 分钟后重新查库', async () => {
      const { prisma, service } = makeService();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-11T00:00:00Z'));
      prisma.drama.findMany.mockResolvedValue([cardRow()]);

      await service.listRankings('hot', 20);
      vi.setSystemTime(new Date('2026-04-11T00:05:01Z'));
      await service.listRankings('hot', 20);

      expect(prisma.drama.findMany).toHaveBeenCalledTimes(2);
    });

    it('缓存按 type 隔离（hot 的结果不会端给 newest）', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([]);

      await service.listRankings('hot', 20);
      await service.listRankings('newest', 20);

      expect(prisma.drama.findMany).toHaveBeenCalledTimes(2);
      expect(argOf(prisma.drama.findMany, 1).orderBy).toEqual([
        { publishedAt: 'desc' },
        { id: 'desc' },
      ]);
    });

    it('四个 type 都能返回（含空榜单 → []）', async () => {
      const { service } = makeService();

      for (const type of RANKING_TYPES) {
        await expect(
          service.listRankings(type as RankingType, 20),
        ).resolves.toEqual([]);
      }
    });
  });
});

// ────────────────────────── cover 签名（S1-1b / task-10） ──────────────────────────

/**
 * ⚠️ 这是一个**跨模块缺陷**的回归守卫。
 *
 * 契约四处示例（`c03-content.md:35,44,88,93`）都写 `"cover": "https://..."`，
 * 而库里的值是桶内相对 key（`cover/162/xxx.jpg`）—— 桶是私有读写，
 * 直接吐 key 会让 App 的剧场 / 榜单 / 详情 / 推荐页**封面全部裂图**。
 * 口径必须与 `play.service.ts` 的观看历史 `cover` 一致（同一个 `buildSliceSigner`）。
 */
describe('⚠️ cover 必须签名成绝对 URL（task-10）', () => {
  it('列表：cover 是绝对 URL，**不是**库里的相对 key', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findMany.mockResolvedValueOnce([cardRow()]);

    const { list } = await service.listDramas(asQuery({}));

    expect(list[0]!.cover).toBe(signedCover('cover/1/pic.jpg'));
    expect(list[0]!.cover).toMatch(/^https?:\/\//);
    expect(list[0]!.cover).not.toBe('cover/1/pic.jpg');
  });

  it('榜单：cover 同样签名（裸数组元素与列表卡片同构）', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findMany.mockResolvedValueOnce([cardRow()]);

    const list = await service.listRankings('hot', 20);

    expect(list[0]!.cover).toBe(signedCover('cover/1/pic.jpg'));
    expect(list[0]!.cover).toMatch(/^https?:\/\//);
  });

  it('详情：cover 同样签名', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findFirst.mockResolvedValueOnce(detailRow());
    prisma.dramaEpisode.findMany.mockResolvedValueOnce([]);

    const vo = await service.getDrama(null, 4485);

    expect(vo.cover).toBe(signedCover('cover/4485/pic.jpg'));
    expect(vo.cover).toMatch(/^https?:\/\//);
    expect(vo.cover).not.toBe('cover/4485/pic.jpg');
  });

  it('空封面（`\'\'`）→ `null`，**不给空字符串**（列表 / 榜单 / 详情三处一致）', async () => {
    const { prisma, service } = makeService();
    prisma.drama.findMany.mockResolvedValue([cardRow({ cover: '' })]);
    prisma.drama.findFirst.mockResolvedValue(detailRow({ cover: '' }));
    prisma.dramaEpisode.findMany.mockResolvedValue([]);

    const { list } = await service.listDramas(asQuery({}));
    expect(list[0]!.cover).toBeNull();

    const ranking = await service.listRankings('hot', 20);
    expect(ranking[0]!.cover).toBeNull();

    const vo = await service.getDrama(null, 4485);
    expect(vo.cover).toBeNull();
  });

  it('配了 CDN_BASE + CDN_AUTH_KEY 时走 CDN TypeD 分支，仍是绝对 URL', async () => {
    vi.stubEnv('CDN_BASE', 'https://cdn.example.com');
    vi.stubEnv('CDN_AUTH_KEY', 'secret');
    try {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValueOnce([cardRow()]);

      const { list } = await service.listDramas(asQuery({}));

      // 签名形状：<base>/<uri>?sign=<md5 32 位>&t=<秒级时间戳>
      expect(list[0]!.cover).toMatch(
        /^https:\/\/cdn\.example\.com\/cover\/1\/pic\.jpg\?sign=[0-9a-f]{32}&t=\d+$/,
      );
    } finally {
      // 还原成文件级钉死的 COS 模式（避免污染后续用例）
      vi.stubEnv('CDN_BASE', '');
      vi.stubEnv('CDN_AUTH_KEY', '');
    }
  });
});
