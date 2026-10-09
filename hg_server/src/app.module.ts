import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ValidationPipe } from '@nestjs/common';

import { PrismaModule } from './prisma/prisma.module.js';
import { CommonModule } from './common/common.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { ResponseInterceptor } from './common/interceptors/response.interceptor.js';
import { OperationLogInterceptor } from './common/interceptors/operation-log.interceptor.js';
import { UserAuthGuard } from './common/guards/user-auth.guard.js';
import { AdminAuthGuard } from './common/guards/admin-auth.guard.js';
import { RolesGuard } from './common/guards/roles.guard.js';
import { validationExceptionFactory } from './common/dto/validation.factory.js';

// ── C 端模块 ──
// ⚠️ 按 09 的分工：模块由 Lead 统一注册（各模块 owner 不得改本文件）。
//    每路交付后**立即**注册，否则该路跑 HTTP 断言必然 404。
import { UserAuthModule } from './modules/user/auth/auth.module.js';
import { UserAccountModule } from './modules/user/account/account.module.js';
import { UserContentModule } from './modules/user/content/content.module.js';
import { FeedModule } from './modules/user/feed/feed.module.js';
import { UserInteractionModule } from './modules/user/interaction/interaction.module.js';
import { UserPlayModule } from './modules/user/play/play.module.js';
import { UserSearchModule } from './modules/user/search/search.module.js';
import { UserTradeModule } from './modules/user/trade/trade.module.js';

// ── 共享模块（C 端与 B 端共用）──
import { UploadModule } from './modules/upload/upload.module.js';

// ── B 端模块 ──
import { AdminAuthModule } from './modules/admin/auth/admin-auth.module.js';
import { AdminAccountModule } from './modules/admin/account/admin-account.module.js';
import { AdminContentModule } from './modules/admin/content/admin-content.module.js';
import { AdminAuditModule } from './modules/admin/audit/admin-audit.module.js';
// ⚠️ 骨架由 Lead 落位（阶段一三路并行），owner 只填模块内部
import { AdminTradeModule } from './modules/admin/trade/admin-trade.module.js';
import { AdminInteractionModule } from './modules/admin/interaction/admin-interaction.module.js';

@Module({
  imports: [
    PrismaModule,
    CommonModule,

    // 全局限流兜底。各接口用 @Throttle 收紧（如注册 5 次/小时）
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),

    // C 端
    UserAuthModule,
    // S1-1（c03-content）
    UserContentModule,
    // S1-2（c04-feed）
    FeedModule,
    // S1-3（c05-play）
    UserPlayModule,
    // S2-1（c07-trade）
    UserTradeModule,
    // S2-2（c02-account）
    UserAccountModule,
    // S3-1（c06-interaction）
    UserInteractionModule,
    // S3-2（c08-search）
    UserSearchModule,

    // 共享
    UploadModule,

    // B 端
    AdminAuthModule,
    AdminAccountModule,
    AdminContentModule,
    AdminAuditModule,
    // S5-1（b06-trade）/ S5-2（b07-interaction）—— 阶段一
    AdminTradeModule,
    AdminInteractionModule,
  ],
  providers: [
    // ── 全局管道 ──
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true, // 剥离未声明的字段
        forbidNonWhitelisted: false, // 不报错，静默剥离（对客户端更宽容）
        transform: true, // query 的 "1" → 1
        transformOptions: { enableImplicitConversion: true },
        // 默认实现给的是没有字段名的一串文案，客户端只能整体弹 toast。
        // 契约要求 data 带字段级明细，见 s00-common 5.3
        exceptionFactory: validationExceptionFactory,
      }),
    },

    // ── 全局守卫 ──
    // ⚠️ **注册顺序即执行顺序**。三个都全局注册，靠路径前缀各管各的：
    //    UserAuthGuard 只管非 /api/admin 的请求，AdminAuthGuard 只管 /api/admin。
    //    这样「路径隔离」由结构保证，不靠开发者记得加 @UseGuards。
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: UserAuthGuard },
    { provide: APP_GUARD, useClass: AdminAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard }, // 必须在两个鉴权守卫之后

    // ── 全局拦截器 ──
    // ⚠️ 顺序有讲究：ResponseInterceptor 在外层，负责包装最终响应；
    //    OperationLogInterceptor 在内层，看到的是业务原始返回值。
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_INTERCEPTOR, useClass: OperationLogInterceptor },

    // ── 全局过滤器 ──
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
