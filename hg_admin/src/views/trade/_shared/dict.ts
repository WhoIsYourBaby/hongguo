import type { DictItem } from "@/views/content/_shared/dict";
import type { OrderStatus, PayChannel } from "@/api/enums";
import type { OrderType } from "@/api/trade";

/**
 * 交易模块的状态字典（枚举值 → 文案 + 标签颜色）。
 *
 * ⚠️ 用 `Record<枚举, DictItem>` 而**不是** `Partial<Record<…>>` —— 枚举加了
 * 新成员时漏一个 TS 直接报错，而不是渲染出一个没有颜色的空标签。
 *
 * ⚠️ 这里只放**交易独有的**那三个：订单状态 / 支付渠道 / 订单类型。
 * 套餐的启用状态用的是既有 `content/_shared/StatusTag.vue` 的 `kind="enabled"`
 * （`ENABLED_STATUS`），不在这里再抄一份 —— 同一状态两套文案早晚会不一致。
 *
 * ⚠️ `toOptions` / `dictOf` 也不在这里重定义：它们与「哪些状态」无关，
 * 直接从 `@/views/content/_shared/dict` 引（`audit/logs` 就是这么做的）。
 */

/** 订单状态：`CREATED` → 待支付；`PAID` → 已支付；`CANCELLED` → 已取消 */
export const ORDER_STATUS: Record<OrderStatus, DictItem> = {
  CREATED: { label: "待支付", type: "warning" },
  PAID: { label: "已支付", type: "success" },
  CANCELLED: { label: "已取消", type: "info" }
};

/**
 * 支付渠道。
 *
 * ⚠️ MVP **只有 `MOCK`**（`schema.prisma`）—— 支付网关是刻意打桩的。
 * 只有一个成员也要走字典 + 下拉：接真支付后加一个成员就行，
 * 而「筛选器」本身是契约要求的（`b06` §5.3）。
 */
export const PAY_CHANNEL: Record<PayChannel, DictItem> = {
  MOCK: { label: "模拟支付", type: "info" }
};

/** 订单类型。`GET /orders/:orderNo` 的判别字段 */
export const ORDER_TYPE: Record<OrderType, DictItem> = {
  VIP: { label: "VIP 会员", type: "primary" },
  COIN: { label: "金币充值", type: "warning" }
};
