import { Controller, Get, Module, Post } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import { Throttle, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter.js';
import { BizException } from '../src/common/exceptions/biz.exception.js';
import { EC } from '../src/common/constants/error-code.js';

/**
 * 限流的端到端验证。
 *
 * ⚠️ 为什么单独起一个 App 而不是复用 `AppModule`：
 *    `common/throttle.ts` 的阈值是**模块加载时**读环境变量的一次性常量，
 *    而 `vitest.config.e2e.ts` 为了让注册/登录能重复跑，把阈值放宽到了 10000。
 *    结果是**限流路径从未被任何 e2e 覆盖过** —— 这个测试补上那一块。
 *
 * 单独起 App 还顺带绕开了真实数据库：这里只验限流与错误码映射，
 * 不需要任何业务数据。
 */
@Controller('probe')
class ProbeController {
  /** 默认用全局限流（60 秒 2 次，见下方 ThrottlerModule.forRoot） */
  @Get('tight')
  tight(): { ok: boolean } {
    return { ok: true };
  }

  /** 显式收紧到 60 秒 1 次，用来验 `@Throttle` 覆盖全局默认值 */
  @Throttle({ default: { limit: 1, ttl: 60_000 } })
  @Post('tighter')
  tighter(): { ok: boolean } {
    return { ok: true };
  }

  /** 业务异常的对照组：它不该被限流规则影响 */
  @Get('biz-error')
  bizError(): never {
    throw new BizException(EC.NOT_FOUND, '业务失败');
  }
}

@Module({
  imports: [
    // 与 `app.module.ts` 同构，只是阈值极小以便快速触发
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 2 }]),
  ],
  controllers: [ProbeController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
class ThrottleProbeModule {}

/**
 * 限流契约：**HTTP 429 + code 20006**。
 *
 * 这两件事都必须成立：
 *   - 状态码保留 429 —— 网关/CDN 才能按状态码直接限流
 *   - 错误码是 20006 而不是兜底的 90001 —— 客户端要能区分
 *     「请求太频繁，等等再试」和「服务挂了」，后者会让用户直接流失
 */
describe('限流 (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(ThrottleProbeModule, { logger: false });
    app.setGlobalPrefix('api');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('超过阈值返回 HTTP 429 + 20006（不是 90001）', async () => {
    const server = app.getHttpServer();

    // 阈值是 2 —— 前两次必须放行
    for (let i = 0; i < 2; i++) {
      const ok = await request(server).get('/api/probe/tight').expect(200);
      expect(ok.body).toEqual({ ok: true });
    }

    const blocked = await request(server).get('/api/probe/tight').expect(429);
    expect(blocked.body.code).toBe(EC.TOO_MANY_REQUESTS);
    expect(blocked.body.code).not.toBe(EC.INTERNAL_ERROR);
    expect(blocked.body.message).toBeTruthy();
  });

  it('@Throttle 能覆盖全局默认阈值', async () => {
    const server = app.getHttpServer();

    // 不校验成功状态码：本探针模块没装 `ResponseInterceptor`（生产里它会把
    // POST 统一压成 200），Nest 默认返回 201。这里只关心限流那一步。
    await request(server).post('/api/probe/tighter').expect(201);
    // 该路由阈值是 1，第二次就该被拦
    const blocked = await request(server).post('/api/probe/tighter').expect(429);
    expect(blocked.body.code).toBe(EC.TOO_MANY_REQUESTS);
  });

  it('限流不吞掉业务错误码：业务异常照常返回自身 code', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/probe/biz-error')
      .expect(200); // 业务失败仍返回 HTTP 200，见 AllExceptionsFilter 的状态码策略
    expect(res.body.code).toBe(EC.NOT_FOUND);
    expect(res.body.message).toBe('业务失败');
  });

  it('未匹配到路由的请求不因限流而改变语义', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/probe/does-not-exist')
      .expect(404);
    expect(res.body.code).toBe(EC.NOT_FOUND);
  });
});
