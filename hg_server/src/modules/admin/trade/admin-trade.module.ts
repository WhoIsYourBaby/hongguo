import { Module } from '@nestjs/common';

import { AdminTradeOrderController } from './admin-trade-order.controller.js';
import { AdminTradeOrderService } from './admin-trade-order.service.js';
import { AdminTradePlanController } from './admin-trade-plan.controller.js';
import { AdminTradePlanService } from './admin-trade-plan.service.js';

/**
 * 交易与套餐（`b06-trade`）—— **骨架由 Lead 落位**，实现见 `docs/b06-trade.md`。
 *
 * ⚠️ **路径与类名是实现契约，不要改**：`src/app.module.ts` 已按
 *    `./modules/admin/trade/admin-trade.module.js` + `AdminTradeModule` 注册
 *    （模块注册是 Lead 独占项）。owner 只需在本文件里补
 *    `imports` / `controllers` / `providers`。
 *
 * ⚠️ 目录里的**其余文件由本模块 owner 自建**（controller / service / dto）。
 *    依赖是单向的：只允许 `b06 → b01`，不要反向 import 其它业务模块。
 *
 * ---
 *
 * ## 两个控制器、两个 Service，按「写不写」切分
 *
 * | 控制器 | 路由 | 角色 | 是否写库 |
 * |---|---|---|---|
 * | `AdminTradeOrderController` | `/vip-orders`、`/coin-orders`、`/orders/:orderNo`、`/stats` | `SUPER_ADMIN` + `ADMIN` | **完全只读** |
 * | `AdminTradePlanController` | `GET /vip-plans`、`GET /coin-plans` | `SUPER_ADMIN` + `ADMIN` | 只读 |
 * | 同上 | 5 条套餐写操作（POST / PUT） | 仅 `SUPER_ADMIN` | 套餐配置读写 |
 *
 * 两个控制器共用一个前缀 `admin/trade` 但路径段不重叠 ——
 * 「订单只读」与「套餐可写」是两条权限边界，放在同一个类里会让
 * 类级 `@RequireRole` 无法表达（订单是 ADMIN+、套餐写是仅超管）。
 * 套餐控制器内部再按**读写**分：读 `ADMIN+`、写仅超管
 * （Lead 2026-10-09 裁定，依据见 `admin-trade-plan.controller.ts` 的文件头）。
 *
 * ## 依赖
 *
 * - `PrismaService` 由 `@Global` 的模块提供，无需在此 import
 * - 鉴权由全局 `AdminAuthGuard` + `RolesGuard` 承担，本模块不 import `b01`
 *   （`s00-common` 的守卫是全局注册的，b06 → b01 的依赖是**语义**上的：
 *   本模块的角色要求与 `b01` 的 `permissions.ts` 对齐）
 */
@Module({
  controllers: [AdminTradeOrderController, AdminTradePlanController],
  providers: [AdminTradeOrderService, AdminTradePlanService],
})
export class AdminTradeModule {}
