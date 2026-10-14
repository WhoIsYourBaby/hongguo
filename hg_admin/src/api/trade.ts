import { http } from "@/utils/http";
import type { ApiResult, PageQuery, PageResult } from "./types";
import type { EnabledStatus, OrderStatus, PayChannel } from "./enums";

/**
 * 交易管理（`b06-trade`）—— 订单查询 / 订单详情 / 收入概览 / 套餐与档位的**新增与启停**。
 *
 * 路径**带 `/api` 前缀** = 已迁到 hg_server（代理只转发 `/api`）。
 *
 * | 本文件 | 服务端 | 角色 |
 * |---|---|---|
 * | `listVipOrders` | `GET /api/admin/trade/vip-orders` | ADMIN+ |
 * | `listCoinOrders` | `GET /api/admin/trade/coin-orders` | ADMIN+ |
 * | `getOrderDetail` | `GET /api/admin/trade/orders/:orderNo` | ADMIN+ |
 * | `getTradeStats` | `GET /api/admin/trade/stats` | **仅超管** |
 * | `listVipPlans` / `listCoinPlans` | `GET /vip-plans`、`GET /coin-plans` | ADMIN+ |
 * | `createVipPlan` | `POST /vip-plans` | **仅超管** |
 * | `updateVipPlanStatus` | `PUT /vip-plans/:id/status` | **仅超管** |
 * | `createCoinPlan` | `POST /coin-plans` | **仅超管** |
 * | `updateCoinPlanStatus` | `PUT /coin-plans/:id`（只传 `status`） | **仅超管** |
 *
 * ## ⚠️ 本期**没有编辑**（改价 / 改天数）—— 这是范围，不是遗漏
 *
 * 服务端有 `PUT /vip-plans/:id`（编辑套餐）与 `PUT /coin-plans/:id`
 * （编辑+启停金币档位），仅超管。**需求方 2026-10-14 明确把编辑排除在本期之外**，
 * 所以本文件**不导出** `updateVipPlan` / `updateCoinPlan` ——
 * `tests/unit/trade-plans.test.ts` 有断言守着「导出里没有它们」。
 *
 * 金币档位的启停被刻意收窄成 `updateCoinPlanStatus(id, status)`（而不是
 * 一个能改价格和金币数的通用 update），**就是为了让「顺手把编辑放出来」
 * 在签名层面先被拦一次**。下一期做编辑时，服务端零改动。
 *
 * ## ⚠️ 订单恒为**只读**，套餐**没有删除**
 *
 * 订单是**只读凭证**（`b06` §一）：不退款、不取消、不补单、不改状态。
 * 套餐**只能停用、不能删除**（§5.1，`vip_order.planId` 是外键）——
 * 契约里没有 `DELETE` 路由（`DELETE /vip-plans/:id` → 404 + `10002`，
 * `21302` 因此定义但不可达）。**不要加删除函数。**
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

/** VIP 套餐列表 */
export const listVipPlans = (query: ListPlansQuery) =>
  http.request<PageResult<VipPlanVo>>("get", "/api/admin/trade/vip-plans", {
    params: query
  });

/** 金币档位列表 */
export const listCoinPlans = (query: ListPlansQuery) =>
  http.request<PageResult<CoinPlanVo>>("get", "/api/admin/trade/coin-plans", {
    params: query
  });

// ────────────────────────── 写：新增 / 启停（仅超管）──────────────────────────

/**
 * 新增 VIP 套餐（`POST /vip-plans`）。**仅超管**（权限串 `plan:write`）。
 *
 * 金额单位是**分**；`days <= 0` → `21305`、`priceCents < 0` → `21304`
 * （由服务端 Service 判，不是 `10001`）。
 */
export interface CreateVipPlanPayload {
  /** 1–64 字符，服务端会 trim；超长 → HTTP 400 + `10001` */
  name: string;
  days: number;
  priceCents: number;
  /** 展示位：升序，小的在前。缺省 0 */
  sort?: number;
  /** 初始状态，缺省 `ENABLED`。允许先建停用项、确认后再启用 */
  status?: EnabledStatus;
}

export const createVipPlan = (data: CreateVipPlanPayload) =>
  http.request<ApiResult<VipPlanVo>>("post", "/api/admin/trade/vip-plans", {
    data
  });

/**
 * VIP 套餐**启用 / 停用**。
 *
 * ⚠️⚠️ **必须走这条 `/status` 路由**。写成
 * `PUT /vip-plans/:id` 带 `{status}` 是**静默无效**的：
 * `UpdateVipPlanDto` 没有 `status` 字段，全局 `ValidationPipe` 的
 * `whitelist: true` 会把它剥掉 → Service 用一个全 undefined 的 data
 * 执行 `update` → Prisma 照常成功 → 回 `{code:0}`，**那一行没变**。
 * 症状是「页面弹已停用、刷新还是启用、零报错」。
 */
export const updateVipPlanStatus = (id: number, status: EnabledStatus) =>
  http.request<ApiResult<VipPlanVo>>(
    "put",
    `/api/admin/trade/vip-plans/${id}/status`,
    { data: { status } }
  );

/**
 * 新增金币档位（`POST /coin-plans`）。**仅超管**。
 *
 * ⚠️ `coinAmount` 是**金币个数**（不是分）；`<= 0` 会撞服务端 DTO 的
 * `@Min(1)` → **HTTP 400 + `10001`**（不是 2130x），调用方必须 `.catch`。
 * `bonusCoin` 是赠送，允许 0。
 */
export interface CreateCoinPlanPayload {
  name: string;
  coinAmount: number;
  bonusCoin?: number;
  priceCents: number;
  sort?: number;
  status?: EnabledStatus;
}

export const createCoinPlan = (data: CreateCoinPlanPayload) =>
  http.request<ApiResult<CoinPlanVo>>("post", "/api/admin/trade/coin-plans", {
    data
  });

/**
 * 金币档位**启用 / 停用**。
 *
 * ⚠️ 服务端**没有** `/coin-plans/:id/status`（`b06` §二 只给了 `GET/POST/PUT`），
 * 所以这条路是 `PUT /coin-plans/:id` 带 `{status}`。打到 `/status` 会 404 + `10002`。
 *
 * ⚠️ **签名刻意只有 `(id, status)`** —— 同一条接口在服务端也能改价格 / 金币数，
 * 但**本期不做编辑**，所以这里不给那些字段留入口。改名/改价属于下一期。
 */
export const updateCoinPlanStatus = (id: number, status: EnabledStatus) =>
  http.request<ApiResult<CoinPlanVo>>(
    "put",
    `/api/admin/trade/coin-plans/${id}`,
    { data: { status } }
  );
