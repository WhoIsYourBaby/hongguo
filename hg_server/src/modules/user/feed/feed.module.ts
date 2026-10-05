import { Module } from '@nestjs/common';

import { FeedController } from './feed.controller.js';
import { FeedService } from './feed.service.js';

/**
 * c04-feed 模块（推荐流）。
 *
 * ✅ **Lead 注册点**：把本模块加进 `src/app.module.ts` 的 imports
 *    （与 `UserAuthModule` 同属 C 端）—— 在此之前 `GET /api/user/feed` 是 404，
 *    本模块不改任何共享文件。
 *
 * `PrismaService` / `JwtModule` 等由 `@Global` 的 `PrismaModule` / `CommonModule`
 * 提供，无需在此 import。
 */
@Module({
  controllers: [FeedController],
  providers: [FeedService],
  exports: [FeedService],
})
export class FeedModule {}
