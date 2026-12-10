import { ElMessageBox } from "element-plus";

import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { can } from "@/utils/capability";
import {
  submitDrama,
  updateFinish,
  updateFreeEpisodes,
  updateShelf,
  updateSort,
  withdrawDrama,
  type DramaVo
} from "@/api/content";
import type { FinishStatus, ShelfStatus } from "@/api/enums";

/**
 * 剧的状态流转动作 —— 六个写接口 + 它们的**可用性判据**。
 *
 * ## ⚠️ 可用性判据必须与后端的守卫**逐条对齐**
 *
 * 前端置灰的唯一目的是**别让运营点一次错一次**，它**不是**安全边界
 * （服务端才是）。所以这里的判据只覆盖**前端能知道**的那部分；
 * 前端不知道的（例如「是不是每一集都 `READY`」要另拉一次剧集列表）
 * 就**不置灰**，让服务端返回可读的错误。
 *
 * 硬把它猜全反而更糟：猜错会让**本来能做的操作被置灰**，
 * 而运营无从知道为什么。
 *
 * | 动作 | 后端守卫（`admin-content.service.ts`） |
 * |---|---|
 * | 提交 | `auditStatus ∈ {DRAFT, REJECTED}` **且** 有集/有封面/有分类/有定价/全部集 `READY` |
 * | 撤回 | `shelfStatus = OFFLINE` **且** `auditStatus ∈ {PENDING, APPROVED, REJECTED}` |
 * | 上下架 | `auditStatus = APPROVED`，**且至少有一个 `APPROVED` 的集** |
 * | 加权 | **无状态限制** |
 * | 完结 | **无状态限制**（双向） |
 * | 免费集数 | 仅超管，且 `≤ totalEpisodes` |
 */

export interface OpAvailability {
  ok: boolean;
  /** 不可用时给运营看的原因 —— **必须说清楚卡在哪一条** */
  reason: string;
}

const yes: OpAvailability = { ok: true, reason: "" };

/**
 * 提交审核的**前置数据**是否齐。
 *
 * ⚠️ **`totalEpisodes` 用的是列表行的派生列**，而服务端是**现算**的
 * （`admin-content.service.ts` 在守卫里重新 `count`，注释明写「派生列不可信」）。
 * 两者正常路径一致（派生列由增删集时的 `refreshTotalEpisodes` 维护），
 * 但**不保证实时**。差异方向是安全的：最坏把本可提交的剧多置灰一次，
 * 服务端仍会放行 —— 反过来（误放行）不会发生。
 *
 * ⚠️ 与撤回**刻意不对称**：撤回只要求 `shelfStatus = OFFLINE`，
 * 而提交要求一堆数据齐备。这两条判据长得像但完全不同 ——
 * 抄错一个就会出现「能撤回但提交不回来」的错觉。
 */
function submitBlockers(d: DramaVo): string[] {
  const miss: string[] = [];
  if (d.totalEpisodes === 0) miss.push("还没有剧集");
  if (!d.cover) miss.push("还没有封面");
  if (!d.episodePriceCoin) miss.push("还没有定价");
  if (d.categoryId == null) miss.push("还没有分类");
  /**
   * ⚠️ **这条最容易漏**（端到端跑出来的）：免费集数**不能超过总集数**。
   *
   * 新建的剧默认 `freeEpisodeCount = 2`（取 `sys_config` 的默认值），
   * 而创作者如果只传了 1 集，就去提交 —— 会被 `20406` 拦下。
   * 不做这条前置的话，运营会看到一个**能点但必失败**的「提交审核」，
   * 而原因（去改免费集数）跟「提交」这件事看起来毫无关系。
   */
  if (d.freeEpisodeCount > d.totalEpisodes) {
    miss.push(
      `免费集数（${d.freeEpisodeCount}）超过了总集数（${d.totalEpisodes}）`
    );
  }
  return miss;
}

export function availabilityOf(d: DramaVo) {
  const editable = d.auditStatus === "DRAFT" || d.auditStatus === "REJECTED";

  const blockers = submitBlockers(d);
  const canSubmit = editable && blockers.length === 0;

  // ⚠️ 撤回的三选一**不能只枚举 PENDING 与 APPROVED** —— 漏掉
  //    `REJECTED + OFFLINE` 会让「下架重审被驳回」变成死胡同（见 5.5）
  const canWithdraw =
    d.shelfStatus === "OFFLINE" &&
    (d.auditStatus === "PENDING" ||
      d.auditStatus === "APPROVED" ||
      d.auditStatus === "REJECTED");

  const canShelf = d.auditStatus === "APPROVED";

  return {
    submit: {
      ok: canSubmit,
      reason: !editable
        ? `当前状态（${d.auditStatus}）不能提交，只有草稿与已驳回可以`
        : blockers.length
          ? `提交前还缺：${blockers.join("、")}`
          : ""
    } as OpAvailability,
    withdraw: {
      ok: canWithdraw,
      reason: canWithdraw
        ? ""
        : d.shelfStatus !== "OFFLINE"
          ? "只有已下架的剧可以撤回"
          : `当前状态（${d.auditStatus}）不能撤回`
    } as OpAvailability,
    shelf: {
      /**
       * ⚠️ **这是「前端能知道的那一半」。** 后端上架时还有第二道（`service.ts`）：
       * `count(集 where auditStatus = APPROVED) > 0`，否则 `20410`
       * 「该剧没有可上架的集」。
       *
       * 那个状态**真实可达**：剧上线过 → 下架 → 全部集被举报处置成 `REJECTED`
       * （此时 `drama-status.recompute` 的分支 ① 因 `publishedAt !== null`
       * 早退，剧一直停在 `APPROVED`）→ 运营点「上架」显示可点、必失败。
       *
       * 但 `DramaVo` 里**没有集的审核状态**，前端判不了 —— 与「切片是否就绪」
       * 同一类，交给服务端返回可读错误，不硬猜。
       */
      ok: canShelf,
      reason: canShelf ? "" : "只有审核通过的剧才能上下架"
    } as OpAvailability,
    // 加权与完结**任何状态都能改**，只有权限门槛
    sort: yes,
    finish: yes,
    freeEpisodes: yes
  };
}

/**
 * 动作实现。`refresh` 在每次成功后调用（通常是 `fetchList`）。
 *
 * ⚠️ **每个动作都要自己处理「业务失败」** —— 本项目业务失败也是 HTTP 200，
 * 直接 `await` 不抛错，必须判 `res.success`。漏判会让失败**静默无提示**。
 */
export function useDramaOps(refresh: () => void) {
  const done = (msg: string) => {
    message(msg, { type: "success" });
    refresh();
  };

  /** 统一的业务失败提示。**直接展示服务端文案** —— 它比前端能编的准确 */
  const failed = (
    res: { message?: string; code?: number } | undefined,
    fallback: string
  ) =>
    message(`${res?.message ?? fallback}（${res?.code}）`, { type: "error" });

  /**
   * 调接口并统一处理两类失败。
   *
   * ⚠️ **两类都要接**：本项目业务失败是 HTTP 200（判 `success`），
   * 而网络/框架失败是**真的抛异常**。只接一类会让另一类静默 ——
   * 断网时点了「提交审核」什么反应都没有，比报错更难查。
   *
   * @returns 成功时的 `data`；失败时 `null`（调用方**必须**判）
   */
  async function call<T>(
    fn: () => Promise<
      | { success?: boolean; message?: string; code?: number; data?: T }
      | undefined
    >,
    fallback: string
  ): Promise<{ ok: boolean; data?: T }> {
    try {
      const res = await fn();
      if (!res?.success) {
        failed(res, fallback);
        return { ok: false };
      }
      return { ok: true, data: res.data };
    } catch (e) {
      message(httpErrorMessage(e), { type: "error" });
      return { ok: false };
    }
  }

  async function submit(d: DramaVo) {
    const r = await call(() => submitDrama(d.id), "提交失败");
    if (!r.ok) return;
    // ⚠️ `submit` 返回的是 `DramaStatusVo`（只有 4 个字段），不是完整剧对象
    done(
      r.data?.publishedAt && !d.publishedAt
        ? "已提交审核（该剧首次上架，定价与免费集数将永久锁定）"
        : "已提交审核"
    );
  }

  async function withdraw(d: DramaVo) {
    try {
      await ElMessageBox.confirm(
        `撤回《${d.title}》？全部剧集会一并回到草稿并下架，需要重新提交审核。`,
        "撤回确认",
        { type: "warning", confirmButtonText: "撤回", cancelButtonText: "取消" }
      );
    } catch {
      return;
    }
    // ⚠️ 服务端返回 **void**（不是剧对象）—— 撤回是显式设置状态，不走派生
    if (!(await call(() => withdrawDrama(d.id), "撤回失败")).ok) return;
    done("已撤回");
  }

  async function setShelf(d: DramaVo, next: ShelfStatus) {
    if (next === "OFFLINE") {
      try {
        await ElMessageBox.confirm(
          `下架《${d.title}》？其全部剧集会一并下架、立即停止播放。`,
          "下架确认",
          {
            type: "warning",
            confirmButtonText: "下架",
            cancelButtonText: "取消"
          }
        );
      } catch {
        return;
      }
    }
    if (
      !(
        await call(
          () => updateShelf(d.id, next),
          next === "ONLINE" ? "上架失败" : "下架失败"
        )
      ).ok
    )
      return;
    done(next === "ONLINE" ? "已上架" : "已下架（剧集已联动）");
  }

  async function setSort(d: DramaVo) {
    let value: string;
    try {
      const r = await ElMessageBox.prompt(
        "推荐加权是 `c04-feed` 打分公式里唯一的人工项，范围 ±9999。",
        "调整推荐加权",
        {
          inputValue: String(d.sort),
          inputPattern: /^-?\d{1,4}$/,
          inputErrorMessage: "请输入 -9999 到 9999 之间的整数",
          confirmButtonText: "保存",
          cancelButtonText: "取消"
        }
      );
      value = r.value;
    } catch {
      return;
    }
    if (!(await call(() => updateSort(d.id, Number(value)), "调整失败")).ok)
      return;
    done(`加权已改为 ${value}`);
  }

  async function toggleFinish(d: DramaVo) {
    const next: FinishStatus =
      d.finishStatus === "FINISHED" ? "ONGOING" : "FINISHED";
    if (!(await call(() => updateFinish(d.id, next), "操作失败")).ok) return;
    done(next === "FINISHED" ? "已标记完结" : "已改回连载中");
  }

  async function setFreeEpisodes(d: DramaVo) {
    let value: string;
    try {
      const r = await ElMessageBox.prompt(
        `上限是现有总集数（${d.totalEpisodes}）。免费集数是转化率杠杆，**仅超管可调**。`,
        "调整免费集数",
        {
          inputValue: String(d.freeEpisodeCount),
          inputPattern: /^\d{1,4}$/,
          inputErrorMessage: "请输入非负整数",
          confirmButtonText: "保存",
          cancelButtonText: "取消"
        }
      );
      value = r.value;
    } catch {
      return;
    }
    if (
      !(await call(() => updateFreeEpisodes(d.id, Number(value)), "调整失败"))
        .ok
    )
      return;
    done(`免费集数已改为 ${value}（各集的免费标记已同步）`);
  }

  return {
    can,
    submit,
    withdraw,
    setShelf,
    setSort,
    toggleFinish,
    setFreeEpisodes
  };
}
