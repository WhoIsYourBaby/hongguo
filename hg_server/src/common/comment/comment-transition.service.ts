import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../generated/prisma/client.js';
import type { CommentStatus } from '../../generated/prisma/enums.js';

/** 事务客户端类型（与 `b07-interaction` 5.2 里的 `Tx` 同义） */
export type CommentTransitionTx = Prisma.TransactionClient;

/**
 * 评论状态转移 —— **`c06-interaction`（用户删自己的评论）与 `b07-interaction`
 * （管理员隐藏/删除/恢复）共用的唯一实现**。
 *
 * ## ⚠️ 为什么它在 `common/`（契约 §5.10 存在的唯一理由）
 *
 * 用户删自己的评论，与管理员处置走的是**同一个状态转移**。
 * **两处各写一份 delta 计算必然漂移** —— 上一版就是这么双扣的（见 `c06-interaction.md` §5.10）。
 * 所以：
 *
 * > **`b07-interaction` 必须 import 并复用本服务，不要再写第二份 `transitionComment`。**
 *
 * ## delta 表（**按"转移"而不是按"操作"**，`b07-interaction` §5.2）
 *
 * | 操作 | `from` → `to` | `delta` |
 * |---|---|---|
 * | 隐藏 | `NORMAL → HIDDEN` | -1 |
 * | 删除 | `NORMAL → DELETED` | -1 |
 * | 删除 | `HIDDEN → DELETED` | **0** ← 隐藏那一步已经扣过 |
 * | 恢复 | `HIDDEN → NORMAL` | +1 |
 * | 恢复 | `DELETED → NORMAL` | +1 |
 *
 * ⚠️ **`HIDDEN → DELETED` 的 delta 是 0，不是 -1。** 「先隐藏、后删除」是真实会发生的
 * 路径（管理员隐藏后，用户自己又删了）；给每个"删除"动作固定 -1 会让这种序列多扣一次，
 * 计数永久漂移。
 *
 * ## 计数语义
 *
 * 两级 `commentCount` 维护的都是「**可见（`NORMAL`）评论数**」：
 * `drama_episode.commentCount` + `drama.commentCount`（后者是前者之和，契约 §5.2）。
 * 除本服务外，只有 `c06-interaction` 发评论时对它们 `+1`。
 */
@Injectable()
export class CommentTransitionService {
  /**
   * **条件化推进评论状态**，并按转移扣减两级 `commentCount`。
   *
   * 返回是否真的发生了转移：`false` = 当前状态不是 `from`（调用方继续试下一条转移，
   * 或按「无转移即幂等」处理）。调用方必须把本方法放在**事务里**调用 ——
   * 状态推进与计数增减必须原子。
   *
   * @param tx         事务客户端（**不是** `this.prisma`：必须与调用方的其它写操作同事务）
   * @param commentId  目标评论
   * @param dramaId    评论所属剧（用于 `drama.commentCount`）
   * @param episodeId  评论所属集（用于 `drama_episode.commentCount`）
   * @param from       期望的当前状态（**条件化的关键**：不匹配就不推进）
   * @param to         目标状态
   * @param delta      本次转移对两级 `commentCount` 的影响（见类注释的 delta 表）
   */
  async transitionComment(
    tx: CommentTransitionTx,
    commentId: number,
    dramaId: number,
    episodeId: number,
    from: CommentStatus,
    to: CommentStatus,
    delta: number,
  ): Promise<boolean> {
    // 条件化：只有当前状态真的是 `from` 才推进
    // （并发/重复操作只生效一次的保证 —— 无条件 update 会双扣）
    const changed = await tx.comment.updateMany({
      where: { id: commentId, status: from },
      data: { status: to },
    });
    if (changed.count === 0) return false;

    if (delta !== 0) {
      // 两级都要动（契约 §5.2）：集级 + 剧级。
      // ⚠️ 都带 `commentCount > 0` 守卫：万一历史数据漂到 0，也不让它变成负数。
      await tx.dramaEpisode.updateMany({
        where: { id: episodeId, commentCount: { gt: 0 } },
        data: { commentCount: { increment: delta } },
      });
      await tx.drama.updateMany({
        where: { id: dramaId, commentCount: { gt: 0 } },
        data: { commentCount: { increment: delta } },
      });
    }
    return true;
  }
}
