import { Module } from '@nestjs/common';

import { AdminContentModule } from '../content/admin-content.module.js';
import { AdminInteractionController } from './admin-interaction.controller.js';
import { AdminInteractionService } from './admin-interaction.service.js';

/**
 * 评论与举报（`b07-interaction`）—— **骨架由 Lead 落位**，实现见 `docs/b07-interaction.md`。
 *
 * ⚠️ **路径与类名是实现契约，不要改**：`src/app.module.ts` 已按
 *    `./modules/admin/interaction/admin-interaction.module.js` + `AdminInteractionModule`
 *    注册（模块注册是 Lead 独占项）。owner 只需在本文件里补
 *    `imports` / `controllers` / `providers`。
 *
 * ⚠️ 目录里的**其余文件由本模块 owner 自建**（controller / service / dto）。
 *    敏感词过滤要与 `c06-interaction` **共用同一份缓存**（见 b07 5.7），
 *    但那是 import `CommonModule` 的共享服务，不是反向依赖业务模块。
 *
 * ## `imports: [AdminContentModule]`
 *
 * `OFFLINE_DRAMA` **必须复用 b03 5.10 的下架逻辑**（剧 + 全部在线集 → `OFFLINE`
 * 并写 `DRAMA_OFFLINE` 日志）—— 那份逻辑在 `AdminContentService.updateShelf` 里，
 * 模块已 `export` 它。**只注入、不改它的签名与语义。**
 *
 * `SensitiveWordService` / `CommentTransitionService` 由 `@Global` 的
 * `CommonModule` 提供，无需在此 import。
 */
@Module({
  imports: [AdminContentModule],
  controllers: [AdminInteractionController],
  providers: [AdminInteractionService],
})
export class AdminInteractionModule {}
