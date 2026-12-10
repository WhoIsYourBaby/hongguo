import { Module } from '@nestjs/common';

import { AdminBannerController } from './admin-banner.controller.js';
import { AdminBannerService } from './admin-banner.service.js';
import { AdminContentController } from './admin-content.controller.js';
import { AdminContentService } from './admin-content.service.js';
import { AdminTaxonomyController } from './admin-taxonomy.controller.js';
import { AdminTaxonomyService } from './admin-taxonomy.service.js';
import { DramaStatusService } from './drama-status.service.js';

/**
 * 内容管理（`b03-content`）。
 *
 * ⚠️ **`DramaStatusService` 要 export** —— `b04-audit` 注入它来派生剧状态
 * （审核流程中写 `drama.auditStatus` 的唯一入口）。放本模块而不是 `b04`，
 * 是因为 `b03` 的 `submit` 也要用它，放 `b04` 会形成循环依赖。
 *
 * `CosService` / `SysConfigService` 由 `@Global` 的 `CommonModule` 提供，
 * 无需在此 import。
 */
@Module({
  controllers: [
    AdminContentController,
    AdminTaxonomyController,
    AdminBannerController,
  ],
  providers: [
    AdminContentService,
    AdminTaxonomyService,
    AdminBannerService,
    DramaStatusService,
  ],
  exports: [AdminContentService, DramaStatusService],
})
export class AdminContentModule {}
