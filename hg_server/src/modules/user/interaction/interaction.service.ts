import { Injectable, Logger } from '@nestjs/common';

import { EC } from '../../../common/constants/error-code.js';
import { CommentTransitionService } from '../../../common/comment/comment-transition.service.js';
import { SensitiveWordService } from '../../../common/config/sensitive-word.service.js';
import { SysConfigService } from '../../../common/config/sys-config.service.js';
import {
  cursorResult,
  decodeCursor,
  encodeCursor,
  pageResult,
  type CursorResult,
  type PageResult,
} from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { buildSliceSigner } from '../../../common/play/slice-url.js';
import { isPrismaError, isWriteConflict } from '../../../common/prisma-error.js';
import { CosService } from '../../../common/storage/cos.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type {
  FinishStatus,
  ReportTargetType,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type {
  CreateCommentDto,
  CreateReportDto,
  DramaIdDto,
  EpisodeIdDto,
  ListCommentsDto,
  ListFavoritesDto,
} from './dto/interaction.dto.js';

/**
 * `comment.content` 的列宽上限（`VarChar(1000)`）。
 *
 * ⚠️ `sys_config.comment_max_length` 的可配范围是 10–5000，**大于列宽**。
 *    真正生效的上限取两者较小值，否则运营把它调到 5000 后，
 *    一条 2000 字的评论会撞列宽 → Prisma 报错 → 500。
 *    截断到列宽，并把超限拦成 `20906`（而不是 500）。
 */
const COMMENT_COLUMN_MAX = 1000;

// ────────────────────────── 响应契约 ──────────────────────────

/** 收藏态（写接口返回**变更后**的计数，客户端直接更新 UI） */
export interface FavoriteStateVo {
  favorited: boolean;
  favoriteCount: number;
}

/** 点赞态（集维度 / 评论维度共用同一形状） */
export interface LikeStateVo {
  liked: boolean;
  likeCount: number;
}

/** 是否已收藏（`GET /favorites/:dramaId`） */
export interface FavoriteCheckVo {
  favorited: boolean;
}

/**
 * 「我的收藏」条目 —— **字段与 `c03` 的 `DramaCardVo` 完全一致**，
 * 让 App 能直接复用剧卡片组件（`interaction_favorites.yaml:48`：
 * 「具体字段以 c06 的收藏列表返回为准；**结构同剧卡片**」）。
 */
export interface FavoriteDramaVo {
  id: number;
  title: string;
  /** **带签名的绝对 URL**；库里是空串 → `null`（口径同 `play`/`content`） */
  cover: string | null;
  description: string | null;
  categoryName: string | null;
  totalEpisodes: number;
  freeEpisodeCount: number;
  playCount: number;
  favoriteCount: number;
  likeCount: number;
  finishStatus: FinishStatus;
}

/** 评论列表项 */
export interface CommentVo {
  id: number;
  content: string;
  /** 作者 id（App 用它判断「这条是我发的」→ 显示删除入口） */
  userId: number;
  nickname: string;
  /** 头像原样透传（与 `c01` 登录响应口径一致） */
  avatar: string | null;
  likeCount: number;
  /** 当前用户是否点赞过这条评论 */
  isLiked: boolean;
  createdAt: Date;
}

/** 发评论的响应（契约 §三的示例：只给 id/content/createdAt） */
export interface CommentCreatedVo {
  id: number;
  content: string;
  createdAt: Date;
}

/** 只关心「成功与否」的写接口（同 `c01` logout / `c05` 历史删除的 `{ok:true}`） */
export interface OkVo {
  ok: true;
}

/**
 * 互动模块（`c06-interaction`）：收藏 / 点赞 / 评论 / 举报。
 *
 * ## 维度（`schema.prisma` 文件头 + 契约第二节，**别记混**）
 *
 * | 动作 | 维度 | 唯一索引 |
 * |---|---|---|
 * | 收藏 | **剧** | `(userId, dramaId)` |
 * | 点赞 | **集** | `(userId, episodeId)` |
 * | 评论 | **集** | 无（一人可发多条） |
 * | 点赞评论 | 评论 | `(userId, commentId)` |
 *
 * ## 三个冗余计数列（本模块维护，**必须原子且与增删同事务**）
 *
 * - `drama.favoriteCount` ← 收藏增删（⚠️ c03 的列表卡片与详情都读它，写错列会让三个出口一起漂移）
 * - `drama_episode.likeCount` ← 点赞增删
 * - `comment.likeCount` ← 评论点赞增删
 * - `drama_episode.commentCount` + `drama.commentCount` ← 评论发布/删除（**两级都要动**，5.2）
 *
 * 写法一律是「条件化增删（`createMany skipDuplicates` / `deleteMany`）拿到受影响行数，
 * 只有真变了才动计数」，**绝不「先查再插」**（并发下会重复计数）。
 *
 * ## ⚠️ 与 c07 同源的并发坑（已按 c07 的教训处理）
 *
 * 事务用 `isolationLevel: ReadCommitted`：MySQL 默认 `REPEATABLE READ` 下，
 * 「条件写 → 回读计数」的回读会拿到**旧快照**，于是写接口返回的计数是**变更前**的
 * —— 正好违反验收第 2 条（「返回变更后的计数」）。c07 实测过这个坑（7/10 并发事务读到旧值）。
 */
@Injectable()
export class UserInteractionService {
  private readonly logger = new Logger(UserInteractionService.name);

  /**
   * 封面签名器。口径与 `content.service.ts` / `play.service.ts` **完全一致**：
   * 同一个 `buildSliceSigner`（配了 CDN 走 TypeD，否则走 COS 预签名）。
   * 三者必须同形态，否则同一部剧在不同页面的封面会一个能看一个裂。
   */
  private readonly sliceSigner: (key: string) => string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sensitiveWord: SensitiveWordService,
    private readonly config: SysConfigService,
    // 评论状态转移的**唯一实现**（契约 §5.10）：本模块与 b07 共用，
    // 见 `common/comment/comment-transition.service.ts` 的类注释。
    private readonly commentTransition: CommentTransitionService,
    cos: CosService,
  ) {
    this.sliceSigner = buildSliceSigner({
      cosPresign: (key) => cos.getSignedUrl(key),
    }).signer;
  }

  // ══════════════════════════ 收藏（剧维度）══════════════════════════

  /**
   * 收藏一部剧。
   *
   * ⚠️ **幂等**：重复收藏不再 +1（`skipDuplicates` 拿到 0 行就只回读计数）。
   * 「连点 3 次只有 1 条记录、计数只 +1」是验收第一条。
   */
  async addFavorite(userId: number, dto: DramaIdDto): Promise<FavoriteStateVo> {
    await this.assertDramaVisible(dto.dramaId);

    return this.inTransaction(async (tx) => {
      const created = await tx.userFavorite.createMany({
        data: [{ userId, dramaId: dto.dramaId }],
        skipDuplicates: true, // ← 幂等关键（并发下只有一个请求拿到 count=1）
      });
      if (created.count > 0) {
        await tx.drama.update({
          where: { id: dto.dramaId },
          data: { favoriteCount: { increment: 1 } },
        });
      }
      const favoriteCount = await this.readDramaFavoriteCount(tx, dto.dramaId);
      return { favorited: true, favoriteCount };
    });
  }

  /**
   * 取消收藏。
   *
   * ⚠️ 只有 `deleteMany` 真的删掉了行才 -1，且用**条件更新**（`favoriteCount > 0`）
   *    防止历史漂移把计数减成负数。
   */
  async removeFavorite(userId: number, dramaId: number): Promise<FavoriteStateVo> {
    return this.inTransaction(async (tx) => {
      const deleted = await tx.userFavorite.deleteMany({ where: { userId, dramaId } });
      if (deleted.count > 0) {
        await tx.drama.updateMany({
          where: { id: dramaId, favoriteCount: { gt: 0 } },
          data: { favoriteCount: { decrement: 1 } },
        });
      }
      const favoriteCount = await this.readDramaFavoriteCount(tx, dramaId);
      return { favorited: false, favoriteCount };
    });
  }

  /**
   * 我的收藏（页码型分页）。
   *
   * ⚠️ **已下架的剧不展示，但收藏记录不删**（5.8）—— 下架可能是临时的，
   *    删记录会让重新上架后用户的收藏丢失。过滤放在 `where`（而不是分页后在内存里滤），
   *    否则 `total` 与每页条数都会对不上。
   */
  async listFavorites(
    userId: number,
    query: ListFavoritesDto,
  ): Promise<PageResult<FavoriteDramaVo>> {
    // 与 c03 的公开可见口径一致：只有「已过审 + 已上线」的剧才展示
    const where = {
      userId,
      drama: { shelfStatus: 'ONLINE', auditStatus: 'APPROVED' },
    } as const;

    const [rows, total] = await Promise.all([
      this.prisma.userFavorite.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: query.skip,
        take: query.take,
        include: {
          drama: {
            select: {
              id: true,
              title: true,
              cover: true,
              description: true,
              totalEpisodes: true,
              freeEpisodeCount: true,
              playCount: true,
              favoriteCount: true,
              likeCount: true,
              finishStatus: true,
              category: { select: { name: true } },
            },
          },
        },
      }),
      this.prisma.userFavorite.count({ where }),
    ]);

    return pageResult(
      rows.map((row) => ({
        id: row.drama.id,
        title: row.drama.title,
        // ⚠️ 空串 → null（不是空字符串）：客户端靠 null 渲染占位图
        cover: this.coverUrl(row.drama.cover),
        description: row.drama.description,
        categoryName: row.drama.category?.name ?? null,
        totalEpisodes: row.drama.totalEpisodes,
        freeEpisodeCount: row.drama.freeEpisodeCount,
        playCount: row.drama.playCount,
        favoriteCount: row.drama.favoriteCount,
        likeCount: row.drama.likeCount,
        finishStatus: row.drama.finishStatus,
      })),
      total,
      query,
    );
  }

  /** 是否已收藏（单个布尔，给详情页的收藏按钮初始化用） */
  async isFavorited(userId: number, dramaId: number): Promise<FavoriteCheckVo> {
    const row = await this.prisma.userFavorite.findUnique({
      where: { userId_dramaId: { userId, dramaId } },
      select: { id: true },
    });
    return { favorited: row !== null };
  }

  // ══════════════════════════ 点赞（集维度）══════════════════════════

  /** 点赞一集（幂等；返回**变更后**的 `likeCount`） */
  async addLike(userId: number, dto: EpisodeIdDto): Promise<LikeStateVo> {
    await this.assertEpisodeVisible(dto.episodeId);

    return this.inTransaction(async (tx) => {
      const created = await tx.userLike.createMany({
        data: [{ userId, episodeId: dto.episodeId }],
        skipDuplicates: true,
      });
      if (created.count > 0) {
        await tx.dramaEpisode.update({
          where: { id: dto.episodeId },
          data: { likeCount: { increment: 1 } },
        });
      }
      const likeCount = await this.readEpisodeLikeCount(tx, dto.episodeId);
      return { liked: true, likeCount };
    });
  }

  /** 取消点赞（幂等；计数不会减成负数） */
  async removeLike(userId: number, episodeId: number): Promise<LikeStateVo> {
    return this.inTransaction(async (tx) => {
      const deleted = await tx.userLike.deleteMany({ where: { userId, episodeId } });
      if (deleted.count > 0) {
        await tx.dramaEpisode.updateMany({
          where: { id: episodeId, likeCount: { gt: 0 } },
          data: { likeCount: { decrement: 1 } },
        });
      }
      const likeCount = await this.readEpisodeLikeCount(tx, episodeId);
      return { liked: false, likeCount };
    });
  }

  // ══════════════════════════ 评论（集维度）══════════════════════════

  /**
   * 评论列表（游标分页 + **三层可见性**）。
   *
   * 三层：① 评论本身 `status = NORMAL`（`HIDDEN`/`DELETED` 都不下发）
   *       ② 集可见（`ONLINE + APPROVED + READY`）③ 剧可见（`ONLINE + APPROVED`）。
   * 只校验剧集级不行 —— 剧下架后凭旧链接仍能读到评论区（5.9）。
   */
  async listComments(
    userId: number,
    query: ListCommentsDto,
  ): Promise<CursorResult<CommentVo>> {
    // ②③ 由它保证（剧集 + 剧双层 + 切片就绪）
    await this.assertEpisodeVisible(query.episodeId);

    const limit = query.limit;
    const cursor = this.parseCommentCursor(query.cursor);

    const rows = await this.prisma.comment.findMany({
      where: {
        episodeId: query.episodeId,
        status: 'NORMAL', // ①
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      // 评论持续新增，必须用 (createdAt, id) 双列游标才不会漏行/重复
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: { user: { select: { id: true, nickname: true, avatar: true } } },
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    // `isLiked`：一次查本页的点赞关系（不要逐条查）
    const likedIds = await this.loadLikedCommentIds(
      userId,
      page.map((row) => row.id),
    );

    const list: CommentVo[] = page.map((row) => ({
      id: row.id,
      content: row.content,
      userId: row.userId,
      nickname: row.user.nickname,
      avatar: row.user.avatar,
      likeCount: row.likeCount,
      isLiked: likedIds.has(row.id),
      createdAt: row.createdAt,
    }));

    const nextCursor =
      hasMore && last
        ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
        : null;

    return cursorResult(list, nextCursor);
  }

  /**
   * 发评论。
   *
   * 顺序照 5.3 / 5.9：① 评论开关（`20908`）② 目标可见（`20907`）
   * ③ 空（`20905`）④ 超长（`20906`）⑤ 敏感词（`20901`）
   * ⑥ 同一事务里「插评论 + 两级 `commentCount` +1」。
   */
  async createComment(
    userId: number,
    dto: CreateCommentDto,
  ): Promise<CommentCreatedVo> {
    // ① 风控开关：**必须真的读** sys_config，否则运营以为关掉了
    if (!(await this.config.get('comment_enabled'))) {
      throw new BizException(EC.COMMENT_DISABLED);
    }

    // ② 目标可见（剧集级 + 剧级 + READY）
    const episode = await this.assertEpisodeVisible(dto.episodeId);

    // ③ 空内容（含纯空白）
    const content = (dto.content ?? '').trim();
    if (content === '') throw new BizException(EC.COMMENT_EMPTY);

    // ④ 长度：配置值夹到列宽（见 COMMENT_COLUMN_MAX）
    const configured = await this.config.get('comment_max_length');
    const maxLength = Math.min(configured, COMMENT_COLUMN_MAX);
    if (content.length > maxLength) {
      throw new BizException(EC.COMMENT_TOO_LONG, `评论最多 ${maxLength} 字`);
    }

    // ⑤ 敏感词：REPLACE 替换后正常发布；BLOCK 直接拒绝
    const filtered = await this.sensitiveWord.filter(content);
    if (filtered.blocked) throw new BizException(EC.COMMENT_SENSITIVE);

    // ⑥ 插评论 + 两级计数，同一事务
    return this.inTransaction(async (tx) => {
      const comment = await tx.comment.create({
        data: {
          userId,
          episodeId: dto.episodeId,
          content: filtered.text,
          status: 'NORMAL',
          // ⚠️ `parentId` **本期不落库**：契约 §八「MVP 只做一级评论」，
          //    `comment` 表也没有 `replyCount` 列，无法维护回复计数。
          //    将来若做回复，需要同时做三件事：校验父评论同集且 NORMAL、
          //    维护父评论的回复数（需先加列）、列表支持二级结构。
        },
        select: { id: true, content: true, createdAt: true },
      });

      await tx.dramaEpisode.update({
        where: { id: dto.episodeId },
        data: { commentCount: { increment: 1 } },
      });
      await tx.drama.update({
        where: { id: episode.dramaId },
        data: { commentCount: { increment: 1 } },
      });

      return comment;
    });
  }

  /**
   * 删除自己的评论（**软删除**，保留证据链）。
   *
   * 归属与状态按 5.5 / 5.10：
   * 1. `findFirst({ id, userId })` —— `userId` 合并进条件（防越权，别人删 → `20902`）
   * 2. 依次尝试两条转移，各带自己的 delta：
   *    `NORMAL → DELETED` 是 **-1**，`HIDDEN → DELETED` 是 **0**
   *    （隐藏那一步已经扣过，按操作给固定 -1 会多扣 —— 真实路径：
   *     管理员先隐藏、用户随后自己删除）
   * 3. 两条都没命中 → 已经是 `DELETED` → **幂等返回成功**
   */
  async deleteComment(userId: number, commentId: number): Promise<OkVo> {
    return this.inTransaction(async (tx) => {
      const comment = await tx.comment.findFirst({
        where: { id: commentId, userId }, // ← userId 合并进条件
        include: { episode: { select: { dramaId: true } } },
      });
      if (!comment) throw new BizException(EC.COMMENT_NOT_FOUND_OR_FORBIDDEN);

      const { dramaId } = comment.episode;
      if (
        await this.commentTransition.transitionComment(tx, comment.id, dramaId, comment.episodeId, 'NORMAL', 'DELETED', -1)
      ) {
        return { ok: true };
      }
      if (
        await this.commentTransition.transitionComment(tx, comment.id, dramaId, comment.episodeId, 'HIDDEN', 'DELETED', 0)
      ) {
        return { ok: true };
      }
      // 已经是 DELETED：幂等
      return { ok: true };
    });
  }

  /**
   * 点赞评论（幂等；返回**变更后**的 `likeCount`）。
   *
   * ⚠️ 被点赞的评论必须 `NORMAL`（`HIDDEN`/`DELETED` 视为不存在 → `20902`），
   *    且它所属的集/剧仍可见（否则旧链接能给下架内容点赞 → `20907`）。
   *    契约 5.9 只列了「点赞（集）/评论发布/评论列表」三个入口，
   *    这里把「评论点赞」也纳入同一套可见性校验（同性质，理由一致）。
   */
  async likeComment(userId: number, commentId: number): Promise<LikeStateVo> {
    const comment = await this.loadVisibleComment(commentId);

    return this.inTransaction(async (tx) => {
      const created = await tx.commentLike.createMany({
        data: [{ userId, commentId: comment.id }],
        skipDuplicates: true,
      });
      if (created.count > 0) {
        await tx.comment.update({
          where: { id: comment.id },
          data: { likeCount: { increment: 1 } },
        });
      }
      const row = await tx.comment.findUniqueOrThrow({
        where: { id: comment.id },
        select: { likeCount: true },
      });
      return { liked: true, likeCount: row.likeCount };
    });
  }

  /** 取消点赞评论（幂等；计数不会减成负数） */
  async unlikeComment(userId: number, commentId: number): Promise<LikeStateVo> {
    const comment = await this.loadVisibleComment(commentId);

    return this.inTransaction(async (tx) => {
      const deleted = await tx.commentLike.deleteMany({
        where: { userId, commentId: comment.id },
      });
      if (deleted.count > 0) {
        await tx.comment.updateMany({
          where: { id: comment.id, likeCount: { gt: 0 } },
          data: { likeCount: { decrement: 1 } },
        });
      }
      const row = await tx.comment.findUniqueOrThrow({
        where: { id: comment.id },
        select: { likeCount: true },
      });
      return { liked: false, likeCount: row.likeCount };
    });
  }

  // ══════════════════════════ 举报 ══════════════════════════

  /**
   * 提交举报。
   *
   * ⚠️ **防重复靠唯一索引 `(reporterId, targetType, targetId)`**
   *    —— 捕获 `P2002` 转 `20903`，**绝不「先查再插」**（并发双击会双双通过检查，
   *    第二个请求撞唯一索引变成 500）。
   */
  async createReport(userId: number, dto: CreateReportDto): Promise<OkVo> {
    await this.assertReportTarget(userId, dto.targetType, dto.targetId);

    try {
      await this.prisma.report.create({
        data: {
          reporterId: userId,
          targetType: dto.targetType,
          targetId: dto.targetId,
          reason: dto.reason.trim(),
          description: dto.description?.trim() ?? null,
        },
      });
    } catch (e) {
      if (isPrismaError(e, 'P2002')) {
        // 同一用户对同一目标只能举报一次（契约 §5.6 的取舍）
        throw new BizException(EC.REPORT_DUPLICATED);
      }
      throw e;
    }
    return { ok: true };
  }

  // ══════════════════════════ 内部：可见性 / 归属 ══════════════════════════

  /**
   * 剧集可见性：**剧集级 + 剧级**双层 + 切片就绪（同 `c05-play` 5.4）。
   *
   * ⚠️ 不要只校验剧集级 —— 剧下架时虽然会联动剧集，但这里是双保险。
   */
  private async assertEpisodeVisible(
    episodeId: number,
  ): Promise<{ id: number; dramaId: number }> {
    const episode = await this.prisma.dramaEpisode.findFirst({
      where: {
        id: episodeId,
        shelfStatus: 'ONLINE',
        auditStatus: 'APPROVED',
        mediaStatus: 'READY',
        drama: { shelfStatus: 'ONLINE', auditStatus: 'APPROVED' },
      },
      select: { id: true, dramaId: true },
    });
    if (!episode) throw new BizException(EC.INTERACTION_TARGET_UNAVAILABLE);
    return episode;
  }

  /** 剧可见性（收藏用：不存在 / 未过审 / 已下架统一 `20907`） */
  private async assertDramaVisible(dramaId: number): Promise<{ id: number }> {
    const drama = await this.prisma.drama.findFirst({
      where: { id: dramaId, shelfStatus: 'ONLINE', auditStatus: 'APPROVED' },
      select: { id: true },
    });
    if (!drama) throw new BizException(EC.INTERACTION_TARGET_UNAVAILABLE);
    return drama;
  }

  /** 取一条「可见的评论」：评论必须 NORMAL，且它所属的集/剧仍可见 */
  private async loadVisibleComment(
    commentId: number,
  ): Promise<{ id: number; episodeId: number }> {
    const comment = await this.prisma.comment.findFirst({
      where: { id: commentId, status: 'NORMAL' },
      select: { id: true, episodeId: true },
    });
    if (!comment) throw new BizException(EC.COMMENT_NOT_FOUND_OR_FORBIDDEN);
    // 集/剧不可见 → 旧链接不能继续点赞
    await this.assertEpisodeVisible(comment.episodeId);
    return comment;
  }

  /**
   * 举报目标的存在性与「不能举报自己」。
   *
   * ⚠️ `report.targetId` 是**多态 id、没有外键**，所以必须自己校验 ——
   *    否则一个不存在的 id 会在后台举报队列里留下查不到目标的垃圾行。
   */
  private async assertReportTarget(
    userId: number,
    targetType: ReportTargetType,
    targetId: number,
  ): Promise<void> {
    if (targetType === 'COMMENT') {
      const comment = await this.prisma.comment.findUnique({
        where: { id: targetId },
        select: { userId: true },
      });
      if (!comment) throw new BizException(EC.COMMENT_NOT_FOUND_OR_FORBIDDEN);
      // 5.7 不能举报自己发的评论
      if (comment.userId === userId) throw new BizException(EC.REPORT_SELF);
      return;
    }

    if (targetType === 'EPISODE') {
      const episode = await this.prisma.dramaEpisode.findUnique({
        where: { id: targetId },
        select: { id: true },
      });
      // ⚠️ 这里**只校验存在性**，不要求 ONLINE/APPROVED ——
      //    用户正是要举报已经看到的问题内容，下架的也可能需要举报。
      if (!episode) throw new BizException(EC.INTERACTION_TARGET_UNAVAILABLE);
      return;
    }

    // DRAMA
    const drama = await this.prisma.drama.findUnique({
      where: { id: targetId },
      select: { id: true },
    });
    if (!drama) throw new BizException(EC.INTERACTION_TARGET_UNAVAILABLE);
  }

  // ══════════════════════════ 内部：计数读回（变更后）══════════════════════════

  private async readDramaFavoriteCount(
    tx: Prisma.TransactionClient,
    dramaId: number,
  ): Promise<number> {
    const row = await tx.drama.findUnique({
      where: { id: dramaId },
      select: { favoriteCount: true },
    });
    return row?.favoriteCount ?? 0;
  }

  private async readEpisodeLikeCount(
    tx: Prisma.TransactionClient,
    episodeId: number,
  ): Promise<number> {
    const row = await tx.dramaEpisode.findUnique({
      where: { id: episodeId },
      select: { likeCount: true },
    });
    return row?.likeCount ?? 0;
  }

  // ══════════════════════════ 内部：评论状态转移（5.10）══════════════════════════

  // ══════════════════════════ 内部：事务 / 游标 / 封面 ══════════════════════════

  /**
   * 事务包装（与 `c07` 的 `UserTradeService.inTransaction` 同款）。
   *
   * ⚠️ **`isolationLevel: ReadCommitted` 是正确性的一部分**：MySQL 默认
   *    `REPEATABLE READ` 会把「条件写之后回读的计数」读成**旧快照**，
   *    于是写接口返回的是**变更前**的计数 —— 违反「返回变更后的计数」这条验收。
   *    （`c07` 实测：10 个并发发货事务里 7 个读到旧值。）
   *
   * 只对 `P2034`（写冲突/死锁）重试；**不重试 `P2002`** —— 在本模块里
   * 唯一索引冲突是有业务语义的（已收藏/已点赞/已举报），必须转成业务码。
   */
  private async inTransaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    attempts = 3,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await this.prisma.$transaction(fn, {
          isolationLevel: 'ReadCommitted',
          maxWait: 10_000,
          timeout: 15_000,
        });
      } catch (e) {
        if (!isWriteConflict(e)) throw e;
        lastError = e;
        this.logger.warn(`事务写冲突（P2034），第 ${attempt + 1} 次重试`);
      }
    }
    throw lastError;
  }

  /** 评论游标：`(createdAt, id)`，不透明 base64（客户端不得构造） */
  private parseCommentCursor(
    cursor: string | undefined,
  ): { createdAt: Date; id: number } | null {
    if (!cursor) return null;
    const raw = decodeCursor(cursor);
    if (!raw) return null;
    const iso = raw['createdAt'];
    const id = raw['id'];
    if (typeof iso !== 'string' || typeof id !== 'number' || !Number.isInteger(id)) {
      return null;
    }
    const createdAt = new Date(iso);
    if (Number.isNaN(createdAt.getTime())) return null;
    return { createdAt, id };
  }

  /** 一次查本页评论里「我点过赞的」，避免逐条查询 */
  private async loadLikedCommentIds(
    userId: number,
    commentIds: number[],
  ): Promise<Set<number>> {
    if (commentIds.length === 0) return new Set();
    const rows = await this.prisma.commentLike.findMany({
      where: { userId, commentId: { in: commentIds } },
      select: { commentId: true },
    });
    return new Set(rows.map((row) => row.commentId));
  }

  /** 封面出口的唯一入口：空串/null → `null`，非空 → 带签名的绝对 URL */
  private coverUrl(rawCover: string | null): string | null {
    if (rawCover === null || rawCover === '') return null;
    return this.sliceSigner(rawCover);
  }
}
