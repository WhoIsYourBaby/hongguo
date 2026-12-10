import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { feedbackImageAllowedHosts } from '../src/modules/user/account/feedback-image.js';
import { randomPassword } from './support/fixtures.js';

/**
 * c02-account（`S2-2`）e2e —— 契约 `docs/c02-account.md` 第七节验收清单的机器化版本。
 *
 * ⚠️ **本文件连真实远程 MySQL / 真实服务**，由 Lead 串行执行（不在 `npm run test` 里）。
 *
 * ## 完全自包含
 *
 * | 依赖 | 怎么来的 |
 * |---|---|
 * | 用户（2 个） | **自己调注册接口建**（`account_e2e_*`），口令是本文件内的测试口令 |
 * | 「VIP 未过期 / 已过期」 | **自己造**：把**自建用户**的 `vipExpireAt` 置成未来 / 过去 |
 * | 「收藏数 / 历史数 > 0」 | 自己给自建用户插 1 条 `user_favorite` + 1 条 `play_history`（引用现成剧/集，只读） |
 * | BLOCK 敏感词 | 读 `sensitive_word` 里**现成**的 BLOCK 条目（seed 数据，只读） |
 * | 允许的图片宿主 | 用 `feedbackImageAllowedHosts()` 从环境变量推出（与 Service 同一函数） |
 *
 * **不碰任何预置 fixture**：不改 `paid_test_*` 的会员到期时间与解锁记录，
 * 也不依赖仓库外口令。自建的两行计数数据 + 用户 + 设备 + 反馈在 `afterAll` 删净。
 *
 * ## 两条硬验收（09 的 S2-2 原话）对应的用例
 * 1. `isVip` **服务端派生**（`vipExpireAt > now`）→ 「isVip 是服务端派生」
 * 2. 反馈图 URL 必须**属于本人前缀 `feedback/{userId}/`** → 「反馈配图的归属校验」
 *    （纯函数层另有 21 条单测：`src/modules/user/account/feedback-image.spec.ts`）
 */
describe('UserAccount (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const ACCOUNT = '/api/user/account';
  const AUTH = '/api/user/auth';
  const suffix = Date.now().toString(36);

  /** ⚠️ 只用于**本文件自建**的用户 */
  const password = randomPassword();

  let ownerId = 0;
  let ownerToken = '';
  let otherId = 0;
  let otherToken = '';

  /** 自建用户插的派生数据（跑完删净） */
  let favoriteId = 0;
  let historyId = 0;
  /** 允许的图片宿主（与 Service 同一来源） */
  let imageHost = '';

  // ────────────────────────── 通用请求封装 ──────────────────────────

  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  async function api(
    method: 'get' | 'post' | 'put',
    path: string,
    opts: { token?: string; body?: unknown; status?: number } = {},
  ) {
    const req = request(app.getHttpServer())[method](path);
    if (opts.token) req.set(auth(opts.token));
    if (opts.body !== undefined) req.send(opts.body as object);
    const res = await req;
    expect(
      res.status,
      `${method.toUpperCase()} ${path} → HTTP ${res.status}`,
    ).toBe(opts.status ?? 200);
    return res.body as { code: number; message: string; data: unknown };
  }

  const account = (
    method: 'get' | 'post' | 'put',
    path: string,
    opts: { token?: string; body?: unknown; status?: number } = {},
  ) => api(method, `${ACCOUNT}${path}`, opts);

  async function register(tag: string): Promise<{ id: number; token: string }> {
    const username = `account_e2e_${tag}_${suffix}`;
    const res = await api('post', `${AUTH}/register`, {
      body: { username, password },
    });
    expect(res.code, `注册 ${username} 失败：${JSON.stringify(res)}`).toBe(0);
    const data = res.data as { token: string; user: { id: number } };
    return { id: data.user.id, token: data.token };
  }

  async function setVip(userId: number, at: Date | null): Promise<void> {
    await prisma.user.update({
      where: { id: userId },
      data: { vipExpireAt: at },
    });
  }

  /** 造一张**本人目录下**的合法图片 URL */
  const myImage = (userId: number, name: string) =>
    `https://${imageHost}/feedback/${userId}/${name}`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);

    prisma = app.get(PrismaService);

    const hosts = feedbackImageAllowedHosts();
    expect(
      hosts.length,
      'e2e 需要 COS_BUCKET/COS_REGION 或 PUBLIC_BASE_URL，否则反馈图全部 fail-closed',
    ).toBeGreaterThan(0);
    imageHost = hosts[0]!;

    ({ id: ownerId, token: ownerToken } = await register('owner'));
    ({ id: otherId, token: otherToken } = await register('other'));

    // 派生计数需要真实数据：引用现成的剧 / 集（**只读**）
    const drama = await prisma.drama.findFirst({ select: { id: true } });
    const episode = await prisma.dramaEpisode.findFirst({
      select: { id: true, dramaId: true },
    });
    expect(drama && episode, '库里至少要有 1 部剧 + 1 集才能验收藏/历史计数');

    const favorite = await prisma.userFavorite.create({
      data: { userId: ownerId, dramaId: drama!.id },
      select: { id: true },
    });
    favoriteId = favorite.id;

    const history = await prisma.playHistory.create({
      data: {
        userId: ownerId,
        dramaId: episode!.dramaId,
        episodeId: episode!.id,
        progressMs: 1000,
        durationMs: 60_000,
      },
      select: { id: true },
    });
    historyId = history.id;
  });

  afterAll(async () => {
    // ⚠️ 顺序遵循外键方向（引用方先删）
    // 先按登记的 id 精确删掉本文件造的两行，再按 userId 兜底清其余自建数据
    if (favoriteId) {
      await prisma.userFavorite.deleteMany({ where: { id: favoriteId } });
    }
    if (historyId) {
      await prisma.playHistory.deleteMany({ where: { id: historyId } });
    }
    for (const userId of [ownerId, otherId]) {
      if (!userId) continue;
      await prisma.feedback.deleteMany({ where: { userId } });
      await prisma.userDevice.deleteMany({ where: { userId } });
      await prisma.userFavorite.deleteMany({ where: { userId } });
      await prisma.playHistory.deleteMany({ where: { userId } });
      await prisma.coinAccount.deleteMany({ where: { userId } });
    }
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
    await app.close();
  });

  // ────────────────────────── 个人资料 ──────────────────────────

  describe('GET /profile', () => {
    it('未登录 → 20003（5 个接口全部需登录）', async () => {
      const res = await account('get', '/profile');
      expect(res.code).toBe(20003);
    });

    it('返回契约的 10 个字段，且响应体搜不到 passwordHash', async () => {
      const res = await account('get', '/profile', { token: ownerToken });
      expect(res.code).toBe(0);

      const data = res.data as Record<string, unknown>;
      expect(Object.keys(data).sort()).toEqual(
        [
          'id',
          'username',
          'nickname',
          'avatar',
          'isVip',
          'vipExpireAt',
          'coinBalance',
          'favoriteCount',
          'historyCount',
          'createdAt',
        ].sort(),
      );

      expect(data['id']).toBe(ownerId);
      expect(typeof data['username']).toBe('string');
      expect(typeof data['nickname']).toBe('string');
      // 契约 5.1：头像本期恒为 null
      expect(data['avatar']).toBeNull();
      expect(typeof data['coinBalance']).toBe('number');
      expect(typeof data['favoriteCount']).toBe('number');
      expect(typeof data['historyCount']).toBe('number');

      // 验收清单：响应体里不能出现密码哈希
      expect(JSON.stringify(res)).not.toContain('passwordHash');
      expect(JSON.stringify(res)).not.toContain('password_hash');
    });

    it('派生计数与库一致：favoriteCount / historyCount / coinBalance', async () => {
      const res = await account('get', '/profile', { token: ownerToken });
      const data = res.data as {
        favoriteCount: number;
        historyCount: number;
        coinBalance: number;
      };

      const [favorites, histories, coinAccount] = await Promise.all([
        prisma.userFavorite.count({ where: { userId: ownerId } }),
        prisma.playHistory.count({ where: { userId: ownerId } }),
        prisma.coinAccount.findUnique({
          where: { userId: ownerId },
          select: { balance: true },
        }),
      ]);

      expect(data.favoriteCount).toBe(favorites);
      expect(data.historyCount).toBe(histories);
      expect(data.coinBalance).toBe(coinAccount?.balance ?? 0);
      // 本用例自己造的数据确实 > 0（否则「一致」可能是 0 == 0 的假绿）
      expect(favorites).toBeGreaterThan(0);
      expect(histories).toBeGreaterThan(0);
    });

    it('⚠️ 硬验收 #1：isVip 由服务端按 vipExpireAt > now 派生', async () => {
      const future = new Date(Date.now() + 60 * 60 * 1000);
      const past = new Date(Date.now() - 60 * 60 * 1000);

      await setVip(ownerId, future);
      let res = await account('get', '/profile', { token: ownerToken });
      let data = res.data as { isVip: boolean; vipExpireAt: string | null };
      expect(data.isVip, '未来到期 → isVip true').toBe(true);
      // ⚠️ 同时回传 vipExpireAt 原文，客户端**不需要**（也不应该）自己算
      expect(data.vipExpireAt).not.toBeNull();

      await setVip(ownerId, past);
      const expired = await account('get', '/profile', { token: ownerToken });
      expect(
        (expired.data as { isVip: boolean }).isVip,
        '已过期 → isVip false',
      ).toBe(false);

      await setVip(ownerId, null);
      const never = await account('get', '/profile', { token: ownerToken });
      const neverData = never.data as {
        isVip: boolean;
        vipExpireAt: string | null;
      };
      expect(neverData.isVip, '从未开通 → isVip false').toBe(false);
      expect(neverData.vipExpireAt).toBeNull();
    });
  });

  describe('PUT /profile', () => {
    it('改昵称成功，且 GET /profile 立刻同步', async () => {
      const nickname = `改名_${suffix}`;
      const res = await account('put', '/profile', {
        token: ownerToken,
        body: { nickname },
      });
      expect(res.code).toBe(0);
      expect((res.data as { nickname: string }).nickname).toBe(nickname);

      const again = await account('get', '/profile', { token: ownerToken });
      expect((again.data as { nickname: string }).nickname).toBe(nickname);

      // 库里也确实是新值（同一张 user 表 → 播放器读到的昵称同源）
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: ownerId },
        select: { nickname: true },
      });
      expect(row.nickname).toBe(nickname);
    });

    it('昵称含 BLOCK 敏感词 → 20201，且不改库', async () => {
      const blockWord = await prisma.sensitiveWord.findFirst({
        where: { level: 'BLOCK' },
        select: { word: true },
      });
      expect(blockWord, 'seed 里应有 BLOCK 级敏感词').not.toBeNull();

      const before = await prisma.user.findUniqueOrThrow({
        where: { id: ownerId },
        select: { nickname: true },
      });

      const res = await account('put', '/profile', {
        token: ownerToken,
        body: { nickname: `我${blockWord!.word}了` },
      });
      expect(res.code).toBe(20201);

      const after = await prisma.user.findUniqueOrThrow({
        where: { id: ownerId },
        select: { nickname: true },
      });
      expect(after.nickname).toBe(before.nickname);
    });

    it('昵称长度非法（空 / 21 字）→ 20202（不是通用的 10001）', async () => {
      const empty = await account('put', '/profile', {
        token: ownerToken,
        body: { nickname: '   ' },
      });
      expect(empty.code).toBe(20202);

      const tooLong = await account('put', '/profile', {
        token: ownerToken,
        body: { nickname: '字'.repeat(21) },
      });
      expect(tooLong.code).toBe(20202);

      // 20 字是边界内 → 通过
      const okLength = await account('put', '/profile', {
        token: ownerToken,
        body: { nickname: '字'.repeat(20) },
      });
      expect(okLength.code).toBe(0);
    });

    it('请求体带 avatar → 20203（头像本期不做）', async () => {
      const res = await account('put', '/profile', {
        token: ownerToken,
        body: { nickname: '带头像', avatar: 'https://example.com/a.png' },
      });
      expect(res.code).toBe(20203);
    });

    it('nickname 缺失 → 通用参数校验（HTTP 400 + 10001）', async () => {
      const missing = await account('put', '/profile', {
        token: ownerToken,
        body: {},
        status: 400,
      });
      expect(missing.code).toBe(10001);
      expect(missing.data).toHaveProperty('nickname');
    });

    /**
     * ⚠️ **类型不对**（`{"nickname": 123}`）**不会**返回 400 —— 这是全局约定，不是 c02 的缺陷。
     *
     * `AppModule` 的全局 `ValidationPipe` 开了
     * `transform: true` + `transformOptions: { enableImplicitConversion: true }`
     * （原文注释：「query 的 `"1"` → 1」）。class-transformer 会**按声明的设计类型**
     * 先把 `123` 转成 `'123'`，等 `@IsString()` 校验时它已经是字符串了。
     *
     * 这是**项目级的有意设定**（关掉它，所有 `?page=1` 这类 query 参数都会变回字符串），
     * 所以本用例断言「**按约定被转换并保存**」，而不是一个永远到不了的 400。
     * 真实 App 发的是字符串，走不到这条路径。
     */
    it('nickname 传数字 → 按全局隐式转换约定变成字符串（不是 400）', async () => {
      const wrongType = await account('put', '/profile', {
        token: ownerToken,
        body: { nickname: 123 },
        status: 200,
      });
      expect(wrongType.code).toBe(0);
      expect((wrongType.data as { nickname: string }).nickname).toBe('123');
    });
  });

  // ────────────────────────── 设备上报 ──────────────────────────

  describe('POST /devices', () => {
    const deviceId = `e2e-device-${suffix}`;

    it('⚠️ 同一设备连报 3 次：每次 code 0，表里只有 1 行（幂等）', async () => {
      for (let i = 0; i < 3; i++) {
        const res = await account('post', '/devices', {
          token: ownerToken,
          body: {
            deviceId,
            platform: 'android',
            model: `Xiaomi 14 (${i})`,
          },
        });
        expect(res.code, `第 ${i + 1} 次上报`).toBe(0);
      }

      const rows = await prisma.userDevice.findMany({
        where: { userId: ownerId, deviceId },
      });
      expect(rows.length).toBe(1);
      // 最后一次上报的字段是生效值（upsert 的 update 分支）
      expect(rows[0]!.model).toBe('Xiaomi 14 (2)');
    });

    it('换 deviceId → 新增一行（同一用户多设备）', async () => {
      await account('post', '/devices', {
        token: ownerToken,
        body: { deviceId: `${deviceId}-b`, platform: 'ios' },
      });
      const rows = await prisma.userDevice.findMany({
        where: { userId: ownerId },
      });
      expect(rows.length).toBe(2);
    });

    it('参数非法 → 400/10001，且**不影响其他接口**', async () => {
      const bad = await account('post', '/devices', {
        token: ownerToken,
        body: { platform: 'android' },
        status: 400,
      });
      expect(bad.code).toBe(10001);

      // 紧随其后调别的接口仍然正常
      const profile = await account('get', '/profile', { token: ownerToken });
      expect(profile.code).toBe(0);
    });
  });

  // ────────────────────────── 意见反馈 ──────────────────────────

  describe('POST /feedback', () => {
    it('空内容（含纯空白）→ 20204', async () => {
      for (const content of ['', '    ']) {
        const res = await account('post', '/feedback', {
          token: ownerToken,
          body: { content },
        });
        expect(res.code).toBe(20204);
      }
    });

    it('⚠️ 硬验收 #2：图片必须位于**自己的** `feedback/{userId}/` 下', async () => {
      /** 取字段级原因（`data: { 'images[0]': ['...'] }`，与 ValidationPipe 同形状） */
      const reasonOf = (res: { data: unknown }, key: string): string =>
        ((res.data as Record<string, string[]>)[key] ?? []).join(' ');

      // ① 别人的目录 → 20206
      const othersImage = await account('post', '/feedback', {
        token: ownerToken,
        body: { content: '拿了别人的图', images: [myImage(otherId, 'a.jpg')] },
      });
      expect(othersImage.code).toBe(20206);
      expect(reasonOf(othersImage, 'images[0]')).toContain('自己的目录');

      // ② 站外地址（路径前缀对，宿主不对）→ 20206
      const offSite = await account('post', '/feedback', {
        token: ownerToken,
        body: {
          content: '外链图',
          images: [`https://evil.example.com/feedback/${ownerId}/a.jpg`],
        },
      });
      expect(offSite.code).toBe(20206);
      expect(reasonOf(offSite, 'images[0]')).toContain('对象存储');

      // ③ 不是 URL / 非字符串 → 20206（不是 500、也不是通用 10001）
      const notUrl = await account('post', '/feedback', {
        token: ownerToken,
        body: { content: '不是地址', images: ['/feedback/1/a.jpg', 42] },
      });
      expect(notUrl.code).toBe(20206);
      expect(Object.keys(notUrl.data as object).sort()).toEqual([
        'images[0]',
        'images[1]',
      ]);

      // ④ 超过 3 张 → **同一个 20206**（Lead 裁定）
      const tooMany = await account('post', '/feedback', {
        token: ownerToken,
        body: {
          content: '图太多',
          images: [1, 2, 3, 4].map((i) => myImage(ownerId, `a-${i}.jpg`)),
        },
      });
      expect(tooMany.code).toBe(20206);
      expect(reasonOf(tooMany, 'images')).toContain('最多上传 3 张');

      // ⑤ 以上都拒了 → 库里不该有这些记录
      const count = await prisma.feedback.count({ where: { userId: ownerId } });
      expect(count).toBe(0);
    });

    it('本人前缀的图片 → 成功，且 images 原样落库', async () => {
      const images = [
        myImage(ownerId, 'ok-1.jpg'),
        myImage(ownerId, 'ok-2.png'),
      ];
      const res = await account('post', '/feedback', {
        token: ownerToken,
        body: {
          content: `反馈内容_${suffix}`,
          images,
          contact: 'x@example.com',
        },
      });
      expect(res.code).toBe(0);
      const created = res.data as { id: number; createdAt: string };
      expect(typeof created.id).toBe('number');

      const row = await prisma.feedback.findUniqueOrThrow({
        where: { id: created.id },
        select: { images: true, content: true, contact: true, status: true },
      });
      expect(row.images).toEqual(images);
      expect(row.content).toBe(`反馈内容_${suffix}`);
      expect(row.contact).toBe('x@example.com');
      expect(row.status).toBe('PENDING');
    });

    it('⚠️ 提交过于频繁 → 20205（紧接着第二条）', async () => {
      const res = await account('post', '/feedback', {
        token: ownerToken,
        body: { content: '再来一条' },
      });
      expect(res.code).toBe(20205);

      // 被拒的这条不能落库（只应剩上一条成功提交的记录）
      const count = await prisma.feedback.count({ where: { userId: ownerId } });
      expect(count).toBe(1);
    });

    it('不带图片也能提交（images 是可选的，落 NULL 而不是空数组）', async () => {
      // 先把上一条挪走，绕开 60 秒冷却（**只动自建数据**）
      await prisma.feedback.deleteMany({ where: { userId: ownerId } });

      const res = await account('post', '/feedback', {
        token: ownerToken,
        body: { content: '没有图' },
      });
      expect(res.code).toBe(0);

      const row = await prisma.feedback.findFirstOrThrow({
        where: { userId: ownerId },
        select: { images: true },
      });
      expect(row.images).toBeNull();
    });
  });

  describe('GET /feedback', () => {
    it('只返回**自己的**记录 + 页码分页形状', async () => {
      await prisma.feedback.deleteMany({ where: { userId: ownerId } });
      // 造 2 条（直接写库绕开冷却；本文件自建数据）
      for (const content of ['第一条', '第二条']) {
        await prisma.feedback.create({ data: { userId: ownerId, content } });
      }
      // 别人的一条（**不能**出现在 owner 的列表里）
      await prisma.feedback.create({
        data: { userId: otherId, content: '别人的反馈' },
      });

      const res = await account('get', '/feedback?page=1&pageSize=20', {
        token: ownerToken,
      });
      expect(res.code).toBe(0);

      const data = res.data as {
        list: Array<{ content: string }>;
        total: number;
        page: number;
        pageSize: number;
      };
      expect(Object.keys(data).sort()).toEqual(
        ['list', 'total', 'page', 'pageSize'].sort(),
      );
      expect(data.total).toBe(2);
      expect(data.list.map((x) => x.content)).toEqual(['第二条', '第一条']);
      expect(data.list.some((x) => x.content === '别人的反馈')).toBe(false);

      // 别人的列表里也看不到 owner 的
      const other = await account('get', '/feedback', { token: otherToken });
      expect((other.data as { total: number }).total).toBe(1);
    });

    it('pageSize 越界被夹取（不报错）', async () => {
      const res = await account('get', '/feedback?pageSize=999', {
        token: ownerToken,
      });
      expect(res.code).toBe(0);
      expect((res.data as { pageSize: number }).pageSize).toBe(100);
    });
  });
});
