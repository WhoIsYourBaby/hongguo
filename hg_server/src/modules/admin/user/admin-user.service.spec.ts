import { describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';

import { EC } from '../../../common/constants/error-code.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { AdminUserService } from './admin-user.service.js';
import type { ListUsersDto } from './dto/admin-user.dto.js';

/**
 * `AdminUserService` 单测。
 *
 * ⚠️ 这里测的都是**「错了也不报错、只会悄悄给错结果」**的东西：
 *
 * 1. **`isVip` 的判据是 `vip_expire_at > now`**，不是 `IS NOT NULL`
 *    （`b05` §5.6）。写成 `not: null` 会把「开通过但已过期」的用户算成会员 ——
 *    列表徽标与筛选结果自相矛盾，接口照常 200。
 *    反向也一样：`isVip=false` 若只写 `vipExpireAt: null`，
 *    **已过期的会员会从「非会员」列表里消失**。
 * 2. **`keyword` 与 `isVip` 各有一个 `OR`** —— 挂在同一个 where 对象上
 *    会**后者覆盖前者**，于是「按关键词 + 非会员」静默退化成
 *    「只看非会员」。这是本模块最容易写错、且最难自查的一处。
 * 3. **`now` 只取一次**：筛选用的时刻与 VO 里 `isVip` 用的时刻必须是同一个，
 *    否则临界点上「筛出来的行」与「行上标的会员标」不一致。
 * 4. **合并分页**：`total` 是两表之和（**全量**，不是本页条数），
 *    且跨页不得重复/漏行。
 * 5. **子资源不存在的用户必须 `21202`**，不能返回空列表 ——
 *    否则界面显示「该用户暂无订单」，而实际是 id 打错了。
 * 6. **重置密码**（`b05` §5.11）：写进去的必须是 bcrypt 哈希而不是明文、
 *    `where` 里必须带 `status: ACTIVE`（先读再判会被并发封禁绕过）、
 *    弱密码必须 `21206` 且**一个字节都不写**。
 */

// ────────────────────────── 假数据 ──────────────────────────

const NOW = new Date('2026-10-13T10:00:00.000Z');
/** 未来（仍是会员）/ 过去（已过期） */
const FUTURE = new Date('2026-12-01T00:00:00.000Z');
const PAST = new Date('2026-03-01T00:00:00.000Z');

interface FakeUser {
  id: number;
  username: string;
  nickname: string;
  vipExpireAt: Date | null;
  status: 'ACTIVE' | 'DISABLED';
  createdAt: Date;
  lastLoginAt: Date | null;
  coinAccount: {
    balance: number;
    totalRecharged: number;
    totalConsumed: number;
  } | null;
  avatar: string | null;
  inviteCode: string | null;
  invitedBy: number | null;
}

function user(over: Partial<FakeUser> = {}): FakeUser {
  return {
    id: 1,
    username: 'zhangsan',
    nickname: '张三',
    vipExpireAt: null,
    status: 'ACTIVE',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    lastLoginAt: null,
    coinAccount: { balance: 600, totalRecharged: 1000, totalConsumed: 400 },
    avatar: null,
    inviteCode: 'AB12CD',
    invitedBy: null,
    ...over,
  };
}

interface FakeOrder {
  orderNo: string;
  userId: number;
  createdAt: Date;
  planId: number;
  amountCents: number;
  status: string;
  payChannel: string;
  paidAt: Date | null;
  days?: number;
  startAt?: Date | null;
  endAt?: Date | null;
  coinAmount?: number;
  plan: { name: string };
}

function vipOrder(over: Partial<FakeOrder> = {}): FakeOrder {
  return {
    orderNo: 'V001',
    userId: 1,
    createdAt: NOW,
    planId: 1,
    amountCents: 1900,
    status: 'PAID',
    payChannel: 'MOCK',
    paidAt: NOW,
    days: 30,
    startAt: NOW,
    endAt: FUTURE,
    plan: { name: '月卡' },
    ...over,
  };
}

function coinOrder(over: Partial<FakeOrder> = {}): FakeOrder {
  return {
    orderNo: 'C001',
    userId: 1,
    createdAt: NOW,
    planId: 2,
    amountCents: 600,
    coinAmount: 60,
    status: 'PAID',
    payChannel: 'MOCK',
    paidAt: NOW,
    plan: { name: '60 金币' },
    ...over,
  };
}

// ────────────────────────── where 语义 ──────────────────────────

type Cond = Record<string, unknown>;

/** 真的实现 `where` 的语义子集 —— 断言才有意义（不是「传什么都返回」） */
function matchesUser(row: FakeUser, where: Cond): boolean {
  if (where.status !== undefined && row.status !== where.status) return false;

  // 单字段形态：{ vipExpireAt: { gt } }
  const vip = where.vipExpireAt as { gt?: Date } | undefined;
  if (vip?.gt && !(row.vipExpireAt !== null && row.vipExpireAt > vip.gt)) {
    return false;
  }

  // OR 块：关键词（username/nickname）或非会员（null / lte）
  const or = where.OR as Cond[] | undefined;
  if (or) {
    const hit = or.some((branch) => {
      if ('username' in branch) {
        const want = (branch.username as { contains: string }).contains;
        return row.username.includes(want) || row.nickname.includes(want);
      }
      if ('vipExpireAt' in branch) {
        const v = branch.vipExpireAt as { lte?: Date } | null;
        if (v === null) return row.vipExpireAt === null;
        if (v.lte) return row.vipExpireAt !== null && row.vipExpireAt <= v.lte;
      }
      return false;
    });
    if (!hit) return false;
  }

  // AND 块
  const and = where.AND as Cond[] | undefined;
  if (and && !and.every((sub) => matchesUser(row, sub))) return false;

  return true;
}

// ────────────────────────── fake Prisma ──────────────────────────

function makeService(opts: {
  users?: FakeUser[];
  vipOrders?: FakeOrder[];
  coinOrders?: FakeOrder[];
  unlocks?: Array<Record<string, unknown>>;
  ledger?: Array<Record<string, unknown>>;
  counts?: Partial<Record<'favorite' | 'history' | 'unlock', number>>;
}) {
  const users = opts.users ?? [];
  const vipOrders = opts.vipOrders ?? [];
  const coinOrders = opts.coinOrders ?? [];
  const unlocks = opts.unlocks ?? [];
  const ledger = opts.ledger ?? [];
  const counts = opts.counts ?? {};

  const userFindMany = vi.fn(async (args: Cond) =>
    users.filter((u) => matchesUser(u, args.where as Cond)),
  );
  const userCount = vi.fn(
    async (args: Cond) =>
      users.filter((u) => matchesUser(u, args.where as Cond)).length,
  );
  const userFindUnique = vi.fn(
    async (args: Cond) =>
      users.find((u) => u.id === (args.where as { id: number }).id) ?? null,
  );
  const userUpdate = vi.fn(async () => ({}));

  /**
   * `updateMany` —— 重置密码用它把「必须是 ACTIVE」写进 `where`
   * （`b02` 的并发绕过坑，见 `b05` §5.11）。
   *
   * ⚠️ 这里**真的实现 `where` 语义**（按 `id` + `status` 过滤），
   * 否则「条件写没写进 where」这条断言就是空转：用 `vi.fn(async () => ({count: 1}))`
   * 无论 Service 传什么都会返回成功。
   */
  const userUpdateMany = vi.fn(async (args: Cond) => {
    const where = args.where as { id: number; status?: string };
    const hit = users.filter(
      (u) =>
        u.id === where.id &&
        (where.status === undefined || u.status === where.status),
    );
    return { count: hit.length };
  });

  /** 两张订单表：按 `createdAt desc, orderNo desc` 排好后取前 `take` 条（Service 不做 skip） */
  const sortedDesc = (rows: FakeOrder[]) =>
    [...rows].sort((a, b) => {
      const t = b.createdAt.getTime() - a.createdAt.getTime();
      return t !== 0 ? t : b.orderNo.localeCompare(a.orderNo);
    });

  const vipFindMany = vi.fn(async (args: { take?: number }) =>
    sortedDesc(vipOrders).slice(0, args.take),
  );
  const coinFindMany = vi.fn(async (args: { take?: number }) =>
    sortedDesc(coinOrders).slice(0, args.take),
  );

  const prisma = {
    user: {
      findMany: userFindMany,
      count: userCount,
      findUnique: userFindUnique,
      update: userUpdate,
      updateMany: userUpdateMany,
    },
    vipOrder: {
      findMany: vipFindMany,
      count: vi.fn(async () => vipOrders.length),
    },
    coinOrder: {
      findMany: coinFindMany,
      count: vi.fn(async () => coinOrders.length),
    },
    userFavorite: { count: vi.fn(async () => counts.favorite ?? 0) },
    playHistory: { count: vi.fn(async () => counts.history ?? 0) },
    episodeUnlock: {
      findMany: vi.fn(async () => unlocks),
      count: vi.fn(async () => counts.unlock ?? unlocks.length),
    },
    coinLedger: {
      findMany: vi.fn(async () => ledger),
      count: vi.fn(async () => ledger.length),
    },
  } as unknown as PrismaService;

  return {
    service: new AdminUserService(prisma),
    userFindMany,
    userCount,
    userFindUnique,
    userUpdate,
    userUpdateMany,
    vipFindMany,
    coinFindMany,
  };
}

function listQuery(over: Partial<ListUsersDto> = {}): ListUsersDto {
  return { page: 1, pageSize: 20, skip: 0, take: 20, ...over } as ListUsersDto;
}

const pageQuery = (over: Record<string, number> = {}) =>
  ({ page: 1, pageSize: 20, skip: 0, take: 20, ...over }) as never;

/** 会员 / 已过期会员 / 从未开通 —— 三种状态的样本 */
const THREE_KINDS = [
  user({ id: 3, username: 'vip', nickname: '会员', vipExpireAt: FUTURE }),
  user({ id: 2, username: 'expired', nickname: '过期会员', vipExpireAt: PAST }),
  user({ id: 1, username: 'plain', nickname: '普通人', vipExpireAt: null }),
];

// ══════════════════════════ isVip 语义 ══════════════════════════

describe('AdminUser · isVip 是计算字段（b05 §5.6）', () => {
  it('⚠️ `isVip=true` 只返回**未过期**的会员，已过期的**不算**', async () => {
    const { service } = makeService({ users: THREE_KINDS });
    const res = await service.listUsers(listQuery({ isVip: true }));
    expect(res.list.map((u) => u.username)).toEqual(['vip']);
  });

  it('⚠️ `isVip=false` 同时包含「从未开通」与「已过期」—— 只写 `null` 会漏掉已过期的', async () => {
    const { service } = makeService({ users: THREE_KINDS });
    const res = await service.listUsers(listQuery({ isVip: false }));
    expect(res.list.map((u) => u.username).sort()).toEqual([
      'expired',
      'plain',
    ]);
  });

  it('不传 `isVip` → 三种都返回（不加任何 VIP 条件）', async () => {
    const { service, userFindMany } = makeService({ users: THREE_KINDS });
    const res = await service.listUsers(listQuery());
    expect(res.total).toBe(3);
    const where = userFindMany.mock.calls[0][0].where as Cond;
    expect(where).not.toHaveProperty('vipExpireAt');
    expect(where).not.toHaveProperty('AND');
  });

  it('⚠️ 筛选条件**不是** `vipExpireAt: { not: null }`', async () => {
    const { service, userFindMany } = makeService({ users: THREE_KINDS });
    await service.listUsers(listQuery({ isVip: true }));
    const where = userFindMany.mock.calls[0][0].where as Cond;
    // 条件在 `AND` 块里（避免与 keyword 的 OR 互相覆盖）
    const vip = (where.AND as Cond[])[0].vipExpireAt as Record<string, unknown>;
    expect(vip).toHaveProperty('gt');
    expect(vip).not.toHaveProperty('not');
    expect(vip.gt).toBeInstanceOf(Date);
  });

  it('⚠️ 行上的 `isVip` 与筛选一致：已过期 → `false`，即使 `vipExpireAt` 非 null', async () => {
    const { service } = makeService({ users: THREE_KINDS });
    const res = await service.listUsers(listQuery());
    const byName = Object.fromEntries(res.list.map((u) => [u.username, u]));
    expect(byName.vip.isVip).toBe(true);
    expect(byName.expired.isVip).toBe(false);
    expect(byName.expired.vipExpireAt).not.toBeNull(); // 非 null 但仍不是会员
    expect(byName.plain.isVip).toBe(false);
    expect(byName.plain.vipExpireAt).toBeNull();
  });

  it('`coinAccount` 缺失（还没充值过）→ 余额 `0`，不崩', async () => {
    const { service } = makeService({
      users: [user({ id: 9, coinAccount: null })],
    });
    const res = await service.listUsers(listQuery());
    expect(res.list[0].coinBalance).toBe(0);
  });

  it('列表按 `id DESC` 排序（`b05` §5.5，走主键）', async () => {
    const { service, userFindMany } = makeService({ users: THREE_KINDS });
    await service.listUsers(listQuery());
    expect(userFindMany.mock.calls[0][0].orderBy).toEqual({ id: 'desc' });
  });

  it('分页字段回给前端的是 `page`（不是 `currentPage`）', async () => {
    const { service } = makeService({ users: THREE_KINDS });
    const res = await service.listUsers(
      listQuery({ page: 2, pageSize: 2, skip: 2, take: 2 }),
    );
    expect(res.page).toBe(2);
    expect(res.pageSize).toBe(2);
    expect(res.total).toBe(3); // total 是**全量**，不是本页条数
  });
});

// ══════════════════════════ 两个 OR 不能互相覆盖 ══════════════════════════

describe('AdminUser · keyword 与 isVip 必须同时生效', () => {
  const mixed = [
    user({
      id: 5,
      username: 'zhang_vip',
      nickname: '张会员',
      vipExpireAt: FUTURE,
    }),
    user({
      id: 4,
      username: 'zhang_plain',
      nickname: '张普通',
      vipExpireAt: null,
    }),
    user({
      id: 3,
      username: 'li_vip',
      nickname: '李会员',
      vipExpireAt: FUTURE,
    }),
    user({
      id: 2,
      username: 'li_plain',
      nickname: '李普通',
      vipExpireAt: null,
    }),
  ];

  it('⚠️ 「关键词 + 非会员」两个条件同时生效（不是后者覆盖前者）', async () => {
    const { service } = makeService({ users: mixed });
    const res = await service.listUsers(
      listQuery({ keyword: 'zhang', isVip: false }),
    );
    // 只覆盖 keyword 会返回 zhang_vip + zhang_plain；
    // 只覆盖 isVip 会返回 4 条里的 2 条非会员。正确结果是交集：1 条。
    expect(res.list.map((u) => u.username)).toEqual(['zhang_plain']);
  });

  it('「关键词 + 会员」同样取交集', async () => {
    const { service } = makeService({ users: mixed });
    const res = await service.listUsers(
      listQuery({ keyword: 'vip', isVip: true }),
    );
    expect(res.list.map((u) => u.username).sort()).toEqual([
      'li_vip',
      'zhang_vip',
    ]);
  });

  it('⚠️ 顶层**没有** `OR` 键 —— 两个 OR 各自成块由 `AND` 汇合', async () => {
    const { service, userFindMany } = makeService({ users: mixed });
    await service.listUsers(listQuery({ keyword: 'zhang', isVip: false }));
    const where = userFindMany.mock.calls[0][0].where as Cond;
    expect(where).not.toHaveProperty('OR');
    expect(where.AND).toHaveLength(2);
  });

  it('加上 `status` 后三个条件仍同时生效', async () => {
    const { service } = makeService({
      users: [
        user({
          id: 2,
          username: 'zhang_a',
          nickname: 'A',
          vipExpireAt: null,
          status: 'DISABLED',
        }),
        user({
          id: 1,
          username: 'zhang_b',
          nickname: 'B',
          vipExpireAt: null,
          status: 'ACTIVE',
        }),
      ],
    });
    const res = await service.listUsers(
      listQuery({ keyword: 'zhang', isVip: false, status: 'DISABLED' }),
    );
    expect(res.list.map((u) => u.username)).toEqual(['zhang_a']);
  });

  it('只给 `keyword` 时也包在 `AND` 里（不直接挂顶层 `OR`）', async () => {
    const { service, userFindMany } = makeService({ users: mixed });
    await service.listUsers(listQuery({ keyword: 'zhang' }));
    const where = userFindMany.mock.calls[0][0].where as Cond;
    expect(where.AND).toHaveLength(1);
  });
});

// ══════════════════════════ 详情 ══════════════════════════

describe('AdminUser · 详情聚合（b05 §5.7）', () => {
  it('`orderCount` 是 VIP 单 + 金币单**之和**', async () => {
    const { service } = makeService({
      users: [user({ id: 1 })],
      vipOrders: [vipOrder({ orderNo: 'V1' }), vipOrder({ orderNo: 'V2' })],
      coinOrders: [coinOrder({ orderNo: 'C1' })],
    });
    const vo = await service.getUserDetail(1);
    expect(vo.orderCount).toBe(3);
  });

  it('四类计数分别来自各自的数据源', async () => {
    const { service } = makeService({
      users: [user({ id: 1 })],
      counts: { favorite: 7, history: 5, unlock: 3 },
    });
    const vo = await service.getUserDetail(1);
    expect(vo.favoriteCount).toBe(7);
    expect(vo.historyCount).toBe(5);
    expect(vo.unlockCount).toBe(3);
  });

  it('详情带出头像 / 邀请码 / 邀请人 / 累计充消', async () => {
    const { service } = makeService({
      users: [
        user({
          id: 1,
          avatar: 'https://cos.example/a.jpg',
          inviteCode: 'XY99',
          invitedBy: 42,
        }),
      ],
    });
    const vo = await service.getUserDetail(1);
    expect(vo).toMatchObject({
      avatar: 'https://cos.example/a.jpg',
      inviteCode: 'XY99',
      invitedBy: 42,
      totalRecharged: 1000,
      totalConsumed: 400,
      coinBalance: 600,
    });
  });

  it('⚠️ 用户不存在 → `21202`', async () => {
    const { service } = makeService({ users: [] });
    await expect(service.getUserDetail(999)).rejects.toMatchObject({
      code: EC.USER_NOT_FOUND,
    });
  });

  it('⚠️ VO 里**没有** `passwordHash` 字段（select 白名单 + 映射白名单）', async () => {
    const { service, userFindUnique } = makeService({
      users: [user({ id: 1 })],
    });
    const vo = await service.getUserDetail(1);
    expect(vo).not.toHaveProperty('passwordHash');
    // 连查都不查它：select 里没有该键
    const select = userFindUnique.mock.calls[0][0].select as Record<
      string,
      unknown
    >;
    expect(select).not.toHaveProperty('passwordHash');
  });
});

// ══════════════════════════ 封禁 / 解封 ══════════════════════════

describe('AdminUser · 封禁 / 解封', () => {
  it('封禁：写入目标状态', async () => {
    const { service, userUpdate } = makeService({
      users: [user({ id: 1, status: 'ACTIVE' })],
    });
    await expect(
      service.updateStatus(1, { status: 'DISABLED' }),
    ).resolves.toEqual({
      ok: true,
    });
    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { status: 'DISABLED' },
    });
  });

  it('解封：状态反向', async () => {
    const { service, userUpdate } = makeService({
      users: [user({ id: 1, status: 'DISABLED' })],
    });
    await service.updateStatus(1, { status: 'ACTIVE' });
    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { status: 'ACTIVE' },
    });
  });

  it('⚠️ 幂等：重复封禁**不发写请求**，也返回成功', async () => {
    const { service, userUpdate } = makeService({
      users: [user({ id: 1, status: 'DISABLED' })],
    });
    await expect(
      service.updateStatus(1, { status: 'DISABLED' }),
    ).resolves.toEqual({
      ok: true,
    });
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('⚠️ 用户不存在 → `21202`，且不写', async () => {
    const { service, userUpdate } = makeService({ users: [] });
    await expect(
      service.updateStatus(404, { status: 'DISABLED' }),
    ).rejects.toMatchObject({ code: EC.USER_NOT_FOUND });
    expect(userUpdate).not.toHaveBeenCalled();
  });
});

// ══════════════════════════ 重置密码 ══════════════════════════

describe('AdminUser · 重置密码（b05 §5.11）', () => {
  const GOOD = 'hg-2026-pwd';

  it('写入的是 bcrypt 哈希，不是明文（且能用新密码验证通过）', async () => {
    const { service, userUpdateMany } = makeService({
      users: [user({ id: 1, status: 'ACTIVE' })],
    });

    await expect(
      service.resetUserPassword(1, { password: GOOD }),
    ).resolves.toEqual({ ok: true });

    const data = userUpdateMany.mock.calls[0][0].data as {
      passwordHash: string;
    };
    expect(data.passwordHash).not.toBe(GOOD);
    // bcrypt 哈希形如 `$2a$10$...` / `$2b$10$...`
    expect(data.passwordHash).toMatch(/^\$2[aby]\$10\$/);
    await expect(bcrypt.compare(GOOD, data.passwordHash)).resolves.toBe(true);
  });

  it('⚠️ **只改 `passwordHash`** —— `user` 表没有 `passwordChangedAt` 列', async () => {
    const { service, userUpdateMany } = makeService({
      users: [user({ id: 1, status: 'ACTIVE' })],
    });
    await service.resetUserPassword(1, { password: GOOD });

    const data = userUpdateMany.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    // 多发一个不存在的列名 → Prisma 抛未知字段 → 线上 500
    expect(Object.keys(data)).toEqual(['passwordHash']);
  });

  it('⚠️ 「必须是 ACTIVE」写进 `WHERE`（防并发封禁绕过，同 b02）', async () => {
    const { service, userUpdateMany } = makeService({
      users: [user({ id: 1, status: 'ACTIVE' })],
    });
    await service.resetUserPassword(1, { password: GOOD });

    expect(userUpdateMany.mock.calls[0][0].where).toEqual({
      id: 1,
      status: 'ACTIVE',
    });
  });

  it('⚠️ 已封禁的用户 → `21207`，且**一个字节都没写**', async () => {
    const { service, userUpdateMany } = makeService({
      users: [user({ id: 1, status: 'DISABLED' })],
    });

    await expect(
      service.resetUserPassword(1, { password: GOOD }),
    ).rejects.toMatchObject({ code: EC.USER_ACCOUNT_DISABLED });

    // where 里的 status 让 updateMany 影响 0 行 —— 不是「先读再判」的两次往返
    expect(userUpdateMany).toHaveBeenCalledTimes(1);
    expect(userUpdateMany.mock.calls[0][0].where).toEqual({
      id: 1,
      status: 'ACTIVE',
    });
  });

  it('⚠️ 用户不存在 → `21202`（与「被并发封禁」分开报）', async () => {
    const { service } = makeService({ users: [] });
    await expect(
      service.resetUserPassword(999, { password: GOOD }),
    ).rejects.toMatchObject({ code: EC.USER_NOT_FOUND });
  });

  it('⚠️ 弱密码 → `21206`，且**根本不发写请求**（不要先写后校验）', async () => {
    const { service, userUpdateMany } = makeService({
      users: [user({ id: 1, status: 'ACTIVE' })],
    });

    // 三种不合规：太短 / 全数字 / 超过 bcrypt 的 72 字节
    for (const bad of ['short1', '12345678', '密'.repeat(30)]) {
      await expect(
        service.resetUserPassword(1, { password: bad }),
      ).rejects.toMatchObject({ code: EC.USER_PASSWORD_WEAK });
    }
    expect(userUpdateMany).not.toHaveBeenCalled();
  });

  it('弱密码的 message 是**具体原因**，不是笼统的「参数不合法」', async () => {
    const { service } = makeService({
      users: [user({ id: 1, status: 'ACTIVE' })],
    });
    await expect(
      service.resetUserPassword(1, { password: '12345678' }),
    ).rejects.toMatchObject({ message: '密码不能全是数字' });
  });

  it('失败信息里**不含明文密码**（异常会被写进日志 / 审计）', async () => {
    const { service } = makeService({
      users: [user({ id: 1, status: 'ACTIVE' })],
    });
    const secret = '12345678';

    let message = '';
    await service
      .resetUserPassword(1, { password: secret })
      .catch((e: unknown) => {
        message = (e as { message: string }).message;
      });

    expect(message).not.toContain(secret);
  });
});

// ══════════════════════════ 合并分页 ══════════════════════════

describe('AdminUser · 订单合并分页（VIP 单 + 金币单）', () => {
  const at = (s: number) => new Date(NOW.getTime() + s * 1000);
  const vipOrders = [
    vipOrder({ orderNo: 'V5', createdAt: at(5) }),
    vipOrder({ orderNo: 'V3', createdAt: at(3) }),
    vipOrder({ orderNo: 'V1', createdAt: at(1) }),
  ];
  const coinOrders = [
    coinOrder({ orderNo: 'C6', createdAt: at(6) }),
    coinOrder({ orderNo: 'C4', createdAt: at(4) }),
    coinOrder({ orderNo: 'C2', createdAt: at(2) }),
  ];
  /** 全局期望次序：6,5,4,3,2,1 */
  const GLOBAL = ['C6', 'V5', 'C4', 'V3', 'C2', 'V1'];

  it('第 1 页返回全局最新的两条（跨两张表）', async () => {
    const { service } = makeService({ users: [user()], vipOrders, coinOrders });
    const res = await service.listOrders(
      1,
      pageQuery({ page: 1, pageSize: 2, skip: 0, take: 2 }),
    );
    expect(res.list.map((o) => o.orderNo)).toEqual(['C6', 'V5']);
  });

  it('⚠️ 逐页走完 = 全局次序，且**无重复、无遗漏**', async () => {
    const { service } = makeService({ users: [user()], vipOrders, coinOrders });
    const seen: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const res = await service.listOrders(
        1,
        pageQuery({ page, pageSize: 2, skip: (page - 1) * 2, take: 2 }),
      );
      expect(res.total).toBe(6); // 每页都回全量总数
      expect(res.list).toHaveLength(2);
      seen.push(...res.list.map((o) => o.orderNo));
    }
    expect(seen).toEqual(GLOBAL);
    expect(new Set(seen).size).toBe(6);
  });

  it('⚠️ 每张表只取 `skip + take` 条 —— 够覆盖全局前 `skip+take` 条', async () => {
    const { service, vipFindMany, coinFindMany } = makeService({
      users: [user()],
      vipOrders,
      coinOrders,
    });
    await service.listOrders(
      1,
      pageQuery({ page: 3, pageSize: 2, skip: 4, take: 2 }),
    );
    expect(vipFindMany.mock.calls[0][0].take).toBe(6);
    expect(coinFindMany.mock.calls[0][0].take).toBe(6);
    // Service 自己在内存里切页，不下推 skip 给数据库
    expect(vipFindMany.mock.calls[0][0]).not.toHaveProperty('skip');
  });

  it('两表都空 → 空列表 + `total: 0`', async () => {
    const { service } = makeService({ users: [user()] });
    const res = await service.listOrders(1, pageQuery());
    expect(res).toMatchObject({ list: [], total: 0, page: 1, pageSize: 20 });
  });

  it('行携带类型专属字段，不适用的显式为 `null`', async () => {
    const { service } = makeService({ users: [user()], vipOrders, coinOrders });
    const res = await service.listOrders(1, pageQuery());
    const coin = res.list.find((o) => o.orderType === 'COIN')!;
    const vip = res.list.find((o) => o.orderType === 'VIP')!;
    expect(coin).toMatchObject({
      coinAmount: 60,
      days: null,
      startAt: null,
      endAt: null,
    });
    expect(vip).toMatchObject({ days: 30, coinAmount: null });
    expect(vip.planName).toBe('月卡');
  });

  it('⚠️ 同一时刻的两条按 `orderNo` 兜底排序（保证翻页稳定）', async () => {
    const { service } = makeService({
      users: [user()],
      vipOrders: [vipOrder({ orderNo: 'V9', createdAt: NOW })],
      coinOrders: [coinOrder({ orderNo: 'C9', createdAt: NOW })],
    });
    const res = await service.listOrders(1, pageQuery());
    // orderNo DESC → 'V9' > 'C9'
    expect(res.list.map((o) => o.orderNo)).toEqual(['V9', 'C9']);
  });

  it('⚠️ 用户不存在 → `21202`（不是「暂无订单」）', async () => {
    const { service } = makeService({ users: [] });
    await expect(service.listOrders(999, pageQuery())).rejects.toMatchObject({
      code: EC.USER_NOT_FOUND,
    });
  });
});

// ══════════════════════════ 解锁记录 / 金币流水 ══════════════════════════

describe('AdminUser · 只读子资源', () => {
  it('解锁记录带出剧名与集号（只有 id 是查不动客诉的）', async () => {
    const { service } = makeService({
      users: [user()],
      unlocks: [
        {
          id: 11,
          dramaId: 101,
          episodeId: 9001,
          unlockType: 'COIN',
          coinCost: 38,
          createdAt: NOW,
          drama: { title: '你好少年' },
          episode: { epNo: 3 },
        },
      ],
    });
    const res = await service.listUnlocks(1, pageQuery());
    expect(res.list[0]).toMatchObject({
      dramaId: 101,
      dramaTitle: '你好少年',
      epNo: 3,
      unlockType: 'COIN',
      coinCost: 38,
    });
  });

  it('⚠️ 金币流水原样透出未知枚举值（不做中文映射）', async () => {
    const { service } = makeService({
      users: [user()],
      ledger: [
        {
          id: 1,
          change: -38,
          balanceAfter: 562,
          type: 'SOME_FUTURE_TYPE',
          refType: 'episode',
          refId: 9001,
          remark: null,
          createdAt: NOW,
        },
      ],
    });
    const res = await service.listLedger(1, pageQuery());
    expect(res.list[0].type).toBe('SOME_FUTURE_TYPE');
    expect(res.list[0].change).toBe(-38);
    expect(res.list[0].balanceAfter).toBe(562);
  });

  it('⚠️ 两个只读子资源对不存在的用户同样 `21202`', async () => {
    const { service } = makeService({ users: [] });
    await expect(service.listUnlocks(999, pageQuery())).rejects.toMatchObject({
      code: EC.USER_NOT_FOUND,
    });
    await expect(service.listLedger(999, pageQuery())).rejects.toMatchObject({
      code: EC.USER_NOT_FOUND,
    });
  });
});
