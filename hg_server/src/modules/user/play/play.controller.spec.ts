import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { JwtKeyService } from '../../../common/auth/jwt-key.service.js';
import { EC } from '../../../common/constants/error-code.js';
import { validationExceptionFactory } from '../../../common/dto/validation.factory.js';
import { AllExceptionsFilter } from '../../../common/filters/all-exceptions.filter.js';
import { UserAuthGuard } from '../../../common/guards/user-auth.guard.js';
import { ResponseInterceptor } from '../../../common/interceptors/response.interceptor.js';
import { CosService } from '../../../common/storage/cos.service.js';
import type { DramaEpisode } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { UserPlayController } from './play.controller.js';
import { UserPlayService } from './play.service.js';

/**
 * 控制器级集成测试（**不连库、不连 COS**）。
 *
 * 单元测试覆盖不到、而本模块**最容易写错**的三件事都在这一层：
 *
 * 1. `GET /playlist/:id` 与 `GET /key/:id` 的 **`@Public()`**
 *    —— 漏标的话 `UserAuthGuard` 对「无 `Authorization` 头」直接抛 `20003`，
 *    这两个接口**永远走不到 token 校验**（播放器就不带那个头）
 * 2. `GET /episodes/:id` 的 **`@OptionalAuth()`** —— 未登录要能看免费集
 * 3. 两个接口返回 **`StreamableFile`** —— 返回 `string` / `Buffer` 会被
 *    全局 `ResponseInterceptor` 包成 JSON，播放器拿到立刻失败
 *
 * ⚠️ 刻意**不用 `AppModule`**：那边还没注册 `UserPlayModule`（Lead 独占），
 *    且连的是远程生产库。这里只把本模块 + 三个全局能力（守卫 / 拦截器 /
 *    过滤器）装进一个最小应用，就能在 `npm run test` 里跑完。
 */
describe('UserPlayController (HTTP 契约)', { timeout: 15_000 }, () => {
  let app: INestApplication;
  let jwt: JwtService;

  const SECRET = 'unit-test-playlist-secret';
  const USER_SECRET = 'unit-test-user-secret';
  const EPISODE_ID = 11;
  /** 付费集（`isFree: false`）—— 用来把 `paywall` 的 JSON 契约钉住 */
  const PAID_EPISODE_ID = 13;
  const DRAMA_ID = 12;
  const KEY_BYTES = Buffer.from('0123456789abcdef', 'utf8');

  const M3U8 = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-KEY:METHOD=AES-128,URI="{KEY_URI}"',
    '#EXTINF:6.000,',
    'seg_0000.ts',
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');

  const EPISODE = {
    id: EPISODE_ID,
    dramaId: DRAMA_ID,
    epNo: 1,
    durationMs: 88_000,
    videoUrl: 'hls/12/11/1790/index.m3u8',
    hlsKey: KEY_BYTES,
    mediaStatus: 'READY',
    isFree: true,
    auditStatus: 'APPROVED',
    shelfStatus: 'ONLINE',
  } as unknown as DramaEpisode;

  /** 付费集：与 `EPISODE` 同形，只是 `isFree:false`（闸门会走到付费墙分支） */
  const PAID_EPISODE = {
    ...EPISODE,
    id: PAID_EPISODE_ID,
    isFree: false,
  } as unknown as DramaEpisode;

  const ACTIVE_USER = {
    id: 7,
    username: 'u',
    nickname: 'n',
    avatar: null,
    vipExpireAt: null,
    inviteCode: null,
    invitedBy: null,
    status: 'ACTIVE',
    createdAt: new Date(),
    lastLoginAt: null,
  };

  /** 只实现本模块用到的查询；被调到的路径都返回确定值 */
  const prisma = {
    dramaEpisode: {
      findFirst: async ({ where }: { where: { id?: number } }) =>
        where.id === EPISODE_ID
          ? EPISODE
          : where.id === PAID_EPISODE_ID
            ? PAID_EPISODE
            : null,
      update: async () => ({}),
    },
    drama: {
      // 定价与会员折扣一起下发：付费墙的会员价由服务端算好（客户端不乘折扣）
      findUnique: async () => ({
        title: '逆袭人生',
        episodePriceCoin: 38,
        vipDiscount: 9,
      }),
      update: async () => ({}),
    },
    vipPlan: { findFirst: async () => null },
    coinAccount: { findUnique: async () => ({ balance: 0 }) },
    episodeUnlock: { findMany: async () => [] },
    user: {
      findUnique: async ({ where }: { where: { id: number } }) =>
        where.id === ACTIVE_USER.id ? ACTIVE_USER : null,
    },
    playHistory: {
      upsert: async () => ({}),
      findMany: async () => [],
      deleteMany: async () => ({ count: 0 }),
    },
    $transaction: async () => [],
  };

  beforeAll(async () => {
    process.env['PUBLIC_BASE_URL'] = 'http://test.local';
    process.env['CDN_BASE'] = 'https://cdn.test.local';
    process.env['CDN_AUTH_KEY'] = 'k';

    jwt = new JwtService();

    const moduleRef = await Test.createTestingModule({
      controllers: [UserPlayController],
      providers: [
        UserPlayService,
        { provide: JwtService, useValue: jwt },
        {
          provide: JwtKeyService,
          useValue: { playlistSecret: SECRET, userSecret: USER_SECRET },
        },
        {
          provide: CosService,
          useValue: {
            getObject: async () => Buffer.from(M3U8, 'utf8'),
            getSignedUrl: (key: string) => `https://cos.test.local/${key}?sign=x`,
          },
        },
        { provide: PrismaService, useValue: prisma },
        // ⚠️ 与 `AppModule` 一致：C 端守卫全局注册。**只注册它** ——
        //    另外那个 RolesGuard / AdminAuthGuard 不管 C 端路径
        { provide: APP_GUARD, useClass: UserAuthGuard },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    // 与生产同源的全局前缀 + 校验/包装/过滤三件套
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
        exceptionFactory: validationExceptionFactory,
      }),
    );
    app.useGlobalInterceptors(new ResponseInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  /** 直接签一个播放 token（eid / uid），绕过 `/episodes/:id` */
  function playToken(eid: number, uid = 0): Promise<string> {
    return jwt.signAsync(
      { type: 'playlist', eid, uid },
      { secret: SECRET, expiresIn: '2h' },
    );
  }

  function userToken(): Promise<string> {
    return jwt.signAsync(
      { sub: ACTIVE_USER.id, type: 'user' },
      { secret: USER_SECRET, expiresIn: '2h' },
    );
  }

  describe('⚠️ 两个 token 接口的 `@Public()`', () => {
    it('`GET /playlist/:id` 不带 `Authorization` + 合法 token → 200，裸 m3u8', async () => {
      const token = await playToken(EPISODE_ID);
      const res = await request(app.getHttpServer()).get(
        `/api/user/play/playlist/${EPISODE_ID}?token=${token}`,
      );

      expect(res.status, '漏标 @Public() 会返回 20003').toBe(200);
      // ⚠️ 被 ResponseInterceptor 包成 JSON 的话播放器立刻失败
      expect(res.text.startsWith('#EXTM3U')).toBe(true);
      expect(res.text).not.toContain('"code"');
      expect(res.headers['content-type']).toContain('vnd.apple.mpegurl');
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('`GET /key/:id` 不带 `Authorization` → 200 + 16 字节裸二进制', async () => {
      const token = await playToken(EPISODE_ID);
      const res = await request(app.getHttpServer()).get(
        `/api/user/play/key/${EPISODE_ID}?token=${token}`,
      );

      expect(res.status, '漏标 @Public() 会返回 20003').toBe(200);
      expect(res.headers['content-type']).toContain('application/octet-stream');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-length']).toBe('16');

      const buf = Buffer.from(res.body as Buffer);
      expect(buf.length).toBe(16);
      expect(buf[0], '首字节是 `{` 说明被 JSON 序列化了').not.toBe(0x7b);
      expect(buf.equals(KEY_BYTES)).toBe(true);
    });

    it('token 缺失 / 无效 / eid 不匹配 → `code` 20804（HTTP 200，不是 500）', async () => {
      const none = await request(app.getHttpServer()).get(
        `/api/user/play/playlist/${EPISODE_ID}`,
      );
      expect(none.status).toBe(200);
      expect(none.body.code).toBe(EC.PLAY_TOKEN_INVALID);

      const bad = await request(app.getHttpServer()).get(
        `/api/user/play/playlist/${EPISODE_ID}?token=garbage`,
      );
      expect(bad.body.code).toBe(EC.PLAY_TOKEN_INVALID);

      const other = await playToken(999);
      const mismatched = await request(app.getHttpServer()).get(
        `/api/user/play/playlist/${EPISODE_ID}?token=${other}`,
      );
      expect(mismatched.body.code).toBe(EC.PLAY_TOKEN_INVALID);
    });

    it('密钥端点 token 缺失 → 20805（与播放列表的码分开）', async () => {
      const res = await request(app.getHttpServer()).get(
        `/api/user/play/key/${EPISODE_ID}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(EC.KEY_TOKEN_INVALID);
    });
  });

  describe('播放凭证接口：可选登录', () => {
    it('⚠️ 不带 `Authorization` 也能拿到免费集凭证（`@OptionalAuth()`）', async () => {
      const res = await request(app.getHttpServer()).get(
        `/api/user/play/episodes/${EPISODE_ID}`,
      );

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.canPlay).toBe(true);
      expect(res.body.data.playUrl).toMatch(
        new RegExp(
          `^http://test\\.local/api/user/play/playlist/${EPISODE_ID}\\?token=`,
        ),
      );
      // 空值显式 null，字段不省略
      expect(res.body.data.paywall).toBeNull();
      expect(res.body.data.nextEpisodeId).toBeNull();
    });

    it('⚠️ 带**格式错误的** `Authorization` 头 → 20003（不降级为匿名）', async () => {
      const res = await request(app.getHttpServer())
        .get(`/api/user/play/episodes/${EPISODE_ID}`)
        .set('Authorization', 'NotBearer xyz');
      expect(res.body.code).toBe(20003);
    });

    it('⚠️ 付费集 + 未登录 → 付费墙 JSON 带 originalPriceCoin / vipPriceCoin / vipDiscount / isVip', async () => {
      const res = await request(app.getHttpServer()).get(
        `/api/user/play/episodes/${PAID_EPISODE_ID}`,
      );

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.canPlay).toBe(false);
      expect(res.body.data.playUrl).toBeNull();
      // `priceCoin` 语义 = **当前用户实付价**：未登录 ⇒ 非会员 ⇒ 原价
      expect(res.body.data.paywall).toEqual({
        dramaId: DRAMA_ID,
        dramaTitle: '逆袭人生',
        priceCoin: 38,
        originalPriceCoin: 38,
        // floor(38 × 9 / 10) = 34.2 → 34，服务端算好下发
        vipPriceCoin: 34,
        vipDiscount: 9,
        isVip: false, // 匿名 ⇒ 客户端可以展示「开通会员」
        coinBalance: 0, // 未登录按 0
        vipPlan: null, // 无可用套餐时**显式 null**
      });
    });
  });

  describe('需登录的接口', () => {
    const body = {
      dramaId: DRAMA_ID,
      episodeId: EPISODE_ID,
      progressMs: 1_000,
      durationMs: 88_000,
    };

    it('⚠️ 匿名 `POST /history` → 20003（进度上报需要登录）', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/user/play/history')
        .send(body);
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(20003);
    });

    it('带 C 端 JWT → 上报成功，参数校验走 DTO', async () => {
      const token = await userToken();
      const ok = await request(app.getHttpServer())
        .post('/api/user/play/history')
        .set('Authorization', `Bearer ${token}`)
        .send(body);
      expect(ok.body.code).toBe(0);

      const bad = await request(app.getHttpServer())
        .post('/api/user/play/history')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...body, durationMs: 0 });
      expect(bad.status, 'DTO 校验失败是框架级 400').toBe(400);
      expect(bad.body.code).toBe(10001);
      expect(bad.body.data).toHaveProperty('durationMs');
    });

    it('`GET /history` → `{ list, nextCursor, hasMore }`（顶层是 list）', async () => {
      const token = await userToken();
      const res = await request(app.getHttpServer())
        .get('/api/user/play/history?limit=20')
        .set('Authorization', `Bearer ${token}`);

      expect(res.body.code).toBe(0);
      expect(res.body.data.list).toEqual([]);
      expect(res.body.data.nextCursor).toBeNull();
      expect(res.body.data.hasMore).toBe(false);
    });

    it('两个 `DELETE` 都能走通', async () => {
      const token = await userToken();
      const one = await request(app.getHttpServer())
        .delete(`/api/user/play/history/${DRAMA_ID}`)
        .set('Authorization', `Bearer ${token}`);
      const all = await request(app.getHttpServer())
        .delete('/api/user/play/history')
        .set('Authorization', `Bearer ${token}`);
      expect(one.body.code).toBe(0);
      expect(all.body.code).toBe(0);
    });

    it('匿名 `GET /history` / `DELETE /history` → 20003', async () => {
      const get = await request(app.getHttpServer()).get('/api/user/play/history');
      const del = await request(app.getHttpServer()).delete('/api/user/play/history');
      expect(get.body.code).toBe(20003);
      expect(del.body.code).toBe(20003);
    });
  });
});
