import { Module } from '@nestjs/common';

import { UserTradeController } from './trade.controller.js';
import { UserTradeService } from './trade.service.js';

/**
 * 交易与钱包（`c07-trade`）。
 *
 * ⚠️ **本模块不导出任何东西给别的模块用。**
 * - 与 `c05-play` 之间**没有代码依赖**：解锁通过写 `episode_unlock` 表生效，
 *   c05 每次请求都查那张表，所以「解锁后闸门立刻放行」是**数据层衔接**，
 *   不是模块调用；
 * - 播放判定（`canPlay`）走共享纯函数 `common/access/can-play.ts`。
 *
 * 也不需要 `JwtModule`：本模块**不签发令牌**（唯一需要它的是 c05 的播放凭证）。
 * `PrismaService` 由全局 `PrismaModule` 提供。
 */
@Module({
  controllers: [UserTradeController],
  providers: [UserTradeService],
})
export class UserTradeModule {}
