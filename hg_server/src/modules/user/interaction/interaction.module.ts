import { Module } from '@nestjs/common';

import { UserInteractionController } from './interaction.controller.js';
import { UserInteractionService } from './interaction.service.js';

/**
 * C 端互动（`c06-interaction`）。
 *
 * 依赖全部来自 `common`（全局模块）：
 * - `PrismaService`（`PrismaModule`，全局）
 * - `SensitiveWordService`（词库在内存里，**不要每条评论查一次库**）
 * - `SysConfigService`（`comment_enabled` / `comment_max_length`）
 * - `CosService`（封面走 `buildSliceSigner`，与 c03/c05 同一口径）
 * - `CommentTransitionService`（**评论状态转移的唯一实现**）
 *
 * 上述服务都由 `@Global` 的 `CommonModule` 导出，所以这里**不需要 imports**；
 * 本模块也**不导出**任何东西 —— `b07-interaction`（后台处置评论）直接注入
 * `CommentTransitionService`（契约 §5.10），**不要注入本模块的 Service**
 * （那会形成 c06 ← b07 的反向依赖），**也不要另写第二份 `transitionComment`**。
 */
@Module({
  controllers: [UserInteractionController],
  providers: [UserInteractionService],
})
export class UserInteractionModule {}
