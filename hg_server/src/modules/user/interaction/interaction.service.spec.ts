import { describe, expect, it } from 'vitest';

import type { SensitiveWordService } from '../../../common/config/sensitive-word.service.js';
import type { SysConfigService } from '../../../common/config/sys-config.service.js';
import { CommentTransitionService } from '../../../common/comment/comment-transition.service.js';
import { EC } from '../../../common/constants/error-code.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import type { CosService } from '../../../common/storage/cos.service.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { UserInteractionService } from './interaction.service.js';
import {
  ListCommentsDto,
  ListFavoritesDto,
  type CreateCommentDto,
  type CreateReportDto,
} from './dto/interaction.dto.js';

/**
 * c06-interaction 单测（**不连库**）。
 *
 * ⚠️ 这里的 `$transaction` 是**模拟事务**：进入时给内存库拍快照，回调抛错就整体还原
 *    → 因此能真正验证「计数与增删**是否在同一事务里**」（写在事务外的副作用不会被还原，
 *    断言就会红）。
 *
 * ⚠️ 事务在 fake 里**串行执行**（模拟数据库行锁），所以「并发 10 次收藏只 +1」
 *    这类断言是确定性的。
 *
 * ⚠️ 封面：`buildSliceSigner` 在**构造时**读 `CDN_BASE` / `CDN_AUTH_KEY`，
 *    本文件先清空它们，走 COS 预签名那条路（断言才稳定）。
 */

process.env['CDN_BASE'] = '';
process.env['CDN_AUTH_KEY'] = '';

// ────────────────────────── 内存库 fake ──────────────────────────

interface DramaRow {
  id: number;
  title: string;
  cover: string;
  description: string | null;
  totalEpisodes: number;
  freeEpisodeCount: number;
  playCount: number;
  favoriteCount: number;
  likeCount: number;
  commentCount: number;
  finishStatus: 'ONGOING' | 'FINISHED';
  shelfStatus: 'ONLINE' | 'OFFLINE';
  auditStatus: 'APPROVED' | 'PENDING';
  category: { name: string } | null;
}

interface EpisodeRow {
  id: number;
  dramaId: number;
  likeCount: number;
  commentCount: number;
  shelfStatus: 'ONLINE' | 'OFFLINE';
  auditStatus: 'APPROVED' | 'PENDING';
  mediaStatus: 'READY' | 'PENDING';
}

interface CommentRow {
  id: number;
  userId: number;
  episodeId: number;
  content: string;
  likeCount: number;
  status: 'NORMAL' | 'HIDDEN' | 'DELETED';
  createdAt: Date;
}

interface UserRow {
  id: number;
  nickname: string;
  avatar: string | null;
}

interface Store {
  dramas: Map<number, DramaRow>;
  episodes: Map<number, EpisodeRow>;
  users: Map<number, UserRow>;
  favorites: Map<string, { userId: number; dramaId: number; createdAt: Date }>;
  likes: Map<string, { userId: number; episodeId: number; createdAt: Date }>;
  comments: Map<number, CommentRow>;
  commentLikes: Map<string, { userId: number; commentId: number; createdAt: Date }>;
  reports: Map<string, { reporterId: number; targetType: string; targetId: number; reason: string; description: string | null }>;
  nextId: number;
}

function emptyStore(): Store {
  return {
    dramas: new Map(),
    episodes: new Map(),
    users: new Map(),
    favorites: new Map(),
    likes: new Map(),
    comments: new Map(),
    commentLikes: new Map(),
    reports: new Map(),
    nextId: 1000,
  };
}

function cloneStore(s: Store): Store {
  return {
    dramas: new Map([...s.dramas].map(([k, v]) => [k, { ...v, category: v.category }])),
    episodes: new Map([...s.episodes].map(([k, v]) => [k, { ...v }])),
    users: new Map([...s.users].map(([k, v]) => [k, { ...v }])),
    favorites: new Map([...s.favorites].map(([k, v]) => [k, { ...v }])),
    likes: new Map([...s.likes].map(([k, v]) => [k, { ...v }])),
    comments: new Map([...s.comments].map(([k, v]) => [k, { ...v }])),
    commentLikes: new Map([...s.commentLikes].map(([k, v]) => [k, { ...v }])),
    reports: new Map([...s.reports].map(([k, v]) => [k, { ...v }])),
    nextId: s.nextId,
  };
}

function restoreStore(target: Store, snapshot: Store): void {
  target.dramas = snapshot.dramas;
  target.episodes = snapshot.episodes;
  target.users = snapshot.users;
  target.favorites = snapshot.favorites;
  target.likes = snapshot.likes;
  target.comments = snapshot.comments;
  target.commentLikes = snapshot.commentLikes;
  target.reports = snapshot.reports;
  target.nextId = snapshot.nextId;
}

function p2002(): Error & { code: string } {
  const e = new Error('Unique constraint failed') as Error & { code: string };
  e.code = 'P2002';
  return e;
}

function project<T extends Record<string, unknown>>(
  row: T,
  select?: Record<string, boolean>,
): Record<string, unknown> {
  if (!select) return { ...row };
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(select)) if (select[key]) out[key] = row[key];
  return out;
}

/** 支持 `{ increment: n }` / `{ decrement: n }` 与直接赋值 */
function applyData(row: Record<string, unknown>, data: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === 'object' && 'increment' in value) {
      row[key] = ((row[key] as number) ?? 0) + (value as { increment: number }).increment;
    } else if (value !== null && typeof value === 'object' && 'decrement' in value) {
      row[key] = ((row[key] as number) ?? 0) - (value as { decrement: number }).decrement;
    } else {
      row[key] = value;
    }
  }
}

interface FakePrismaOptions {
  /** 让评论插入抛错（验「用户自删失败要回滚」这条 S2 核心断言） */
  failOnCommentCreate?: boolean;
}

function makeFake(store: Store, opts: FakePrismaOptions = {}) {
  let inTx = Promise.resolve();

  const db = {
    drama: {
      findFirst: async ({
        where,
      }: {
        where: { id: number; shelfStatus?: string; auditStatus?: string };
      }) => {
        const row = store.dramas.get(where.id);
        if (!row) return null;
        if (where.shelfStatus && row.shelfStatus !== where.shelfStatus) return null;
        if (where.auditStatus && row.auditStatus !== where.auditStatus) return null;
        return { id: row.id };
      },
      findUnique: async ({ where, select }: { where: { id: number }; select?: Record<string, boolean> }) => {
        const row = store.dramas.get(where.id);
        return row ? (project(row as unknown as Record<string, unknown>, select) as { favoriteCount?: number }) : null;
      },
      update: async ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => {
        const row = store.dramas.get(where.id);
        if (!row) throw new Error('drama not found');
        applyData(row as unknown as Record<string, unknown>, data);
        return { ...row };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: number; favoriteCount?: { gt: number }; commentCount?: { gt: number } };
        data: Record<string, unknown>;
      }) => {
        const row = store.dramas.get(where.id);
        if (!row) return { count: 0 };
        // 条件化：`xxxCount > 0` 才动（防负数）
        const guards: Array<[number | undefined, { gt: number } | undefined]> = [
          [row.favoriteCount, where.favoriteCount],
          [row.commentCount, where.commentCount],
        ];
        for (const [value, cond] of guards) {
          if (cond && (value ?? 0) <= cond.gt) return { count: 0 };
        }
        applyData(row as unknown as Record<string, unknown>, data);
        return { count: 1 };
      },
    },
    dramaEpisode: {
      findFirst: async ({
        where,
      }: {
        where: {
          id: number;
          shelfStatus?: string;
          auditStatus?: string;
          mediaStatus?: string;
          drama?: { shelfStatus?: string; auditStatus?: string };
        };
      }) => {
        const row = store.episodes.get(where.id);
        if (!row) return null;
        if (where.shelfStatus && row.shelfStatus !== where.shelfStatus) return null;
        if (where.auditStatus && row.auditStatus !== where.auditStatus) return null;
        if (where.mediaStatus && row.mediaStatus !== where.mediaStatus) return null;
        // ⚠️ 剧级（双保险）—— 漏了它「剧下架」的用例会假绿
        const drama = store.dramas.get(row.dramaId);
        if (where.drama?.shelfStatus && drama?.shelfStatus !== where.drama.shelfStatus) return null;
        if (where.drama?.auditStatus && drama?.auditStatus !== where.drama.auditStatus) return null;
        return { id: row.id, dramaId: row.dramaId };
      },
      findUnique: async ({ where, select }: { where: { id: number }; select?: Record<string, boolean> }) => {
        const row = store.episodes.get(where.id);
        return row ? project(row as unknown as Record<string, unknown>, select) : null;
      },
      update: async ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => {
        const row = store.episodes.get(where.id);
        if (!row) throw new Error('episode not found');
        applyData(row as unknown as Record<string, unknown>, data);
        return { ...row };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: number; likeCount?: { gt: number }; commentCount?: { gt: number } };
        data: Record<string, unknown>;
      }) => {
        const row = store.episodes.get(where.id);
        if (!row) return { count: 0 };
        for (const [value, cond] of [
          [row.likeCount, where.likeCount],
          [row.commentCount, where.commentCount],
        ] as Array<[number, { gt: number } | undefined]>) {
          if (cond && value <= cond.gt) return { count: 0 };
        }
        applyData(row as unknown as Record<string, unknown>, data);
        return { count: 1 };
      },
    },
    user: {
      findUnique: async ({ where, select }: { where: { id: number }; select?: Record<string, boolean> }) => {
        const row = store.users.get(where.id);
        return row ? project(row as unknown as Record<string, unknown>, select) : null;
      },
    },
    userFavorite: {
      createMany: async ({
        data,
      }: {
        data: Array<{ userId: number; dramaId: number }>;
        skipDuplicates?: boolean;
      }) => {
        let count = 0;
        for (const item of data) {
          const key = `${item.userId}:${item.dramaId}`;
          if (store.favorites.has(key)) continue;
          store.favorites.set(key, { ...item, createdAt: new Date() });
          count += 1;
        }
        return { count };
      },
      deleteMany: async ({ where }: { where: { userId: number; dramaId: number } }) => {
        return { count: store.favorites.delete(`${where.userId}:${where.dramaId}`) ? 1 : 0 };
      },
      findUnique: async ({
        where,
      }: {
        where: { userId_dramaId: { userId: number; dramaId: number } };
      }) => {
        const key = `${where.userId_dramaId.userId}:${where.userId_dramaId.dramaId}`;
        return store.favorites.get(key) ?? null;
      },
      findMany: async ({
        where,
        skip,
        take,
      }: {
        where: { userId: number; drama?: { shelfStatus: string; auditStatus: string } };
        skip?: number;
        take?: number;
      }) => {
        const rows = [...store.favorites.values()]
          .filter((f) => f.userId === where.userId)
          .filter((f) => {
            if (!where.drama) return true;
            const drama = store.dramas.get(f.dramaId);
            return (
              drama?.shelfStatus === where.drama.shelfStatus &&
              drama?.auditStatus === where.drama.auditStatus
            );
          })
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(skip ?? 0, (skip ?? 0) + (take ?? 20));
        return rows.map((f) => ({
          ...f,
          drama: store.dramas.get(f.dramaId)!,
        }));
      },
      count: async ({
        where,
      }: {
        where: { userId: number; drama?: { shelfStatus: string; auditStatus: string } };
      }) => {
        return [...store.favorites.values()].filter((f) => {
          if (f.userId !== where.userId) return false;
          if (!where.drama) return true;
          const drama = store.dramas.get(f.dramaId);
          return (
            drama?.shelfStatus === where.drama.shelfStatus &&
            drama?.auditStatus === where.drama.auditStatus
          );
        }).length;
      },
    },
    userLike: {
      createMany: async ({ data }: { data: Array<{ userId: number; episodeId: number }> }) => {
        let count = 0;
        for (const item of data) {
          const key = `${item.userId}:${item.episodeId}`;
          if (store.likes.has(key)) continue;
          store.likes.set(key, { ...item, createdAt: new Date() });
          count += 1;
        }
        return { count };
      },
      deleteMany: async ({ where }: { where: { userId: number; episodeId: number } }) => {
        return { count: store.likes.delete(`${where.userId}:${where.episodeId}`) ? 1 : 0 };
      },
    },
    comment: {
      create: async ({
        data,
        select,
      }: {
        data: { userId: number; episodeId: number; content: string; status: string };
        select?: Record<string, boolean>;
      }) => {
        if (opts.failOnCommentCreate) throw new Error('comment insert failed（人为注入）');
        const id = ++store.nextId;
        const row: CommentRow = {
          id,
          userId: data.userId,
          episodeId: data.episodeId,
          content: data.content,
          likeCount: 0,
          status: 'NORMAL',
          createdAt: new Date(),
        };
        store.comments.set(id, row);
        return project(row as unknown as Record<string, unknown>, select);
      },
      findFirst: async ({
        where,
        include,
      }: {
        where: { id: number; userId?: number; status?: string };
        include?: { episode: { select: { dramaId: boolean } } };
      }) => {
        const row = store.comments.get(where.id);
        if (!row) return null;
        if (where.userId !== undefined && row.userId !== where.userId) return null;
        if (where.status !== undefined && row.status !== where.status) return null;
        if (include) {
          const episode = store.episodes.get(row.episodeId);
          return { ...row, episode: { dramaId: episode?.dramaId ?? 0 } };
        }
        return { ...row };
      },
      findUnique: async ({ where, select }: { where: { id: number }; select?: Record<string, boolean> }) => {
        const row = store.comments.get(where.id);
        return row ? project(row as unknown as Record<string, unknown>, select) : null;
      },
      findUniqueOrThrow: async ({
        where,
        select,
      }: {
        where: { id: number };
        select?: Record<string, boolean>;
      }) => {
        const row = store.comments.get(where.id);
        if (!row) throw new Error('comment not found');
        return project(row as unknown as Record<string, unknown>, select);
      },
      updateMany: async ({
        where,
        data,
      }: {
        // 状态转移用 `status`；「取消点赞」用 `likeCount: { gt: 0 }` 防负数 —— 两者都要支持
        where: { id: number; status?: string; likeCount?: { gt: number } };
        data: Record<string, unknown>;
      }) => {
        const row = store.comments.get(where.id);
        if (!row) return { count: 0 };
        if (where.status !== undefined && row.status !== where.status) return { count: 0 };
        if (where.likeCount && row.likeCount <= where.likeCount.gt) return { count: 0 };
        applyData(row as unknown as Record<string, unknown>, data);
        return { count: 1 };
      },
      update: async ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => {
        const row = store.comments.get(where.id);
        if (!row) throw new Error('comment not found');
        applyData(row as unknown as Record<string, unknown>, data);
        return { ...row };
      },
      findMany: async ({
        where,
        take,
      }: {
        where: {
          episodeId: number;
          status?: string;
          OR?: Array<Record<string, unknown>>;
        };
        take?: number;
      }) => {
        let rows = [...store.comments.values()]
          .filter((c) => c.episodeId === where.episodeId)
          .filter((c) => (where.status ? c.status === where.status : true));
        // ⚠️ 游标（`(createdAt, id)` 键集）必须真的实现，否则翻页断言是假的
        if (where.OR) {
          rows = rows.filter((c) =>
            where.OR!.some((cond) => {
              const at = (cond['createdAt'] as { lt?: Date } | Date | undefined);
              if (at instanceof Date) {
                return (
                  c.createdAt.getTime() === at.getTime() &&
                  c.id < (cond['id'] as { lt: number }).lt
                );
              }
              return c.createdAt.getTime() < (at as { lt: Date }).lt.getTime();
            }),
          );
        }
        const sorted = rows.sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id,
        );
        return sorted.slice(0, take ?? 20).map((c) => ({
          ...c,
          user: store.users.get(c.userId)!,
        }));
      },
    },
    commentLike: {
      createMany: async ({ data }: { data: Array<{ userId: number; commentId: number }> }) => {
        let count = 0;
        for (const item of data) {
          const key = `${item.userId}:${item.commentId}`;
          if (store.commentLikes.has(key)) continue;
          store.commentLikes.set(key, { ...item, createdAt: new Date() });
          count += 1;
        }
        return { count };
      },
      deleteMany: async ({ where }: { where: { userId: number; commentId: number } }) => {
        return { count: store.commentLikes.delete(`${where.userId}:${where.commentId}`) ? 1 : 0 };
      },
      findMany: async ({
        where,
        select,
      }: {
        where: { userId: number; commentId: { in: number[] } };
        select?: Record<string, boolean>;
      }) => {
        return [...store.commentLikes.values()]
          .filter(
            (l) => l.userId === where.userId && where.commentId.in.includes(l.commentId),
          )
          .map((l) => project(l as unknown as Record<string, unknown>, select));
      },
    },
    report: {
      create: async ({
        data,
      }: {
        data: {
          reporterId: number;
          targetType: string;
          targetId: number;
          reason: string;
          description: string | null;
        };
      }) => {
        const key = `${data.reporterId}:${data.targetType}:${data.targetId}`;
        if (store.reports.has(key)) throw p2002();
        store.reports.set(key, { ...data });
        return { id: ++store.nextId, ...data };
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const run = inTx.then(async () => {
        const snapshot = cloneStore(store);
        try {
          return await fn(db);
        } catch (e) {
          restoreStore(store, snapshot);
          throw e;
        }
      });
      inTx = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };

  return db;
}

// ────────────────────────── 夹具 ──────────────────────────

const USER_A = 1;
const USER_B = 2;
const DRAMA = 100;
const EPISODE = 200;
const EPISODE2 = 201;

function seed(store: Store): void {
  store.users.set(USER_A, { id: USER_A, nickname: '阿A', avatar: null });
  store.users.set(USER_B, { id: USER_B, nickname: '阿B', avatar: 'cover/u/b.jpg' });
  store.dramas.set(DRAMA, {
    id: DRAMA,
    title: '你好少年',
    cover: 'cover/162/a.jpg',
    description: '简介',
    totalEpisodes: 2,
    freeEpisodeCount: 1,
    playCount: 10,
    favoriteCount: 5,
    likeCount: 0,
    commentCount: 7,
    finishStatus: 'ONGOING',
    shelfStatus: 'ONLINE',
    auditStatus: 'APPROVED',
    category: { name: '都市' },
  });
  store.episodes.set(EPISODE, {
    id: EPISODE,
    dramaId: DRAMA,
    likeCount: 3,
    commentCount: 7,
    shelfStatus: 'ONLINE',
    auditStatus: 'APPROVED',
    mediaStatus: 'READY',
  });
  store.episodes.set(EPISODE2, {
    id: EPISODE2,
    dramaId: DRAMA,
    likeCount: 0,
    commentCount: 0,
    shelfStatus: 'ONLINE',
    auditStatus: 'APPROVED',
    mediaStatus: 'READY',
  });
}

/** 敏感词桩：命中 `bad` → BLOCK；命中 `ugly` → REPLACE */
function sensitiveStub(): SensitiveWordService {
  return {
    filter: async (text: string) => {
      if (text.includes('bad')) return { text, blocked: true };
      return { text: text.replaceAll('ugly', '*'), blocked: false };
    },
    isBlocked: async (text: string) => text.includes('bad'),
  } as unknown as SensitiveWordService;
}

function configStub(over: { enabled?: boolean; maxLength?: number } = {}): SysConfigService {
  return {
    get: async (key: string) => {
      if (key === 'comment_enabled') return over.enabled ?? true;
      if (key === 'comment_max_length') return over.maxLength ?? 1000;
      return undefined;
    },
  } as unknown as SysConfigService;
}

function cosStub(): CosService {
  return {
    getSignedUrl: (key: string) => `https://cos.test.local/${key}?sign=x`,
  } as unknown as CosService;
}

function makeService(
  store: Store,
  over: { enabled?: boolean; maxLength?: number; failOnCommentCreate?: boolean } = {},
) {
  const prisma = makeFake(store, { failOnCommentCreate: over.failOnCommentCreate });
  return new UserInteractionService(
    prisma as unknown as PrismaService,
    sensitiveStub(),
    configStub(over),
    // 契约 §5.10 的共享状态转移：用**真实实现**（无依赖），
    // 这样本 spec 覆盖的仍是真正会上线的那份 delta 逻辑，而不是替身。
    new CommentTransitionService(),
    cosStub(),
  );
}

const commentDto = (over: Partial<CreateCommentDto> = {}): CreateCommentDto =>
  ({ episodeId: EPISODE, content: '很好看', ...over }) as CreateCommentDto;

const reportDto = (over: Partial<CreateReportDto> = {}): CreateReportDto =>
  ({ targetType: 'COMMENT', targetId: 1, reason: '内容违规', ...over }) as CreateReportDto;

function favoritesQuery(over: Partial<ListFavoritesDto> = {}): ListFavoritesDto {
  return Object.assign(new ListFavoritesDto(), over);
}

function commentsQuery(over: Partial<ListCommentsDto> = {}): ListCommentsDto {
  return Object.assign(new ListCommentsDto(), { episodeId: EPISODE, ...over });
}

async function expectBiz(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(BizException);
  await promise.catch((e: BizException) => expect(e.code).toBe(code));
}

// ══════════════════════════ 收藏（剧维度）══════════════════════════

describe('UserInteractionService · 收藏', () => {
  it('⚠️ 连点 3 次：只有 1 条记录、favoriteCount 只 +1，且返回变更后的计数', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    const first = await service.addFavorite(USER_A, { dramaId: DRAMA });
    const second = await service.addFavorite(USER_A, { dramaId: DRAMA });
    const third = await service.addFavorite(USER_A, { dramaId: DRAMA });

    expect(store.favorites.size).toBe(1);
    expect(store.dramas.get(DRAMA)!.favoriteCount).toBe(6);
    expect(first).toEqual({ favorited: true, favoriteCount: 6 });
    expect(second).toEqual({ favorited: true, favoriteCount: 6 });
    expect(third).toEqual({ favorited: true, favoriteCount: 6 });
  });

  it('⚠️ 并发 10 次收藏（同一用户同一剧）→ 计数只 +1', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => service.addFavorite(USER_A, { dramaId: DRAMA })),
    );

    expect(store.favorites.size).toBe(1);
    expect(store.dramas.get(DRAMA)!.favoriteCount).toBe(6);
    // 每个请求返回的都是**变更后**的计数
    expect(results.every((r) => r.favoriteCount === 6)).toBe(true);
  });

  it('取消收藏回到原值；重复取消幂等且**不会减成负数**', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    await service.addFavorite(USER_A, { dramaId: DRAMA });
    const removed = await service.removeFavorite(USER_A, DRAMA);
    expect(removed).toEqual({ favorited: false, favoriteCount: 5 });
    expect(store.favorites.size).toBe(0);

    // 再取消一次（本来就没有）→ 计数不动
    const again = await service.removeFavorite(USER_A, DRAMA);
    expect(again.favoriteCount).toBe(5);

    // 计数已经漂到 0 时再删（构造脏数据）→ 不出现 -1
    store.dramas.get(DRAMA)!.favoriteCount = 0;
    await service.addFavorite(USER_A, { dramaId: DRAMA });
    store.dramas.get(DRAMA)!.favoriteCount = 0;
    await service.removeFavorite(USER_A, DRAMA);
    expect(store.dramas.get(DRAMA)!.favoriteCount).toBe(0);
  });

  it('⚠️ 不同用户收藏同一剧 → 计数累加', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    await service.addFavorite(USER_A, { dramaId: DRAMA });
    const b = await service.addFavorite(USER_B, { dramaId: DRAMA });

    expect(store.favorites.size).toBe(2);
    expect(b.favoriteCount).toBe(7);
  });

  it('收藏不存在 / 未过审 / 已下架的剧 → 20907', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await expectBiz(service.addFavorite(USER_A, { dramaId: 999 }), EC.INTERACTION_TARGET_UNAVAILABLE);

    store.dramas.get(DRAMA)!.shelfStatus = 'OFFLINE';
    await expectBiz(service.addFavorite(USER_A, { dramaId: DRAMA }), EC.INTERACTION_TARGET_UNAVAILABLE);
  });

  it('是否已收藏：三态正确', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    expect(await service.isFavorited(USER_A, DRAMA)).toEqual({ favorited: false });
    await service.addFavorite(USER_A, { dramaId: DRAMA });
    expect(await service.isFavorited(USER_A, DRAMA)).toEqual({ favorited: true });
  });

  it('⚠️ 我的收藏：字段与 c03 剧卡片一致，cover 是**带签名的绝对 URL**（空串 → null）', async () => {
    const store = emptyStore();
    seed(store);
    store.dramas.set(DRAMA + 1, {
      ...store.dramas.get(DRAMA)!,
      id: DRAMA + 1,
      title: '无封面剧',
      cover: '',
      category: null,
    });
    const service = makeService(store);
    await service.addFavorite(USER_A, { dramaId: DRAMA });
    await service.addFavorite(USER_A, { dramaId: DRAMA + 1 });

    const page = await service.listFavorites(USER_A, favoritesQuery());

    expect(page.total).toBe(2);
    const withCover = page.list.find((d) => d.id === DRAMA)!;
    expect(Object.keys(withCover).sort()).toEqual([
      'categoryName',
      'cover',
      'description',
      'favoriteCount',
      'finishStatus',
      'freeEpisodeCount',
      'id',
      'likeCount',
      'playCount',
      'title',
      'totalEpisodes',
    ]);
    expect(withCover.cover).toBe('https://cos.test.local/cover/162/a.jpg?sign=x');
    expect(withCover.categoryName).toBe('都市');
    expect(page.list.find((d) => d.id === DRAMA + 1)!.cover).toBeNull();
  });

  it('⚠️ 剧下架后「我的收藏」不展示它，但**收藏记录不删**', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await service.addFavorite(USER_A, { dramaId: DRAMA });

    store.dramas.get(DRAMA)!.shelfStatus = 'OFFLINE';
    const hidden = await service.listFavorites(USER_A, favoritesQuery());
    expect(hidden.total).toBe(0);
    expect(hidden.list).toHaveLength(0);
    // 记录仍在（重新上架后能恢复展示）
    expect(store.favorites.size).toBe(1);

    store.dramas.get(DRAMA)!.shelfStatus = 'ONLINE';
    const restored = await service.listFavorites(USER_A, favoritesQuery());
    expect(restored.total).toBe(1);
  });
});

// ══════════════════════════ 点赞（集维度）══════════════════════════

describe('UserInteractionService · 点赞单集', () => {
  it('⚠️ 并发 10 次点赞同一集 → 计数只 +1，返回变更后的计数', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => service.addLike(USER_A, { episodeId: EPISODE })),
    );

    expect(store.likes.size).toBe(1);
    expect(store.episodes.get(EPISODE)!.likeCount).toBe(4);
    expect(results.every((r) => r.likeCount === 4)) .toBe(true);
  });

  it('取消点赞回到原值；重复取消幂等', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await service.addLike(USER_A, { episodeId: EPISODE });
    expect(await service.removeLike(USER_A, EPISODE)).toEqual({ liked: false, likeCount: 3 });
    expect(await service.removeLike(USER_A, EPISODE)).toEqual({ liked: false, likeCount: 3 });
  });

  it('⚠️ 集不可见（集下架 / 剧下架）→ 20907，不计数', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    store.episodes.get(EPISODE)!.shelfStatus = 'OFFLINE';
    await expectBiz(service.addLike(USER_A, { episodeId: EPISODE }), EC.INTERACTION_TARGET_UNAVAILABLE);

    store.episodes.get(EPISODE)!.shelfStatus = 'ONLINE';
    store.dramas.get(DRAMA)!.shelfStatus = 'OFFLINE'; // 剧级下架
    await expectBiz(service.addLike(USER_A, { episodeId: EPISODE }), EC.INTERACTION_TARGET_UNAVAILABLE);
    expect(store.episodes.get(EPISODE)!.likeCount).toBe(3);
    expect(store.likes.size).toBe(0);
  });
});

// ══════════════════════════ 评论 ══════════════════════════

describe('UserInteractionService · 发评论', () => {
  it('⚠️ 发一条评论 → 集级与剧级 commentCount **都 +1**', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    const created = await service.createComment(USER_A, commentDto({ content: '真好看' }));

    expect(created.id).toBeGreaterThan(0);
    expect(created.content).toBe('真好看');
    expect(store.comments.size).toBe(1);
    expect(store.episodes.get(EPISODE)!.commentCount).toBe(8);
    expect(store.dramas.get(DRAMA)!.commentCount).toBe(8);
  });

  it('评论开关关闭 → 20908（**真的读 sys_config**）', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store, { enabled: false });
    await expectBiz(service.createComment(USER_A, commentDto()), EC.COMMENT_DISABLED);
    expect(store.comments.size).toBe(0);
  });

  it('空内容 / 纯空白 → 20905；超长 → 20906', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await expectBiz(service.createComment(USER_A, commentDto({ content: '' })), EC.COMMENT_EMPTY);
    await expectBiz(service.createComment(USER_A, commentDto({ content: '   ' })), EC.COMMENT_EMPTY);
    await expectBiz(
      service.createComment(USER_A, commentDto({ content: 'x'.repeat(1001) })),
      EC.COMMENT_TOO_LONG,
    );
    // 边界：正好 1000 字通过
    const ok = await service.createComment(USER_A, commentDto({ content: 'x'.repeat(1000) }));
    expect(ok.id).toBeGreaterThan(0);
  });

  it('⚠️ 配置上限大于列宽时按**列宽**拦截（不会写出 500）', async () => {
    const store = emptyStore();
    seed(store);
    // 运营把上限调到 5000（列宽是 1000）
    const service = makeService(store, { maxLength: 5000 });
    await expectBiz(
      service.createComment(USER_A, commentDto({ content: 'x'.repeat(1001) })),
      EC.COMMENT_TOO_LONG,
    );
  });

  it('⚠️ 敏感词：BLOCK → 20901（不落库）；REPLACE → 替换为 * 后正常发布', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    await expectBiz(
      service.createComment(USER_A, commentDto({ content: '这是 bad 内容' })),
      EC.COMMENT_SENSITIVE,
    );
    expect(store.comments.size).toBe(0);
    expect(store.episodes.get(EPISODE)!.commentCount).toBe(7);

    const replaced = await service.createComment(USER_A, commentDto({ content: '你好 ugly' }));
    expect(replaced.content).toBe('你好 *');
    expect(store.comments.size).toBe(1);
  });

  it('⚠️ 目标不可见（剧下架）→ 20907，不落库、不计数', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    store.dramas.get(DRAMA)!.shelfStatus = 'OFFLINE';
    await expectBiz(service.createComment(USER_A, commentDto()), EC.INTERACTION_TARGET_UNAVAILABLE);
    expect(store.comments.size).toBe(0);
    expect(store.episodes.get(EPISODE)!.commentCount).toBe(7);
  });

  it('⚠️ 插入失败 → 两级计数一并回滚（同事务）', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store, { failOnCommentCreate: true });
    await expect(service.createComment(USER_A, commentDto())).rejects.toThrow('人为注入');
    expect(store.episodes.get(EPISODE)!.commentCount).toBe(7);
    expect(store.dramas.get(DRAMA)!.commentCount).toBe(7);
  });
});

describe('UserInteractionService · 删评论（5.10 状态转移）', () => {
  async function seedComment(
    store: Store,
    over: { userId?: number; status?: CommentRow['status']; episodeId?: number } = {},
  ): Promise<number> {
    const id = ++store.nextId;
    store.comments.set(id, {
      id,
      userId: over.userId ?? USER_A,
      episodeId: over.episodeId ?? EPISODE,
      content: '评论',
      likeCount: 0,
      status: over.status ?? 'NORMAL',
      createdAt: new Date(),
    });
    // 计数已经包含这条（seed 里 episode/drama commentCount = 7）
    return id;
  }

  it('⚠️ NORMAL → DELETED：软删除 + 两级 commentCount **各 -1**', async () => {
    const store = emptyStore();
    seed(store);
    const id = await seedComment(store);
    const service = makeService(store);

    await service.deleteComment(USER_A, id);

    expect(store.comments.get(id)!.status).toBe('DELETED');
    expect(store.episodes.get(EPISODE)!.commentCount).toBe(6);
    expect(store.dramas.get(DRAMA)!.commentCount).toBe(6);
  });

  it('⚠️ HIDDEN → DELETED：delta 是 **0**（隐藏时已扣过，不能再扣）', async () => {
    const store = emptyStore();
    seed(store);
    const id = await seedComment(store, { status: 'HIDDEN' });
    const service = makeService(store);

    await service.deleteComment(USER_A, id);

    expect(store.comments.get(id)!.status).toBe('DELETED');
    // 「先被管理员隐藏」那一步已经扣过一次，这里**不能再扣**
    expect(store.episodes.get(EPISODE)!.commentCount).toBe(7);
    expect(store.dramas.get(DRAMA)!.commentCount).toBe(7);
  });

  it('⚠️ 重复删除幂等：已是 DELETED 时两条转移都不命中，计数不动', async () => {
    const store = emptyStore();
    seed(store);
    const id = await seedComment(store);
    const service = makeService(store);

    await service.deleteComment(USER_A, id);
    await service.deleteComment(USER_A, id);
    await service.deleteComment(USER_A, id);

    expect(store.episodes.get(EPISODE)!.commentCount).toBe(6);
    expect(store.dramas.get(DRAMA)!.commentCount).toBe(6);
  });

  it('⚠️ 并发 5 次删同一条评论 → 只扣一次', async () => {
    const store = emptyStore();
    seed(store);
    const id = await seedComment(store);
    const service = makeService(store);

    await Promise.all(
      Array.from({ length: 5 }, () => service.deleteComment(USER_A, id)),
    );

    expect(store.comments.get(id)!.status).toBe('DELETED');
    expect(store.episodes.get(EPISODE)!.commentCount).toBe(6);
    expect(store.dramas.get(DRAMA)!.commentCount).toBe(6);
  });

  it('⚠️ 删别人的评论 → 20902，且状态与计数都不变', async () => {
    const store = emptyStore();
    seed(store);
    const id = await seedComment(store, { userId: USER_B });
    const service = makeService(store);

    await expectBiz(service.deleteComment(USER_A, id), EC.COMMENT_NOT_FOUND_OR_FORBIDDEN);
    expect(store.comments.get(id)!.status).toBe('NORMAL');
    expect(store.episodes.get(EPISODE)!.commentCount).toBe(7);
  });

  it('评论不存在 → 20902', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await expectBiz(service.deleteComment(USER_A, 999999), EC.COMMENT_NOT_FOUND_OR_FORBIDDEN);
  });
});

describe('UserInteractionService · 评论列表', () => {
  it('⚠️ 三层可见性：只返回 NORMAL 评论（HIDDEN/DELETED 都不下发）', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const normal = await service.createComment(USER_A, commentDto({ content: '正常' }));
    const hidden = await service.createComment(USER_A, commentDto({ content: '被隐藏' }));
    const deleted = await service.createComment(USER_A, commentDto({ content: '已删除' }));
    store.comments.get(hidden.id)!.status = 'HIDDEN';
    store.comments.get(deleted.id)!.status = 'DELETED';

    const page = await service.listComments(USER_A, commentsQuery());

    expect(page.list.map((c) => c.id)).toEqual([normal.id]);
    expect(page.list[0]).toMatchObject({
      content: '正常',
      userId: USER_A,
      nickname: '阿A',
      likeCount: 0,
      isLiked: false,
    });
  });

  it('⚠️ 集下架 / 剧下架 → 列表直接 20907（不是返回空列表）', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    store.episodes.get(EPISODE)!.shelfStatus = 'OFFLINE';
    await expectBiz(service.listComments(USER_A, commentsQuery()), EC.INTERACTION_TARGET_UNAVAILABLE);
    store.episodes.get(EPISODE)!.shelfStatus = 'ONLINE';

    store.dramas.get(DRAMA)!.shelfStatus = 'OFFLINE';
    await expectBiz(service.listComments(USER_A, commentsQuery()), EC.INTERACTION_TARGET_UNAVAILABLE);
  });

  it('游标分页：(createdAt, id) 双列，nextCursor 到底为 null', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    for (let i = 0; i < 3; i++) {
      await service.createComment(USER_A, commentDto({ content: `第 ${i} 条` }));
    }

    const first = await service.listComments(USER_A, commentsQuery({ limit: 2 }));
    expect(first.list).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).not.toBeNull();

    const second = await service.listComments(
      USER_A,
      commentsQuery({ limit: 2, cursor: first.nextCursor! }),
    );
    expect(second.list).toHaveLength(1);
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();

    // 两页不重复
    const ids = [...first.list, ...second.list].map((c) => c.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('`isLiked`：本页里我点过赞的那几条为 true（一次查本页，不逐条查）', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const c1 = await service.createComment(USER_B, commentDto({ content: '一' }));
    const c2 = await service.createComment(USER_B, commentDto({ content: '二' }));
    await service.likeComment(USER_A, c1.id);

    const page = await service.listComments(USER_A, commentsQuery());
    expect(page.list.find((c) => c.id === c1.id)!.isLiked).toBe(true);
    expect(page.list.find((c) => c.id === c2.id)!.isLiked).toBe(false);
  });
});

describe('UserInteractionService · 点赞评论', () => {
  async function seedComment(store: Store, over: { status?: CommentRow['status'] } = {}) {
    const id = ++store.nextId;
    store.comments.set(id, {
      id,
      userId: USER_B,
      episodeId: EPISODE,
      content: '评论',
      likeCount: 2,
      status: over.status ?? 'NORMAL',
      createdAt: new Date(),
    });
    return id;
  }

  it('⚠️ 并发 10 次点赞同一评论 → likeCount 只 +1，返回变更后的计数', async () => {
    const store = emptyStore();
    seed(store);
    const id = await seedComment(store);
    const service = makeService(store);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => service.likeComment(USER_A, id)),
    );

    expect(store.comments.get(id)!.likeCount).toBe(3);
    expect(results.every((r) => r.likeCount === 3)).toBe(true);
    expect(store.commentLikes.size).toBe(1);
  });

  it('取消点赞评论：回到原值 + 幂等', async () => {
    const store = emptyStore();
    seed(store);
    const id = await seedComment(store);
    const service = makeService(store);
    await service.likeComment(USER_A, id);
    expect(await service.unlikeComment(USER_A, id)).toEqual({ liked: false, likeCount: 2 });
    expect(await service.unlikeComment(USER_A, id)).toEqual({ liked: false, likeCount: 2 });
  });

  it('⚠️ 对 HIDDEN / DELETED 的评论点赞 → 20902（视为不存在）', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const hidden = await seedComment(store, { status: 'HIDDEN' });
    const deleted = await seedComment(store, { status: 'DELETED' });

    await expectBiz(service.likeComment(USER_A, hidden), EC.COMMENT_NOT_FOUND_OR_FORBIDDEN);
    await expectBiz(service.likeComment(USER_A, deleted), EC.COMMENT_NOT_FOUND_OR_FORBIDDEN);
    await expectBiz(service.unlikeComment(USER_A, hidden), EC.COMMENT_NOT_FOUND_OR_FORBIDDEN);
  });

  it('评论所属剧下架 → 20907（旧链接不能继续点赞）', async () => {
    const store = emptyStore();
    seed(store);
    const id = await seedComment(store);
    const service = makeService(store);
    store.dramas.get(DRAMA)!.shelfStatus = 'OFFLINE';
    await expectBiz(service.likeComment(USER_A, id), EC.INTERACTION_TARGET_UNAVAILABLE);
  });
});

// ══════════════════════════ 举报 ══════════════════════════

describe('UserInteractionService · 举报', () => {
  it('⚠️ 重复举报 → 20903（靠唯一索引，**不是先查后插**）', async () => {
    const store = emptyStore();
    seed(store);
    const commentId = ++store.nextId;
    store.comments.set(commentId, {
      id: commentId,
      userId: USER_B,
      episodeId: EPISODE,
      content: '评论',
      likeCount: 0,
      status: 'NORMAL',
      createdAt: new Date(),
    });
    const service = makeService(store);

    expect(await service.createReport(USER_A, reportDto({ targetId: commentId }))).toEqual({ ok: true });
    await expectBiz(
      service.createReport(USER_A, reportDto({ targetId: commentId })),
      EC.REPORT_DUPLICATED,
    );
    expect(store.reports.size).toBe(1);
  });

  it('⚠️ 并发 5 次举报同一目标 → 只有 1 条记录，其余 20903', async () => {
    const store = emptyStore();
    seed(store);
    const commentId = ++store.nextId;
    store.comments.set(commentId, {
      id: commentId,
      userId: USER_B,
      episodeId: EPISODE,
      content: '评论',
      likeCount: 0,
      status: 'NORMAL',
      createdAt: new Date(),
    });
    const service = makeService(store);

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => service.createReport(USER_A, reportDto({ targetId: commentId }))),
    );

    expect(store.reports.size).toBe(1);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results.filter((x) => x.status === 'rejected')) {
      expect(((r as PromiseRejectedResult).reason as BizException).code).toBe(
        EC.REPORT_DUPLICATED,
      );
    }
  });

  it('⚠️ 举报自己发的评论 → 20904', async () => {
    const store = emptyStore();
    seed(store);
    const commentId = ++store.nextId;
    store.comments.set(commentId, {
      id: commentId,
      userId: USER_A,
      episodeId: EPISODE,
      content: '我自己发的',
      likeCount: 0,
      status: 'NORMAL',
      createdAt: new Date(),
    });
    const service = makeService(store);

    await expectBiz(
      service.createReport(USER_A, reportDto({ targetId: commentId })),
      EC.REPORT_SELF,
    );
    expect(store.reports.size).toBe(0);
  });

  it('目标不存在：评论 → 20902；剧集 / 剧 → 20907', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await expectBiz(
      service.createReport(USER_A, reportDto({ targetType: 'COMMENT', targetId: 999 })),
      EC.COMMENT_NOT_FOUND_OR_FORBIDDEN,
    );
    await expectBiz(
      service.createReport(USER_A, reportDto({ targetType: 'EPISODE', targetId: 999 })),
      EC.INTERACTION_TARGET_UNAVAILABLE,
    );
    await expectBiz(
      service.createReport(USER_A, reportDto({ targetType: 'DRAMA', targetId: 999 })),
      EC.INTERACTION_TARGET_UNAVAILABLE,
    );
  });

  it('举报剧 / 集：成功（**只校验存在性**，下架的也能举报）', async () => {
    const store = emptyStore();
    seed(store);
    store.dramas.get(DRAMA)!.shelfStatus = 'OFFLINE';
    const service = makeService(store);

    expect(
      await service.createReport(USER_A, reportDto({ targetType: 'DRAMA', targetId: DRAMA })),
    ).toEqual({ ok: true });
    expect(
      await service.createReport(USER_A, reportDto({ targetType: 'EPISODE', targetId: EPISODE })),
    ).toEqual({ ok: true });
    expect(store.reports.size).toBe(2);
  });
});
