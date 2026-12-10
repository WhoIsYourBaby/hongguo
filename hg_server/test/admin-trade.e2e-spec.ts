import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword, randomPassword } from './support/fixtures.js';

/**
 * b06-trade（`S5-1`）e2e —— 契约 `docs/b06-trade.md` **第七节验收清单** +
 * `09-agent-team-plan.md` §S5-1 四条判据的机器化版本。
 *
 * ⚠️ **本文件连真实远程 MySQL / 真实服务**，由 Lead 串行执行
 * （不在 `npm run test` 里；`npm run test:e2e` 直连生产库，按 09 §2.3 只能串行跑）。
 *
 * ## 完全自包含：不碰任何预置账号、不依赖仓库外口令
 *
 * | 依赖 | 怎么来的 |
 * |---|---|
 * | 三个后台账号（超管 / ADMIN / CREATOR） | 本文件用 `prisma.adminUser.create` 造 + 调登录接口拿 token |
 * | C 端下单人 | 调 `POST /api/user/auth/register` 自建（用户名/昵称都带 `suffix`）|
 * | VIP 套餐 / 金币档位 | **自己调 `POST /api/admin/trade/vip-plans` 建**（不读 seed 数据）|
 * | `PAID` 订单 | 走 C 端真实链路：`POST /api/user/trade/vip-orders` → `mock-pay`（09 §S5-1 明确要求）|
 *
 * ## 清理
 *
 * 自建的管理员 / 用户 / 套餐 / 订单 / 流水在 `afterAll` **按外键方向**删净：
 * 订单与流水是套餐与用户的下级，套餐又必须**在订单之后**删
 * （`vip_order.planId` 是外键，这正是 §5.1「套餐不能物理删除」的原因）。
 *
 * ## 四条硬判据（09 §S5-1 原话）与用例的对应
 *
 * 1. `GET /vip-orders?status=PAID` 得 `code:0` 且 `list` 非空 → 「订单列表与筛选」
 * 2. 按 `orderNo`（精确）与 `userKeyword`（用户名/昵称）筛选生效 → 同上
 * 3. `GET /orders/:orderNo` 命中 → 「订单详情」
 * 4. 分页字段用 `page`（不是 `currentPage`）→ 同上
 * 5. 补充：`ADMIN` 新增套餐返回 `20102`、查询订单返回 200 → 「权限边界」
 * 6. 补充：`ADMIN` **读**套餐列表（`GET /vip-plans` / `GET /coin-plans`）放行、
 *    **写**仍 20102、`CREATOR` 读写全拒（Lead 2026-10-09 裁定，task-4）→ 「权限边界」
 */

describe('AdminTrade (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const API = '/api/admin/trade';
  const UT = '/api/user/trade';
  const UAUTH = '/api/user/auth';

  /** 所有自建数据的名字后缀 —— 只清理带这个后缀的东西，不碰任何既有数据 */
  const suffix = Date.now().toString(36);
  const adminPassword = randomPassword();
  const userPassword = randomPassword();

  const createdAdminIds: number[] = [];
  const createdUserIds: number[] = [];
  const createdVipPlanIds: number[] = [];
  const createdCoinPlanIds: number[] = [];

  let superToken = '';
  let superId = 0;
  let adminToken = '';
  let creatorToken = '';

  let userId = 0;
  let userToken = '';
  let username = '';
  let nickname = '';

  /** 本文件自建的套餐（价格会在「改价」用例里被改动） */
  let vipPlanId = 0;
  let coinPlanId = 0;

  /** 改价**之前**下的单：价 10000、30 天 */
  let vipOrderNo = '';
  /** 改价**之后**下的单：价 12000、31 天 */
  let vipOrderNo2 = '';
  let coinOrderNo = '';

  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  /**
   * ⚠️ 区间端点必须**避开 UTC 零点**。
   *
   * 本模块对「只传日期」的 `endDate` 会补到当天 `23:59:59.999`（含当天，见
   * `dateRange`）。用例里手算的 `prisma` 区间若恰好落在零点，就会与接口
   * 语义不一致 —— 那是一条「每天只可能红一毫秒」的假失败。
   */
  function nonMidnight(ms: number): Date {
    const d = new Date(ms);
    if (
      d.getUTCHours() === 0 &&
      d.getUTCMinutes() === 0 &&
      d.getUTCSeconds() === 0 &&
      d.getUTCMilliseconds() === 0
    ) {
      d.setUTCMinutes(1);
    }
    return d;
  }

  /** 发请求并断言 HTTP 200（业务失败也是 200，成败只看 code） */
  async function api(
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    opts: { token?: string; body?: unknown } = {},
  ): Promise<{ code: number; message: string; data: unknown }> {
    const req = request(app.getHttpServer())[method](path);
    if (opts.token) req.set(auth(opts.token));
    if (opts.body !== undefined) req.send(opts.body as object);
    const res = await req;
    expect(
      res.status,
      `${method.toUpperCase()} ${path} → HTTP ${res.status}: ${JSON.stringify(res.body)}`,
    ).toBe(200);
    return res.body as { code: number; message: string; data: unknown };
  }

  interface OrderRow {
    orderNo: string;
    userId: number;
    userNickname: string;
    amountCents: number;
    days?: number;
    coinAmount?: number;
    status: string;
    payChannel: string;
    paidAt: string | null;
    createdAt: string;
    orderType?: string;
  }

  interface PlanRow {
    id: number;
    name: string;
    days?: number;
    priceCents: number;
    coinAmount?: number;
    bonusCoin?: number;
    sort: number;
    status: string;
    createdAt: string;
  }

  async function listOrders(
    path: string,
    query: string,
    token = adminToken,
  ): Promise<{
    list: OrderRow[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const res = await api('get', `${API}/${path}?${query}`, { token });
    expect(res.code, `${path}?${query} 失败：${JSON.stringify(res)}`).toBe(0);
    return res.data as {
      list: OrderRow[];
      total: number;
      page: number;
      pageSize: number;
    };
  }

  async function orderDetail(
    orderNo: string,
    token = adminToken,
  ): Promise<OrderRow> {
    const res = await api('get', `${API}/orders/${orderNo}`, { token });
    expect(res.code, `订单详情 ${orderNo} 失败：${JSON.stringify(res)}`).toBe(
      0,
    );
    return res.data as OrderRow;
  }

  async function makeAdmin(
    role: 'SUPER_ADMIN' | 'ADMIN' | 'CREATOR',
    tag: string,
  ) {
    const created = await prisma.adminUser.create({
      data: {
        username: `b06_${tag}_${suffix}`,
        passwordHash: await hashPassword(adminPassword),
        nickname: `E2E ${tag}`,
        role,
        status: 'ACTIVE',
        passwordChangedAt: null,
      },
    });
    createdAdminIds.push(created.id);
    return created;
  }

  async function login(usernameToUse: string): Promise<string> {
    const res = await api('post', '/api/admin/auth/login', {
      body: { username: usernameToUse, password: adminPassword },
    });
    expect(res.code, `登录 ${usernameToUse} 失败`).toBe(0);
    return (res.data as { token: string }).token;
  }

  /** C 端下单 → mock 支付，返回 `PAID` 的订单号（09 §S5-1 要求这样造单） */
  async function placeAndPayVipOrder(planId: number): Promise<string> {
    const created = await api('post', `${UT}/vip-orders`, {
      token: userToken,
      body: { planId },
    });
    expect(created.code, `下单失败：${JSON.stringify(created)}`).toBe(0);
    const orderNo = (created.data as { orderNo: string }).orderNo;
    const paid = await api('post', `${UT}/orders/${orderNo}/mock-pay`, {
      token: userToken,
    });
    expect(paid.code, `mock-pay 失败：${JSON.stringify(paid)}`).toBe(0);
    expect((paid.data as { status: string }).status).toBe('PAID');
    return orderNo;
  }

  async function placeAndPayCoinOrder(planId: number): Promise<string> {
    const created = await api('post', `${UT}/coin-orders`, {
      token: userToken,
      body: { planId },
    });
    expect(created.code, `下单失败：${JSON.stringify(created)}`).toBe(0);
    const orderNo = (created.data as { orderNo: string }).orderNo;
    const paid = await api('post', `${UT}/orders/${orderNo}/mock-pay`, {
      token: userToken,
    });
    expect(paid.code, `mock-pay 失败：${JSON.stringify(paid)}`).toBe(0);
    return orderNo;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);

    prisma = app.get(PrismaService);

    // ── ① 三个后台账号（超管 / ADMIN / CREATOR）──
    const superAdmin = await makeAdmin('SUPER_ADMIN', 'super');
    const adminAdmin = await makeAdmin('ADMIN', 'admin');
    const creatorAdmin = await makeAdmin('CREATOR', 'creator');
    superId = superAdmin.id;
    superToken = await login(superAdmin.username);
    adminToken = await login(adminAdmin.username);
    creatorToken = await login(creatorAdmin.username);

    // ── ② 自建 C 端下单人（注册接口会顺手建好 coin_account）──
    username = `b06trade_${suffix}`;
    nickname = `交易验收${suffix.slice(-6)}`;
    const registered = await api('post', `${UAUTH}/register`, {
      body: { username, password: userPassword, nickname },
    });
    expect(registered.code, `注册失败：${JSON.stringify(registered)}`).toBe(0);
    const data = registered.data as { token: string; user: { id: number } };
    userId = data.user.id;
    userToken = data.token;
    createdUserIds.push(userId);

    // ── ③ 自建 VIP 套餐与金币档位（**走接口建**，顺带验证 POST 路由）──
    const vipPlan = await api('post', `${API}/vip-plans`, {
      token: superToken,
      body: { name: `e2e月卡${suffix}`, days: 30, priceCents: 10000, sort: 1 },
    });
    expect(vipPlan.code, `建套餐失败：${JSON.stringify(vipPlan)}`).toBe(0);
    vipPlanId = (vipPlan.data as PlanRow).id;
    createdVipPlanIds.push(vipPlanId);

    const coinPlan = await api('post', `${API}/coin-plans`, {
      token: superToken,
      body: {
        name: `e2e金币${suffix}`,
        coinAmount: 600,
        bonusCoin: 0,
        priceCents: 6000,
        sort: 1,
      },
    });
    expect(coinPlan.code, `建金币档位失败：${JSON.stringify(coinPlan)}`).toBe(
      0,
    );
    coinPlanId = (coinPlan.data as PlanRow).id;
    createdCoinPlanIds.push(coinPlanId);

    // ── ④ 造 `PAID` 订单（判据 ① 的前置：先经 C 端 mock-pay）──
    vipOrderNo = await placeAndPayVipOrder(vipPlanId);
    coinOrderNo = await placeAndPayCoinOrder(coinPlanId);
  });

  afterAll(async () => {
    // ⚠️ 顺序遵循外键方向：日志 → 下级业务行 → 用户 → 套餐
    if (createdAdminIds.length > 0) {
      // `admin_operation_log.adminUserId` 是 Restrict 外键，必须先删
      await prisma.adminOperationLog.deleteMany({
        where: { adminUserId: { in: createdAdminIds } },
      });
    }
    for (const id of createdUserIds) {
      await prisma.coinLedger.deleteMany({ where: { userId: id } });
      await prisma.episodeUnlock.deleteMany({ where: { userId: id } });
      await prisma.vipOrder.deleteMany({ where: { userId: id } });
      await prisma.coinOrder.deleteMany({ where: { userId: id } });
      await prisma.coinAccount.deleteMany({ where: { userId: id } });
      await prisma.user.deleteMany({ where: { id } });
    }
    // 套餐必须在订单之后删（`vip_order.planId` / `coin_order.planId` 是外键）
    if (createdVipPlanIds.length > 0) {
      await prisma.vipPlan.deleteMany({
        where: { id: { in: createdVipPlanIds } },
      });
    }
    if (createdCoinPlanIds.length > 0) {
      await prisma.coinPlan.deleteMany({
        where: { id: { in: createdCoinPlanIds } },
      });
    }
    if (createdAdminIds.length > 0) {
      await prisma.adminUser.deleteMany({
        where: { id: { in: createdAdminIds } },
      });
    }
    await app.close();
  });

  // ══════════════════════════ 订单列表与筛选 ══════════════════════════

  describe('订单列表与筛选（09 §S5-1 判据 ①②④ / b06 §5.3）', () => {
    it('③① `GET /vip-orders?status=PAID` → code:0 且 list 非空、全部 PAID', async () => {
      const res = await api(
        'get',
        `${API}/vip-orders?status=PAID&page=1&pageSize=100`,
        {
          token: adminToken,
        },
      );

      expect(res.code).toBe(0);
      const data = res.data as { list: OrderRow[]; total: number };
      expect(
        data.list.length,
        '现网至少要有 1 条 PAID 订单（本文件已自造）',
      ).toBeGreaterThan(0);
      expect(data.list.every((o) => o.status === 'PAID')).toBe(true);
      expect(data.list.some((o) => o.orderNo === vipOrderNo)).toBe(true);
    });

    it('⚠️ 分页字段是 `page`（**不是 `currentPage`**），且没有 totalPages', async () => {
      const res = await api('get', `${API}/vip-orders?page=1&pageSize=1`, {
        token: adminToken,
      });

      expect(res.code).toBe(0);
      const data = res.data as Record<string, unknown>;
      expect(Object.keys(data).sort()).toEqual([
        'list',
        'page',
        'pageSize',
        'total',
      ]);
      expect(data).not.toHaveProperty('currentPage');
      expect(data).not.toHaveProperty('totalPages');
      expect(data['page']).toBe(1);
      expect(data['pageSize']).toBe(1);
      expect((data['list'] as unknown[]).length).toBe(1);
    });

    it('② 按 `orderNo` **精确**筛选：命中唯一一条，且**不做模糊匹配**', async () => {
      const hit = await listOrders(
        'vip-orders',
        `orderNo=${vipOrderNo}`,
        adminToken,
      );
      expect(hit.list).toHaveLength(1);
      expect(hit.list[0]?.orderNo).toBe(vipOrderNo);
      expect(hit.list[0]?.userId).toBe(userId);

      // 去掉前缀后的子串 —— `contains` 实现会命中，精确匹配必须为 0
      const fuzzy = await listOrders(
        'vip-orders',
        `orderNo=${vipOrderNo.slice(1)}`,
      );
      expect(fuzzy.list).toHaveLength(0);
      expect(fuzzy.total).toBe(0);

      // 不存在的订单号 → **空列表而不是 21303**（列表接口不因查不到报错）
      const miss = await listOrders(
        'vip-orders',
        'orderNo=V000000000000000000',
      );
      expect(miss.list).toHaveLength(0);
      expect(miss.total).toBe(0);
    });

    it('② 按 `userKeyword` 筛选：**用户名**命中', async () => {
      const hit = await listOrders(
        'vip-orders',
        `userKeyword=${encodeURIComponent(username)}`,
      );

      expect(hit.total).toBeGreaterThan(0);
      // 用户名是唯一的，所以命中的必然只有本文件自建的这个用户
      expect(hit.list.every((o) => o.userId === userId)).toBe(true);
      expect(hit.list.map((o) => o.orderNo)).toContain(vipOrderNo);
    });

    it('② 按 `userKeyword` 筛选：**昵称**同样命中', async () => {
      const hit = await listOrders(
        'vip-orders',
        `userKeyword=${encodeURIComponent(nickname)}`,
      );

      expect(hit.list.map((o) => o.orderNo)).toContain(vipOrderNo);
      expect(hit.list[0]?.userNickname).toBe(nickname);
    });

    it('`payChannel=MOCK` 能一键筛出 mock 订单（§5.3 对接真支付后核账要用）', async () => {
      const hit = await listOrders(
        'vip-orders',
        `payChannel=MOCK&orderNo=${vipOrderNo}`,
      );

      expect(hit.list).toHaveLength(1);
      expect(hit.list[0]?.payChannel).toBe('MOCK');
    });

    it('⚠️ 列表的日期区间按 **createdAt**，且 `endDate` 只传日期时**含当天**', async () => {
      const today = new Date().toISOString().slice(0, 10);
      const hit = await listOrders(
        'vip-orders',
        `orderNo=${vipOrderNo}&startDate=${today}&endDate=${today}`,
      );

      // 本单就是刚刚下的，按「含当天」必须能查到
      expect(hit.list).toHaveLength(1);
    });

    it('金币订单列表同样支持 orderNo 精确查询，字段含 coinAmount', async () => {
      const hit = await listOrders('coin-orders', `orderNo=${coinOrderNo}`);

      expect(hit.list).toHaveLength(1);
      expect(hit.list[0]?.orderNo).toBe(coinOrderNo);
      expect(hit.list[0]?.coinAmount).toBe(600);
      expect(hit.list[0]?.amountCents).toBe(6000);
      expect(hit.list[0]?.status).toBe('PAID');
    });

    it('所有金额字段都是整数（分），没有浮点尾巴（§5.6）', async () => {
      const vip = await listOrders('vip-orders', `orderNo=${vipOrderNo}`);
      const coin = await listOrders('coin-orders', `orderNo=${coinOrderNo}`);

      expect(Number.isInteger(vip.list[0]?.amountCents)).toBe(true);
      expect(Number.isInteger(coin.list[0]?.amountCents)).toBe(true);
      expect(Number.isInteger(coin.list[0]?.coinAmount)).toBe(true);
    });
  });

  // ══════════════════════════ 订单详情 ══════════════════════════

  describe('订单详情（09 §S5-1 判据 ③ / b06 §七）', () => {
    it('③ `GET /orders/:orderNo` 命中，并返回**下单时的快照**（价 10000 / 30 天）', async () => {
      const detail = await orderDetail(vipOrderNo);

      expect(detail.orderNo).toBe(vipOrderNo);
      expect(detail.orderType).toBe('VIP');
      expect(detail.userId).toBe(userId);
      expect(detail.userNickname).toBe(nickname);
      expect(detail.amountCents).toBe(10000);
      expect(detail.days).toBe(30);
      expect(detail.status).toBe('PAID');
      expect(detail.paidAt).toBeTruthy();
      // 不适用的类型专属字段显式 null（s00 §8.1）
      expect(detail.coinAmount).toBeNull();
    });

    it('金币订单同样能查（前缀 `C` 定表），会员专属字段是 null', async () => {
      const detail = await orderDetail(coinOrderNo);

      expect(detail.orderType).toBe('COIN');
      expect(detail.coinAmount).toBe(600);
      expect(detail.days).toBeNull();
    });

    it('不存在的订单号 → 21303', async () => {
      const res = await api('get', `${API}/orders/V202001010000000000`, {
        token: adminToken,
      });

      expect(res.code).toBe(21303);
    });

    it('前缀不认识的订单号 → 21303（不回显订单号规则）', async () => {
      const res = await api('get', `${API}/orders/X-unexpected`, {
        token: adminToken,
      });

      expect(res.code).toBe(21303);
    });
  });

  // ══════════════════════════ 套餐配置 ══════════════════════════

  describe('套餐配置（仅 SUPER_ADMIN · b06 §二/§六）', () => {
    it('套餐列表：超管能看到全部（含已停用项），字段与契约一致', async () => {
      const res = await api('get', `${API}/vip-plans?page=1&pageSize=100`, {
        token: superToken,
      });

      expect(res.code).toBe(0);
      const data = res.data as { list: PlanRow[]; total: number };
      const mine = data.list.find((p) => p.id === vipPlanId);
      expect(mine).toBeDefined();
      expect(Object.keys(mine!).sort()).toEqual([
        'createdAt',
        'days',
        'id',
        'name',
        'priceCents',
        'sort',
        'status',
      ]);
      expect(mine!.status).toBe('ENABLED');
    });

    it('新增套餐：价格 < 0 → 21304；天数 <= 0 → 21305（由 Service 判，不是 10001）', async () => {
      const negativePrice = await api('post', `${API}/vip-plans`, {
        token: superToken,
        body: { name: `e2e非法${suffix}`, days: 30, priceCents: -1 },
      });
      expect(negativePrice.code).toBe(21304);

      const badDays = await api('post', `${API}/vip-plans`, {
        token: superToken,
        body: { name: `e2e非法${suffix}`, days: 0, priceCents: 100 },
      });
      expect(badDays.code).toBe(21305);

      // 两次都**不该落库**
      const count = await prisma.vipPlan.count({
        where: { name: `e2e非法${suffix}` },
      });
      expect(count).toBe(0);
    });

    it('编辑不存在的套餐 → 21301', async () => {
      const res = await api('put', `${API}/vip-plans/999999999`, {
        token: superToken,
        body: { priceCents: 100 },
      });

      expect(res.code).toBe(21301);
    });

    it('⚠️ 平台**没有删除套餐的接口**（`21302` 在本模块不可达）', async () => {
      // b06 §八 与 §5.1 说「套餐不能删除」，§六 却定义了「已有订单无法删除」的
      // 21302，而接口清单里没有 DELETE 路由 —— 本模块按接口清单实现。
      // 这条断言把「没有 DELETE」固化下来，防止将来有人「顺手补一个」。
      const res = await request(app.getHttpServer())
        .delete(`${API}/vip-plans/${vipPlanId}`)
        .set(auth(superToken));

      expect([404, 405]).toContain(res.status);
      expect(res.body.code).toBe(10002);

      // 套餐还在，且没被改成别的状态
      const still = await prisma.vipPlan.findUnique({
        where: { id: vipPlanId },
        select: { status: true },
      });
      expect(still?.status).toBe('ENABLED');
    });

    it('金币档位：ADMIN 与 CREATOR 都不能建（20102）', async () => {
      for (const token of [adminToken, creatorToken]) {
        const res = await api('post', `${API}/coin-plans`, {
          token,
          body: { name: `e2e越权${suffix}`, coinAmount: 100, priceCents: 100 },
        });
        expect(res.code).toBe(20102);
      }
    });
  });

  // ══════════════════════════ 改价 / 停用 的因果 ══════════════════════════

  describe('改价只影响新订单、停用不影响老订单（b06 §5.1 / §5.2 / §七）', () => {
    it('⚠️ 改价后：新订单用新价（12000 / 31 天），**老订单仍是旧价**（10000 / 30 天）', async () => {
      const updated = await api('put', `${API}/vip-plans/${vipPlanId}`, {
        token: superToken,
        body: { priceCents: 12000, days: 31 },
      });
      expect(updated.code, `改价失败：${JSON.stringify(updated)}`).toBe(0);
      expect((updated.data as PlanRow).priceCents).toBe(12000);
      expect((updated.data as PlanRow).days).toBe(31);

      // 新订单按新价快照
      vipOrderNo2 = await placeAndPayVipOrder(vipPlanId);
      const fresh = await orderDetail(vipOrderNo2);
      expect(fresh.amountCents).toBe(12000);
      expect(fresh.days).toBe(31);

      // 老订单的快照**一个字段都没变**（对账口径正确）
      const old = await orderDetail(vipOrderNo);
      expect(old.amountCents).toBe(10000);
      expect(old.days).toBe(30);
      expect(old.status).toBe('PAID');
    });

    it('改价由 Service 记 before/after 日志（`s00-common` §6.3 第 3 条）', async () => {
      const log = await prisma.adminOperationLog.findFirst({
        where: {
          adminUserId: superId,
          action: 'UPDATE_VIP_PLAN',
          targetId: vipPlanId,
        },
        orderBy: { id: 'desc' },
      });

      expect(log).not.toBeNull();
      expect(log?.detail).toMatchObject({
        before: { priceCents: 10000, days: 30 },
        after: { priceCents: 12000, days: 31 },
      });
    });

    it('⚠️ 停用套餐后：C 端 `GET /user/trade/vip-plans` 不再返回它，老订单不受影响', async () => {
      const disabled = await api(
        'put',
        `${API}/vip-plans/${vipPlanId}/status`,
        {
          token: superToken,
          body: { status: 'DISABLED' },
        },
      );
      expect(disabled.code).toBe(0);
      expect((disabled.data as PlanRow).status).toBe('DISABLED');

      // ① C 端列表不再返回它
      const cList = await api('get', `${UT}/vip-plans`, { token: userToken });
      expect(cList.code).toBe(0);
      expect(
        (cList.data as Array<{ id: number }>).some((p) => p.id === vipPlanId),
      ).toBe(false);

      // ② 老订单照旧（快照 + 状态都不变）
      const old = await orderDetail(vipOrderNo);
      expect(old.amountCents).toBe(10000);
      expect(old.status).toBe('PAID');

      // ③ 管理端不带 status 仍看得到（运营要能重新启用），只筛 ENABLED 时看不到
      const all = await listOrders('vip-orders', '', adminToken); // 顺带确认列表没被停用影响
      expect(all.total).toBeGreaterThan(0);
      const adminPlans = await api(
        'get',
        `${API}/vip-plans?page=1&pageSize=100`,
        {
          token: superToken,
        },
      );
      const listed = (adminPlans.data as { list: PlanRow[] }).list;
      expect(listed.find((p) => p.id === vipPlanId)?.status).toBe('DISABLED');

      const enabledOnly = await api(
        'get',
        `${API}/vip-plans?status=ENABLED&page=1&pageSize=100`,
        {
          token: superToken,
        },
      );
      expect(
        (enabledOnly.data as { list: PlanRow[] }).list.some(
          (p) => p.id === vipPlanId,
        ),
      ).toBe(false);

      // ④ 重新启用（恢复 fixture，避免影响后续用例）
      const enabled = await api('put', `${API}/vip-plans/${vipPlanId}/status`, {
        token: superToken,
        body: { status: 'ENABLED' },
      });
      expect(enabled.code).toBe(0);
      expect((enabled.data as PlanRow).status).toBe('ENABLED');
    });
  });

  // ══════════════════════════ /stats 口径 ══════════════════════════

  describe('收入概览 `/stats` 的对账口径（b06 §5.4 / §七）', () => {
    /** 把一单挪到「30 天前」，用来区分 `paidAt` 与 `createdAt` 两个口径 */
    const moveTo = new Date(Date.now() - 30 * 86_400_000);

    it('⚠️ 订单收入按 **paidAt** 统计，不是 createdAt；列表按 createdAt', async () => {
      // 把第二单的 createdAt 挪走：paidAt 仍在今天，createdAt 变成 30 天前
      await prisma.vipOrder.update({
        where: { orderNo: vipOrderNo2 },
        data: { createdAt: moveTo },
      });

      const startDate = nonMidnight(moveTo.getTime() - 3_600_000).toISOString();
      const endDate = nonMidnight(moveTo.getTime() + 3_600_000).toISOString();

      // ① 这一单在窗口里「createdAt 命中、paidAt 不命中」→ fixture 有区分度
      expect(
        await prisma.vipOrder.count({
          where: {
            orderNo: vipOrderNo2,
            createdAt: { gte: new Date(startDate), lte: new Date(endDate) },
          },
        }),
      ).toBe(1);
      expect(
        await prisma.vipOrder.count({
          where: {
            orderNo: vipOrderNo2,
            paidAt: { gte: new Date(startDate), lte: new Date(endDate) },
          },
        }),
      ).toBe(0);

      // ② 列表按 createdAt → 在 30 天前的窗口里找得到这一单
      const listed = await listOrders(
        'vip-orders',
        `orderNo=${vipOrderNo2}&startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`,
      );
      expect(listed.list).toHaveLength(1);

      // ③ 统计按 paidAt → 与手工聚合逐分一致（用 createdAt 实现会多出这一单的 12000）
      const res = await api(
        'get',
        `${API}/stats?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`,
        { token: adminToken },
      );
      expect(res.code).toBe(0);
      const data = res.data as Record<string, number>;

      const byPaidAt = await prisma.vipOrder.aggregate({
        where: {
          status: 'PAID',
          paidAt: { gte: new Date(startDate), lte: new Date(endDate) },
        },
        _sum: { amountCents: true },
      });
      const byCreatedAt = await prisma.vipOrder.aggregate({
        where: {
          status: 'PAID',
          createdAt: { gte: new Date(startDate), lte: new Date(endDate) },
        },
        _sum: { amountCents: true },
      });

      // 若这两个数恰好相等，本用例就失去区分度 —— 该查数据而不是放过
      expect(byCreatedAt._sum.amountCents ?? 0).not.toBe(
        byPaidAt._sum.amountCents ?? 0,
      );
      expect(data['vipRevenueCents']).toBe(byPaidAt._sum.amountCents ?? 0);
    });

    it('⚠️ `coinConsumed` 来自 **coin_ledger**（不是 episode_unlock），按 createdAt', async () => {
      // 直接造一条 UNLOCK 流水：**不**建 episode_unlock 行 ——
      // 如果实现从 episode_unlock 统计，这个数就会是 0
      await prisma.coinLedger.create({
        data: {
          userId,
          change: -100,
          balanceAfter: 0,
          type: 'UNLOCK',
          refType: 'episode',
          refId: null,
          createdAt: moveTo,
        },
      });
      expect(await prisma.episodeUnlock.count({ where: { userId } })).toBe(0);

      const startDate = nonMidnight(moveTo.getTime() - 3_600_000).toISOString();
      const endDate = nonMidnight(moveTo.getTime() + 3_600_000).toISOString();
      const res = await api(
        'get',
        `${API}/stats?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`,
        { token: adminToken },
      );
      expect(res.code).toBe(0);
      const data = res.data as Record<string, number>;

      const ledger = await prisma.coinLedger.aggregate({
        where: {
          type: 'UNLOCK',
          createdAt: { gte: new Date(startDate), lte: new Date(endDate) },
        },
        _sum: { change: true },
      });
      const expected = -(ledger._sum.change ?? 0);
      expect(expected).toBeGreaterThanOrEqual(100);
      expect(data['coinConsumed']).toBe(expected);

      // unlockCount 的口径是 episode_unlock（本文件里是 0，如实返回）
      const unlockCount = await prisma.episodeUnlock.count({
        where: {
          createdAt: { gte: new Date(startDate), lte: new Date(endDate) },
        },
      });
      expect(data['unlockCount']).toBe(unlockCount);
    });

    it('金币收入与 VIP 收入口径一致（都按 PAID + paidAt）', async () => {
      const startDate = nonMidnight(Date.now() - 3_600_000).toISOString();
      const endDate = nonMidnight(Date.now() + 3_600_000).toISOString();
      const res = await api(
        'get',
        `${API}/stats?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`,
        { token: adminToken },
      );
      const data = res.data as Record<string, number>;

      const coin = await prisma.coinOrder.aggregate({
        where: {
          status: 'PAID',
          paidAt: { gte: new Date(startDate), lte: new Date(endDate) },
        },
        _sum: { amountCents: true },
      });
      expect(data['coinRevenueCents']).toBe(coin._sum.amountCents ?? 0);
      // 本文件造的那一单（6000 分）必然落在这个 ±1h 窗口里
      expect(data['coinRevenueCents']).toBeGreaterThanOrEqual(6000);
    });

    it('所有返回字段都是**整数（分）**，没有浮点 / NaN / null', async () => {
      const res = await api('get', `${API}/stats`, { token: adminToken });

      expect(res.code).toBe(0);
      const data = res.data as Record<string, unknown>;
      expect(Object.keys(data).sort()).toEqual([
        'arpu',
        'coinConsumed',
        'coinOrderCount',
        'coinRevenueCents',
        'unlockCount',
        'vipOrderCount',
        'vipRevenueCents',
      ]);
      for (const [key, value] of Object.entries(data)) {
        expect(typeof value, `${key} 应是数字`).toBe('number');
        expect(Number.isInteger(value), `${key} 应是整数（分）`).toBe(true);
      }
    });

    it('区间内没有任何数据时返回全 0（不是 null / NaN）', async () => {
      const res = await api(
        'get',
        `${API}/stats?startDate=2000-01-01T00:00:00.000Z&endDate=2000-01-02T00:00:00.000Z`,
        { token: adminToken },
      );

      expect(res.code).toBe(0);
      expect(res.data).toEqual({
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

  // ══════════════════════════ 权限边界 ══════════════════════════

  describe('权限边界（b06 §七 / 00-OVERVIEW 权限矩阵）', () => {
    it('⑥ `ADMIN` 查询订单 → HTTP 200 / code 0；`GET /stats` 同样放行', async () => {
      const raw = await request(app.getHttpServer())
        .get(`${API}/vip-orders?status=PAID`)
        .set(auth(adminToken));
      expect(raw.status).toBe(200);
      expect(raw.body.code).toBe(0);

      expect(
        (await api('get', `${API}/coin-orders`, { token: adminToken })).code,
      ).toBe(0);
      expect(
        (await api('get', `${API}/stats`, { token: adminToken })).code,
      ).toBe(0);
    });

    it('⑥ `ADMIN` 新增套餐 → 20102，且**没有落库**', async () => {
      const res = await api('post', `${API}/vip-plans`, {
        token: adminToken,
        body: { name: `e2e越权${suffix}`, days: 30, priceCents: 100 },
      });

      expect(res.code).toBe(20102);
      expect(
        await prisma.vipPlan.count({ where: { name: `e2e越权${suffix}` } }),
      ).toBe(0);
    });

    it('`ADMIN` **读**套餐：两张列表都放行（接口表逐行标 `ADMIN+`，Lead 2026-10-09 裁定）', async () => {
      const vip = await api('get', `${API}/vip-plans?page=1&pageSize=100`, {
        token: adminToken,
      });
      expect(vip.code).toBe(0);
      // 管理端列表不带 status 时含已停用项，运营要能看全
      expect(
        (vip.data as { list: PlanRow[] }).list.some((p) => p.id === vipPlanId),
      ).toBe(true);

      const coin = await api('get', `${API}/coin-plans?page=1&pageSize=100`, {
        token: adminToken,
      });
      expect(coin.code).toBe(0);
      expect(
        (coin.data as { list: PlanRow[] }).list.some(
          (p) => p.id === coinPlanId,
        ),
      ).toBe(true);
    });

    it('`ADMIN` **写**套餐（4 条 PUT/POST + 启停）→ 全部 20102，且**没有改到任何东西**', async () => {
      const probes: Array<[string, string, object?]> = [
        ['put', `${API}/vip-plans/${vipPlanId}`, { priceCents: 1 }],
        ['put', `${API}/vip-plans/${vipPlanId}/status`, { status: 'DISABLED' }],
        ['put', `${API}/coin-plans/${coinPlanId}`, { priceCents: 1 }],
      ];
      for (const [method, path, body] of probes) {
        const res = await api(method as 'get' | 'put', path, {
          token: adminToken,
          ...(body ? { body } : {}),
        });
        expect(res.code, `${method.toUpperCase()} ${path} 应被拒`).toBe(20102);
      }

      // 越权请求不能真的改到东西
      const plan = await prisma.vipPlan.findUniqueOrThrow({
        where: { id: vipPlanId },
        select: { status: true, priceCents: true },
      });
      expect(plan.status).toBe('ENABLED');
      expect(plan.priceCents).toBe(12000);
      const coinPlan = await prisma.coinPlan.findUniqueOrThrow({
        where: { id: coinPlanId },
        select: { priceCents: true },
      });
      expect(coinPlan.priceCents).toBe(6000);
    });

    it('`CREATOR` 访问订单与套餐（读 + 写）→ 全部 20102', async () => {
      expect(
        (await api('get', `${API}/vip-orders`, { token: creatorToken })).code,
      ).toBe(20102);
      expect(
        (await api('get', `${API}/stats`, { token: creatorToken })).code,
      ).toBe(20102);
      // 套餐的「读」只放到 ADMIN，不含 CREATOR
      expect(
        (await api('get', `${API}/vip-plans`, { token: creatorToken })).code,
      ).toBe(20102);
      expect(
        (await api('get', `${API}/coin-plans`, { token: creatorToken })).code,
      ).toBe(20102);
      expect(
        (
          await api('put', `${API}/vip-plans/${vipPlanId}`, {
            token: creatorToken,
            body: { priceCents: 1 },
          })
        ).code,
      ).toBe(20102);
    });

    it('未登录 → 20003；C 端 token 打后台 → 20003', async () => {
      expect((await api('get', `${API}/vip-orders`)).code).toBe(20003);
      expect((await api('get', `${API}/stats`)).code).toBe(20003);
      expect((await api('get', `${API}/vip-plans`)).code).toBe(20003);
      // 双端双密钥物理隔离：C 端 token 不能用于 B 端
      expect(
        (await api('get', `${API}/vip-orders`, { token: userToken })).code,
      ).toBe(20003);
    });
  });
});
