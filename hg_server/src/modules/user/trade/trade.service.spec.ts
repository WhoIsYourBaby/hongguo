import { describe, expect, it } from 'vitest';

import { EC } from '../../../common/constants/error-code.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { CoinLedgerType } from '../../../generated/prisma/enums.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { UserTradeService } from './trade.service.js';
import {
  ListCoinLedgerDto,
  ListOrdersDto,
  OrderType,
  type CreateOrderDto,
  type UnlockEpisodeDto,
} from './dto/trade.dto.js';

/**
 * c07-trade 单测（**不连库**）。
 *
 * ⚠️ 这里的 `$transaction` 是一个**模拟事务**：进入时给内存库拍快照，
 *    回调抛错就把快照整体还原。因此这些用例才能真正验证
 *    「扣款 / 加钱 / 写流水 / 改状态**是否都在同一个事务里**」——
 *    写在事务外的副作用不会被还原，断言就会红。
 *
 * ⚠️ 事务在 fake 里**串行执行**（模拟数据库的行锁）：`Promise.all` 的两个
 *    并发调用会依次进入，这与真实 MySQL 上并发同一订单/同一集的表现一致，
 *    所以「并发只发货一次」「并发只扣一次钱」能在这里被确定性地验出来。
 */

// ────────────────────────── 内存库 fake ──────────────────────────

interface UserRow {
  id: number;
  vipExpireAt: Date | null;
}
interface AccountRow {
  userId: number;
  balance: number;
  totalRecharged: number;
  totalConsumed: number;
}
interface VipOrderRow {
  id: number;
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
}
interface CoinOrderRow {
  id: number;
  orderNo: string;
  userId: number;
  planId: number;
  coinAmount: number;
  amountCents: number;
  status: 'CREATED' | 'PAID' | 'CANCELLED';
  payChannel: 'MOCK';
  paidAt: Date | null;
  createdAt: Date;
}
interface LedgerRow {
  id: number;
  userId: number;
  change: number;
  balanceAfter: number;
  type: 'RECHARGE' | 'UNLOCK' | 'REFUND' | 'ADMIN_ADJUST';
  refType: string | null;
  refId: number | null;
  remark: string | null;
  createdAt: Date;
}
interface EpisodeRow {
  id: number;
  dramaId: number;
  epNo: number;
  isFree: boolean;
  shelfStatus: 'ONLINE' | 'OFFLINE';
  auditStatus: 'APPROVED' | 'PENDING';
  mediaStatus: 'READY' | 'PENDING';
  drama: {
    shelfStatus: 'ONLINE' | 'OFFLINE';
    auditStatus: 'APPROVED' | 'PENDING';
    episodePriceCoin: number;
    vipDiscount: number;
    /** VIP 免费截止集数；`0` = 关闭（存量剧默认值） */
    vipFreeEpisodeCount: number;
  };
}

interface Store {
  users: Map<number, UserRow>;
  accounts: Map<number, AccountRow>;
  vipOrders: Map<string, VipOrderRow>;
  coinOrders: Map<string, CoinOrderRow>;
  ledger: LedgerRow[];
  unlocks: Map<string, { userId: number; dramaId: number; episodeId: number; coinCost: number }>;
  vipPlans: Array<{ id: number; name: string; days: number; priceCents: number; sort: number; status: string }>;
  coinPlans: Array<{ id: number; name: string; coinAmount: number; bonusCoin: number; priceCents: number; sort: number; status: string }>;
  episodes: Map<number, EpisodeRow>;
}

function emptyStore(): Store {
  return {
    users: new Map(),
    accounts: new Map(),
    vipOrders: new Map(),
    coinOrders: new Map(),
    ledger: [],
    unlocks: new Map(),
    vipPlans: [],
    coinPlans: [],
    episodes: new Map(),
  };
}

function cloneStore(s: Store): Store {
  return {
    users: new Map([...s.users].map(([k, v]) => [k, { ...v }])),
    accounts: new Map([...s.accounts].map(([k, v]) => [k, { ...v }])),
    vipOrders: new Map([...s.vipOrders].map(([k, v]) => [k, { ...v }])),
    coinOrders: new Map([...s.coinOrders].map(([k, v]) => [k, { ...v }])),
    ledger: s.ledger.map((r) => ({ ...r })),
    unlocks: new Map([...s.unlocks].map(([k, v]) => [k, { ...v }])),
    vipPlans: s.vipPlans.map((p) => ({ ...p })),
    coinPlans: s.coinPlans.map((p) => ({ ...p })),
    episodes: new Map([...s.episodes].map(([k, v]) => [k, { ...v, drama: { ...v.drama } }])),
  };
}

/** 原地还原（`tx` 闭包持有的是同一个 store 引用） */
function restoreStore(target: Store, snapshot: Store): void {
  target.users = snapshot.users;
  target.accounts = snapshot.accounts;
  target.vipOrders = snapshot.vipOrders;
  target.coinOrders = snapshot.coinOrders;
  target.ledger = snapshot.ledger;
  target.unlocks = snapshot.unlocks;
  target.vipPlans = snapshot.vipPlans;
  target.coinPlans = snapshot.coinPlans;
  target.episodes = snapshot.episodes;
}

/** Prisma 形态的唯一约束错误（`isUniqueViolation` 只认 `code: Pxxxx`） */
function p2002(): Error & { code: string } {
  const e = new Error('Unique constraint failed') as Error & { code: string };
  e.code = 'P2002';
  return e;
}

function p2025(): Error & { code: string } {
  const e = new Error('Record not found') as Error & { code: string };
  e.code = 'P2025';
  return e;
}

/**
 * 模拟 Prisma 的 `select` 投影。
 *
 * ⚠️ 不投影的话 fake 会把库里所有列都回给调用方，
 *    「响应里不该出现的字段」（如 `coinAccount.userId`）就测不出来。
 */
function project<T extends Record<string, unknown>>(
  row: T,
  select?: Record<string, boolean>,
): Record<string, unknown> {
  if (!select) return { ...row };
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(select)) {
    if (select[key]) out[key] = row[key];
  }
  return out;
}

function applyData<T extends Record<string, unknown>>(row: T, data: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === 'object' && 'increment' in value) {
      (row as Record<string, unknown>)[key] =
        ((row[key] as number) ?? 0) + (value as { increment: number }).increment;
    } else if (value !== null && typeof value === 'object' && 'decrement' in value) {
      (row as Record<string, unknown>)[key] =
        ((row[key] as number) ?? 0) - (value as { decrement: number }).decrement;
    } else {
      (row as Record<string, unknown>)[key] = value;
    }
  }
}

interface FakeOptions {
  /** 让 VIP 发货的原子 SQL 抛错（验收 :452「人为抛异常」） */
  failOnVipSql?: boolean;
  /** 让流水写入抛错（验收 :453） */
  failOnLedgerCreate?: boolean;
}

function makeFake(store: Store, opts: FakeOptions = {}) {
  let seq = 1000;
  let inTx = Promise.resolve();

  const db = {
    vipPlan: {
      findMany: async ({ where, select }: { where: { status: string }; select?: Record<string, boolean> }) =>
        store.vipPlans
          .filter((p) => p.status === where.status)
          .map((p) => project(p as unknown as Record<string, unknown>, select)),
      findFirst: async ({ where, select }: { where: { id: number; status: string }; select?: Record<string, boolean> }) => {
        const row = store.vipPlans.find((p) => p.id === where.id && p.status === where.status);
        return row ? project(row as unknown as Record<string, unknown>, select) : null;
      },
    },
    coinPlan: {
      findMany: async ({ where, select }: { where: { status: string }; select?: Record<string, boolean> }) =>
        store.coinPlans
          .filter((p) => p.status === where.status)
          .map((p) => project(p as unknown as Record<string, unknown>, select)),
      findFirst: async ({ where, select }: { where: { id: number; status: string }; select?: Record<string, boolean> }) => {
        const row = store.coinPlans.find((p) => p.id === where.id && p.status === where.status);
        return row ? project(row as unknown as Record<string, unknown>, select) : null;
      },
    },
    vipOrder: {
      create: async ({ data, select }: { data: Omit<VipOrderRow, 'id' | 'createdAt' | 'status' | 'payChannel' | 'paidAt' | 'startAt' | 'endAt'>; select?: Record<string, boolean> }) => {
        if (store.vipOrders.has(data.orderNo)) throw p2002();
        const row: VipOrderRow = {
          id: ++seq,
          status: 'CREATED',
          payChannel: 'MOCK',
          paidAt: null,
          startAt: null,
          endAt: null,
          createdAt: new Date(),
          ...data,
        };
        store.vipOrders.set(row.orderNo, row);
        return project(row as unknown as Record<string, unknown>, select);
      },
      findUnique: async ({ where }: { where: { orderNo: string } }) =>
        store.vipOrders.get(where.orderNo) ?? null,
      findUniqueOrThrow: async ({ where }: { where: { orderNo: string } }) => {
        const row = store.vipOrders.get(where.orderNo);
        if (!row) throw p2025();
        return { ...row };
      },
      updateMany: async ({ where, data }: { where: { orderNo: string; status?: string }; data: Record<string, unknown> }) => {
        const row = store.vipOrders.get(where.orderNo);
        if (!row) return { count: 0 };
        if (where.status !== undefined && row.status !== where.status) return { count: 0 };
        applyData(row as unknown as Record<string, unknown>, data);
        return { count: 1 };
      },
      update: async ({ where, data }: { where: { orderNo: string }; data: Record<string, unknown> }) => {
        const row = store.vipOrders.get(where.orderNo);
        if (!row) throw p2025();
        applyData(row as unknown as Record<string, unknown>, data);
        return { ...row };
      },
      findMany: async ({ where, take }: { where: { userId: number }; take?: number }) =>
        [...store.vipOrders.values()]
          .filter((r) => r.userId === where.userId)
          .slice(0, take ?? 20)
          .map((r) => ({ ...r, plan: { name: planName(r.planId, 'vip') } })),
      count: async ({ where }: { where: { userId: number } }) =>
        [...store.vipOrders.values()].filter((r) => r.userId === where.userId).length,
    },
    coinOrder: {
      create: async ({ data, select }: { data: Omit<CoinOrderRow, 'id' | 'createdAt' | 'status' | 'payChannel' | 'paidAt'>; select?: Record<string, boolean> }) => {
        if (store.coinOrders.has(data.orderNo)) throw p2002();
        const row: CoinOrderRow = {
          id: ++seq,
          status: 'CREATED',
          payChannel: 'MOCK',
          paidAt: null,
          createdAt: new Date(),
          ...data,
        };
        store.coinOrders.set(row.orderNo, row);
        return project(row as unknown as Record<string, unknown>, select);
      },
      findUnique: async ({ where }: { where: { orderNo: string } }) =>
        store.coinOrders.get(where.orderNo) ?? null,
      findUniqueOrThrow: async ({ where }: { where: { orderNo: string } }) => {
        const row = store.coinOrders.get(where.orderNo);
        if (!row) throw p2025();
        return { ...row };
      },
      updateMany: async ({ where, data }: { where: { orderNo: string; status?: string }; data: Record<string, unknown> }) => {
        const row = store.coinOrders.get(where.orderNo);
        if (!row) return { count: 0 };
        if (where.status !== undefined && row.status !== where.status) return { count: 0 };
        applyData(row as unknown as Record<string, unknown>, data);
        return { count: 1 };
      },
      findMany: async ({ where, take }: { where: { userId: number }; take?: number }) =>
        [...store.coinOrders.values()]
          .filter((r) => r.userId === where.userId)
          .slice(0, take ?? 20)
          .map((r) => ({ ...r, plan: { name: planName(r.planId, 'coin') } })),
      count: async ({ where }: { where: { userId: number } }) =>
        [...store.coinOrders.values()].filter((r) => r.userId === where.userId).length,
    },
    user: {
      findUnique: async ({ where, select }: { where: { id: number }; select?: Record<string, boolean> }) => {
        const row = store.users.get(where.id);
        return row ? project(row as unknown as Record<string, unknown>, select) : null;
      },
      findUniqueOrThrow: async ({ where, select }: { where: { id: number }; select?: Record<string, boolean> }) => {
        const row = store.users.get(where.id);
        if (!row) throw p2025();
        return project(row as unknown as Record<string, unknown>, select);
      },
    },
    coinAccount: {
      findUnique: async ({ where, select }: { where: { userId: number }; select?: Record<string, boolean> }) => {
        const row = store.accounts.get(where.userId);
        return row ? project(row as unknown as Record<string, unknown>, select) : null;
      },
      findUniqueOrThrow: async ({ where, select }: { where: { userId: number }; select?: Record<string, boolean> }) => {
        const row = store.accounts.get(where.userId);
        if (!row) throw p2025();
        return project(row as unknown as Record<string, unknown>, select);
      },
      updateMany: async ({ where, data }: { where: { userId: number; balance?: { gte: number } }; data: Record<string, unknown> }) => {
        const row = store.accounts.get(where.userId);
        if (!row) return { count: 0 };
        const min = where.balance?.gte;
        // 条件扣款：余额不足 → 0 行（这就是并发下防超扣的关键）
        if (min !== undefined && row.balance < min) return { count: 0 };
        applyData(row as unknown as Record<string, unknown>, data);
        return { count: 1 };
      },
      update: async ({ where, data, select }: { where: { userId: number }; data: Record<string, unknown>; select?: Record<string, boolean> }) => {
        const row = store.accounts.get(where.userId);
        if (!row) throw p2025();
        applyData(row as unknown as Record<string, unknown>, data);
        return project(row as unknown as Record<string, unknown>, select);
      },
    },
    coinLedger: {
      create: async ({ data }: { data: Omit<LedgerRow, 'id' | 'createdAt'> }) => {
        if (opts.failOnLedgerCreate) throw new Error('ledger insert failed（人为注入）');
        // 未提供的可空列在库里是 NULL（不是"键不存在"），回读必须是 null
        const row: LedgerRow = {
          id: ++seq,
          createdAt: new Date(),
          ...data,
          refType: data.refType ?? null,
          refId: data.refId ?? null,
          remark: data.remark ?? null,
        };
        store.ledger.push(row);
        return { ...row };
      },
      findMany: async ({ where, take, skip, select }: { where: { userId: number; type?: string }; take?: number; skip?: number; select?: Record<string, boolean> }) =>
        store.ledger
          .filter((r) => r.userId === where.userId && (!where.type || r.type === where.type))
          .slice(skip ?? 0, (skip ?? 0) + (take ?? 20))
          .map((r) => project(r as unknown as Record<string, unknown>, select)),
      count: async ({ where }: { where: { userId: number; type?: string } }) =>
        store.ledger.filter((r) => r.userId === where.userId && (!where.type || r.type === where.type))
          .length,
    },
    episodeUnlock: {
      findUnique: async ({ where, select }: { where: { userId_episodeId: { userId: number; episodeId: number } }; select?: Record<string, boolean> }) => {
        const key = `${where.userId_episodeId.userId}:${where.userId_episodeId.episodeId}`;
        const row = store.unlocks.get(key);
        return row ? project({ id: key, ...row }, select) : null;
      },
      create: async ({ data }: { data: { userId: number; dramaId: number; episodeId: number; coinCost: number } }) => {
        const key = `${data.userId}:${data.episodeId}`;
        if (store.unlocks.has(key)) throw p2002();
        store.unlocks.set(key, { ...data });
        return { id: ++seq, ...data };
      },
    },
    dramaEpisode: {
      findFirst: async ({
        where,
        select,
      }: {
        where: {
          id: number;
          shelfStatus?: string;
          auditStatus?: string;
          mediaStatus?: string;
          drama?: { shelfStatus?: string; auditStatus?: string };
        };
        select?: Record<string, unknown>;
      }) => {
        const row = store.episodes.get(where.id);
        if (!row) return null;
        // 把 where 的筛选真实实现出来（状态不符 → 查不到）
        if (where.shelfStatus && row.shelfStatus !== where.shelfStatus) return null;
        if (where.auditStatus && row.auditStatus !== where.auditStatus) return null;
        if (where.mediaStatus && row.mediaStatus !== where.mediaStatus) return null;
        // ⚠️ 剧级（双保险）——漏了它，"剧被下架"的用例会假绿
        if (where.drama?.shelfStatus && row.drama.shelfStatus !== where.drama.shelfStatus) return null;
        if (where.drama?.auditStatus && row.drama.auditStatus !== where.drama.auditStatus) return null;
        // ⚠️ **按 `select` 投影**（同真实 Prisma）：服务层漏选 `epNo` /
        //    `vipFreeEpisodeCount` 时，VIP 免费窗口的用例会真的失败，
        //    而不是靠 fake 把整行都返回而假绿。
        const flat = {
          id: row.id,
          dramaId: row.dramaId,
          epNo: row.epNo,
          isFree: row.isFree,
        };
        if (!select) return { ...flat, drama: { ...row.drama } };
        const out = project(flat, select as Record<string, boolean>);
        const dramaSelect = (select['drama'] as { select?: Record<string, boolean> } | undefined)
          ?.select;
        out['drama'] = dramaSelect
          ? project(row.drama as unknown as Record<string, unknown>, dramaSelect)
          : { ...row.drama };
        return out;
      },
    },
    /** 幂等分支的**当前读**（`SELECT … FOR UPDATE`）—— fake 里等价于读最新值 */
    $queryRaw: async (
      template: TemplateStringsArray,
      ...values: unknown[]
    ): Promise<unknown[]> => {
      const sql = template.join('?');
      if (sql.includes('FROM vip_order')) {
        const row = store.vipOrders.get(values[0] as string);
        return row ? [{ status: row.status, end_at: row.endAt }] : [];
      }
      if (sql.includes('FROM coin_order')) {
        const row = store.coinOrders.get(values[0] as string);
        return row ? [{ status: row.status }] : [];
      }
      throw new Error(`fake 不支持的 queryRaw：${sql}`);
    },
    $executeRaw: async (
      template: TemplateStringsArray,
      ...values: unknown[]
    ): Promise<number> => {
      const sql = template.join('?');
      if (!sql.includes('vip_expire_at')) {
        throw new Error(`fake 不支持的 SQL：${sql}`);
      }
      if (opts.failOnVipSql) throw new Error('vip extend failed（人为注入）');
      const days = values[0] as number;
      const userId = values[values.length - 1] as number;
      const user = store.users.get(userId);
      if (!user) return 0;
      const now = new Date();
      const base = user.vipExpireAt && user.vipExpireAt > now ? user.vipExpireAt : now;
      user.vipExpireAt = new Date(base.getTime() + days * 86_400_000);
      return 1;
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      // 串行执行（模拟数据库行锁）→ 并发用例可确定性验证
      const run = inTx.then(async () => {
        const snapshot = cloneStore(store);
        try {
          return await fn(db);
        } catch (e) {
          restoreStore(store, snapshot); // 事务回滚
          throw e;
        }
      });
      inTx = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };

  function planName(planId: number, kind: 'vip' | 'coin'): string {
    const list = kind === 'vip' ? store.vipPlans : store.coinPlans;
    return list.find((p) => p.id === planId)?.name ?? '';
  }

  return db;
}

// ────────────────────────── 夹具 ──────────────────────────

function seed(store: Store) {
  store.users.set(1, { id: 1, vipExpireAt: null });
  store.users.set(2, { id: 2, vipExpireAt: null });
  store.accounts.set(1, { userId: 1, balance: 600, totalRecharged: 600, totalConsumed: 0 });
  store.accounts.set(2, { userId: 2, balance: 0, totalRecharged: 0, totalConsumed: 0 });
  store.vipPlans.push(
    { id: 1, name: '会员月卡', days: 30, priceCents: 10000, sort: 0, status: 'ENABLED' },
    { id: 2, name: '已下架套餐', days: 30, priceCents: 10000, sort: 1, status: 'DISABLED' },
  );
  store.coinPlans.push(
    { id: 1, name: '600 金币', coinAmount: 600, bonusCoin: 0, priceCents: 6000, sort: 0, status: 'ENABLED' },
    { id: 2, name: '1200 金币', coinAmount: 1000, bonusCoin: 200, priceCents: 12000, sort: 1, status: 'ENABLED' },
  );
  store.episodes.set(11, {
    id: 11,
    dramaId: 4485,
    epNo: 1,
    isFree: false,
    shelfStatus: 'ONLINE',
    auditStatus: 'APPROVED',
    mediaStatus: 'READY',
    drama: {
      shelfStatus: 'ONLINE',
      auditStatus: 'APPROVED',
      episodePriceCoin: 8,
      // 0 折 = 会员免费 —— 保持既有「会员通看」断言的语义不变
      vipDiscount: 0,
      // 0 = 关闭 VIP 免费窗口（存量剧默认值）
      vipFreeEpisodeCount: 0,
    },
  });
  store.episodes.set(12, {
    id: 12,
    dramaId: 4485,
    epNo: 2,
    isFree: true,
    shelfStatus: 'ONLINE',
    auditStatus: 'APPROVED',
    mediaStatus: 'READY',
    drama: {
      shelfStatus: 'ONLINE',
      auditStatus: 'APPROVED',
      episodePriceCoin: 8,
      // 0 折 = 会员免费 —— 保持既有「会员通看」断言的语义不变
      vipDiscount: 0,
      // 0 = 关闭 VIP 免费窗口（存量剧默认值）
      vipFreeEpisodeCount: 0,
    },
  });
}

function makeService(store: Store, opts: FakeOptions = {}) {
  const service = new UserTradeService(
    makeFake(store, opts) as unknown as PrismaService,
  );
  return service;
}

const planDto = (planId: number) => ({ planId }) as CreateOrderDto;
const unlockDto = (episodeId: number) => ({ episodeId }) as UnlockEpisodeDto;

/**
 * 造**真的 DTO 实例**。
 *
 * ⚠️ `PageQueryDto.skip` / `.take` 是 **getter** —— 用 `{} as ListOrdersDto`
 *    这种"假实例"会让它们算出 `NaN`，分页结果直接是空数组。
 *    生产路径上 `ValidationPipe(transform: true)` 会实例化 DTO，所以这里也必须实例化。
 */
function ordersQuery(over: Partial<ListOrdersDto> = {}): ListOrdersDto {
  return Object.assign(new ListOrdersDto(), over);
}
function ledgerQuery(over: Partial<ListCoinLedgerDto> = {}): ListCoinLedgerDto {
  return Object.assign(new ListCoinLedgerDto(), over);
}

async function expectBiz(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(BizException);
  await promise.catch((e: BizException) => expect(e.code).toBe(code));
}

// ══════════════════════════ 商品 ══════════════════════════

describe('UserTradeService · 商品', () => {
  it('VIP 套餐只返回 ENABLED 的，且字段不含内部列', async () => {
    const store = emptyStore();
    seed(store);
    const plans = await makeService(store).listVipPlans();
    expect(plans).toEqual([{ id: 1, name: '会员月卡', days: 30, priceCents: 10000 }]);
  });

  it('金币档位含赠送金币', async () => {
    const store = emptyStore();
    seed(store);
    const plans = await makeService(store).listCoinPlans();
    expect(plans).toHaveLength(2);
    expect(plans[1]).toEqual({
      id: 2,
      name: '1200 金币',
      coinAmount: 1000,
      bonusCoin: 200,
      priceCents: 12000,
    });
  });
});

// ══════════════════════════ 下单 ══════════════════════════

describe('UserTradeService · 创建订单', () => {
  it('VIP 订单：CREATED + 金额/天数**快照**，且不动钱不动会员', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    const created = await service.createVipOrder(1, planDto(1));

    expect(created.status).toBe('CREATED');
    expect(created.amountCents).toBe(10000);
    expect(created.days).toBe(30);
    expect(created.orderNo).toMatch(/^V\d{14}\d{4}$/);
    // 未支付：账户与会员都不变
    expect(store.accounts.get(1)?.balance).toBe(600);
    expect(store.users.get(1)?.vipExpireAt).toBeNull();
    expect(store.vipOrders.get(created.orderNo)?.status).toBe('CREATED');
  });

  it('金币订单：金额快照 + 到账金币含赠送，余额不变', async () => {
    const store = emptyStore();
    seed(store);
    const created = await makeService(store).createCoinOrder(1, planDto(2));
    expect(created.coinAmount).toBe(1200);
    expect(created.amountCents).toBe(12000);
    expect(created.orderNo).toMatch(/^C\d{14}\d{4}$/);
    expect(store.accounts.get(1)?.balance).toBe(600);
  });

  it('套餐不存在 / 已下架 → 21008', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await expectBiz(service.createVipOrder(1, planDto(999)), EC.PLAN_NOT_FOUND);
    await expectBiz(service.createVipOrder(1, planDto(2)), EC.PLAN_NOT_FOUND);
    await expectBiz(service.createCoinOrder(1, planDto(999)), EC.PLAN_NOT_FOUND);
  });

  it('套餐配置异常（0 元 / 0 天 / 0 金币）→ 21009', async () => {
    const store = emptyStore();
    seed(store);
    store.vipPlans.push({ id: 9, name: '0 元', days: 30, priceCents: 0, sort: 9, status: 'ENABLED' });
    store.vipPlans.push({ id: 10, name: '0 天', days: 0, priceCents: 100, sort: 10, status: 'ENABLED' });
    store.coinPlans.push({ id: 9, name: '空档', coinAmount: 0, bonusCoin: 0, priceCents: 100, sort: 9, status: 'ENABLED' });
    const service = makeService(store);
    await expectBiz(service.createVipOrder(1, planDto(9)), EC.ORDER_AMOUNT_INVALID);
    await expectBiz(service.createVipOrder(1, planDto(10)), EC.ORDER_AMOUNT_INVALID);
    await expectBiz(service.createCoinOrder(1, planDto(9)), EC.ORDER_AMOUNT_INVALID);
  });

  it('订单号撞车（P2002）→ 换号重试，最终只落一条', async () => {
    const store = emptyStore();
    seed(store);
    const db = makeFake(store);
    // 第一次强制撞车
    let first = true;
    const originalCreate = db.vipOrder.create;
    db.vipOrder.create = async (args: Parameters<typeof originalCreate>[0]) => {
      if (first) {
        first = false;
        throw p2002();
      }
      return originalCreate(args);
    };
    const service = new UserTradeService(db as unknown as PrismaService);

    const created = await service.createVipOrder(1, planDto(1));
    expect(created.orderNo).toBeTruthy();
    expect(store.vipOrders.size).toBe(1);
  });
});

// ══════════════════════════ mock 支付 / 发货 ══════════════════════════

describe('UserTradeService · mock-pay（VIP）', () => {
  it('首次支付：状态 PAID + 到期时间 = NOW + 天数 + 回写生效区间', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const { orderNo } = await service.createVipOrder(1, planDto(1));

    const before = Date.now();
    const res = await service.mockPay(1, orderNo);

    expect(res.status).toBe('PAID');
    const expire = res.vipExpireAt as Date;
    expect(expire.getTime()).toBeGreaterThanOrEqual(before + 30 * 86_400_000 - 5_000);
    const row = store.vipOrders.get(orderNo)!;
    expect(row.status).toBe('PAID');
    expect(row.paidAt).not.toBeNull();
    expect(row.endAt?.getTime()).toBe(expire.getTime());
    expect(row.startAt).not.toBeNull();
  });

  it('⚠️ 连调两次只发货一次，且**第二次是幂等成功返回**（不是 21007）', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const { orderNo } = await service.createVipOrder(1, planDto(1));

    const first = await service.mockPay(1, orderNo);
    const afterFirst = store.users.get(1)!.vipExpireAt!.getTime();
    const second = await service.mockPay(1, orderNo);

    expect(second.status).toBe('PAID');
    expect(second.vipExpireAt!.getTime()).toBe(first.vipExpireAt!.getTime());
    // 到期时间**没有被第二次叠加**
    expect(store.users.get(1)!.vipExpireAt!.getTime()).toBe(afterFirst);
  });

  it('⚠️ 并发 5 次 mock-pay → 只延长一次', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const { orderNo } = await service.createVipOrder(1, planDto(1));

    const results = await Promise.all(
      Array.from({ length: 5 }, () => service.mockPay(1, orderNo)),
    );

    expect(results.every((r) => r.status === 'PAID')).toBe(true);
    const base = store.users.get(1)!.vipExpireAt!;
    const expected = 30 * 86_400_000;
    // 只叠加了一次（允许毫秒级抖动）
    expect(Math.abs(base.getTime() - (Date.now() + expected))).toBeLessThan(10_000);
  });

  it('⚠️ 续费是**叠加**：剩 10 天的会员再买 30 天 → 40 天后，不是 30 天后', async () => {
    const store = emptyStore();
    seed(store);
    const now = Date.now();
    store.users.get(1)!.vipExpireAt = new Date(now + 10 * 86_400_000);
    const service = makeService(store);
    const { orderNo } = await service.createVipOrder(1, planDto(1));

    const res = await service.mockPay(1, orderNo);

    const expected = now + 40 * 86_400_000;
    expect(Math.abs((res.vipExpireAt as Date).getTime() - expected)).toBeLessThan(10_000);
  });

  it('⚠️ 并发两笔续费订单（同一用户）→ 到期 = 原到期 + 60 天（不丢天数）', async () => {
    const store = emptyStore();
    seed(store);
    const now = Date.now();
    store.users.get(1)!.vipExpireAt = new Date(now + 10 * 86_400_000);
    const service = makeService(store);
    const o1 = await service.createVipOrder(1, planDto(1));
    const o2 = await service.createVipOrder(1, planDto(1));

    await Promise.all([service.mockPay(1, o1.orderNo), service.mockPay(1, o2.orderNo)]);

    const expected = now + 70 * 86_400_000;
    expect(
      Math.abs(store.users.get(1)!.vipExpireAt!.getTime() - expected),
    ).toBeLessThan(10_000);
  });

  it('⚠️ 发货中途抛异常 → 整单回滚（状态仍 CREATED、会员未变），再次调用能正常发货', async () => {
    const store = emptyStore();
    seed(store);
    const broken = makeService(store, { failOnVipSql: true });
    const { orderNo } = await broken.createVipOrder(1, planDto(1));

    await expect(broken.mockPay(1, orderNo)).rejects.toThrow('人为注入');
    // 关键：状态推进也一起回滚了（否则这单永远补发不了）
    expect(store.vipOrders.get(orderNo)!.status).toBe('CREATED');
    expect(store.users.get(1)!.vipExpireAt).toBeNull();

    // 恢复后重试 → 走完整流程
    const healthy = makeService(store);
    const res = await healthy.mockPay(1, orderNo);
    expect(res.status).toBe('PAID');
    expect(store.vipOrders.get(orderNo)!.status).toBe('PAID');
  });

  it('别人的订单号 → 21006；不存在的订单号 → 21006', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const { orderNo } = await service.createVipOrder(1, planDto(1));

    await expectBiz(service.mockPay(2, orderNo), EC.ORDER_NOT_FOUND_OR_FORBIDDEN);
    await expectBiz(service.mockPay(1, 'V202601010000001234'), EC.ORDER_NOT_FOUND_OR_FORBIDDEN);
    await expectBiz(service.mockPay(1, 'X202601010000001234'), EC.ORDER_NOT_FOUND_OR_FORBIDDEN);
  });

  it('已取消的订单 → 21007（真正的非法状态迁移）', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const { orderNo } = await service.createVipOrder(1, planDto(1));
    store.vipOrders.get(orderNo)!.status = 'CANCELLED';

    await expectBiz(service.mockPay(1, orderNo), EC.ORDER_STATE_FORBIDS);
  });
});

describe('UserTradeService · mock-pay（金币）', () => {
  it('首次支付：余额增加 + 写 RECHARGE 流水（balanceAfter 对得上）', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const { orderNo } = await service.createCoinOrder(1, planDto(2));

    const res = await service.mockPay(1, orderNo);

    expect(res.status).toBe('PAID');
    expect(store.accounts.get(1)!.balance).toBe(600 + 1200);
    expect(store.accounts.get(1)!.totalRecharged).toBe(600 + 1200);
    expect(store.ledger).toHaveLength(1);
    expect(store.ledger[0]).toMatchObject({
      userId: 1,
      change: 1200,
      balanceAfter: 1800,
      type: 'RECHARGE',
      // 契约 §八定案：RECHARGE 关联的是**订单主键**（refId 是 Int，装不下 orderNo）
      refType: 'coin_order',
      refId: store.coinOrders.get(orderNo)!.id,
    });
  });

  it('⚠️ 连调两次只加一次钱、只写一条流水', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const { orderNo } = await service.createCoinOrder(1, planDto(1));

    await service.mockPay(1, orderNo);
    await service.mockPay(1, orderNo);

    expect(store.accounts.get(1)!.balance).toBe(1200);
    expect(store.ledger).toHaveLength(1);
  });

  it('⚠️ 流水写入失败 → 余额与订单状态都回滚', async () => {
    const store = emptyStore();
    seed(store);
    const broken = makeService(store, { failOnLedgerCreate: true });
    const { orderNo } = await broken.createCoinOrder(1, planDto(1));

    await expect(broken.mockPay(1, orderNo)).rejects.toThrow('人为注入');

    expect(store.accounts.get(1)!.balance).toBe(600);
    expect(store.vipOrders.size + store.coinOrders.size).toBe(1);
    expect(store.coinOrders.get(orderNo)!.status).toBe('CREATED');
    expect(store.ledger).toHaveLength(0);
  });
});

// ══════════════════════════ 解锁 ══════════════════════════

describe('UserTradeService · unlock', () => {
  it('正常解锁：扣服务端定价 + 写流水 + 写解锁记录', async () => {
    const store = emptyStore();
    seed(store);
    const res = await makeService(store).unlock(1, unlockDto(11));

    expect(res).toEqual({ unlocked: true, coinCost: 8, balance: 592 });
    expect(store.accounts.get(1)!.totalConsumed).toBe(8);
    expect(store.ledger[0]).toMatchObject({
      change: -8,
      balanceAfter: 592,
      type: 'UNLOCK',
      refType: 'episode',
      refId: 11,
    });
    expect(store.unlocks.get('1:11')).toMatchObject({ dramaId: 4485, coinCost: 8 });
  });

  it('⚠️ 免费集 → 21003（不扣钱）', async () => {
    const store = emptyStore();
    seed(store);
    await expectBiz(makeService(store).unlock(1, unlockDto(12)), EC.UNLOCK_FREE_EPISODE);
    expect(store.accounts.get(1)!.balance).toBe(600);
  });

  it('⚠️ 会员解锁付费集 → 21004（不扣钱）', async () => {
    const store = emptyStore();
    seed(store);
    store.users.get(1)!.vipExpireAt = new Date(Date.now() + 86_400_000);
    await expectBiz(makeService(store).unlock(1, unlockDto(11)), EC.UNLOCK_BY_VIP);
    expect(store.accounts.get(1)!.balance).toBe(600);
  });

  it('⚠️ 已解锁过 → **幂等返回** coinCost:0，不重复扣费', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await service.unlock(1, unlockDto(11));
    const again = await service.unlock(1, unlockDto(11));

    expect(again).toEqual({ unlocked: true, coinCost: 0, balance: 592 });
    expect(store.accounts.get(1)!.balance).toBe(592);
    expect(store.ledger).toHaveLength(1);
  });

  it('⚠️ 会员按折后价扣费：15 金币 × 9 折 = 13（13.5 截断）', async () => {
    const store = emptyStore();
    seed(store);
    store.users.get(1)!.vipExpireAt = new Date(Date.now() + 86_400_000);
    store.accounts.get(1)!.balance = 100;
    store.episodes.get(11)!.drama.episodePriceCoin = 15;
    store.episodes.get(11)!.drama.vipDiscount = 9;

    const res = await makeService(store).unlock(1, unlockDto(11));

    expect(res).toEqual({ unlocked: true, coinCost: 13, balance: 87 });
    // 折后价是**快照**写进解锁记录与流水（会员产生 unlock 的唯一合法路径）
    expect(store.unlocks.get('1:11')).toMatchObject({ dramaId: 4485, coinCost: 13 });
    expect(store.ledger[0]).toMatchObject({ change: -13, balanceAfter: 87, type: 'UNLOCK' });
  });

  it('⚠️ 会员 + 0 折 → 21004，一分钱不扣、不写解锁记录', async () => {
    const store = emptyStore();
    seed(store);
    store.users.get(1)!.vipExpireAt = new Date(Date.now() + 86_400_000);
    store.accounts.get(1)!.balance = 100;
    store.episodes.get(11)!.drama.episodePriceCoin = 15;
    store.episodes.get(11)!.drama.vipDiscount = 0;

    await expectBiz(makeService(store).unlock(1, unlockDto(11)), EC.UNLOCK_BY_VIP);

    expect(store.accounts.get(1)!.balance).toBe(100);
    expect(store.unlocks.size).toBe(0);
  });

  it('⚠️ 会员 + 折后不足 1 金币（8 × 1 折 = 0）→ 21004（等同于免费）', async () => {
    const store = emptyStore();
    seed(store);
    store.users.get(1)!.vipExpireAt = new Date(Date.now() + 86_400_000);
    store.episodes.get(11)!.drama.vipDiscount = 1;

    await expectBiz(makeService(store).unlock(1, unlockDto(11)), EC.UNLOCK_BY_VIP);

    expect(store.accounts.get(1)!.balance).toBe(600);
    expect(store.unlocks.size).toBe(0);
  });

  it('⚠️ 有效会员 + VIP 免费窗口内（epNo ≤ vipFreeEpisodeCount）→ 21004，不扣费、不写解锁', async () => {
    // 10 折 = 会员无折扣：只有「VIP 免费窗口」能解释放行（证明不是旧的 0 折分支）
    const store = emptyStore();
    seed(store);
    store.users.get(1)!.vipExpireAt = new Date(Date.now() + 86_400_000);
    store.episodes.get(11)!.drama.vipDiscount = 10;
    store.episodes.get(11)!.drama.vipFreeEpisodeCount = 4;

    await expectBiz(makeService(store).unlock(1, unlockDto(11)), EC.UNLOCK_BY_VIP);

    // 三档定价的铁律：窗口内**只读不写**（VIP 到期立即失效，不能靠解锁记录白送）
    expect(store.accounts.get(1)!.balance).toBe(600);
    expect(store.unlocks.size).toBe(0);
    expect(store.ledger).toHaveLength(0);
  });

  it('⚠️ 窗口上限边界：epNo == vipFreeEpisodeCount → 仍不扣费', async () => {
    const store = emptyStore();
    seed(store);
    store.users.get(1)!.vipExpireAt = new Date(Date.now() + 86_400_000);
    store.episodes.get(11)!.epNo = 4;
    store.episodes.get(11)!.drama.vipDiscount = 10;
    store.episodes.get(11)!.drama.vipFreeEpisodeCount = 4;

    await expectBiz(makeService(store).unlock(1, unlockDto(11)), EC.UNLOCK_BY_VIP);
    expect(store.accounts.get(1)!.balance).toBe(600);
  });

  it('⚠️ 窗口外（epNo > vipFreeEpisodeCount）→ 会员按折后价正常扣费', async () => {
    const store = emptyStore();
    seed(store);
    store.users.get(1)!.vipExpireAt = new Date(Date.now() + 86_400_000);
    store.accounts.get(1)!.balance = 100;
    store.episodes.get(11)!.epNo = 5;
    store.episodes.get(11)!.drama.episodePriceCoin = 15;
    store.episodes.get(11)!.drama.vipDiscount = 9;
    store.episodes.get(11)!.drama.vipFreeEpisodeCount = 4;

    const res = await makeService(store).unlock(1, unlockDto(11));

    // floor(15 × 9 / 10) = 13；窗口外没有白看的余地
    expect(res).toEqual({ unlocked: true, coinCost: 13, balance: 87 });
    expect(store.unlocks.size).toBe(1);
  });

  it('⚠️ 非会员不受窗口影响：窗口只对有效 VIP 生效', async () => {
    const store = emptyStore();
    seed(store);
    store.episodes.get(11)!.drama.vipDiscount = 10;
    store.episodes.get(11)!.drama.vipFreeEpisodeCount = 4;

    const res = await makeService(store).unlock(1, unlockDto(11));

    expect(res).toEqual({ unlocked: true, coinCost: 8, balance: 592 });
  });

  it('⚠️ 会员买过的集再调 unlock → 幂等返回（不再 21004）', async () => {
    const store = emptyStore();
    seed(store);
    store.users.get(1)!.vipExpireAt = new Date(Date.now() + 86_400_000);
    store.accounts.get(1)!.balance = 87;
    store.episodes.get(11)!.drama.episodePriceCoin = 15;
    store.episodes.get(11)!.drama.vipDiscount = 9;
    store.unlocks.set('1:11', { userId: 1, dramaId: 4485, episodeId: 11, coinCost: 13 });

    const res = await makeService(store).unlock(1, unlockDto(11));

    expect(res).toEqual({ unlocked: true, coinCost: 0, balance: 87 });
    expect(store.accounts.get(1)!.balance).toBe(87);
  });

  it('⚠️ 余额不足 → 21001，且**余额一分不变**（原子性）', async () => {
    const store = emptyStore();
    seed(store);
    store.accounts.get(1)!.balance = 5;
    await expectBiz(makeService(store).unlock(1, unlockDto(11)), EC.COIN_INSUFFICIENT);

    expect(store.accounts.get(1)!.balance).toBe(5);
    expect(store.accounts.get(1)!.totalConsumed).toBe(0);
    expect(store.ledger).toHaveLength(0);
    expect(store.unlocks.size).toBe(0);
  });

  it('⚠️ 并发 5 次解锁同一集 → 只扣一次钱、只有一条流水', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => service.unlock(1, unlockDto(11))),
    );

    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');
    expect(ok.length).toBe(1);
    expect(failed.length).toBe(4);
    // 失败的都被翻成 21002（唯一索引兜底），不是 500
    for (const f of failed) {
      expect((f as PromiseRejectedResult).reason).toBeInstanceOf(BizException);
      expect(((f as PromiseRejectedResult).reason as BizException).code).toBe(
        EC.UNLOCK_ALREADY,
      );
    }
    expect(store.accounts.get(1)!.balance).toBe(592);
    expect(store.accounts.get(1)!.totalConsumed).toBe(8);
    expect(store.ledger).toHaveLength(1);
    expect(store.unlocks.size).toBe(1);
  });

  it('⚠️ 价格只认服务端：请求体里塞 price=0 也按 episodePriceCoin 扣', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    // DTO 里根本没有 price 字段；这里强行塞进去，服务端必须无视
    const res = await service.unlock(1, { episodeId: 11, price: 0 } as unknown as UnlockEpisodeDto);
    expect(res.coinCost).toBe(8);
    expect(store.accounts.get(1)!.balance).toBe(592);
  });

  it('0 价付费集（配置异常）→ 21009，不产生"零成本解锁"', async () => {
    const store = emptyStore();
    seed(store);
    store.episodes.get(11)!.drama.episodePriceCoin = 0;
    await expectBiz(makeService(store).unlock(1, unlockDto(11)), EC.ORDER_AMOUNT_INVALID);
    expect(store.unlocks.size).toBe(0);
  });

  it('⚠️ 剧集下架 / 未过审 / 切片未就绪 / 剧级下架 → 21005（全部不扣钱）', async () => {
    for (const patch of [
      { shelfStatus: 'OFFLINE' as const },
      { auditStatus: 'PENDING' as const },
      { mediaStatus: 'PENDING' as const },
      { drama: { shelfStatus: 'OFFLINE' as const, auditStatus: 'APPROVED' as const, episodePriceCoin: 8, vipDiscount: 0, vipFreeEpisodeCount: 0 } },
      { drama: { shelfStatus: 'ONLINE' as const, auditStatus: 'PENDING' as const, episodePriceCoin: 8, vipDiscount: 0, vipFreeEpisodeCount: 0 } },
    ]) {
      const store = emptyStore();
      seed(store);
      Object.assign(store.episodes.get(11)!, patch);
      await expectBiz(makeService(store).unlock(1, unlockDto(11)), EC.TRADE_TARGET_UNAVAILABLE);
      expect(store.accounts.get(1)!.balance, JSON.stringify(patch)).toBe(600);
      expect(store.unlocks.size).toBe(0);
    }
  });

  it('剧集不存在 → 21005', async () => {
    const store = emptyStore();
    seed(store);
    await expectBiz(makeService(store).unlock(1, unlockDto(999)), EC.TRADE_TARGET_UNAVAILABLE);
  });
});

// ══════════════════════════ 列表 / 钱包 ══════════════════════════

describe('UserTradeService · 订单列表', () => {
  it('type=VIP 只返回 VIP 订单，专属字段齐全、金币字段显式 null', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await service.createVipOrder(1, planDto(1));
    await service.createCoinOrder(1, planDto(1));

    const page = await service.listOrders(1, ordersQuery({ type: OrderType.VIP }));

    expect(page.total).toBe(1);
    expect(page.list).toHaveLength(1);
    expect(page.list[0]).toMatchObject({
      orderType: 'VIP',
      planName: '会员月卡',
      days: 30,
      coinAmount: null,
      startAt: null,
      endAt: null,
    });
    expect(page.list[0].orderNo.startsWith('V')).toBe(true);
    expect(page).toHaveProperty('page');
    expect(page).toHaveProperty('pageSize');
  });

  it('缺省 type → 两类混排，total 为两者之和，金币订单的 VIP 字段显式 null', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await service.createVipOrder(1, planDto(1));
    await service.createCoinOrder(1, planDto(1));
    await service.createCoinOrder(1, planDto(2));

    const page = await service.listOrders(1, ordersQuery());

    expect(page.total).toBe(3);
    expect(page.list).toHaveLength(3);
    const coinRows = page.list.filter((r) => r.orderType === 'COIN');
    expect(coinRows).toHaveLength(2);
    expect(coinRows[0]).toMatchObject({ days: null, startAt: null, endAt: null });
    expect(coinRows[0].coinAmount).not.toBeNull();
  });

  it('分页切片：pageSize=1 时只回 1 条，total 仍是全量', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await service.createVipOrder(1, planDto(1));
    await service.createCoinOrder(1, planDto(1));

    const page = await service.listOrders(1, ordersQuery({ page: 1, pageSize: 1 }));
    expect(page.list).toHaveLength(1);
    expect(page.total).toBe(2);
  });
});

describe('UserTradeService · 钱包', () => {
  it('余额 / 流水：字段与契约一致，**不含 userId**', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    await service.unlock(1, unlockDto(11));

    const account = await service.getCoinAccount(1);
    expect(account).toEqual({ balance: 592, totalRecharged: 600, totalConsumed: 8 });

    const page = await service.listCoinLedger(1, ledgerQuery());
    expect(page.total).toBe(1);
    expect(page.list[0]).toMatchObject({
      change: -8,
      balanceAfter: 592,
      type: 'UNLOCK',
      refType: 'episode',
      refId: 11,
      remark: null,
    });
    expect(Object.keys(page.list[0])).not.toContain('userId');
  });

  it('流水按 type 过滤', async () => {
    const store = emptyStore();
    seed(store);
    const service = makeService(store);
    const { orderNo } = await service.createCoinOrder(1, planDto(1));
    await service.mockPay(1, orderNo); // RECHARGE
    await service.unlock(1, unlockDto(11)); // UNLOCK

    const only = await service.listCoinLedger(1, ledgerQuery({ type: CoinLedgerType.UNLOCK }));
    expect(only.total).toBe(1);
    expect(only.list[0].type).toBe('UNLOCK');
  });

  it('账户行缺失（数据异常）→ 按零余额如实返回，不静默造行', async () => {
    const store = emptyStore();
    seed(store);
    store.accounts.delete(1);
    const account = await makeService(store).getCoinAccount(1);
    expect(account).toEqual({ balance: 0, totalRecharged: 0, totalConsumed: 0 });
    expect(store.accounts.has(1)).toBe(false);
  });
});
