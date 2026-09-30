import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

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
describe('AdminContent (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const suffix = Date.now().toString(36);
  const password = 'e2ePass123';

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
        passwordHash: await bcrypt.hash(password, 10),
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
    } = {},
  ): Promise<number> {
    const d = await prisma.drama.create({
      data: {
        title: `E2E 剧 ${suffix}`,
        cover: '',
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
      epNo?: number;
    } = {},
  ): Promise<number> {
    const ep = await prisma.dramaEpisode.create({
      data: {
        dramaId,
        epNo: over.epNo ?? 1,
        auditStatus: over.auditStatus ?? 'DRAFT',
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
    // ⚠️ 顺序：日志 → 剧集 → 剧 → 管理员（外键都是 Restrict）
    await prisma.adminOperationLog.deleteMany({
      where: { adminUserId: { in: adminIds } },
    });
    await prisma.dramaEpisode.deleteMany({
      where: { dramaId: { in: dramaIds } },
    });
    await prisma.dramaTag.deleteMany({ where: { dramaId: { in: dramaIds } } });
    await prisma.dramaAuditLog.deleteMany({
      where: { dramaId: { in: dramaIds } },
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
      ];

      for (const [method, path, body] of probes) {
        const res = await request(app.getHttpServer())
          [method as 'post'](path)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(body ?? {});
        expect(res.body.code, `${method.toUpperCase()} ${path}`).toBe(20102);
      }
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
      const ids = (res.body.data.list as Array<{ id: number }>).map((d) => d.id);
      expect(ids).toContain(dramaAId);
      expect(ids).not.toContain(otherDrama);
    });

    it('超管能看到所有人的剧', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas?pageSize=100`)
        .set('Authorization', `Bearer ${superToken}`);
      const ids = (res.body.data.list as Array<{ id: number }>).map((d) => d.id);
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
        .send({ cover: `cover/${creatorAId}/definitely-not-exist-${suffix}.jpg` });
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

  // ══════════════════════════ 删除 ══════════════════════════

  describe('删除（5.9 / 5.12）', () => {
    it('删除 `DRAFT` 的剧 → 成功，剧集一并清理', async () => {
      const id = await seedDrama(creatorAId);
      await seedEpisode(id);
      const res = await request(app.getHttpServer())
        .delete(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(0);
      expect(await prisma.dramaEpisode.count({ where: { dramaId: id } })).toBe(0);
    });

    it.each(['PENDING', 'APPROVED'] as const)('删除 %s 的剧 → 20410', async (status) => {
      const id = await seedDrama(creatorAId, { auditStatus: status });
      const res = await request(app.getHttpServer())
        .delete(`${API}/dramas/${id}`)
        .set('Authorization', `Bearer ${creatorAToken}`);
      expect(res.body.code).toBe(20410);
    });

    it('⚠️ 有**收藏**但没人付费的剧也删不掉（零解锁不够，必须零用户数据）', async () => {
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
      expect(res.body.code).toBe(20409);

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

    it('从未播出过的集可以删', async () => {
      const id = await seedDrama(creatorAId);
      const epId = await seedEpisode(id, { approvedAt: null });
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
      await seedEpisode(id, { epNo: 1, auditStatus: 'APPROVED', approvedAt: new Date() });
      const rejectedEp = await seedEpisode(id, { epNo: 2, auditStatus: 'REJECTED' });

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
