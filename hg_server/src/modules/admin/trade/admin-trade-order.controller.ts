import { Controller, Get, Param, Query } from '@nestjs/common';

import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminTradeOrderService,
  type CoinOrderVo,
  type TradeOrderDetailVo,
  type TradeStatsVo,
  type VipOrderVo,
} from './admin-trade-order.service.js';
import { ListTradeOrdersDto, TradeStatsQueryDto } from './dto/trade.dto.js';

/**
 * 订单查询。前缀 `/api/admin/trade`（`docs/b06-trade.md` §二）。
 *
 * ⚠️ **`@RequireRole` 挂在类上，但 `/stats` 是例外（逐方法收紧到仅超管）**。
 * `RolesGuard` 是 **fail-open** 的（没有元数据就放行），逐方法标注意味着
 * 「每个接口都记得加」；漏一个，`CREATOR` 就能读全站订单。
 * 类级装饰器让「**订单明细**只读 = SUPER_ADMIN + ADMIN」由结构保证。
 *
 * 而 `GET /stats`（收入概览）在 2026-10-13 被**单独收紧为仅超管**：
 * 产品裁定「ADMIN 不看资金聚合」（`PERM.STATS_REVENUE`，见
 * `permissions.ts` 的注释）。`RolesGuard` 取的是
 * `getAllAndOverride([handler, class])` —— **方法级元数据覆盖类级**，
 * 所以这一条方法级声明就是有效的收紧，不是装饰。
 *
 * ⚠️ **边界是「挡聚合、不挡明细」**：三条订单接口仍对 ADMIN 开放
 * （客诉要按订单号/金额逐单核）。残余风险与为何不连明细一起收回，
 * 见 `permissions.ts` 里 `STATS_REVENUE` 的注释。
 *
 * ⚠️ **本控制器里没有、也不应该有 `POST` / `PUT` / `DELETE`** ——
 * 订单是**只读凭证**（§一）：不退款、不取消、不补单、不改状态。
 * 订单状态机只存在于 C 端 `c07-trade`，后台没有任何写入口。
 *
 * `@Controller('admin/trade')` 与套餐控制器**同前缀不同路径段**：
 * 订单是 `/vip-orders`、`/coin-orders`、`/orders/:orderNo`、`/stats`，
 * 套餐是 `/vip-plans*`、`/coin-plans*`，两者不重叠。
 */
@RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
@Controller('admin/trade')
export class AdminTradeOrderController {
  constructor(private readonly orders: AdminTradeOrderService) {}

  /** VIP 订单列表。筛选维度见 `ListTradeOrdersDto`（§5.3） */
  @Get('vip-orders')
  listVipOrders(
    @Query() query: ListTradeOrdersDto,
  ): Promise<PageResult<VipOrderVo>> {
    return this.orders.listVipOrders(query);
  }

  /** 金币订单列表。筛选维度与 VIP 完全一致（同一份 DTO） */
  @Get('coin-orders')
  listCoinOrders(
    @Query() query: ListTradeOrdersDto,
  ): Promise<PageResult<CoinOrderVo>> {
    return this.orders.listCoinOrders(query);
  }

  /**
   * 订单详情。**按订单号查**，同时服务 VIP 与金币两类订单
   * （前缀 `V` / `C` 决定查哪张表）。
   *
   * ⚠️ `orderNo` **不加 `ParseIntPipe`** —— 它是 `VARCHAR(64)` 的字符串
   * （`V20260928153012A1B2`），不是自增 id。这里也不用 DTO 包一层：
   * 一个路径参数没有可校验的形态，「查不到」就是 `21303`。
   */
  @Get('orders/:orderNo')
  getOrder(@Param('orderNo') orderNo: string): Promise<TradeOrderDetailVo> {
    return this.orders.getOrderDetail(orderNo);
  }

  /**
   * 收入概览。**订单按 `paidAt`、金币消耗按 `coin_ledger`**（§5.4）
   *
   * ⚠️ **仅 `SUPER_ADMIN`**（2026-10-13 收紧）：这是**资金聚合**，
   * 权限串 `stats:revenue`。方法级 `@RequireRole` 覆盖类级的
   * `SUPER_ADMIN + ADMIN`，`ADMIN` 访问会拿到 `20102`。
   */
  @RequireRole(AdminRole.SUPER_ADMIN)
  @Get('stats')
  getStats(@Query() query: TradeStatsQueryDto): Promise<TradeStatsVo> {
    return this.orders.getStats(query);
  }
}
