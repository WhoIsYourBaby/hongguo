import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ensureAnchorAdmin, randomPassword } from './support/fixtures.js';

/**
 * c07-trade（`S2-1`）e2e —— 契约 `docs/c07-trade.md` **第七节 16 条验收清单**的机器化版本。
 *
 * ⚠️ **本文件连真实远程 MySQL / 真实服务**，由 Lead 串行执行（不在 `npm run test` 里）。
 *
 * ## ⚠️ 完全自包含：不依赖任何预置账号、仓库外口令、S0-6 fixture
 *
 * | 依赖 | 怎么来的 |
 * |---|---|
 * | 用户（4 个） | **自己调注册接口建**（`trade_e2e_*`），口令是本文件内的测试口令 |
 * | 「VIP 有效 / 已过期」 | **自己造**：把自建用户的 `vipExpireAt` 置成未来/过去 |
 * | 「已解锁过」 | 用例内真解锁一次（或删掉解锁记录制造"未解锁"起点） |
 * | 剧 + 集（免费 / 付费） | **自己建**：临时剧（`ONLINE + APPROVED + episodePriceCoin=38`）+ 免费集 + 付费集 |
 * | 剧被下架 | 用例内再自建一部 `OFFLINE` 的临时剧 |
 * | VIP 套餐 / 金币档位 | 读 `vip_plan` / `coin_plan` 的**启用项**（seed 数据，只做 `length > 0` 的软断言） |
 *
 * > ⚠️ 早期版本用 `paid_test_b` / `paid_test_c`（S0-6 造的数据）验「VIP」「已解锁」，
 * >    却**误用了自建用户的口令**去登录它们 → `20002`，整个文件 25 条全 skipped。
 * >    现在**一个预置账号都不碰**，也不再依赖任何仓库外口令。
 * >    （真实生产 fixture 4485/7279/7280 的覆盖在 `test/play.e2e-spec.ts`。）
 *
 * ## 数据清理
 * 四个自建用户 + 临时剧（含集）在 `afterAll` 按外键顺序删净；**不写任何既有数据**。
 *
 * ## 三条硬验收（09 的 S2-1 原话）对应的用例
 * 1. `mock-pay` 连点两次 / 并发 10 次只发货一次 → 「金币充值」「VIP 下单与发货」
 * 2. 余额不足 → `21001` 且余额/流水/解锁记录全不变 → 「金币解锁单集」第一条
 * 3. VIP 续费在**原到期时间**上叠加（含并发两笔不丢天数）→ 「VIP 下单与发货」
 * 4. `unlock` 后 c05 老闸门立刻放行 → 「真解锁 + 与 c05 的衔接」
 *
 * > ⚠️ 验收清单里「人为让 `extendVip` 抛异常 → 回滚」两条（`:452`/`:453`）**不在这里测**：
 * > HTTP 层无法注入故障，而为此在生产代码里留测试钩子是不可接受的。
 * > 它们由 `src/modules/user/trade/trade.service.spec.ts` 的**模拟事务**覆盖
 * > （事务回调抛错 → 内存库整体还原 → 断言订单仍 `CREATED`、余额未变）。
 */
describe('UserTrade (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const TRADE = '/api/user/trade';
  const AUTH = '/api/user/auth';
  const suffix = Date.now().toString(36);

  /** ⚠️ 只用于**本文件自建**的用户；不用于任何预置账号、也不从仓库外读 */
  const password = randomPassword();

  /** 临时剧的单集定价（付费集用它，验「价格只信服务端」） */
  const PRICE_COIN = 38;

  // ── 自建用户（各负责一类场景，互不干扰）──
  /** VIP 链路：会被置成会员 */
  let vipId = 0;
  let vipToken = '';
  /** 零余额：验 21001 / 21003 */
  let poorId = 0;
  let poorToken = '';
  /** 花钱链路：充值 + 真解锁 + c05 衔接 */
  let payId = 0;
  let payToken = '';
  /** 只用于「会员解锁付费集 → 21004」，避免与 VIP 那条用例互相污染 */
  let vipOnlyId = 0;
  let vipOnlyToken = '';

  /** 「会员折扣」describe 自建的用户 id，**先登记后清理**（`afterAll` 按外键顺序删净） */
  const tempUserIds: number[] = [];

  // ── 自建剧 / 集 ──
  let freeEpisodeId = 0;
  let paidEpisodeId = 0;
  /** 临时剧（本文件的剧 + 「剧被下架」用例那部），跑完删净 */
  const tempDramaIds: number[] = [];
  const tempEpisodeIds: number[] = [];

  // ────────────────────────── 通用请求封装 ──────────────────────────

  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  /** 发一个 JSON 请求并断言 HTTP 200（业务失败也是 200） */
  async function api(
    method: 'get' | 'post',
    path: string,
    opts: { token?: string; body?: unknown } = {},
  ) {
    const req = request(app.getHttpServer())[method](path);
    if (opts.token) req.set(auth(opts.token));
    if (opts.body !== undefined) req.send(opts.body as object);
    const res = await req;
    expect(
      res.status,
      `${method.toUpperCase()} ${path} → HTTP ${res.status}`,
    ).toBe(200);
    return res.body as { code: number; message: string; data: unknown };
  }

  const trade = (
    method: 'get' | 'post',
    path: string,
    opts: { token?: string; body?: unknown } = {},
  ) => api(method, `${TRADE}${path}`, opts);

  async function balanceOf(userId: number): Promise<number> {
    const row = await prisma.coinAccount.findUniqueOrThrow({
      where: { userId },
      select: { balance: true },
    });
    return row.balance;
  }

  async function vipExpireOf(userId: number): Promise<Date | null> {
    const row = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { vipExpireAt: true },
    });
    return row.vipExpireAt;
  }

  async function setVip(userId: number, at: Date | null): Promise<void> {
    await prisma.user.update({
      where: { id: userId },
      data: { vipExpireAt: at },
    });
  }

  /** 注册一个自建用户（注册接口会在同一事务里建好 `coin_account`，余额 0） */
  async function register(tag: string): Promise<{ id: number; token: string }> {
    const username = `trade_e2e_${tag}_${suffix}`;
    const res = await api('post', `${AUTH}/register`, {
      body: { username, password },
    });
    expect(res.code, `注册 ${username} 失败：${JSON.stringify(res)}`).toBe(0);
    const data = res.data as { token: string; user: { id: number } };
    return { id: data.user.id, token: data.token };
  }

  async function firstVipPlan(): Promise<{
    id: number;
    name: string;
    days: number;
    priceCents: number;
  }> {
    const res = await trade('get', '/vip-plans', { token: vipToken });
    expect(res.code).toBe(0);
    const plans = res.data as Array<{
      id: number;
      name: string;
      days: number;
      priceCents: number;
    }>;
    expect(plans.length, '现网至少要有 1 个启用的 VIP 套餐').toBeGreaterThan(0);
    return plans[0];
  }

  async function firstCoinPlan(): Promise<{
    id: number;
    coinAmount: number;
    bonusCoin: number;
  }> {
    const res = await trade('get', '/coin-plans', { token: payToken });
    expect(res.code).toBe(0);
    const plans = res.data as Array<{
      id: number;
      coinAmount: number;
      bonusCoin: number;
    }>;
    expect(plans.length, '现网至少要有 1 个启用的金币档位').toBeGreaterThan(0);
    return plans[0];
  }

  /** 给 `pay` 用户充值一档，返回**到账金币数** */
  async function recharge(): Promise<number> {
    const plan = await firstCoinPlan();
    const created = await trade('post', '/coin-orders', {
      token: payToken,
      body: { planId: plan.id },
    });
    expect(created.code).toBe(0);
    const orderNo = (created.data as { orderNo: string }).orderNo;
    const paid = await trade('post', `/orders/${orderNo}/mock-pay`, {
      token: payToken,
    });
    expect(paid.code).toBe(0);
    return plan.coinAmount + plan.bonusCoin;
  }

  /** 把 `pay` 用户的余额充到 ≥ 目标值，返回充值后的余额 */
  async function rechargeUntil(target: number): Promise<number> {
    let balance = await balanceOf(payId);
    while (balance < target) {
      balance += await recharge();
    }
    return balance;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);

    prisma = app.get(PrismaService);

    // ── ① 自建剧 + 免费集 + 付费集（不依赖 S0-6 的 4485/7279/7280）──
    const creator = await ensureAnchorAdmin(prisma);
    const drama = await prisma.drama.create({
      data: {
        title: `c07 e2e 临时剧 ${suffix}`,
        cover: '',
        creatorId: creator.id,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        episodePriceCoin: PRICE_COIN,
        freeEpisodeCount: 1,
      },
      select: { id: true },
    });
    tempDramaIds.push(drama.id);

    const freeEpisode = await prisma.dramaEpisode.create({
      data: {
        dramaId: drama.id,
        epNo: 1,
        durationMs: 1000,
        videoUrl: `hls/${drama.id}/1/index.m3u8`,
        mediaStatus: 'READY',
        isFree: true,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      },
      select: { id: true },
    });
    freeEpisodeId = freeEpisode.id;
    tempEpisodeIds.push(freeEpisode.id);

    const paidEpisode = await prisma.dramaEpisode.create({
      data: {
        dramaId: drama.id,
        epNo: 2,
        durationMs: 1000,
        videoUrl: `hls/${drama.id}/2/index.m3u8`,
        mediaStatus: 'READY',
        isFree: false,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      },
      select: { id: true },
    });
    paidEpisodeId = paidEpisode.id;
    tempEpisodeIds.push(paidEpisode.id);

    // ── ② 自建 4 个用户 ──
    const vip = await register('vip');
    vipId = vip.id;
    vipToken = vip.token;
    const poor = await register('poor');
    poorId = poor.id;
    poorToken = poor.token;
    const pay = await register('pay');
    payId = pay.id;
    payToken = pay.token;
    const vipOnly = await register('viponly');
    vipOnlyId = vipOnly.id;
    vipOnlyToken = vipOnly.token;

    expect(await balanceOf(poorId), '新注册用户余额应为 0').toBe(0);
    expect(await vipExpireOf(vipId), '新注册用户不是会员').toBeNull();
  });

  afterAll(async () => {
    // ⚠️ 顺序遵循外键方向（引用方先删）
    //    `tempUserIds` 是后面「会员折扣」describe 自建的用户，同样登记在此清理
    for (const id of [vipId, poorId, payId, vipOnlyId, ...tempUserIds]) {
      if (id <= 0) continue;
      await prisma.coinLedger.deleteMany({ where: { userId: id } });
      await prisma.episodeUnlock.deleteMany({ where: { userId: id } });
      await prisma.vipOrder.deleteMany({ where: { userId: id } });
      await prisma.coinOrder.deleteMany({ where: { userId: id } });
      await prisma.coinAccount.deleteMany({ where: { userId: id } });
      await prisma.user.deleteMany({ where: { id } });
    }
    // 临时剧：先删集（含别人可能留下的解锁记录）再删剧
    if (tempEpisodeIds.length > 0) {
      await prisma.episodeUnlock.deleteMany({
        where: { episodeId: { in: tempEpisodeIds } },
      });
      await prisma.dramaEpisode.deleteMany({
        where: { id: { in: tempEpisodeIds } },
      });
    }
    if (tempDramaIds.length > 0) {
      await prisma.drama.deleteMany({ where: { id: { in: tempDramaIds } } });
    }
  });

  // ══════════════════════════ 商品 ══════════════════════════

  describe('商品列表', () => {
    it('VIP 套餐：只返回启用项，字段只有 id/name/days/priceCents', async () => {
      const res = await trade('get', '/vip-plans', { token: vipToken });
      expect(res.code).toBe(0);
      const plans = res.data as Array<Record<string, unknown>>;
      expect(plans.length).toBeGreaterThan(0);
      expect(Object.keys(plans[0]).sort()).toEqual([
        'days',
        'id',
        'name',
        'priceCents',
      ]);
      // 下架 / 异常配置的套餐不该出现
      expect(
        plans.every(
          (p) => (p.days as number) > 0 && (p.priceCents as number) > 0,
        ),
      ).toBe(true);
    });

    it('金币档位：含 bonusCoin', async () => {
      const res = await trade('get', '/coin-plans', { token: vipToken });
      expect(res.code).toBe(0);
      const plans = res.data as Array<Record<string, unknown>>;
      expect(plans.length).toBeGreaterThan(0);
      expect(Object.keys(plans[0]).sort()).toEqual([
        'bonusCoin',
        'coinAmount',
        'id',
        'name',
        'priceCents',
      ]);
    });

    it('未登录访问商品 → 20003（9 个接口全部需登录）', async () => {
      const res = await trade('get', '/vip-plans');
      expect(res.code).toBe(20003);
    });
  });

  // ══════════════════════════ 金币充值 ══════════════════════════

  describe('金币充值（下单 → mock-pay → 到账）', () => {
    it('创建订单：CREATED，余额**不变**', async () => {
      const before = await balanceOf(payId);
      const plan = await firstCoinPlan();

      const res = await trade('post', '/coin-orders', {
        token: payToken,
        body: { planId: plan.id },
      });

      expect(res.code).toBe(0);
      const data = res.data as Record<string, unknown>;
      expect(data.status).toBe('CREATED');
      expect(data.orderNo).toMatch(/^C\d{14}\d{4}$/);
      expect(data.amountCents).toBeGreaterThan(0);
      expect(await balanceOf(payId)).toBe(before);
    });

    it('⚠️ 充值成功：订单 PAID + 余额 +到账金币 + 一条 RECHARGE 流水（三者一致）', async () => {
      const before = await balanceOf(payId);
      const plan = await firstCoinPlan();
      const expected = plan.coinAmount + plan.bonusCoin;

      const created = await trade('post', '/coin-orders', {
        token: payToken,
        body: { planId: plan.id },
      });
      const orderNo = (created.data as { orderNo: string }).orderNo;

      const paid = await trade('post', `/orders/${orderNo}/mock-pay`, {
        token: payToken,
      });
      expect(paid.code).toBe(0);
      expect((paid.data as { status: string }).status).toBe('PAID');

      const after = await balanceOf(payId);
      expect(after).toBe(before + expected);

      const orderRow = await prisma.coinOrder.findUniqueOrThrow({
        where: { orderNo },
        select: { id: true, status: true, coinAmount: true },
      });
      expect(orderRow.status).toBe('PAID');
      expect(orderRow.coinAmount).toBe(expected);

      // 流水：RECHARGE + refType/refId（契约 §八定案：coin_order + 订单主键）
      const ledger = await prisma.coinLedger.findFirstOrThrow({
        where: { userId: payId, type: 'RECHARGE', change: expected },
        orderBy: { id: 'desc' },
        select: { balanceAfter: true, refType: true, refId: true },
      });
      expect(ledger.balanceAfter).toBe(after);
      expect(ledger.refType).toBe('coin_order');
      expect(ledger.refId).toBe(orderRow.id);

      // 接口侧形状
      const ledgerApi = await trade(
        'get',
        '/coin-ledger?type=RECHARGE&page=1&pageSize=100',
        {
          token: payToken,
        },
      );
      const rows = (ledgerApi.data as { list: Array<Record<string, unknown>> })
        .list;
      expect(rows.some((r) => r.change === expected)).toBe(true);
    });

    it('⚠️ 幂等：同一金币订单连点两次 mock-pay → 只加一次钱、只写一条流水', async () => {
      const before = await balanceOf(payId);
      const plan = await firstCoinPlan();
      const expected = plan.coinAmount + plan.bonusCoin;

      const created = await trade('post', '/coin-orders', {
        token: payToken,
        body: { planId: plan.id },
      });
      const orderNo = (created.data as { orderNo: string }).orderNo;

      const first = await trade('post', `/orders/${orderNo}/mock-pay`, {
        token: payToken,
      });
      const second = await trade('post', `/orders/${orderNo}/mock-pay`, {
        token: payToken,
      });

      expect(first.code).toBe(0);
      // ⚠️ 第二次是**幂等成功返回**，不是 21007
      expect(second.code, '第二次点支付不该报错').toBe(0);
      expect((second.data as { status: string }).status).toBe('PAID');

      expect(await balanceOf(payId)).toBe(before + expected);
    });

    it('⚠️ 并发 10 次 mock-pay 同一订单 → 只到账一次', async () => {
      const before = await balanceOf(payId);
      const plan = await firstCoinPlan();
      const expected = plan.coinAmount + plan.bonusCoin;

      const created = await trade('post', '/coin-orders', {
        token: payToken,
        body: { planId: plan.id },
      });
      const orderNo = (created.data as { orderNo: string }).orderNo;

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          trade('post', `/orders/${orderNo}/mock-pay`, { token: payToken }),
        ),
      );
      expect(results.every((r) => r.code === 0)).toBe(true);
      expect(await balanceOf(payId)).toBe(before + expected);
    });
  });

  // ══════════════════════════ VIP ══════════════════════════

  describe('VIP 下单与发货', () => {
    it('⚠️ 幂等：连点两次 mock-pay → VIP 只延长一次', async () => {
      const plan = await firstVipPlan();
      const created = await trade('post', '/vip-orders', {
        token: vipToken,
        body: { planId: plan.id },
      });
      expect(created.code).toBe(0);
      const orderNo = (created.data as { orderNo: string }).orderNo;

      const first = await trade('post', `/orders/${orderNo}/mock-pay`, {
        token: vipToken,
      });
      expect(first.code).toBe(0);
      const afterFirst = await vipExpireOf(vipId);

      const second = await trade('post', `/orders/${orderNo}/mock-pay`, {
        token: vipToken,
      });
      expect(second.code).toBe(0);
      expect((second.data as { status: string }).status).toBe('PAID');

      const afterSecond = await vipExpireOf(vipId);
      expect(afterSecond?.getTime()).toBe(afterFirst?.getTime());
    });

    it('⚠️ 并发 10 次 mock-pay 同一订单 → VIP 只延长一次', async () => {
      const plan = await firstVipPlan();
      const created = await trade('post', '/vip-orders', {
        token: vipToken,
        body: { planId: plan.id },
      });
      const orderNo = (created.data as { orderNo: string }).orderNo;

      const before = await vipExpireOf(vipId);
      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          trade('post', `/orders/${orderNo}/mock-pay`, { token: vipToken }),
        ),
      );
      expect(results.every((r) => r.code === 0)).toBe(true);

      const after = await vipExpireOf(vipId);
      expect(after).not.toBeNull();
      const baseMs = before == null ? Date.now() : before.getTime();
      const addedMs = (after as Date).getTime() - baseMs;
      const expected = plan.days * 86_400_000;
      expect(Math.abs(addedMs - expected), '只该叠加一次').toBeLessThan(10_000);
    });

    it('⚠️ 续费是**叠加**：把到期时间设成 10 天后，再买一次 → 到期 = 10 天 + 套餐天数', async () => {
      const plan = await firstVipPlan();
      const base = new Date(Date.now() + 10 * 86_400_000);
      await setVip(vipId, base);

      const created = await trade('post', '/vip-orders', {
        token: vipToken,
        body: { planId: plan.id },
      });
      const orderNo = (created.data as { orderNo: string }).orderNo;
      await trade('post', `/orders/${orderNo}/mock-pay`, { token: vipToken });

      const after = await vipExpireOf(vipId);
      const expected = base.getTime() + plan.days * 86_400_000;
      expect(
        Math.abs(after!.getTime() - expected),
        '老会员剩余天数不能被抹掉',
      ).toBeLessThan(10_000);

      // 订单里要记录本次生效区间（对账用）
      const orders = await trade(
        'get',
        '/orders?type=VIP&page=1&pageSize=100',
        {
          token: vipToken,
        },
      );
      const row = (
        orders.data as { list: Array<Record<string, unknown>> }
      ).list.find((o) => o.orderNo === orderNo) as Record<string, unknown>;
      expect(row.startAt).not.toBeNull();
      expect(row.endAt).not.toBeNull();
      expect(row.days).toBe(plan.days);
      expect(row.coinAmount).toBeNull();
    });

    it('⚠️ 并发两笔续费订单（同一用户）→ 到期 = 原到期 + 2×套餐天数（不丢天数）', async () => {
      const plan = await firstVipPlan();
      const base = new Date(Date.now() + 5 * 86_400_000);
      await setVip(vipId, base);

      const [o1, o2] = await Promise.all([
        trade('post', '/vip-orders', {
          token: vipToken,
          body: { planId: plan.id },
        }),
        trade('post', '/vip-orders', {
          token: vipToken,
          body: { planId: plan.id },
        }),
      ]);
      const no1 = (o1.data as { orderNo: string }).orderNo;
      const no2 = (o2.data as { orderNo: string }).orderNo;

      await Promise.all([
        trade('post', `/orders/${no1}/mock-pay`, { token: vipToken }),
        trade('post', `/orders/${no2}/mock-pay`, { token: vipToken }),
      ]);

      const after = await vipExpireOf(vipId);
      const expected = base.getTime() + 2 * plan.days * 86_400_000;
      expect(Math.abs(after!.getTime() - expected)).toBeLessThan(10_000);
    });

    it('别人的订单号 → 21006（订单只能由本人操作）', async () => {
      const plan = await firstVipPlan();
      const created = await trade('post', '/vip-orders', {
        token: vipToken,
        body: { planId: plan.id },
      });
      const orderNo = (created.data as { orderNo: string }).orderNo;

      const res = await trade('post', `/orders/${orderNo}/mock-pay`, {
        token: poorToken,
      });
      expect(res.code).toBe(21006);
    });

    it('不存在的订单号 → 21006', async () => {
      const res = await trade('post', '/orders/V202601010000009999/mock-pay', {
        token: vipToken,
      });
      expect(res.code).toBe(21006);
    });

    it('套餐不存在 / 已下架 → 21008', async () => {
      const res = await trade('post', '/vip-orders', {
        token: vipToken,
        body: { planId: 999_999_999 },
      });
      expect(res.code).toBe(21008);
    });
  });

  // ══════════════════════════ 解锁 ══════════════════════════

  describe('金币解锁单集', () => {
    // ⚠️ 上一组把 `vipId` 变成了**会员**，而会员解锁付费集按契约返回 `21004`
    //    （会员无需购买）—— 会把下面「真解锁」的用例全部打成红灯。
    //    所以进这组前先清掉会员资格：这是 spec 自身的顺序依赖，不是实现问题。
    beforeAll(async () => {
      await setVip(vipId, null);
    });

    it('⚠️ 余额不足 → 21001，且余额**一分不变**（原子性）', async () => {
      // 零余额用户 + 无解锁记录 → 必然走到扣款那一支、且必然不足
      expect(await balanceOf(poorId), '这个用户必须没有钱').toBe(0);
      expect(
        await prisma.episodeUnlock.count({ where: { userId: poorId } }),
      ).toBe(0);

      const res = await trade('post', '/unlock', {
        token: poorToken,
        body: { episodeId: paidEpisodeId },
      });

      expect(res.code).toBe(21001);
      const after = await prisma.coinAccount.findUniqueOrThrow({
        where: { userId: poorId },
        select: { balance: true, totalConsumed: true },
      });
      expect(after.balance, '余额不足时余额必须原样').toBe(0);
      expect(after.totalConsumed, '不能扣了钱没发货，也不能发货没扣钱').toBe(0);
      expect(await prisma.coinLedger.count({ where: { userId: poorId } })).toBe(
        0,
      );
      expect(
        await prisma.episodeUnlock.count({ where: { userId: poorId } }),
      ).toBe(0);
    });

    it('⚠️ 免费集 → 21003（不扣钱）', async () => {
      const res = await trade('post', '/unlock', {
        token: poorToken,
        body: { episodeId: freeEpisodeId },
      });
      expect(res.code).toBe(21003);
      expect(await balanceOf(poorId)).toBe(0);
    });

    it('⚠️ 会员解锁付费集 → 21004（不扣钱）', async () => {
      // 自造「会员」：专用用户 + 到期时间在未来（**不碰任何预置账号**）
      await setVip(vipOnlyId, new Date(Date.now() + 86_400_000));

      const res = await trade('post', '/unlock', {
        token: vipOnlyToken,
        body: { episodeId: paidEpisodeId },
      });

      expect(res.code).toBe(21004);
      expect(await balanceOf(vipOnlyId)).toBe(0);
      expect(
        await prisma.episodeUnlock.count({ where: { userId: vipOnlyId } }),
      ).toBe(0);
    });

    it('⚠️ 剧被下架（剧级 OFFLINE）→ 21005，且余额不变', async () => {
      const creator = await ensureAnchorAdmin(prisma);
      const drama = await prisma.drama.create({
        data: {
          title: `c07 e2e 下架剧 ${suffix}`,
          cover: '',
          creatorId: creator.id,
          auditStatus: 'PENDING',
          shelfStatus: 'OFFLINE',
          episodePriceCoin: PRICE_COIN,
        },
        select: { id: true },
      });
      tempDramaIds.push(drama.id);
      const episode = await prisma.dramaEpisode.create({
        data: {
          dramaId: drama.id,
          epNo: 1,
          durationMs: 1000,
          videoUrl: `hls/${drama.id}/1/index.m3u8`,
          mediaStatus: 'READY',
          isFree: false,
          auditStatus: 'APPROVED',
          shelfStatus: 'ONLINE',
        },
        select: { id: true },
      });
      tempEpisodeIds.push(episode.id);

      const before = await balanceOf(payId);
      const res = await trade('post', '/unlock', {
        token: payToken,
        body: { episodeId: episode.id },
      });
      expect(res.code).toBe(21005);
      expect(await balanceOf(payId)).toBe(before);
    });

    it('⚠️ 真解锁：扣服务端定价 + 流水 balanceAfter 一致；随后 c05 立刻放行', async () => {
      // 起点：本用户未解锁该集（自建数据，直接删记录即可保证幂等起点）
      await prisma.episodeUnlock.deleteMany({
        where: { userId: payId, episodeId: paidEpisodeId },
      });

      const balance = await rechargeUntil(PRICE_COIN);
      const before = await balanceOf(payId);
      expect(before).toBe(balance);

      // ⚠️ 篡改价格：请求体里塞 price/coinCost/amountCents，服务端必须无视
      const res = await trade('post', '/unlock', {
        token: payToken,
        body: {
          episodeId: paidEpisodeId,
          price: 0,
          coinCost: 0,
          amountCents: 0,
        },
      });
      expect(res.code).toBe(0);
      const data = res.data as {
        unlocked: boolean;
        coinCost: number;
        balance: number;
      };
      expect(data.unlocked).toBe(true);
      expect(data.coinCost, '价格只认服务端的 episodePriceCoin').toBe(
        PRICE_COIN,
      );
      expect(data.balance).toBe(before - PRICE_COIN);
      expect(await balanceOf(payId)).toBe(before - PRICE_COIN);

      // 流水：UNLOCK + refType=episode + balanceAfter 对得上
      const unlockLedger = await prisma.coinLedger.findFirstOrThrow({
        where: { userId: payId, type: 'UNLOCK' },
        select: {
          change: true,
          balanceAfter: true,
          refType: true,
          refId: true,
        },
      });
      expect(unlockLedger).toMatchObject({
        change: -PRICE_COIN,
        balanceAfter: before - PRICE_COIN,
        refType: 'episode',
        refId: paidEpisodeId,
      });

      // 接口侧不返回 userId
      const ledgerApi = await trade(
        'get',
        '/coin-ledger?type=UNLOCK&page=1&pageSize=20',
        {
          token: payToken,
        },
      );
      const row = (ledgerApi.data as { list: Array<Record<string, unknown>> })
        .list[0];
      expect(Object.keys(row)).not.toContain('userId');

      // ⚠️ 与 c05 的衔接：闸门立刻放行
      const credential = await api(
        'get',
        `/api/user/play/episodes/${paidEpisodeId}`,
        {
          token: payToken,
        },
      );
      expect(credential.code).toBe(0);
      const cred = credential.data as {
        canPlay: boolean;
        playUrl: string | null;
      };
      expect(cred.canPlay, '解锁后 canPlay 必须立刻为 true').toBe(true);
      expect(cred.playUrl).not.toBeNull();

      // 再解锁一次：幂等返回，不再扣费
      const again = await trade('post', '/unlock', {
        token: payToken,
        body: { episodeId: paidEpisodeId },
      });
      expect(again.code).toBe(0);
      expect((again.data as { coinCost: number }).coinCost).toBe(0);
      expect(await balanceOf(payId)).toBe(before - PRICE_COIN);
    });

    it('⚠️ 并发 10 次解锁同一集 → 只扣一次钱、只有一条流水', async () => {
      // 清掉解锁记录制造"未解锁"起点（自建用户，允许）
      await prisma.episodeUnlock.deleteMany({
        where: { userId: payId, episodeId: paidEpisodeId },
      });
      await rechargeUntil(PRICE_COIN);

      const before = await balanceOf(payId);
      // ⚠️ 断言必须用**增量**：上一个用例已经写过一条同价的 UNLOCK 流水，
      //    用「绝对条数 == 1」会在首次真实运行时假红。
      const ledgerBefore = await trade(
        'get',
        '/coin-ledger?type=UNLOCK&page=1&pageSize=100',
        {
          token: payToken,
        },
      );
      const unlockRowsBefore = (ledgerBefore.data as { total: number }).total;

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          trade('post', '/unlock', {
            token: payToken,
            body: { episodeId: paidEpisodeId },
          }),
        ),
      );

      // ⚠️ 并发下其余请求有两种**都正确**的形态：
      //   · 抢在别人提交前进入事务 → 撞唯一索引 → `21002`
      //   · 晚于别人提交 → 预检发现"已经能播" → **幂等返回** `{coinCost:0}`
      // 真正的不变量是「只扣一次钱」，不是"其余必须是 21002"（那会偶发假红）。
      const paidOnce = results.filter(
        (r) =>
          r.code === 0 &&
          (r.data as { coinCost: number }).coinCost === PRICE_COIN,
      );
      const code0 = results.filter((r) => r.code === 0);
      const conflict = results.filter((r) => r.code === 21002);
      expect(paidOnce.length, '只有一次真正扣费').toBe(1);
      expect(code0.length + conflict.length, '不应出现其它错误码').toBe(10);
      for (const r of code0) {
        if (r !== paidOnce[0]) {
          expect((r.data as { coinCost: number }).coinCost).toBe(0);
        }
      }
      expect(await balanceOf(payId), '只扣一次').toBe(before - PRICE_COIN);

      const ledgerAfter = await trade(
        'get',
        '/coin-ledger?type=UNLOCK&page=1&pageSize=100',
        {
          token: payToken,
        },
      );
      const unlockRowsAfter = (ledgerAfter.data as { total: number }).total;
      expect(
        unlockRowsAfter - unlockRowsBefore,
        '并发下只能多一条 UNLOCK 流水',
      ).toBe(1);
    });

    it('⚠️ 流水 balanceAfter 与余额对得上（倒序回放）', async () => {
      const ledger = await trade('get', '/coin-ledger?page=1&pageSize=100', {
        token: payToken,
      });
      const rows = (
        ledger.data as { list: Array<{ change: number; balanceAfter: number }> }
      ).list;
      // 服务端按 createdAt DESC；倒过来回放：balanceAfter[i] 应随 change 累加
      const asc = [...rows].reverse();
      for (let i = 1; i < asc.length; i++) {
        expect(asc[i].balanceAfter, `第 ${i} 条流水与余额漂移了`).toBe(
          asc[i - 1].balanceAfter + asc[i].change,
        );
      }
      if (asc.length > 0) {
        expect(asc[asc.length - 1].balanceAfter).toBe(await balanceOf(payId));
      }
    });

    it('订单列表：type 过滤 + 混排 + 分页字段（无 totalPages）', async () => {
      const all = await trade('get', '/orders?page=1&pageSize=100', {
        token: payToken,
      });
      expect(all.code).toBe(0);
      const data = all.data as Record<string, unknown>;
      expect(Object.keys(data).sort()).toEqual([
        'list',
        'page',
        'pageSize',
        'total',
      ]);
      expect(data).not.toHaveProperty('totalPages');

      const vipOnlyOrders = await trade(
        'get',
        '/orders?type=VIP&page=1&pageSize=100',
        {
          token: payToken,
        },
      );
      const vipList = (
        vipOnlyOrders.data as { list: Array<{ orderType: string }> }
      ).list;
      expect(vipList.every((o) => o.orderType === 'VIP')).toBe(true);

      // 混排：两类订单的专属字段互斥（不适用的显式 null）
      const mixed = (all.data as { list: Array<Record<string, unknown>> }).list;
      expect(
        mixed.every((o) =>
          o.orderType === 'VIP'
            ? o.coinAmount === null
            : o.days === null && o.startAt === null && o.endAt === null,
        ),
      ).toBe(true);

      // 非法 type → 10001（HTTP 400，框架级）
      const bad = await request(app.getHttpServer())
        .get(`${TRADE}/orders?type=WRONG`)
        .set(auth(payToken));
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe(10001);
    });

    it('金币流水非法 type → 10001', async () => {
      const bad = await request(app.getHttpServer())
        .get(`${TRADE}/coin-ledger?type=WRONG`)
        .set(auth(payToken));
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe(10001);
    });

    it('coin-account 字段形状（含 totalRecharged/totalConsumed）', async () => {
      const res = await trade('get', '/coin-account', { token: payToken });
      expect(res.code).toBe(0);
      expect(Object.keys(res.data as object).sort()).toEqual([
        'balance',
        'totalConsumed',
        'totalRecharged',
      ]);
    });

    it('未登录访问钱包 / 解锁 → 20003', async () => {
      expect((await trade('get', '/coin-account')).code).toBe(20003);
      expect((await trade('get', '/coin-ledger')).code).toBe(20003);
      expect((await trade('get', '/orders')).code).toBe(20003);
      expect(
        (await trade('post', '/unlock', { body: { episodeId: paidEpisodeId } }))
          .code,
      ).toBe(20003);
      expect(
        (await trade('post', '/vip-orders', { body: { planId: 1 } })).code,
      ).toBe(20003);
    });
  });

  // ══════════════════════════ 会员折扣（剧级 vipDiscount） ══════════════════════════

  describe('⚠️ 会员折扣（2026-10 新规则）', () => {
    /**
     * 本组自建两部剧 + 两个用户，**与主临时剧/预置账号完全隔离** ——
     * 否则「会员 21004」那条既有用例的语义会被折扣剧污染。
     */
    /** 9 折：会员实付 = floor(38 × 9 / 10) = 34 */
    let discountEpisodeId = 0;
    /** 折后不足 1 金币：8 × 1 折 = 0.8 → 0 ⇒ 会员免费 */
    let zeroEpisodeId = 0;
    /** 花钱那条用的会员 */
    let discountUserId = 0;
    let discountToken = '';
    /** 折后价为 0 那条用的会员 */
    let zeroUserId = 0;
    let zeroToken = '';

    /** 给指定 token 的用户充值一档，返回**到账金币数**（沿用本文件既有的两条接口，只换 token） */
    async function rechargeFor(token: string): Promise<number> {
      const plan = await firstCoinPlan();
      const created = await trade('post', '/coin-orders', {
        token,
        body: { planId: plan.id },
      });
      expect(created.code).toBe(0);
      const orderNo = (created.data as { orderNo: string }).orderNo;
      const paid = await trade('post', `/orders/${orderNo}/mock-pay`, {
        token,
      });
      expect(paid.code).toBe(0);
      return plan.coinAmount + plan.bonusCoin;
    }

    /** 自建一部剧 + 一个付费集，**id 立刻登记**（先登记，后断言） */
    async function seedDiscountedDrama(opts: {
      title: string;
      episodePriceCoin: number;
      vipDiscount: number;
    }): Promise<number> {
      const creator = await ensureAnchorAdmin(prisma);
      const drama = await prisma.drama.create({
        data: {
          title: `${opts.title} ${suffix}`,
          cover: '',
          creatorId: creator.id,
          auditStatus: 'APPROVED',
          shelfStatus: 'ONLINE',
          episodePriceCoin: opts.episodePriceCoin,
          vipDiscount: opts.vipDiscount,
          freeEpisodeCount: 0,
        },
        select: { id: true },
      });
      tempDramaIds.push(drama.id);
      const ep = await prisma.dramaEpisode.create({
        data: {
          dramaId: drama.id,
          epNo: 1,
          durationMs: 1000,
          videoUrl: `hls/${drama.id}/1/index.m3u8`,
          mediaStatus: 'READY',
          isFree: false,
          auditStatus: 'APPROVED',
          shelfStatus: 'ONLINE',
        },
        select: { id: true },
      });
      tempEpisodeIds.push(ep.id);
      return ep.id;
    }

    beforeAll(async () => {
      // 38 × 9 折 = 34.2 → **34**（向下取整，不是四舍五入）
      discountEpisodeId = await seedDiscountedDrama({
        title: 'c07 e2e 折扣剧',
        episodePriceCoin: PRICE_COIN,
        vipDiscount: 9,
      });
      // 折后价算出 0 ⇒ 会员免费
      zeroEpisodeId = await seedDiscountedDrama({
        title: 'c07 e2e 折后为零剧',
        episodePriceCoin: 8,
        vipDiscount: 1,
      });

      const discount = await register('discount');
      discountUserId = discount.id;
      discountToken = discount.token;
      const zero = await register('zeroprice');
      zeroUserId = zero.id;
      zeroToken = zero.token;
      // ⚠️ 先登记，后断言：这两个用户由 `afterAll` 按外键顺序删净
      tempUserIds.push(discountUserId, zeroUserId);
    });

    it('⚠️ 会员按折后价扣费：38 × 9 折 = 34.2 → **34**（向下取整）', async () => {
      const credited = await rechargeFor(discountToken);
      expect(credited, '充值一档必须够付折后价').toBeGreaterThanOrEqual(34);

      await setVip(discountUserId, new Date(Date.now() + 86_400_000));
      const before = await balanceOf(discountUserId);

      // ⚠️ 请求体里塞 price/coinCost，服务端必须无视（价格只由服务端算）
      const res = await trade('post', '/unlock', {
        token: discountToken,
        body: { episodeId: discountEpisodeId, price: 0, coinCost: 0 },
      });

      expect(res.code).toBe(0);
      const data = res.data as {
        unlocked: boolean;
        coinCost: number;
        balance: number;
      };
      expect(data.unlocked).toBe(true);
      expect(data.coinCost, '会员实付 = floor(38 × 9 / 10)').toBe(34);
      expect(data.balance).toBe(before - 34);
      expect(await balanceOf(discountUserId)).toBe(before - 34);

      // 解锁记录写的是**折后价快照**
      const unlock = await prisma.episodeUnlock.findFirstOrThrow({
        where: { userId: discountUserId, episodeId: discountEpisodeId },
        select: { unlockType: true, coinCost: true },
      });
      expect(unlock).toMatchObject({ unlockType: 'COIN', coinCost: 34 });
    });

    it('⚠️ 会员 + 折后价 0 → 21004，且 episode_unlock 零新增（VIP 只读不写）', async () => {
      await setVip(zeroUserId, new Date(Date.now() + 86_400_000));

      const res = await trade('post', '/unlock', {
        token: zeroToken,
        body: { episodeId: zeroEpisodeId },
      });

      expect(res.code).toBe(21004);
      expect(await balanceOf(zeroUserId)).toBe(0);
      expect(
        await prisma.episodeUnlock.count({ where: { userId: zeroUserId } }),
        '折后价为 0 的会员观看绝不写解锁记录',
      ).toBe(0);
    });
  });
});
