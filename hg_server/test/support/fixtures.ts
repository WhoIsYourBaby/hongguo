/**
 * e2e 测试夹具工具。
 *
 * 原则：
 * - 账号由每个 spec 在运行期自己创建，口令**每轮随机**，不依赖任何预置账号；
 * - 管理员账号只「禁用 + 打乱 password_hash」，不硬删（`admin_operation_log`
 *   的 `adminUserId` 是 RESTRICT 外键）；
 * - 本文件只被 `test/` 引用，`tsconfig.build.json` 排除了 `test/`，不会进部署包。
 */
import { randomBytes } from 'node:crypto';

import bcrypt from 'bcryptjs';

import {
  BCRYPT_ROUNDS,
  checkPassword,
} from '../../src/common/constants/password-policy.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type {
  AccountStatus,
  AdminRole,
} from '../../src/generated/prisma/enums.js';
import { generateInviteCode } from '../../src/modules/user/auth/invite-code.js';

/** 生成满足服务端密码策略（8–64 位、非全数字、≤72 字节）的随机口令 */
export function randomPassword(): string {
  for (let i = 0; i < 10; i += 1) {
    const candidate = `E2e${randomBytes(12).toString('hex')}9`;
    if (checkPassword(candidate) === null) return candidate;
  }
  throw new Error('无法生成符合密码策略的随机口令');
}

/** 每次运行唯一的后缀，用于用户名/标题等 */
export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export interface AdminFixture {
  id: number;
  username: string;
  password: string;
  role: AdminRole;
}

/**
 * 创建一个后台账号夹具。
 *
 * `passwordChangedAtNull` 只有 `password.mjs` 对应的「首登强制改密」场景需要；
 * 其余夹具默认写入当前时间，避免触发改密提示干扰页面断言。
 */
export async function createAdminFixture(
  prisma: PrismaClient,
  opts: {
    role: AdminRole;
    username: string;
    password?: string;
    nickname?: string;
    passwordChangedAtNull?: boolean;
    status?: AccountStatus;
  },
): Promise<AdminFixture> {
  const password = opts.password ?? randomPassword();
  const passwordHash = await hashPassword(password);

  const created = await prisma.adminUser.create({
    data: {
      username: opts.username,
      passwordHash,
      nickname: opts.nickname ?? `E2E ${opts.role}`,
      role: opts.role,
      status: opts.status ?? 'ACTIVE',
      passwordChangedAt: opts.passwordChangedAtNull ? null : new Date(),
      remark: 'e2e fixture',
    },
    select: { id: true },
  });

  return { id: created.id, username: opts.username, password, role: opts.role };
}

/** 批量禁用后台夹具：DISABLED + 覆盖成不可用哈希 */
export async function disableAdminFixtures(
  prisma: PrismaClient,
  ids: number[],
): Promise<void> {
  if (ids.length === 0) return;
  await prisma.adminUser.updateMany({
    where: { id: { in: ids } },
    data: {
      status: 'DISABLED',
      passwordHash: `disabled-by-e2e-${Date.now()}`,
    },
  });
}

export interface UserFixture {
  id: number;
  username: string;
  password: string;
}

/** 创建 C 端用户 + 对应的 coin_account（与注册接口的数据形态一致） */
export async function createUserFixture(
  prisma: PrismaClient,
  opts: {
    username: string;
    password?: string;
    nickname?: string;
    vipExpireAt?: Date | null;
  },
): Promise<UserFixture> {
  const password = opts.password ?? randomPassword();
  const passwordHash = await hashPassword(password);

  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        username: opts.username,
        passwordHash,
        nickname: opts.nickname ?? opts.username,
        inviteCode: generateInviteCode(),
        ...(opts.vipExpireAt !== undefined
          ? { vipExpireAt: opts.vipExpireAt }
          : {}),
      },
      select: { id: true },
    });
    await tx.coinAccount.create({ data: { userId: user.id, balance: 0 } });
    return user;
  });

  return { id: created.id, username: opts.username, password };
}

/**
 * 确保存在一个「剧的 creator 锚点」后台账号。
 *
 * 部分 spec 需要把一个真实 `admin_user` 作为 `drama.createdBy` 外键。seed 不再
 * 创建超管后，全新测试库没有账号；这里用固定用户名 + 随机口令 upsert，避免
 * 每个 spec 各自维护一份。
 */
export async function ensureAnchorAdmin(
  prisma: PrismaClient,
): Promise<{ id: number; username: string; password: string }> {
  const username = 'e2e_anchor_admin';
  const password = randomPassword();
  const passwordHash = await hashPassword(password);

  const existing = await prisma.adminUser.findUnique({
    where: { username },
    select: { id: true },
  });

  if (existing) {
    await prisma.adminUser.update({
      where: { id: existing.id },
      data: {
        passwordHash,
        role: 'CREATOR',
        status: 'ACTIVE',
        passwordChangedAt: new Date(),
        remark: 'e2e anchor',
      },
    });
    return { id: existing.id, username, password };
  }

  const created = await prisma.adminUser.create({
    data: {
      username,
      passwordHash,
      nickname: 'E2E anchor',
      role: 'CREATOR',
      status: 'ACTIVE',
      passwordChangedAt: new Date(),
      remark: 'e2e anchor',
    },
    select: { id: true },
  });
  return { id: created.id, username, password };
}

/**
 * 删除自建 C 端用户及其直接依赖行（按外键方向）。
 *
 * 适用于 play / account 这类只写 play_history、coin_account、episode_unlock 的
 * 简单夹具。若用户产生过评论、点赞等跨用户数据，请改用更完整的清理脚本。
 */
export async function deleteUserFixtures(
  prisma: PrismaClient,
  userIds: number[],
): Promise<void> {
  if (userIds.length === 0) return;

  await prisma.$transaction(async (tx) => {
    await tx.commentLike.deleteMany({ where: { userId: { in: userIds } } });
    await tx.comment.deleteMany({ where: { userId: { in: userIds } } });
    await tx.userLike.deleteMany({ where: { userId: { in: userIds } } });
    await tx.userFavorite.deleteMany({ where: { userId: { in: userIds } } });
    await tx.report.deleteMany({ where: { reporterId: { in: userIds } } });
    await tx.coinLedger.deleteMany({ where: { userId: { in: userIds } } });
    await tx.episodeUnlock.deleteMany({ where: { userId: { in: userIds } } });
    await tx.vipOrder.deleteMany({ where: { userId: { in: userIds } } });
    await tx.coinOrder.deleteMany({ where: { userId: { in: userIds } } });
    await tx.coinAccount.deleteMany({ where: { userId: { in: userIds } } });
    await tx.userDevice.deleteMany({ where: { userId: { in: userIds } } });
    await tx.searchHistory.deleteMany({ where: { userId: { in: userIds } } });
    await tx.playHistory.deleteMany({ where: { userId: { in: userIds } } });
    await tx.user.deleteMany({ where: { id: { in: userIds } } });
  });
}
