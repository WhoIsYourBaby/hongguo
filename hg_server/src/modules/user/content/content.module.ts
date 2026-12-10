import { Module } from '@nestjs/common';

import { ContentController } from './content.controller.js';
import { ContentService } from './content.service.js';

/**
 * C 端内容查询（`c03-content`）。
 *
 * `PrismaService` 由 `@Global` 的 `PrismaModule` 提供，无需在此 import；
 * 本模块是纯只读的，不依赖 `CommonModule` 的任何服务。
 *
 * ⚠️ **注册到 `AppModule` 由 Lead 负责**（`src/app.module.ts` 是 Lead 的
 *    独占写域）—— 本模块自身不碰它。
 */
@Module({
  controllers: [ContentController],
  providers: [ContentService],
  exports: [ContentService],
})
export class UserContentModule {}
