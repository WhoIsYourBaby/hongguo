import { Module } from '@nestjs/common';

import { AdminContentModule } from '../content/admin-content.module.js';
import { AdminAuditController } from './admin-audit.controller.js';
import { AdminAuditService } from './admin-audit.service.js';

/**
 * 审核（`b04-audit`）。
 *
 * ⚠️ **要 import `AdminContentModule`** —— `DramaStatusService` 由它导出。
 * 剧的状态由那个服务从集状态**派生**，本模块不直接写
 * `drama.auditStatus` / `shelfStatus`（`withdraw` 是 b03 自己的例外）。
 *
 * 依赖是**单向**的：`b04 → b03`。反过来会让 `b03` 的 `submit` 无法工作
 * （它也要调用同一个派生服务），形成循环。
 */
@Module({
  imports: [AdminContentModule],
  controllers: [AdminAuditController],
  providers: [AdminAuditService],
  exports: [AdminAuditService],
})
export class AdminAuditModule {}
