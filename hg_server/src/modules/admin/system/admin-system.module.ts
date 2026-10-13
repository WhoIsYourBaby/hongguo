import { Module } from '@nestjs/common';

import { AdminSystemController } from './admin-system.controller.js';
import { AdminSystemService } from './admin-system.service.js';

/**
 * 系统与看板（`b08-system`）—— 7 条路由：3 条配置 / 日志（仅超管）
 * + 3 条看板（三角色，范围由 Service 收敛）+ 1 条重算（仅超管）。
 *
 * ## 为什么单开一个模块，而不是并进 `b02-account` 或 `b03-content`
 *
 * | 功能 | 归属理由 |
 * |---|---|
 * | 系统配置 / 操作日志 / 计数重算 | 跨模块的**平台级**能力，不属于任何业务域 |
 * | 数据看板 | 要读**全部**业务表（用户 / 内容 / 交易 / 互动）的汇总量 |
 * | 热搜词维护 | **MVP 不做**（2026-10-13 裁定）。`search_hot_word` 由 `pnpm seed` 播种 |
 *
 * 后台账号管理在 `b02-account`（管谁能进后台），运营位 Banner 在 `b03-content`
 * （与内容运营同类）—— 这两块**刻意不放进本模块**，见 `b08-system.md` §一。
 *
 * ## 依赖
 *
 * - `PrismaService` 由 `@Global` 的 `PrismaModule` 提供
 * - `SysConfigService` 由 `@Global` 的 `CommonModule` 提供（读缓存 + 写后失效）
 * - 鉴权由全局 `AdminAuthGuard` + `RolesGuard` 承担，本模块不 import `b01`
 * - **不注入任何业务 Service**：看板只读业务表（本模块文档第四节：
 *   「各业务表（只读统计，直接用 `PrismaService`）」）—— 依赖枢纽会让
 *   一个统计模块把内容 / 交易 / 互动全串起来
 */
@Module({
  controllers: [AdminSystemController],
  providers: [AdminSystemService],
})
export class AdminSystemModule {}
