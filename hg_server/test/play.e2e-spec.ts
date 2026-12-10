import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { CosService } from '../src/common/storage/cos.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  createUserFixture,
  deleteUserFixtures,
  randomPassword,
} from './support/fixtures.js';

/**
 * c05-play（`S1-3`）业务验收 —— **7 个接口的四步闸门验收**。
 *
 * ⚠️ **本文件交付时未执行**：`src/app.module.ts` 里还没注册 `UserPlayModule`
 * （Lead 独占该文件，交付后由 Lead 注册）。注册并在 `AppModule` 里
 * `imports` 之后，这里的 HTTP 断言才有意义；在那之前跑必然 404。
 *
 * ⚠️ **本文件连真实远程 MySQL / COS**，`fileParallelism: false` 下由 Lead 串行执行。
 *
 * ---
 *
 * ## 依赖的 S0-6 已就绪数据（脚本 `scripts/seed-paid-test-data.ts`）
 *
 * | 对象 | 值 |
 * |---|---|
 * | 剧 | `4485`（`episodePriceCoin=38`、`freeEpisodeCount=1`） |
 * | 免费集 | `7279`（epNo=1、`isFree`、真实切片、已加密） |
 * | 付费集 | `7280`（epNo=2、复用 7279 的 videoUrl/hlsKey） |
 * | 用户 | 本轮自建 `paid_test_a/b/c_<suffix>`（随机口令；A 无币 / B VIP 已过期 / C 持解锁） |
 *
 * ## 数据副作用（**都已登记并清理**）
 *
 * - 本文件会 `create` 若干 `epNo >= 900000` 的**临时集**（未加密 / 切片未就绪 /
 *   中途下架三种形态），`afterAll` 按登记的 id 删除。
 *   ⚠️ 临时集的 `epNo` 落在 `900000+` 这个保留区间，`beforeAll` 会先清一次残留
 *   （上一轮崩溃留下的），避免撞 `@@unique([dramaId, epNo])`。
 * - 会写 `play_history`（本轮自建账号，`afterAll` 按 userId 清空）。
 * - 会临时改用户 B 的 `vipExpireAt` 并在用例内 `finally` 还原。
 * - **不会**写 `episode_unlock` —— 5.2 的第 1 条断言恰恰要求 VIP 观看**零新增**。
 * - 播放凭证接口会 fire-and-forget 累加 `drama_episode.playCount` / `drama.playCount`
 *   （+个位数）。这是接口的正常行为，不做回滚。
 */
describe('UserPlay (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cos: CosService;

  const API = '/api/user/play';
  const AUTH_API = '/api/user/auth';
  const suffix = Date.now().toString(36);

  const DRAMA_ID = 4485;
  const FREE_EPISODE_ID = 7279;
  const PAID_EPISODE_ID = 7280;
  const PRICE_COIN = 38;

  const PASSWORD = randomPassword();
  const USER_A = `paid_test_a_${suffix}`; // 无币
  const USER_B = `paid_test_b_${suffix}`; // VIP 已过期
  const USER_C = `paid_test_c_${suffix}`; // 持解锁

  /** 临时集的 epNo 保留区间 —— 与真实集的 epNo 不会撞 */
  const TEMP_EP_NO_BASE = 900_000;

  let tokenA = '';
  let tokenB = '';
  let tokenC = '';

  let userIdA = 0;
  let userIdB = 0;
  let userIdC = 0;

  /** 临时集的 id，先登记后清理 */
  const tempEpisodeIds: number[] = [];

  /** 本文件上传到 COS 的 m3u8 key，先登记后清理 */
  const uploadedObjects: string[] = [];

  /** 源集（7279）的 videoUrl / durationMs —— 临时集用它复制出可播的形态 */
  let sourceVideoUrl = '';
  let sourceDurationMs = 0;

  async function login(username: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post(`${AUTH_API}/login`)
      .send({ username, password: PASSWORD });
    expect(
      res.body.code,
      `登录 ${username} 失败：${JSON.stringify(res.body)}`,
    ).toBe(0);
    return res.body.data.token as string;
  }

  /** 造一个临时集（形态由参数决定），**立刻登记 id** */
  async function seedTempEpisode(over: {
    epNo: number;
    videoUrl?: string | null;
    hlsKey?: Buffer | null;
    mediaStatus?: 'PENDING' | 'UPLOADING' | 'READY' | 'INVALID';
    isFree?: boolean;
    shelfStatus?: 'ONLINE' | 'OFFLINE';
    auditStatus?: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED';
  }): Promise<number> {
    const ep = await prisma.dramaEpisode.create({
      data: {
        dramaId: DRAMA_ID,
        epNo: over.epNo,
        durationMs: sourceDurationMs,
        videoUrl: over.videoUrl === undefined ? sourceVideoUrl : over.videoUrl,
        // ⚠️ 必须是 `Uint8Array`（Prisma 的 Bytes 输入类型）。
        //    `new Uint8Array(buf)` 复制字节，避免把 Buffer 的 ArrayBufferLike 传进去
        hlsKey:
          over.hlsKey === undefined
            ? undefined
            : over.hlsKey === null
              ? null
              : new Uint8Array(over.hlsKey),
        mediaStatus: over.mediaStatus ?? 'READY',
        isFree: over.isFree ?? true,
        auditStatus: over.auditStatus ?? 'APPROVED',
        shelfStatus: over.shelfStatus ?? 'ONLINE',
      },
      select: { id: true },
    });
    tempEpisodeIds.push(ep.id); // ✅ 先登记，后断言
    return ep.id;
  }

  /**
   * 往 COS 上传一段 m3u8（临时集的 `videoUrl` 指向它），**立刻登记 key**。
   *
   * ⚠️ 播放列表接口的判据是「真的从 COS 读出了 m3u8 并改写」——
   * 不真上传的话测不到它想测的东西（同 `audit.e2e-spec.ts`）。
   */
  async function uploadM3u8(lines: string[]): Promise<string> {
    const key = `hls/e2e-play/${suffix}-${uploadedObjects.length}/index.m3u8`;
    await cos.putObject(
      key,
      Buffer.from(lines.join('\n'), 'utf8'),
      'application/vnd.apple.mpegurl',
    );
    uploadedObjects.push(key);
    return key;
  }

  function getCredentials(episodeId: number, bearer?: string) {
    const req = request(app.getHttpServer()).get(
      `${API}/episodes/${episodeId}`,
    );
    return bearer ? req.set('Authorization', `Bearer ${bearer}`) : req;
  }

  /**
   * 等一小会儿。
   *
   * ⚠️ 进度上报有 **3 秒的服务端节流**（同一 `(userId, dramaId)` 内静默丢弃，
   *    见 `c05-play` 5.5）——跨窗口的用例必须真等过这个窗口，
   *    否则第二次上报不会落库，断言会看到**上一次**的值。
   */
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * 从 `playUrl` 里取出 token，并按**测试应用的**路径请求播放列表。
   *
   * ⚠️ 不能直接 supertest 打 `playUrl` —— 配置里的 `PUBLIC_BASE_URL` 是
   *    `http://localhost:3200`，而测试应用 `listen(0)` 在随机端口上。
   *    这里把 pathname + query 取出来打在测试 server 上。
   */
  function playlistUrl(playUrl: string): string {
    const u = new URL(playUrl);
    return `${u.pathname}${u.search}`;
  }

  /** 播放列表请求（**刻意不带 `Authorization` 头** —— 播放器就不带） */
  function fetchPlaylist(playUrl: string) {
    return request(app.getHttpServer()).get(playlistUrl(playUrl));
  }

  async function credentialsOf(episodeId: number, bearer?: string) {
    const res = await getCredentials(episodeId, bearer);
    expect(res.body.code, `取凭证失败：${JSON.stringify(res.body)}`).toBe(0);
    return res.body.data as {
      episodeId: number;
      epNo: number;
      durationMs: number;
      playUrl: string | null;
      expiresAt: string | null;
      canPlay: boolean;
      nextEpisodeId: number | null;
      paywall: {
        dramaId: number;
        dramaTitle: string;
        priceCoin: number;
        isVip: boolean;
        coinBalance: number;
        vipPlan: {
          id: number;
          name: string;
          days: number;
          priceCents: number;
        } | null;
      } | null;
    };
  }

  beforeAll(async () => {
    // ⚠️ **必须在建 TestingModule 之前设** —— service 在构造时读它。
    //    用 `http://test.local` 而不是 .env 的 localhost:3200：
    //    测试应用 listen(0) 在随机端口，playUrl 里的 host 不可直连。
    process.env.PUBLIC_BASE_URL = 'http://test.local';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);

    prisma = app.get(PrismaService);
    cos = app.get(CosService);

    const source = await prisma.dramaEpisode.findUnique({
      where: { id: FREE_EPISODE_ID },
      select: {
        id: true,
        dramaId: true,
        videoUrl: true,
        durationMs: true,
        isFree: true,
        hlsKey: true,
        mediaStatus: true,
        auditStatus: true,
        shelfStatus: true,
      },
    });
    if (!source?.videoUrl || source.hlsKey === null || source.durationMs <= 0) {
      throw new Error(
        `源集 ${FREE_EPISODE_ID} 不满足前提（videoUrl/hlsKey/durationMs）—— 先跑 S0-6 脚本`,
      );
    }
    expect(source.dramaId).toBe(DRAMA_ID);
    expect(source.isFree).toBe(true);
    sourceVideoUrl = source.videoUrl;
    sourceDurationMs = source.durationMs;

    const paid = await prisma.dramaEpisode.findUnique({
      where: { id: PAID_EPISODE_ID },
      select: {
        dramaId: true,
        isFree: true,
        mediaStatus: true,
        auditStatus: true,
        shelfStatus: true,
      },
    });
    if (!paid || paid.dramaId !== DRAMA_ID || paid.isFree) {
      throw new Error(
        `付费集 ${PAID_EPISODE_ID} 形态不对（必须属于剧 ${DRAMA_ID} 且 isFree=false）—— 先跑 S0-6 脚本`,
      );
    }

    // 上一轮崩溃可能留下临时集 → 清掉，避免撞 `@@unique([dramaId, epNo])`。
    // 只动 epNo >= 900000 这个本文件专用的保留区间。
    await prisma.dramaEpisode.deleteMany({
      where: { dramaId: DRAMA_ID, epNo: { gte: TEMP_EP_NO_BASE } },
    });

    // 本轮自建用户：不再依赖 seed 预置的 paid_test_*，口令也不写进仓库
    const fixtureA = await createUserFixture(prisma, {
      username: USER_A,
      password: PASSWORD,
    });
    const fixtureB = await createUserFixture(prisma, {
      username: USER_B,
      password: PASSWORD,
      vipExpireAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    });
    const fixtureC = await createUserFixture(prisma, {
      username: USER_C,
      password: PASSWORD,
    });
    userIdA = fixtureA.id;
    userIdB = fixtureB.id;
    userIdC = fixtureC.id;

    await prisma.episodeUnlock.create({
      data: {
        userId: userIdC,
        dramaId: DRAMA_ID,
        episodeId: PAID_EPISODE_ID,
        unlockType: 'COIN',
        coinCost: PRICE_COIN,
      },
    });

    [tokenA, tokenB, tokenC] = await Promise.all([
      login(USER_A),
      login(USER_B),
      login(USER_C),
    ]);
  });

  afterAll(async () => {
    // 按外键方向清理本轮自建的用户及其 directly-dependent 行
    await deleteUserFixtures(prisma, [userIdA, userIdB, userIdC]);
    // 临时集没有被任何表引用（本文件不写 episode_unlock / 评论 / 点赞）
    await prisma.dramaEpisode.deleteMany({
      where: { id: { in: tempEpisodeIds } },
    });
    for (const key of uploadedObjects) {
      await cos.deleteObject(key).catch(() => undefined);
    }
  });

  // ══════════════════════════ ① 匿名免费集 ══════════════════════════

  describe('a. 匿名对免费集：canPlay:true + 播放列表每行带签名绝对 URL', () => {
    it('播放凭证：`canPlay:true`、`playUrl` 指向**本服务**、`paywall:null`', async () => {
      const vo = await credentialsOf(FREE_EPISODE_ID);

      expect(vo.canPlay).toBe(true);
      expect(vo.playUrl).toMatch(
        /^http:\/\/test\.local\/api\/user\/play\/playlist\/7279\?token=/,
      );
      expect(vo.expiresAt).not.toBeNull();
      expect(vo.paywall, '可播时也要显式给 null').toBeNull();
      expect(vo.nextEpisodeId).toBe(PAID_EPISODE_ID); // epNo=2 的付费集（下一集不管能否付费）
    });

    it('⚠️ 播放列表**不带 `Authorization` 头**也能取（证明标了 `@Public()`）', async () => {
      const vo = await credentialsOf(FREE_EPISODE_ID);
      const res = await fetchPlaylist(vo.playUrl as string);

      expect(res.status, '漏标 @Public() 会永远 20003').toBe(200);
      expect(res.text.startsWith('#EXTM3U')).toBe(true);
    });

    it('⚠️ 返回**裸 m3u8**，不是 `{code,message,data}` 信封', async () => {
      const vo = await credentialsOf(FREE_EPISODE_ID);
      const res = await fetchPlaylist(vo.playUrl as string);

      expect(res.headers['content-type']).toContain('vnd.apple.mpegurl');
      expect(res.text).not.toContain('"code"');
    });

    it('响应头 `Cache-Control: no-store`（每用户签名不同，CDN 不能缓存）', async () => {
      const vo = await credentialsOf(FREE_EPISODE_ID);
      const res = await fetchPlaylist(vo.playUrl as string);
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('⚠️ 每一行切片都是**带签名的绝对 URL**，且**每行不同**', async () => {
      const vo = await credentialsOf(FREE_EPISODE_ID);
      const res = await fetchPlaylist(vo.playUrl as string);

      const segLines = res.text
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l !== '' && !l.startsWith('#'));

      expect(segLines.length).toBeGreaterThan(0);
      for (const line of segLines) {
        expect(line, '切片行必须是绝对地址').toMatch(/^https?:\/\//);
        // CDN TypeD → `?sign=<md5>&t=<秒>`；COS 预签名 → 一串签名参数
        expect(line, '切片必须带签名').toMatch(/[?&](sign|q-signature)=/);
        // 相对路径残留会让播放器解析出**不带签名**的地址 → 403
        expect(line).not.toMatch(/^seg_/);
      }
      expect(
        new Set(segLines).size,
        '早期草稿的 signUrl("/") 会让每行都指向同一个地址',
      ).toBe(segLines.length);
    });

    it('⚠️ `curl` 第一条切片 URL → HTTP 200（真实可播）', async () => {
      // 这条就是验收卡步骤 a 的「curl 得 HTTP 200」。
      // ⚠️ 会真发一次外网请求（CDN 或 COS）—— 必须是真实签名地址才有意义。
      const vo = await credentialsOf(FREE_EPISODE_ID);
      const res = await fetchPlaylist(vo.playUrl as string);
      const firstSeg = res.text
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.startsWith('http'));

      expect(firstSeg, '必须有切片 URL').toBeTruthy();
      const sliced = await fetch(firstSeg as string);
      expect(sliced.status, `切片取不到：${firstSeg}`).toBe(200);
    });

    it('加密集：密钥行已替换成本服务的密钥端点，且**不含 `{`**', async () => {
      const vo = await credentialsOf(FREE_EPISODE_ID);
      const res = await fetchPlaylist(vo.playUrl as string);

      expect(res.text).toContain('#EXT-X-KEY');
      expect(res.text, '占位符必须被替换').not.toContain('{');
      expect(res.text).toMatch(
        /URI="http:\/\/test\.local\/api\/user\/play\/key\/7279\?token=/,
      );
    });

    it('播放列表响应体 < 10KB（服务端只代理几 KB，不碰视频流）', async () => {
      const vo = await credentialsOf(FREE_EPISODE_ID);
      const res = await fetchPlaylist(vo.playUrl as string);
      expect(Buffer.byteLength(res.text, 'utf8')).toBeLessThan(10 * 1024);
    });
  });

  // ══════════════════════════ ② 匿名付费集（付费墙） ══════════════════════════

  describe('b. 匿名对付费集：code:0 + canPlay:false + paywall', () => {
    it('⚠️ **不是错误码**：`code:0` 且 `playUrl/expiresAt` 显式 `null`', async () => {
      const res = await getCredentials(PAID_EPISODE_ID);
      expect(res.body.code).toBe(0);

      const vo = res.body.data;
      expect(vo.canPlay).toBe(false);
      expect(vo.playUrl).toBeNull();
      expect(vo.expiresAt).toBeNull();
      // 空值显式给 null，不省略字段
      expect(vo).toHaveProperty('playUrl');
      expect(vo).toHaveProperty('paywall');
      // nextEpisodeId 与能否播放无关
      expect(vo.nextEpisodeId).toBeNull(); // 7280 已是最后一集
    });

    it('`paywall.priceCoin` = 剧定价；无币用户 `coinBalance=0` 供前端引导充值', async () => {
      const vo = await credentialsOf(PAID_EPISODE_ID, tokenA);

      expect(vo.canPlay).toBe(false);
      expect(vo.paywall).toMatchObject({
        dramaId: DRAMA_ID,
        priceCoin: PRICE_COIN,
        isVip: false, // 非会员 ⇒ 客户端展示「开通会员」
        coinBalance: 0,
      });
      expect(typeof vo.paywall?.dramaTitle).toBe('string');
      expect(vo.paywall).toHaveProperty('vipPlan'); // 无套餐时是 null，但字段必须在
    });

    it('⚠️ 付费集**绝不返回 `playUrl`**（不能签出凭证）', async () => {
      const vo = await credentialsOf(PAID_EPISODE_ID, tokenA);
      expect(vo.playUrl).toBeNull();
    });

    it('持解锁用户 C → `canPlay:true`', async () => {
      const vo = await credentialsOf(PAID_EPISODE_ID, tokenC);
      expect(vo.canPlay).toBe(true);
      expect(vo.playUrl).toMatch(/\/api\/user\/play\/playlist\/7280\?token=/);
    });
  });

  // ══════════════════════════ ③ VIP 到期 / 零写库 ══════════════════════════

  describe('c. VIP 到期：每次请求重跑闸门', () => {
    it('⚠️ token 有效期内 VIP 到期 → 再次请求播放列表被拒（20801）', async () => {
      const original = await prisma.user.findUnique({
        where: { id: userIdB },
        select: { vipExpireAt: true },
      });

      try {
        // ① 先给 B 一个**未来的** VIP，拿到对付费集的播放凭证
        const future = new Date(Date.now() + 60 * 60 * 1000);
        await prisma.user.update({
          where: { id: userIdB },
          data: { vipExpireAt: future },
        });

        const vo = await credentialsOf(PAID_EPISODE_ID, tokenB);
        expect(vo.canPlay, 'VIP 有效期内应当能拿到凭证').toBe(true);
        const staleUrl = vo.playUrl as string;

        // ② 把 VIP 改成过去（模拟到期）。token 还在 2 小时有效期内
        await prisma.user.update({
          where: { id: userIdB },
          data: { vipExpireAt: new Date(Date.now() - 60 * 1000) },
        });

        // ③ 凭证接口立刻变 false
        const after = await credentialsOf(PAID_EPISODE_ID, tokenB);
        expect(after.canPlay).toBe(false);
        expect(after.playUrl).toBeNull();

        // ④ 拿旧 token 请求播放列表 → **重跑闸门**后 20801（不是静默放行）
        const res = await fetchPlaylist(staleUrl);
        expect(res.body.code, '不能只验签名').toBe(20801);
      } finally {
        // 无论断言是否失败都还原（否则下一个用例的 B 形态被改坏）
        await prisma.user.update({
          where: { id: userIdB },
          data: { vipExpireAt: original?.vipExpireAt ?? null },
        });
      }
    });

    it('⚠️ 5.2：VIP 观看**零新增** `episode_unlock`（连看多次也不写）', async () => {
      const original = await prisma.user.findUnique({
        where: { id: userIdB },
        select: { vipExpireAt: true },
      });

      try {
        await prisma.user.update({
          where: { id: userIdB },
          data: { vipExpireAt: new Date(Date.now() + 60 * 60 * 1000) },
        });

        const before = await prisma.episodeUnlock.count({
          where: { userId: userIdB },
        });

        // 反复取凭证（每次都会重跑闸门）
        for (let i = 0; i < 5; i++) {
          await credentialsOf(FREE_EPISODE_ID, tokenB);
          await credentialsOf(PAID_EPISODE_ID, tokenB);
        }

        const after = await prisma.episodeUnlock.count({
          where: { userId: userIdB },
        });
        expect(after, 'VIP 判定只读不写，写一条就是白送').toBe(before);
      } finally {
        await prisma.user.update({
          where: { id: userIdB },
          data: { vipExpireAt: original?.vipExpireAt ?? null },
        });
      }
    });

    it('⚠️ 会员折扣 9 折：会员对付费集拿不到凭证，paywall 给折后价与原价', async () => {
      // 生产 fixture 的现值先存下来 —— `finally` 必须原样还原，否则污染后续用例
      const originalDrama = await prisma.drama.findUniqueOrThrow({
        where: { id: DRAMA_ID },
        select: { vipDiscount: true },
      });
      const originalUser = await prisma.user.findUniqueOrThrow({
        where: { id: userIdB },
        select: { vipExpireAt: true },
      });

      try {
        // 临时把该剧改成 9 折（38 × 0.9 = 34.2 → 34）
        await prisma.drama.update({
          where: { id: DRAMA_ID },
          data: { vipDiscount: 9 },
        });
        await prisma.user.update({
          where: { id: userIdB },
          data: { vipExpireAt: new Date(Date.now() + 60 * 60 * 1000) },
        });

        const vo = await credentialsOf(PAID_EPISODE_ID, tokenB);

        expect(vo.canPlay, '折后价 > 0 时会员必须自己买').toBe(false);
        expect(vo.playUrl).toBeNull();
        expect(vo.paywall).toMatchObject({
          priceCoin: 34,
          originalPriceCoin: PRICE_COIN,
          vipPriceCoin: 34,
          vipDiscount: 9,
          // ⚠️ 会员撞墙是正常状态 —— 客户端据此**不**再推「开通会员」
          isVip: true,
        });
      } finally {
        await prisma.drama.update({
          where: { id: DRAMA_ID },
          data: { vipDiscount: originalDrama.vipDiscount },
        });
        await prisma.user.update({
          where: { id: userIdB },
          data: { vipExpireAt: originalUser.vipExpireAt },
        });
      }
    });
  });

  // ══════════════════════════ ④ token 越权 ══════════════════════════

  describe('d. 规则 1：拿免费集 token 取付费集 → 20804', () => {
    it('免费集 token 请求**付费集**播放列表 → 20804（不是 20801）', async () => {
      const free = await credentialsOf(FREE_EPISODE_ID);
      const freeToken = new URL(free.playUrl as string).searchParams.get(
        'token',
      );

      const res = await request(app.getHttpServer()).get(
        `${API}/playlist/${PAID_EPISODE_ID}?token=${freeToken}`,
      );
      expect(res.body.code).toBe(20804);
    });

    it('完全不带 token → 20804；坏 token → 20804（都是 HTTP 200 + code）', async () => {
      const none = await request(app.getHttpServer()).get(
        `${API}/playlist/${FREE_EPISODE_ID}`,
      );
      expect(none.status).toBe(200);
      expect(none.body.code).toBe(20804);

      const bad = await request(app.getHttpServer()).get(
        `${API}/playlist/${FREE_EPISODE_ID}?token=not-a-jwt`,
      );
      expect(bad.body.code).toBe(20804);
    });

    it('密钥端点缺 token → 20805（与播放列表的码分开）', async () => {
      const res = await request(app.getHttpServer()).get(
        `${API}/key/${FREE_EPISODE_ID}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(20805);
    });
  });

  // ══════════════════════════ ⑤ 密钥端点 / 状态闸门 ══════════════════════════

  describe('e. 密钥端点与状态闸门', () => {
    it('⚠️ 加密集返回**恰好 16 字节裸二进制**，首字节不是 `{`', async () => {
      const vo = await credentialsOf(FREE_EPISODE_ID);
      const token = new URL(vo.playUrl as string).searchParams.get('token');

      const res = await request(app.getHttpServer()).get(
        `${API}/key/${FREE_EPISODE_ID}?token=${token}`,
      );

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/octet-stream');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-length']).toBe('16');

      const buf = Buffer.from(res.body as Buffer);
      expect(buf.length).toBe(16);
      // ⚠️ 漏了 `Buffer.from()` 的话拿到的是 `{"0":18,...}`
      expect(buf[0], '首字节是 `{` 说明被 JSON 序列化了').not.toBe(0x7b);
    });

    it('密钥端点同样**不带 `Authorization` 头**（`@Public()`）', async () => {
      const vo = await credentialsOf(FREE_EPISODE_ID);
      const token = new URL(vo.playUrl as string).searchParams.get('token');
      const res = await request(app.getHttpServer())
        .get(`${API}/key/${FREE_EPISODE_ID}?token=${token}`)
        // 明确不带 Authorization
        .unset('Authorization');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/octet-stream');
    });

    it('⚠️ 会话中途下架：播放列表与**密钥端点都**返回 20801（token 仍在有效期）', async () => {
      const epId = await seedTempEpisode({ epNo: TEMP_EP_NO_BASE + 1 });

      const vo = await credentialsOf(epId);
      expect(vo.canPlay).toBe(true);
      const url = vo.playUrl as string;
      const token = new URL(url).searchParams.get('token');

      // 下架（剧集级）—— token 有效期还有 2 小时
      await prisma.dramaEpisode.update({
        where: { id: epId },
        data: { shelfStatus: 'OFFLINE' },
      });

      const playlist = await fetchPlaylist(url);
      expect(playlist.body.code).toBe(20801);

      const key = await request(app.getHttpServer()).get(
        `${API}/key/${epId}?token=${token}`,
      );
      expect(
        key.body.code,
        '密钥端点不重校验状态 = 下架后密钥还能拿，是合规事故',
      ).toBe(20801);
    });

    it('`mediaStatus !== READY` → 20802（与「内容不可用」的 20801 区分）', async () => {
      const epId = await seedTempEpisode({
        epNo: TEMP_EP_NO_BASE + 2,
        mediaStatus: 'PENDING',
      });
      const res = await getCredentials(epId);
      expect(res.body.code).toBe(20802);
    });

    it('未加密的集请求密钥 → 20806', async () => {
      const plainUrl = await uploadM3u8([
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXTINF:6.000,',
        'seg_0000.ts',
        '#EXT-X-ENDLIST',
        '',
      ]);
      const epId = await seedTempEpisode({
        epNo: TEMP_EP_NO_BASE + 3,
        videoUrl: plainUrl,
        hlsKey: null,
      });

      const vo = await credentialsOf(epId);
      const token = new URL(vo.playUrl as string).searchParams.get('token');
      const res = await request(app.getHttpServer()).get(
        `${API}/key/${epId}?token=${token}`,
      );
      expect(res.body.code).toBe(20806);
    });

    it('未加密的集：下发的 m3u8 **没有** `EXT-X-KEY` 行', async () => {
      const plainUrl = await uploadM3u8([
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXTINF:6.000,',
        'seg_0000.ts',
        '#EXT-X-ENDLIST',
        '',
      ]);
      const epId = await seedTempEpisode({
        epNo: TEMP_EP_NO_BASE + 4,
        videoUrl: plainUrl,
        hlsKey: null,
      });

      const vo = await credentialsOf(epId);
      const res = await fetchPlaylist(vo.playUrl as string);

      // ⚠️ 这是 **StreamableFile**（裸 m3u8），不是 JSON 信封 ——
      //    `res.body.code` 恒为 `undefined`，不能拿它当成功判据。
      //    断言非 JSON 的正确特征：状态码 + 裸文本。
      expect(res.status, '未加密集也要能拿到播放列表').toBe(200);
      expect(res.text.startsWith('#EXTM3U')).toBe(true);
      expect(res.text, '不能被包成 {code,message,data}（§5.1）').not.toContain(
        '"code"',
      );

      expect(res.text).not.toContain('#EXT-X-KEY');
      // 切片仍然带签名（且是绝对地址）
      expect(res.text).toMatch(/^https?:\/\/.*seg_0000\.ts\?/m);
    });

    it('⚠️ 密钥行写死绝对地址（模拟旧版工具产物）→ 20807，**不是静默下发**', async () => {
      // 这条专测「替换根本没发生」：产物里**没有 `{`**，
      // 只靠 `{` 兜底检查抓不住它（见 `c05-play` 5.3 的加固说明）。
      const brokenUrl = await uploadM3u8([
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXT-X-KEY:METHOD=AES-128,URI="https://old-cdn.example.com/keys/1.key",IV=0x00112233445566778899aabbccddeeff',
        '#EXTINF:6.000,',
        'seg_0000.ts',
        '#EXT-X-ENDLIST',
        '',
      ]);
      const epId = await seedTempEpisode({
        epNo: TEMP_EP_NO_BASE + 5,
        videoUrl: brokenUrl,
        hlsKey: Buffer.from('0123456789abcdef'),
      });

      const vo = await credentialsOf(epId);
      const res = await fetchPlaylist(vo.playUrl as string);
      expect(res.body.code).toBe(20807);
      expect(res.text).not.toContain('old-cdn.example.com');
    });

    it('⚠️ 占位符残留（工具没替换）→ 20807', async () => {
      const leftoverUrl = await uploadM3u8([
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXT-X-KEY:METHOD=AES-128,URI="{KEY_URI}",IV=0x00112233445566778899aabbccddeeff',
        '#EXTINF:6.000,',
        'seg_0000.ts',
        '#EXT-X-ENDLIST',
        '',
      ]);
      // ⚠️ 该集**没有密钥**，但产物含密钥行 → 数据不一致，必须炸出来
      const epId = await seedTempEpisode({
        epNo: TEMP_EP_NO_BASE + 6,
        videoUrl: leftoverUrl,
        hlsKey: null,
      });

      const vo = await credentialsOf(epId);
      const res = await fetchPlaylist(vo.playUrl as string);
      expect(res.body.code).toBe(20807);
    });
  });

  // ══════════════════════════ ⑥ 观看历史 ══════════════════════════

  describe('f. 观看进度与历史', () => {
    const progressOf = (episodeId: number, progressMs: number) => ({
      dramaId: DRAMA_ID,
      episodeId,
      progressMs,
      durationMs: sourceDurationMs,
    });

    function reportHistory(body: Record<string, unknown>, bearer?: string) {
      const req = request(app.getHttpServer())
        .post(`${API}/history`)
        .send(body);
      return bearer ? req.set('Authorization', `Bearer ${bearer}`) : req;
    }

    it('⚠️ 未登录上报 → 20003（进度上报需要登录）', async () => {
      const res = await reportHistory(progressOf(FREE_EPISODE_ID, 1000));
      expect(res.body.code).toBe(20003);
    });

    it('⚠️ 每剧一条 + 3 秒节流：3s 内改集被静默丢弃，越窗后 upsert 生效', async () => {
      // 从确定状态出发：先清掉 A 在该剧可能残留的行
      await prisma.playHistory.deleteMany({
        where: { userId: userIdA, dramaId: DRAMA_ID },
      });

      // ① 第一次写入
      await reportHistory(progressOf(FREE_EPISODE_ID, 1000), tokenA);
      let rows = await prisma.playHistory.findMany({
        where: { userId: userIdA, dramaId: DRAMA_ID },
      });
      expect(rows, '每剧一条').toHaveLength(1);
      expect(rows[0]?.episodeId).toBe(FREE_EPISODE_ID);
      expect(rows[0]?.progressMs).toBe(1000);

      // ② 3 秒内改看第 2 集：接口照常返回成功，但**不落库**（`c05` 5.5 的节流）
      const throttled = await reportHistory(
        progressOf(PAID_EPISODE_ID, 2000),
        tokenA,
      );
      expect(throttled.body.code, '节流是静默丢弃，不是失败').toBe(0);

      rows = await prisma.playHistory.findMany({
        where: { userId: userIdA, dramaId: DRAMA_ID },
      });
      expect(rows, '3 秒内不应新增行').toHaveLength(1);
      expect(rows[0]?.episodeId, '3 秒内不应落库').toBe(FREE_EPISODE_ID);
      expect(rows[0]?.progressMs).toBe(1000);

      // ③ 越过 3 秒窗口后再报：仍只有一条（upsert），`episodeId` 更新为第 2 集
      await sleep(3_200);
      const applied = await reportHistory(
        progressOf(PAID_EPISODE_ID, 2000),
        tokenA,
      );
      expect(applied.body.code).toBe(0);

      rows = await prisma.playHistory.findMany({
        where: { userId: userIdA, dramaId: DRAMA_ID },
      });
      expect(rows, 'upsert 不新增行').toHaveLength(1);
      expect(rows[0]?.episodeId).toBe(PAID_EPISODE_ID);
      expect(rows[0]?.progressMs).toBe(2000);
    });

    it('`episodeId` 不属于 `dramaId` → 10001', async () => {
      const res = await reportHistory(
        {
          dramaId: 999_999_999,
          episodeId: FREE_EPISODE_ID,
          progressMs: 1,
          durationMs: 2,
        },
        tokenA,
      );
      expect(res.body.code).toBe(10001);
    });

    it('`progressMs > durationMs` → 10001', async () => {
      const res = await reportHistory(
        {
          dramaId: DRAMA_ID,
          episodeId: FREE_EPISODE_ID,
          progressMs: 9999,
          durationMs: 1000,
        },
        tokenA,
      );
      expect(res.body.code).toBe(10001);
    });

    it('观看历史：游标分页形状是 `list` / `nextCursor` / `hasMore`', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/history?limit=20`)
        .set('Authorization', `Bearer ${tokenA}`);

      expect(res.body.code).toBe(0);
      expect(Array.isArray(res.body.data.list)).toBe(true);
      expect(res.body.data).toHaveProperty('nextCursor');
      expect(res.body.data).toHaveProperty('hasMore');

      const hit = (res.body.data.list as Array<Record<string, unknown>>).find(
        (r) => r.dramaId === DRAMA_ID,
      );
      expect(hit, '刚上报的剧必须出现在历史里').toBeTruthy();
      expect(hit?.cover === null || typeof hit?.cover === 'string').toBe(true);
      expect(typeof hit?.dramaTitle).toBe('string');
      expect(typeof hit?.epNo).toBe('number');
    });

    it('匿名取历史 → 20003', async () => {
      const res = await request(app.getHttpServer()).get(`${API}/history`);
      expect(res.body.code).toBe(20003);
    });

    it('DELETE `/history/:dramaId` 幂等，且只删自己的行', async () => {
      // C 也写一条，用来证明 A 的删除不会动到别人
      await reportHistory(progressOf(FREE_EPISODE_ID, 500), tokenC);

      const first = await request(app.getHttpServer())
        .delete(`${API}/history/${DRAMA_ID}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(first.body.code).toBe(0);

      const second = await request(app.getHttpServer())
        .delete(`${API}/history/${DRAMA_ID}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(second.body.code, '不存在也要返回成功（幂等）').toBe(0);

      expect(
        await prisma.playHistory.count({
          where: { userId: userIdA, dramaId: DRAMA_ID },
        }),
      ).toBe(0);
      expect(
        await prisma.playHistory.count({
          where: { userId: userIdC, dramaId: DRAMA_ID },
        }),
        '只按 dramaId 删会删掉所有人的记录',
      ).toBe(1);
    });

    it('DELETE `/history` 清空当前用户全部历史', async () => {
      await reportHistory(progressOf(FREE_EPISODE_ID, 800), tokenC);

      const res = await request(app.getHttpServer())
        .delete(`${API}/history`)
        .set('Authorization', `Bearer ${tokenC}`);

      expect(res.body.code).toBe(0);
      expect(
        await prisma.playHistory.count({ where: { userId: userIdC } }),
      ).toBe(0);
    });
  });
});
