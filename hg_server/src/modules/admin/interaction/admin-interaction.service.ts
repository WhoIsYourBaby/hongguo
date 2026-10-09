import { Injectable, Logger } from '@nestjs/common';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { CommentTransitionService } from '../../../common/comment/comment-transition.service.js';
import { SensitiveWordService } from '../../../common/config/sensitive-word.service.js';
import { EC } from '../../../common/constants/error-code.js';
import { pageResult, type PageResult } from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { isWriteConflict } from '../../../common/prisma-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  AdminRole,
  ReportStatus,
  ReportTargetType,
  ShelfStatus,
} from '../../../generated/prisma/enums.js';
import type {
  AuditStatus,
  CommentStatus,
  SensitiveWordLevel,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AdminContentService } from '../content/admin-content.service.js';
import type {
  CreateSensitiveWordsDto,
  HandleReportDto,
  ListAdminCommentsDto,
  ListReportsDto,
  ListSensitiveWordsDto,
  ReportAction,
  UpdateCommentStatusDto,
} from './dto/admin-interaction.dto.js';

/**
 * 「已等待 X 小时」的换算基数（契约 5.6）—— 举报积压直接导致违规内容长期在线，
 * 队列要按等待时长升序，并把时长下发给运营。
 */
const HOUR_MS = 3_600_000;

/**
 * `drama_audit_log.remark` 的列宽。`OFFLINE_EPISODE` 会写
 * `举报处置：{remark}`，而 `comment.handle_remark` / `report.handle_remark`
 * 允许 512 字 —— 拼前缀后可能超列宽，必须截断，否则举报处置会 500。
 */
const AUDIT_REMARK_MAX = 512;

/**
 * 本模块写入 `admin_operation_log.action` 的动作码。
 *
 * `REPORT_HANDLE` / `COMMENT_HIDE` 是 `s00` §6.4 已登记的两个；
 * 其余三个（恢复 / 删除 / 词库增删）与它们同类 —— 都是「改了什么」必须可追溯。
 *
 * ⚠️ 本模块的日志**全部由 Service 写**，控制器上不标 `@LogAction`：
 *    · 动作名要按方向 / 动作取值区分（隐藏 vs 恢复 vs 删除同一个 URL，
 *      `OFFLINE_DRAMA` vs `REJECT` 同一个 URL），而 `@LogAction` 只收静态字面量
 *    · 处置日志必须与状态转移**同事务**（拦截器是响应后的 fire-and-forget）
 *    · 合并处置 5 条举报只写**一条**日志，detail 里带 `handledReports: 5`
 */
const LOG_ACTION = {
  commentHide: 'COMMENT_HIDE',
  commentRestore: 'COMMENT_RESTORE',
  commentDelete: 'COMMENT_DELETE',
  reportHandle: 'REPORT_HANDLE',
  wordCreate: 'SENSITIVE_WORD_CREATE',
  wordDelete: 'SENSITIVE_WORD_DELETE',
} as const;

// ────────────────────────── 响应契约 ──────────────────────────

/** 评论列表项（后台口径：**含** `HIDDEN` / `DELETED`，用户端只给 `NORMAL`） */
export interface AdminCommentVo {
  id: number;
  content: string;
  status: CommentStatus;
  userId: number;
  nickname: string;
  avatar: string | null;
  episodeId: number;
  epNo: number;
  episodeTitle: string | null;
  dramaId: number;
  dramaTitle: string;
  likeCount: number;
  createdAt: Date;
}

/** 隐藏 / 恢复 / 删除的响应。`changed=false` = 幂等命中（当前状态已是目标态） */
export interface CommentStatusVo {
  id: number;
  status: CommentStatus;
  changed: boolean;
}

/**
 * 举报的**目标预览**。
 *
 * ⚠️ `report.targetId` 是**多态 id、没有外键**（`c06` 的创建路径不校验可见性，
 * 目标可能已被删除）—— 所以列表必须容忍查不到目标，返回 `null` 而不是 500。
 */
export type ReportTargetVo =
  | {
      type: 'COMMENT';
      id: number;
      content: string;
      status: CommentStatus;
      userId: number;
      nickname: string;
      episodeId: number;
      dramaId: number;
    }
  | {
      type: 'DRAMA';
      id: number;
      title: string;
      shelfStatus: ShelfStatus;
      auditStatus: AuditStatus;
    }
  | {
      type: 'EPISODE';
      id: number;
      epNo: number;
      title: string | null;
      shelfStatus: ShelfStatus;
      auditStatus: AuditStatus;
      dramaId: number;
      dramaTitle: string;
    };

/** 举报队列项 */
export interface ReportVo {
  id: number;
  targetType: ReportTargetType;
  targetId: number;
  reason: string;
  description: string | null;
  status: ReportStatus;
  createdAt: Date;
  /** 「已等待 X 小时」——`createdAt` 与它的组合是列表渲染所需字段 */
  waitingHours: number;
  reporterId: number;
  reporterNickname: string | null;
  handlerId: number | null;
  handlerNickname: string | null;
  handleRemark: string | null;
  handledAt: Date | null;
  target: ReportTargetVo | null;
}

/** 处置一条举报的结果（**同一目标的多条 PENDING 一次处置**） */
export interface HandleReportResultVo {
  reportId: number;
  targetType: ReportTargetType;
  targetId: number;
  action: ReportAction;
  status: ReportStatus;
  /** 本次一并处置的举报条数（含传入的那条）；`0` = 该目标已无 PENDING */
  handledReports: number;
  /** 内容是否真的变了；`false` = 幂等命中（目标已是目标态，未重复写日志） */
  contentChanged: boolean;
  /** 传入的那条举报此前已不是 `PENDING`（§5.5 的重复处置，不报错） */
  alreadyHandled: boolean;
}

export interface SensitiveWordVo {
  id: number;
  word: string;
  level: SensitiveWordLevel;
  createdAt: Date;
}

/** 批量导入结果（契约 5.8） */
export interface ImportSensitiveWordsVo {
  inserted: number;
  skipped: number;
}

export interface OkVo {
  ok: true;
}

/** 事务内的处置产出 */
interface DispositionOutcome {
  handledReports: number;
  contentChanged: boolean;
}

/** 只需要 `adminOperationLog` 委托的最小客户端（事务内 / 事务外都能传） */
type LogClient = Pick<Prisma.TransactionClient, 'adminOperationLog'>;

// ────────────────────────── Service ──────────────────────────

/**
 * 评论与举报（`b07-interaction`）。前缀 `/api/admin/interaction`。
 *
 * ## 权限
 *
 * 类级 `@RequireRole(SUPER_ADMIN, ADMIN)`（`CREATOR` → `20102`）。
 * **`OFFLINE_DRAMA` 仅超管**，与 `permissions.ts` 的 `content:offline` 一致 ——
 * 这一条守卫做不到（取决于请求体里的 `action`），在 Service 里判。
 *
 * ## 四件最容易做错的事（契约 §五，全部有专项注释）
 *
 * 1. **计数 delta 按「转移」而不是按「操作」** —— 复用
 *    `common/comment/comment-transition.service.ts`（c06 与 b07 的唯一实现），
 *    绝不在这里写第二份 delta 表（契约 5.10）。
 * 2. **`OFFLINE_EPISODE` 必须同时把 `auditStatus` 置 `REJECTED`** ——
 *    只改 `shelfStatus` 会被 b03 5.10 的「重新上架」静默复活；
 *    并且**不调** `DramaStatusService.recompute`（见 5.4 的专项说明）。
 * 3. **同一目标（`targetType`+`targetId`）的多条 `PENDING` 一并处置**，
 *    `status`/`handlerId`/`handleRemark`/`handledAt` 一起写；重复处置**幂等**（5.5）。
 * 4. **词库增删后 `SensitiveWordService.invalidate()`** —— 否则新词最长 60 秒才生效（5.7）。
 */
@Injectable()
export class AdminInteractionService {
  private readonly logger = new Logger(AdminInteractionService.name);

  /**
   * `action` 与**被举报目标类型**的对应关系（契约 §二的矩阵）。
   *
   * ⚠️ `EPISODE` 已无 C 端入口，但**枚举值与 `OFFLINE_EPISODE` 必须保留** ——
   *    历史数据与其它受理渠道仍会产出 `EPISODE` 举报。删掉它，管理员对这类举报
   *    只能选 `REJECT`，`report` 永远停在 `PENDING`，举报通道形同摆设。
   */
  private static readonly ACTION_MATRIX: Record<
    ReportTargetType,
    readonly ReportAction[]
  > = {
    COMMENT: ['HIDE_COMMENT', 'DELETE_COMMENT', 'REJECT'],
    DRAMA: ['OFFLINE_DRAMA', 'REJECT'],
    EPISODE: ['OFFLINE_EPISODE', 'REJECT'],
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly sensitiveWord: SensitiveWordService,
    // 评论状态转移的**唯一实现**（契约 5.10）：与 c06 的用户删除共用
    private readonly commentTransition: CommentTransitionService,
    // ⚠️ `OFFLINE_DRAMA` **复用 b03 5.10 的下架逻辑**（剧 + 全部在线集 → OFFLINE，
    //    并写 `DRAMA_OFFLINE` 日志）。**不改 `updateShelf` 的签名与语义**。
    private readonly content: AdminContentService,
  ) {}

  // ══════════════════════════ 评论 ══════════════════════════

  /**
   * 评论列表（按剧 / 集 / 用户 / 状态筛选）。
   *
   * ⚠️ 与 C 端的**唯一区别**：后台不套 `status = NORMAL` 的可见性过滤 ——
   *    被隐藏 / 删除的评论是**证据链**，后台看不到就没法复查处置是否恰当。
   */
  async listComments(
    query: ListAdminCommentsDto,
  ): Promise<PageResult<AdminCommentVo>> {
    const where: Prisma.CommentWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.userId) where.userId = query.userId;
    if (query.episodeId) where.episodeId = query.episodeId;
    // `comment` 表没有 `dramaId`，剧维度筛选穿过 `episode` 关系。
    // 同时给了 `episodeId` 与 `dramaId` 时两个条件都生效（互相印证，不会放大结果集）
    if (query.dramaId) where.episode = { dramaId: query.dramaId };

    const [rows, total] = await Promise.all([
      this.prisma.comment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.take,
        include: {
          user: { select: { id: true, nickname: true, avatar: true } },
          episode: {
            select: {
              id: true,
              epNo: true,
              title: true,
              dramaId: true,
              drama: { select: { title: true } },
            },
          },
        },
      }),
      this.prisma.comment.count({ where }),
    ]);

    return pageResult(
      rows.map((row) => ({
        id: row.id,
        content: row.content,
        status: row.status,
        userId: row.userId,
        nickname: row.user.nickname,
        // 头像原样透传（与 c01 登录响应口径一致，后台不做二次签名）
        avatar: row.user.avatar,
        episodeId: row.episodeId,
        epNo: row.episode.epNo,
        episodeTitle: row.episode.title,
        dramaId: row.episode.dramaId,
        dramaTitle: row.episode.drama.title,
        likeCount: row.likeCount,
        createdAt: row.createdAt,
      })),
      total,
      query,
    );
  }

  /**
   * 隐藏 / 恢复一条评论（两个方向，见契约 5.3 与 5.2 的 delta 表）。
   *
   * | 请求 | 允许的转移 | delta |
   * |---|---|---|
   * | `HIDDEN` | `NORMAL → HIDDEN` | -1 |
   * | `NORMAL` | `HIDDEN → NORMAL`，其次 `DELETED → NORMAL` | +1 |
   *
   * ⚠️ **条件化 + 按转移给 delta**（复用共享服务，绝不无条件 `update` + 固定 `-1`）：
   *    · 两个管理员并发、重复点隐藏、隐藏后用户自己删了 —— 都会双扣
   *    · 「删除」这条转移在 `HIDDEN → DELETED` 时 delta 是 **0**（隐藏时已扣过），
   *      所以 `DELETE /comments/:id` 不在本方法里，见 `deleteComment`
   */
  async updateCommentStatus(
    admin: CurrentAdminEntity,
    commentId: number,
    dto: UpdateCommentStatusDto,
  ): Promise<CommentStatusVo> {
    return this.inTransaction(async (tx) => {
      const comment = await tx.comment.findUnique({
        where: { id: commentId },
        select: { id: true, status: true, episodeId: true, episode: { select: { dramaId: true } } },
      });
      if (!comment) throw new BizException(EC.ADMIN_COMMENT_NOT_FOUND);

      const { dramaId } = comment.episode;

      if (dto.status === 'HIDDEN') {
        // ⚠️ `DELETED → HIDDEN` 不在契约的 delta 表里（它是未定义转移）：
        //    要么 -1（已经在 DELETED 时扣过 → 双扣），要么 0（把「已删除」抹成
        //    「已隐藏」，丢失删除这个事实）。两种都错，所以明确拒绝。
        if (comment.status === 'DELETED') {
          throw new BizException(EC.ADMIN_COMMENT_NOT_FOUND, '评论已删除，不能隐藏');
        }
        const changed = await this.commentTransition.transitionComment(
          tx,
          comment.id,
          dramaId,
          comment.episodeId,
          'NORMAL',
          'HIDDEN',
          -1,
        );
        if (changed) {
          await this.writeLog(tx, admin, LOG_ACTION.commentHide, 'comment', comment.id, {
            from: 'NORMAL',
            to: 'HIDDEN',
            delta: -1,
            episodeId: comment.episodeId,
            dramaId,
          });
        }
        return { id: comment.id, status: 'HIDDEN', changed };
      }

      // 恢复：先试 HIDDEN → NORMAL，再试 DELETED → NORMAL（契约 5.3 的「可恢复」）
      let changed = await this.commentTransition.transitionComment(
        tx,
        comment.id,
        dramaId,
        comment.episodeId,
        'HIDDEN',
        'NORMAL',
        1,
      );
      let from: CommentStatus = 'HIDDEN';
      if (!changed) {
        from = 'DELETED';
        changed = await this.commentTransition.transitionComment(
          tx,
          comment.id,
          dramaId,
          comment.episodeId,
          'DELETED',
          'NORMAL',
          1,
        );
      }
      if (changed) {
        await this.writeLog(tx, admin, LOG_ACTION.commentRestore, 'comment', comment.id, {
          from,
          to: 'NORMAL',
          delta: 1,
          episodeId: comment.episodeId,
          dramaId,
        });
      }
      return { id: comment.id, status: 'NORMAL', changed };
    });
  }

  /**
   * 删除评论（**软删**，保留证据链）。
   *
   * 依次尝试两条转移，**各带自己的 delta**：
   * `NORMAL → DELETED` 是 **-1**，`HIDDEN → DELETED` 是 **0**；
   * 两条都没命中（已经是 `DELETED`）→ 幂等返回成功。
   *
   * ⚠️ 必须一并清理 `comment_like`（契约 §七第 3 条）—— 评论不可见了，
   *    点赞关系跟着留着只会让 `user_like` 之类的对账口径对不上。
   *    `deleteMany` 本身幂等，所以「重复删除」不会报错也不会重复写日志。
   */
  async deleteComment(
    admin: CurrentAdminEntity,
    commentId: number,
  ): Promise<CommentStatusVo> {
    return this.inTransaction(async (tx) => {
      const comment = await tx.comment.findUnique({
        where: { id: commentId },
        select: { id: true, status: true, episodeId: true, episode: { select: { dramaId: true } } },
      });
      if (!comment) throw new BizException(EC.ADMIN_COMMENT_NOT_FOUND);

      const { dramaId } = comment.episode;

      let changed = await this.commentTransition.transitionComment(
        tx,
        comment.id,
        dramaId,
        comment.episodeId,
        'NORMAL',
        'DELETED',
        -1,
      );
      let delta = -1;
      let from: CommentStatus = 'NORMAL';
      if (!changed) {
        from = 'HIDDEN';
        delta = 0; // ← 隐藏那一步已经扣过（契约 5.2 的 delta 表）
        changed = await this.commentTransition.transitionComment(
          tx,
          comment.id,
          dramaId,
          comment.episodeId,
          'HIDDEN',
          'DELETED',
          0,
        );
      }

      const clearedLikes = await tx.commentLike.deleteMany({
        where: { commentId: comment.id },
      });

      if (changed) {
        await this.writeLog(tx, admin, LOG_ACTION.commentDelete, 'comment', comment.id, {
          from,
          to: 'DELETED',
          delta,
          clearedLikes: clearedLikes.count,
          episodeId: comment.episodeId,
          dramaId,
        });
      }
      return { id: comment.id, status: 'DELETED', changed };
    });
  }

  // ══════════════════════════ 举报 ══════════════════════════

  /**
   * 举报队列。**默认按等待时长升序**（`created_at ASC`，契约 5.6）——
   * 举报积压会让违规内容长期在线，时效性比剧集审核敏感得多。
   *
   * 每项带 `waitingHours`（「已等待 X 小时」）与目标预览。
   */
  async listReports(query: ListReportsDto): Promise<PageResult<ReportVo>> {
    const where: Prisma.ReportWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.targetType) where.targetType = query.targetType;

    const [rows, total] = await Promise.all([
      this.prisma.report.findMany({
        where,
        // ⚠️ ASC（等得最久的排最前）；加 id 做稳定排序，避免同一秒的多条乱序
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: query.skip,
        take: query.take,
        include: {
          reporter: { select: { id: true, nickname: true } },
          handler: { select: { id: true, nickname: true } },
        },
      }),
      this.prisma.report.count({ where }),
    ]);

    // 一次批量取目标，不要逐条查（一页 100 条 = 100 次往返）
    const targets = await this.loadReportTargets(rows);
    const now = Date.now();

    return pageResult(
      rows.map((row) => ({
        id: row.id,
        targetType: row.targetType,
        targetId: row.targetId,
        reason: row.reason,
        description: row.description,
        status: row.status,
        createdAt: row.createdAt,
        waitingHours: Math.max(0, Math.floor((now - row.createdAt.getTime()) / HOUR_MS)),
        reporterId: row.reporterId,
        reporterNickname: row.reporter?.nickname ?? null,
        handlerId: row.handlerId,
        handlerNickname: row.handler?.nickname ?? null,
        handleRemark: row.handleRemark,
        handledAt: row.handledAt,
        target: targets.get(reportTargetKey(row.targetType, row.targetId)) ?? null,
      })),
      total,
      query,
    );
  }

  /**
   * 处置一条举报（契约 5.4 / 5.5）。
   *
   * ⚠️ **同一目标（`targetType` + `targetId`）的其余 `PENDING` 一并处置** ——
   *    一条评论可能被 5 个人举报，管理员不该重复处理 5 次。
   *    `status` 与 `handlerId` / `handleRemark` / `handledAt` **一并写入**，后三者不得为空。
   *
   * ⚠️ **重复处置同一目标幂等**：传入的举报若已不是 `PENDING`，
   *    不报错、不重复写日志；对一部已下线的剧再 `OFFLINE_DRAMA` 也不会重新下架。
   */
  async handleReport(
    admin: CurrentAdminEntity,
    reportId: number,
    dto: HandleReportDto,
  ): Promise<HandleReportResultVo> {
    const report = await this.prisma.report.findUnique({
      where: { id: reportId },
      select: { id: true, targetType: true, targetId: true, status: true },
    });
    // ⚠️ 只有「举报不存在」才抛 21402；「已处理」按 §5.5 走幂等成功
    if (!report) throw new BizException(EC.REPORT_NOT_FOUND_OR_HANDLED);

    this.assertActionAllowed(admin, report.targetType, dto.action);

    // DTO 已 trim，这里双保险（Service 也可能被其它入口直接调用）
    const remark = dto.remark.trim();
    const targetStatus =
      dto.action === 'REJECT' ? ReportStatus.REJECTED : ReportStatus.HANDLED;

    let outcome: DispositionOutcome;
    switch (report.targetType) {
      case ReportTargetType.COMMENT:
        outcome = await this.disposeCommentReport(
          admin,
          report.id,
          report.targetId,
          dto.action,
          targetStatus,
          remark,
        );
        break;
      case ReportTargetType.DRAMA:
        outcome = await this.disposeDramaReport(
          admin,
          report.id,
          report.targetId,
          dto.action,
          targetStatus,
          remark,
        );
        break;
      default:
        outcome = await this.disposeEpisodeReport(
          admin,
          report.id,
          report.targetId,
          dto.action,
          targetStatus,
          remark,
        );
    }

    return {
      reportId: report.id,
      targetType: report.targetType,
      targetId: report.targetId,
      action: dto.action,
      // 本次没有写入任何举报（都已处置过）时，如实回传那条举报的当前状态
      status: outcome.handledReports > 0 ? targetStatus : report.status,
      handledReports: outcome.handledReports,
      contentChanged: outcome.contentChanged,
      alreadyHandled: report.status !== ReportStatus.PENDING,
    };
  }

  // ══════════════════════════ 屏蔽词库 ══════════════════════════

  /** 词库列表（分页 / 搜索） */
  async listSensitiveWords(
    query: ListSensitiveWordsDto,
  ): Promise<PageResult<SensitiveWordVo>> {
    const where: Prisma.SensitiveWordWhereInput = {};
    if (query.keyword) where.word = { contains: query.keyword };
    if (query.level) where.level = query.level;

    const [rows, total] = await Promise.all([
      this.prisma.sensitiveWord.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.take,
        select: { id: true, word: true, level: true, createdAt: true },
      }),
      this.prisma.sensitiveWord.count({ where }),
    ]);

    return pageResult(rows, total, query);
  }

  /**
   * 批量新增屏蔽词（契约 5.8）。
   *
   * ⚠️ **必须批量** —— 单条插入几百次会把接口拖垮（验收要求 300 词 < 2 秒）。
   *    用 `createMany({ skipDuplicates: true })`（MySQL 的 `INSERT IGNORE`），
   *    重复词不是错误，计入 `skipped`。
   *
   * ⚠️ **插完必须 `invalidate()`**（契约 5.7）—— c06 的过滤器读的是内存缓存，
   *    不刷新的话新词最长 60 秒才生效。`invalidate` 自己吞掉刷新异常，
   *    不会让「已经提交成功」的导入返回失败。
   */
  async createSensitiveWords(
    admin: CurrentAdminEntity,
    dto: CreateSensitiveWordsDto,
  ): Promise<ImportSensitiveWordsVo> {
    // DTO 已做「按分隔符切分 + trim + 去空」，这里再归一化一次：
    // Service 也可能被其它入口直接调用，而「一个带空格的词」既进不了
    // `sensitive_word.word` 的语义，也永远不会被过滤命中
    const words = dto.words.map((word) => word.trim()).filter((word) => word !== '');
    if (words.length === 0) throw new BizException(EC.SENSITIVE_WORD_EMPTY);

    // 先去重再去库：`inserted` / `skipped` 的口径是「**词**」而不是「输入项」，
    // 所以同一份清单里重复出现两次的词只算「跳过一次」
    const uniqueWords = Array.from(new Set(words));
    const existing = await this.prisma.sensitiveWord.count({
      where: { word: { in: uniqueWords } },
    });

    const level: SensitiveWordLevel = dto.level ?? 'REPLACE';
    await this.prisma.sensitiveWord.createMany({
      data: uniqueWords.map((word) => ({ word, level })),
      skipDuplicates: true,
    });

    // ⚠️ `inserted` **不取 `createMany` 的 `count`**：那是驱动的 affectedRows，
    //    不同版本/驱动下的口径（忽略行是否计入）不一致。用「去重后的输入量 - 库里已有的量」
    //    算出来，与 `skipped` 天然自洽（`inserted + skipped === words.length`）。
    const inserted = uniqueWords.length - existing;
    const skipped = words.length - inserted;

    if (inserted > 0) {
      await this.sensitiveWord.invalidate();
      await this.writeStandaloneLog(admin, LOG_ACTION.wordCreate, 'sensitive_word', null, {
        level,
        inserted,
        skipped,
        // detail 有界：sanitize/Json 都撑得住，但没必要把 300 个词全塞进审计行
        words: uniqueWords.slice(0, 30),
      });
    }

    return { inserted, skipped };
  }

  /**
   * 删除一个屏蔽词。
   *
   * ⚠️ `sensitive_word` 没有「不存在」这个错误码（本模块的 `21401–21405` 里
   *    只有「已存在」与「不能为空」），所以删除**幂等**：删不到也返回成功。
   *    这样运营在列表里连点两次不会看到 500 / 401 之类的假失败。
   */
  async deleteSensitiveWord(admin: CurrentAdminEntity, id: number): Promise<OkVo> {
    const row = await this.prisma.sensitiveWord.findUnique({
      where: { id },
      select: { word: true, level: true },
    });

    const deleted = await this.prisma.sensitiveWord.deleteMany({ where: { id } });
    if (deleted.count > 0) {
      // 词库少了一个词同样要刷新缓存，否则被删的违规词还能生效 60 秒
      await this.sensitiveWord.invalidate();
      await this.writeStandaloneLog(admin, LOG_ACTION.wordDelete, 'sensitive_word', id, {
        word: row?.word ?? null,
        level: row?.level ?? null,
      });
    }
    return { ok: true };
  }

  // ══════════════════════════ 内部：处置 ══════════════════════════

  /** 评论类举报：改评论状态（可选）+ 清理点赞 + 合并处置同目标举报 |
   */
  private async disposeCommentReport(
    admin: CurrentAdminEntity,
    reportId: number,
    targetId: number,
    action: ReportAction,
    targetStatus: ReportStatus,
    remark: string,
  ): Promise<DispositionOutcome> {
    return this.inTransaction(async (tx) => {
      // 目标可能已被删除（`report.targetId` 没有外键）—— 此时没有内容可动，
      // 但举报仍然要能结案，否则队列里会留下永远清不掉的僵尸项
      const comment = await tx.comment.findUnique({
        where: { id: targetId },
        select: { id: true, status: true, episodeId: true, episode: { select: { dramaId: true } } },
      });

      let contentChanged = false;
      if (comment && action === 'HIDE_COMMENT') {
        contentChanged = await this.commentTransition.transitionComment(
          tx,
          comment.id,
          comment.episode.dramaId,
          comment.episodeId,
          'NORMAL',
          'HIDDEN',
          -1,
        );
      } else if (comment && action === 'DELETE_COMMENT') {
        contentChanged = await this.commentTransition.transitionComment(
          tx,
          comment.id,
          comment.episode.dramaId,
          comment.episodeId,
          'NORMAL',
          'DELETED',
          -1,
        );
        if (!contentChanged) {
          // HIDDEN → DELETED 的 delta 是 0（隐藏时已扣过）
          contentChanged = await this.commentTransition.transitionComment(
            tx,
            comment.id,
            comment.episode.dramaId,
            comment.episodeId,
            'HIDDEN',
            'DELETED',
            0,
          );
        }
        await tx.commentLike.deleteMany({ where: { commentId: comment.id } });
      }

      const handledReports = await this.sweepReports(
        tx,
        admin,
        ReportTargetType.COMMENT,
        targetId,
        targetStatus,
        remark,
      );

      if (handledReports > 0 || contentChanged) {
        await this.writeLog(tx, admin, LOG_ACTION.reportHandle, 'comment', targetId, {
          triggerReportId: reportId,
          action,
          status: targetStatus,
          handledReports,
          contentChanged,
          // 目标可能已被删除（多态 id 无外键）—— 记下来，别让审计行看起来「什么都没做」
          targetExists: comment !== null,
        });
      }

      return { handledReports, contentChanged };
    });
  }

  /**
   * 剧类举报：`OFFLINE_DRAMA`（**仅超管**）或 `REJECT`。
   *
   * ⚠️ **复用 b03 5.10 的下架逻辑** —— `AdminContentService.updateShelf` 会
   *    把剧与**全部在线集**一起置 `OFFLINE`，并自己写一条 `DRAMA_OFFLINE` 日志。
   *    本方法只负责「合并处置同目标举报 + 写 `REPORT_HANDLE`」。
   *
   * ⚠️ **幂等**：剧已经不在架（或本来就没过审）时**不调** `updateShelf` ——
   *    否则「对已下线剧再 `OFFLINE_DRAMA`」会再写一条 `DRAMA_OFFLINE` 日志
   *    （契约 5.5 明确禁止重复写日志）。
   *
   * ⚠️ `updateShelf` 自带事务，**无法与本次的举报合并写同事务** ——
   *    这是「复用 b03」的必然代价。取舍：下架先成功、举报合并若失败，
   *    再次处置会因为「剧已下线」直接跳过下架并补上合并写，最终一致。
   */
  private async disposeDramaReport(
    admin: CurrentAdminEntity,
    reportId: number,
    targetId: number,
    action: ReportAction,
    targetStatus: ReportStatus,
    remark: string,
  ): Promise<DispositionOutcome> {
    let contentChanged = false;

    if (action === 'OFFLINE_DRAMA') {
      const drama = await this.prisma.drama.findUnique({
        where: { id: targetId },
        select: { shelfStatus: true, auditStatus: true },
      });
      // 判据与 c03/c05 的公开可见口径一致（`APPROVED` + `ONLINE`）：
      // 未过审的剧本来就不在线，下架是无意义操作，也绕不过 `updateShelf` 的守卫
      if (drama && drama.auditStatus === 'APPROVED' && drama.shelfStatus === 'ONLINE') {
        await this.content.updateShelf(admin, targetId, {
          shelfStatus: ShelfStatus.OFFLINE,
        });
        contentChanged = true;
      }
    }

    return this.inTransaction(async (tx) => {
      const handledReports = await this.sweepReports(
        tx,
        admin,
        ReportTargetType.DRAMA,
        targetId,
        targetStatus,
        remark,
      );
      if (handledReports > 0 || contentChanged) {
        await this.writeLog(tx, admin, LOG_ACTION.reportHandle, 'drama', targetId, {
          triggerReportId: reportId,
          action,
          status: targetStatus,
          handledReports,
          contentChanged,
        });
      }
      return { handledReports, contentChanged };
    });
  }

  /**
   * 剧集类举报：`OFFLINE_EPISODE` 或 `REJECT`。
   *
   * ⚠️ **`OFFLINE_EPISODE` 必须同时把 `auditStatus` 置 `REJECTED`**（契约 5.4）：
   *    只改 `shelfStatus` 的话，事后任何一次无关的「剧下架 → 重新上架」都会
   *    命中 b03 5.10 的恢复条件（`auditStatus = 'APPROVED'`），
   *    **违规集被静默复活**。
   *
   * ⚠️ **这一处不调 `DramaStatusService.recompute`** —— 举报处置不是审核结论，
   *    它会改写 `drama.auditRemark`（把「举报处置：xxx」混成审核意见给创作者看），
   *    还可能把一部 `DRAFT` 剧推成 `REJECTED`（举报创建不校验可见性，
   *    处置时剧可能已是 `DRAFT`）。代价是剧状态可能短暂漂移，明确接受。
   */
  private async disposeEpisodeReport(
    admin: CurrentAdminEntity,
    reportId: number,
    targetId: number,
    action: ReportAction,
    targetStatus: ReportStatus,
    remark: string,
  ): Promise<DispositionOutcome> {
    return this.inTransaction(async (tx) => {
      const episode = await tx.dramaEpisode.findUnique({
        where: { id: targetId },
        select: { id: true, dramaId: true, shelfStatus: true, auditStatus: true },
      });

      let contentChanged = false;
      if (episode && action === 'OFFLINE_EPISODE') {
        // 幂等：已经是「离线 + 驳回」就不重复写审核日志（契约 5.5）
        if (episode.shelfStatus !== 'OFFLINE' || episode.auditStatus !== 'REJECTED') {
          await tx.dramaEpisode.update({
            where: { id: episode.id },
            data: {
              shelfStatus: 'OFFLINE',
              auditStatus: 'REJECTED', // ← 关键：不写它，「重新上架」会把这个集放回去
            },
          });
          await tx.dramaAuditLog.create({
            data: {
              dramaId: episode.dramaId,
              episodeId: episode.id,
              auditorId: admin.id,
              action: 'REJECTED',
              remark: `举报处置：${remark}`.slice(0, AUDIT_REMARK_MAX),
            },
          });
          contentChanged = true;
        }
      }

      const handledReports = await this.sweepReports(
        tx,
        admin,
        ReportTargetType.EPISODE,
        targetId,
        targetStatus,
        remark,
      );

      if (handledReports > 0 || contentChanged) {
        await this.writeLog(tx, admin, LOG_ACTION.reportHandle, 'episode', targetId, {
          triggerReportId: reportId,
          action,
          status: targetStatus,
          handledReports,
          contentChanged,
          dramaId: episode?.dramaId ?? null,
        });
      }

      return { handledReports, contentChanged };
    });
  }

  /**
   * 同一目标的多条 `PENDING` 一并处置（契约 5.5）。
   *
   * `handlerId` / `handledAt` / `handleRemark` **一并写入且不得为空** ——
   * 举报处置是最容易产生纠纷的环节，「谁在什么时候为什么这么处理」必须可追溯。
   */
  private async sweepReports(
    tx: Prisma.TransactionClient,
    admin: CurrentAdminEntity,
    targetType: ReportTargetType,
    targetId: number,
    status: ReportStatus,
    remark: string,
  ): Promise<number> {
    const updated = await tx.report.updateMany({
      where: { targetType, targetId, status: ReportStatus.PENDING },
      data: {
        status,
        handlerId: admin.id,
        handledAt: new Date(),
        handleRemark: remark,
      },
    });
    return updated.count;
  }

  /** 校验 `action` 是否适用于该目标类型，以及调用者有没有权限用这个动作 */
  private assertActionAllowed(
    admin: CurrentAdminEntity,
    targetType: ReportTargetType,
    action: ReportAction,
  ): void {
    if (!AdminInteractionService.ACTION_MATRIX[targetType].includes(action)) {
      throw new BizException(
        EC.REPORT_ACTION_INVALID,
        `${targetType} 类型的举报不支持 ${action}`,
      );
    }
    // ⚠️ 下架整剧仅超管（与 `permissions.ts` 的 `content:offline` 一致）。
    //    这条守卫做不到 —— 它取决于请求体里的 `action`，只能在 Service 里判。
    if (action === 'OFFLINE_DRAMA' && admin.role !== AdminRole.SUPER_ADMIN) {
      throw new BizException(EC.FORBIDDEN, '下架整剧仅超级管理员可执行');
    }
  }

  // ══════════════════════════ 内部：目标预览 ══════════════════════════

  /** 页内**批量**取举报目标（评论 / 剧 / 集各自一次查询） */
  private async loadReportTargets(
    rows: readonly { targetType: ReportTargetType; targetId: number }[],
  ): Promise<Map<string, ReportTargetVo>> {
    const commentIds = new Set<number>();
    const dramaIds = new Set<number>();
    const episodeIds = new Set<number>();
    for (const row of rows) {
      if (row.targetType === 'COMMENT') commentIds.add(row.targetId);
      else if (row.targetType === 'DRAMA') dramaIds.add(row.targetId);
      else episodeIds.add(row.targetId);
    }

    const map = new Map<string, ReportTargetVo>();

    if (commentIds.size > 0) {
      const comments = await this.prisma.comment.findMany({
        where: { id: { in: [...commentIds] } },
        select: {
          id: true,
          content: true,
          status: true,
          userId: true,
          episodeId: true,
          user: { select: { nickname: true } },
          episode: { select: { dramaId: true } },
        },
      });
      for (const c of comments) {
        map.set(reportTargetKey('COMMENT', c.id), {
          type: 'COMMENT',
          id: c.id,
          content: c.content,
          status: c.status,
          userId: c.userId,
          nickname: c.user.nickname,
          episodeId: c.episodeId,
          dramaId: c.episode.dramaId,
        });
      }
    }

    if (dramaIds.size > 0) {
      const dramas = await this.prisma.drama.findMany({
        where: { id: { in: [...dramaIds] } },
        select: { id: true, title: true, shelfStatus: true, auditStatus: true },
      });
      for (const d of dramas) {
        map.set(reportTargetKey('DRAMA', d.id), {
          type: 'DRAMA',
          id: d.id,
          title: d.title,
          shelfStatus: d.shelfStatus,
          auditStatus: d.auditStatus,
        });
      }
    }

    if (episodeIds.size > 0) {
      const episodes = await this.prisma.dramaEpisode.findMany({
        where: { id: { in: [...episodeIds] } },
        select: {
          id: true,
          epNo: true,
          title: true,
          shelfStatus: true,
          auditStatus: true,
          dramaId: true,
          drama: { select: { title: true } },
        },
      });
      for (const e of episodes) {
        map.set(reportTargetKey('EPISODE', e.id), {
          type: 'EPISODE',
          id: e.id,
          epNo: e.epNo,
          title: e.title,
          shelfStatus: e.shelfStatus,
          auditStatus: e.auditStatus,
          dramaId: e.dramaId,
          dramaTitle: e.drama.title,
        });
      }
    }

    return map;
  }

  // ══════════════════════════ 内部：日志 / 事务 ══════════════════════════

  /**
   * 写操作审计（与状态转移**同事务**）。
   *
   * ⚠️ 与 `@LogAction` 的区别见类注释 —— 本模块的动作用静态字面量表达不出来，
   *    且必须在事务里与状态变更同生共死。
   */
  private async writeLog(
    client: LogClient,
    admin: CurrentAdminEntity,
    action: string,
    targetType: string,
    targetId: number | null,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await client.adminOperationLog.create({
      data: {
        adminUserId: admin.id,
        action,
        targetType,
        targetId,
        detail: detail as Prisma.InputJsonValue,
      },
    });
  }

  /** 非事务场景（词库增删）的日志入口 */
  private async writeStandaloneLog(
    admin: CurrentAdminEntity,
    action: string,
    targetType: string,
    targetId: number | null,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await this.writeLog(this.prisma, admin, action, targetType, targetId, detail);
  }

  /**
   * 事务包装（与 c06 / c07 同款）。
   *
   * `isolationLevel: ReadCommitted`：MySQL 默认 `REPEATABLE READ` 下条件写之后的
   * 回读会拿到旧快照。本模块的回读较少，但「同一目标只处置一次」的条件写
   * 在两种隔离级别下行为一致，统一成一种更不容易出意外。
   *
   * 只对 `P2034`（写冲突/死锁）重试 —— 它正是「两个管理员同时处置同一目标」的产物。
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
}

/** 目标预览的 Map key（`targetType` + `targetId` 是举报的合并口径，契约 5.5） */
function reportTargetKey(targetType: ReportTargetType, targetId: number): string {
  return `${targetType}:${targetId}`;
}
