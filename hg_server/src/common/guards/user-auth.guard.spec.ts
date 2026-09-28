import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { UserAuthGuard } from './user-auth.guard.js';
import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';
import { IS_OPTIONAL_AUTH_KEY, IS_PUBLIC_KEY } from '../decorators/auth.decorators.js';
import type { UserJwtPayload } from '../auth/jwt-payload.js';

const SECRET = 'unit-test-c-secret';

interface FakeUser {
  id: number;
  username: string;
  status: string;
}

function makeContext(
  opts: {
    url?: string;
    authorization?: string;
    type?: string;
    publicRoute?: boolean;
    optionalAuth?: boolean;
  } = {},
): { context: ExecutionContext; req: Record<string, unknown>; reflector: Reflector } {
  const headers: Record<string, string> = {};
  if (opts.authorization !== undefined) {
    headers.authorization = opts.authorization;
  }

  // ⚠️ 必须是**同一个对象**：守卫把 currentUser 挂在 req 上，
  //    每次 getRequest() 都新建对象的话，注入结果永远读不到
  const req: Record<string, unknown> = {
    headers,
    originalUrl: opts.url ?? '/api/user/account/profile',
    url: opts.url ?? '/api/user/account/profile',
  };

  const metadata = new Map<string, boolean>();
  if (opts.publicRoute) metadata.set(IS_PUBLIC_KEY, true);
  if (opts.optionalAuth) metadata.set(IS_OPTIONAL_AUTH_KEY, true);

  const context = {
    getType: () => opts.type ?? 'http',
    getHandler: () => 'handler',
    getClass: () => 'class',
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;

  // getAllAndOverride 收到 [handler, class] 两个 key，这里忽略它们只看 metadata
  const reflector = {
    getAllAndOverride: (key: string) => metadata.get(key),
  } as unknown as Reflector;

  return { context, req, reflector };
}

function makeGuard(opts: {
  reflector: Reflector;
  user?: FakeUser | null;
  verify?: (token: string) => Promise<UserJwtPayload>;
}): { guard: UserAuthGuard; findUnique: ReturnType<typeof vi.fn> } {
  const findUnique = vi.fn(async () => opts.user ?? null);
  const jwt = {
    verifyAsync: vi.fn(opts.verify ?? (async () => ({ sub: 1, type: 'user' }))),
  } as unknown as JwtService;
  const guard = new UserAuthGuard(
    jwt,
    { user: { findUnique } } as never,
    { userSecret: SECRET, adminSecret: 'b', playlistSecret: 'p' } as never,
    opts.reflector,
  );
  return { guard, findUnique };
}

async function expectBiz(
  promise: Promise<unknown>,
  code: number,
): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(BizException);
  await promise.catch((e: BizException) => expect(e.code).toBe(code));
}

/**
 * 守卫的 8 步顺序就是安全边界本身。这里逐步钉死，
 * 尤其是**「有 Authorization 头但格式错误」不能降级成匿名** ——
 * 那会让带损坏 token 的用户看到「界面已登录、内容全是锁」。
 */
describe('UserAuthGuard', () => {
  it('① 非 HTTP 上下文直接放过', async () => {
    const { context, reflector: r } = makeContext({ type: 'rpc' });
    const { guard } = makeGuard({ reflector: r });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('② /api/admin/* 交给 AdminAuthGuard，本守卫放过', async () => {
    const { context, reflector: r } = makeContext({ url: '/api/Admin/auth/me' });
    const { guard } = makeGuard({ reflector: r });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('③ @Public() 放过', async () => {
    const { context, reflector: r } = makeContext({ publicRoute: true });
    const { guard } = makeGuard({ reflector: r });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('④ 无头 + @OptionalAuth() → 注入 null 并放过', async () => {
    const { context, req, reflector: r } = makeContext({ optionalAuth: true });
    const { guard, findUnique } = makeGuard({ reflector: r });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req['currentUser']).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('④ 无头且非 @OptionalAuth() → 20003', async () => {
    const { context, reflector: r } = makeContext();
    const { guard } = makeGuard({ reflector: r });
    await expectBiz(guard.canActivate(context), EC.UNAUTHORIZED);
  });

  it('⑤ 格式错误的 Authorization → 20003，即使标了 @OptionalAuth()', async () => {
    for (const header of ['Basic abc', 'Bearer', 'abc.def.ghi']) {
      const { context, reflector: r } = makeContext({
        authorization: header,
        optionalAuth: true, // ← 关键：可选登录也不能把坏 token 当匿名
      });
      const { guard } = makeGuard({ reflector: r });
      await expectBiz(guard.canActivate(context), EC.UNAUTHORIZED);
    }
  });

  it('⑥ 验签失败 → 20003', async () => {
    const { context, reflector: r } = makeContext({ authorization: 'Bearer bad' });
    const { guard } = makeGuard({
      reflector: r,
      verify: async () => {
        throw new Error('invalid signature');
      },
    });
    await expectBiz(guard.canActivate(context), EC.UNAUTHORIZED);
  });

  it('⑥ B 端 token（type=admin）打 C 端接口 → 20003', async () => {
    const { context, reflector: r } = makeContext({ authorization: 'Bearer x' });
    const { guard } = makeGuard({
      reflector: r,
      verify: async () => ({ sub: 1, type: 'admin' }) as unknown as UserJwtPayload,
    });
    await expectBiz(guard.canActivate(context), EC.UNAUTHORIZED);
  });

  it('⑦ 用户不存在 → 20003', async () => {
    const { context, reflector: r } = makeContext({ authorization: 'Bearer x' });
    const { guard } = makeGuard({ reflector: r, user: null });
    await expectBiz(guard.canActivate(context), EC.UNAUTHORIZED);
  });

  it('⑦ 用户被禁用 → 20004（即使 token 完全有效）', async () => {
    const { context, reflector: r } = makeContext({ authorization: 'Bearer x' });
    const { guard } = makeGuard({
      reflector: r,
      user: { id: 1, username: 'u', status: 'DISABLED' },
    });
    await expectBiz(guard.canActivate(context), EC.USER_DISABLED);
  });

  it('⑧ 通过时注入不含 passwordHash 的实体，且查询显式 omit', async () => {
    const { context, req, reflector: r } = makeContext({ authorization: 'Bearer x' });
    const user: FakeUser = { id: 7, username: 'u', status: 'ACTIVE' };
    const { guard, findUnique } = makeGuard({ reflector: r, user });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req['currentUser']).toBe(user);

    // 守卫若把 passwordHash 查出来挂到 req 上，任何一处 `console.log(req)` 都会泄露
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ omit: { passwordHash: true } }),
    );
  });
});
