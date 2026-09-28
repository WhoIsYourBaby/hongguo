import { JwtService } from '@nestjs/jwt';
import { describe, expect, it, vi } from 'vitest';

import { UserAuthService } from './auth.service.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import type { UserJwtPayload } from '../../../common/auth/jwt-payload.js';

const SECRET = 'unit-test-c-secret';
const DAY = 24 * 60 * 60;
const nowSec = () => Math.floor(Date.now() / 1000);

interface FakeUser {
  id: number;
  username: string;
  status: string;
  passwordHash: string;
}

const ACTIVE_USER: FakeUser = {
  id: 7,
  username: 'u',
  status: 'ACTIVE',
  passwordHash: '$2a$10$abcdefghijklmnopqrstuv',
};

function makeService(opts: {
  user?: FakeUser | null;
  payload?: UserJwtPayload | Error;
  registerEnabled?: boolean;
}) {
  const findUnique = vi.fn(async () => opts.user ?? null);
  const signAsync = vi.fn(async () => 'signed-token');
  const verifyAsync = vi.fn(async () => {
    if (opts.payload instanceof Error) throw opts.payload;
    return opts.payload ?? { sub: 7, type: 'user' };
  });

  const jwt = { signAsync, verifyAsync } as unknown as JwtService;
  const prisma = {
    user: { findUnique },
    userDevice: { upsert: vi.fn(async () => ({})) },
  };
  const keys = { userSecret: SECRET, expiresIn: '7d' };
  const config = { get: vi.fn(async () => opts.registerEnabled ?? true) };

  const service = new UserAuthService(
    prisma as never,
    jwt,
    keys as never,
    config as never,
  );
  return { service, signAsync, verifyAsync, findUnique };
}

async function expectBiz(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(BizException);
  await promise.catch((e: BizException) => expect(e.code).toBe(code));
}

/**
 * `/refresh` 是 `@Public()` 且**接受已过期的 token**，是整个认证链路里
 * 最容易被拿来做文章的地方。两道时间限制必须各自独立生效：
 *   ① 旧 token 过期不超过 7 天（宽限期）
 *   ② 会话总时长不超过 30 天（绝对上限，`ses` 承载）
 *
 * 只有 ① 的话，每 ≤14 天刷一次就能**永久维持**一个泄露的 token ——
 * 新 token 自己又享有 7 天有效期 + 7 天宽限，循环没有尽头。
 */
describe('UserAuthService.refresh', () => {
  it('未过期的 token → 续签成功', async () => {
    const { service, signAsync } = makeService({
      user: ACTIVE_USER,
      payload: { sub: 7, type: 'user', exp: nowSec() + 3 * DAY, ses: nowSec() - DAY },
    });

    const result = await service.refresh('old-token');
    expect(result.token).toBe('signed-token');
    expect(signAsync).toHaveBeenCalledTimes(1);
  });

  it('过期 3 天（宽限期内）→ 仍可续签', async () => {
    const { service } = makeService({
      user: ACTIVE_USER,
      payload: { sub: 7, type: 'user', exp: nowSec() - 3 * DAY, ses: nowSec() - 10 * DAY },
    });
    await expect(service.refresh('old')).resolves.toBeTruthy();
  });

  it('过期 8 天（超出宽限期）→ 20003', async () => {
    const { service } = makeService({
      user: ACTIVE_USER,
      payload: { sub: 7, type: 'user', exp: nowSec() - 8 * DAY, ses: nowSec() - 10 * DAY },
    });
    await expectBiz(service.refresh('old'), EC.UNAUTHORIZED);
  });

  /**
   * ⚠️ **绝对上限**。这里模拟「一直在续签、从未重新登录」的攻击链：
   * 旧 token 刚过期 1 天（宽限期内，第 ① 条过得去），但会话起点在 31 天前。
   */
  it('会话超过 30 天 → 20003，即使 token 本身还在宽限期内', async () => {
    const { service } = makeService({
      user: ACTIVE_USER,
      payload: { sub: 7, type: 'user', exp: nowSec() - DAY, ses: nowSec() - 31 * DAY },
    });
    await expectBiz(service.refresh('old'), EC.UNAUTHORIZED);
  });

  it('会话刚好 29 天 → 允许', async () => {
    const { service } = makeService({
      user: ACTIVE_USER,
      payload: { sub: 7, type: 'user', exp: nowSec() + DAY, ses: nowSec() - 29 * DAY },
    });
    await expect(service.refresh('old')).resolves.toBeTruthy();
  });

  /**
   * ⚠️ **续签不能把会话起点一起刷新** —— 否则每刷一次就重置 30 天，
   *    绝对上限形同虚设。
   */
  it('新 token 沿用原始 ses，而不是当前时间', async () => {
    const originalSes = nowSec() - 20 * DAY;
    const { service, signAsync } = makeService({
      user: ACTIVE_USER,
      payload: { sub: 7, type: 'user', exp: nowSec() + DAY, ses: originalSes },
    });

    await service.refresh('old');

    const [payload] = signAsync.mock.calls[0] as unknown as [UserJwtPayload];
    expect(payload.ses).toBe(originalSes);
    expect(payload.ses).not.toBe(nowSec());
  });

  it('没有 ses 的旧 token 用 iat 兜底（兼容已签发的 token）', async () => {
    const iat = nowSec() - 2 * DAY;
    const { service, signAsync } = makeService({
      user: ACTIVE_USER,
      payload: { sub: 7, type: 'user', exp: nowSec() + DAY, iat },
    });

    await service.refresh('old');
    const [payload] = signAsync.mock.calls[0] as unknown as [UserJwtPayload];
    expect(payload.ses).toBe(iat);
  });

  it('既没有 ses 也没有 iat → 20003（不能当成「刚登录」放行）', async () => {
    const { service } = makeService({
      user: ACTIVE_USER,
      payload: { sub: 7, type: 'user', exp: nowSec() + DAY },
    });
    await expectBiz(service.refresh('old'), EC.UNAUTHORIZED);
  });

  it('既没有 exp → 20003', async () => {
    const { service } = makeService({
      user: ACTIVE_USER,
      payload: { sub: 7, type: 'user', ses: nowSec() - DAY },
    });
    await expectBiz(service.refresh('old'), EC.UNAUTHORIZED);
  });

  it('验签失败 → 20003', async () => {
    const { service } = makeService({ payload: new Error('invalid signature') });
    await expectBiz(service.refresh('bad'), EC.UNAUTHORIZED);
  });

  it('拿 B 端 token 续签 → 20003', async () => {
    const { service } = makeService({
      user: ACTIVE_USER,
      payload: { sub: 1, type: 'admin', exp: nowSec() + DAY, ses: nowSec() } as never,
    });
    await expectBiz(service.refresh('admin-token'), EC.UNAUTHORIZED);
  });

  it('用户已被删除 → 20003', async () => {
    const { service } = makeService({
      user: null,
      payload: { sub: 7, type: 'user', exp: nowSec() + DAY, ses: nowSec() },
    });
    await expectBiz(service.refresh('old'), EC.UNAUTHORIZED);
  });

  /** 封禁要**立即**生效 —— 不能等 token 自然过期 */
  it('用户已被禁用 → 20004', async () => {
    const { service } = makeService({
      user: { ...ACTIVE_USER, status: 'DISABLED' },
      payload: { sub: 7, type: 'user', exp: nowSec() + DAY, ses: nowSec() },
    });
    await expectBiz(service.refresh('old'), EC.USER_DISABLED);
  });
});

describe('UserAuthService 注册风控开关', () => {
  it('register_enabled 为 false 时拒绝注册、且不建任何数据', async () => {
    const { service, findUnique } = makeService({ registerEnabled: false });
    await expectBiz(
      service.register({ username: 'newbie', password: 'abcd1234' }),
      EC.REGISTER_CLOSED,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('弱密码在落库前就被拒（20005），不消耗数据库写入', async () => {
    const { service, findUnique } = makeService({ registerEnabled: true });
    await expectBiz(
      service.register({ username: 'newbie', password: '12345678' }),
      EC.WEAK_PASSWORD,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });
});
