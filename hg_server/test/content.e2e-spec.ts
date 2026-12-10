import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CosService } from '../src/common/storage/cos.service.js';
import { hashPassword, randomPassword } from './support/fixtures.js';

/**
 * b03-content 批 1 的 e2e（剧 / 剧集 CRUD）。
 *
 * ⚠️ **断言重点在权限与归属，不在「CRUD 能不能跑通」**：
 *
 * 1. **`ADMIN` 对内容生产零写权限。** `RolesGuard` 是 **fail-open** 的 ——
 *    没标 `@RequireRole` 就放行，而本模块的读接口对 ADMIN 开放。
 *    所以「逐方法标注」漏一个，有审核权的人就能建剧传片（自己传、自己审）。
 *    下面遍历**全部**写接口。
 * 2. **剧集级接口的归属。** `PUT/DELETE /episodes/:id` 的路径里**没有
 *    `dramaId`** —— 只测剧级的越权会让「集级漏校验」漏网。
 * 3. **可编辑性矩阵的判据是 `publishedAt` 还是 `auditStatus`。**
 *    两者会分叉，端到端各测一条。
 *
 * 用例自带账号与剧集，不依赖 `npm run seed`。
 */
// ⚠️ 本 spec 连的是**远程** MySQL，一个用例动辄十几次往返 —— 5s 会掐断
//    进行中的请求，而**掐断留下的数据库行锁会把 `afterAll` 也堵死**。
//    只给这个文件放宽，不动全局配置（见 `vitest.config.e2e.ts` 的说明）。
// ⚠️ **`hookTimeout` 不能写在 `describe` 的 options 里** —— vitest 4 的
//    `SuiteOptions` 只 extends `TestOptions`（`timeout` / `retry` / `tags` …），
//    没有 `hookTimeout`。写了不报运行时错，但被**静默忽略**，
//    且让 `tsc --noEmit` 在这一行变红（`nest build` 排除了 `test/`，
//    所以一直没被发现）。hook 超时由 `vitest.config.e2e.ts` 统一设置。
describe('AdminContent (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cos: CosService;

  /** 本用例上传到 COS 的封面键，跑完清理 */
  const uploadedCovers: string[] = [];

  /**
   * 造一个**真实存在**的封面对象。
   *
   * ⚠️ 必须真的传上去 —— `20403` 的判据是「问 COS 这个对象在不在」，
   * 随便填一个路径会被判成「封面不存在」，那条用例就测不到它想测的东西。
   */
  const suffix = Date.now().toString(36);
  const password = randomPassword();

  /**
   * 造一个**真实存在**的封面对象，返回它的桶内相对路径。
   *
   * ⚠️ 必须真的传上去 —— `20403` 的判据是「问 COS 这个对象在不在」，
   * 随便填一个路径会被判成「封面不存在」，那些用例就测不到它们想测的东西。
   */
  async function makeCover(): Promise<string> {
    const key = `cover/${creatorAId}/e2e-${suffix}-${uploadedCovers.length}.jpg`;
    await cos.putObject(key, Buffer.from('fake-image-bytes'), 'image/jpeg');
    uploadedCovers.push(key);
    return key;
  }

  const API = '/api/admin/content';

  const adminIds: number[] = [];
  const dramaIds: number[] = [];

  let superToken = '';
  let adminToken = '';
  let creatorAToken = '';
  let creatorAId = 0;
  let creatorBToken = '';
  let creatorBId = 0;

  /** creatorA 的剧 */
  let dramaAId = 0;

  async function makeAccount(
    role: 'SUPER_ADMIN' | 'ADMIN' | 'CREATOR',
    tag: string,
  ) {
    const created = await prisma.adminUser.create({
      data: {
        username: `b03_${tag}_${suffix}`,
        passwordHash: await hashPassword(password),
        nickname: `B03 ${tag}`,
        role,
        status: 'ACTIVE',
        passwordChangedAt: null,
      },
    });
    adminIds.push(created.id);
    return created;
  }

  async function login(username: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/admin/auth/login')
      .send({ username, password })
      .expect(200);
    expect(res.body.code, `登录 ${username} 失败`).toBe(0);
    return res.body.data.token as string;
  }

  /** 直接写库造一部剧（不走接口，好控制状态） */
  async function seedDrama(
    creatorId: number,
    over: {
      auditStatus?: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED';
      shelfStatus?: 'ONLINE' | 'OFFLINE';
      publishedAt?: Date | null;
      cover?: string;
      categoryId?: number | null;
      freeEpisodeCount?: number;
    } = {},
  ): Promise<number> {
    const d = await prisma.drama.create({
      data: {
        title: `E2E 剧 ${suffix}`,
        cover: over.cover ?? '',
        categoryId: over.categoryId ?? null,
        freeEpisodeCount: over.freeEpisodeCount ?? 2,
        creatorId,
        auditStatus: over.auditStatus ?? 'DRAFT',
        shelfStatus: over.shelfStatus ?? 'OFFLINE',
        publishedAt: over.publishedAt ?? null,
        episodePriceCoin: 8,
      },
    });
    dramaIds.push(d.id);
    return d.id;
  }

  async function seedEpisode(
    dramaId: number,
    over: {
      approvedAt?: Date | null;
      auditStatus?: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED';
      shelfStatus?: 'ONLINE' | 'OFFLINE';
      mediaStatus?: 'PENDING' | 'UPLOADING' | 'READY' | 'INVALID';
      epNo?: number;
      videoUrl?: string | null;
    } = {},
  ): Promise<number> {
    const ep = await prisma.dramaEpisode.create({
      data: {
        dramaId,
        epNo: over.epNo ?? 1,
        auditStatus: over.auditStatus ?? 'DRAFT',
        shelfStatus: over.shelfStatus ?? 'OFFLINE',
        mediaStatus: over.mediaStatus ?? 'PENDING',
        videoUrl: over.videoUrl === undefined ? null : over.videoUrl,
        approvedAt: over.approvedAt ?? null,
      },
    });
    return ep.id;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);

    prisma = app.get(PrismaService);
    cos = app.get(CosService);

    const sup = await makeAccount('SUPER_ADMIN', 'super');
    const adm = await makeAccount('ADMIN', 'admin');
    const creatorA = await makeAccount('CREATOR', 'creatorA');
    const creatorB = await makeAccount('CREATOR', 'creatorB');
    creatorAId = creatorA.id;
    creatorBId = creatorB.id;

    superToken = await login(sup.username);
    adminToken = await login(adm.username);
    creatorAToken = await login(creatorA.username);
    creatorBToken = await login(creatorB.username);

    dramaAId = await seedDrama(creatorAId);
  });

  afterAll(async () => {
    // 先清 COS 上造的封面（不删会污染桶）
    for (const key of uploadedCovers) {
      await cos.deleteObject(key).catch(() => undefined);
    }
    // ⚠️ 顺序：日志 → 剧集 → 剧 → 管理员（外键都是 Restrict）
    await prisma.adminOperationLog.deleteMany({
      where: { adminUserId: { in: adminIds } },
    });
    await prisma.dramaEpisode.deleteMany({
      where: { dramaId: { in: dramaIds } },
    });
    await prisma.dramaTag.deleteMany({ where: { dramaId: { in: dramaIds } } });
    // ⚠️ **两个条件都要** —— `drama_audit_log` 除了 `dramaId` 还有
    //    `auditorId` 指向 `admin_user`（RESTRICT）。只按 `dramaId` 删的话，
    //    「测试管理员审核了**不属于本文件**的剧」留下的那些日志会活下来，
    //    把下面的 `adminUser.deleteMany` 卡在 `P2003` —— 而 `afterAll` 是
    //    一串无保护的 `await`，一失败就跳过后续全部清理。
    //    （实测：每跑一轮 e2e 就留下 4 个管理员账号。）
    await prisma.dramaAuditLog.deleteMany({
      where: {
        OR: [{ dramaId: { in: dramaIds } }, { auditorId: { in: adminIds } }],
      },
    });
    await prisma.drama.deleteMany({ where: { id: { in: dramaIds } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: adminIds } } });
    await app.close();
  });

  // ══════════════════════════ 权限 ══════════════════════════

  describe('⚠️ 模块权限：ADMIN 对内容生产零写权限', () => {
    /**
     * ⚠️ **这条守的是「每个写接口都要标 `@RequireRole`」。**
     * `RolesGuard` 是 fail-open 的 —— 漏标一个，ADMIN 就能建剧传片。
     * 遍历**全部**写接口，漏标哪个都会红。
     */
    it('ADMIN 访问任意写接口都是 20102', async () => {
      const probes: Array<[string, string, object?]> = [
        ['post', `${API}/dramas`, { title: 'x' }],
        ['put', `${API}/dramas/${dramaAId}`, { title: 'x' }],
        ['delete', `${API}/dramas/${dramaAId}`],
        ['post', `${API}/dramas/${dramaAId}/episodes`, { title: 'x' }],
        ['put', `${API}/episodes/1`, { title: 'x' }],
        ['delete', `${API}/episodes/1`],
        // ── 批 2 ──
        ['post', `${API}/dramas/${dramaAId}/submit`],
        ['post', `${API}/dramas/${dramaAId}/withdraw`],
        ['put', `${API}/dramas/${dramaAId}/shelf`, { shelfStatus: 'OFFLINE' }],
        [
          'put',
          `${API}/dramas/${dramaAId}/finish`,
          { finishStatus: 'FINISHED' },
        ],
        [
          'put',
          `${API}/dramas/${dramaAId}/free-episodes`,
          { freeEpisodeCount: 0 },
        ],
        ['post', `${API}/episodes/submit`, { ids: [1] }],
        [
          'put',
          `${API}/dramas/${dramaAId}/episodes/reorder`,
          { episodeIds: [1] },
        ],
      ];

      for (const [method, path, body] of probes) {
        const res = await request(app.getHttpServer())
          [method as 'post'](path)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(body ?? {});

        // ⚠️ **守卫失灵时 `POST /dramas` 会真的建出一部剧**（那正是探针的用途），
        //    不登记的话 `afterAll` 删不掉它，会跨轮累积 —— 而且没有任何唯一
        //    约束拦得住同名剧。这与 `taxonomy.e2e-spec.ts` 里修的是同一类问题。
        //    （同循环里的 `POST /dramas/:id/episodes` 会建集，但它靠
        //    `dramaEpisode.deleteMany({ dramaId: { in: dramaIds } })` 兜住了。）
        const createdId = res.body?.data?.id;
        if (path.endsWith('/dramas') && typeof createdId === 'number') {
          dramaIds.push(createdId);
        }

        expect(res.body.code, `${method.toUpperCase()} ${path}`).toBe(20102);
      }
    });

    /**
     * ⚠️ **`sort` 是本模块唯一给 ADMIN 的写接口**，也是 `RolesGuard`
     * fail-open 之下唯一能拦住**创作者**的地方 —— 所以两个方向都要测。
     *
     * 它在 `c04-feed` 的推荐流打分里是人工加权项：创作者自己调等于
     * 给自己加曝光，且字段一旦对创作者开放，所有人都会拉满、权重失效。
     */
    it('⚠️ ADMIN 调 `sort` → **成功**（它属运营配置，不属内容生产）', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${dramaAId}/sort`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ sort: 42 });
      expect(res.body.code).toBe(0);
      expect(res.body.data.sort).toBe(42);
    });

    it('⚠️ **CREATOR 调 `sort` → 20102**（不许给自己刷曝光）', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${dramaAId}/sort`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ sort: 9999 });
      expect(res.body.code).toBe(20102);
    });

    it('ADMIN **可以**读列表与详情（内容只读是允许的）', async () => {
      for (const path of [`${API}/dramas`, `${API}/dramas/${dramaAId}`]) {
        const res = await request(app.getHttpServer())
          .get(path)
          .set('Authorization', `Bearer ${adminToken}`);
        expect(res.body.code, path).toBe(0);
      }
    });

    it('CREATOR 对写接口畅通（不是一刀切）', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${dramaAId}`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ title: '改过的标题' });
      expect(res.body.code).toBe(0);
      expect(res.body.data.title).toBe('改过的标题');
    });

    it('未登录一律 20003', async () => {
      const res = await request(app.getHttpServer()).get(`${API}/dramas`);
      expect(res.body.code).toBe(20003);
    });
  });

  // ══════════════════════════ 归属隔离 ══════════════════════════

  describe('⚠️ 归属隔离：剧级与剧集级**都要**校验', () => {
    it('creatorB 拿 creatorA 的剧 → 读/改/删/加集 全部 20401', async () => {
      const probes: Array<[string, string, object?]> = [
        ['get', `${API}/dramas/${dramaAId}`],
        ['put', `${API}/dramas/${dramaAId}`, { title: 'x' }],
        ['delete', `${API}/dramas/${dramaAId}`],
        ['post', `${API}/dramas/${dramaAId}/episodes`, { title: 'x' }],
        ['get', `${API}/dramas/${dramaAId}/episodes`],
      ];

      for (const [method, path, body] of probes) {
        const res = await request(app.getHttpServer())
          [method as 'get'](path)
          .set('Authorization', `Bearer ${creatorBToken}`)
          .send(body ?? {});
        expect(res.body.code, `${method} ${path}`).toBe(20401);
      }
    });

    /**
     * ⚠️ **这一条是剧集级独有的。** `PUT/DELETE /episodes/:id` 的路径里
     * 没有 `dramaId`，`loadOwnedDrama` 覆盖不到 —— 只测剧级越权会让它漏网。
     * 返回码是 `20416` 而不是 `20401`（后者是剧级的）。
     */
    it('creatorB 拿 creatorA 的 **episodeId** → 改/删 都是 20416', async () => {
      const epId = await seedEpisode(dramaAId);

      for (const method of ['put', 'delete'] as const) {
        const res = await request(app.getHttpServer())
          [method](`${API}/episodes/${epId}`)
          .set('Authorization', `Bearer ${creatorBToken}`)
          .send({ title: 'x' });
        expect(res.body.code, method).toBe(20416);
      }

      // 而且**真的没被改掉**
      const after = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: epId },
      });
      expect(after.title).toBeNull();
    });

    it('剧集不存在 → 20416（与「不是你的」同码，不泄露存在性）', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/episodes/999999999`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ title: 'x' });
      expect(res.body.code).toBe(20416);
    });

    it('创作者只看到自己的剧', async () => {
      const otherDrama = await seedDrama(creatorBId);
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas?pageSize=100`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      const ids = (res.body.data.list as Array<{ id: number }>).map(
        (d) => d.id,
      );
      expect(ids).toContain(dramaAId);
      expect(ids).not.toContain(otherDrama);
    });

    it('超管能看到所有人的剧', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas?pageSize=100`)
        .set('Authorization', `Bearer ${superToken}`);
      const ids = (res.body.data.list as Array<{ id: number }>).map(
        (d) => d.id,
      );
      expect(ids).toContain(dramaAId);
    });
  });

  // ══════════════════════════ 可编辑性 ══════════════════════════

  describe('⚠️ 可编辑性矩阵（5.1）', () => {
    it('`PENDING` 时改标题 → 20410', async () => {
      const id = await seedDrama(creatorAId, { auditStatus: 'PENDING' });
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ title: 'x' });
      expect(res.body.code).toBe(20410);
    });

    it('在架（`APPROVED + ONLINE`）时改标题 → 20410', async () => {
      const id = await seedDrama(creatorAId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        publishedAt: new Date(),
      });
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ title: 'x' });
      expect(res.body.code).toBe(20410);
    });

    /**
     * ⚠️ **判据是 `publishedAt` 不是 `auditStatus`。**
     * 「下架 → 撤回」后剧会变 `DRAFT`，但那时**可能已有用户付过费** ——
     * 用当前状态判断会得出「撤回后就能改价」的错误结论。
     */
    it('⚠️ 曾经上线过 + 已撤回（DRAFT）→ 改价仍 20411', async () => {
      const id = await seedDrama(creatorAId, {
        auditStatus: 'DRAFT',
        shelfStatus: 'OFFLINE',
        publishedAt: new Date(),
      });
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodePriceCoin: 20 });
      expect(res.body.code).toBe(20411);
    });

    // ⚠️ 用**合法取值**（`episodePriceCoin` 有 `@Min(1)`，传 0 会被 DTO
    //    拦成 10001，那就测不到状态锁了）
    it.each([
      ['episodePriceCoin', { episodePriceCoin: 100 }],
      ['freeEpisodeCount', { freeEpisodeCount: 999 }],
    ] as const)(
      '⚠️ `PENDING` + 从未上线过 → 改 %s 也报 20410（硬规则 1「全字段锁定」）',
      async (_, dto) => {
        // 早期实现把内容组与钱组当成互斥判据，PENDING 且 publishedAt 为 null
        // 时钱组完全不受锁 —— 创作者能在审核期间把定价改成 0，
        // 而一旦通过，publishedAt 落库、定价被硬规则 2 永久锁死
        const id = await seedDrama(creatorAId, { auditStatus: 'PENDING' });
        const res = await request(app.getHttpServer())
          .put(`${API}/dramas/${id}`)
          .set('Authorization', `Bearer ${creatorAToken}`)
          .send(dto);
        expect(res.body.code).toBe(20410);

        const after = await prisma.drama.findUniqueOrThrow({ where: { id } });
        expect(after.episodePriceCoin).toBe(8);
      },
    );

    it('⚠️ 上线后改免费集数报 **20410**（不是 20411）', async () => {
      const id = await seedDrama(creatorAId, {
        auditStatus: 'DRAFT',
        publishedAt: new Date(),
      });
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ freeEpisodeCount: 5 });
      expect(res.body.code).toBe(20410);
    });

    it('从未上线过 → 可以改价', async () => {
      const id = await seedDrama(creatorAId);
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodePriceCoin: 20 });
      expect(res.body.code).toBe(0);
      expect(res.body.data.episodePriceCoin).toBe(20);
    });
  });

  // ══════════════════════════ 封面 ══════════════════════════

  describe('封面契约（5.3.1）', () => {
    it('外域地址 → 20403', async () => {
      const id = await seedDrama(creatorAId);
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ cover: 'https://evil.example.com/x.jpg' });
      expect(res.body.code).toBe(20403);
    });

    it('盗用别人的前缀 → 20403', async () => {
      const id = await seedDrama(creatorAId);
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ cover: `cover/${creatorBId}/a.jpg` });
      expect(res.body.code).toBe(20403);
    });

    it('⚠️ 自己前缀但对象不存在 → 20403（这一条真的问了 COS）', async () => {
      // 本机配了真实 COS（e2e 的其它用例依赖它），所以这个对象确实不存在
      const id = await seedDrama(creatorAId);
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({
          cover: `cover/${creatorAId}/definitely-not-exist-${suffix}.jpg`,
        });
      expect(res.body.code).toBe(20403);
    });
  });

  // ══════════════════════════ 剧集生命周期 ══════════════════════════

  describe('剧集：新增 / 编号 / totalEpisodes', () => {
    it('新增集的出生状态是 DRAFT + OFFLINE + mediaStatus=PENDING', async () => {
      const id = await seedDrama(creatorAId);
      const res = await request(app.getHttpServer())
        .post(`${API}/dramas/${id}/episodes`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ title: '第 1 集' });

      expect(res.body.code).toBe(0);
      expect(res.body.data).toMatchObject({
        auditStatus: 'DRAFT',
        shelfStatus: 'OFFLINE',
        mediaStatus: 'PENDING',
        epNo: 1,
        approvedAt: null,
      });
    });

    it('⚠️ `epNo` 由服务端递增，客户端传什么都被剥掉', async () => {
      const id = await seedDrama(creatorAId);
      const send = (body: object) =>
        request(app.getHttpServer())
          .post(`${API}/dramas/${id}/episodes`)
          .set('Authorization', `Bearer ${creatorAToken}`)
          .send(body);

      const first = await send({ title: 'a' });
      // DTO 里没有 epNo，whitelist 会剥掉它
      const second = await send({ title: 'b', epNo: 999 });

      expect(first.body.data.epNo).toBe(1);
      expect(second.body.data.epNo).toBe(2);
    });

    // ⚠️ 显式放宽超时：每次 `createEpisode` 要跑约 11 次数据库往返
    //    （归属查询 + 分配 epNo 的事务 + 重算 totalEpisodes/recompute 的事务），
    //    而 e2e 连的是**远程** MySQL。三个串行创建超过默认的 5s，
    //    这是环境特征，不是产品问题。
    it('⚠️ 新增集后 `totalEpisodes` 被重算', { timeout: 30_000 }, async () => {
      const id = await seedDrama(creatorAId);
      for (let i = 0; i < 3; i++) {
        await request(app.getHttpServer())
          .post(`${API}/dramas/${id}/episodes`)
          .set('Authorization', `Bearer ${creatorAToken}`)
          .send({});
      }
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.data.totalEpisodes).toBe(3);
    });

    it('⚠️ 删除集后 `totalEpisodes` 被重算', async () => {
      const id = await seedDrama(creatorAId);
      const ep = await request(app.getHttpServer())
        .post(`${API}/dramas/${id}/episodes`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({});

      await request(app.getHttpServer())
        .delete(`${API}/episodes/${ep.body.data.id}`)
        .set('Authorization', `Bearer ${creatorAToken}`);

      const res = await request(app.getHttpServer())
        .get(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.data.totalEpisodes).toBe(0);
    });

    it('剧在审核中时新增集 → 20410', async () => {
      const id = await seedDrama(creatorAId, { auditStatus: 'PENDING' });
      const res = await request(app.getHttpServer())
        .post(`${API}/dramas/${id}/episodes`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({});
      expect(res.body.code).toBe(20410);
    });

    it('⚠️ 在架的剧**可以**新增集（唯一被允许的「已上线后直接变更」）', async () => {
      const id = await seedDrama(creatorAId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        publishedAt: new Date(),
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/dramas/${id}/episodes`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({});
      expect(res.body.code).toBe(0);
    });
  });

  // ══════════════════════════ 状态流转（批 2）══════════════════════════

  describe('withdraw（5.5）', () => {
    it('⚠️ `PENDING` 的剧可撤回 → **剧与集都回到 DRAFT**', async () => {
      const id = await seedDrama(creatorAId, { auditStatus: 'PENDING' });
      const epId = await seedEpisode(id, { auditStatus: 'PENDING' });

      const res = await request(app.getHttpServer())
        .post(`${API}/dramas/${id}/withdraw`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(0);

      const drama = await prisma.drama.findUniqueOrThrow({ where: { id } });
      const ep = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: epId },
      });
      expect(drama.auditStatus).toBe('DRAFT');
      // ⚠️ 只改剧不改集的话，重新提审时审核员看到的集状态是错的
      expect(ep.auditStatus).toBe('DRAFT');
      expect(ep.shelfStatus).toBe('OFFLINE');
    });

    it('⚠️ `APPROVED + ONLINE` → `20412`（要先下架）', async () => {
      const id = await seedDrama(creatorAId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/dramas/${id}/withdraw`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(20412);
    });

    it('⚠️ **`REJECTED + OFFLINE` 也能撤回**（重审被驳后的唯一出路）', async () => {
      // 漏掉这条会让「下架重审被驳回」变成死胡同：集被锁定改不了、
      // 删不掉、重新提交只会再被驳回一次 —— 整部剧作废
      const id = await seedDrama(creatorAId, {
        auditStatus: 'REJECTED',
        shelfStatus: 'OFFLINE',
        publishedAt: new Date(),
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/dramas/${id}/withdraw`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(0);
    });

    it('⚠️ 撤回**不清 `publishedAt`**（定价锁定靠它判断「曾经上线过」）', async () => {
      const when = new Date('2026-01-01T00:00:00Z');
      const id = await seedDrama(creatorAId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'OFFLINE',
        publishedAt: when,
      });
      await request(app.getHttpServer())
        .post(`${API}/dramas/${id}/withdraw`)
        .set('Authorization', `Bearer ${creatorAToken}`);

      const after = await prisma.drama.findUniqueOrThrow({ where: { id } });
      expect(after.publishedAt?.toISOString()).toBe(when.toISOString());
    });
  });

  describe('shelf 上下架（5.10）', () => {
    it('⚠️ **下架必须联动剧集**（否则下架后内容照播）', async () => {
      const id = await seedDrama(creatorAId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });
      const epId = await seedEpisode(id, {
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });

      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}/shelf`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ shelfStatus: 'OFFLINE' });
      expect(res.body.code).toBe(0);

      const ep = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: epId },
      });
      expect(ep.shelfStatus).toBe('OFFLINE');
    });

    it('⚠️ 重新上架**只恢复 `auditStatus = APPROVED` 的集**', async () => {
      // 用 `approvedAt` 判会把被举报下架的违规集一起恢复上线
      const id = await seedDrama(creatorAId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'OFFLINE',
      });
      const good = await seedEpisode(id, {
        epNo: 1,
        auditStatus: 'APPROVED',
        approvedAt: new Date(),
        shelfStatus: 'OFFLINE',
      });
      // 被举报处置过的集：`approvedAt` 非空，但 `auditStatus` 是 REJECTED
      const reported = await seedEpisode(id, {
        epNo: 2,
        auditStatus: 'REJECTED',
        approvedAt: new Date(),
        shelfStatus: 'OFFLINE',
      });

      await request(app.getHttpServer())
        .put(`${API}/dramas/${id}/shelf`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ shelfStatus: 'ONLINE' });

      const goodEp = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: good },
      });
      const badEp = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: reported },
      });
      expect(goodEp.shelfStatus).toBe('ONLINE');
      expect(badEp.shelfStatus).toBe('OFFLINE'); // ← 举报处置没有被推翻
    });

    it('⚠️ 未过审的剧不能上架 → `20410`（防「在架但打不开」）', async () => {
      const id = await seedDrama(creatorAId, { auditStatus: 'DRAFT' });
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}/shelf`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ shelfStatus: 'ONLINE' });
      expect(res.body.code).toBe(20410);
    });
  });

  describe('reorder（5.8 的三个坑）', () => {
    async function threeEpisodes(dramaId: number) {
      return [
        await seedEpisode(dramaId, { epNo: 1 }),
        await seedEpisode(dramaId, { epNo: 2 }),
        await seedEpisode(dramaId, { epNo: 3 }),
      ];
    }

    it('合法重排 → `epNo` 按新顺序写回', async () => {
      const id = await seedDrama(creatorAId);
      const [a, b, c] = await threeEpisodes(id);

      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}/episodes/reorder`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodeIds: [c, a, b] });
      expect(res.body.code).toBe(0);

      const rows = await prisma.dramaEpisode.findMany({
        where: { dramaId: id },
        orderBy: { epNo: 'asc' },
        select: { id: true, epNo: true },
      });
      expect(rows.map((r) => r.id)).toEqual([c, a, b]);
      expect(rows.map((r) => r.epNo)).toEqual([1, 2, 3]);
    });

    it('⚠️ 坑 1：混入**别的剧**的 episodeId → `20410`，且别人的顺序没变', async () => {
      const mine = await seedDrama(creatorAId);
      const [a] = await threeEpisodes(mine);
      const other = await seedDrama(creatorBId);
      const [otherEp] = await threeEpisodes(other);

      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${mine}/episodes/reorder`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodeIds: [a, otherEp] });
      expect(res.body.code).toBe(20410);

      // ⚠️ 关键：**别人的集顺序没被改**
      const after = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: otherEp },
      });
      expect(after.epNo).toBe(1);
    });

    it('⚠️ 坑 2：id 少了一个 → `20410`（否则其余集永久留在偏移区间）', async () => {
      const id = await seedDrama(creatorAId);
      const [a, b] = await threeEpisodes(id);

      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}/episodes/reorder`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodeIds: [a, b] }); // 少了第三个
      expect(res.body.code).toBe(20410);
    });

    it('⚠️ 坑 3：重排后 `isFree` 跟着 `epNo` 走', async () => {
      const id = await seedDrama(creatorAId, { freeEpisodeCount: 1 });
      const [a, b, c] = await threeEpisodes(id);

      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}/episodes/reorder`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodeIds: [c, a, b] });
      expect(res.body.code).toBe(0);

      const rows = await prisma.dramaEpisode.findMany({
        where: { dramaId: id },
        orderBy: { epNo: 'asc' },
        select: { id: true, isFree: true },
      });
      // 免费窗口是「第 1 集」—— 重排后应该是 `c` 免费，而不是原来的 `a`
      expect(rows.map((r) => [r.id, r.isFree])).toEqual([
        [c, true],
        [a, false],
        [b, false],
      ]);
    });

    it('⚠️ 在架的剧不能重排 → `20410`', async () => {
      const id = await seedDrama(creatorAId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });
      const eps = await threeEpisodes(id);
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${id}/episodes/reorder`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodeIds: eps });
      expect(res.body.code).toBe(20410);
    });
  });

  describe('episodes/submit（增量集）', () => {
    it('⚠️ 剧不在架时提交增量集 → `20410`', async () => {
      const id = await seedDrama(creatorAId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'OFFLINE',
      });
      const epId = await seedEpisode(id, { auditStatus: 'DRAFT' });

      const res = await request(app.getHttpServer())
        .post(`${API}/episodes/submit`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ ids: [epId] });
      // 剧不在线时提交，审核员在任何入口都看不到这一集
      expect(res.body.code).toBe(20410);
    });

    it('⚠️ 混入别人的集 → 整体 `20416`，自己的也没被推进', async () => {
      const mine = await seedDrama(creatorAId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });
      const myEp = await seedEpisode(mine, { auditStatus: 'DRAFT' });
      const other = await seedDrama(creatorBId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });
      const otherEp = await seedEpisode(other, { auditStatus: 'DRAFT' });

      const res = await request(app.getHttpServer())
        .post(`${API}/episodes/submit`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ ids: [myEp, otherEp] });
      expect(res.body.code).toBe(20416);

      const after = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: myEp },
      });
      expect(after.auditStatus).toBe('DRAFT'); // 不能被部分推进
    });

    it('⚠️ 切片未就绪 → `20414`（报错而不是跳过）', async () => {
      const id = await seedDrama(creatorAId, {
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });
      const epId = await seedEpisode(id, {
        auditStatus: 'DRAFT',
        mediaStatus: 'PENDING',
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/episodes/submit`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ ids: [epId] });
      expect(res.body.code).toBe(20414);
    });
  });

  // ══════════════════════════ 删除 ══════════════════════════

  describe('删除（5.9 / 5.12）', () => {
    /**
     * ⚠️ **R1（产品口径 2026-10）：剧任何状态下都不允许删除。**
     *
     * 路由保留、行为**恒定拒绝**（`20424`）。参数化四种状态是这条规则的要点
     * —— 早期版本只拒 `PENDING` / `APPROVED`，`DRAFT` / `REJECTED` 可删。
     *
     * 这条用例同时是**数据零残留**的证明：拒绝发生在任何写操作之前，
     * 剧、剧集都必须原样还在（早期版本会在这里级联清库）。
     */
    it.each(['DRAFT', 'REJECTED', 'PENDING', 'APPROVED'] as const)(
      '删除 %s 的剧 → **20424**，且数据零残留',
      async (status) => {
        const id = await seedDrama(creatorAId, { auditStatus: status });
        await seedEpisode(id, { epNo: 1 });
        await seedEpisode(id, { epNo: 2 });

        const res = await request(app.getHttpServer())
          .delete(`${API}/dramas/${id}`)
          .set('Authorization', `Bearer ${creatorAToken}`);
        expect(res.body.code).toBe(20424);

        // ⚠️ 剧还在、集一条不少 —— 「删不掉」不能是「删了一半」
        expect(await prisma.drama.count({ where: { id } })).toBe(1);
        expect(
          await prisma.dramaEpisode.count({ where: { dramaId: id } }),
        ).toBe(2);
      },
    );

    it('⚠️ 有**收藏**的剧也报 `20424`（`20409` 已停用），且收藏原样保留', async () => {
      const id = await seedDrama(creatorAId);
      const user = await prisma.user.create({
        data: {
          username: `b03_u_${suffix}`,
          passwordHash: 'x',
          nickname: 'u',
        },
      });
      await prisma.userFavorite.create({
        data: { userId: user.id, dramaId: id },
      });

      const res = await request(app.getHttpServer())
        .delete(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(20424);

      // 恒定拒绝的路径不该碰用户数据
      expect(
        await prisma.userFavorite.count({ where: { userId: user.id } }),
      ).toBe(1);

      await prisma.userFavorite.deleteMany({ where: { userId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    });

    /**
     * ⚠️ **链①：`approvedAt` 非空即拒。** 这一条**同时是唯一能证明
     * `approvedAt` 真的被写进库的用例** —— s01 全文不读这个字段，
     * 换片路径证明不了它。b04 落地后要由它的 approve 分支写入。
     */
    it('⚠️ 播出过的集（`approvedAt` 非空）不能删 → 20413', async () => {
      const id = await seedDrama(creatorAId);
      // 直接写库构造：b04 尚未实现，没有接口能把它置成 APPROVED
      const epId = await seedEpisode(id, {
        approvedAt: new Date(),
        auditStatus: 'REJECTED', // 举报处置后的形态
      });

      const res = await request(app.getHttpServer())
        .delete(`${API}/episodes/${epId}`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(20413);
    });

    /**
     * ⚠️ **链① 的第二条判据：已过审即拒。**
     *
     * 只看 `approvedAt` 会放过「已过审但 `approvedAt` 尚未落库」的集
     * （写入端在 b04，这里直接造库态模拟那个窗口）。
     */
    it('⚠️ 已过审（`auditStatus = APPROVED`）但 `approvedAt` 为 null 的集 → 20413', async () => {
      const id = await seedDrama(creatorAId);
      const epId = await seedEpisode(id, {
        auditStatus: 'APPROVED',
        approvedAt: null,
      });

      const res = await request(app.getHttpServer())
        .delete(`${API}/episodes/${epId}`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(20413);
    });

    it('⚠️ 链① 先于链③ —— 播出过的集即使 `PENDING` 也报 20413', async () => {
      const id = await seedDrama(creatorAId);
      const epId = await seedEpisode(id, {
        approvedAt: new Date(),
        auditStatus: 'PENDING',
      });
      const res = await request(app.getHttpServer())
        .delete(`${API}/episodes/${epId}`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(20413);
    });

    it('未过审且从未播出过的集仍可删', async () => {
      const id = await seedDrama(creatorAId);
      const epId = await seedEpisode(id, {
        auditStatus: 'DRAFT',
        approvedAt: null,
      });
      const res = await request(app.getHttpServer())
        .delete(`${API}/episodes/${epId}`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(0);
    });

    /**
     * ⚠️ **产品规则（2026-09-30）：上线必须经过审核。**
     *
     * 反例：剧有 E1(已过审)、E2(被驳回)，剧是 `REJECTED`。创作者删掉 E2 →
     * 计数变成 approved=1、其余全 0 → 若允许发布，剧会**自动上线**，
     * 而 §5.4 的六项提交前置一道都没跑；`publishedAt` 一落库，
     * 定价又被硬规则 2 永久锁死。**删一集不该产生不可逆的副作用。**
     */
    it('⚠️ **删掉最后一个被驳回的集，剧不会自动上线**', async () => {
      const id = await seedDrama(creatorAId, { auditStatus: 'REJECTED' });
      // 一集已过审、一集被驳回（b04 未实现，直接造库态）
      await seedEpisode(id, {
        epNo: 1,
        auditStatus: 'APPROVED',
        approvedAt: new Date(),
      });
      const rejectedEp = await seedEpisode(id, {
        epNo: 2,
        auditStatus: 'REJECTED',
      });

      const res = await request(app.getHttpServer())
        .delete(`${API}/episodes/${rejectedEp}`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(0);

      const after = await prisma.drama.findUniqueOrThrow({ where: { id } });
      expect(after.auditStatus).toBe('REJECTED');
      expect(after.shelfStatus).toBe('OFFLINE');
      // ⚠️ 关键：`publishedAt` 必须还是 null —— 一旦落库定价就永久锁死
      expect(after.publishedAt).toBeNull();
    });

    /**
     * ⚠️ **这一条是 `allowPublish` 的另一半** —— 上面的删除用例证明
     * 「删集不能让剧上线」，这条证明「提交可以让剧上线」。
     * 两者合起来才是「上线必须经过显式发布意图」。
     */
    it('⚠️ **重新 submit 能让剧上线**（删集后的唯一出路，且跑完整六项前置）', async () => {
      const cover = await makeCover();
      const id = await seedDrama(creatorAId, {
        auditStatus: 'REJECTED',
        cover,
        // ⚠️ 只有 1 集，`freeEpisodeCount` 必须 ≤ 1 —— 默认值 2 会先撞 `20406`
        freeEpisodeCount: 1,
        categoryId: null, // 故意留空，先撞 20407
      });
      await seedEpisode(id, {
        epNo: 1,
        auditStatus: 'APPROVED',
        approvedAt: new Date(),
        mediaStatus: 'READY',
        videoUrl: 'hls/1/1/x/index.m3u8',
      });

      const submit = () =>
        request(app.getHttpServer())
          .post(`${API}/dramas/${id}/submit`)
          .set('Authorization', `Bearer ${creatorAToken}`);

      // ① 没分类 → 20407（证明提交**真的**跑了六项前置，不是空转）
      expect((await submit()).body.code).toBe(20407);

      // ② 补上分类 → 全部集已过审 → **直接上线**
      await prisma.drama.update({ where: { id }, data: { categoryId: 1 } });
      const ok = await submit();
      expect(ok.body.code).toBe(0);
      expect(ok.body.data.auditStatus).toBe('APPROVED');
      expect(ok.body.data.shelfStatus).toBe('ONLINE');
      expect(ok.body.data.publishedAt).not.toBeNull();
    });

    it('⚠️ 提交会跑「切片就绪」校验 → 20404 且带 `data.episodeIds`', async () => {
      const cover = await makeCover();
      const id = await seedDrama(creatorAId, {
        cover,
        categoryId: 1,
        freeEpisodeCount: 1,
      });
      await seedEpisode(id, { epNo: 1, mediaStatus: 'PENDING' }); // 没传片

      const res = await request(app.getHttpServer())
        .post(`${API}/dramas/${id}/submit`)
        .set('Authorization', `Bearer ${creatorAToken}`);

      expect(res.body.code).toBe(20404);
      expect(res.body.data.episodeIds).toHaveLength(1);
    });

    it('⚠️ 删集**不会**删掉 `drama_audit_log`（外键 SET NULL，日志要保留）', async () => {
      const id = await seedDrama(creatorAId);
      const epId = await seedEpisode(id);
      await prisma.dramaAuditLog.create({
        data: {
          dramaId: id,
          episodeId: epId,
          auditorId: creatorAId,
          action: 'REJECTED',
          remark: '举报处置：画面违规',
        },
      });

      await request(app.getHttpServer())
        .delete(`${API}/episodes/${epId}`)
        .set('Authorization', `Bearer ${creatorAToken}`);

      const logs = await prisma.dramaAuditLog.findMany({
        where: { dramaId: id },
      });
      expect(logs).toHaveLength(1);
      // `episodeId` 被 SET NULL，但记录本身与理由都还在
      expect(logs[0]!.episodeId).toBeNull();
      expect(logs[0]!.remark).toBe('举报处置：画面违规');
    });
  });
});
