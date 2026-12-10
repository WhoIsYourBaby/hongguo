import { http } from "@/utils/http";
import type { ApiResult, PageQuery, PageResult } from "./types";
import type { ShelfStatus } from "./enums";

/**
 * 创作者收入（`b09-creator-income`）—— **只读**，两条路由。
 *
 * | 本文件 | 服务端 |
 * |---|---|
 * | `getIncomeOverview` | `GET /api/admin/income/overview` |
 * | `listDramaIncome` | `GET /api/admin/income/dramas` |
 *
 * 路径**带 `/api` 前缀** = 已迁到 hg_server（代理只转发 `/api`）。
 *
 * ## ⚠️ 这里有**一个接口、两种数据范围**
 *
 * 同一组接口，`CREATOR` 拿到的是**自己名下剧**、`ADMIN` / 超管拿到的是**全站**。
 * 范围由**服务端**按角色决定（`scopeWhere`），前端既不能也不该传 `creatorId`：
 * 传了也会被 `whitelist` 剥掉，而依赖「前端不发越权参数」本身就是错的假设。
 *
 * ## ⚠️ 本文件里**没有** POST / PUT / DELETE
 *
 * 收入是只读账目：不结算、不提现、不改数据。别因为「将来要加」就先补一个写接口。
 *
 * ## ⚠️ 金额是**整数分**，`coinCost` 是**金币数**（不是钱）
 *
 * `revenueCents` / `totalRevenueCents` 用 `fmtYuan()` 展示；
 * `coinCost` 直接带「金币」单位展示 —— 混着渲染会得到「收入 ¥3.80 / 消耗 ¥3.04」
 * 这种把金币当钱的胡话。
 */

// ────────────────────────── 类型（与服务端 VO 逐字对应） ──────────────────────────

/** 收入口径标识。目前只有一种取值，服务端下发它而不是让前端猜 */
export type IncomeBasis = "EPISODE_UNLOCK";

/** `GET /overview` 的响应 */
export interface IncomeOverviewVo {
  /** 区间收入（分） */
  revenueCents: number;
  /** 区间解锁笔数（同一人解锁两集算两笔） */
  unlockCount: number;
  /** 区间去重解锁用户数（同一人解锁多集只算一个） */
  payerCount: number;
  /** 区间内产生过收入的剧数 */
  dramaCount: number;
  /**
   * ⚠️ **累计**收入（分），**不受区间影响**。
   *
   * 与 `revenueCents` 是两个不同的数：没选区间时两者相等，选了区间就不等。
   * 界面上必须分开标注，别当成「同一个数的两种写法」。
   */
  totalRevenueCents: number;
  /** 折算参数：1 元 = N 金币。**口径说明里要用它，别写死 10** */
  coinPerYuan: number;
  basis: IncomeBasis;
}

/** `GET /dramas` 的行 */
export interface DramaIncomeVo {
  dramaId: number;
  title: string;
  cover: string;
  creatorId: number;
  /** `ADMIN` / 超管看全站时靠它区分归属 */
  creatorNickname: string;
  /** 当前上架状态。**收入与它无关**（历史已赚），只作提示 */
  shelfStatus: ShelfStatus;
  unlockCount: number;
  /** **金币数，不是钱** */
  coinCost: number;
  /** 折算后的收入（分） */
  revenueCents: number;
  /** ISO 字符串（服务端下发 UTC） */
  lastUnlockAt: string;
}

/** 收入查询的日期区间（`yyyy-MM-dd`，都可省略） */
export interface IncomeRangeQuery {
  startDate?: string;
  endDate?: string;
}

/** 按剧明细的查询：区间 + 分页 */
export type ListDramaIncomeQuery = IncomeRangeQuery & PageQuery;

// ────────────────────────── 接口 ──────────────────────────

/**
 * 收入概览。
 *
 * ⚠️ 日期直接传 `yyyy-MM-dd`，**不要自己补 `23:59:59`** ——
 * 服务端对落在 UTC 零点的 `endDate` 会补到当天 `23:59:59.999`
 * （`b09` 5.6 / `b06` §5.3 共用同一份实现），前端补了反而错。
 */
export const getIncomeOverview = (query: IncomeRangeQuery = {}) =>
  http.request<ApiResult<IncomeOverviewVo>>(
    "get",
    "/api/admin/income/overview",
    { params: query }
  );

/** 按剧收入明细（按收入降序，页码分页） */
export const listDramaIncome = (query: ListDramaIncomeQuery) =>
  http.request<PageResult<DramaIncomeVo>>("get", "/api/admin/income/dramas", {
    params: query
  });
