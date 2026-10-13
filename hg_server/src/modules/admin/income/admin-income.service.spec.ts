import { describe, expect, it, vi } from 'vitest';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import type { SysConfigService } from '../../../common/config/sys-config.service.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { AdminIncomeService, coinToCents } from './admin-income.service.js';
import type {
  IncomeRangeDto,
  ListIncomeDramasDto,
} from './dto/admin-income.dto.js';

/**
 * `AdminIncomeService` 单测。
 *
 * ⚠️ **这里测的都是「错了也不报错、只会悄悄给错数」的东西**：
 *
 * 1. **归属隔离**：`CREATOR` 的每一次查询都必须带 `drama.creatorId` ——
 *    漏一处就是「创作者看到全站收入」，接口照常 200。
 *    **累计口径（不带区间那次）最容易漏**，所以单独有一条断它。
 * 2. **只算 `unlockType = 'COIN'`**：将来若真有 VIP 行写进
 *    `episode_unlock`，被算进去就等于给创作者发了平台的钱。
 * 3. **折算顺序**：必须先合计金币再折算一次。逐条 floor 再累加会让
 *    概览与明细**互相对不上**，而两个数单看都"合理"。
 * 4. **区间端点含当天**：`endDate=2026-09-30` 若按字面上界，
 *    当天 00:00 之后的解锁全部漏掉 —— 对账场景最难自查的一类。
 * 5. **分页顺序稳定**：金额相同若不按 `dramaId` 兜底，
 *    翻页会漏行/重复。
 */

// ────────────────────────── 假数据 ──────────────────────────

const CREATOR_ID = 7;
const OTHER_CREATOR_ID = 8;

/** `2026-09-15T00:00:00.000Z` —— 区间内的样本时间 */
const IN_RANGE = new Date('2026-09-15T08:30:00.000Z');
const EARLY = new Date('2026-09-01T08:30:00.000Z');

/**
 * 解锁行。`creatorId` 在这里是**反范式字段**，只为了让 fake 能按
 * `where.drama.creatorId` 过滤 —— 真的库要靠 `drama` 关联查。
 */
interface FakeUnlock {
  dramaId: number;
  userId: number;
  coinCost: number;
  createdAt: Date;
  unlockType: 'COIN' | 'VIP';
  creatorId: number;
}

function unlock(over: Partial<FakeUnlock> = {}): FakeUnlock {
  return {
    dramaId: 101,
    userId: 1000,
    coinCost: 38,
    createdAt: IN_RANGE,
    unlockType: 'COIN',
    creatorId: CREATOR_ID,
    ...over,
  };
}

interface FakeDrama {
  id: number;
  title: string;
  cover: string;
  creatorId: number;
  shelfStatus: 'ONLINE' | 'OFFLINE';
  creator: { nickname: string };
}

function drama(over: Partial<FakeDrama> = {}): FakeDrama {
  return {
    id: 101,
    title: '你好少年',
    cover: 'https://cos.example/cover.jpg',
    creatorId: CREATOR_ID,
    shelfStatus: 'ONLINE',
    creator: { nickname: '创作者甲' },
    ...over,
  };
}

/** 手工实现 `where` 的语义子集 —— 断言才有意义（不是「传什么都返回」） */
function matches(
  row: FakeUnlock,
  where: {
    unlockType?: string;
    createdAt?: { gte?: Date; lte?: Date };
    drama?: { creatorId?: number };
  },
): boolean {
  if (where.unlockType && row.unlockType !== where.unlockType) return false;
  const range = where.createdAt;
  if (range?.gte && row.createdAt < range.gte) return false;
  if (range?.lte && row.createdAt > range.lte) return false;
  const wanted = where.drama?.creatorId;
  if (wanted !== undefined && row.creatorId !== wanted) return false;
  return true;
}

function makeService(opts: {
  rows?: FakeUnlock[];
  dramas?: FakeDrama[];
  coinPerYuan?: number;
}) {
  const rows = opts.rows ?? [];
  const dramas = opts.dramas ?? [];

  /**
   * ⚠️ 每个 `where` 都**真的参与过滤**：如果 Service 漏了 `unlockType`
   * 或归属条件，用例会因为数字变大而红 —— 这正是我们要的。
   */
  const whereOf = (args: unknown): Parameters<typeof matches>[1] =>
    ((args as { where?: unknown } | undefined)?.where ?? {}) as Parameters<
      typeof matches
    >[1];

  const aggregate = vi.fn(async (...args: unknown[]) => {
    const hit = rows.filter((r) => matches(r, whereOf(args[0])));
    return { _sum: { coinCost: hit.reduce((s, r) => s + r.coinCost, 0) } };
  });

  const count = vi.fn(
    async (...args: unknown[]) =>
      rows.filter((r) => matches(r, whereOf(args[0]))).length,
  );

  /** 只服务 `distinct: ['userId']` / `['dramaId']` 两种调用 */
  const findMany = vi.fn(async (...args: unknown[]) => {
    const arg = args[0] as { distinct?: string[] } | undefined;
    const hit = rows.filter((r) => matches(r, whereOf(args[0])));
    const key = arg?.distinct?.[0] as 'userId' | 'dramaId' | undefined;
    if (!key) return hit;
    const seen = new Set<number>();
    return hit
      .filter((r) => (seen.has(r[key]) ? false : (seen.add(r[key]), true)))
      .map((r) => ({ [key]: r[key] }));
  });

  const groupBy = vi.fn(async (...args: unknown[]) => {
    const hit = rows.filter((r) => matches(r, whereOf(args[0])));
    const byDrama = new Map<number, FakeUnlock[]>();
    for (const r of hit) {
      byDrama.set(r.dramaId, [...(byDrama.get(r.dramaId) ?? []), r]);
    }
    return [...byDrama].map(([dramaId, rs]) => ({
      dramaId,
      _sum: { coinCost: rs.reduce((s, r) => s + r.coinCost, 0) },
      _count: { _all: rs.length },
      _max: {
        createdAt: rs.reduce<Date | null>(
          (max, r) => (max === null || r.createdAt > max ? r.createdAt : max),
          null,
        ),
      },
    }));
  });

  const dramaFindMany = vi.fn(async (...args: unknown[]) => {
    const ids = (
      args[0] as { where: { id: { in: number[] } } }
    ).where.id.in;
    return dramas.filter((d) => ids.includes(d.id));
  });

  const prisma = {
    episodeUnlock: { aggregate, count, findMany, groupBy },
    drama: { findMany: dramaFindMany },
  } as unknown as PrismaService;

  const sysConfigGet = vi.fn(async (..._args: unknown[]) => opts.coinPerYuan ?? 10);
  const sysConfig = { get: sysConfigGet } as unknown as SysConfigService;

  return {
    service: new AdminIncomeService(prisma, sysConfig),
    aggregate,
    count,
    findMany,
    groupBy,
    dramaFindMany,
    sysConfigGet,
  };
}

function admin(id: number, role: AdminRole): CurrentAdminEntity {
  return { id, role } as CurrentAdminEntity;
}

const creator = admin(CREATOR_ID, AdminRole.CREATOR);
const otherCreator = admin(OTHER_CREATOR_ID, AdminRole.CREATOR);
const superAdmin = admin(1, AdminRole.SUPER_ADMIN);
const normalAdmin = admin(2, AdminRole.ADMIN);

function rangeQuery(over: Partial<IncomeRangeDto> = {}): IncomeRangeDto {
  return { ...over };
}

function listQuery(
  over: Partial<ListIncomeDramasDto> = {},
): ListIncomeDramasDto {
  return { page: 1, pageSize: 20, skip: 0, take: 20, ...over } as ListIncomeDramasDto;
}

// ══════════════════════════ 折算纯函数 ══════════════════════════

describe('coinToCents · 金币 → 分', () => {
  it('1 元 = 10 金币（seed 值）→ 1 金币 = 10 分', () => {
    expect(coinToCents(38, 10)).toBe(380);
  });

  it('除不尽时**向下取整**（宁可少算一分，不虚报）', () => {
    // 3 金币 ÷ 3 金币/元 → 100 分；7 金币 ÷ 3 → 233.33 → 233
    expect(coinToCents(3, 3)).toBe(100);
    expect(coinToCents(7, 3)).toBe(233);
  });

  it('0 / 负数 / NaN → 0（不是 NaN，也不是负数）', () => {
    expect(coinToCents(0, 10)).toBe(0);
    expect(coinToCents(-5, 10)).toBe(0);
    expect(coinToCents(Number.NaN, 10)).toBe(0);
  });

  it('单价非法（0 / 负数 / NaN）→ 回退到默认 10，绝不 `/0` 出 Infinity', () => {
    expect(coinToCents(100, 0)).toBe(1000);
    expect(coinToCents(100, -3)).toBe(1000);
    expect(coinToCents(100, Number.NaN)).toBe(1000);
  });
});

// ══════════════════════════ 归属隔离 ══════════════════════════

describe('AdminIncome · 归属隔离（错了不报错，只会多给数据）', () => {
  it('⚠️ `CREATOR` 的**每一次**查询都带 `drama.creatorId`（含「累计」那次不带区间）', async () => {
    const { service, aggregate } = makeService({ rows: [unlock()] });
    await service.getOverview(creator, rangeQuery());
    // getOverview 里 aggregate 被调两次：区间 + 累计
    expect(aggregate).toHaveBeenCalledTimes(2);
    for (const call of aggregate.mock.calls) {
      expect(call[0]).toMatchObject({
        where: { drama: { creatorId: CREATOR_ID } },
      });
    }
  });

  it('⚠️ 按剧明细同样带归属条件', async () => {
    const { service, groupBy, dramaFindMany } = makeService({
      rows: [unlock()],
      dramas: [drama()],
    });
    await service.listDramas(creator, listQuery());
    expect(groupBy.mock.calls[0][0]).toMatchObject({
      where: { drama: { creatorId: CREATOR_ID } },
    });
    expect(dramaFindMany).toHaveBeenCalledTimes(1);
  });

  it('`CREATOR` 拿不到别人的钱：另一位创作者的解锁不进任何数字', async () => {
    const rows = [
      unlock({ dramaId: 101, coinCost: 38, creatorId: CREATOR_ID }),
      unlock({ dramaId: 202, coinCost: 999, creatorId: OTHER_CREATOR_ID }),
    ];
    const { service } = makeService({
      rows,
      dramas: [drama(), drama({ id: 202, title: '别人的剧', creatorId: OTHER_CREATOR_ID })],
    });

    const own = await service.getOverview(creator, rangeQuery());
    const other = await service.getOverview(otherCreator, rangeQuery());
    const all = await service.getOverview(superAdmin, rangeQuery());

    expect(own.revenueCents).toBe(380); // 38 金币 → 380 分
    expect(other.revenueCents).toBe(9990); // 999 金币 → 9990 分
    expect(all.revenueCents).toBe(380 + 9990); // 全站 = 两人之和
  });

  it('⚠️ 非 CREATOR（当前只剩超管能进本模块）**不带**归属条件（全站视图）', async () => {
    // ⚠️ admin(2, ADMIN) 也被覆盖：Service **不做角色判断**（守卫才是入口），
    //    `scopeWhere` 的规则是「CREATOR → 自己，其余 → 全站」。
    //    ADMIN 进不来是控制器类级 `@RequireRole` 的事
    //    （`admin-income.controller.spec.ts` 有「ADMIN 访问每条路由 → 20102」），
    //    **不要**把角色判断搬进这里 —— 那会让归属隔离出现第二处判据。
    for (const who of [superAdmin, normalAdmin]) {
      const { service, aggregate } = makeService({ rows: [unlock()] });
      await service.getOverview(who, rangeQuery());
      expect(aggregate.mock.calls[0][0]).toMatchObject({ where: {} });
      expect(
        (aggregate.mock.calls[0][0] as { where: Record<string, unknown> }).where,
      ).not.toHaveProperty('drama');
    }
  });

  it('⚠️ 入参里塞 `creatorId` **无效**（越权路径不存在）', async () => {
    const { service, aggregate } = makeService({ rows: [unlock()] });
    // 模拟「创作者手改 URL」：把不属于 DTO 的字段塞进 query
    const tampered = {
      ...rangeQuery(),
      creatorId: OTHER_CREATOR_ID,
    } as IncomeRangeDto;
    await service.getOverview(creator, tampered);
    expect(
      (aggregate.mock.calls[0][0] as { where: Record<string, unknown> }).where,
    ).toMatchObject({ drama: { creatorId: CREATOR_ID } });
  });
});

// ══════════════════════════ 收入口径 ══════════════════════════

describe('AdminIncome · 收入口径', () => {
  it('⚠️ 只算 `unlockType = COIN`：VIP 行不进收入（那是平台级收入）', async () => {
    const rows = [
      unlock({ coinCost: 38, unlockType: 'COIN' }),
      unlock({ coinCost: 500, unlockType: 'VIP' }),
    ];
    const { service, aggregate } = makeService({ rows });
    const vo = await service.getOverview(creator, rangeQuery());
    expect(vo.revenueCents).toBe(380);
    expect(aggregate.mock.calls[0][0]).toMatchObject({
      where: { unlockType: 'COIN' },
    });
  });

  it('⚠️ **先合计再折算**：与「逐条 floor 再累加」结果不同', async () => {
    // 3 金币/元：三条 7 金币 → 合计 21 金币 → 700 分。
    // 逐条 floor 会是 233×3 = 699（少一分）—— 概览与明细会互相矛盾。
    const rows = [
      unlock({ dramaId: 101, coinCost: 7, userId: 1 }),
      unlock({ dramaId: 101, coinCost: 7, userId: 2 }),
      unlock({ dramaId: 101, coinCost: 7, userId: 3 }),
    ];
    const { service } = makeService({
      rows,
      dramas: [drama()],
      coinPerYuan: 3,
    });

    const overview = await service.getOverview(creator, rangeQuery());
    const list = await service.listDramas(creator, listQuery());

    expect(overview.revenueCents).toBe(700);
    expect(list.list[0].coinCost).toBe(21); // 金币数照给，方便对账
    expect(list.list[0].revenueCents).toBe(700); // 与概览**逐分一致**
  });

  it('概览七个字段：区间收入 / 笔数 / 去重人数 / 剧数 / 累计 / 单价 / 口径', async () => {
    const rows = [
      // 区间内：同一人解锁两集（计数 2、人数 1）
      unlock({ dramaId: 101, userId: 1, coinCost: 38, createdAt: IN_RANGE }),
      unlock({ dramaId: 102, userId: 1, coinCost: 62, createdAt: IN_RANGE }),
      // 区间外（早于 startDate）：只进「累计」
      unlock({ dramaId: 101, userId: 2, coinCost: 40, createdAt: EARLY }),
    ];
    const { service } = makeService({ rows });
    const vo = await service.getOverview(creator, rangeQuery({ startDate: new Date('2026-09-10T00:00:00.000Z') }));

    expect(vo.revenueCents).toBe(1000); // (38+62) 金币 → 1000 分
    expect(vo.unlockCount).toBe(2);
    expect(vo.payerCount).toBe(1);
    expect(vo.dramaCount).toBe(2);
    expect(vo.totalRevenueCents).toBe(1400); // 含区间外的 40 金币
    expect(vo.coinPerYuan).toBe(10);
    expect(vo.basis).toBe('EPISODE_UNLOCK');
  });

  it('⚠️ 区间端点：`endDate` 传日期时**含当天**（补到 23:59:59.999）', async () => {
    const { service, aggregate } = makeService({ rows: [unlock()] });
    await service.getOverview(creator, {
      startDate: new Date('2026-09-01T00:00:00.000Z'),
      endDate: new Date('2026-09-15T00:00:00.000Z'),
    });
    const where = (aggregate.mock.calls[0][0] as {
      where: { createdAt: { gte: Date; lte: Date } };
    }).where;
    expect(where.createdAt.gte.toISOString()).toBe('2026-09-01T00:00:00.000Z');
    expect(where.createdAt.lte.toISOString()).toBe('2026-09-15T23:59:59.999Z');
  });

  it('不传区间 → `where` 里没有 `createdAt`（全量口径）', async () => {
    const { service, aggregate } = makeService({ rows: [unlock()] });
    await service.getOverview(creator, rangeQuery());
    expect(
      (aggregate.mock.calls[0][0] as { where: Record<string, unknown> }).where,
    ).not.toHaveProperty('createdAt');
  });

  it('空库 → 全 0 且**不发空查询** `in: []`', async () => {
    const { service, dramaFindMany } = makeService({ rows: [], dramas: [] });
    const overview = await service.getOverview(creator, rangeQuery());
    const list = await service.listDramas(creator, listQuery());

    expect(overview).toEqual({
      revenueCents: 0,
      unlockCount: 0,
      payerCount: 0,
      dramaCount: 0,
      totalRevenueCents: 0,
      coinPerYuan: 10,
      basis: 'EPISODE_UNLOCK',
    });
    expect(list).toMatchObject({ list: [], total: 0, page: 1, pageSize: 20 });
    expect(dramaFindMany).not.toHaveBeenCalled();
  });
});

// ══════════════════════════ 按剧明细 ══════════════════════════

describe('AdminIncome · 按剧明细', () => {
  const rows = [
    unlock({ dramaId: 101, userId: 1, coinCost: 38, createdAt: EARLY }),
    unlock({ dramaId: 101, userId: 2, coinCost: 38, createdAt: IN_RANGE }),
    unlock({ dramaId: 202, userId: 3, coinCost: 100, createdAt: IN_RANGE }),
    // 与 202 同额：验证「同额按 dramaId 升序」的稳定次序
    unlock({ dramaId: 203, userId: 4, coinCost: 100, createdAt: IN_RANGE }),
  ];
  const dramas = [
    drama({ id: 101, title: '你好少年' }),
    drama({
      id: 202,
      title: '已下架的剧',
      shelfStatus: 'OFFLINE',
      creatorId: OTHER_CREATOR_ID,
      creator: { nickname: '创作者乙' },
    }),
    drama({ id: 203, title: '同额剧' }),
  ];

  it('按收入降序；**同额按 `dramaId` 升序**（否则翻页会漏行/重复）', async () => {
    const { service } = makeService({ rows, dramas });
    const res = await service.listDramas(superAdmin, listQuery());
    expect(res.list.map((r) => r.dramaId)).toEqual([202, 203, 101]);
    expect(res.total).toBe(3);
  });

  it('分页是**服务端切好**的：`pageSize=1&page=2` 取次序里的第二条', async () => {
    const { service } = makeService({ rows, dramas });
    const res = await service.listDramas(
      superAdmin,
      listQuery({ page: 2, pageSize: 1, skip: 1, take: 1 }),
    );
    expect(res.list.map((r) => r.dramaId)).toEqual([203]);
    // ⚠️ `total` 是**总组数**，不是本页条数 —— 前端分页器靠它
    expect(res.total).toBe(3);
    expect(res.page).toBe(2);
  });

  it('行里带剧名 / 封面 / 创作者昵称 / 上架状态 / 金币合计 / 最后一笔时间', async () => {
    const { service } = makeService({ rows, dramas });
    const res = await service.listDramas(superAdmin, listQuery());
    const first = res.list[0];
    expect(first).toMatchObject({
      dramaId: 202,
      title: '已下架的剧',
      creatorId: OTHER_CREATOR_ID,
      creatorNickname: '创作者乙',
      shelfStatus: 'OFFLINE',
      unlockCount: 1,
      coinCost: 100,
      revenueCents: 1000,
    });
    expect(first.lastUnlockAt).toBeInstanceOf(Date);
  });

  it('⚠️ **已下架的剧仍出现在收入里**（历史已赚，收入不随上下架回退）', async () => {
    const { service } = makeService({ rows, dramas });
    const res = await service.listDramas(superAdmin, listQuery());
    expect(res.list.map((r) => r.shelfStatus)).toContain('OFFLINE');
  });

  it('剧记录取不到时**跳过该行**（不编空标题；正常流程下剧不允许删除）', async () => {
    const { service } = makeService({ rows, dramas: [drama({ id: 101 })] });
    const res = await service.listDramas(superAdmin, listQuery());
    expect(res.list.map((r) => r.dramaId)).toEqual([101]);
    expect(res.total).toBe(3); // total 仍按分组数给，宁可少一行也不造数据
  });
});
