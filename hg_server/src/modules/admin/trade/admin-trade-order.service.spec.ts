import { describe, expect, it, vi } from 'vitest';

import { EC } from '../../../common/constants/error-code.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { AdminTradeOrderService } from './admin-trade-order.service.js';
import type { ListTradeOrdersDto, TradeStatsQueryDto } from './dto/trade.dto.js';

/**
 * `AdminTradeOrderService` 单测。
 *
 * ⚠️ **这里测的都是端到端「看起来也对」的东西** —— 它们错了不会报错，
 * 只会让后台**悄悄给出错的数**：
 *
 * 1. **统计口径**：`/stats` 用 `paidAt` 还是 `createdAt`、金币消耗从
 *    `coin_ledger` 还是 `episode_unlock` —— mock 支付下两个口径数值相同，
 *    e2e 里即使接错也全绿，只有在这里靠**断言传进 Prisma 的 `where`**
 *    才能区分（本文件的核心手法）。
 * 2. **`orderNo` 是精确匹配**：写成 `contains` 时「搜 V2026」会返回一堆单，
 *    而客诉场景要的是**唯一命中的那一张**。
 * 3. **`userKeyword` 要同时覆盖用户名与昵称**：只写一半时，
 *    运营手上只有昵称就永远搜不到。
 * 4. **日期区间的端点**：只传日期（`2026-09-30`）时若按字面上界，
 *    会把当天 00:00 之后的订单全部漏掉。
 * 5. **订单详情是「前缀定表」**：前缀认错就会「订单明明存在却说找不到」。
 */

// ────────────────────────── 假数据 ──────────────────────────

const PAID_AT = new Date('2026-09-28T15:30:12.000Z');
const CREATED_AT = new Date('2026-09-28T10:00:00.000Z');
const START_AT = new Date('2026-09-28T15:30:12.000Z');
const END_AT = new Date('2026-10-28T15:30:12.000Z');

interface FakeVipRow {
  orderNo: string;
  userId: number;
  planId: number;
  amountCents: number;
  days: number;
  status: 'CREATED' | 'PAID' | 'CANCELLED';
  payChannel: 'MOCK';
  paidAt: Date | null;
  startAt: Date | null;
  endAt: Date | null;
  createdAt: Date;
  plan: { name: string };
  user: { nickname: string };
}

interface FakeCoinRow {
  orderNo: string;
  userId: number;
  planId: number;
  coinAmount: number;
  amountCents: number;
  status: 'CREATED' | 'PAID' | 'CANCELLED';
  payChannel: 'MOCK';
  paidAt: Date | null;
  createdAt: Date;
  plan: { name: string };
  user: { nickname: string };
}

function vipRow(over: Partial<FakeVipRow> = {}): FakeVipRow {
  return {
    orderNo: 'V20260928153012A1B2',
    userId: 7,
    planId: 3,
    amountCents: 10000,
    days: 30,
    status: 'PAID',
    payChannel: 'MOCK',
    paidAt: PAID_AT,
    startAt: START_AT,
    endAt: END_AT,
    createdAt: CREATED_AT,
    plan: { name: '会员月卡' },
    user: { nickname: '张三' },
    ...over,
  };
}

function coinRow(over: Partial<FakeCoinRow> = {}): FakeCoinRow {
  return {
    orderNo: 'C20260928153012C3D4',
    userId: 7,
    planId: 5,
    coinAmount: 600,
    amountCents: 6000,
    status: 'PAID',
    payChannel: 'MOCK',
    paidAt: PAID_AT,
    createdAt: CREATED_AT,
    plan: { name: '600 金币' },
    user: { nickname: '张三' },
    ...over,
  };
}

function query(over: Partial<ListTradeOrdersDto> = {}): ListTradeOrdersDto {
  return {
    page: 1,
    pageSize: 20,
    skip: 0,
    take: 20,
    ...over,
  } as ListTradeOrdersDto;
}

interface StatsOpts {
  vipSum?: number | null;
  vipCount?: number;
  coinSum?: number | null;
  coinCount?: number;
  ledgerSum?: number | null;
  unlockCount?: number;
  vipPayers?: Array<{ userId: number }>;
  coinPayers?: Array<{ userId: number }>;
}

function makeService(
  opts: {
    vipRows?: FakeVipRow[];
    coinRows?: FakeCoinRow[];
    vipTotal?: number;
    coinTotal?: number;
    vipDetail?: FakeVipRow | null;
    coinDetail?: FakeCoinRow | null;
    stats?: StatsOpts;
  } = {},
) {
  const stats = opts.stats ?? {};

  // ⚠️ 同一个 mock 要服务两种调用：**列表**（无 `distinct`）与
  //    **去重付费用户**（带 `distinct: ['userId']`）——用入参区分，
  //    否则统计用例会拿到列表行、arpu 的分母算错。
  const vipFindMany = vi.fn(async (args: unknown) => {
    const a = args as { distinct?: unknown } | undefined;
    return a?.distinct ? (stats.vipPayers ?? []) : (opts.vipRows ?? []);
  });
  const vipCount = vi.fn(
    async (..._args: unknown[]) =>
      opts.vipTotal ?? stats.vipCount ?? (opts.vipRows ?? []).length,
  );
  const vipFindUnique = vi.fn(async (..._args: unknown[]) => opts.vipDetail ?? null);
  const coinFindMany = vi.fn(async (args: unknown) => {
    const a = args as { distinct?: unknown } | undefined;
    return a?.distinct ? (stats.coinPayers ?? []) : (opts.coinRows ?? []);
  });
  const coinFindUnique = vi.fn(async (..._args: unknown[]) => opts.coinDetail ?? null);
  const coinCount = vi.fn(
    async (..._args: unknown[]) =>
      opts.coinTotal ?? stats.coinCount ?? (opts.coinRows ?? []).length,
  );

  const vipAggregate = vi.fn(async (..._args: unknown[]) => ({
    _sum: { amountCents: stats.vipSum ?? null },
  }));
  const coinAggregate = vi.fn(async (..._args: unknown[]) => ({
    _sum: { amountCents: stats.coinSum ?? null },
  }));
  const ledgerAggregate = vi.fn(async (..._args: unknown[]) => ({
    _sum: { change: stats.ledgerSum ?? null },
  }));
  const unlockCountFn = vi.fn(async (..._args: unknown[]) => stats.unlockCount ?? 0);

  const prisma = {
    vipOrder: {
      findMany: vipFindMany,
      count: vipCount,
      findUnique: vipFindUnique,
      aggregate: vipAggregate,
    },
    coinOrder: {
      findMany: coinFindMany,
      count: coinCount,
      findUnique: coinFindUnique,
      aggregate: coinAggregate,
    },
    coinLedger: { aggregate: ledgerAggregate },
    episodeUnlock: { count: unlockCountFn },
  } as unknown as PrismaService;

  return {
    service: new AdminTradeOrderService(prisma),
    vipFindMany,
    vipCount,
    vipFindUnique,
    coinFindMany,
    coinCount,
    coinFindUnique,
    vipAggregate,
    coinAggregate,
    ledgerAggregate,
    unlockCountFn,
  };
}

/** 取第 1 次调用的入参（`calls[0]![0]`），断言更可读 */
function arg0(fn: { mock: { calls: unknown[][] } }): Record<string, unknown> {
  return fn.mock.calls[0]![0] as Record<string, unknown>;
}

/** 断言抛出的业务码。**只调用被测函数一次**（同 taxonomy spec 的理由） */
async function expectCode(fn: () => Promise<unknown>, code: number): Promise<void> {
  const error = await fn().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, '应当抛错').toBeInstanceOf(BizException);
  expect(error).toMatchObject({ code });
}

// ══════════════════════════ 列表 ══════════════════════════

describe('AdminTradeOrderService · 列表（§5.3 筛选维度）', () => {
  it('status / payChannel 逐字进 where，且不做任何加工', async () => {
    const { service, vipFindMany } = makeService();

    await service.listVipOrders(
      query({ status: 'PAID', payChannel: 'MOCK' } as Partial<ListTradeOrdersDto>),
    );

    const where = arg0(vipFindMany)['where'] as Record<string, unknown>;
    expect(where['status']).toBe('PAID');
    expect(where['payChannel']).toBe('MOCK');
  });

  it('不传筛选时 where 里没有 status / payChannel / orderNo / user / createdAt', async () => {
    const { service, vipFindMany } = makeService();

    await service.listVipOrders(query());

    expect(arg0(vipFindMany)['where']).toEqual({});
  });

  it('⚠️ orderNo 是**精确匹配** —— where 里是等值，不是 contains', async () => {
    // 写成 `contains` 时「搜 V2026」会返回一堆单，而客诉场景要的是唯一那张
    const { service, vipFindMany } = makeService({ vipRows: [vipRow()] });

    const res = await service.listVipOrders(
      query({ orderNo: 'V20260928153012A1B2' } as Partial<ListTradeOrdersDto>),
    );

    const where = arg0(vipFindMany)['where'] as Record<string, unknown>;
    expect(where['orderNo']).toBe('V20260928153012A1B2');
    expect(JSON.stringify(where['orderNo'])).not.toContain('contains');
    expect(res.list[0]?.orderNo).toBe('V20260928153012A1B2');
  });

  it('⚠️ userKeyword 同时搜**用户名与昵称**（两个 OR 分支都在）', async () => {
    const { service, vipFindMany } = makeService();

    await service.listVipOrders(
      query({ userKeyword: '张' } as Partial<ListTradeOrdersDto>),
    );

    const where = arg0(vipFindMany)['where'] as Record<string, unknown>;
    expect(where['user']).toEqual({
      OR: [
        { username: { contains: '张' } },
        { nickname: { contains: '张' } },
      ],
    });
  });

  it('金币订单列表用**同一份**筛选构造（两个列表口径必须一致）', async () => {
    const { service, coinFindMany } = makeService();

    await service.listCoinOrders(
      query({
        status: 'PAID',
        payChannel: 'MOCK',
        orderNo: 'C1',
        userKeyword: '李',
      } as Partial<ListTradeOrdersDto>),
    );

    const where = arg0(coinFindMany)['where'] as Record<string, unknown>;
    expect(where['status']).toBe('PAID');
    expect(where['payChannel']).toBe('MOCK');
    expect(where['orderNo']).toBe('C1');
    expect(where['user']).toEqual({
      OR: [{ username: { contains: '李' } }, { nickname: { contains: '李' } }],
    });
  });

  it('⚠️ 列表日期区间按 createdAt（不是 paidAt），startDate 是 gte', async () => {
    const { service, vipFindMany } = makeService();

    await service.listVipOrders(
      query({ startDate: new Date('2026-09-01T00:00:00.000Z') } as Partial<ListTradeOrdersDto>),
    );

    const where = arg0(vipFindMany)['where'] as Record<string, unknown>;
    expect(where['createdAt']).toEqual({
      gte: new Date('2026-09-01T00:00:00.000Z'),
    });
    expect(where['paidAt']).toBeUndefined();
  });

  it('⚠️ endDate 只传日期时补到**当天 23:59:59.999Z**（含当天，不漏单）', async () => {
    // 按字面上界（00:00:00Z）会把当天产生的订单全部漏掉 —— 对账时
    // 「明明有 20 单，筛选出 0 单」这种问题极难自查
    const { service, vipFindMany } = makeService();

    await service.listVipOrders(
      query({ endDate: new Date('2026-09-30') } as Partial<ListTradeOrdersDto>),
    );

    const range = arg0(vipFindMany)['where'] as {
      createdAt: { lte: Date };
    };
    expect(range.createdAt.lte.toISOString()).toBe('2026-09-30T23:59:59.999Z');
  });

  it('endDate 带具体时间时**原样使用**（不擅自补到当天末）', async () => {
    const { service, vipFindMany } = makeService();
    const exact = new Date('2026-09-30T12:00:00.000Z');

    await service.listVipOrders(
      query({ endDate: exact } as Partial<ListTradeOrdersDto>),
    );

    const where = arg0(vipFindMany)['where'] as { createdAt: { lte: Date } };
    expect(where.createdAt.lte.toISOString()).toBe('2026-09-30T12:00:00.000Z');
  });

  it('分页与排序：skip/take + createdAt desc, id desc（稳定次序，翻页不重不漏）', async () => {
    const { service, vipFindMany } = makeService({ vipRows: [vipRow()], vipTotal: 42 });

    const res = await service.listVipOrders(query({ page: 3, pageSize: 10, skip: 20, take: 10 }));

    const args = arg0(vipFindMany);
    expect(args['skip']).toBe(20);
    expect(args['take']).toBe(10);
    expect(args['orderBy']).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);

    // 分页字段是 page / pageSize —— **没有 totalPages**（s00 §8.2）
    expect(Object.keys(res).sort()).toEqual(['list', 'page', 'pageSize', 'total']);
    expect(res.page).toBe(3);
    expect(res.pageSize).toBe(10);
    expect(res.total).toBe(42);
  });

  it('行 → VO：昵称与套餐名来自关联，金额与天数是**订单行上的快照**', async () => {
    const { service } = makeService({
      vipRows: [vipRow({ amountCents: 8800, days: 7 })],
    });

    const res = await service.listVipOrders(query());

    expect(res.list[0]).toEqual({
      orderNo: 'V20260928153012A1B2',
      userId: 7,
      userNickname: '张三',
      planId: 3,
      planName: '会员月卡',
      amountCents: 8800,
      days: 7,
      status: 'PAID',
      payChannel: 'MOCK',
      paidAt: PAID_AT,
      startAt: START_AT,
      endAt: END_AT,
      createdAt: CREATED_AT,
    });
  });

  it('金币订单 VO 带 coinAmount（含赠送的到账快照）', async () => {
    const { service } = makeService({ coinRows: [coinRow({ coinAmount: 660 })] });

    const res = await service.listCoinOrders(query());

    expect(res.list[0]).toEqual({
      orderNo: 'C20260928153012C3D4',
      userId: 7,
      userNickname: '张三',
      planId: 5,
      planName: '600 金币',
      coinAmount: 660,
      amountCents: 6000,
      status: 'PAID',
      payChannel: 'MOCK',
      paidAt: PAID_AT,
      createdAt: CREATED_AT,
    });
  });
});

// ══════════════════════════ 详情 ══════════════════════════

describe('AdminTradeOrderService · 详情（前缀定表）', () => {
  it('`V` 前缀 → 查 vip_order，且金币专属字段显式 null', async () => {
    const { service, vipFindUnique, coinFindUnique } = makeService({
      vipDetail: vipRow(),
    });

    const detail = await service.getOrderDetail('V20260928153012A1B2');

    expect(vipFindUnique).toHaveBeenCalledTimes(1);
    expect(coinFindUnique).not.toHaveBeenCalled();
    expect(detail.orderType).toBe('VIP');
    expect(detail.days).toBe(30);
    // s00 §8.1：不适用的字段是 `null`，不是省略
    expect(detail.coinAmount).toBeNull();
    expect(Object.keys(detail).sort()).toEqual([
      'amountCents',
      'coinAmount',
      'createdAt',
      'days',
      'endAt',
      'orderNo',
      'orderType',
      'paidAt',
      'payChannel',
      'planId',
      'planName',
      'startAt',
      'status',
      'userId',
      'userNickname',
    ]);
  });

  it('`C` 前缀 → 查 coin_order，且会员专属字段显式 null', async () => {
    const { service, vipFindUnique, coinFindUnique } = makeService({
      coinDetail: coinRow(),
    });

    const detail = await service.getOrderDetail('C20260928153012C3D4');

    expect(coinFindUnique).toHaveBeenCalledTimes(1);
    expect(vipFindUnique).not.toHaveBeenCalled();
    expect(detail.orderType).toBe('COIN');
    expect(detail.coinAmount).toBe(600);
    expect(detail.days).toBeNull();
    expect(detail.startAt).toBeNull();
    expect(detail.endAt).toBeNull();
  });

  it('订单号存在但库里没有 → 21303', async () => {
    const { service } = makeService({ vipDetail: null, coinDetail: null });

    await expectCode(
      () => service.getOrderDetail('V202609281530129999'),
      EC.ORDER_NOT_FOUND_ADMIN,
    );
  });

  it('⚠️ 前缀不认识 → 21303，且**一次库都不查**（不泄露订单号规则）', async () => {
    const { service, vipFindUnique, coinFindUnique } = makeService();

    await expectCode(() => service.getOrderDetail('X123'), EC.ORDER_NOT_FOUND_ADMIN);
    expect(vipFindUnique).not.toHaveBeenCalled();
    expect(coinFindUnique).not.toHaveBeenCalled();
  });
});

// ══════════════════════════ 统计 ══════════════════════════

describe('AdminTradeOrderService · /stats 对账口径（§5.4）', () => {
  const noRange: TradeStatsQueryDto = {};

  it('⚠️ 收入按 **paidAt** 聚合，不是 createdAt；且只算 PAID', async () => {
    const { service, vipAggregate, coinAggregate } = makeService({
      stats: { vipSum: 200000, coinSum: 180000 },
    });

    await service.getStats(noRange);

    for (const fn of [vipAggregate, coinAggregate]) {
      const where = arg0(fn)['where'] as Record<string, unknown>;
      expect(where['status']).toBe('PAID');
      // 没有传日期区间 → 不带 paidAt 条件；但**绝不能**是 createdAt
      expect(where['createdAt']).toBeUndefined();
    }
  });

  it('传日期区间时，订单口径打在 **paidAt** 上', async () => {
    const { service, vipAggregate, coinAggregate } = makeService();

    await service.getStats({
      startDate: new Date('2026-09-01T00:00:00.000Z'),
      endDate: new Date('2026-09-30'),
    });

    for (const fn of [vipAggregate, coinAggregate]) {
      const where = arg0(fn)['where'] as {
        paidAt: { gte: Date; lte: Date };
        createdAt?: unknown;
      };
      expect(where.createdAt).toBeUndefined();
      expect(where.paidAt.gte.toISOString()).toBe('2026-09-01T00:00:00.000Z');
      // 与列表同一套「含当天」处理
      expect(where.paidAt.lte.toISOString()).toBe('2026-09-30T23:59:59.999Z');
    }
  });

  it('⚠️ coinConsumed 从 **coin_ledger** 的 UNLOCK 统计，按 createdAt，取反', async () => {
    const { service, ledgerAggregate, unlockCountFn } = makeService({
      stats: { ledgerSum: -4200, unlockCount: 5 },
    });

    const res = await service.getStats({
      startDate: new Date('2026-09-01T00:00:00.000Z'),
      endDate: new Date('2026-09-30'),
    });

    const where = arg0(ledgerAggregate)['where'] as Record<string, unknown>;
    expect(where['type']).toBe('UNLOCK');
    expect(where['createdAt']).toEqual({
      gte: new Date('2026-09-01T00:00:00.000Z'),
      lte: new Date('2026-09-30T23:59:59.999Z'),
    });
    // 流水的 UNLOCK 是负数（出账），`SUM(-change)` = 4200
    expect(res.coinConsumed).toBe(4200);
    // 解锁数来自 episode_unlock（另一个数据源，不与流水混用）
    expect(arg0(unlockCountFn)['where']).toEqual({
      createdAt: {
        gte: new Date('2026-09-01T00:00:00.000Z'),
        lte: new Date('2026-09-30T23:59:59.999Z'),
      },
    });
    expect(res.unlockCount).toBe(5);
  });

  it('字段全是整数（分），没有浮点尾巴', async () => {
    const { service } = makeService({
      stats: { vipSum: 200000, coinSum: 180000, ledgerSum: -4200, unlockCount: 525 },
    });

    const res = await service.getStats(noRange);

    expect(res).toMatchObject({
      vipRevenueCents: 200000,
      coinRevenueCents: 180000,
      coinConsumed: 4200,
      unlockCount: 525,
    });
    for (const v of Object.values(res)) expect(Number.isInteger(v)).toBe(true);
  });

  it('arpu = 区间总收入 ÷ **去重付费用户数**（跨两张表去重），向下取整', async () => {
    const { service } = makeService({
      stats: {
        vipSum: 200000,
        vipCount: 20,
        coinSum: 180000,
        coinCount: 30,
        // userId 2 既买了会员又充了金币 → 只算一个付费用户
        vipPayers: [{ userId: 1 }, { userId: 2 }],
        coinPayers: [{ userId: 2 }, { userId: 3 }],
      },
    });

    const res = await service.getStats(noRange);

    expect(res.vipOrderCount).toBe(20);
    expect(res.coinOrderCount).toBe(30);
    // 380000 / 3 = 126666.67 → 126666（分，向下取整）
    expect(res.arpu).toBe(126666);
  });

  it('没有付费用户时 arpu = 0（不是 NaN / null）', async () => {
    const { service } = makeService({
      stats: { vipSum: 0, coinSum: 0, vipPayers: [], coinPayers: [] },
    });

    const res = await service.getStats(noRange);

    expect(res.arpu).toBe(0);
  });

  it('库里一条都没有时全部返回 0（`_sum` 是 null 也不能漏成 NaN）', async () => {
    const { service } = makeService({
      stats: {
        vipSum: null,
        coinSum: null,
        ledgerSum: null,
        vipPayers: [],
        coinPayers: [],
      },
    });

    const res = await service.getStats(noRange);

    expect(res).toEqual({
      vipRevenueCents: 0,
      vipOrderCount: 0,
      coinRevenueCents: 0,
      coinOrderCount: 0,
      coinConsumed: 0,
      unlockCount: 0,
      arpu: 0,
    });
  });
});
