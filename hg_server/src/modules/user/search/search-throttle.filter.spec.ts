import {
  Controller,
  Get,
  HttpException,
  INestApplication,
  UseFilters,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { Catch } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Throttle, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Response } from 'express';

import { EC } from '../../../common/constants/error-code.js';
import { SearchThrottleFilter } from './search-throttle.filter.js';

/**
 * 限流错误码的**真实验证**（不是读文档推断）。
 *
 * 结论要证明两件事：
 *
 * 1. `@Throttle` 打满后，本模块的 429 输出的是 **`21101`**
 *    （由控制器级 `SearchThrottleFilter` 决定）；
 * 2. 它**先于**全局 `APP_FILTER` 生效 —— 下面注册了一个「模拟
 *    `all-exceptions.filter.ts` 行为」的全局过滤器：它对任何异常都吐 `20006`。
 *    如果解析顺序是全局优先，这里就会看到 `20006`，断言立刻红。
 *
 * ⚠️ 这个 spec **不需要数据库、不需要起整个 AppModule** —— 它用一个迷你模块
 *    把「守卫 → 控制器级过滤器 / 全局过滤器」这条链路原样复现，所以在 `npm run test`
 *    里就能跑（真实服务的 30/min 边界另有 HTTP 验证）。
 */

/**
 * 模拟 `AllExceptionsFilter` 对限流的处理（`docs/s00-common.md:437`：
 * `ThrottlerException` → `20006` + 429）。**只用于证明优先级。**
 */
@Catch()
class GlobalThrottleProbeFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const status =
      exception instanceof HttpException ? exception.getStatus() : 500;
    host.switchToHttp().getResponse<Response>().status(status).json({
      code: EC.TOO_MANY_REQUESTS,
      message: '操作过多（模拟全局过滤器）',
      data: null,
    });
  }
}

/**
 * 探针控制器：与 `SearchController.list()` **逐字同形** ——
 * **方法级** `@UseFilters` + 方法级 `@Throttle`（不是类级，类级会连带影响
 * 未限流的 `/hot`、`/history`，把它们撞全局 300/min 时的码也改成 21101）。
 */
@Controller('throttle-probe')
class ThrottleProbeController {
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @UseFilters(SearchThrottleFilter)
  @Get()
  probe(): { ok: true } {
    return { ok: true };
  }
}

@Controller('throttle-probe-plain')
class PlainProbeController {
  /** 同样限 3 次，但**没有**控制器级过滤器 —— 对照组 */
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Get()
  probe(): { ok: true } {
    return { ok: true };
  }
}

describe('SearchThrottleFilter（真实限流链路）', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        // 全局兜底阈值放到很大，保证只有 @Throttle 的 3 次生效
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100_000 }]),
      ],
      controllers: [ThrottleProbeController, PlainProbeController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        // 注意：**同时**注册全局过滤器，才能证明控制器级过滤器优先
        { provide: APP_FILTER, useClass: GlobalThrottleProbeFilter },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('⚠️ 前 3 次放行，第 4 次 429 + **`21101`**（控制器级过滤器胜出）', async () => {
    for (let i = 1; i <= 3; i++) {
      const ok = await request(app.getHttpServer()).get('/throttle-probe');
      expect(ok.status, `第 ${i} 次应放行`).toBe(200);
      // 本迷你模块没有 ResponseInterceptor，放行时拿到的是控制器原始返回值
      expect(ok.body).toEqual({ ok: true });
    }

    const blocked = await request(app.getHttpServer()).get('/throttle-probe');

    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe(EC.SEARCH_TOO_FREQUENT);
    expect(blocked.body.code).toBe(21101);
    expect(blocked.body.message).toBe('搜索过于频繁，请稍后再试');
    expect(blocked.body.data).toBeNull();
    // 反证：全局过滤器（20006）**没有**生效
    expect(blocked.body.code).not.toBe(EC.TOO_MANY_REQUESTS);
  });

  it('对照组：没有控制器级过滤器的路由仍走全局 → `20006`（全局行为未被改动）', async () => {
    for (let i = 1; i <= 3; i++) {
      await request(app.getHttpServer()).get('/throttle-probe-plain');
    }

    const blocked = await request(app.getHttpServer()).get(
      '/throttle-probe-plain',
    );

    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe(EC.TOO_MANY_REQUESTS);
  });
});
