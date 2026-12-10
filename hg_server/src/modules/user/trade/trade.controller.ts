import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import { CurrentUser } from '../../../common/decorators/auth.decorators.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import {
  CreateOrderDto,
  ListCoinLedgerDto,
  ListOrdersDto,
  UnlockEpisodeDto,
} from './dto/trade.dto.js';
import {
  UserTradeService,
  type CoinAccountVo,
  type CoinLedgerVo,
  type CoinOrderCreatedVo,
  type CoinPlanVo,
  type MockPayVo,
  type OrderVo,
  type UnlockVo,
  type VipOrderCreatedVo,
  type VipPlanVo,
} from './trade.service.js';

/**
 * C 端交易与钱包（`c07-trade`）。前缀 `/api/user/trade`。
 *
 * **9 个接口全部需要登录** —— 这里没有 `@Public()` / `@OptionalAuth()`：
 * 钱包、订单、解锁都是本人数据，`UserAuthGuard` 缺 token 直接 `20003`。
 *
 * 分页是**页码型** `{list,total,page,pageSize}`（**无 totalPages**）。
 * 控制器只做参数透传，业务判定全在 `UserTradeService`。
 */
@Controller('user/trade')
export class UserTradeController {
  constructor(private readonly trade: UserTradeService) {}

  // ────────────────────────── 商品 ──────────────────────────

  /** VIP 套餐列表（只返回启用的） */
  @Get('vip-plans')
  vipPlans(): Promise<VipPlanVo[]> {
    return this.trade.listVipPlans();
  }

  /** 金币充值档位（只返回启用的） */
  @Get('coin-plans')
  coinPlans(): Promise<CoinPlanVo[]> {
    return this.trade.listCoinPlans();
  }

  // ────────────────────────── 订单 ──────────────────────────

  /** 创建 VIP 订单 → `CREATED`（不动钱、不动会员） */
  @Post('vip-orders')
  @HttpCode(200)
  createVipOrder(
    @CurrentUser() user: CurrentUserEntity | null,
    @Body() dto: CreateOrderDto,
  ): Promise<VipOrderCreatedVo> {
    return this.trade.createVipOrder(this.requireUserId(user), dto);
  }

  /** 创建金币订单 → `CREATED`（不动余额） */
  @Post('coin-orders')
  @HttpCode(200)
  createCoinOrder(
    @CurrentUser() user: CurrentUserEntity | null,
    @Body() dto: CreateOrderDto,
  ): Promise<CoinOrderCreatedVo> {
    return this.trade.createCoinOrder(this.requireUserId(user), dto);
  }

  /**
   * 【mock】支付成功 → 发货。
   *
   * ⚠️ **幂等**：同一订单连点多次只发货一次，第二次仍返回成功（不是 `21007`）。
   */
  @Post('orders/:orderNo/mock-pay')
  @HttpCode(200)
  mockPay(
    @CurrentUser() user: CurrentUserEntity | null,
    @Param('orderNo') orderNo: string,
  ): Promise<MockPayVo> {
    return this.trade.mockPay(this.requireUserId(user), orderNo);
  }

  /** 我的订单（`?type=VIP|COIN&page&pageSize`；缺省两类混排） */
  @Get('orders')
  orders(
    @CurrentUser() user: CurrentUserEntity | null,
    @Query() query: ListOrdersDto,
  ): Promise<PageResult<OrderVo>> {
    return this.trade.listOrders(this.requireUserId(user), query);
  }

  // ────────────────────────── 钱包 ──────────────────────────

  /** 金币余额（单个对象，无参数） */
  @Get('coin-account')
  coinAccount(
    @CurrentUser() user: CurrentUserEntity | null,
  ): Promise<CoinAccountVo> {
    return this.trade.getCoinAccount(this.requireUserId(user));
  }

  /** 金币流水（`?type=&page&pageSize`；`type` 逐字来自 `CoinLedgerType`） */
  @Get('coin-ledger')
  coinLedger(
    @CurrentUser() user: CurrentUserEntity | null,
    @Query() query: ListCoinLedgerDto,
  ): Promise<PageResult<CoinLedgerVo>> {
    return this.trade.listCoinLedger(this.requireUserId(user), query);
  }

  /** 用金币解锁单集（**价格由服务端定**，请求体只有 `episodeId`） */
  @Post('unlock')
  @HttpCode(200)
  unlock(
    @CurrentUser() user: CurrentUserEntity | null,
    @Body() dto: UnlockEpisodeDto,
  ): Promise<UnlockVo> {
    return this.trade.unlock(this.requireUserId(user), dto);
  }

  /** 需登录接口的兜底（正常路径上守卫已拦掉匿名；失败关闭，码与守卫一致） */
  private requireUserId(user: CurrentUserEntity | null): number {
    if (!user) throw new BizException(EC.UNAUTHORIZED);
    return user.id;
  }
}
