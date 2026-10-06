import { Module } from '@nestjs/common';

import { UserInteractionController } from './interaction.controller.js';
import { UserInteractionService } from './interaction.service.js';

/**
 * C 端互动（`c06-interaction`）。
 *
 * 依赖：
 * - `PrismaService`（`PrismaModule`，`@Global`）
 * - `SensitiveWordService`（词库在内存里，**不要每条评论查一次库**）
 * - `SysConfigService`（`comment_enabled` / `comment_max_length`）
 * - `CosService`（封面走 `buildSliceSigner`，与 c03/c05 同一口径）
 * - `CommentTransitionService` —— **评论状态转移的唯一实现**，在
 *   `src/common/comment/` 里（契约 §5.10：与 `b07-interaction` 共用，
 *   防止两处 delta 计算漂移）
 *   → 这五个都由 `@Global` 的 `CommonModule` 导出，**不需要 imports**。
 *
 * ⚠️ `CommentTransitionService` **由 `CommonModule` 统一 provide/export**
 *    （Lead 已把它加进那份清单）。所以这里**不要**再写进 `providers` ——
 *    写了也能跑（无状态服务、局部 provider 会遮蔽全局），但会出现
 *    「同一个服务两个实例」，且下一个人会分不清该以哪份为准。
 *    这也是为什么本文件**没有** import 它。
 *
 * ⚠️ 本模块**不导出**任何东西：`b07-interaction`（后台处置评论）直接注入
 *    `CommentTransitionService`（全局可得），**不要注入本模块的 Service**
 *    （那会形成 c06 ← b07 的反向依赖），**也不要另写第二份 `transitionComment`**。
 */
@Module({
  controllers: [UserInteractionController],
  providers: [UserInteractionService],
})
export class UserInteractionModule {}
