import { http } from "@/utils/http";
import type { ApiResult, PageQuery, PageResult } from "./types";
import type { EnabledStatus, OrderStatus, PayChannel } from "./enums";

/**
 * 交易管理（`b06-trade`）—— 订单查询 / 订单详情 / 收入概览 / 套餐只读。
 *
 * 路径**带 `/api` 前缀** = 已迁到 hg_server（代理只转发 `/api`）。
 *
 * | 本文件 | 服务端 |
 * |---|---|
 * | `listVipOrders` | `GET /api/admin/trade/vip-orders` |
 * | `listCoinOrders` | `GET /api/admin/trade/coin-orders` |
 * | `getOrderDetail` | `GET /api/admin/trade/orders/:orderNo` |
 * | `getTradeStats` | `GET /api/admin/trade/stats` |
 * | `listVipPlans` | `GET /api/admin/trade/vip-plans` |
 * | `listCoinPlans` | `GET /api/admin/trade/coin-plans` |
 *
 * ## ⚠️ 全部是**读**接口，本文件里没有 POST / PUT / DELETE
 *
 * 订单是**只读凭证**（`b06` §一）：不退款、不取消、不补单、不改状态。
 * 套餐虽然服务端有 5 条写接口（仅超管），但本批**不做管理页** ——
 * 页面上不出现任何「新增 / 编辑 / 启停」入口，只做只读展示。
 * 加写接口之前先过一遍产品口径，别因为「服务端有」就补上。
 *
 * ## ⚠️ 金额字段全是**整数分**
 *
 * `amountCents` / `priceCents` / `vipRevenueCents` / `coinRevenueCents` /
 * `arpu` 的单位都是**分**（`b06` §5.6），展示层负责 ÷100。
 * 与之相对的 `coinConsumed` / `coinAmount` / `bonusCoin` 是**金币数**，不是钱。
 */

// ────────────────────────── 类型 ──────────────────────────

/**
 * 订单类型（`GET /orders/:orderNo` 的判别字段）。
 *
 * ⚠️ **不是 Prisma 枚举** —— 它是接口层语义：服务端按订单号前缀
 * （`V` / `C`）决定查哪张表，再回一个判别字段。所以这里定义，不进 `enums.ts`。
 */
export type OrderType = "VIP" | "COIN";

/**
 * 列表口径。
 *
 * ⚠️ 服务端是**两条路由**（`/vip-orders`、`/coin-orders`）而不是同一条带参数，
 * 所以前端用 `kind` 在**两个 api 函数**之间分流。分流键必须进
 * `usePagedList` 的 query（读 `q.kind`），否则 tab 与请求会各说各话。
 */
export type OrderKind = "vip" | "coin";

/** 套餐口径：`vip` → `/vip-plans`、`coin` → `/coin-plans` */
export type PlanKind = "vip" | "coin";

/** VIP 订单行（`GET /vip-orders`） */
export interface VipOrderVo {
  orderNo: string;
  userId: number;
  userNickname: string;
  /** 套餐 id：历史订单能追溯「当时买的是什么」的锚点 */
  planId: number;
  planName: string;
  /** **快照**金额（分），改套餐不影响它 */
  amountCents: number;
  /** 下单时的天数**快照**（改套餐后不变，`b06` §5.2） */
  days: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: string | null;
  /** 权益生效 / 到期时刻。未支付时为 `null` */
  startAt: string | null;
  endAt: string | null;
  /** 列表的筛选维度就是它（`b06` §5.3），所以服务端必须回给前端 */
  createdAt: string;
}

/** 金币订单行（`GET /coin-orders`） */
export interface CoinOrderVo {
  orderNo: string;
  userId: number;
  userNickname: string;
  planId: number;
  planName: string;
  /** 实际到账金币（**含赠送**）的快照。金币数，不是分 */
  coinAmount: number;
  amountCents: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: string | null;
  createdAt: string;
}

/**
 * 订单详情（`GET /orders/:orderNo`）。
 *
 * ⚠️ 这条路由**不区分订单类型**，所以字段名与 `c07-trade` 的 `OrderVo`
 * 逐字一致（同一张订单、两端同一个形状），并且**不适用的字段显式给 `null`**
 * （`s00-common` §8.1：空值是 `null`，不是省略）。
 *
 * | 字段 | `VIP` | `COIN` |
 * |---|---|---|
 * | `days` / `startAt` / `endAt` | 有值 | `null` |
 * | `coinAmount` | `null` | 有值 |
 */
export interface TradeOrderDetailVo {
  orderNo: string;
  orderType: OrderType;
  userId: number;
  userNickname: string;
  planId: number;
  planName: string;
  amountCents: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: string | null;
  createdAt: string;
  days: number | null;
  startAt: string | null;
  endAt: string | null;
  coinAmount: number | null;
}

/**
 * 收入概览（`GET /stats`）—— **7 个字段**。
 *
 * ⚠️ 三个金额字段的单位是**分**（`vipRevenueCents` / `coinRevenueCents` / `arpu`），
 * `coinConsumed` 是**金币数**、`unlockCount` 是**集数** —— 别一起当钱渲染。
 *
 * ⚠️ 口径（`b06` §5.4，服务端实现为准）：
 * - 收入两项统计 `status='PAID'` 且 **`paidAt`** 落在区间内的单（**不是 `createdAt`**）
 * - `coinConsumed` 来自 `coin_ledger` 的 `UNLOCK` 流水（不是 `episode_unlock`）
 * - `arpu` = 区间总收入 ÷ 区间**去重付费用户数**，向下取整，单位仍是分；分母 0 → 0
 */
export interface TradeStatsVo {
  vipRevenueCents: number;
  vipOrderCount: number;
  coinRevenueCents: number;
  coinOrderCount: number;
  coinConsumed: number;
  unlockCount: number;
  arpu: number;
}

/** VIP 套餐（`GET /vip-plans`） */
export interface VipPlanVo {
  id: number;
  name: string;
  days: number;
  priceCents: number;
  /** 展示位：升序，小的在前 */
  sort: number;
  status: EnabledStatus;
  createdAt: string;
}

/** 金币档位（`GET /coin-plans`） */
export interface CoinPlanVo {
  id: number;
  name: string;
  /** 到账金币 */
  coinAmount: number;
  /** 赠送金币，`0` = 无赠送 */
  bonusCoin: number;
  priceCents: number;
  sort: number;
  status: EnabledStatus;
  createdAt: string;
}

// ────────────────────────── 查询参数 ──────────────────────────

/**
 * 订单列表查询。两个口径**共用同一份筛选维度**（服务端也是同一个 DTO）。
 *
 * ⚠️ 日期是 `yyyy-MM-dd` 字符串。`endDate` 只给日期时服务端按
 * **「含当天」**补到 `23:59:59.999`（`b06` §5.3）—— 页面照常传 `yyyy-MM-dd`，
 * 不要自己补时分秒，那样反而会把「当天 00:00 的边界」判错。
 */
export interface ListOrdersQuery extends PageQuery {
  status?: OrderStatus;
  /**
   * ⚠️ MVP 只有 `MOCK` 一个值，但**筛选器必须保留** ——
   * 接真支付后要靠它一键排除 mock 订单来核对真实收入（`b06` §5.3）。
   */
  payChannel?: PayChannel;
  /** **精确**匹配（客诉时粘贴整串订单号定位），不是模糊 */
  orderNo?: string;
  /** 下单人的用户名**或**昵称，模糊匹配 */
  userKeyword?: string;
  /** 按 `createdAt` 区间（列表口径，不是 `paidAt`） */
  startDate?: string;
  endDate?: string;
}

/** 收入概览查询。**只有日期区间**，没有其它维度 */
export interface TradeStatsQuery {
  startDate?: string;
  endDate?: string;
}

/**
 * 套餐 / 档位列表查询。
 *
 * ⚠️ **不带 `status` 时服务端返回全部（含 `DISABLED`）** —— 这是管理端口径
 * （运营要能看到被停用的套餐）。「只返回启用项」是 C 端口径，不在这里。
 */
export interface ListPlansQuery extends PageQuery {
  status?: EnabledStatus;
}

// ────────────────────────── 接口 ──────────────────────────

/** VIP 订单列表 */
export const listVipOrders = (query: ListOrdersQuery) =>
  http.request<PageResult<VipOrderVo>>("get", "/api/admin/trade/vip-orders", {
    params: query
  });

/** 金币订单列表。筛选维度与 VIP 完全一致 */
export const listCoinOrders = (query: ListOrdersQuery) =>
  http.request<PageResult<CoinOrderVo>>("get", "/api/admin/trade/coin-orders", {
    params: query
  });

/**
 * 订单详情。**按订单号**查（`VARCHAR(64)` 的字符串，不是自增 id）。
 *
 * 查不到 → 业务失败 `21303`（HTTP 仍是 200），调用方判 `res.success` 并把
 * 服务端 `message` 展示出来，然后退回列表页。
 */
export const getOrderDetail = (orderNo: string) =>
  http.request<ApiResult<TradeOrderDetailVo>>(
    "get",
    `/api/admin/trade/orders/${encodeURIComponent(orderNo)}`
  );

/** 收入概览 */
export const getTradeStats = (query: TradeStatsQuery = {}) =>
  http.request<ApiResult<TradeStatsVo>>("get", "/api/admin/trade/stats", {
    params: query
  });

/** VIP 套餐列表（**只读**） */
export const listVipPlans = (query: ListPlansQuery) =>
  http.request<PageResult<VipPlanVo>>("get", "/api/admin/trade/vip-plans", {
    params: query
  });

/** 金币档位列表（**只读**） */
export const listCoinPlans = (query: ListPlansQuery) =>
  http.request<PageResult<CoinPlanVo>>("get", "/api/admin/trade/coin-plans", {
    params: query
  });
