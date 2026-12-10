import { http } from "@/utils/http";
import type { ApiResult, PageQuery, PageResult } from "./types";
import type {
  AccountStatus,
  CoinLedgerType,
  OrderStatus,
  PayChannel,
  UnlockType
} from "./enums";

/**
 * C 端用户管理（`b05-user`）—— 后台 6 条路由。
 *
 * 事实来源：`hg_server/docs/b05-user.md`（§二 接口清单与响应形状）、
 * 实现：`hg_server/src/modules/admin/user/`。本文件的类型是**逐字对着 Service 的 VO 抄的**。
 *
 * 前缀 `/api/admin/user`（带 `/api` = 已迁到 hg_server，走 Vite 代理）。
 *
 * ## ⚠️ 与同菜单下的 `/account/creators`、`/account/admins` 是**两张表**
 *
 * 那两个管 `admin_user`（能进后台的账号），本文件管 C 端 `user`（App 注册用户）。
 * 接口、错误码段（`21200-21299` vs `20300-20399`）、权限串（`user:manage`
 * vs `account:manage`）全都不一样。**不要把 `AccountVo` 拿过来复用。**
 *
 * ## 枚举一律引用 `api/enums.ts`
 *
 * `AccountStatus` / `OrderStatus` / `PayChannel` / `UnlockType` / `CoinLedgerType`
 * 的镜像都已在那里，本文件只 import。
 *
 * ## 错误码（`21200-21299`，文案直接用服务端的 `message`）
 *
 * | 码 | 含义 | 页面应对 |
 * |---|---|---|
 * | `21202` | 用户不存在 | 提示 + **刷新列表**（数据可能已被他人改动） |
 * | `21206` | 密码强度不足（重置密码） | 落到**密码字段**上，不要只弹 toast |
 * | `21207` | 该用户已被封禁（重置密码） | 提示 + 刷新列表（先解封再重置） |
 * | `21201` / `21203` / `21204` / `21205` | 补偿相关 | **阶段 2 才实现**，本文件没有对应接口 |
 * | `10001` | 参数不合法（如 `isVip=abc`） | `data` 是字段级明细；正常 UI 走不到 |
 * | `20102` | 非超管 | 整页无权限（路由守卫已先挡到 403） |
 *
 * ## ⚠️ 写接口只有两条，能力范围就是这两条
 *
 * `updateUserStatus`（封禁/解封）与 `resetUserPassword`（重置密码）。
 * 本模块**不做**新建用户、删除用户、改昵称、批量封禁（`b05` §一 / §八），
 * 也不做**查看密码 / 找回密码**（库里只有 bcrypt 哈希，不可还原）。
 * 补偿两条（`/coin`、`/vip`）是阶段 2，**不要在这里先补出来** ——
 * 服务端没有这两条路由，加了就是「点了必 404」。
 */

// ══════════════════════ 列表 ══════════════════════

/**
 * 列表行。
 *
 * ⚠️ **只有 9 个字段**（服务端是显式 `select` 白名单）。
 * 详情多出来的字段（`avatar` / `inviteCode` / 各种计数）**列表里没有**，
 * 别在表格里直接用 —— 那是 `undefined`，渲染成空白且不报错。
 */
export interface AdminUserVo {
  id: number;
  username: string;
  nickname: string;
  /**
   * ⚠️ 服务端按 `vipExpireAt > now` **算**出来的，数据库里没有这一列（`b05` §5.6）。
   * **不要**在前端用 `!!row.vipExpireAt` 自己推 —— 「开通过但已过期」的用户
   * `vipExpireAt` 非空但 `isVip === false`，自己推会把徽标显示反。
   */
  isVip: boolean;
  /** `null` = 从未开通 */
  vipExpireAt: string | null;
  /** 金币数，**不是钱**（不要加 ¥ 单位） */
  coinBalance: number;
  status: AccountStatus;
  createdAt: string;
  lastLoginAt: string | null;
}

/** 详情 = 列表 9 字段 + 账号补充 + 聚合计数（`b05` §5.7） */
export interface AdminUserDetailVo extends AdminUserVo {
  avatar: string | null;
  /** 自己的邀请码（拉新归因） */
  inviteCode: string | null;
  /** 邀请人 userId */
  invitedBy: number | null;
  /** 累计充值金币（**不是钱**） */
  totalRecharged: number;
  /** 累计消耗金币 */
  totalConsumed: number;
  /** VIP 单 + 金币单**之和** */
  orderCount: number;
  favoriteCount: number;
  historyCount: number;
  unlockCount: number;
}

export interface ListUsersQuery extends PageQuery {
  /** 对 `username` 或 `nickname` 模糊匹配 */
  keyword?: string;
  status?: AccountStatus;
  /**
   * 是否会员。
   *
   * ⚠️ **三态**：`true` = 未过期会员；`false` = 「从未开通」**与**「已过期」；
   * `undefined` = 不筛。清空筛选项时必须传 `undefined`（`pruneEmpty` 会剥掉），
   * **不要**传空串 —— 虽然服务端把空串当「未选择」，但传 `false` 和传空串
   * 是两件不同的事，界面上要分清楚。
   *
   * ⚠️ `false` **不会**被 `pruneEmpty` 丢掉（它的判据是「`undefined` / `null` / `""`」，
   * 不是 falsy）—— 这一点很关键，丢了就变成「筛非会员 = 返回全量」。
   */
  isVip?: boolean;
}

// ══════════════════════ 订单 / 解锁 / 流水 ══════════════════════

/**
 * 订单行。**VIP 单与金币单合并**返回，靠 `orderType` 判别。
 *
 * ⚠️ **类型专属字段不适用的显式 `null`**（不是省略）：
 * `days` / `startAt` / `endAt` 只对 `VIP` 有意义，`coinAmount` 只对 `COIN` 有意义。
 * 渲染时必须先判 `orderType`，否则金币单那行会显示 `days: null`。
 */
export interface AdminUserOrderVo {
  orderNo: string;
  orderType: "VIP" | "COIN";
  planId: number;
  planName: string;
  /** **分**，用 `fmtYuan()` 展示 */
  amountCents: number;
  status: OrderStatus;
  payChannel: PayChannel;
  paidAt: string | null;
  createdAt: string;
  /** VIP 专属：下单时的天数**快照** */
  days: number | null;
  startAt: string | null;
  endAt: string | null;
  /** COIN 专属：实际到账金币（含赠送） */
  coinAmount: number | null;
}

/** 解锁记录行 */
export interface AdminUserUnlockVo {
  id: number;
  dramaId: number;
  /** 服务端 join 带出，不是前端拿 dramaId 再查 */
  dramaTitle: string;
  episodeId: number;
  epNo: number;
  unlockType: UnlockType;
  /** 解锁时的金币花费**快照**（改价后不变） */
  coinCost: number;
  createdAt: string;
}

/** 金币流水行。**金币变动的唯一真相** —— 查「为什么少了 100 金币」来这里 */
export interface AdminUserLedgerVo {
  id: number;
  /** 正数入账，负数出账 */
  change: number;
  balanceAfter: number;
  type: CoinLedgerType;
  refType: string | null;
  refId: number | null;
  /** 补偿理由 —— **用户在自己的金币明细里看得到** */
  remark: string | null;
  createdAt: string;
}

// ══════════════════════ 请求 ══════════════════════

/**
 * 用户列表。
 *
 * ⚠️ 服务端按 `id DESC` 排序（走主键，`b05` §5.5），**不接受排序参数**。
 * 表格列上不要加 `sortable` —— `sortable="custom"` 不写 `@sort-change`
 * 就是个点了没反应的假按钮。
 */
export const listUsers = (query: ListUsersQuery) =>
  http.request<PageResult<AdminUserVo>>("get", "/api/admin/user/users", {
    params: query
  });

/** 用户详情（聚合计数）。用户不存在 → `21202` */
export const getUserDetail = (id: number) =>
  http.request<ApiResult<AdminUserDetailVo>>(
    "get",
    `/api/admin/user/users/${id}`
  );

/**
 * 封禁 / 解封。
 *
 * ⚠️ **幂等**：重复封禁 / 重复解封都返回 `{ ok: true }`，不翻转、不报错。
 * 所以调用方**不需要**防重复提交的额外逻辑，但也**不要**乐观更新
 * `status` —— 以服务端为准重拉。
 *
 * ⚠️ 服务端**不动任何关联数据**（订单 / 解锁 / 流水全部保留），
 * 也不存在「踢下线」（无状态 JWT，靠每次请求回查 `status` 生效）。
 */
export const updateUserStatus = (id: number, status: AccountStatus) =>
  http.request<ApiResult<{ ok: boolean }>>(
    "put",
    `/api/admin/user/users/${id}/status`,
    { data: { status } }
  );

/**
 * 重置密码（`b05` §5.11）—— **新密码由超管自己指定**。
 *
 * ⚠️ **服务端不回显、也存不了明文**：`.catch` 里不要试图读 `res.data.password`
 * （是 `{ ok: true }`）。界面必须提示操作者「请记下并转告用户」。
 *
 * ⚠️ **重置不等于止损**：无状态 JWT 无法主动失效，该用户已签发的 token
 * 仍然可用（C 端 7 天有效、可续签到首次登录起 30 天）。账号疑似被盗要
 * **封禁**，不是重置密码 —— 弹窗文案必须说出来（`b05` §5.11）。
 *
 * 失败码：`21202` 用户不存在 / `21206` 密码强度不足（落到密码字段）/
 * `21207` 该用户已被封禁（要先解封）。
 */
export const resetUserPassword = (id: number, password: string) =>
  http.request<ApiResult<{ ok: boolean }>>(
    "put",
    `/api/admin/user/users/${id}/password`,
    { data: { password } }
  );

/**
 * 该用户的订单（VIP + 金币**合并分页**）。
 *
 * ⚠️ 合并分页由服务端做（每张表取前 `skip+take` 条再归并切片），
 * 前端**不要再拿两个接口自己拼** —— 那会翻页重复/漏行。
 */
export const listUserOrders = (id: number, query: PageQuery) =>
  http.request<PageResult<AdminUserOrderVo>>(
    "get",
    `/api/admin/user/users/${id}/orders`,
    { params: query }
  );

/**
 * 该用户的解锁记录。
 *
 * ⚠️ **VIP 观看不写 `episode_unlock`**（`schema.prisma` 的设计约定），
 * 所以「会员用户这里为空」是**正常的** —— 空态文案不要写成
 * 「该用户没有观看记录」。
 */
export const listUserUnlocks = (id: number, query: PageQuery) =>
  http.request<PageResult<AdminUserUnlockVo>>(
    "get",
    `/api/admin/user/users/${id}/unlocks`,
    { params: query }
  );

/** 该用户的金币流水 */
export const listUserLedger = (id: number, query: PageQuery) =>
  http.request<PageResult<AdminUserLedgerVo>>(
    "get",
    `/api/admin/user/users/${id}/ledger`,
    { params: query }
  );
