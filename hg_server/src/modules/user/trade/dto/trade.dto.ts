import { IsEnum, IsInt, IsOptional, Min } from 'class-validator';

import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import {
  CoinLedgerType,
  type OrderStatus,
} from '../../../../generated/prisma/enums.js';

/**
 * c07-trade 的请求体 / 查询参数。
 *
 * ⚠️ **业务判定一律不写进 DTO**（同 `b03` / `b05` / `c05`）：
 * 「套餐不存在」（`21008`）、「余额不足」（`21001`）、「已解锁」（`21002`）、
 * 「剧集下架」（`21005`）全部由 Service 判并抛 —— 写进 DTO 会被
 * `ValidationPipe` 拦成通用的 `10001`（HTTP 400），客户端拿不到具体原因。
 *
 * ⚠️ **价格绝不在这里**：`unlock` 只收 `episodeId`，价格一律取服务端的
 * `drama.episodePriceCoin`（`c07-trade` 5.5）。
 */

/** 订单类型（**接口层语义**，不是 Prisma 枚举）；缺省 = 两类混排 */
export enum OrderType {
  VIP = 'VIP',
  COIN = 'COIN',
}

/** 创建订单：只收套餐 id，**金额与天数由服务端从套餐快照**（5.6） */
export class CreateOrderDto {
  @IsInt({ message: 'planId 必须是整数' })
  @Min(1, { message: 'planId 必须为正整数' })
  planId!: number;
}

/** 用金币解锁单集 —— ⚠️ **只有 episodeId，没有价格** */
export class UnlockEpisodeDto {
  @IsInt({ message: 'episodeId 必须是整数' })
  @Min(1, { message: 'episodeId 必须为正整数' })
  episodeId!: number;
}

/** 我的订单列表：`?type=VIP|COIN&page&pageSize`（页码型分页） */
export class ListOrdersDto extends PageQueryDto {
  /** 缺省 = 两类混排（统一按 `createdAt DESC`） */
  @IsOptional()
  @IsEnum(OrderType, { message: 'type 只能是 VIP 或 COIN' })
  type?: OrderType;
}

/** 金币流水：`?type=&page&pageSize`，取值**逐字来自 `CoinLedgerType`** */
export class ListCoinLedgerDto extends PageQueryDto {
  @IsOptional()
  @IsEnum(CoinLedgerType, { message: 'type 取值非法' })
  type?: CoinLedgerType;
}

/** 订单状态（响应里用；与 Prisma 枚举同字面量） */
export type { OrderStatus };
