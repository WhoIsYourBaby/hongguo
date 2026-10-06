import { Module } from '@nestjs/common';

import { SearchController } from './search.controller.js';
import { SearchService } from './search.service.js';

/**
 * C 端搜索（`c08-search`）。
 *
 * `PrismaService` / `CosService` / `SensitiveWordService` 都由 `@Global` 的
 * `PrismaModule` / `CommonModule` 提供，无需在此 import。
 *
 * ⚠️ 本模块**不改 `app.module.ts`** —— 注册由 Lead 负责。
 */
@Module({
  controllers: [SearchController],
  providers: [SearchService],
  exports: [SearchService],
})
export class UserSearchModule {}
