import { Module } from '@nestjs/common';

import { AdminUserController } from './admin-user.controller.js';
import { AdminUserService } from './admin-user.service.js';

/**
 * C 端用户管理（`b05-user`）—— 7 条路由，5 只读 + 2 写（封禁/解封、重置密码）。
 *
 * ## 为什么单开一个模块，而不是并进 `b02-account`
 *
 * | | `b02-account` | `b05-user` |
 * |---|---|---|
 * | 表 | `admin_user`（能进后台的账号） | `user`（App 端注册用户） |
 * | 前缀 | `/api/admin/account` | `/api/admin/user` |
 * | 权限串 | `account:manage` | `user:manage` |
 * | 能做什么 | 增删改查、重置密码（**发号**） | 查询、封禁、重置密码（**处置**） |
 * | 错误码段 | `20300-20399` | `21200-21299` |
 *
 * 三处都不同，**尤其受众语义**：`b02` 管的是「谁能进后台」，
 * 一旦并进去，一个「封禁 App 用户」的接口就会和「禁用管理员」共享
 * 同一个控制器的类级 `@RequireRole` —— 将来想给其中一个放宽，
 * 另一个会跟着开。两者必须分开。
 *
 * ## 依赖
 *
 * - `PrismaService` 由 `@Global` 的模块提供，无需在此 import
 * - 鉴权由全局 `AdminAuthGuard` + `RolesGuard` 承担，本模块不 import `b01`
 * - **不注入 `TradeService` / `InteractionService`** —— 详情的聚合计数
 *   直接查数据层（`b05` §5.7 的硬约束，避免依赖枢纽）
 */
@Module({
  controllers: [AdminUserController],
  providers: [AdminUserService],
})
export class AdminUserModule {}
