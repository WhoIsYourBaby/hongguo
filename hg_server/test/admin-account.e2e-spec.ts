import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword, randomPassword } from './support/fixtures.js';

/**
 * b02 后台账号管理全链路 e2e。
 *
 * ⚠️ **本模块是「发号」模块** —— 它创建能进后台的账号、能重置密码。
 * 所以这里的断言重点是**权限边界**，不是 CRUD 能不能跑通：
 * 谁能建什么角色、谁能碰谁、超管之间能不能互相操作。
 *
 * 用例**自带账号**，不依赖 `npm run seed`（同 `auth.e2e-spec.ts` 的理由）。
 */
// ⚠️ 与 audit / content / taxonomy / play / trade / user-* 同级重 spec 一致，放宽到 30s。
//    本文件 852 行、用例动辄十几次远程 MySQL 往返，用全局默认的 5s 会偶发超时
//    （实测：「重置密码后可登录」「操作自己 → 20301」两条在库慢时超 5s 而红，
//     但逻辑本身没问题 —— 单独重跑即过）。5s 只适合轻量 spec。
describe('AdminAccount (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const suffix = Date.now().toString(36);
  const password = randomPassword();
  const admResetPassword = randomPassword();
  const newPassword = randomPassword();
  const resetPassword = randomPassword();

  /** 本用例创建的全部 admin_user id，跑完清理 */
  const createdIds: number[] = [];

  const API = '/api/admin/account';

  /** 两个超管 —— 用来验证「超管之间不能互相操作」 */
  let superTokenA = '';
  let superAId = 0;
  let superBId = 0;
  /** 一个普通 ADMIN 的 token —— 用来验证模块门禁 */
  let adminToken = '';
  let adminId = 0;
  /** 一个 CREATOR 的 token */
  let creatorToken = '';
  let creatorId = 0;

  async function makeAccount(
    role: 'SUPER_ADMIN' | 'ADMIN' | 'CREATOR',
    tag: string,
  ) {
    const created = await prisma.adminUser.create({
      data: {
        username: `b02_${tag}_${suffix}`,
        passwordHash: await hashPassword(password),
        nickname: `E2E ${tag}`,
        role,
        status: 'ACTIVE',
        passwordChangedAt: null,
      },
    });
    createdIds.push(created.id);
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

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);

    prisma = app.get(PrismaService);

    const superA = await makeAccount('SUPER_ADMIN', 'superA');
    const superB = await makeAccount('SUPER_ADMIN', 'superB');
    const admin = await makeAccount('ADMIN', 'admin');
    const creator = await makeAccount('CREATOR', 'creator');

    superAId = superA.id;
    superBId = superB.id;
    adminId = admin.id;
    creatorId = creator.id;

    superTokenA = await login(superA.username);
    adminToken = await login(admin.username);
    creatorToken = await login(creator.username);
  });

  afterAll(async () => {
    // ⚠️ 必须先删日志：`admin_operation_log.adminUserId` 是 Restrict 外键
    await prisma.adminOperationLog.deleteMany({
      where: { adminUserId: { in: createdIds } },
    });
    // 用例里若创建过剧，也要先删 —— 这里没有，但保持顺序习惯
    await prisma.adminUser.deleteMany({ where: { id: { in: createdIds } } });
    await app.close();
  });

  // ══════════════════════════ 模块门禁 ══════════════════════════

  describe('模块级权限（仅 SUPER_ADMIN）', () => {
    /**
     * ⚠️ 这条守的是「`@RequireRole` 必须挂类级」。
     *    `RolesGuard` 是 fail-open 的 —— 漏一个方法，ADMIN 就能重置密码。
     *    这里遍历**每一个**接口，漏标哪个都会红。
     */
    it('ADMIN 访问任意接口都是 20102', async () => {
      const probes: Array<[string, string, object?]> = [
        ['get', `${API}/creators`],
        ['get', `${API}/admins`],
        ['get', `${API}/creators/${creatorId}/stats`],
        [
          'post',
          `${API}/creators`,
          { username: 'x1', password, nickname: 'x' },
        ],
        ['post', `${API}/admins`, { username: 'x2', password, nickname: 'x' }],
        ['put', `${API}/creators/${creatorId}`, { nickname: 'x' }],
        ['put', `${API}/admins/${adminId}`, { nickname: 'x' }],
        ['put', `${API}/creators/${creatorId}/status`, { status: 'DISABLED' }],
        ['put', `${API}/admins/${adminId}/status`, { status: 'DISABLED' }],
        ['put', `${API}/creators/${creatorId}/password`, { password }],
        ['put', `${API}/admins/${adminId}/password`, { password }],
      ];

      for (const [method, path, body] of probes) {
        const res = await request(app.getHttpServer())
          [method as 'get'](path)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(body ?? {});
        expect(res.body.code, `${method.toUpperCase()} ${path}`).toBe(20102);
      }
    });

    it('CREATOR 访问任意接口都是 20102', async () => {
      const probes: Array<[string, string]> = [
        ['get', `${API}/creators`],
        ['get', `${API}/admins`],
        ['get', `${API}/creators/${creatorId}/stats`],
        ['post', `${API}/creators`],
        ['post', `${API}/admins`],
        ['put', `${API}/creators/${creatorId}`],
        ['put', `${API}/admins/${adminId}`],
        ['put', `${API}/creators/${creatorId}/status`],
        ['put', `${API}/admins/${adminId}/status`],
        ['put', `${API}/creators/${creatorId}/password`],
        ['put', `${API}/admins/${adminId}/password`],
      ];

      for (const [method, path] of probes) {
        const res = await request(app.getHttpServer())
          [method as 'get'](path)
          .set('Authorization', `Bearer ${creatorToken}`)
          .send({});
        expect(res.body.code, `${method.toUpperCase()} ${path}`).toBe(20102);
      }
    });

    it('未登录 → 20003', async () => {
      const res = await request(app.getHttpServer()).get(`${API}/creators`);
      expect(res.body.code).toBe(20003);
    });
  });

  // ══════════════════════════ 创建 ══════════════════════════

  describe('创建账号', () => {
    it('创建创作者成功，角色由服务端决定，createdBy 记录正确', async () => {
      const username = `b02_new_${suffix}`;
      const res = await request(app.getHttpServer())
        .post(`${API}/creators`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ username, password, nickname: '新创作者', remark: '第三方' })
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data.role).toBe('CREATOR');
      expect(res.body.data.status).toBe('ACTIVE');
      expect(res.body.data.createdBy).toBe(superAId);
      // ⚠️ 响应绝不能带 passwordHash
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
      expect(JSON.stringify(res.body)).not.toContain('$2b$');
      // 也不回显密码
      expect(res.body.data.password).toBeUndefined();

      createdIds.push(res.body.data.id);

      const row = await prisma.adminUser.findUniqueOrThrow({
        where: { id: res.body.data.id },
      });
      expect(row.role).toBe('CREATOR');
      // ⚠️ 必须为 null，否则「首次登录强制改密」机制失效
      expect(row.passwordChangedAt).toBeNull();
    });

    /**
     * ⚠️ **本模块最关键的断言之一。**
     *
     * 早期设计在 DTO 上用 `@IsIn([ADMIN])` 锁 role，结果是
     * `ValidationPipe` 拦成 `10001`，请求根本到不了 Service ——
     * `20304` 永远触发不了。现在改成 DTO 放行、Service 判定。
     */
    it('POST /admins 带 role=SUPER_ADMIN → 20304（不是 10001）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/admins`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({
          username: `b02_esc_${suffix}`,
          password,
          nickname: 'x',
          role: 'SUPER_ADMIN',
        })
        .expect(200);

      expect(res.body.code).toBe(20304);
    });

    it('POST /creators 带 role=SUPER_ADMIN → 20304，且数据库里没有产生超管', async () => {
      const username = `b02_esc2_${suffix}`;
      const res = await request(app.getHttpServer())
        .post(`${API}/creators`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ username, password, nickname: 'x', role: 'SUPER_ADMIN' })
        .expect(200);

      expect(res.body.code).toBe(20304);
      expect(
        await prisma.adminUser.findUnique({ where: { username } }),
      ).toBeNull();
    });

    it('POST /creators 带 role=ADMIN → 20304（反向也要拦）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/creators`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({
          username: `b02_esc3_${suffix}`,
          password,
          nickname: 'x',
          role: 'ADMIN',
        })
        .expect(200);

      expect(res.body.code).toBe(20304);
    });

    /**
     * ⚠️ **`role: null` 要按「未指定」处理，不是「非法角色」。**
     *
     * `@IsOptional()` 同时放过 `undefined` 和 `null`，所以 JSON 里的
     * `"role": null` 会一路走到 Service。若判 `!== undefined`，
     * 它会得到 `20304 不允许创建超级管理员账号` —— 码对但文案驴唇不对马嘴。
     */
    it('role: null 视为未指定，正常创建', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/creators`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({
          username: `b02_null_${suffix}`,
          password,
          nickname: 'x',
          role: null,
        })
        .expect(200);

      expect(res.body.code).toBe(0);
      createdIds.push(res.body.data.id);
      expect(res.body.data.role).toBe('CREATOR');
    });

    /*
     * ⚠️ **「写入值取自服务端常量」这条规则在 e2e 里测不了**。
     *
     * `20304` 会把任何不匹配的 `role` 先拦下，所以危险值永远到不了写入点；
     * 而能通过检查的值本来就等于常量，写哪个都一样。
     * 真正会出事的场景是「客户端不传 role」时写成 `role: dto.role`（= undefined），
     * 那只能靠 mock 掉 prisma 的 Service 单测验证 ——
     * 见 `src/modules/admin/account/admin-account.service.spec.ts`。
     */

    it('重复用户名 → 20302（不是 500）', async () => {
      const username = `b02_dup_${suffix}`;
      const first = await request(app.getHttpServer())
        .post(`${API}/creators`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ username, password, nickname: 'x' })
        .expect(200);
      createdIds.push(first.body.data.id);

      const res = await request(app.getHttpServer())
        .post(`${API}/creators`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ username, password, nickname: 'y' })
        .expect(200);

      expect(res.body.code).toBe(20302);
    });

    it('弱密码 → 20306（业务码，不是参数校验的 10001）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/creators`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({
          username: `b02_weak_${suffix}`,
          password: '12345678',
          nickname: 'x',
        })
        .expect(200);

      expect(res.body.code).toBe(20306);
    });

    it('昵称缺失 → 10001（DTO 拦住，不会变成 500）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/creators`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ username: `b02_nonick_${suffix}`, password })
        .expect(400);

      expect(res.body.code).toBe(10001);
    });
  });

  // ══════════════════════════ 管理员命名空间成功路径 ══════════════════════════

  /**
   * ⚠️ **这四个接口此前只被跑过失败分支**（20304 / 20301 / 20307 / 20102）。
   *
   * 后果很具体：如果 `updateAdmin` 误传了 `AdminRole.CREATOR` 作为
   * `expectedRole`，每一次管理员编辑都会返回 `20303`，而**整套测试依然全绿** ——
   * 因为从来没有一次成功的 admin 编辑。
   */
  describe('管理员账号的成功路径', () => {
    let newAdminId = 0;
    let newAdminUsername = '';

    it('POST /admins 创建成功，角色是 ADMIN', async () => {
      newAdminUsername = `b02_adm_${suffix}`;
      const res = await request(app.getHttpServer())
        .post(`${API}/admins`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({
          username: newAdminUsername,
          password,
          nickname: '审核员',
          remark: '内容审核',
        })
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data.role).toBe('ADMIN');
      expect(res.body.data.createdBy).toBe(superAId);
      newAdminId = res.body.data.id;
      createdIds.push(newAdminId);

      const row = await prisma.adminUser.findUniqueOrThrow({
        where: { id: newAdminId },
      });
      expect(row.passwordChangedAt).toBeNull();
    });

    it('PUT /admins/:id 编辑昵称成功', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/admins/${newAdminId}`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ nickname: '高级审核员' })
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data.nickname).toBe('高级审核员');
      expect(res.body.data.role).toBe('ADMIN');
    });

    it('PUT /admins/:id/status 禁用再启用', async () => {
      for (const status of ['DISABLED', 'ACTIVE']) {
        const res = await request(app.getHttpServer())
          .put(`${API}/admins/${newAdminId}/status`)
          .set('Authorization', `Bearer ${superTokenA}`)
          .send({ status })
          .expect(200);
        expect(res.body.code, status).toBe(0);
      }

      const row = await prisma.adminUser.findUniqueOrThrow({
        where: { id: newAdminId },
      });
      expect(row.status).toBe('ACTIVE');
    });

    it('PUT /admins/:id/password 重置成功，新密码可登录', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/admins/${newAdminId}/password`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ password: admResetPassword })
        .expect(200);
      expect(res.body.code).toBe(0);

      const row = await prisma.adminUser.findUniqueOrThrow({
        where: { id: newAdminId },
      });
      expect(row.passwordChangedAt).toBeNull();

      await request(app.getHttpServer())
        .post('/api/admin/auth/login')
        .send({ username: newAdminUsername, password: admResetPassword })
        .expect(200)
        .expect((r) => expect(r.body.code).toBe(0));
    });
  });

  // ══════════════════════════ 目标约束 ══════════════════════════

  describe('目标校验（本模块的安全核心）', () => {
    it('操作自己 → 20301', async () => {
      for (const [method, path, body] of [
        ['put', `${API}/admins/${superAId}/status`, { status: 'DISABLED' }],
        ['put', `${API}/admins/${superAId}/password`, { password }],
        ['put', `${API}/admins/${superAId}`, { nickname: 'x' }],
      ] as const) {
        const res = await request(app.getHttpServer())
          [method](path)
          .set('Authorization', `Bearer ${superTokenA}`)
          .send(body);
        expect(res.body.code, path).toBe(20301);
      }
    });

    /**
     * ⚠️ **超管之间不能互相操作** —— 这条堵的是两个真窟窿：
     *    - 重置密码 = 铸造超管凭据（A 拿到 B 的身份，审计全记在 B 名下）
     *    - 互相禁用 = 零个活跃超管，系统锁死
     */
    it('操作另一个超管 → 20307', async () => {
      for (const [method, path, body] of [
        ['put', `${API}/admins/${superBId}/status`, { status: 'DISABLED' }],
        ['put', `${API}/admins/${superBId}/password`, { password }],
        ['put', `${API}/admins/${superBId}`, { nickname: 'x' }],
      ] as const) {
        const res = await request(app.getHttpServer())
          [method](path)
          .set('Authorization', `Bearer ${superTokenA}`)
          .send(body);
        expect(res.body.code, path).toBe(20307);
      }

      // 确认真的没被改动
      const b = await prisma.adminUser.findUniqueOrThrow({
        where: { id: superBId },
      });
      expect(b.status).toBe('ACTIVE');
    });

    /** 命名空间不穿透：拿创作者的 id 调 /admins/* */
    it('角色与命名空间不符 → 20303', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/admins/${creatorId}/password`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ password });

      expect(res.body.code).toBe(20303);
    });

    it('目标不存在 → 20303', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/creators/99999999`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ nickname: 'x' });

      expect(res.body.code).toBe(20303);
    });
  });

  // ══════════════════════════ 状态与密码 ══════════════════════════

  describe('禁用 / 启用 / 重置密码', () => {
    let targetId = 0;
    let targetUsername = '';

    beforeAll(async () => {
      const t = await makeAccount('CREATOR', 'target');
      targetId = t.id;
      targetUsername = t.username;
    });

    it('禁用后该账号无法登录后台（20103）', async () => {
      await request(app.getHttpServer())
        .put(`${API}/creators/${targetId}/status`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ status: 'DISABLED' })
        .expect(200)
        .expect((res) => expect(res.body.code).toBe(0));

      const res = await request(app.getHttpServer())
        .post('/api/admin/auth/login')
        .send({ username: targetUsername, password });
      expect(res.body.code).toBe(20103);
    });

    it('对已禁用账号重置密码 → 20305', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/creators/${targetId}/password`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ password: newPassword })
        .expect(200);

      expect(res.body.code).toBe(20305);
    });

    it('重复禁用是幂等的，不报错', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/creators/${targetId}/status`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ status: 'DISABLED' })
        .expect(200);

      expect(res.body.code).toBe(0);
    });

    it('启用后可以重置密码，新密码可登录，passwordChangedAt 归 NULL', async () => {
      await request(app.getHttpServer())
        .put(`${API}/creators/${targetId}/status`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ status: 'ACTIVE' })
        .expect(200)
        .expect((res) => expect(res.body.code).toBe(0));

      const reset = await request(app.getHttpServer())
        .put(`${API}/creators/${targetId}/password`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ password: resetPassword })
        .expect(200);
      expect(reset.body.code).toBe(0);
      // 不回显密码
      expect(JSON.stringify(reset.body)).not.toContain(resetPassword);

      const row = await prisma.adminUser.findUniqueOrThrow({
        where: { id: targetId },
      });
      expect(row.passwordChangedAt).toBeNull();

      await request(app.getHttpServer())
        .post('/api/admin/auth/login')
        .send({ username: targetUsername, password: resetPassword })
        .expect(200)
        .expect((res) => expect(res.body.code).toBe(0));
    });

    it('重置时弱密码 → 20306', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/creators/${targetId}/password`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ password: '12345678' })
        .expect(200);

      expect(res.body.code).toBe(20306);
    });

    it('编辑昵称/备注是部分更新', async () => {
      const res = await request(app.getHttpServer())
        .put(`${API}/creators/${targetId}`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ remark: '只改备注' })
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data.remark).toBe('只改备注');
      // 昵称没传，应保持原样
      expect(res.body.data.nickname).toBe('E2E target');
    });
  });

  // ══════════════════════════ 禁用不影响作品 ══════════════════════════

  /**
   * ⚠️ 这条是文档 §五.5 的产品决策：「创作者账号异常不应该影响已上线内容的流量」。
   *
   * 断言方式是**数据库层**的 —— `c03-content` / `c05-play` 还没实现，
   * 没有接口能验证端到端可见性。等它们落地后应升级成真正的端到端断言。
   */
  describe('禁用创作者不下架其作品', () => {
    let ownerId = 0;
    let dramaId = 0;

    beforeAll(async () => {
      const owner = await makeAccount('CREATOR', 'owner');
      ownerId = owner.id;

      const drama = await prisma.drama.create({
        data: {
          title: `E2E 剧 ${suffix}`,
          cover: 'hls/e2e/cover.jpg',
          creatorId: ownerId,
          episodePriceCoin: 88,
          // 造一个「已过审且在线」的作品 —— 这是最该被保护的状态
          auditStatus: 'APPROVED',
          shelfStatus: 'ONLINE',
        },
      });
      dramaId = drama.id;
    });

    afterAll(async () => {
      // 外键是 Restrict，必须先删剧再删账号
      await prisma.drama.deleteMany({ where: { creatorId: ownerId } });
    });

    it('禁用创作者后，其作品的 shelfStatus / auditStatus 完全不变', async () => {
      const before = await prisma.drama.findUniqueOrThrow({
        where: { id: dramaId },
      });

      await request(app.getHttpServer())
        .put(`${API}/creators/${ownerId}/status`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .send({ status: 'DISABLED' })
        .expect(200)
        .expect((res) => expect(res.body.code).toBe(0));

      const after = await prisma.drama.findUniqueOrThrow({
        where: { id: dramaId },
      });
      expect(after.shelfStatus).toBe(before.shelfStatus);
      expect(after.auditStatus).toBe(before.auditStatus);
      // 而且是「仍在线」，不是碰巧都变成了 OFFLINE
      expect(after.shelfStatus).toBe('ONLINE');
      expect(after.auditStatus).toBe('APPROVED');
    });
  });

  // ══════════════════════════ 列表与统计 ══════════════════════════

  describe('列表与统计', () => {
    it('列表按角色隔离，且不泄露 passwordHash', async () => {
      const creators = await request(app.getHttpServer())
        .get(`${API}/creators?page=1&pageSize=100`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .expect(200);

      expect(creators.body.code).toBe(0);
      expect(Array.isArray(creators.body.data.list)).toBe(true);
      expect(JSON.stringify(creators.body)).not.toContain('passwordHash');
      // 列表接口只返回指定角色
      for (const item of creators.body.data.list) {
        expect(item.role).toBe('CREATOR');
      }

      const admins = await request(app.getHttpServer())
        .get(`${API}/admins?page=1&pageSize=100`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .expect(200);
      for (const item of admins.body.data.list) {
        expect(item.role).toBe('ADMIN');
      }
    });

    it('keyword 同时匹配 username 与 nickname', async () => {
      const byNick = await request(app.getHttpServer())
        .get(`${API}/creators?keyword=E2E%20target`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .expect(200);

      expect(byNick.body.data.total).toBeGreaterThan(0);
    });

    it('新账号的 stats 字段齐全（全 0）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/creators/${creatorId}/stats`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data).toEqual({
        dramaCount: 0,
        onlineCount: 0,
        pendingCount: 0,
        rejectedCount: 0,
        totalEpisodes: 0,
        totalPlayCount: 0,
        totalVideoSize: 0,
      });
    });

    /**
     * ⚠️ **口径必须用非零数据验证。**
     *
     * 上面那条对空账号断言全 0，只能证明「字段存在」—— 六个计算字段
     * 一个都没被验过。而 stats 恰恰最容易算错（维度混用、集级/剧级播放量
     * 混淆、BigInt 转换）。
     *
     * fixture 刻意造出**三个桶各自命中一部剧**，让
     * `onlineCount + pendingCount + rejectedCount === dramaCount` 这种
     * 「看起来很对」的等式**不成立**，以锁住文档里那条
     * 「前四个桶不是同一维度」的说明。
     */
    describe('stats 口径（非零 fixture）', () => {
      let statsCreatorId = 0;
      const SIZE = 1024 * 1024; // 1 MiB

      beforeAll(async () => {
        const owner = await makeAccount('CREATOR', 'stats');
        statsCreatorId = owner.id;

        // A：已过审 + 在线，2 集，播放量 100
        const a = await prisma.drama.create({
          data: {
            title: `E2E stats A ${suffix}`,
            cover: 'hls/e2e/a.jpg',
            creatorId: statsCreatorId,
            episodePriceCoin: 88,
            auditStatus: 'APPROVED',
            shelfStatus: 'ONLINE',
            playCount: 100,
          },
        });
        await prisma.dramaEpisode.createMany({
          data: [
            { dramaId: a.id, epNo: 1, videoSize: BigInt(SIZE) },
            { dramaId: a.id, epNo: 2, videoSize: BigInt(SIZE * 2) },
          ],
        });

        // B：待审核 + 离线，1 集（videoSize 为 NULL），播放量 7
        const b = await prisma.drama.create({
          data: {
            title: `E2E stats B ${suffix}`,
            cover: 'hls/e2e/b.jpg',
            creatorId: statsCreatorId,
            episodePriceCoin: 88,
            auditStatus: 'PENDING',
            shelfStatus: 'OFFLINE',
            playCount: 7,
          },
        });
        await prisma.dramaEpisode.create({
          data: { dramaId: b.id, epNo: 1, videoSize: null },
        });

        // C：已驳回 + 离线，0 集
        await prisma.drama.create({
          data: {
            title: `E2E stats C ${suffix}`,
            cover: 'hls/e2e/c.jpg',
            creatorId: statsCreatorId,
            episodePriceCoin: 88,
            auditStatus: 'REJECTED',
            shelfStatus: 'OFFLINE',
          },
        });
      });

      afterAll(async () => {
        // 外键 Restrict：先删集再删剧
        const dramas = await prisma.drama.findMany({
          where: { creatorId: statsCreatorId },
          select: { id: true },
        });
        const ids = dramas.map((d) => d.id);
        await prisma.dramaEpisode.deleteMany({
          where: { dramaId: { in: ids } },
        });
        await prisma.drama.deleteMany({ where: { id: { in: ids } } });
      });

      it('六个计算字段逐一对上文档的口径表', async () => {
        const res = await request(app.getHttpServer())
          .get(`${API}/creators/${statsCreatorId}/stats`)
          .set('Authorization', `Bearer ${superTokenA}`)
          .expect(200);

        expect(res.body.code).toBe(0);
        expect(res.body.data).toEqual({
          dramaCount: 3,
          // onlineCount 看 shelfStatus，只有 A
          onlineCount: 1,
          // 另外两个桶看 auditStatus
          pendingCount: 1,
          rejectedCount: 1,
          // 3 集（含 videoSize 为 NULL 的那一集）
          totalEpisodes: 3,
          // ⚠️ 剧级之和：100 + 7 + 0，不是集级
          totalPlayCount: 107,
          // BigInt 求和后转 Number，NULL 当 0
          totalVideoSize: SIZE * 3,
        });
      });
    });

    it('stats 对非创作者 id → 20303', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/creators/${adminId}/stats`)
        .set('Authorization', `Bearer ${superTokenA}`)
        .expect(200);

      expect(res.body.code).toBe(20303);
    });
  });

  // ══════════════════════════ 审计 ══════════════════════════

  describe('操作审计', () => {
    it('六个写接口各自留下 action 正确的日志', async () => {
      const logs = await prisma.adminOperationLog.findMany({
        where: { adminUserId: superAId },
        select: { action: true, targetType: true, detail: true },
      });
      const actions = new Set(logs.map((l) => l.action));

      /**
       * ⚠️ **六个都要有，一个都不能少。**
       *
       * 特别注意 `UPDATE_ADMIN` —— 早期版本漏了它，而删掉
       * `PUT /admins/:id` 上的 `@LogAction` 测试也不会红。
       */
      for (const expected of [
        'CREATE_CREATOR',
        'CREATE_ADMIN',
        'UPDATE_CREATOR',
        'UPDATE_ADMIN',
        'TOGGLE_STATUS',
        'RESET_PASSWORD',
      ]) {
        expect(actions, `缺少 ${expected} 的审计记录`).toContain(expected);
      }

      /**
       * ⚠️ **每个动作都必须有一条来自「成功」的记录。**
       *
       * 拦截器连失败的操作也记（`detail.success: false`），所以只断言
       * 「action 出现过」是**假绿**：一个只被调用失败过的接口
       * （比如 `POST /admins` 只在 20304 那次跑过）同样能让上一条通过。
       * 这里把「成功」也要求上，才能证明成功路径真的走到了。
       */
      for (const action of [
        'CREATE_CREATOR',
        'CREATE_ADMIN',
        'UPDATE_CREATOR',
        'UPDATE_ADMIN',
        'TOGGLE_STATUS',
        'RESET_PASSWORD',
      ]) {
        const succeeded = logs.some(
          (l) =>
            l.action === action &&
            (l.detail as { success?: boolean } | null)?.success === true,
        );
        expect(succeeded, `${action} 只有失败记录，成功路径没被覆盖`).toBe(
          true,
        );
      }
      // targetType 必须显式是 admin_user（不是路径推导出来的 account）
      for (const log of logs) {
        expect(log.targetType).toBe('admin_user');
      }
    });

    it('审计日志里没有明文密码', async () => {
      const logs = await prisma.adminOperationLog.findMany({
        where: { adminUserId: { in: createdIds } },
      });
      const dump = JSON.stringify(logs);
      expect(dump).not.toContain(password);
      expect(dump).not.toContain(resetPassword);
    });
  });

  // ══════════════════════════ 不物理删除 ══════════════════════════

  it('全部接口跑完后，admin_user 没有记录被物理删除', async () => {
    const remaining = await prisma.adminUser.count({
      where: { id: { in: createdIds } },
    });
    expect(remaining).toBe(createdIds.length);
  });
});
