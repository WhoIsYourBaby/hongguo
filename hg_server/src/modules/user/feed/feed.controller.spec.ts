import { ValidationPipe } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { GLOBAL_PREFIX } from '../../../common/auth/request-end.js';
import { VALIDATION_PIPE_OPTIONS } from '../../../common/dto/validation.factory.js';
import { FeedController } from './feed.controller.js';
import { FeedService } from './feed.service.js';

/**
 * `GET /api/user/feed` 的**入参穿过全局管道**这条缝的回归用例（2026-10-11）。
 *
 * ## 为什么必须在控制器这一层测（而不是 `dto/feed.dto.spec.ts`）
 *
 * `seed` 是可选入参，它能活着走到 Service，**只靠** `ValidationPipe({ whitelist: true })`
 * 「不剥离带校验装饰器的属性」这一条行为。而这条链路上有两处**静默**失效点：
 *
 * 1. 谁把 `feed.controller.ts` 的 `@Query() query: FeedQueryDto` 改回 `CursorQueryDto`
 *    —— **`typecheck` 依然通过**（结构上 `CursorQueryDto` 可赋给 `FeedQueryDto`），
 *    但管道会按 `CursorQueryDto` 建实例 → `seed` 被当作未声明字段**剥掉**
 *    → 全体客户端的打散失效，**没有任何测试会红**；
 * 2. 谁把 `FeedQueryDto.seed` 上的 `@IsOptional() @IsInt()` 删掉（看着像冗余，
 *    因为 `@Transform` 已经收敛了值域）→ 同样被 whitelist 剥掉。
 *
 * `dto/feed.dto.spec.ts` 只用 `plainToInstance`，**不过管道**，两处都证不了；
 * e2e（`test/user-feed.e2e-spec.ts`）在现网只有 1 部可见剧时会走退化分支，
 * 也证不了「seed 真的生效」。
 *
 * ## 为什么这里的管道选项不是手抄的
 *
 * 用的是 `VALIDATION_PIPE_OPTIONS` —— `app.module.ts` 注册全局 `APP_PIPE` 时**同一份**
 * 常量。手抄一份就会与生产漂移，那样测的就不是线上的管道了。
 *
 * ## 为什么能在单测里跑（不连库）
 *
 * 只装配 `FeedController` + 覆写 `FeedService.getFeed`；不 import `AppModule`
 * （那会拖起 Prisma/守卫/限流）。`@OptionalAuth()` 在没有守卫时只是元数据，
 * `@CurrentUser()` 读不到 `req.currentUser` → 返回 `null`（匿名），与真实匿名请求同形。
 */
describe('FeedController · 入参过管道（seed 不能被 whitelist 静默剥掉）', () => {
  let app: Awaited<ReturnType<TestingModule['createNestApplication']>>;
  // 形参显式声明，才能取 `calls[0][1]`（DTO）—— 见下面的 `dtoOf`
  const getFeed = vi.fn(async (_user: unknown, _query: unknown) => ({
    list: [],
    nextCursor: null,
    hasMore: false,
  }));

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [FeedController],
      providers: [{ provide: FeedService, useValue: { getFeed } }],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix(GLOBAL_PREFIX);
    app.useGlobalPipes(new ValidationPipe(VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  /** 发一次请求，返回 Service 实际收到的第二个参数（DTO） */
  async function dtoOf(query: string): Promise<Record<string, unknown>> {
    getFeed.mockClear();
    await request(app.getHttpServer())
      .get(`/${GLOBAL_PREFIX}/user/feed${query}`)
      .expect(200);
    expect(getFeed).toHaveBeenCalledTimes(1);
    return getFeed.mock.calls[0]![1] as unknown as Record<string, unknown>;
  }

  it('⚠️ 带 seed → Service 收到的是**数字**（没被 whitelist 剥掉、且转型过）', async () => {
    const dto = await dtoOf('?limit=10&seed=123456789');

    expect(dto.seed).toBe(123456789);
    expect(dto.limit).toBe(10); // 顺带钉住 `transform: true` 还在
  });

  it('⚠️ 不带 seed → 是 `undefined`（= 走「不打散」的老行为，不是 0）', async () => {
    const dto = await dtoOf('?limit=10');

    expect(dto.seed).toBeUndefined();
  });

  it('非法 seed 被**夹取**（非数字 → 0；越界 → 上限），不返回 10001', async () => {
    expect((await dtoOf('?limit=10&seed=abc')).seed).toBe(0);
    expect((await dtoOf('?limit=10&seed=-5')).seed).toBe(0);
    expect((await dtoOf('?limit=10&seed=4294967296')).seed).toBe(0xffffffff);
  });

  it('自检：whitelist 确实在剥字段（否则上面几条断言可能只是「没跑管道」）', async () => {
    const dto = await dtoOf('?limit=10&seed=1&bogus=1');

    // `bogus` 没有校验装饰器 → 必须被剥掉。若这条绿了而它没被剥，说明本用例的管道没生效。
    expect(dto.bogus).toBeUndefined();
    expect(dto.seed).toBe(1);
  });
});
