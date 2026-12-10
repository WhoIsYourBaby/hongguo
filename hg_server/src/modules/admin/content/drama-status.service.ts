import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client.js';
import type {
  AuditStatus,
  ShelfStatus,
} from '../../../generated/prisma/enums.js';

/** 事务客户端。`recompute` 必须跑在调用方的事务里，不能自己开一个 */
export type Tx = Prisma.TransactionClient;

/**
 * `recompute` 的返回值。
 *
 * ⚠️ **刻意不用 `Promise<Drama>`。** 分支 ① 与 ⑥ 会把查出来的那一行**原样返回**，
 * 而查询只 `select` 了状态字段 —— 用整个 `Drama` 当类型的话，
 * 调用方（`b04-audit` 的 `review` 响应）会把 `undefined` 序列化成**字段消失**，
 * 前端拿到的对象时有时无那几个键。
 */
/**
 * `recompute` 的调用选项。
 *
 * ⚠️ **`allowPublish` 是必填的，没有默认值** —— 这是刻意的：
 * 「剧能不能在这一刻上线」是个**后果不可逆**的决定（`publishedAt` 一旦落库，
 * 定价就被硬规则 2 永久锁死），所以每个调用点都必须**显式声明自己的意图**，
 * 而不是继承一个默认行为。忘了传是编译错误，不是线上事故。
 */
export interface RecomputeOptions {
  /**
   * 本次调用**是否允许把剧推到 `ONLINE`**（即是否允许写 `publishedAt`）。
   *
   * **产品规则（2026-09-30）**：**上线必须经过审核** ——
   * 只有「提交审核 / 审核通过」这类**显式的发布意图**才能传 `true`。
   * 内容编辑（新增集、删除集）传 `false`：它们只允许把剧状态**往下推**
   * （→ `DRAFT` / `REJECTED`），永远不往上。
   *
   * ⚠️ **传 `false` 而分支 ⑤ 本来会命中时，剧状态不动**（走分支 ⑥）——
   * 它会停在 `REJECTED` 且所有集已过审。这不是死锁：
   * 创作者重新 `POST /dramas/:id/submit` 即可上线，
   * 而那一次会跑完整的七项提交前置校验（封面/切片/定价/分类…）。
   */
  allowPublish: boolean;
}

export interface DramaStatusVo {
  /** ⚠️ 叫 `dramaId` 而不是 `id` —— `b04-audit` 的响应样例里就是这个名字 */
  dramaId: number;
  auditStatus: AuditStatus;
  shelfStatus: ShelfStatus;
  publishedAt: Date | null;
}

/**
 * 剧状态由剧集状态**派生**。
 *
 * 本服务由 `b03-content` 导出，供自己与 `b04-audit` 共用（后者注入使用）——
 * 审核流程中写 `drama.auditStatus` 的唯一入口就是它。
 *
 * **为什么放在 b03 而不是 b04**：规则本身是「内容领域」的约束，
 * 且 `b03` 的 `submit` 也要用它；放 `b04` 会让 `b03` 反向依赖 `b04`，
 * 而 `b04` 已经依赖 `b03` → 循环依赖。
 */
@Injectable()
export class DramaStatusService {
  /**
   * 幂等。可在**任意改变剧集 `auditStatus`、或改变该剧集集合**的操作后调用。
   *
   * ⚠️ **唯一的例外是 `withdraw`**（`b03-content` 5.5）—— 它**显式**设置剧状态，
   * 不调本方法。理由见那一节的说明：撤回是「创作者主动要求回到草稿态」的
   * 直接意图，不是一个派生结果。
   */
  async recompute(
    tx: Tx,
    dramaId: number,
    opts: RecomputeOptions,
  ): Promise<DramaStatusVo> {
    const drama = await tx.drama.findUniqueOrThrow({
      where: { id: dramaId },
      // ⚠️ 必须 select 全 —— ① 与 ⑥ 会把它**原样返回**（见 `DramaStatusVo` 的说明）
      select: {
        id: true,
        auditStatus: true,
        shelfStatus: true,
        publishedAt: true,
      },
    });

    // ── ① 已上线**且仍在审定态**的剧：直接返回 ──
    //
    // 「审核通过」是上线时的一次性既成事实，后来新增集出问题不该回溯推翻它。
    //
    // ⚠️ **`auditStatus === 'APPROVED'` 这一半不能省。** 只判 `publishedAt` 非空
    //    会让「下架重审」整条流程**永久死锁**：
    //      publishedAt 非空 → 永远早退 → 剧停在 DRAFT → 谁也救不回来
    //      （重新上架要求 APPROVED、再 withdraw 要求 PENDING/APPROVED+OFFLINE、
    //       提交因集已 APPROVED 而不命中、删除因有用户数据被拒）。
    //      连 b04 的 `POST /audit/recompute` 这个"修复接口"调的也是本方法。
    //    判据是「当前处于已上线/已下架态」而不是「曾经上线过」——
    //    后者正是让撤回后的剧永远回不到线上的原因。
    if (drama.publishedAt !== null && drama.auditStatus === 'APPROVED') {
      return toVo(drama);
    }

    const [draft, pending, approved, rejected] = await Promise.all([
      tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'DRAFT' } }),
      tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'PENDING' } }),
      tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'APPROVED' } }),
      tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'REJECTED' } }),
    ]);

    // ── ② 有待审的集 → 剧待审，不可见 ──
    // ⚠️ 一并清 `auditRemark` —— 剧可能刚从 REJECTED 回来，
    //    不清的话审核列表会显示一条**过期的驳回理由**（如「封面不合规」）
    if (pending > 0) {
      return toVo(
        await tx.drama.update({
          where: { id: dramaId },
          data: {
            auditStatus: 'PENDING',
            shelfStatus: 'OFFLINE',
            auditRemark: null,
          },
          select: STATUS_SELECT,
        }),
      );
    }

    // ── ③ 有草稿集（创作者还在编辑）→ 剧退回草稿 ──
    // 防御性分支：保证「集全为草稿」时剧不会停在错误状态
    if (draft > 0) {
      return toVo(
        await tx.drama.update({
          where: { id: dramaId },
          data: {
            auditStatus: 'DRAFT',
            shelfStatus: 'OFFLINE',
            auditRemark: null,
          },
          select: STATUS_SELECT,
        }),
      );
    }

    // ── ④ 无待审无草稿但有驳回 → 整剧未通过 ──
    if (rejected > 0) {
      const ep = await tx.dramaEpisode.findFirst({
        where: { dramaId, auditStatus: 'REJECTED', auditRemark: { not: null } },
        orderBy: { updatedAt: 'desc' },
        select: { auditRemark: true },
      });
      return toVo(
        await tx.drama.update({
          where: { id: dramaId },
          data: {
            auditStatus: 'REJECTED',
            shelfStatus: 'OFFLINE',
            // 供列表页展示「为什么被驳回」
            auditRemark: ep?.auditRemark ?? null,
          },
          select: STATUS_SELECT,
        }),
      );
    }

    // ── ⑤ 全部通过且有内容 → 上线（首次上线，或下架重审后的重新上线）──
    //
    // ⚠️ `approved > 0` 不能省 —— 一部一集都没有的剧不该被置为在线。
    //    虽然提审校验要求至少 1 集，但本方法是独立调用的，要自己兜住。
    //
    // ⚠️ **`opts.allowPublish` 这一道不能省** —— 见它的文档。
    //    漏掉的话，「删掉一个被驳回的集」会让一部从未提交过的剧
    //    **自动上线**，而 §5.4 的七项提交前置一道都没跑；
    //    且 `publishedAt` 一落库，定价就被永久锁死。
    if (approved > 0 && opts.allowPublish) {
      return toVo(
        await tx.drama.update({
          where: { id: dramaId },
          data: {
            auditStatus: 'APPROVED',
            shelfStatus: 'ONLINE',
            auditRemark: null,
            // ⚠️ `?? new Date()` 而不是直接 `new Date()` ——
            //    分支 ① 的早退条件放宽之后，本分支会**第二次**走到
            //    「下架重审」的剧上。直接覆盖会把首次上线时间重置成今天，
            //    污染 c03 的新剧榜（publishedAt DESC）与飙升榜
            //    （playCount / daysSince(publishedAt)）。
            publishedAt: drama.publishedAt ?? new Date(),
          },
          select: STATUS_SELECT,
        }),
      );
    }

    // ── ⑥ 一集都没有，或本次调用不允许上线 → 不动 ──
    return toVo(drama);
  }
}

const STATUS_SELECT = {
  id: true,
  auditStatus: true,
  shelfStatus: true,
  publishedAt: true,
} as const;

function toVo(row: {
  id: number;
  auditStatus: AuditStatus;
  shelfStatus: ShelfStatus;
  publishedAt: Date | null;
}): DramaStatusVo {
  return {
    dramaId: row.id,
    auditStatus: row.auditStatus,
    shelfStatus: row.shelfStatus,
    publishedAt: row.publishedAt,
  };
}
