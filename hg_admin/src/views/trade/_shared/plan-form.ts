import type { EnabledStatus } from "@/api/enums";
import type {
  CreateCoinPlanPayload,
  CreateVipPlanPayload
} from "@/api/trade";

/**
 * **新增**套餐 / 档位表单的纯逻辑。
 *
 * 为什么单独一个文件：`hg_admin` 的 vitest 环境是 `node`（没有 jsdom），
 * 组件测不了 —— 而这里恰好有一处**会静默出错**的东西，必须被单测钉住：
 *
 * **元 ↔ 分**：`19.99 * 100 = 1998.9999999999998`，截断就少一分；
 * 空输入 `null * 100 = 0` 会**静默变成免费套餐**。
 *
 * ⚠️ **本模块只服务「新增」**。本期不做编辑，所以这里：
 * · 没有 `centsToYuan`（不需要把库里的「分」回填成「元」）
 * · 没有 `formFromVipPlan` / `formFromCoinPlan`（没有编辑态要回填）
 * · 没有 `buildVipUpdatePayload`（服务端编辑接口不含 status，是另一条坑）
 * 下一期做编辑时再加，不要提前铺。
 *
 * ⚠️ 本文件对 `@/api/trade` **只用 `import type`** —— 编译期擦除，
 * 所以它没有 http → store → router → i18n 那条运行时依赖链。
 */

/** 表单的**用户视角**状态：价格是「元」，金币是「个数」 */
export interface PlanFormState {
  name: string;
  /** VIP：会员天数（> 0） */
  days: number;
  /** 金币：到账金币**个数**（不是钱） */
  coinAmount: number;
  /** 金币：赠送**个数**，0 = 无赠送 */
  bonusCoin: number;
  /** ⚠️ 单位是**元**（界面给人看的），提交前才换算成分 */
  priceYuan: number;
  /** 展示位：升序，小的在前 */
  sort: number;
  status: EnabledStatus;
}

/** 新建时的初值。价格 0 元是合法的（免费档位），别改成 1 */
export const EMPTY_PLAN_FORM: PlanFormState = {
  name: "",
  days: 30,
  coinAmount: 100,
  bonusCoin: 0,
  priceYuan: 0,
  sort: 0,
  status: "ENABLED"
};

/**
 * 元 → 分（四舍五入到整数分）。
 *
 * ⚠️ **必须 `Math.round`**：`19.99 * 100` 在 IEEE754 下是
 * `1998.9999999999998`，`Math.trunc` / `| 0` / `parseInt` 都会得到 **1998**。
 *
 * ⚠️ 非有限值（`el-input-number` 被清空时 emit 的 `null`）返回 **`NaN`**，
 * 不是 0 —— `@IsInt()` 会拒 NaN 并回 `10001`（响得很大声），
 * 而 0 会**静默**把套餐变成免费。
 */
export function yuanToCents(yuan: number | null | undefined): number {
  if (typeof yuan !== "number" || !Number.isFinite(yuan)) return Number.NaN;
  return Math.round(yuan * 100);
}

/** 启停的下一个状态 */
export function nextStatus(status: EnabledStatus): EnabledStatus {
  return status === "ENABLED" ? "DISABLED" : "ENABLED";
}

/** 名称统一 trim（服务端 DTO 也 trim；这里做是为了让 1–64 的校验与落库一致） */
const trimmed = (name: string): string => name.trim();

/**
 * VIP **新增** payload。`CreateVipPlanDto` 允许 `status`，所以带上 ——
 * 允许运营「先建一个停用的套餐，确认无误再启用」。
 */
export function buildVipCreatePayload(f: PlanFormState): CreateVipPlanPayload {
  return {
    name: trimmed(f.name),
    days: f.days,
    priceCents: yuanToCents(f.priceYuan),
    sort: f.sort,
    status: f.status
  };
}

/**
 * 金币档位**新增** payload。
 *
 * ⚠️ 与启停区分开：启停走 `updateCoinPlanStatus(id, status)`（同一个服务端
 * 接口，但只传 status）。本期不做编辑，所以这里只有创建。
 */
export function buildCoinCreatePayload(
  f: PlanFormState
): CreateCoinPlanPayload {
  return {
    name: trimmed(f.name),
    coinAmount: f.coinAmount,
    bonusCoin: f.bonusCoin,
    priceCents: yuanToCents(f.priceYuan),
    sort: f.sort,
    status: f.status
  };
}

/** 表单字段名（用于把服务端错误码指回具体输入框） */
export type PlanFormField = "priceYuan" | "days";

/**
 * 服务端**业务码** → 表单字段。
 *
 * ⚠️ 只映射 `b06` 为套餐分配的两个码（`21304` 价格不能为负、
 * `21305` 天数必须大于 0）。**不要把 `10001` 映进来** —— 它是
 * `ValidationPipe` 的通用参数错误（名称超长、金币数 < 1 都是它），
 * 指到哪个字段不固定，猜错比不猜更糟。
 */
export function planFieldOfErrorCode(code?: number): PlanFormField | null {
  switch (code) {
    case 21304:
      return "priceYuan";
    case 21305:
      return "days";
    default:
      return null;
  }
}
