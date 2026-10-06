import { Module } from '@nestjs/common';

import { UserAccountController } from './account.controller.js';
import { UserAccountService } from './account.service.js';

/**
 * C 端账号资料（`c02-account`）：个人资料 / 设备上报 / 意见反馈。
 *
 * ⚠️ **本模块不导出任何东西给别的模块用**。
 * - `PrismaService` 由全局 `PrismaModule` 提供；
 * - `SensitiveWordService` 由全局 `CommonModule` 提供（昵称过滤与 c06 评论同源）；
 * - 不注入 `UserAuthService`：账号id 来自 `@CurrentUser()`（`UserAuthGuard` 已回查过用户），
 *   本模块不需要认证逻辑；
 * - 不注入 `TradeService` / 交互类 Service：跨模块的**读**直接查表（契约 §四的
 *   「不要变成依赖枢纽」），跨模块**写**本模块没有。
 *
 * 注册在 `src/app.module.ts`（Lead 的写域）。
 */
@Module({
  controllers: [UserAccountController],
  providers: [UserAccountService],
})
export class UserAccountModule {}
