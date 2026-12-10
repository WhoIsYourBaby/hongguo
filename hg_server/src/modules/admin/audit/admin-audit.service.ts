import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { posix } from 'node:path';

import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { isNotFound } from '../../../common/prisma-error.js';
import { CosService } from '../../../common/storage/cos.service.js';
import { JwtKeyService } from '../../../common/auth/jwt-key.service.js';
import type { PreviewJwtPayload } from '../../../common/auth/jwt-payload.js';
import {
  PlaylistRewriteError,
  rewritePlaylist,
} from '../../../common/play/rewrite-playlist.js';
import { buildSliceSigner } from '../../../common/play/slice-url.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { DramaStatusService, type DramaStatusVo } from '../content/drama-status.service.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { pageResult } from '../../../common/dto/pagination.dto.js';
import {
  ReviewAction,
  type ListLogsDto,
  type QueueQueryDto,
  type RecomputeDto,
  type ReviewDto,
} from './dto/audit.dto.js';

/**
 * 审核（`b04-audit`）。
 *
 * ---
 *
 * ## 核心模型：**审核单元是「剧集」，不是「剧」**
 *
 * 「整剧审核」与「增量集审核」不是两套流程，而是**同一个动作的两种调用方式**：
 * 前端在列表页看到的仍是「待审剧」，点「通过」时把该剧所有待审集的 id
 * 一次性提交。**界面上是整剧决策，底层是批量集操作。**
 *
 * 剧的 `auditStatus` / `shelfStatus` **不由本模块直接设置** ——
 * 全部经 `DramaStatusService.recompute()` 从集状态**派生**。
 *
 * ---
 *
 * ## ⚠️ 三条最容易写错的规则
 *
 * ### 1. `recompute` 必须传 `{ allowPublish: true }`
 *
 * 审核通过是**显式的发布意图** —— 它是仅有的两个允许传 `true` 的调用点之一
 * （另一个是 `b03` 的 `submitDrama`）。该参数**必填、无默认值**，
 * 是刻意的编译期强制「上线必须经过审核」，漏了编译不过。
 *
 * ### 2. `approvedAt` 是**首次**通过的时间，重复通过不能刷新
 *
 * 它是 `drama_episode` 上「这一集播出过」这个事实的**唯一载体**，
 * `b03` 的删集保护（5.12 链①）依赖它。
 * 写库时用 `COALESCE(approved_at, NOW(3))` —— 那就是 `ep.approvedAt ?? new Date()`。
 * **不能**用 `updateMany({ data: { approvedAt: new Date() } })`：
 * 那会把重审的集也刷成今天，历史事实就没了。
 *
 * ### 3. 用 `SELECT … FOR UPDATE`，**不是**在 UPDATE 里带条件
 *
 * 上面捞 `eps` 用的是**快照读**，两个管理员同时点通过时**双方都能捞到**。
 * 胜负由那条 `FOR UPDATE`（**当前读**）决出：谁先拿到行锁谁处理，
 * 后到的发现自己一行都锁不到 → `20502`。
 *
 * ⚠️ 早期方案是「逐集 `updateMany`，`where` 里再带一次 `auditStatus`」——
 * 语义对，但**每集一次往返**，100 集在远程 MySQL 上直接把事务的 5 秒超时
 * 撑爆（实测：HTTP 500 + `90002`）。行锁 + 单条 `UPDATE` 同时解决了
 * 并发与性能两件事。
 */
@Injectable()
export class AdminAuditService {
  /**
   * 本服务的公网基址。
   *
   * ⚠️ **不能用 `req.headers.host` 拼**：Host 头可伪造，
   * 且反向代理后拿到的是内网地址（`s00-common` §11.2）。
   */
  private readonly publicBase: string;

  /**
   * 切片地址签名器（`rewritePlaylist` 的 `signUrl` 依赖）。
   *
   * ⚠️ **按配置自动选**：配了 CDN 走 CDN TypeD 签名（生产，有边缘缓存），
   * 没配就走 **COS 预签名**（开发/演示 —— 不必为了跑通播放去配一个 CDN）。
   * 见 `common/play/slice-url.ts`。
   */
  private readonly sliceSigner: (key: string) => string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly dramaStatus: DramaStatusService,
    private readonly jwt: JwtService,
    private readonly keys: JwtKeyService,
    private readonly cos: CosService,
  ) {
    this.publicBase = (process.env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, '');
    this.sliceSigner = buildSliceSigner({
      // ⚠️ 以回调注入 —— `common/play` 是纯逻辑，不该把 COS SDK 拖进去
      cosPresign: (key) => this.cos.getSignedUrl(key),
    }).signer;
  }

  /**
   * **唯一的写入口**：通过 / 驳回。
   *
   * 批量语义：部分成功不报错，用 `{ processed, skipped }` 让前端区分
   * 「全失败」与「部分被别人抢先」——
   * 批量审 20 集时可能 18 集成功、2 集已被处理，这时不该整体报错。
   */
  async review(admin: CurrentAdminEntity, dto: ReviewDto): Promise<ReviewVo> {
    if (dto.action === ReviewAction.REJECT && !dto.remark?.trim()) {
      throw new BizException(EC.AUDIT_REMARK_REQUIRED);
    }

    // ⚠️ **先去重。** `[1,1,2]` 不去重的话 `skipped` 会多算 1，
    //    前端提示「1 集已被他人处理」—— 与事实不符。
    //    （`b03` 的 `submitEpisodes` 第一行就是 `[...new Set(dto.ids)]`，同例。）
    const ids = [...new Set(dto.episodeIds)];
    const approve = dto.action === ReviewAction.APPROVE;
    // ⚠️ 落库也要 trim —— 别只在校验时 trim 而存原值，
    //    那样 `"   "` 能过校验却往库里写一串空格
    const remark = dto.remark?.trim() ?? null;

    return this.prisma.$transaction(async (tx) => {
      // 1) 一次查全，区分「不存在」与「已被处理」—— 两者是不同的码
      const all = await tx.dramaEpisode.findMany({
        where: { id: { in: ids } },
        // ⚠️ 这里**不需要** select `approvedAt` —— 「不刷新首次通过时间」
        //    那一半由下面 SQL 里的 `COALESCE` 承担，在数据库里算更安全
        //    （不必把值取回应用层再写回去）
        select: { id: true, dramaId: true, auditStatus: true },
      });
      if (all.length !== ids.length) {
        throw new BizException(EC.AUDIT_EPISODE_NOT_FOUND);
      }

      const eps = all.filter((e) => e.auditStatus === 'PENDING');
      if (eps.length === 0) {
        throw new BizException(EC.AUDIT_ALREADY_HANDLED);
      }

      const pendingIds = eps.map((e) => e.id);
      const dramaIds = [...new Set(eps.map((e) => e.dramaId))];

      // 2) 通过前校验切片就绪 —— 否则审核员点通过会成功但内容播不了
      if (approve) {
        const notReady = await tx.dramaEpisode.count({
          where: { id: { in: pendingIds }, mediaStatus: { not: 'READY' } },
        });
        if (notReady > 0) {
          throw new BizException(EC.AUDIT_MEDIA_NOT_READY);
        }
      }

      // 3) **锁住仍归我处理的行**
      //
      //    ⚠️ 这一步同时解决两件事，缺一不可：
      //
      //    a) **并发**：上面的 `findMany` 是**快照读**，两个管理员同时点通过时
      //       双方都能捞到。`FOR UPDATE` 是**当前读**，谁先拿到行锁谁赢，
      //       后到的那个在这里就会发现自己一行都锁不到。
      //
      //    b) **性能**：这是**替掉逐集 `update`** 的。原来的写法每集一次往返，
      //       100 集在远程 MySQL 上直接把这 5 秒的事务超时撑爆
      //       （实测：HTTP 500 + `90002`）。逐集写本来是 `approvedAt` 要求的
      //       （它逐集不同，不能一条 `updateMany` 带过），但那个需求
      //       由下面那条 SQL 里的 `COALESCE` 满足了。
      const locked = await tx.$queryRaw<Array<{ id: number }>>(Prisma.sql`
        SELECT id FROM drama_episode
         WHERE id IN (${Prisma.join(pendingIds)}) AND audit_status = 'PENDING'
         FOR UPDATE
      `);
      const doneIds = locked.map((r) => Number(r.id));
      if (doneIds.length === 0) {
        throw new BizException(EC.AUDIT_ALREADY_HANDLED);
      }

      // 4) 改集 —— **一条语句**
      //
      //    ⚠️ `COALESCE(approved_at, NOW(3))` 就是 `ep.approvedAt ?? new Date()`：
      //       字段语义是「**首次**通过」，重复通过（下架撤回后重审）
      //       不能刷新它 —— 它是「这一集播出过」这个历史事实的唯一载体，
      //       `b03` 的删集保护（5.12 链①）依赖它。
      //
      //    ⚠️⚠️ **`updated_at = NOW(3)` 必须手写，不能指望 Prisma。**
      //       `@updatedAt` 是 **Prisma Client 层**的特性，这两条是 `$executeRaw`
      //       原生 SQL —— 它不会替我们填。而 DDL 里 `updated_at` 是
      //       `datetime(3) NOT NULL`，**没有 `ON UPDATE CURRENT_TIMESTAMP`**，
      //       数据库也不会兜底。不写的话它会停在**建集时间**。
      //
      //       后果不是「时间戳不准」这么轻：状态派生的分支④按
      //       `orderBy: { updatedAt: 'desc' }` 挑「最近一条驳回理由」挂到剧上
      //       （供列表页展示「为什么被驳回」）—— 排序会**退化成建集顺序**，
      //       剧上挂的可能是**另一集**的理由。
      //
      //    ⚠️ **`admin-content.service.ts` 的 reorder 也用了原生 SQL，但那里
      //       *刻意不刷* `updated_at`** —— 队列的「已等待 X 小时」正是取
      //       PENDING 集的 `updated_at`（`b04-audit` 6.6）。重排如果刷了它，
      //       一个待审集的等待时长会被重置、掉到队尾，等于**插队**。
      //
      //       两个消费方看的是**不相交**的状态集合（④ 只看 `REJECTED`，
      //       队列只看 `PENDING`），所以「review 刷、reorder 不刷」两边都对。
      //       改这三条语句里的任何一条前，先把上面这段读完。
      if (approve) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE drama_episode
             SET audit_status = 'APPROVED', shelf_status = 'ONLINE',
                 audit_remark = NULL,
                 approved_at = COALESCE(approved_at, NOW(3)),
                 updated_at = NOW(3)
           WHERE id IN (${Prisma.join(doneIds)})
        `);
      } else {
        await tx.$executeRaw(Prisma.sql`
          UPDATE drama_episode
             SET audit_status = 'REJECTED', shelf_status = 'OFFLINE',
                 audit_remark = ${remark},
                 updated_at = NOW(3)
           WHERE id IN (${Prisma.join(doneIds)})
        `);
      }

      const done = eps.filter((e) => doneIds.includes(e.id));

      // 5) 逐集写业务日志 —— ⚠️ **只给真正改动成功的那些集写**，
      //    否则会出现「日志说批了、数据没变」
      await tx.dramaAuditLog.createMany({
        data: done.map((e) => ({
          dramaId: e.dramaId,
          episodeId: e.id,
          auditorId: admin.id,
          action: approve ? 'APPROVED' : 'REJECTED',
          remark,
        })),
      });

      // 6) 重算受影响的剧（幂等；`allowPublish: true` 见类注释第 1 条）
      const dramas: DramaStatusVo[] = [];
      for (const dramaId of dramaIds) {
        dramas.push(
          await this.dramaStatus.recompute(tx, dramaId, { allowPublish: true }),
        );
      }

      return {
        processed: done.length,
        skipped: ids.length - done.length,
        dramas,
      };
    });
  }

  // ══════════════════════════ 队列 ══════════════════════════

  /**
   * `level=drama`：按**剧**聚合的待办（列表页）。
   *
   * ⚠️ **不能用 `groupBy` 做主查询** —— 实测 Prisma 7 下它既不支持关系计数、
   * 也不支持关系聚合（`_count: { episodes: true }` 直接报错），
   * 而响应要的 `title` / `pendingCount` / `creatorName` 一个都拿不到。
   *
   * ⚠️ **排序要单独查一次**：`findMany` 的 `orderBy` 不能跨关系，
   * 而 §6.6 要求按「等待时长」升序 —— 它取自该剧**最早那集**的 `updatedAt`。
   * 所以先用 `groupBy` 拿到 (dramaId, min(updatedAt)) 排序分页，
   * 再按 id 取详情。MVP 数据量下够用。
   */
  async queueByDrama(query: QueueQueryDto): Promise<PageResult<DramaQueueVo>> {
    const pendingWhere = {
      auditStatus: 'PENDING',
      mediaStatus: 'READY',
    } as const;

    // ① 排序 + 分页：拿每个待审剧**最早**那集的时刻
    const grouped = await this.prisma.dramaEpisode.groupBy({
      by: ['dramaId'],
      where: {
        ...pendingWhere,
        // ⚠️ 剧级条件不能省：只有剧自己也是 PENDING，才是「首次上架待审」
        drama: { auditStatus: 'PENDING' },
      },
      _min: { updatedAt: true },
    });
    // ⚠️ 内存排序 —— `groupBy` 在 Prisma 里**不支持 `take`**（实测报
    //    「Every field used for orderBy must be included in the by-arguments」）
    const ordered = grouped
      .map((g) => ({
        dramaId: g.dramaId,
        submittedAt: g._min.updatedAt ?? new Date(0),
      }))
      // ⚠️ **必须补 `dramaId` 作 tie-breaker。** 同一批 `submit` 用一条
      //    `updateMany` 写出来的集，`updated_at` **完全相同**；
      //    等值键上的顺序在 SQL 里是不确定的，翻页时会重复或漏掉条目
      .sort(
        (a, b) =>
          a.submittedAt.getTime() - b.submittedAt.getTime() ||
          a.dramaId - b.dramaId,
      );

    const total = ordered.length;
    const pageIds = ordered
      .slice(query.skip, query.skip + query.take)
      .map((o) => o.dramaId);
    if (pageIds.length === 0) {
      return pageResult([], total, query);
    }

    // ② 取详情
    const rows = await this.prisma.drama.findMany({
      where: { id: { in: pageIds } },
      include: {
        _count: { select: { episodes: { where: pendingWhere } } },
        creator: { select: { nickname: true } },
      },
    });

    // ⚠️ 按 ① 排好的顺序输出 —— `findMany` 的返回顺序由数据库决定，
    //    不重排的话分页结果会「跳来跳去」
    const byId = new Map(rows.map((r) => [r.id, r]));
    const list = pageIds
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => r !== undefined)
      .map((r) => ({
        dramaId: r.id,
        title: r.title,
        cover: r.cover,
        creatorName: r.creator.nickname,
        pendingCount: r._count.episodes,
        submittedAt: ordered.find((o) => o.dramaId === r.id)!.submittedAt,
        waitHours: waitHours(
          ordered.find((o) => o.dramaId === r.id)!.submittedAt,
        ),
      }));

    return pageResult(list, total, query);
  }

  /**
   * `level=episode`：按**集**展开。
   *
   * ⚠️ **`dramaId` 给不给，过滤条件完全不同**（见 `b04-audit` 6.4）：
   *
   * | `dramaId` | 场景 | 剧级条件 |
   * |---|---|---|
   * | 给了 | 审「首次上架」的剧 | 剧 `auditStatus = PENDING` |
   * | 省略 | 全局的「待审新增集」 | 剧 `ONLINE + APPROVED` |
   *
   * ⚠️ 全局形态**不能省掉剧级条件** —— 否则一部「未过审却被误操作上架」的剧，
   * 其增量集会混进队列；通过后集变 `ONLINE`，但 C 端的
   * `auditStatus = 'APPROVED'` 条件会把剧挡住 —— 用户看到一部
   * 「有集在架但打不开」的剧。
   *
   * ⚠️ **`mediaStatus: 'READY'` 不能省** —— 漏掉的话半成品会进队列，
   * 审核员点通过命中 `20504`。
   */
  async queueByEpisode(query: QueueQueryDto): Promise<PageResult<EpisodeQueueVo>> {
    // ⚠️ 显式标注类型 —— 不标的话对象字面量里的 `'PENDING'`/`'READY'` 被推成
    //    `string`，`findMany` 会因此选错重载，连 `include` 的结果类型都没有
    const where: Prisma.DramaEpisodeWhereInput = {
      auditStatus: 'PENDING',
      mediaStatus: 'READY',
      ...(query.dramaId !== undefined
        ? { dramaId: query.dramaId, drama: { auditStatus: 'PENDING' } }
        : { drama: { shelfStatus: 'ONLINE', auditStatus: 'APPROVED' } }),
    };

    const [rows, total] = await Promise.all([
      this.prisma.dramaEpisode.findMany({
        where,
        // ⚠️ `updatedAt` 而不是 `createdAt` —— 后者是**建集时间**，
        //    增量集可以建好几天后才提交，拿它算积压时长会严重虚高（见 6.6）
        //
        // ⚠️ **`id` 是 tie-breaker，不能省。** 同一批 `submitEpisodes` 用
        //    一条 `updateMany` 改出来的 25 集，`updated_at` 一模一样；
        //    等值键的顺序在 SQL 里不确定，`LIMIT/OFFSET` 翻页会**重复**
        //    或**漏掉**条目（总数 25、页码 20 时，重复即意味着遗漏）
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        skip: query.skip,
        take: query.take,
        include: { drama: { select: { title: true } } },
      }),
      this.prisma.dramaEpisode.count({ where }),
    ]);

    const list = rows.map((e) => ({
      episodeId: e.id,
      dramaId: e.dramaId,
      dramaTitle: e.drama.title,
      epNo: e.epNo,
      title: e.title,
      durationMs: e.durationMs,
      segmentCount: e.segmentCount,
      mediaStatus: e.mediaStatus,
      submittedAt: e.updatedAt,
      waitHours: waitHours(e.updatedAt),
    }));

    return pageResult(list, total, query);
  }

  // ══════════════════════════ 详情 / 记录 / 重算（批 3）══════════════════════════

  /**
   * 待审详情：剧 + 它的全部剧集。
   *
   * ⚠️ **返回全部集**（不只待审的）—— 审核员要看的是「这部剧整体长什么样」，
   * 只给待审集的话他看不到已有内容，无法判断新增集与旧集是否连贯。
   *
   * ⚠️ **不在这里签发预览地址** —— 预览走 `GET /episodes/:id/preview`
   * 单独签发（见 6.8）。一次给 N 个集签 N 个 token 会让它们同时开始计时，
   * 而审核员可能只看其中一集。
   */
  async getDramaDetail(dramaId: number): Promise<AuditDramaDetailVo> {
    const drama = await this.prisma.drama.findUnique({
      where: { id: dramaId },
      include: {
        creator: { select: { id: true, nickname: true } },
        episodes: { orderBy: { epNo: 'asc' } },
      },
    });
    if (!drama) {
      throw new BizException(EC.AUDIT_EPISODE_NOT_FOUND, `剧不存在：${dramaId}`);
    }

    return {
      dramaId: drama.id,
      title: drama.title,
      cover: drama.cover,
      description: drama.description,
      creatorId: drama.creator.id,
      creatorName: drama.creator.nickname,
      auditStatus: drama.auditStatus,
      shelfStatus: drama.shelfStatus,
      publishedAt: drama.publishedAt,
      episodePriceCoin: drama.episodePriceCoin,
      vipDiscount: drama.vipDiscount,
      freeEpisodeCount: drama.freeEpisodeCount,
      // ⚠️ **与列表页同口径：只数「真能审的」**（`PENDING` 且 `READY`）。
      //    只数 `PENDING` 的话，一部有 `mediaStatus = INVALID` 的集的剧
      //    会在列表页显示「待审 2 集」、详情页显示「待审 3 集」——
      //    审核员照着 3 去找第 3 集，点通过命中 `20504`。
      //    （那种集审不了，得先让创作者重新上传）
      pendingCount: drama.episodes.filter(
        (e) => e.auditStatus === 'PENDING' && e.mediaStatus === 'READY',
      ).length,
      episodes: drama.episodes.map((e) => ({
        episodeId: e.id,
        epNo: e.epNo,
        title: e.title,
        durationMs: e.durationMs,
        segmentCount: e.segmentCount,
        mediaStatus: e.mediaStatus,
        auditStatus: e.auditStatus,
        shelfStatus: e.shelfStatus,
        auditRemark: e.auditRemark,
        approvedAt: e.approvedAt,
        /** 是否已加密产物的**快速判据**（前端据此决定要不要等密钥） */
        encrypted: e.hlsKey !== null,
      })),
    };
  }

  /** 审核记录（`drama_audit_log`）。逐集粒度，所以整剧审核会产生 N 条 */
  async listLogs(query: ListLogsDto): Promise<PageResult<AuditLogVo>> {
    const where: Prisma.DramaAuditLogWhereInput = {
      ...(query.dramaId !== undefined ? { dramaId: query.dramaId } : {}),
      ...(query.auditorId !== undefined ? { auditorId: query.auditorId } : {}),
      ...(query.action !== undefined ? { action: query.action } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.dramaAuditLog.findMany({
        where,
        // ⚠️ 同样要 tie-breaker —— 一次 100 集的整剧审核会写出
        //    100 条 `created_at` 相同的日志
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.take,
        include: {
          auditor: { select: { nickname: true } },
          drama: { select: { title: true } },
        },
      }),
      this.prisma.dramaAuditLog.count({ where }),
    ]);

    return pageResult(
      rows.map((r) => ({
        id: r.id,
        dramaId: r.dramaId,
        dramaTitle: r.drama.title,
        episodeId: r.episodeId,
        auditorId: r.auditorId,
        auditorName: r.auditor.nickname,
        action: r.action,
        remark: r.remark,
        createdAt: r.createdAt,
      })),
      total,
      query,
    );
  }

  /**
   * 重算剧状态 —— **修复接口，不产生审核动作**。
   *
   * ⚠️ **不存在的 `dramaId` 必须返回 `20505`，不能让它冒成 500。**
   * `recompute` 内部用 `findUniqueOrThrow`，id 不存在时抛 `P2025` ——
   * 全局过滤器会把它映射成 `90002` + HTTP 500。
   * 一个「修复状态」的接口对着不存在的 id 报「数据库操作异常」不可接受。
   */
  async recompute(dto: RecomputeDto): Promise<{ dramas: DramaStatusVo[] }> {
    const ids = [...new Set(dto.dramaIds)];

    // ⚠️ **传 `allowPublish: true`，尽管这是「修复」而不是「审核」。**
    //
    //    最初写成 `false`（想法是「修复工具不该产生不可逆副作用」），
    //    但那让修复**不完整**：`recompute` 分支 ⑤ 要求 `allowPublish` 才上线，
    //    于是「全部集都已过审、剧状态却被改成了 `DRAFT`」这种脏数据
    //    **修不回来** —— 而它恰恰是最需要修的一种。
    //
    //    传 `true` 是安全的，因为这里不会「错误地上线」：
    //    · 已上线且过审的剧 → 分支 ① 早退，不动
    //    · 被下架的剧（`APPROVED + OFFLINE`）→ 同样早退，**不会被重新上架**
    //    · 只有「集全部过审、剧却在下面」的才会上线 —— 那本就是它该在的位置
    //    · 上线时 `publishedAt` 用 `?? new Date()`，已有值不会被刷新
    return this.prisma.$transaction(async (tx) => {
      const exists = await tx.drama.count({ where: { id: { in: ids } } });
      if (exists !== ids.length) {
        throw new BizException(EC.AUDIT_EPISODE_NOT_FOUND, '有剧不存在');
      }

      const dramas: DramaStatusVo[] = [];
      for (const id of ids) {
        try {
          dramas.push(
            await this.dramaStatus.recompute(tx, id, { allowPublish: true }),
          );
        } catch (e) {
          // 兜底：上面的 count 与这里的 recompute 之间有并发窗口
          if (isNotFound(e)) throw new BizException(EC.AUDIT_EPISODE_NOT_FOUND);
          throw e;
        }
      }
      return { dramas };
    });
  }
  // ══════════════════════════ 预览（批 4）══════════════════════════

  /**
   * ① 签发预览凭证（`b04-audit` 6.8①）。**需要 Bearer** —— 它是普通后台接口。
   *
   * ⚠️ **不在这里返回播放列表本身**，只给一个 `playUrl`。
   * 播放列表接口是 `@Public()` 的（播放器不发 `Authorization` 头），
   * 安全性完全由这个 token 承担。
   */
  async issuePreview(
    admin: CurrentAdminEntity,
    episodeId: number,
  ): Promise<{ playUrl: string; expiresInSeconds: number }> {
    const ep = await this.prisma.dramaEpisode.findUnique({
      where: { id: episodeId },
      select: { auditStatus: true, mediaStatus: true },
    });
    if (!ep) throw new BizException(EC.AUDIT_EPISODE_NOT_FOUND);
    // 只给待审的集签 —— 已过审的走正常播放，不该用审核通道
    if (ep.auditStatus !== 'PENDING') {
      throw new BizException(EC.AUDIT_NOT_PENDING);
    }
    if (ep.mediaStatus !== 'READY') {
      throw new BizException(EC.AUDIT_PREVIEW_NOT_AVAILABLE);
    }

    const token = await this.jwt.signAsync(
      { eid: episodeId, aid: admin.id, type: 'preview' } satisfies PreviewJwtPayload,
      {
        // ⚠️ 用 `playlistSecret`（已有），**不另立第四把密钥** ——
        //    `JwtKeyService.assertDistinct` 只校验现有三把，加第四把要动
        //    `common` 与启动断言；`type: 'preview'` 是第二道防线
        //    （同 `s01-upload` 复用 `adminSecret` 的先例）
        secret: this.keys.playlistSecret,
        // ⚠️ **5 分钟**，不是 C 端播放 token 的 2 小时 ——
        //    审核预览是一次性的，缩短泄露窗口
        expiresIn: PREVIEW_TTL_SECONDS,
      },
    );

    return {
      // ⚠️ 必须用 `PUBLIC_BASE_URL` 拼绝对地址，不能给相对路径 ——
      //    后台 SPA 与 API 通常**不同源**（5173 vs 3000），
      //    hls.js 会按页面的 origin 解析相对路径 → 404
      playUrl: `${this.publicBase}/api/admin/audit/playlist/${episodeId}?token=${token}`,
      expiresInSeconds: PREVIEW_TTL_SECONDS,
    };
  }

  /**
   * ② 下发改写后的播放列表（`@Public()`）。
   *
   * ⚠️ **跳过 `canPlay` 付费闸门**（管理员不受付费墙限制），
   * 但**仍校验该集可播**（`mediaStatus = READY`）。
   */
  async servePlaylist(episodeId: number, token: string): Promise<string> {
    await this.verifyPreviewToken(episodeId, token);

    const ep = await this.prisma.dramaEpisode.findUnique({
      where: { id: episodeId },
      select: { videoUrl: true, mediaStatus: true, hlsKey: true },
    });
    if (!ep?.videoUrl || ep.mediaStatus !== 'READY') {
      throw new BizException(EC.AUDIT_PREVIEW_NOT_AVAILABLE);
    }

    const raw = (await this.cos.getObject(ep.videoUrl)).toString('utf8');
    const dir = posix.dirname(ep.videoUrl);

    try {
      return rewritePlaylist(raw, dir, episodeId, {
        signUrl: this.sliceSigner,
        // ⚠️ 密钥走**本模块自己的端点**，不能指向 c05 的 ——
        //    那边要求集 `APPROVED + ONLINE`，而待审集必然不满足，
        //    结果是「播放列表拿到了、密钥拿不到」→ 黑屏
        keyUri:
          ep.hlsKey !== null
            ? (eid) => `${this.publicBase}/api/admin/audit/key/${eid}?token=${token}`
            : () => null,
      });
    } catch (e) {
      // ⚠️ 纯函数抛的是 `PlaylistRewriteError`（它不能硬编码业务码，
      //    因为 c05 也在用同一个函数），在这里转成本模块的码
      if (e instanceof PlaylistRewriteError) {
        throw new BizException(EC.AUDIT_PREVIEW_NOT_AVAILABLE, e.message);
      }
      throw e;
    }
  }

  /**
   * ③ 加密集的密钥（`@Public()`）。
   *
   * ⚠️ **逐字照抄 c05 的三个坑**（`c05-play.md` §5.3.1）：
   * 返回 `Buffer` 而不是字符串、要设 `Content-Length`、
   * controller 侧要 `@Res()` 手写响应。
   */
  async serveKey(episodeId: number, token: string): Promise<Buffer> {
    await this.verifyPreviewToken(episodeId, token);

    const ep = await this.prisma.dramaEpisode.findUnique({
      where: { id: episodeId },
      select: { hlsKey: true },
    });
    if (!ep?.hlsKey) {
      throw new BizException(EC.AUDIT_KEY_UNAVAILABLE);
    }
    return Buffer.from(ep.hlsKey);
  }

  /**
   * 验预览凭证。**四道检查，缺一不可。**
   *
   * | 检查 | 不做会怎样 |
   * |---|---|
   * | 签名与有效期 | 任何人都能构造 token |
   * | `type === 'preview'` | C 端的 playlist token 能拿来调审核接口（反之亦然） |
   * | `eid === 路径参数` | 拿 A 集的 token 取 B 集 |
   * | **回查 `aid` 的当前角色** | token 有 5 分钟窗口，期间管理员可能被降级 —— `AdminAuthGuard` 专门强调过「不信 token 里的 role」 |
   */
  private async verifyPreviewToken(
    episodeId: number,
    token: string,
  ): Promise<void> {
    let payload: PreviewJwtPayload;
    try {
      payload = await this.jwt.verifyAsync<PreviewJwtPayload>(token, {
        secret: this.keys.playlistSecret,
      });
    } catch {
      throw new BizException(EC.AUDIT_PREVIEW_TOKEN_INVALID);
    }

    if (payload.type !== 'preview' || payload.eid !== episodeId) {
      throw new BizException(EC.AUDIT_PREVIEW_TOKEN_INVALID);
    }

    const admin = await this.prisma.adminUser.findUnique({
      where: { id: payload.aid },
      select: { role: true, status: true },
    });
    if (
      !admin ||
      admin.status !== 'ACTIVE' ||
      (admin.role !== 'SUPER_ADMIN' && admin.role !== 'ADMIN')
    ) {
      throw new BizException(EC.AUDIT_PREVIEW_TOKEN_INVALID);
    }
  }
}
// ────────────────────────── 响应契约 ──────────────────────────

export interface ReviewVo {
  /** 实际处理的集数 */
  processed: number;
  /** 已被他人处理的集数（**部分成功不是错误**） */
  skipped: number;
  /** 受影响的剧的**派生后**状态（供前端直接刷新列表） */
  dramas: DramaStatusVo[];
}

export interface DramaQueueVo {
  dramaId: number;
  title: string;
  cover: string;
  creatorName: string;
  /** 该剧还有多少集待审 */
  pendingCount: number;
  /** 该剧**最早**那集的提交时刻 */
  submittedAt: Date;
  /** 已等待小时数（前端直接展示积压） */
  waitHours: number;
}

export interface EpisodeQueueVo {
  episodeId: number;
  dramaId: number;
  dramaTitle: string;
  epNo: number;
  title: string | null;
  durationMs: number;
  segmentCount: number;
  mediaStatus: string;
  submittedAt: Date;
  waitHours: number;
}

/**
 * 已等待小时数（保留一位小数）。
 *
 * ⚠️ 入参必须是**提交审核的时刻**，不是 `createdAt` —— 后者是建集时间，
 * 增量集可以建好几天后才提交，用它算会严重虚高（见 6.6）。
 */
function waitHours(since: Date): number {
  const ms = Date.now() - since.getTime();
  return Math.round((ms / 3_600_000) * 10) / 10;
}

export interface AuditDramaDetailVo {
  dramaId: number;
  title: string;
  cover: string;
  description: string | null;
  creatorId: number;
  creatorName: string;
  auditStatus: string;
  shelfStatus: string;
  publishedAt: Date | null;
  episodePriceCoin: number;
  /** 会员折扣（折，0–10）。`0` = 会员免费看该剧 */
  vipDiscount: number;
  freeEpisodeCount: number;
  pendingCount: number;
  episodes: Array<{
    episodeId: number;
    epNo: number;
    title: string | null;
    durationMs: number;
    segmentCount: number;
    mediaStatus: string;
    auditStatus: string;
    shelfStatus: string;
    auditRemark: string | null;
    approvedAt: Date | null;
    encrypted: boolean;
  }>;
}

export interface AuditLogVo {
  id: number;
  dramaId: number;
  dramaTitle: string;
  episodeId: number | null;
  auditorId: number;
  auditorName: string;
  action: string;
  remark: string | null;
  createdAt: Date;
}

/**
 * 预览凭证的有效期。
 *
 * ⚠️ **5 分钟**，不是 C 端播放 token 的 2 小时 ——
 * 审核预览是一次性的，缩短泄露窗口。
 */
const PREVIEW_TTL_SECONDS = 300;
