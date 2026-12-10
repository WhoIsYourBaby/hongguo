import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword, randomPassword } from './support/fixtures.js';

/**
 * 双 Auth 全链路 e2e。
 *
 * 覆盖：守卫 → 管道 → 控制器 → 服务 → 拦截器 → 过滤器 的完整链路，
 * 以及**两条鉴权链路的隔离**（这是分表方案的核心收益，必须有断言守着）。
 */
describe('Auth (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const suffix = Date.now().toString(36);
  const username = `e2e_${suffix}`;
  const password = randomPassword();
  const createdUsernames: string[] = [];

  /** 请求路径前缀。测试与生产共用 configureApp，所以前缀一致 */
  const API = '/api';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app); // ⚠️ 必须调 —— 守卫靠全局前缀区分 C/B 端
    // 监听 0 端口：supertest 会复用已监听的 server，
    // 同时让「自己拼请求行」的用例（absolute-form）能拿到真实端口
    await app.listen(0);

    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    // 清理测试数据。先删子表再删主表（外键是 Restrict）
    for (const name of createdUsernames) {
      const u = await prisma.user.findUnique({ where: { username: name } });
      if (!u) continue;
      await prisma.coinAccount.deleteMany({ where: { userId: u.id } });
      await prisma.user.delete({ where: { id: u.id } });
    }
    await app.close();
  });

  // ──────────────────────── C 端注册 ────────────────────────

  describe('POST /api/user/auth/register', () => {
    let inviteCode = '';

    it('注册成功，返回 token 与自己的邀请码', async () => {
      createdUsernames.push(username);

      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/register`)
        .send({ username, password, nickname: 'E2E 测试' })
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data.token).toBeTruthy();
      expect(res.body.data.user.inviteCode).toMatch(/^[A-Z0-9]{6}$/);
      // 邀请码不含易混淆字符
      expect(res.body.data.user.inviteCode).not.toMatch(/[01OIL]/);
      expect(res.body.data.user.isVip).toBe(false);

      inviteCode = res.body.data.user.inviteCode;
    });

    it('响应体不含 passwordHash', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/login`)
        .send({ username, password })
        .expect(200);

      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
      expect(JSON.stringify(res.body)).not.toContain('$2b$');
    });

    it('注册时同步创建了金币账户（余额 0）', async () => {
      const u = await prisma.user.findUniqueOrThrow({ where: { username } });
      const account = await prisma.coinAccount.findUnique({
        where: { userId: u.id },
      });
      expect(account).not.toBeNull();
      expect(account?.balance).toBe(0);
    });

    it('重复用户名 → 20001（不是 500）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/register`)
        .send({ username, password })
        .expect(200);

      expect(res.body.code).toBe(20001);
    });

    /**
     * ⚠️ 弱密码必须是 **20005**，不是 DTO 校验失败的 10001。
     *
     * 强度规则若写在 DTO 的 `@Matches` 里，会被 `ValidationPipe` 拦成
     * 通用的「请求参数不合法」，客户端拿不到「密码强度不足」的具体提示 ——
     * 用户只会看到「注册失败」而不知道该改什么。
     */
    it('弱密码 → 20005（业务码，不是参数校验的 10001）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/register`)
        .send({ username: `weak_${suffix}`, password: '12345678' })
        .expect(200);

      expect(res.body.code).toBe(20005);
      expect(res.body.message).toBeTruthy();
    });

    it('纯形态非法（超长）才走 10001 参数校验', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/register`)
        .send({ username: `toolong_${suffix}`, password: 'x'.repeat(200) })
        .expect(400);

      expect(res.body.code).toBe(10001);
    });

    it('无效邀请码 → 20007，且账号未被创建', async () => {
      const ghost = `ghost_${suffix}`;
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/register`)
        .send({ username: ghost, password, inviteCode: 'ZZZZZZ' })
        .expect(200);

      expect(res.body.code).toBe(20007);
      expect(
        await prisma.user.findUnique({ where: { username: ghost } }),
      ).toBeNull();
    });

    it('用已有用户的邀请码注册 → 记录邀请关系', async () => {
      const invitee = `invitee_${suffix}`;
      createdUsernames.push(invitee);

      await request(app.getHttpServer())
        .post(`${API}/user/auth/register`)
        .send({ username: invitee, password, inviteCode })
        .expect(200)
        .expect((res) => expect(res.body.code).toBe(0));

      const inviter = await prisma.user.findUniqueOrThrow({
        where: { username },
      });
      const invited = await prisma.user.findUniqueOrThrow({
        where: { username: invitee },
      });
      expect(invited.invitedBy).toBe(inviter.id);
    });
  });

  // ──────────────────────── C 端登录 ────────────────────────

  describe('POST /api/user/auth/login', () => {
    it('密码错误 → 20002', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/login`)
        .send({ username, password: 'wrong-password' })
        .expect(200);
      expect(res.body.code).toBe(20002);
    });

    it('用户不存在 → 同样返回 20002（不泄露账号是否存在）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/login`)
        .send({ username: 'no_such_user_xyz', password })
        .expect(200);
      expect(res.body.code).toBe(20002);
    });
  });

  // ──────────────────────── 鉴权与隔离 ────────────────────────

  describe('鉴权与两端隔离', () => {
    let userToken = '';

    beforeAll(async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/login`)
        .send({ username, password });
      userToken = res.body.data.token;
    });

    it('无 token 访问受保护接口 → 20003', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/admin/auth/me`)
        .expect(200);
      expect(res.body.code).toBe(20003);
    });

    /**
     * ⚠️ **分表方案的核心断言** ——
     * C 端令牌打 B 端接口必须被拒。靠的是两个不同的 JWT 密钥 + payload.type 双校验。
     */
    it('C 端 token 打 B 端接口 → 20003（密钥不同，验签失败）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/admin/auth/me`)
        .set('Authorization', `Bearer ${userToken}`)
        .expect(200);
      expect(res.body.code).toBe(20003);
    });

    it('格式错误的 Authorization 头 → 20003', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/admin/auth/me`)
        .set('Authorization', 'NotBearer xxx')
        .expect(200);
      expect(res.body.code).toBe(20003);
    });

    it('伪造签名的 token → 20003', async () => {
      const forged = `${userToken.split('.').slice(0, 2).join('.')}.forgedsignature`;
      const res = await request(app.getHttpServer())
        .get(`${API}/admin/auth/me`)
        .set('Authorization', `Bearer ${forged}`)
        .expect(200);
      expect(res.body.code).toBe(20003);
    });

    it('登出是空实现，不报错', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/logout`)
        .set('Authorization', `Bearer ${userToken}`)
        .expect(200);
      expect(res.body.code).toBe(0);
    });

    it('续签：用有效 token 换到新 token', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/refresh`)
        .send({ token: userToken })
        .expect(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.token).toBeTruthy();
    });
  });

  // ──────────────────────── B 端 ────────────────────────

  describe('B 端认证', () => {
    let adminToken = '';

    /**
     * ⚠️ **自带账号，不依赖 `npm run seed`**。
     *
     * 早期版本直接登录 seed 出来的遗留超管，于是这些断言
     * 会因为「有人跑过改密流程」「seed 没跑」「库里是另一份数据」
     * 而失败 —— 失败原因与被测代码无关，测试随即失去可信度。
     * 这里自己建一个已知状态的管理员，跑完删掉。
     */
    const adminUsername = `e2e_admin_${suffix}`;
    const adminPassword = randomPassword();
    let adminId = 0;

    beforeAll(async () => {
      const created = await prisma.adminUser.create({
        data: {
          username: adminUsername,
          passwordHash: await hashPassword(adminPassword),
          nickname: 'E2E 管理员',
          role: 'SUPER_ADMIN',
          status: 'ACTIVE',
          // null 表示仍在用初始密码 —— 下面据此断言 mustChangePassword
          passwordChangedAt: null,
        },
      });
      adminId = created.id;
    });

    afterAll(async () => {
      // 先删子表（外键是 Restrict）：改密等操作会留下审计日志
      await prisma.adminOperationLog.deleteMany({
        where: { adminUserId: adminId },
      });
      await prisma.adminUser.delete({ where: { id: adminId } });
    });

    it('超管能登录', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/admin/auth/login`)
        .send({ username: adminUsername, password: adminPassword })
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data.admin.role).toBe('SUPER_ADMIN');
      // 响应体绝不能带 passwordHash（docs/c01-auth.md 的硬性要求）
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
      adminToken = res.body.data.token;
    });

    it('/me 返回权限列表，超管拥有全部权限', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/admin/auth/me`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data.permissions).toContain('audit:review');
      expect(res.body.data.permissions).toContain('drama:write:own');
      // 通配符应已展开，不下发给前端
      expect(res.body.data.permissions).not.toContain('*');
    });

    it('仍在用初始密码时 mustChangePassword 为 true', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/admin/auth/me`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(res.body.data.mustChangePassword).toBe(true);
    });

    /**
     * ⚠️ **端隔离的回归断言** —— 这条路径是实测复现过的越权漏洞。
     *
     * Express 5 路由大小写不敏感，`/api/Admin/*` 会正常命中后台控制器。
     * 端判定若大小写敏感，该请求被判为「非 B 端」→ `AdminAuthGuard` 放行
     * → 落到 `UserAuthGuard` 用 **C 端密钥**验签 → 普通用户的 token 通过。
     *
     * 修复前实测结果：`POST /api/Admin/auth/logout` + C 端 token → `{"code":0}`。
     */
    it('大小写变体的后台路径不接受 C 端 token', async () => {
      // 先拿一个完全有效的普通用户 token
      const login = await request(app.getHttpServer())
        .post(`${API}/user/auth/login`)
        .send({ username, password })
        .expect(200);
      const userToken = login.body.data.token as string;
      expect(userToken).toBeTruthy();

      // ⚠️ 方法必须与真实路由一致 —— 用错方法会得到 405/10002，
      //    那是「路由没匹配上所以守卫没跑」，测不到端判定
      const probes: Array<{ method: 'post' | 'get'; path: string }> = [
        { method: 'post', path: '/api/Admin/auth/logout' },
        { method: 'post', path: '/API/ADMIN/auth/logout' },
        { method: 'get', path: '/api/Admin/auth/me' },
        { method: 'get', path: '/Api/Admin/Auth/Me' },
      ];

      for (const { method, path } of probes) {
        const res = await request(app.getHttpServer())
          [method](path)
          .set('Authorization', `Bearer ${userToken}`);

        expect(
          res.body.code,
          `${method.toUpperCase()} ${path} 不应接受 C 端 token`,
        ).toBe(20003);
      }
    });

    it('后台路径不接受匿名请求（含大小写变体）', async () => {
      for (const path of ['/api/admin/auth/me', '/api/Admin/auth/me']) {
        const res = await request(app.getHttpServer()).get(path).expect(200);
        expect(res.body.code, path).toBe(20003);
      }
    });

    /**
     * ⚠️ **absolute-form 请求目标的越权回归断言**（RFC 7230 §5.3.2）。
     *
     * Express 用 `parseUrl(req).pathname` 匹配路由，`originalUrl` 从不被改写。
     * 请求行写成 `POST http://example.com/api/admin/... HTTP/1.1` 时，
     * 路由器取出的 pathname 是 `/api/admin/...` 并**正常命中后台控制器**，
     * 而 `originalUrl` 仍带着 scheme+host。
     *
     * 端判定若用 `originalUrl`，这个请求会被判为「非 B 端」→ 放行 →
     * 落到 `UserAuthGuard` 用 C 端密钥验签 → C 端 token 通过。
     *
     * 实测复现过：修复前 `--request-target 'http://example.com/api/admin/auth/logout'`
     * + 普通用户 token 返回 `{"code":0}`。所以这里必须走真实 socket，
     * 不能用 supertest（它会自己拼 path，发不出这种请求行）。
     */
    it('absolute-form 请求目标不接受 C 端 token', async () => {
      const login = await request(app.getHttpServer())
        .post(`${API}/user/auth/login`)
        .send({ username, password })
        .expect(200);
      const userToken = login.body.data.token as string;

      const port = (app.getHttpServer().address() as { port: number }).port;

      for (const target of [
        'http://example.com/api/admin/auth/logout',
        'http://example.com/API/ADMIN/auth/logout',
        'http://evil.test/api/admin/auth/logout',
      ]) {
        const res = await rawRequest({
          port,
          method: 'POST',
          target,
          headers: { Authorization: `Bearer ${userToken}` },
        });

        expect(res.status, target).toBe(200); // 业务失败也是 200
        expect(JSON.parse(res.body).code, `${target} 不应接受 C 端 token`).toBe(
          20003,
        );
      }
    });

    it('absolute-form 请求目标不接受匿名请求', async () => {
      const port = (app.getHttpServer().address() as { port: number }).port;
      const res = await rawRequest({
        port,
        method: 'POST',
        target: 'http://example.com/api/admin/auth/logout',
      });

      expect(JSON.parse(res.body).code).toBe(20003);
    });

    it('C 端 token 打正规后台路径也必须是 20003（密钥不同）', async () => {
      const login = await request(app.getHttpServer())
        .post(`${API}/user/auth/login`)
        .send({ username, password })
        .expect(200);

      const res = await request(app.getHttpServer())
        .get(`${API}/admin/auth/me`)
        .set('Authorization', `Bearer ${login.body.data.token}`)
        .expect(200);

      expect(res.body.code).toBe(20003);
    });

    it('B 端登录失败 → 20101，且不区分账号是否存在', async () => {
      const wrongPwd = await request(app.getHttpServer())
        .post(`${API}/admin/auth/login`)
        .send({ username: 'admin', password: 'wrong-password' })
        .expect(200);
      const noSuch = await request(app.getHttpServer())
        .post(`${API}/admin/auth/login`)
        .send({ username: 'no_such_admin', password: 'whatever' })
        .expect(200);

      expect(wrongPwd.body.code).toBe(20101);
      expect(noSuch.body.code).toBe(20101);
    });
  });

  // ──────────────────────── 统一响应格式 ────────────────────────

  describe('统一响应格式', () => {
    it('成功响应恒为 { code: 0, message, data }', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/user/auth/login`)
        .send({ username, password })
        .expect(200);

      expect(res.body).toHaveProperty('code', 0);
      expect(res.body).toHaveProperty('message', 'success');
      expect(res.body).toHaveProperty('data');
    });

    it('业务失败也返回 HTTP 200（只有参数错误是 400）', async () => {
      await request(app.getHttpServer())
        .post(`${API}/user/auth/login`)
        .send({ username: 'nobody', password: 'x'.repeat(10) })
        .expect(200);
    });

    /**
     * 路由不存在是**框架级拒绝**，保留 404 语义 + 专用错误码 10002。
     *
     * 早期实现把它兜底成 90001「系统繁忙」并返回 HTTP 200 ——
     * 结果是客户端把「接口写错了」当成「服务端故障」，
     * 排查时会去翻服务端日志，而真正的问题在前端路由。
     */
    it('未知路径 → HTTP 404 + 10002（不是 90001「系统繁忙」）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/no/such/route`)
        .expect(404);

      expect(res.body.code).toBe(10002);
      expect(res.body).toHaveProperty('message');
    });
  });
});

/**
 * 发一个**请求行完全由测试指定**的请求。
 *
 * `http.request` 的 `path` 选项会被原样放进请求行，所以能构造出
 * supertest 发不出的 absolute-form（`http://host/path`）请求目标。
 */
function rawRequest(opts: {
  port: number;
  method: string;
  target: string;
  headers?: Record<string, string>;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: opts.port,
        method: opts.method,
        path: opts.target, // ← 原样作为 request-target
        headers: opts.headers,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}
