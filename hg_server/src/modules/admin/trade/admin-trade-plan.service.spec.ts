import { describe, expect, it, vi } from 'vitest';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { EC } from '../../../common/constants/error-code.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { AdminTradePlanService } from './admin-trade-plan.service.js';
import type {
  CreateVipPlanDto,
  ListPlansDto,
} from './dto/plan.dto.js';

/**
 * `AdminTradePlanService` 单测。
 *
 * ⚠️ **这里用「内存库」而不是固定返回值的 stub** —— 因为本模块最要紧的
 * 几条契约都是**跨调用**的因果关系，静态 stub 根本表达不出来：
 *
 * | 契约 | 为什么必须是有状态的库 |
 * |---|---|
 * | 停用后不再出现在（只返回启用项的）列表（§5.1） | 要先 `update` 再 `findMany({status:'ENABLED'})`，靠 `where` 真的过滤 |
 * | 改价只影响新订单、老订单快照不变（§5.2） | 要证明改价**一行订单都没动** |
 * | 日志必须带 before/after（`s00` §6.3 第 3 条） | before 只能来自「改之前读一次」 |
 *
 * 另外三条静态约束也在这里守：
 * 1. **不存在物理删除**（`21302` 的 DELETE 路由在契约接口清单里根本没有）
 * 2. `21304` / `21305` 由 **Service** 抛（不是 DTO 的 `10001`）
 * 3. 停用套餐**不碰 `user` 表** —— 已购用户权益不受影响（§5.1）
 */

// ────────────────────────── 假数据 ──────────────────────────

const NOW = new Date('2026-09-28T10:00:00.000Z');

const admin = {
  id: 99,
  username: 'e2e_super',
  nickname: '超管',
  role: 'SUPER_ADMIN',
  status: 'ACTIVE',
} as unknown as CurrentAdminEntity;

interface FakeVipPlan {
  id: number;
  name: string;
  days: number;
  priceCents: number;
  sort: number;
  status: 'ENABLED' | 'DISABLED';
  createdAt: Date;
}

interface FakeCoinPlan {
  id: number;
  name: string;
  coinAmount: number;
  bonusCoin: number;
  priceCents: number;
  sort: number;
  status: 'ENABLED' | 'DISABLED';
  createdAt: Date;
}

function vipPlanRow(over: Partial<FakeVipPlan> = {}): FakeVipPlan {
  return {
    id: 1,
    name: '会员月卡',
    days: 30,
    priceCents: 10000,
    sort: 0,
    status: 'ENABLED',
    createdAt: NOW,
    ...over,
  };
}

function coinPlanRow(over: Partial<FakeCoinPlan> = {}): FakeCoinPlan {
  return {
    id: 1,
    name: '600 金币',
    coinAmount: 600,
    bonusCoin: 0,
    priceCents: 6000,
    sort: 0,
    status: 'ENABLED',
    createdAt: NOW,
    ...over,
  };
}

function query(over: Partial<ListPlansDto> = {}): ListPlansDto {
  return { page: 1, pageSize: 20, skip: 0, take: 20, ...over } as ListPlansDto;
}

interface FindArgs {
  where?: { status?: 'ENABLED' | 'DISABLED' };
  skip?: number;
  take?: number;
}

/** 内存库的 `where` + 排序 + 分页（与真实实现同为 `sort ASC, id ASC`） */
function select<T extends { id: number; sort: number; status: string }>(
  rows: T[],
  args: FindArgs,
): T[] {
  const filtered = args.where?.status
    ? rows.filter((r) => r.status === args.where?.status)
    : [...rows];
  const sorted = filtered.sort((a, b) => a.sort - b.sort || a.id - b.id);
  const skip = args.skip ?? 0;
  const take = args.take ?? sorted.length;
  return sorted.slice(skip, skip + take);
}

/** Prisma 的「更新时没匹配到行」错误（`isNotFound` 只认 code 形态） */
class FakeNotFound extends Error {
  readonly code = 'P2025';
}

function makeService(
  vipSeed: FakeVipPlan[] = [vipPlanRow()],
  coinSeed: FakeCoinPlan[] = [coinPlanRow()],
) {
  const vipRows = vipSeed.map((r) => ({ ...r }));
  const coinRows = coinSeed.map((r) => ({ ...r }));
  let nextVipId = Math.max(0, ...vipRows.map((r) => r.id)) + 1;
  let nextCoinId = Math.max(0, ...coinRows.map((r) => r.id)) + 1;

  const vipFindMany = vi.fn(async (args: FindArgs) => select(vipRows, args));
  const vipCount = vi.fn(async (args: FindArgs) => select(vipRows, args).length);
  // ⚠️ `findUnique` 必须**返回副本** —— 真实 Prisma 每次查询都返回新的
  //    普通对象；若把内存行本体递出去，Service 后面 `update` 的
  //    `Object.assign` 会把「改前」也一起改掉，before/after 日志就测不出来了。
  const vipFindUnique = vi.fn(
    async (args: { where: { id: number } }) => {
      const row = vipRows.find((r) => r.id === args.where.id);
      return row ? { ...row } : null;
    },
  );
  const vipCreate = vi.fn(
    async (args: {
      data: {
        name: string;
        days: number;
        priceCents: number;
        sort?: number;
        status?: 'ENABLED' | 'DISABLED';
      };
    }) => {
      const row: FakeVipPlan = {
        id: nextVipId++,
        name: args.data.name,
        days: args.data.days,
        priceCents: args.data.priceCents,
        sort: args.data.sort ?? 0,
        status: args.data.status ?? 'ENABLED',
        createdAt: NOW,
      };
      vipRows.push(row);
      return row;
    },
  );
  const vipUpdate = vi.fn(
    async (args: { where: { id: number }; data: Partial<FakeVipPlan> }) => {
      const row = vipRows.find((r) => r.id === args.where.id);
      if (!row) throw new FakeNotFound('vip_plan not found');
      Object.assign(row, args.data);
      return { ...row };
    },
  );
  // ⚠️ 存在但**永不该被调用** —— 调用了就说明「只能停用、不能删除」被破坏
  const vipDelete = vi.fn(() => {
    throw new Error('vip_plan 不允许物理删除（vip_order.planId 是外键）');
  });

  const coinFindMany = vi.fn(async (args: FindArgs) => select(coinRows, args));
  const coinCount = vi.fn(async (args: FindArgs) => select(coinRows, args).length);
  const coinFindUnique = vi.fn(
    async (args: { where: { id: number } }) => {
      const row = coinRows.find((r) => r.id === args.where.id);
      return row ? { ...row } : null;
    },
  );
  const coinCreate = vi.fn(
    async (args: {
      data: {
        name: string;
        coinAmount: number;
        bonusCoin?: number;
        priceCents: number;
        sort?: number;
        status?: 'ENABLED' | 'DISABLED';
      };
    }) => {
      const row: FakeCoinPlan = {
        id: nextCoinId++,
        name: args.data.name,
        coinAmount: args.data.coinAmount,
        bonusCoin: args.data.bonusCoin ?? 0,
        priceCents: args.data.priceCents,
        sort: args.data.sort ?? 0,
        status: args.data.status ?? 'ENABLED',
        createdAt: NOW,
      };
      coinRows.push(row);
      return row;
    },
  );
  const coinUpdate = vi.fn(
    async (args: { where: { id: number }; data: Partial<FakeCoinPlan> }) => {
      const row = coinRows.find((r) => r.id === args.where.id);
      if (!row) throw new FakeNotFound('coin_plan not found');
      Object.assign(row, args.data);
      return { ...row };
    },
  );
  const coinDelete = vi.fn(() => {
    throw new Error('coin_plan 不允许物理删除');
  });

  // 「一行订单都没动」「一行用户都没动」的证据
  const vipOrderTouched = vi.fn();
  const coinOrderTouched = vi.fn();
  const userTouched = vi.fn();
  const logCreate = vi.fn(async (args: { data: Record<string, unknown> }) => ({
    id: 1,
    ...args.data,
  }));

  const prisma = {
    vipPlan: {
      findMany: vipFindMany,
      count: vipCount,
      findUnique: vipFindUnique,
      create: vipCreate,
      update: vipUpdate,
      delete: vipDelete,
    },
    coinPlan: {
      findMany: coinFindMany,
      count: coinCount,
      findUnique: coinFindUnique,
      create: coinCreate,
      update: coinUpdate,
      delete: coinDelete,
    },
    vipOrder: { update: vipOrderTouched, updateMany: vipOrderTouched },
    coinOrder: { update: coinOrderTouched, updateMany: coinOrderTouched },
    user: { update: userTouched, updateMany: userTouched },
    adminOperationLog: { create: logCreate },
  } as unknown as PrismaService;

  return {
    service: new AdminTradePlanService(prisma),
    vipRows,
    coinRows,
    vipFindMany,
    vipFindUnique,
    vipCreate,
    vipUpdate,
    vipDelete,
    coinFindMany,
    coinFindUnique,
    coinCreate,
    coinUpdate,
    coinDelete,
    vipOrderTouched,
    coinOrderTouched,
    userTouched,
    logCreate,
  };
}

/** 断言抛出的业务码。**只调用被测函数一次** */
async function expectCode(fn: () => Promise<unknown>, code: number): Promise<void> {
  const error = await fn().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, '应当抛错').toBeInstanceOf(BizException);
  expect(error).toMatchObject({ code });
}

function logData(logCreate: { mock: { calls: unknown[][] } }): Record<string, unknown> {
  return (logCreate.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
}

// ══════════════════════════ §5.1 只能停用 ══════════════════════════

describe('AdminTradePlanService · §5.1 套餐只能停用', () => {
  it('⚠️ 停用后**不再出现在「只返回启用项」的列表**里', async () => {
    const { service } = makeService([
      vipPlanRow({ id: 1, name: '月卡' }),
      vipPlanRow({ id: 2, name: '年卡' }),
    ]);

    await service.updateVipPlanStatus(2, 'DISABLED');

    const enabled = await service.listVipPlans(query({ status: 'ENABLED' }));
    expect(enabled.list.map((p) => p.id)).toEqual([1]);
  });

  it('管理端不带 status 时**仍看得到已停用项**（否则无法重新启用）', async () => {
    const { service } = makeService([
      vipPlanRow({ id: 1 }),
      vipPlanRow({ id: 2 }),
    ]);

    await service.updateVipPlanStatus(2, 'DISABLED');
    const all = await service.listVipPlans(query());

    expect(all.list.map((p) => p.id)).toEqual([1, 2]);
    expect(all.list.find((p) => p.id === 2)?.status).toBe('DISABLED');
  });

  it('重新启用后又回到「启用项」列表', async () => {
    const { service } = makeService([vipPlanRow({ id: 1, status: 'DISABLED' })]);

    await service.updateVipPlanStatus(1, 'ENABLED');

    const enabled = await service.listVipPlans(query({ status: 'ENABLED' }));
    expect(enabled.list.map((p) => p.id)).toEqual([1]);
  });

  it('⚠️ 停用**不碰 user 表** —— 已购用户的权益不受影响', async () => {
    // 权益来自下单时算好写进 `user.vip_expire_at` 的值，与套餐状态无关
    const { service, userTouched, vipDelete } = makeService();

    await service.updateVipPlanStatus(1, 'DISABLED');

    expect(userTouched).not.toHaveBeenCalled();
    expect(vipDelete).not.toHaveBeenCalled();
  });

  it('⚠️ 全部写操作都不会调用物理删除（vip_order.planId 是外键）', async () => {
    const { service, vipDelete, coinDelete } = makeService();

    await service.createVipPlan({ name: '新套餐', days: 7, priceCents: 100 } as CreateVipPlanDto);
    await service.updateVipPlan(admin, 1, { priceCents: 200 });
    await service.updateVipPlanStatus(1, 'DISABLED');
    await service.createCoinPlan({ name: '新档位', coinAmount: 100, priceCents: 100 });
    await service.updateCoinPlan(admin, 1, { priceCents: 200 });

    expect(vipDelete).not.toHaveBeenCalled();
    expect(coinDelete).not.toHaveBeenCalled();
    // 方法本身也不该存在
    expect(
      (service as unknown as Record<string, unknown>)['deleteVipPlan'],
    ).toBeUndefined();
    expect(
      (service as unknown as Record<string, unknown>)['deleteCoinPlan'],
    ).toBeUndefined();
  });

  it('停用不存在的套餐 → 21301（P2025 不能冒成 90001）', async () => {
    const { service } = makeService();

    await expectCode(
      () => service.updateVipPlanStatus(999, 'DISABLED'),
      EC.PLAN_NOT_FOUND_ADMIN,
    );
  });
});

// ══════════════════════════ §5.2 改价只影响新订单 ══════════════════════════

describe('AdminTradePlanService · §5.2 改价只影响新订单', () => {
  it('⚠️ 改价**一行订单都没动**（老订单的快照因此天然不变）', async () => {
    const { service, vipOrderTouched, coinOrderTouched, vipFindMany } = makeService();

    await service.updateVipPlan(admin, 1, { priceCents: 20000 });
    await service.updateCoinPlan(admin, 1, { priceCents: 8000 });

    expect(vipOrderTouched).not.toHaveBeenCalled();
    expect(coinOrderTouched).not.toHaveBeenCalled();
    // 连订单表都没读（本 Service 只写套餐行）
    expect(vipFindMany).not.toHaveBeenCalled();
  });

  it('改价后套餐自己的价格变了（新订单会按新价快照）', async () => {
    const { service } = makeService([vipPlanRow({ id: 1, priceCents: 10000 })]);

    const updated = await service.updateVipPlan(admin, 1, { priceCents: 20000 });

    expect(updated.priceCents).toBe(20000);
    const list = await service.listVipPlans(query());
    expect(list.list[0]?.priceCents).toBe(20000);
  });

  it('部分更新：只传 days 时价格原样不动', async () => {
    const { service } = makeService([vipPlanRow({ id: 1, priceCents: 10000, days: 30 })]);

    const updated = await service.updateVipPlan(admin, 1, { days: 90 });

    expect(updated.days).toBe(90);
    expect(updated.priceCents).toBe(10000);
  });
});

// ══════════════════════════ §六 错误码 ══════════════════════════

describe('AdminTradePlanService · §六 错误码由 Service 抛（不是 DTO 的 10001）', () => {
  it('新增套餐价格 < 0 → 21304，且**没有落库**', async () => {
    const { service, vipCreate } = makeService();

    await expectCode(
      () => service.createVipPlan({ name: 'x', days: 30, priceCents: -1 } as CreateVipPlanDto),
      EC.PLAN_PRICE_NEGATIVE,
    );
    expect(vipCreate).not.toHaveBeenCalled();
  });

  it('新增 VIP 套餐天数 <= 0 → 21305', async () => {
    const { service } = makeService();

    await expectCode(
      () => service.createVipPlan({ name: 'x', days: 0, priceCents: 100 } as CreateVipPlanDto),
      EC.PLAN_DAYS_INVALID,
    );
  });

  it('编辑 VIP 套餐天数 <= 0 → 21305，且**没有写库**', async () => {
    const { service, vipUpdate, logCreate } = makeService();

    await expectCode(
      () => service.updateVipPlan(admin, 1, { days: -5 }),
      EC.PLAN_DAYS_INVALID,
    );
    expect(vipUpdate).not.toHaveBeenCalled();
    // 校验失败不能留下日志（否则审计里会出现「改过」的假象）
    expect(logCreate).not.toHaveBeenCalled();
  });

  it('编辑 VIP 套餐价格 < 0 → 21304', async () => {
    const { service, vipUpdate } = makeService();

    await expectCode(
      () => service.updateVipPlan(admin, 1, { priceCents: -1 }),
      EC.PLAN_PRICE_NEGATIVE,
    );
    expect(vipUpdate).not.toHaveBeenCalled();
  });

  it('价格为 0 是允许的（`21304` 的字面语义是「不能为**负**」）', async () => {
    const { service } = makeService();

    const created = await service.createVipPlan({
      name: '体验卡',
      days: 1,
      priceCents: 0,
    } as CreateVipPlanDto);

    expect(created.priceCents).toBe(0);
  });

  it('编辑金币档位价格 < 0 → 21304', async () => {
    const { service, coinUpdate } = makeService();

    await expectCode(
      () => service.updateCoinPlan(admin, 1, { priceCents: -1 }),
      EC.PLAN_PRICE_NEGATIVE,
    );
    expect(coinUpdate).not.toHaveBeenCalled();
  });

  it('编辑不存在的套餐 → 21301；不存在的金币档位 → 21301', async () => {
    const { service, vipUpdate, coinUpdate, logCreate } = makeService();

    await expectCode(
      () => service.updateVipPlan(admin, 999, { priceCents: 1 }),
      EC.PLAN_NOT_FOUND_ADMIN,
    );
    await expectCode(
      () => service.updateCoinPlan(admin, 999, { priceCents: 1 }),
      EC.PLAN_NOT_FOUND_ADMIN,
    );
    expect(vipUpdate).not.toHaveBeenCalled();
    expect(coinUpdate).not.toHaveBeenCalled();
    expect(logCreate).not.toHaveBeenCalled();
  });

  it('⚠️ `21302`（已有订单无法删除）在本模块**不可达** —— 没有 DELETE 路由', async () => {
    // 契约 §六 定义了它、§八与 §5.1 又说「不能删除」，接口清单里也没有 DELETE。
    // 本模块按接口清单实现：定义保留、代码里没有任何地方会抛它。
    const { service } = makeService();
    await service.updateVipPlanStatus(1, 'DISABLED');
    // 能走到这里就说明「停用」没有退化成「删除」；
    // `21302` 的存在性由 error-code.ts 的同步性断言守着（本模块不使用）。
    expect(EC.PLAN_HAS_ORDERS).toBe(21302);
  });
});

// ══════════════════════════ s00 §6.3 审计日志 ══════════════════════════

describe('AdminTradePlanService · 改价必须留 before/after', () => {
  it('编辑 VIP 套餐写一条 UPDATE_VIP_PLAN，detail 里带改前/改后全字段', async () => {
    const { service, logCreate } = makeService([
      vipPlanRow({ id: 1, name: '月卡', days: 30, priceCents: 10000, sort: 2 }),
    ]);

    await service.updateVipPlan(admin, 1, { priceCents: 20000, days: 31 });

    expect(logCreate).toHaveBeenCalledTimes(1);
    const data = logData(logCreate);
    expect(data['adminUserId']).toBe(admin.id);
    expect(data['action']).toBe('UPDATE_VIP_PLAN');
    expect(data['targetType']).toBe('vip_plan');
    expect(data['targetId']).toBe(1);
    expect(data['detail']).toEqual({
      before: { name: '月卡', days: 30, priceCents: 10000, sort: 2, status: 'ENABLED' },
      after: { name: '月卡', days: 31, priceCents: 20000, sort: 2, status: 'ENABLED' },
    });
  });

  it('编辑金币档位写一条 UPDATE_COIN_PLAN，且 `status`（停用）也在 detail 里', async () => {
    const { service, logCreate } = makeService([vipPlanRow()], [
      coinPlanRow({ id: 7, coinAmount: 600, bonusCoin: 50, priceCents: 6000 }),
    ]);

    await service.updateCoinPlan(admin, 7, { status: 'DISABLED' });

    const data = logData(logCreate);
    expect(data['action']).toBe('UPDATE_COIN_PLAN');
    expect(data['targetType']).toBe('coin_plan');
    expect(data['targetId']).toBe(7);
    expect(data['detail']).toEqual({
      before: {
        name: '600 金币',
        coinAmount: 600,
        bonusCoin: 50,
        priceCents: 6000,
        sort: 0,
        status: 'ENABLED',
      },
      after: {
        name: '600 金币',
        coinAmount: 600,
        bonusCoin: 50,
        priceCents: 6000,
        sort: 0,
        status: 'DISABLED',
      },
    });
  });

  it('日志只记「套餐」全字段快照，不含任何用户/订单信息', async () => {
    const { service, logCreate } = makeService();

    await service.updateVipPlan(admin, 1, { priceCents: 1 });

    expect(Object.keys(logData(logCreate)['detail'] as object).sort()).toEqual([
      'after',
      'before',
    ]);
  });
});

// ══════════════════════════ 列表 ══════════════════════════

describe('AdminTradePlanService · 列表', () => {
  it('排序是 sort ASC，同 sort 时 id ASC（展示位，小的在前）', async () => {
    const { service } = makeService([
      vipPlanRow({ id: 3, sort: 5 }),
      vipPlanRow({ id: 1, sort: 1 }),
      vipPlanRow({ id: 2, sort: 5 }),
    ]);

    const res = await service.listVipPlans(query());

    // sort 1 的 id=1 在前；sort 都是 5 的两条按 id 升序 → 2, 3
    expect(res.list.map((p) => p.id)).toEqual([1, 2, 3]);
  });

  it('分页返回 page / pageSize / total（没有 totalPages）', async () => {
    const { service } = makeService([
      vipPlanRow({ id: 1 }),
      vipPlanRow({ id: 2 }),
      vipPlanRow({ id: 3 }),
    ]);

    const res = await service.listVipPlans(query({ page: 2, pageSize: 2, skip: 2, take: 2 }));

    expect(Object.keys(res).sort()).toEqual(['list', 'page', 'pageSize', 'total']);
    expect(res.total).toBe(3);
    expect(res.page).toBe(2);
    expect(res.list.map((p) => p.id)).toEqual([3]);
  });

  it('VO 字段与契约一致（金币档位含 coinAmount / bonusCoin）', async () => {
    const { service } = makeService([vipPlanRow({ id: 1 })], [
      coinPlanRow({ id: 2, bonusCoin: 100 }),
    ]);

    const vip = await service.listVipPlans(query());
    const coin = await service.listCoinPlans(query());

    expect(Object.keys(vip.list[0]!).sort()).toEqual([
      'createdAt',
      'days',
      'id',
      'name',
      'priceCents',
      'sort',
      'status',
    ]);
    expect(Object.keys(coin.list[0]!).sort()).toEqual([
      'bonusCoin',
      'coinAmount',
      'createdAt',
      'id',
      'name',
      'priceCents',
      'sort',
      'status',
    ]);
  });
});
