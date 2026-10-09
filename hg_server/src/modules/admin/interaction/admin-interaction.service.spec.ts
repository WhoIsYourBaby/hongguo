import { describe, expect, it, vi } from 'vitest';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { CommentTransitionService } from '../../../common/comment/comment-transition.service.js';
import { SensitiveWordService } from '../../../common/config/sensitive-word.service.js';
import { EC } from '../../../common/constants/error-code.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AdminContentService } from '../content/admin-content.service.js';
import { AdminInteractionController } from './admin-interaction.controller.js';
import {
  AdminInteractionService,
  type AdminCommentVo,
} from './admin-interaction.service.js';
import {
  CreateSensitiveWordsDto,
  HandleReportDto,
  type ListAdminCommentsDto,
  type ListReportsDto,
  type ListSensitiveWordsDto,
  type UpdateCommentStatusDto,
} from './dto/admin-interaction.dto.js';
import { REQUIRE_ROLE_KEY } from '../../../common/decorators/require-role.decorator.js';

/**
 * `b07-interaction` 单测（**不连库**）。
 *
 * ⚠️ 为什么值得写这一层（端到端很难钉住的东西）：
 *
 * 1. **delta 按「转移」而不是按「操作」** —— 「先隐藏、后删除」是真实路径，
 *    按操作给固定 -1 会多扣一次；只有在这里能把两种序列都跑一遍。
 * 2. **`OFFLINE_EPISODE` 同时写 `auditStatus = 'REJECTED'`，且不碰 `drama`**
 *    —— e2e 只能看到「集不可播」，看不到「没有调 recompute」。
 * 3. **重复处置幂等**：不报错、不重复写日志、不重复下架。
 * 4. **合并处置 5 条只写 1 条日志**（不是 5 条）。
 * 5. 词库批量导入的 `{inserted, skipped}` 与 `invalidate()` 的调用时机。
 *
 * ⚠️ 这里的 `$transaction` 是**模拟事务**：进入时给内存库拍快照，回调抛错整体还原
 *    —— 因此能验证「状态推进与计数增减是否在同一事务里」。`CommentTransitionService`
 *    用**真实实现**（不是替身），否则 delta 的对错就测不到了。
 */

// ────────────────────────── 内存库 fake ──────────────────────────

type CommentStatus = 'NORMAL' | 'HIDDEN' | 'DELETED';
type ReportStatus = 'PENDING' | 'HANDLED' | 'REJECTED';
type ReportTargetType = 'COMMENT' | 'DRAMA' | 'EPISODE';

interface DramaRow {
  id: number;
  title: string;
  shelfStatus: 'ONLINE' | 'OFFLINE';
  auditStatus: 'APPROVED' | 'DRAFT' | 'PENDING' | 'REJECTED';
  commentCount: number;
}

interface EpisodeRow {
  id: number;
  dramaId: number;
  epNo: number;
  title: string | null;
  shelfStatus: 'ONLINE' | 'OFFLINE';
  auditStatus: 'APPROVED' | 'DRAFT' | 'PENDING' | 'REJECTED';
  commentCount: number;
}

interface CommentRow {
  id: number;
  userId: number;
  episodeId: number;
  content: string;
  status: CommentStatus;
  likeCount: number;
  createdAt: Date;
  user: { id: number; nickname: string; avatar: string | null };
  episode: { dramaId: number; epNo: number; title: string | null; drama: { title: string } };
}

interface ReportRow {
  id: number;
  reporterId: number;
  targetType: ReportTargetType;
  targetId: number;
  reason: string;
  description: string | null;
  status: ReportStatus;
  handlerId: number | null;
  handleRemark: string | null;
  handledAt: Date | null;
  createdAt: Date;
  reporter: { id: number; nickname: string } | null;
  handler: { id: number; nickname: string } | null;
}

interface WordRow {
  id: number;
  word: string;
  level: 'REPLACE' | 'BLOCK';
  createdAt: Date;
}

interface Store {
  dramas: Map<number, DramaRow>;
  episodes: Map<number, EpisodeRow>;
  comments: Map<number, CommentRow>;
  /** key = `${userId}:${commentId}` */
  commentLikes: Map<string, { userId: number; commentId: number }>;
  reports: Map<number, ReportRow>;
  auditLogs: Array<Record<string, unknown>>;
  adminLogs: Array<Record<string, unknown>>;
  words: Map<number, WordRow>;
  nextId: number;
  now: Date;
  /** 测试钩子：让写审计日志抛错（验证事务回滚） */
  failLogWrite?: boolean;
}

function baseTime(): Date {
  return new Date('2026-10-01T00:00:00Z');
}

function emptyStore(): Store {
  return {
    dramas: new Map(),
    episodes: new Map(),
    comments: new Map(),
    commentLikes: new Map(),
    reports: new Map(),
    auditLogs: [],
    adminLogs: [],
    words: new Map(),
    nextId: 1000,
    now: baseTime(),
  };
}

function dramaRow(over: Partial<DramaRow> = {}): DramaRow {
  return {
    id: 1,
    title: '测试剧',
    shelfStatus: 'ONLINE',
    auditStatus: 'APPROVED',
    commentCount: 5,
    ...over,
  };
}

function episodeRow(over: Partial<EpisodeRow> = {}): EpisodeRow {
  return {
    id: 11,
    dramaId: 1,
    epNo: 1,
    title: '第一集',
    shelfStatus: 'ONLINE',
    auditStatus: 'APPROVED',
    commentCount: 5,
    ...over,
  };
}

function commentRow(over: Partial<CommentRow> = {}): CommentRow {
  return {
    id: 101,
    userId: 7,
    episodeId: 11,
    content: '好看',
    status: 'NORMAL',
    likeCount: 0,
    createdAt: baseTime(),
    user: { id: 7, nickname: '小明', avatar: null },
    episode: { dramaId: 1, epNo: 1, title: '第一集', drama: { title: '测试剧' } },
    ...over,
  };
}

function reportRow(over: Partial<ReportRow> = {}): ReportRow {
  return {
    id: 201,
    reporterId: 31,
    targetType: 'COMMENT',
    targetId: 101,
    reason: '违规',
    description: null,
    status: 'PENDING',
    handlerId: null,
    handleRemark: null,
    handledAt: null,
    createdAt: baseTime(),
    reporter: { id: 31, nickname: '举报人' },
    handler: null,
    ...over,
  };
}

/** 通用排序：只支持本文件用到的 `[{field: 'asc'|'desc'}]` 形状 */
function applyOrder<T extends Record<string, unknown>>(
  rows: T[],
  orderBy: Array<Record<string, 'asc' | 'desc'>> | undefined,
): T[] {
  if (!orderBy) return rows;
  const out = [...rows];
  out.sort((a, b) => {
    for (const clause of orderBy) {
      for (const [field, dir] of Object.entries(clause)) {
        const av = a[field] as number | Date;
        const bv = b[field] as number | Date;
        const an = av instanceof Date ? av.getTime() : av;
        const bn = bv instanceof Date ? bv.getTime() : bv;
        if (an === bn) continue;
        return (an < bn ? -1 : 1) * (dir === 'asc' ? 1 : -1);
      }
    }
    return 0;
  });
  return out;
}

function paginate<T>(rows: T[], skip?: number, take?: number): T[] {
  return rows.slice(skip ?? 0, take === undefined ? undefined : (skip ?? 0) + take);
}

function makeFakePrisma(store: Store) {
  const matchComment = (row: CommentRow, where: Record<string, any>): boolean => {
    const idCond = where['id'];
    if (typeof idCond === 'number' && row.id !== idCond) return false;
    if (idCond && typeof idCond === 'object' && Array.isArray(idCond.in) && !idCond.in.includes(row.id)) {
      return false;
    }
    if (where['status'] !== undefined && row.status !== where['status']) return false;
    if (where['userId'] !== undefined && row.userId !== where['userId']) return false;
    if (where['episodeId'] !== undefined && row.episodeId !== where['episodeId']) return false;
    if (where['episode']?.dramaId !== undefined && row.episode.dramaId !== where['episode'].dramaId) {
      return false;
    }
    return true;
  };

  const matchReport = (row: ReportRow, where: Record<string, any>): boolean => {
    if (where['id'] !== undefined && row.id !== where['id']) return false;
    if (where['status'] !== undefined && row.status !== where['status']) return false;
    if (where['targetType'] !== undefined && row.targetType !== where['targetType']) return false;
    if (where['targetId'] !== undefined && row.targetId !== where['targetId']) return false;
    return true;
  };

  const matchWord = (row: WordRow, where: Record<string, any>): boolean => {
    if (where['id'] !== undefined && row.id !== where['id']) return false;
    if (where['level'] !== undefined && row.level !== where['level']) return false;
    if (where['word']?.in !== undefined && !(where['word'].in as string[]).includes(row.word)) {
      return false;
    }
    if (where['word']?.contains !== undefined && !row.word.includes(where['word'].contains)) {
      return false;
    }
    return true;
  };

  /** `{ increment: n }` / 字面值 两种写法 */
  const applyCount = (current: number, next: unknown): number =>
    typeof next === 'object' && next !== null && 'increment' in (next as object)
      ? current + (next as { increment: number }).increment
      : (next as number);

  const prisma = {
    comment: {
      findUnique: async ({ where }: { where: { id: number } }) =>
        store.comments.get(where.id) ?? null,
      findMany: async (args: Record<string, any>) => {
        const rows = [...store.comments.values()].filter((row) =>
          matchComment(row, args['where'] ?? {}),
        );
        return paginate(
          applyOrder(rows as unknown as Array<Record<string, unknown>>, args['orderBy']),
          args['skip'],
          args['take'],
        );
      },
      count: async (args: Record<string, any> = {}) =>
        [...store.comments.values()].filter((row) => matchComment(row, args['where'] ?? {}))
          .length,
      updateMany: async (args: Record<string, any>) => {
        let count = 0;
        for (const row of store.comments.values()) {
          if (!matchComment(row, args['where'] ?? {})) continue;
          if (args['data']?.status !== undefined) row.status = args['data'].status;
          count += 1;
        }
        return { count };
      },
      update: async (args: Record<string, any>) => {
        const row = store.comments.get(args['where'].id);
        if (!row) throw new Error('comment not found');
        Object.assign(row, args['data']);
        return row;
      },
    },

    commentLike: {
      deleteMany: async ({ where }: { where: { commentId: number } }) => {
        let count = 0;
        for (const key of Array.from(store.commentLikes.keys())) {
          if (store.commentLikes.get(key)!.commentId === where.commentId) {
            store.commentLikes.delete(key);
            count += 1;
          }
        }
        return { count };
      },
    },

    drama: {
      findUnique: async ({ where }: { where: { id: number } }) =>
        store.dramas.get(where.id) ?? null,
      findMany: async (args: Record<string, any>) => {
        const ids: number[] | undefined = args['where']?.id?.in;
        const rows = [...store.dramas.values()].filter(
          (row) => !ids || ids.includes(row.id),
        );
        return paginate(rows, args['skip'], args['take']);
      },
      updateMany: async (args: Record<string, any>) => {
        let count = 0;
        for (const row of store.dramas.values()) {
          if (args['where']?.id !== undefined && row.id !== args['where'].id) continue;
          if (args['where']?.commentCount?.gt !== undefined && row.commentCount <= args['where'].commentCount.gt) {
            continue;
          }
          if (args['data']?.commentCount !== undefined) {
            row.commentCount = applyCount(row.commentCount, args['data'].commentCount);
          }
          count += 1;
        }
        return { count };
      },
    },

    dramaEpisode: {
      findUnique: async ({ where }: { where: { id: number } }) =>
        store.episodes.get(where.id) ?? null,
      findMany: async (args: Record<string, any>) => {
        const ids: number[] | undefined = args['where']?.id?.in;
        const rows = [...store.episodes.values()].filter((row) => !ids || ids.includes(row.id));
        return paginate(rows, args['skip'], args['take']);
      },
      updateMany: async (args: Record<string, any>) => {
        let count = 0;
        for (const row of store.episodes.values()) {
          if (args['where']?.id !== undefined && row.id !== args['where'].id) continue;
          if (
            args['where']?.commentCount?.gt !== undefined &&
            row.commentCount <= args['where'].commentCount.gt
          ) {
            continue;
          }
          if (args['data']?.commentCount !== undefined) {
            row.commentCount = applyCount(row.commentCount, args['data'].commentCount);
          }
          count += 1;
        }
        return { count };
      },
      update: async (args: Record<string, any>) => {
        const row = store.episodes.get(args['where'].id);
        if (!row) throw new Error('episode not found');
        Object.assign(row, args['data']);
        return row;
      },
    },

    dramaAuditLog: {
      create: async (args: Record<string, any>) => {
        const row = { id: store.nextId++, ...args['data'] };
        store.auditLogs.push(row);
        return row;
      },
    },

    report: {
      findUnique: async ({ where }: { where: { id: number } }) =>
        store.reports.get(where.id) ?? null,
      findMany: async (args: Record<string, any>) => {
        const rows = [...store.reports.values()].filter((row) =>
          matchReport(row, args['where'] ?? {}),
        );
        return paginate(
          applyOrder(rows as unknown as Array<Record<string, unknown>>, args['orderBy']),
          args['skip'],
          args['take'],
        );
      },
      count: async (args: Record<string, any> = {}) =>
        [...store.reports.values()].filter((row) => matchReport(row, args['where'] ?? {}))
          .length,
      updateMany: async (args: Record<string, any>) => {
        let count = 0;
        for (const row of store.reports.values()) {
          if (!matchReport(row, args['where'] ?? {})) continue;
          Object.assign(row, args['data']);
          count += 1;
        }
        return { count };
      },
    },

    adminOperationLog: {
      create: async (args: Record<string, any>) => {
        if (store.failLogWrite) throw new Error('log write failed');
        const row = { id: store.nextId++, ...args['data'] };
        store.adminLogs.push(row);
        return row;
      },
    },

    sensitiveWord: {
      findMany: async (args: Record<string, any>) => {
        const rows = [...store.words.values()].filter((row) =>
          matchWord(row, args['where'] ?? {}),
        );
        return paginate(
          applyOrder(rows as unknown as Array<Record<string, unknown>>, args['orderBy']),
          args['skip'],
          args['take'],
        );
      },
      count: async (args: Record<string, any> = {}) =>
        [...store.words.values()].filter((row) => matchWord(row, args['where'] ?? {})).length,
      findUnique: async ({ where }: { where: { id: number } }) =>
        store.words.get(where.id) ?? null,
      createMany: async (args: Record<string, any>) => {
        let count = 0;
        for (const data of args['data'] as WordRow[]) {
          const exists = [...store.words.values()].some((row) => row.word === data.word);
          if (exists && args['skipDuplicates']) continue;
          const id = store.nextId++;
          store.words.set(id, { ...data, id, createdAt: store.now });
          count += 1;
        }
        return { count };
      },
      deleteMany: async ({ where }: { where: { id: number } }) => {
        const existed = store.words.delete(where.id);
        return { count: existed ? 1 : 0 };
      },
    },

    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const snapshot = structuredClone(store) as Store;
      try {
        return await fn(prisma);
      } catch (e) {
        // 模拟事务回滚：计数与状态一起还原
        Object.assign(store, snapshot);
        throw e;
      }
    },
  };

  return prisma;
}

// ────────────────────────── 测试脚手架 ──────────────────────────

const superAdmin = { id: 9, role: AdminRole.SUPER_ADMIN } as CurrentAdminEntity;
const plainAdmin = { id: 10, role: AdminRole.ADMIN } as CurrentAdminEntity;

function question(over: Partial<ListAdminCommentsDto> = {}): ListAdminCommentsDto {
  return { page: 1, pageSize: 20, skip: 0, take: 20, ...over } as ListAdminCommentsDto;
}

function reportQuery(over: Partial<ListReportsDto> = {}): ListReportsDto {
  return { page: 1, pageSize: 20, skip: 0, take: 20, ...over } as ListReportsDto;
}

function wordQuery(over: Partial<ListSensitiveWordsDto> = {}): ListSensitiveWordsDto {
  return { page: 1, pageSize: 20, skip: 0, take: 20, ...over } as ListSensitiveWordsDto;
}

function statusDto(status: CommentStatus): UpdateCommentStatusDto {
  return { status } as UpdateCommentStatusDto;
}

function handleDto(action: HandleReportDto['action'], remark = '含违规信息'): HandleReportDto {
  return { action, remark } as HandleReportDto;
}

/** 取业务错误码；没抛 `BizException` 直接失败 */
async function codeOf(fn: () => Promise<unknown>): Promise<number> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof BizException) return e.code;
    throw e;
  }
  throw new Error('期望抛 BizException，但请求成功了');
}

function setup(seed?: (store: Store) => void) {
  const store = emptyStore();
  seed?.(store);
  const prisma = makeFakePrisma(store);
  const invalidate = vi.fn(async () => undefined);
  const updateShelf = vi.fn(async () => ({}) as never);
  const service = new AdminInteractionService(
    prisma as unknown as PrismaService,
    { invalidate } as unknown as SensitiveWordService,
    new CommentTransitionService(),
    { updateShelf } as unknown as AdminContentService,
  );
  return { store, service, invalidate, updateShelf };
}

function seedDramaAndEpisode(store: Store): void {
  store.dramas.set(1, dramaRow());
  store.episodes.set(11, episodeRow());
}

// ══════════════════════════ 用例 ══════════════════════════

describe('AdminInteractionService · 评论处置', () => {
  it('隐藏 NORMAL 评论 → 两级 commentCount 都 -1，并写 COMMENT_HIDE 日志', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow());
    });

    const res = await service.updateCommentStatus(superAdmin, 101, statusDto('HIDDEN'));

    expect(res).toEqual({ id: 101, status: 'HIDDEN', changed: true });
    expect(store.comments.get(101)!.status).toBe('HIDDEN');
    // ⚠️ 两级都要减（契约 5.2）—— 只减一级是永久漂移
    expect(store.episodes.get(11)!.commentCount).toBe(4);
    expect(store.dramas.get(1)!.commentCount).toBe(4);
    expect(store.adminLogs.map((l) => l['action'])).toEqual(['COMMENT_HIDE']);
    expect(store.adminLogs[0]!['targetType']).toBe('comment');
    expect(store.adminLogs[0]!['targetId']).toBe(101);
  });

  it('对已 HIDDEN 的评论再隐藏 → 幂等：计数不动、不重复写日志', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow({ status: 'HIDDEN' }));
      s.episodes.set(11, episodeRow({ commentCount: 4 }));
      s.dramas.set(1, dramaRow({ commentCount: 4 }));
    });

    const res = await service.updateCommentStatus(superAdmin, 101, statusDto('HIDDEN'));

    expect(res.changed).toBe(false);
    expect(store.episodes.get(11)!.commentCount).toBe(4);
    expect(store.dramas.get(1)!.commentCount).toBe(4);
    expect(store.adminLogs).toHaveLength(0);
  });

  it('隐藏一条 DELETED 评论 → 21401（未定义转移，不猜 delta）', async () => {
    const { service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow({ status: 'DELETED' }));
    });

    expect(await codeOf(() => service.updateCommentStatus(superAdmin, 101, statusDto('HIDDEN')))).toBe(
      EC.ADMIN_COMMENT_NOT_FOUND,
    );
  });

  it('恢复 HIDDEN 评论 → 两级 commentCount 都 +1', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow({ status: 'HIDDEN' }));
      s.episodes.set(11, episodeRow({ commentCount: 4 }));
      s.dramas.set(1, dramaRow({ commentCount: 4 }));
    });

    const res = await service.updateCommentStatus(superAdmin, 101, statusDto('NORMAL'));

    expect(res.changed).toBe(true);
    expect(store.episodes.get(11)!.commentCount).toBe(5);
    expect(store.dramas.get(1)!.commentCount).toBe(5);
    expect(store.adminLogs.map((l) => l['action'])).toEqual(['COMMENT_RESTORE']);
  });

  it('恢复 DELETED 评论 → 也 +1（契约 5.3「可恢复但要手工」）', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow({ status: 'DELETED' }));
      s.episodes.set(11, episodeRow({ commentCount: 4 }));
      s.dramas.set(1, dramaRow({ commentCount: 4 }));
    });

    const res = await service.updateCommentStatus(superAdmin, 101, statusDto('NORMAL'));

    expect(res.changed).toBe(true);
    expect(store.comments.get(101)!.status).toBe('NORMAL');
    expect(store.episodes.get(11)!.commentCount).toBe(5);
    expect(store.dramas.get(1)!.commentCount).toBe(5);
    expect(store.adminLogs[0]!['detail']).toMatchObject({ from: 'DELETED', to: 'NORMAL' });
  });

  it('评论不存在 → 21401', async () => {
    const { service } = setup(seedDramaAndEpisode);
    expect(await codeOf(() => service.updateCommentStatus(superAdmin, 999, statusDto('HIDDEN')))).toBe(
      EC.ADMIN_COMMENT_NOT_FOUND,
    );
  });

  it('删除 NORMAL 评论 → -1、清 comment_like、写 COMMENT_DELETE', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow());
      s.commentLikes.set('7:101', { userId: 7, commentId: 101 });
      s.commentLikes.set('8:101', { userId: 8, commentId: 101 });
      s.commentLikes.set('8:102', { userId: 8, commentId: 102 });
    });

    const res = await service.deleteComment(superAdmin, 101);

    expect(res).toEqual({ id: 101, status: 'DELETED', changed: true });
    expect(store.episodes.get(11)!.commentCount).toBe(4);
    expect(store.dramas.get(1)!.commentCount).toBe(4);
    // ⚠️ 只清这条评论的点赞（验收第 3 条），别误删别人的
    expect([...store.commentLikes.keys()]).toEqual(['8:102']);
    expect(store.adminLogs[0]!['detail']).toMatchObject({ delta: -1, clearedLikes: 2 });
  });

  it('删除 HIDDEN 评论 → delta 为 0（隐藏时已扣过，不能再扣）', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow({ status: 'HIDDEN' }));
      s.episodes.set(11, episodeRow({ commentCount: 4 }));
      s.dramas.set(1, dramaRow({ commentCount: 4 }));
    });

    const res = await service.deleteComment(superAdmin, 101);

    expect(res.changed).toBe(true);
    expect(store.comments.get(101)!.status).toBe('DELETED');
    expect(store.episodes.get(11)!.commentCount).toBe(4);
    expect(store.dramas.get(1)!.commentCount).toBe(4);
    expect(store.adminLogs[0]!['detail']).toMatchObject({ from: 'HIDDEN', delta: 0 });
  });

  it('「先隐藏、后删除」两个操作合计只扣 1', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow());
    });

    await service.updateCommentStatus(superAdmin, 101, statusDto('HIDDEN'));
    await service.deleteComment(superAdmin, 101);

    expect(store.episodes.get(11)!.commentCount).toBe(4); // 不是 3
    expect(store.dramas.get(1)!.commentCount).toBe(4);
  });

  it('重复删除（已 DELETED）→ 幂等：无变化、不重复写日志', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow({ status: 'DELETED' }));
      s.episodes.set(11, episodeRow({ commentCount: 4 }));
      s.dramas.set(1, dramaRow({ commentCount: 4 }));
    });

    const res = await service.deleteComment(superAdmin, 101);

    expect(res.changed).toBe(false);
    expect(store.episodes.get(11)!.commentCount).toBe(4);
    expect(store.adminLogs).toHaveLength(0);
  });

  it('计数已漂到 0 时不会减成负数（共享服务的 gt: 0 守卫）', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.episodes.set(11, episodeRow({ commentCount: 0 }));
      s.dramas.set(1, dramaRow({ commentCount: 0 }));
      s.comments.set(101, commentRow());
    });

    await service.updateCommentStatus(superAdmin, 101, statusDto('HIDDEN'));

    expect(store.episodes.get(11)!.commentCount).toBe(0);
    expect(store.dramas.get(1)!.commentCount).toBe(0);
  });

  it('事务内抛错 → 状态与计数一起回滚（不会留下「状态变了但没日志」的脏数据）', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow());
      s.failLogWrite = true;
    });

    await expect(service.updateCommentStatus(superAdmin, 101, statusDto('HIDDEN'))).rejects.toThrow(
      'log write failed',
    );
    expect(store.comments.get(101)!.status).toBe('NORMAL');
    expect(store.episodes.get(11)!.commentCount).toBe(5);
    expect(store.dramas.get(1)!.commentCount).toBe(5);
  });
});

describe('AdminInteractionService · 举报处置', () => {
  /** 「一条评论被 5 人举报」 */
  function seedFiveReports(store: Store, over: Partial<ReportRow> = {}): void {
    seedDramaAndEpisode(store);
    store.comments.set(101, commentRow());
    for (let i = 0; i < 5; i += 1) {
      store.reports.set(
        201 + i,
        reportRow({ id: 201 + i, reporterId: 31 + i, ...over }),
      );
    }
  }

  it('5 条同目标举报：一次 HIDE_COMMENT 全部 HANDLED，且只写 1 条日志', async () => {
    const { store, service } = setup(seedFiveReports);

    const res = await service.handleReport(superAdmin, 201, handleDto('HIDE_COMMENT'));

    expect(res.handledReports).toBe(5);
    expect(res.status).toBe('HANDLED');
    expect(res.contentChanged).toBe(true);
    for (let i = 0; i < 5; i += 1) {
      const row = store.reports.get(201 + i)!;
      expect(row.status).toBe('HANDLED');
      // ⚠️ 三者都不得为空（契约 5.4）
      expect(row.handlerId).toBe(superAdmin.id);
      expect(row.handleRemark).toBe('含违规信息');
      expect(row.handledAt).toBeInstanceOf(Date);
    }
    expect(store.comments.get(101)!.status).toBe('HIDDEN');
    expect(store.episodes.get(11)!.commentCount).toBe(4);
    expect(store.dramas.get(1)!.commentCount).toBe(4);
    // ⚠️ 5 条举报 → 1 条日志（不是 5 条）
    expect(store.adminLogs).toHaveLength(1);
    expect(store.adminLogs[0]!['action']).toBe('REPORT_HANDLE');
    expect(store.adminLogs[0]!['detail']).toMatchObject({ handledReports: 5 });
  });

  it('REJECT → 5 条同目标全变 REJECTED，评论状态不动', async () => {
    const { store, service } = setup(seedFiveReports);

    const res = await service.handleReport(superAdmin, 203, handleDto('REJECT', '举报不成立'));

    expect(res.status).toBe('REJECTED');
    expect(res.handledReports).toBe(5);
    expect(res.contentChanged).toBe(false);
    for (let i = 0; i < 5; i += 1) {
      expect(store.reports.get(201 + i)!.status).toBe('REJECTED');
    }
    expect(store.comments.get(101)!.status).toBe('NORMAL');
    expect(store.episodes.get(11)!.commentCount).toBe(5);
  });

  it('DELETE_COMMENT → 软删 + 清 comment_like + 结案', async () => {
    const { store, service } = setup((s) => {
      seedFiveReports(s);
      s.commentLikes.set('7:101', { userId: 7, commentId: 101 });
    });

    await service.handleReport(superAdmin, 201, handleDto('DELETE_COMMENT'));

    expect(store.comments.get(101)!.status).toBe('DELETED');
    expect(store.commentLikes.size).toBe(0);
    expect(store.episodes.get(11)!.commentCount).toBe(4);
    expect(store.reports.get(202)!.status).toBe('HANDLED');
  });

  it('重复处置同一目标 → 幂等：不报错、不再改内容、不重复写日志', async () => {
    const { store, service } = setup(seedFiveReports);

    await service.handleReport(superAdmin, 201, handleDto('HIDE_COMMENT'));
    const logsAfterFirst = store.adminLogs.length;

    const again = await service.handleReport(superAdmin, 201, handleDto('HIDE_COMMENT'));

    expect(again.alreadyHandled).toBe(true);
    expect(again.handledReports).toBe(0);
    expect(again.contentChanged).toBe(false);
    expect(store.adminLogs).toHaveLength(logsAfterFirst);
    expect(store.episodes.get(11)!.commentCount).toBe(4); // 不双扣
  });

  it('举报不存在 → 21402', async () => {
    const { service } = setup(seedFiveReports);
    expect(await codeOf(() => service.handleReport(superAdmin, 999, handleDto('REJECT')))).toBe(
      EC.REPORT_NOT_FOUND_OR_HANDLED,
    );
  });

  it('action 与目标类型不符（HIDE_COMMENT 用在 DRAMA 举报）→ 21403', async () => {
    const { service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.reports.set(201, reportRow({ targetType: 'DRAMA', targetId: 1 }));
    });

    expect(await codeOf(() => service.handleReport(superAdmin, 201, handleDto('HIDE_COMMENT')))).toBe(
      EC.REPORT_ACTION_INVALID,
    );
  });

  it('ADMIN 对 DRAMA 举报用 OFFLINE_DRAMA → 20102（仅超管）', async () => {
    const { store, service, updateShelf } = setup((s) => {
      seedDramaAndEpisode(s);
      s.reports.set(201, reportRow({ targetType: 'DRAMA', targetId: 1 }));
    });

    expect(await codeOf(() => service.handleReport(plainAdmin, 201, handleDto('OFFLINE_DRAMA')))).toBe(
      EC.FORBIDDEN,
    );
    expect(updateShelf).not.toHaveBeenCalled();
    expect(store.reports.get(201)!.status).toBe('PENDING');
  });

  it('OFFLINE_DRAMA：复用 b03 的 updateShelf 一次，并结案同目标举报', async () => {
    const { store, service, updateShelf } = setup((s) => {
      seedDramaAndEpisode(s);
      for (let i = 0; i < 3; i += 1) {
        s.reports.set(201 + i, reportRow({ id: 201 + i, targetType: 'DRAMA', targetId: 1 }));
      }
    });

    const res = await service.handleReport(superAdmin, 201, handleDto('OFFLINE_DRAMA'));

    expect(updateShelf).toHaveBeenCalledTimes(1);
    expect(updateShelf).toHaveBeenCalledWith(
      superAdmin,
      1,
      expect.objectContaining({ shelfStatus: 'OFFLINE' }),
    );
    expect(res.handledReports).toBe(3);
    expect(store.adminLogs.map((l) => l['action'])).toEqual(['REPORT_HANDLE']);
  });

  it('剧已下线再 OFFLINE_DRAMA → 不重新下架、不重复写 DRAMA_OFFLINE，但仍结案新举报', async () => {
    const { store, service, updateShelf } = setup((s) => {
      seedDramaAndEpisode(s);
      s.dramas.set(1, dramaRow({ shelfStatus: 'OFFLINE' }));
      s.reports.set(201, reportRow({ targetType: 'DRAMA', targetId: 1 }));
    });

    const res = await service.handleReport(superAdmin, 201, handleDto('OFFLINE_DRAMA'));

    expect(updateShelf).not.toHaveBeenCalled();
    expect(res.handledReports).toBe(1);
    expect(res.contentChanged).toBe(false);
    expect(store.adminLogs.map((l) => l['action'])).toEqual(['REPORT_HANDLE']);
  });

  it('剧已下线 + 举报已处理 → 完全幂等（无日志、不下架、不报错）', async () => {
    const { store, service, updateShelf } = setup((s) => {
      seedDramaAndEpisode(s);
      s.dramas.set(1, dramaRow({ shelfStatus: 'OFFLINE' }));
      s.reports.set(201, reportRow({ targetType: 'DRAMA', targetId: 1, status: 'HANDLED' }));
    });

    const res = await service.handleReport(superAdmin, 201, handleDto('OFFLINE_DRAMA'));

    expect(res.alreadyHandled).toBe(true);
    expect(updateShelf).not.toHaveBeenCalled();
    expect(store.adminLogs).toHaveLength(0);
  });

  it('剧已被删除（多态 id 无外键）→ 仍能结案，不 500', async () => {
    const { store, service } = setup((s) => {
      s.reports.set(201, reportRow({ targetType: 'DRAMA', targetId: 4242 }));
    });

    const res = await service.handleReport(superAdmin, 201, handleDto('OFFLINE_DRAMA'));

    expect(res.handledReports).toBe(1);
    expect(store.reports.get(201)!.status).toBe('HANDLED');
  });

  it('OFFLINE_EPISODE：同时置 auditStatus=REJECTED，写 drama_audit_log，且不碰 drama', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      for (let i = 0; i < 2; i += 1) {
        s.reports.set(201 + i, reportRow({ id: 201 + i, targetType: 'EPISODE', targetId: 11 }));
      }
    });

    const res = await service.handleReport(superAdmin, 201, handleDto('OFFLINE_EPISODE'));

    const ep = store.episodes.get(11)!;
    expect(ep.shelfStatus).toBe('OFFLINE');
    // ⚠️ 只改 shelfStatus 会被「重新上架」静默复活（契约 5.4 的专项说明）
    expect(ep.auditStatus).toBe('REJECTED');
    expect(store.auditLogs).toHaveLength(1);
    expect(store.auditLogs[0]).toMatchObject({
      dramaId: 1,
      episodeId: 11,
      auditorId: superAdmin.id,
      action: 'REJECTED',
      remark: '举报处置：含违规信息',
    });
    expect(res.handledReports).toBe(2);
    // ⚠️ 不调 recompute（本 Service 根本没注入 DramaStatusService）：
    //    剧的 auditStatus 必须原样不动
    expect(store.dramas.get(1)!.auditStatus).toBe('APPROVED');
  });

  it('OFFLINE_EPISODE 的审核备注截断到列宽（512）', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.reports.set(201, reportRow({ targetType: 'EPISODE', targetId: 11 }));
    });

    await service.handleReport(superAdmin, 201, handleDto('OFFLINE_EPISODE', 'x'.repeat(512)));

    expect(String(store.auditLogs[0]!['remark']).length).toBe(512);
  });

  it('重复 OFFLINE_EPISODE（集已是 OFFLINE+REJECTED）→ 不重复写审核日志', async () => {
    const { store, service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.episodes.set(11, episodeRow({ shelfStatus: 'OFFLINE', auditStatus: 'REJECTED' }));
      s.reports.set(201, reportRow({ targetType: 'EPISODE', targetId: 11 }));
    });

    const res = await service.handleReport(superAdmin, 201, handleDto('OFFLINE_EPISODE'));

    expect(res.contentChanged).toBe(false);
    expect(res.handledReports).toBe(1);
    expect(store.auditLogs).toHaveLength(0);
    expect(store.adminLogs.map((l) => l['action'])).toEqual(['REPORT_HANDLE']);
  });

  it('举报队列默认 createdAt ASC，并给出 waitingHours 与目标预览', async () => {
    const { service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.comments.set(101, commentRow());
      s.reports.set(201, reportRow({ id: 201, createdAt: new Date('2026-10-01T10:00:00Z') }));
      s.reports.set(202, reportRow({ id: 202, createdAt: new Date('2026-10-01T00:00:00Z') }));
    });

    const page = await service.listReports(reportQuery());

    expect(page.list.map((r) => r.id)).toEqual([202, 201]);
    expect(page.list[0]!.waitingHours).toBeGreaterThanOrEqual(page.list[1]!.waitingHours);
    expect(page.list[0]!.target).toMatchObject({ type: 'COMMENT', id: 101, dramaId: 1 });
    expect(page.list[0]!.reporterNickname).toBe('举报人');
  });

  it('举报目标已被删除 → target 为 null（列表不 500）', async () => {
    const { service } = setup((s) => {
      s.reports.set(201, reportRow({ targetType: 'COMMENT', targetId: 4242 }));
    });

    const page = await service.listReports(reportQuery());

    expect(page.list[0]!.target).toBeNull();
  });
});

describe('AdminInteractionService · 屏蔽词库', () => {
  it('批量导入：重复词计入 skipped，并 invalidate 缓存', async () => {
    const { store, service, invalidate } = setup((s) => {
      s.words.set(1, { id: 1, word: '代购', level: 'BLOCK', createdAt: baseTime() });
    });

    const res = await service.createSensitiveWords(superAdmin, {
      words: ['加微信', '代购', '刷单'],
      level: 'BLOCK',
    } as CreateSensitiveWordsDto);

    expect(res).toEqual({ inserted: 2, skipped: 1 });
    expect(store.words.size).toBe(3);
    // ⚠️ 不刷新的话新词最长 60 秒才生效（契约 5.7）
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(store.adminLogs.map((l) => l['action'])).toEqual(['SENSITIVE_WORD_CREATE']);
  });

  it('同一份清单里重复出现的词也算 skipped（inserted + skipped === 输入项数）', async () => {
    const { store, service } = setup();

    const res = await service.createSensitiveWords(superAdmin, {
      words: [`d${''}up`, 'dup', '  dup  ', 'other'],
    } as CreateSensitiveWordsDto);

    expect(res).toEqual({ inserted: 2, skipped: 2 });
    expect(res.inserted + res.skipped).toBe(4);
    expect(store.words.size).toBe(2);
  });

  it('全部重复 → inserted 0，且不白刷缓存', async () => {
    const { service, invalidate } = setup((s) => {
      s.words.set(1, { id: 1, word: '代购', level: 'BLOCK', createdAt: baseTime() });
    });

    const res = await service.createSensitiveWords(superAdmin, {
      words: ['代购'],
    } as CreateSensitiveWordsDto);

    expect(res).toEqual({ inserted: 0, skipped: 1 });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('空词表 → 21405', async () => {
    const { service } = setup();
    expect(
      await codeOf(() =>
        service.createSensitiveWords(superAdmin, { words: [] } as CreateSensitiveWordsDto),
      ),
    ).toBe(EC.SENSITIVE_WORD_EMPTY);
  });

  it('删除存在的词 → invalidate + 写日志', async () => {
    const { store, service, invalidate } = setup((s) => {
      s.words.set(1, { id: 1, word: '加微信', level: 'BLOCK', createdAt: baseTime() });
    });

    const res = await service.deleteSensitiveWord(superAdmin, 1);

    expect(res).toEqual({ ok: true });
    expect(store.words.size).toBe(0);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(store.adminLogs[0]!['action']).toBe('SENSITIVE_WORD_DELETE');
  });

  it('删除不存在的词 → 幂等成功，不刷缓存也不写日志', async () => {
    const { store, service, invalidate } = setup();

    const res = await service.deleteSensitiveWord(superAdmin, 999);

    expect(res).toEqual({ ok: true });
    expect(invalidate).not.toHaveBeenCalled();
    expect(store.adminLogs).toHaveLength(0);
  });

  it('词库列表支持关键词搜索与分页', async () => {
    const { service } = setup((s) => {
      s.words.set(1, { id: 1, word: '加微信', level: 'BLOCK', createdAt: baseTime() });
      s.words.set(2, { id: 2, word: '代购', level: 'REPLACE', createdAt: baseTime() });
    });

    const page = await service.listSensitiveWords(wordQuery({ keyword: '微信' }));

    expect(page.total).toBe(1);
    expect(page.list[0]!.word).toBe('加微信');
  });
});

describe('AdminInteractionService · 评论列表', () => {
  it('按剧 / 集 / 用户 / 状态筛选（后台能看到 HIDDEN / DELETED）', async () => {
    const { service } = setup((s) => {
      seedDramaAndEpisode(s);
      s.dramas.set(2, dramaRow({ id: 2 }));
      s.episodes.set(22, episodeRow({ id: 22, dramaId: 2 }));
      s.comments.set(101, commentRow({ id: 101, status: 'NORMAL' }));
      s.comments.set(102, commentRow({ id: 102, status: 'HIDDEN' }));
      s.comments.set(103, commentRow({ id: 103, status: 'DELETED', userId: 8 }));
      s.comments.set(104, commentRow({ id: 104, episodeId: 22, episode: { dramaId: 2, epNo: 1, title: '第一集', drama: { title: '剧二' } } }));
    });

    const byDrama = await service.listComments(question({ dramaId: 1 }));
    expect(byDrama.list.map((c) => c.id).sort()).toEqual([101, 102, 103]);

    const byEpisode = await service.listComments(question({ episodeId: 22 }));
    expect(byEpisode.list.map((c) => c.id)).toEqual([104]);

    const byUser = await service.listComments(question({ userId: 8 }));
    expect(byUser.list.map((c) => c.id)).toEqual([103]);

    const byStatus = await service.listComments(question({ status: 'HIDDEN' }));
    expect(byStatus.list.map((c) => c.id)).toEqual([102]);

    const first = byDrama.list.find((c) => c.id === 101) as AdminCommentVo;
    expect(first).toMatchObject({
      nickname: '小明',
      epNo: 1,
      episodeTitle: '第一集',
      dramaId: 1,
      dramaTitle: '测试剧',
    });
  });
});

describe('AdminInteractionController · 权限', () => {
  it('类级 @RequireRole(SUPER_ADMIN, ADMIN) —— CREATOR 访问任意方法都是 20102', () => {
    const roles = Reflect.getMetadata(REQUIRE_ROLE_KEY, AdminInteractionController) as string[];
    expect(roles).toEqual([AdminRole.SUPER_ADMIN, AdminRole.ADMIN]);
    expect(roles).not.toContain(AdminRole.CREATOR);
  });
});
