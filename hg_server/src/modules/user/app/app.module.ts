import { Module } from '@nestjs/common';

import { UserAppController } from './app.controller.js';
import { UserAppService } from './app.service.js';

/**
 * C 端 App 分发（官网 Android 直链下载）。
 *
 * 无 Prisma 依赖；fir 凭证读环境变量。
 */
@Module({
  controllers: [UserAppController],
  providers: [UserAppService],
})
export class UserAppModule {}
