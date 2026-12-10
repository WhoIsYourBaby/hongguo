/**
 * b05-user 的「重置密码」全链路 e2e（契约 `docs/b05-user.md` §5.11）。
 *
 * ⚠️ **本文件连真实远程 MySQL / 真实服务**，由 Lead 串行执行（不在 `npm run test` 里）。
 *
 * ## 为什么这一段必须用 e2e，而不是只靠单测
 *
 * `admin-user.service.spec.ts` / `admin-user.controller.spec.ts` 走 esbuild，
 * **不产出 `design:paramtypes`、不过 ValidationPipe、不经过守卫与拦截器** ——
 * 下面这些只有真跑起来才验得到：
 *
 * | 验什么 | 只靠单测会漏成什么样 |
 * |---|---|
 * | DTO 的 metatype 生效（空 / 缺字段 → 框架级 `400`） | `import type` 写成 `Object` 也全绿 |
 * | 类级 `@RequireRole(SUPER_ADMIN)` 真的拦住 ADMIN | 单测只断言元数据，不证明守卫链顺序 |
 * | 密码真的被换掉（旧密码 `20002` / 新密码 `0`） | 单测只看写库参数，不证明 bcrypt 往返 |
 * | 响应信封 `{code:0,data:{ok:true}}` 且不回显密码 | —— |
 * | `admin_operation_log` 里密码是 `***`（脱敏真的生效） | 拦截器不在单测链路上 |
 *
 * ## 用例自带账号，且**用例之间有顺序依赖**
 *
 * 超管 / 普通 ADMIN 直接用 `prisma.adminUser.create` 造
 * （同 `admin-account.e2e-spec.ts`），C 端用户直接 `prisma.user.create`
 * —— 不走注册接口，省掉邀请码与限流干扰。
 * `3 → 4 → 5 → 6` 共享同一个用户的密码状态（先改成新密码，再验弱密码不写库），
 * 所以是**状态机式**的用例序列，不要单独跳过其中一条。
 *
 * ## ⚠️ 清理：审计表 append-only，临时账号**置为 DISABLED 而不是删除**
 *
 * `hg_admin/tests/e2e/README.md` 与工作区约定：**绝不 DELETE 任何审计表**，
 * 临时账号「恢复成 DISABLED」。而 `admin_operation_log.adminUserId` 是
 * **Restrict 外键** —— 本文件的超管一定会留下审计行，所以**删不掉**它
 * （删它就得先删日志，那是明令禁止的）。
 *
 * 于是：两个临时管理员用户名**固定 + upsert**（反复跑不堆积），
 * 跑完把 `status` 改成 `DISABLED` 并把 `passwordHash` 打乱成不可登录的值；
 * 自建的 C 端用户没有审计外键，照常删净。
 */
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword, randomPassword } from './support/fixtures.js';

describe('AdminUser · 重置密码 (e2e, b05 §5.11)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const suffix = Date.now().toString(36);
  const PWD_OLD = randomPassword();
  const PWD_NEW = randomPassword();
  const ADMIN_API = '/api/admin/user';
  const USER_API = '/api/user/auth';

  /** ⚠️ 固定用户名（不随轮次变化）—— 与「置为 DISABLED 而非删除」配套，避免堆积 */
  const SUPER_NAME = 'e2e_b05_reset_super';
  const ADMIN_NAME = 'e2e_b05_reset_admin';

  const createdAdminIds: number[] = [];
  const createdUserIds: number[] = [];

  let superToken = '';
  let superId = 0;
  let adminToken = '';
  let userActiveId = 0;
  let userToBanId = 0;

  async function upsertAdmin(role: 'SUPER_ADMIN' | 'ADMIN', username: string) {
    const passwordHash = await hashPassword(PWD_OLD);
    const row = await prisma.adminUser.upsert({
      where: { username },
      create: {
        username,
        passwordHash,
        nickname: `E2E ${role}`,
        role,
        status: 'ACTIVE',
        passwordChangedAt: null,
      },
      update: { passwordHash, role, status: 'ACTIVE' },
    });
    createdAdminIds.push(row.id);
    return row;
  }

  async function makeUser(tag: string) {
    const row = await prisma.user.create({
      data: {
        username: `b05v_${tag}_${suffix}`,
        passwordHash: await hashPassword(PWD_OLD),
        nickname: `E2E ${tag}`,
      },
    });
    createdUserIds.push(row.id);
    return row;
  }

  async function adminLogin(username: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/admin/auth/login')
      .send({ username, password: PWD_OLD })
      .expect(200);
    expect(res.body.code, `登录 ${username} 失败: ${res.body.message}`).toBe(0);
    return res.body.data.token as string;
  }

  /** C 端登录：返回业务码（成功 0 / 密码错 20002 / 被禁 20004） */
  async function userLoginCode(username: string, password: string) {
    const res = await request(app.getHttpServer())
      .post(`${USER_API}/login`)
      .send({ username, password })
      .expect(200);
    return res.body.code as number;
  }

  async function reset(
    token: string,
    id: number,
    password: unknown,
    method: 'put' = 'put',
  ) {
    const res = await request(app.getHttpServer())
      [method](`${ADMIN_API}/users/${id}/password`)
      .set('Authorization', `Bearer ${token}`)
      .send({ password })
      .expect(200);
    return res.body as { code: number; message: string; data: unknown };
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);
    prisma = app.get(PrismaService);

    const s = await upsertAdmin('SUPER_ADMIN', SUPER_NAME);
    const a = await upsertAdmin('ADMIN', ADMIN_NAME);
    superId = s.id;
    superToken = await adminLogin(s.username);
    adminToken = await adminLogin(a.username);

    const u1 = await makeUser('active');
    const u2 = await makeUser('toban');
    userActiveId = u1.id;
    userToBanId = u2.id;
  });

  afterAll(async () => {
    /**
     * ⚠️ **审计表 append-only，一行都不删**（工作区约定、
     * `hg_admin/tests/e2e/README.md`）。本文件的超管一定会留下
     * `admin_operation_log` 行，而 `adminUserId` 是 **Restrict 外键** ——
     * 有日志就删不掉账号。于是按本仓既有做法**把临时账号「恢复成 DISABLED」**：
     * 状态改成 `DISABLED`、`passwordHash` 打乱成不可登录的值。
     *
     * 用户名固定 + `upsert`，所以反复跑不会在库里堆积账号。
     * 自建的 C 端用户没有审计外键，照常删净。
     */
    await prisma.adminUser.updateMany({
      where: { id: { in: createdAdminIds } },
      data: {
        status: 'DISABLED',
        passwordHash: `disabled-by-e2e-${Date.now()}`,
      },
    });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await app.close();
  });

  it('1. 非超管（ADMIN）调用 → 20102（模块门禁没被新路由破坏）', async () => {
    const res = await reset(adminToken, userActiveId, PWD_NEW);
    expect(res.code).toBe(20102);
  });

  it('2. 无 token → 20003', async () => {
    const res = await request(app.getHttpServer())
      .put(`${ADMIN_API}/users/${userActiveId}/password`)
      .send({ password: PWD_NEW })
      .expect(200);
    expect(res.body.code).toBe(20003);
  });

  it('3. 超管重置成功 → code 0，且响应体不回显密码', async () => {
    const res = await reset(superToken, userActiveId, PWD_NEW);
    expect(res.code).toBe(0);
    expect(res.data).toEqual({ ok: true });
    const raw = JSON.stringify(res);
    expect(raw).not.toContain(PWD_NEW);
    expect(raw).not.toContain('passwordHash');
  });

  it('4. ⚠️ 旧密码登录失败（20002）、新密码登录成功 —— 真的换掉了', async () => {
    expect(await userLoginCode(`b05v_active_${suffix}`, PWD_OLD)).toBe(20002);
    expect(await userLoginCode(`b05v_active_${suffix}`, PWD_NEW)).toBe(0);
  });

  it('5. 弱密码（全数字）→ 21206，message 是具体原因，且**密码未变**', async () => {
    const res = await reset(superToken, userActiveId, '12345678');
    expect(res.code).toBe(21206);
    expect(res.message).toBe('密码不能全是数字');
    // 未写入：上一步的新密码仍然有效
    expect(await userLoginCode(`b05v_active_${suffix}`, PWD_NEW)).toBe(0);
  });

  it('6. 太短 / 超长字节 也都走 21206（强度规则与服务端一致）', async () => {
    expect((await reset(superToken, userActiveId, 'short1')).code).toBe(21206);
    expect((await reset(superToken, userActiveId, '密'.repeat(30))).code).toBe(
      21206,
    );
  });

  it('7. 空密码 / 缺字段 → 框架级 400（DTO 校验真的生效）', async () => {
    const empty = await request(app.getHttpServer())
      .put(`${ADMIN_API}/users/${userActiveId}/password`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ password: '' })
      .expect(400);
    expect(empty.body.code).toBe(10001);

    const missing = await request(app.getHttpServer())
      .put(`${ADMIN_API}/users/${userActiveId}/password`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({})
      .expect(400);
    expect(missing.body.code).toBe(10001);
  });

  it('8. 用户不存在 → 21202', async () => {
    const res = await reset(superToken, 999999999, PWD_NEW);
    expect(res.code).toBe(21202);
  });

  it('9. ⚠️ 已封禁用户 → 21207（先解封再重置），封禁状态未被改动', async () => {
    await request(app.getHttpServer())
      .put(`${ADMIN_API}/users/${userToBanId}/status`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ status: 'DISABLED' })
      .expect(200);

    const res = await reset(superToken, userToBanId, PWD_NEW);
    expect(res.code).toBe(21207);

    // 密码没被改：解封后旧密码仍能登录
    await request(app.getHttpServer())
      .put(`${ADMIN_API}/users/${userToBanId}/status`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ status: 'ACTIVE' })
      .expect(200);
    expect(await userLoginCode(`b05v_toban_${suffix}`, PWD_OLD)).toBe(0);
  });

  it('10. ⚠️ 审计留痕：RESET_PASSWORD / targetType=user / 密码已脱敏为 ***', async () => {
    type Row = {
      action: string;
      targetType: string;
      targetId: number | null;
      detail: unknown;
    };
    const successOf = (rows: Row[], targetId: number) =>
      rows.find(
        (r) =>
          r.targetId === targetId &&
          (r.detail as { success?: boolean } | null)?.success === true,
      );

    // 日志是 fire-and-forget，轮询等成功那条落库
    let rows: Row[] = [];
    for (let i = 0; i < 50; i++) {
      rows = await prisma.adminOperationLog.findMany({
        where: { adminUserId: superId, action: 'RESET_PASSWORD' },
        select: {
          action: true,
          targetType: true,
          targetId: true,
          detail: true,
        },
      });
      if (successOf(rows, userActiveId)) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    // ① 成功那次（targetId = 正常用户）：密码必须已脱敏
    const ok = successOf(rows, userActiveId);
    expect(ok, '没有写出「成功」的 RESET_PASSWORD 审计行').toBeDefined();
    expect(ok!.targetType).toBe('user');
    expect(JSON.stringify(ok!.detail)).not.toContain(PWD_NEW);
    expect(
      (ok!.detail as { body?: { password?: string } }).body?.password,
    ).toBe('***');

    // ② 被拒的那次（已封禁用户）**也**留痕，success=false
    const rejected = rows.find(
      (r) => r.targetId === userToBanId && r.targetType === 'user',
    );
    expect(rejected, '被拒的重置没有留痕').toBeDefined();
    expect((rejected!.detail as { success?: boolean }).success).toBe(false);
  });
});
