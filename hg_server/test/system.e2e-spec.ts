/**
 * b08-system 的端到端用例（契约 `docs/b08-system.md`）。
 *
 * ⚠️ **本文件连真实远程 MySQL**，由 Lead 串行执行（不在 `pnpm test` 里）。
 *
 * ## 为什么这段必须用 e2e：**原生 SQL 在单测里从没被执行过**
 *
 * `admin-system.service.spec.ts` 把 `$queryRaw` / `$executeRaw` 整个替身掉了，
 * 所以下面这些只有真跑起来才验得到：
 *
 * | 验什么 | 只靠单测会漏成什么样 |
 * |---|---|
 * | 趋势的 5 条原生聚合（含 `DATE_ADD(col, INTERVAL 8 HOUR)` 与 `GROUP BY` 别名） | SQL 语法错、`ONLY_FULL_GROUP_BY` 拒绝 —— **全部单测照绿** |
 * | 重算的 3 条 `UPDATE ... LEFT JOIN (子查询)` | MySQL 不支持多表 `UPDATE ... JOIN` 带 `LIMIT`/`ORDER BY`，写错就是运行时语法错 |
 * | 日期桶真的是 **Asia/Shanghai** 日历日（含「早上 8 点前」） | 单测只验纯函数，不验 SQL 里的 `INTERVAL 8 HOUR` |
 * | 逐方法 `@RequireRole` 真的拦住 `ADMIN`（`configs` / `logs` / `rebuild-counts`） | 单测只断言元数据，不证明守卫链顺序 |
 * | DTO 的 `metatype` 与 `ValidationPipe`（`?days=999` 夹取、`?metric=xxx` → 400） | vitest 走 esbuild，**不产出 `design:paramtypes`** |
 * | 日志接口**没有** DELETE（契约第七节验收） | —— |
 *
 * ## 写操作与爆炸半径（跑之前先读这段）
 *
 * | 用例 | 会不会写库 |
 * |---|---|
 * | `GET configs` / `logs` / `stats/*` | ❌ 只读 |
 * | `PUT configs/*` | ❌ **只测被拒的请求**（`999` → `21501`、未登记 key → `21502`），并断言库里的值**没变** |
 * | `POST stats/rebuild-counts` | ⚠️ 会写，但**只写与明细不一致的行**（`WHERE ... <>`）。库里本来就一致 → 影响 0 行；真的修了行，说明线上已有漂移，那是修复而不是破坏 |
 *
 * 另有一组**跨模块只读**用例（b06 `/trade/stats`、b09 `/income/*`、b06 订单明细）：
 * 它们验的是「ADMIN 不看资金聚合」这条边界在**三处同时成立**
 * （`PERM.STATS_REVENUE`，2026-10-13 裁定），不写库。
 *
 * 审计表 append-only：`REBUILD_COUNTS` 会留下 1 行 `admin_operation_log`。
 * 临时管理员按 `admin-user.e2e-spec.ts` 的约定**固定用户名 + upsert + 跑完置 DISABLED**
 * （`admin_operation_log.adminUserId` 是 Restrict 外键，有审计行的账号删不掉）。
 */
import { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { configureApp } from '../src/bootstrap.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { shanghaiDayKey } from '../src/modules/admin/system/stats-time.js';
import { hashPassword, randomPassword } from './support/fixtures.js';

describe(
  'AdminSystem · 系统配置 / 看板 (e2e, b08)',
  { timeout: 30_000 },
  () => {
    let app: INestApplication;
    let prisma: PrismaService;

    const PWD = randomPassword();
    const API = '/api/admin/system';
    const LOGIN = '/api/admin/auth/login';

    /** ⚠️ 固定用户名（不随轮次变化）—— 与「置为 DISABLED 而非删除」配套，避免堆积 */
    const SUPER_NAME = 'e2e_b08_super';
    const ADMIN_NAME = 'e2e_b08_admin';
    const CREATOR_NAME = 'e2e_b08_creator';

    let superToken = '';
    let adminToken = '';
    let creatorToken = '';
    const adminIds: number[] = [];

    async function upsertAdmin(
      role: 'SUPER_ADMIN' | 'ADMIN' | 'CREATOR',
      username: string,
    ) {
      const passwordHash = await hashPassword(PWD);
      const row = await prisma.adminUser.upsert({
        where: { username },
        create: {
          username,
          passwordHash,
          nickname: `E2E b08 ${role}`,
          role,
          status: 'ACTIVE',
        },
        update: { passwordHash, role, status: 'ACTIVE' },
      });
      adminIds.push(row.id);
      return row;
    }

    async function login(username: string): Promise<string> {
      const res = await request(app.getHttpServer())
        .post(LOGIN)
        .send({ username, password: PWD })
        .expect(200);
      expect(res.body.code, `登录 ${username} 失败: ${res.body.message}`).toBe(
        0,
      );
      return res.body.data.token as string;
    }

    beforeAll(async () => {
      const moduleRef: TestingModule = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();

      app = moduleRef.createNestApplication();
      // ⚠️ 必须调用：全局前缀正是守卫区分 C/B 端的依据
      configureApp(app);
      await app.init();

      prisma = app.get(PrismaService);

      await upsertAdmin('SUPER_ADMIN', SUPER_NAME);
      await upsertAdmin('ADMIN', ADMIN_NAME);
      await upsertAdmin('CREATOR', CREATOR_NAME);

      superToken = await login(SUPER_NAME);
      adminToken = await login(ADMIN_NAME);
      creatorToken = await login(CREATOR_NAME);
    });

    afterAll(async () => {
      // 审计表 append-only + `admin_operation_log.adminUserId` 是 Restrict 外键：
      // 有审计行的账号**删不掉**，所以「置 DISABLED + 打乱密码」而不是删除
      if (adminIds.length > 0) {
        await prisma.adminUser.updateMany({
          where: { id: { in: adminIds } },
          data: { status: 'DISABLED', passwordHash: 'e2e-disabled-not-a-hash' },
        });
      }
      await app?.close();
    });

    // ────────────────────────── 权限（逐方法 @RequireRole）──────────────────────────

    it('未带 token → 20003；ADMIN 访问配置/日志/重算 → 20102', async () => {
      await request(app.getHttpServer())
        .get(`${API}/configs`)
        .expect(200)
        .expect((res) => expect(res.body.code).toBe(20003));

      for (const path of ['configs', 'logs']) {
        const res = await request(app.getHttpServer())
          .get(`${API}/${path}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .expect(200);
        expect(res.body.code, `${path} 不该对 ADMIN 放行`).toBe(20102);
      }

      const rebuild = await request(app.getHttpServer())
        .post(`${API}/stats/rebuild-counts`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ scope: 'comment' })
        .expect(200);
      expect(rebuild.body.code).toBe(20102);
    });

    it('日志接口**不存在**删除 / 修改方法（契约第七节验收）', async () => {
      for (const [method, path] of [
        ['delete', `${API}/logs`],
        ['put', `${API}/logs`],
      ] as const) {
        const res = await request(app.getHttpServer())
          [method](path)
          .set('Authorization', `Bearer ${superToken}`);
        expect([404, 405]).toContain(res.status);
        expect(res.body.code).toBe(10002);
      }
    });

    // ────────────────────────── 系统配置 ──────────────────────────

    it('配置列表：schema 全项，值已按类型转型，且带 source', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/configs`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      expect(res.body.code).toBe(0);
      const items = res.body.data as Array<{
        key: string;
        value: unknown;
        type: string;
        source: string;
      }>;
      const byKey = new Map(items.map((item) => [item.key, item]));

      const rate = byKey.get('coin_per_yuan');
      expect(rate).toBeDefined();
      // 转型真的发生了：库里的 Text 到这里必须是 number
      expect(typeof rate?.value).toBe('number');
      expect(rate?.type).toBe('int');
      expect(['DB', 'DEFAULT']).toContain(rate?.source);

      const flag = byKey.get('register_enabled');
      expect(typeof flag?.value).toBe('boolean');

      // 「库里缺 key 也照常返回默认值」—— 不能在列表里凭空少一项
      expect(byKey.has('comment_max_length')).toBe(true);
    });

    it('改配置：越界 → 21501、未登记 key → 21502，且**库里的值没变**', async () => {
      const key = 'default_free_episode_count';
      const before = await prisma.sysConfig.findUnique({ where: { key } });

      const tooBig = await request(app.getHttpServer())
        .put(`${API}/configs/${key}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ value: 999 })
        .expect(200);
      expect(tooBig.body.code).toBe(21501);

      const unknown = await request(app.getHttpServer())
        .put(`${API}/configs/not_a_real_key`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ value: '1' })
        .expect(200);
      expect(unknown.body.code).toBe(21502);

      const after = await prisma.sysConfig.findUnique({ where: { key } });
      // 被拒的请求必须**一行都没写**（本用例刻意不测成功路径：
      // 成功会改全站生效的配置，属于运营动作，不该由测试做）
      expect(after?.value).toBe(before?.value ?? null);
      expect(after?.updatedAt.getTime()).toBe(before?.updatedAt.getTime());
    });

    // ────────────────────────── 操作日志 ──────────────────────────

    it('日志查询分页 + 筛选（只读）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/logs?page=1&pageSize=2&action=REBUILD_COUNTS`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data.page).toBe(1);
      expect(res.body.data.pageSize).toBe(2);
      expect(Array.isArray(res.body.data.list)).toBe(true);
      expect(typeof res.body.data.total).toBe('number');

      // 空串筛选必须当「未选择」，不能报 10001（后台表格清空筛选的常态）
      const blank = await request(app.getHttpServer())
        .get(`${API}/logs?action=&targetType=&page=1&pageSize=1`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(blank.body.code).toBe(0);
    });

    // ────────────────────────── 看板：三角色范围 ──────────────────────────

    it('overview：超管 GLOBAL、ADMIN AUDIT、CREATOR OWN，无权字段是 null', async () => {
      const [sup, adm, cre] = await Promise.all([
        request(app.getHttpServer())
          .get(`${API}/stats/overview`)
          .set('Authorization', `Bearer ${superToken}`)
          .expect(200),
        request(app.getHttpServer())
          .get(`${API}/stats/overview`)
          .set('Authorization', `Bearer ${adminToken}`)
          .expect(200),
        request(app.getHttpServer())
          .get(`${API}/stats/overview`)
          .set('Authorization', `Bearer ${creatorToken}`)
          .expect(200),
      ]);

      expect(sup.body.code).toBe(0);
      expect(sup.body.data.scope).toBe('GLOBAL');
      expect(typeof sup.body.data.userTotal).toBe('number');
      expect(typeof sup.body.data.vipRevenueCents).toBe('number');
      expect(sup.body.data.myDramaCount).toBeNull();

      expect(adm.body.data.scope).toBe('AUDIT');
      expect(typeof adm.body.data.dramaOnline).toBe('number');
      expect(adm.body.data.userTotal).toBeNull();
      expect(adm.body.data.vipRevenueCents).toBeNull();

      expect(cre.body.data.scope).toBe('OWN');
      expect(typeof cre.body.data.myDramaCount).toBe('number');
      expect(cre.body.data.userTotal).toBeNull();
      expect(cre.body.data.pendingReports).toBeNull();
    });

    it('trend：日期桶是 Asia/Shanghai 日历日、缺失日期补 0、区间长度=days', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/stats/trend?metric=play&days=3`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      expect(res.body.code).toBe(0);
      const points = res.body.data as Array<{ date: string; value: number }>;
      expect(points).toHaveLength(3);
      for (const point of points) {
        expect(point.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(typeof point.value).toBe('number');
        expect(Number.isInteger(point.value)).toBe(true);
      }
      // 最后一个点是「今天（上海）」，且严格升序 —— 这一条同时证明 SQL 里的
      // `DATE_ADD(..., INTERVAL 8 HOUR)` 与 stats-time 的 +08:00 是同一口径
      expect(points[2]?.date).toBe(shanghaiDayKey(new Date()));
      const dates = points.map((p) => p.date);
      const sorted = points.map((p) => p.date).sort();
      expect(sorted).toEqual(dates);
    });

    it('trend：5 个 metric 都能跑通原生 SQL（GLOBAL）', async () => {
      for (const metric of ['play', 'user', 'revenue', 'unlock', 'comment']) {
        const res = await request(app.getHttpServer())
          .get(`${API}/stats/trend?metric=${metric}&days=2`)
          .set('Authorization', `Bearer ${superToken}`)
          .expect(200);
        expect(
          res.body.code,
          `metric=${metric} 失败: ${res.body.message}`,
        ).toBe(0);
        expect(res.body.data).toHaveLength(2);
      }
    });

    it('trend / top：CREATOR 与 ADMIN 的收入类指标 → 20102；非法 metric → 400', async () => {
      for (const token of [creatorToken, adminToken]) {
        const revenue = await request(app.getHttpServer())
          .get(`${API}/stats/trend?metric=revenue&days=1`)
          .set('Authorization', `Bearer ${token}`)
          .expect(200);
        expect(revenue.body.code).toBe(20102);
      }

      const badMetric = await request(app.getHttpServer())
        .get(`${API}/stats/trend?metric=nope`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(400);
      expect(badMetric.body.code).toBe(10001);
    });

    it('trend：days 是夹取不是报错（超上限按 90）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/stats/trend?metric=play&days=999`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data).toHaveLength(90);
    });

    it('top：播放榜结构与 CREATOR 的归属过滤', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/stats/top?metric=play&limit=3`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data.metric).toBe('play');
      expect(res.body.data.unit).toBe('count');
      expect(res.body.data.list.length).toBeLessThanOrEqual(3);
      for (const [index, row] of (
        res.body.data.list as Array<{ rank: number; value: number }>
      ).entries()) {
        expect(row.rank).toBe(index + 1);
        expect(typeof row.value).toBe('number');
      }

      const creatorTop = await request(app.getHttpServer())
        .get(`${API}/stats/top?metric=favorite&limit=5`)
        .set('Authorization', `Bearer ${creatorToken}`)
        .expect(200);
      expect(creatorTop.body.code).toBe(0);

      const revenueTop = await request(app.getHttpServer())
        .get(`${API}/stats/top?metric=revenue`)
        .set('Authorization', `Bearer ${creatorToken}`)
        .expect(200);
      expect(revenueTop.body.code).toBe(20102);
    });

    // ────────────────── 跨模块「资金边界」三处一致 ──────────────────

    /**
     * 「ADMIN 不看资金聚合」是**三处同时成立**的边界：`b06 /trade/stats`、
     * `b09 /income/*`、`b08` 看板的资金字段（`PERM.STATS_REVENUE`）。
     *
     * 这里用**真守卫链**验另外两处 —— 单测只断言装饰器元数据，不证明
     * 路由注册与守卫顺序；而边界漏一处也不会报错，只是收入页悄悄能打开。
     * 顺便把边界**另一侧**也钉住：订单明细仍对 ADMIN 放行（挡聚合、不挡明细）。
     */
    it('ADMIN：b06 收入聚合与 b09 收入页 → 20102，但**订单明细仍放行**', async () => {
      const tradeStats = await request(app.getHttpServer())
        .get('/api/admin/trade/stats')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(tradeStats.body.code, 'b06 /trade/stats 不该对 ADMIN 放行').toBe(
        20102,
      );

      for (const path of ['overview', 'dramas']) {
        const income = await request(app.getHttpServer())
          .get(`/api/admin/income/${path}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .expect(200);
        expect(income.body.code, `b09 /income/${path} 不该对 ADMIN 放行`).toBe(
          20102,
        );
      }

      const orders = await request(app.getHttpServer())
        .get('/api/admin/trade/vip-orders?page=1&pageSize=1')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(orders.body.code, '订单明细是 ADMIN+ 的日常动作').toBe(0);
    });

    it('超管能看 b06 收入聚合；创作者能看自己的 b09 收入页', async () => {
      const stats = await request(app.getHttpServer())
        .get('/api/admin/trade/stats')
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(stats.body.code).toBe(0);

      const creatorIncome = await request(app.getHttpServer())
        .get('/api/admin/income/overview')
        .set('Authorization', `Bearer ${creatorToken}`)
        .expect(200);
      expect(
        creatorIncome.body.code,
        `创作者看自己的账失败: ${creatorIncome.body.message}`,
      ).toBe(0);
    });

    // ────────────────────────── 重算（唯一会写库的用例）──────────────────────────

    it('rebuild-counts：三条 UPDATE ... JOIN 能真跑（幂等对账）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/stats/rebuild-counts`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ scope: 'all' })
        .expect(200);

      expect(res.body.code, `重算失败: ${res.body.message}`).toBe(0);
      const data = res.body.data as Record<string, number | string>;
      expect(data.scope).toBe('all');
      for (const field of ['dramaFixed', 'episodeFixed', 'commentFixed']) {
        expect(typeof data[field]).toBe('number');
        expect(data[field] as number).toBeGreaterThanOrEqual(0);
      }
      expect(typeof data.elapsedMs).toBe('number');

      // 幂等：紧接着再跑一次，第二次不该再修出新的行
      const again = await request(app.getHttpServer())
        .post(`${API}/stats/rebuild-counts`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ scope: 'all' })
        .expect(200);
      expect(again.body.code).toBe(0);
      expect(again.body.data.dramaFixed).toBe(0);
      expect(again.body.data.episodeFixed).toBe(0);
      expect(again.body.data.commentFixed).toBe(0);
    });
  },
);
