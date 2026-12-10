/**
 * 服务端枚举的镜像 —— **逐字抄自 `hg_server/prisma/schema.prisma`**。
 *
 * ⚠️ **改这里之前先去 schema 里核对。** 枚举成员写错不会编译报错
 * （它们只是字符串字面量联合），但会让某个状态永远筛不出来、
 * 或者 `el-tag` 显示成空白。
 *
 * ⚠️ 与服务端**同名的枚举**（如 `AuditStatus`）在 Prisma 里是字符串枚举，
 * JSON 传输后用字符串比较即可，不需要数字↔名称映射。
 */

/** 审核状态：草稿 → 待审核 → 通过/驳回 */
export type AuditStatus = "DRAFT" | "PENDING" | "APPROVED" | "REJECTED";

/** 上下架。与 `auditStatus` **正交** —— 两者组合决定剧能做什么 */
export type ShelfStatus = "ONLINE" | "OFFLINE";

/**
 * 连载状态。
 *
 * ⚠️ 成员是 **`ONGOING` / `FINISHED`**，不是 `SERIALIZING`
 * （schema.prisma:51）。按后者的字面意思猜会得到一个永远筛不中的筛选器。
 */
export type FinishStatus = "ONGOING" | "FINISHED";

/** 切片文件的就绪状态。`READY` 之外的一律不能提交审核 */
export type MediaStatus = "PENDING" | "UPLOADING" | "READY" | "INVALID";

/** 分类 / 标签 / 运营位的启用状态。**`DISABLED` 是软下线，不是删除** */
export type EnabledStatus = "ENABLED" | "DISABLED";

/** 账号状态（B 端账号与 C 端用户共用） */
export type AccountStatus = "ACTIVE" | "DISABLED";

export type AdminRole = "SUPER_ADMIN" | "ADMIN" | "CREATOR";

/** 运营位的位置 */
export type BannerPosition = "SPLASH" | "HOME" | "POPUP";

/**
 * 运营位的跳转类型。
 *
 * ⚠️ 与 `linkValue` 是**一对**，服务端会校验一致性（`20421`）：
 * `NONE` 时 `linkValue` 必须为空、`DRAMA` 时必须指向存在的剧、`URL` 时必须是 http(s)。
 */
export type LinkType = "NONE" | "DRAMA" | "URL";

/**
 * 审核动作。
 *
 * ⚠️ **不是 Prisma 枚举** —— 它是 `POST /audit/review` 的接口层语义，
 * 落库时才映射成 `AuditStatus.APPROVED` / `REJECTED`。**小写**。
 */
export type ReviewAction = "approve" | "reject";

/** 待审队列的口径。`drama` = 按剧聚合（列表页），`episode` = 按集展开 */
export type QueueLevel = "drama" | "episode";

// ══════════════════════ b06-trade（后台交易管理） ══════════════════════

/** 订单状态。三个筛选值之一 */
export type OrderStatus = "CREATED" | "PAID" | "CANCELLED";

/**
 * 支付渠道。
 *
 * ⚠️ MVP **只有 `MOCK` 一个取值**（schema.prisma）—— 支付网关是刻意打桩的。
 * 契约要求「mock 期间务必支持按 `payChannel` 筛选」，是为了接真支付后能
 * 一键排除 mock 订单核对真实收入，所以筛选器要保留，而不是因为只有一个值就删掉。
 */
export type PayChannel = "MOCK";

/** 解锁方式：VIP 权益放行 / 金币解锁 */
export type UnlockType = "VIP" | "COIN";

/** 金币流水类型。`REFUND` 保留未使用（MVP 不支持退款） */
export type CoinLedgerType = "RECHARGE" | "UNLOCK" | "REFUND" | "ADMIN_ADJUST";

// ══════════════════ b07-interaction（后台评论与举报） ══════════════════

/** 评论状态。后台列表**含** `HIDDEN` / `DELETED`（用户端只给 `NORMAL`） */
export type CommentStatus = "NORMAL" | "HIDDEN" | "DELETED";

/**
 * 举报目标类型。
 *
 * ⚠️ 2026-10 起客户端只有 **`COMMENT`（评论行）** 与 **`DRAMA`（剧详情右上角）**
 * 两个入口；`EPISODE` 仍是合法类型（历史数据 / 其它渠道）但**没有客户端入口**。
 * 后台的动作矩阵仍要为 `EPISODE` 留位（`OFFLINE_EPISODE`），不要因为
 * 「没人报单集」就删掉。
 */
export type ReportTargetType = "COMMENT" | "DRAMA" | "EPISODE";

/** 举报状态。`HANDLED` = 已受理并处置；`REJECTED` = 举报不成立 */
export type ReportStatus = "PENDING" | "HANDLED" | "REJECTED";

/** 屏蔽词级别：`REPLACE` 打码、`BLOCK` 直接拦截 */
export type SensitiveWordLevel = "REPLACE" | "BLOCK";

/**
 * 举报处置动作。
 *
 * ⚠️ **不是 Prisma 枚举** —— 它是 `POST /reports/:id/handle` 的接口层语义，
 * 逐字抄自 hg_server 的 `REPORT_ACTIONS`。**可选集合由被举报目标类型决定**：
 *
 * | 目标 | 可选动作 |
 * |---|---|
 * | `COMMENT` | `HIDE_COMMENT` / `DELETE_COMMENT` / `REJECT` |
 * | `DRAMA` | `OFFLINE_DRAMA`（**仅超管**）/ `REJECT` |
 * | `EPISODE` | `OFFLINE_EPISODE` / `REJECT` |
 */
export type ReportAction =
  | "HIDE_COMMENT"
  | "DELETE_COMMENT"
  | "OFFLINE_DRAMA"
  | "OFFLINE_EPISODE"
  | "REJECT";
