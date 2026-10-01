import { Injectable } from '@nestjs/common';

import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { DramaStatusService, type DramaStatusVo } from '../content/drama-status.service.js';
import { ReviewAction, type ReviewDto } from './dto/audit.dto.js';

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
  constructor(
    private readonly prisma: PrismaService,
    private readonly dramaStatus: DramaStatusService,
  ) {}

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
      if (approve) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE drama_episode
             SET audit_status = 'APPROVED', shelf_status = 'ONLINE',
                 audit_remark = NULL,
                 approved_at = COALESCE(approved_at, NOW(3))
           WHERE id IN (${Prisma.join(doneIds)})
        `);
      } else {
        await tx.$executeRaw(Prisma.sql`
          UPDATE drama_episode
             SET audit_status = 'REJECTED', shelf_status = 'OFFLINE',
                 audit_remark = ${remark}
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
