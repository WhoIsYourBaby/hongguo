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
 * ⚠️ **`@RequireRole` 挂在类上，不是逐方法挂。**
 * `RolesGuard` 是 **fail-open** 的（没有元数据就放行），逐方法标注意味着
 * 「4 个接口每个都记得加」；漏一个，`CREATOR` 就能读全站订单。
 * 类级装饰器让「订单只读 = SUPER_ADMIN + ADMIN」由结构保证。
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

  /** 收入概览。**订单按 `paidAt`、金币消耗按 `coin_ledger`**（§5.4） */
  @Get('stats')
  getStats(@Query() query: TradeStatsQueryDto): Promise<TradeStatsVo> {
    return this.orders.getStats(query);
  }
}
