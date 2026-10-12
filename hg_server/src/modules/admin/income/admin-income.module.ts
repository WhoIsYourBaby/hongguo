import { Module } from '@nestjs/common';

import { AdminIncomeController } from './admin-income.controller.js';
import { AdminIncomeService } from './admin-income.service.js';

/**
 * 创作者收入（`b09-creator-income`）—— **完全只读**，两条路由。
 *
 * | 路由 | 作用 | 角色 |
 * |---|---|---|
 * | `GET /api/admin/income/overview` | 收入概览（区间 + 累计） | `CREATOR` / `ADMIN` / `SUPER_ADMIN` |
 * | `GET /api/admin/income/dramas` | 按剧收入明细（分页） | 同上 |
 *
 * ## 为什么单开一个模块，而不是并进 `b06-trade`
 *
 * | | `b06-trade` | `b09-income` |
 * |---|---|---|
 * | 钱从哪来 | **实收**：`vip_order` / `coin_order` 的 `amount_cents` | **解锁消耗**：`episode_unlock.coin_cost` 按金币单价折算 |
 * | 归属 | **平台级**，没有剧/创作者维度 | **按剧归属到创作者**（`drama.creatorId`） |
 * | 受众 | 仅 `SUPER_ADMIN` + `ADMIN` | **含 `CREATOR`**（只看自己） |
 *
 * 三处都不同，尤其是**受众**：`b06` 是类级 `ADMIN+`，一旦并进去，创作者
 * 要么进不去、要么就得放宽整个订单模块 —— 后者等于把全站流水交出去。
 *
 * ## 依赖
 *
 * - `PrismaService` 由 `@Global` 的模块提供，无需在此 import
 * - `SysConfigService` 同理由 `common` 提供（读 `coin_per_yuan` 折算单价）
 * - 鉴权由全局 `AdminAuthGuard` + `RolesGuard` 承担，本模块不 import `b01`
 */
@Module({
  controllers: [AdminIncomeController],
  providers: [AdminIncomeService],
})
export class AdminIncomeModule {}
