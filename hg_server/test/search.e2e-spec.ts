import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import type { CurrentUserEntity } from '../src/common/auth/current-actor.js';
import { SensitiveWordService } from '../src/common/config/sensitive-word.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SearchQueryDto } from '../src/modules/user/search/dto/search.dto.js';
import { SearchService } from '../src/modules/user/search/search.service.js';
import { ensureAnchorAdmin, randomPassword } from './support/fixtures.js';

/**
 * `c08-search` e2e。
 *
 * 【为什么这个 spec 要**自建数据**】
 * 现网只有 1 部剧（4485「你好少年」），而「完全匹配 > 前缀匹配 > 播放量」
 * 这条**三档排序**必须有 3 部以上可控的剧才验得出来（还要有 1 部只命中
 * `description` 的、1 部未上线的做反例）。所以 `beforeAll` 自建 5 部剧，
 * `afterAll` 按登记的 id **删净**；不改任何生产数据。
 *
 * 【限流预算】
 * `GET /search` 是 30 次/分/IP，本文件所有请求同源同 IP。所以：
 * - HTTP 上只打 ~18 次（全部断言都在下面这张清单里）
 * - 「25 个不同词 → 只留 20 条」这一段**直接调 `SearchService`**（真实库、绕开限流），
 *   否则 25 次搜索会把这一分钟的额度用光、后面的用例全变 429。
 * - `21101` 的边界（第 31 次）在交付报告的**独立 curl 打满**里验证，不占本文件的额度。
 *
 * 【敏感词缓存】
 * `SensitiveWordService` 的词库有 60 秒兜底缓存，**直接往库里插词它看不见**。
 * 插完必须调 `invalidate()`（这正是 `b07` 写完词库要做的事），否则这条用例是假绿。
 */
describe('UserSearch (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let sensitive: SensitiveWordService;
  let search: SearchService;

  const API = '/api/user/search';

  const stamp = Date.now().toString(36);

  /** 三档排序用的关键词（带时间戳，避免和真实数据撞） */
  const KEYWORD = `搜测${stamp}`;
  /** BLOCK 级屏蔽词（同样带时间戳，跑完全删） */
  const BLOCK_WORD = `屏蔽测${stamp}`;

  const USERNAME = `search_e2e_${stamp}`;
  const PASSWORD = randomPassword();

  /** 本文件建的所有剧 / 词 —— **先登记，跑完删净** */
  const createdDramaIds: number[] = [];
  const createdSensitiveWordIds: number[] = [];

  let token = '';
  let userId = 0;

  async function createDrama(input: {
    title: string;
    description?: string | null;
    playCount?: number;
    shelfStatus?: 'ONLINE' | 'OFFLINE';
    auditStatus?: 'APPROVED' | 'PENDING';
    creatorId: number;
  }): Promise<number> {
    const row = await prisma.drama.create({
      data: {
        title: input.title,
        cover: `cover/e2e-${stamp}/${createdDramaIds.length}.jpg`,
        description: input.description ?? null,
        categoryId: null,
        creatorId: input.creatorId,
        episodePriceCoin: 8,
        auditStatus: input.auditStatus ?? 'APPROVED',
        shelfStatus: input.shelfStatus ?? 'ONLINE',
        playCount: input.playCount ?? 0,
        publishedAt: new Date(),
      },
      select: { id: true },
    });
    // 「先登记，后断言」：create 一返回就登记，后面断言失败也不会留下脏数据。
    // ⚠️ 顺序即断言顺序（`createdDramaIds.slice(0, 5)` 在下面按位取用）
    createdDramaIds.push(row.id);
    return row.id;
  }

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    // ⚠️ 必须调 —— 全局前缀 `/api` 是守卫区分 C/B 端的依据
    configureApp(app);
    await app.init();

    prisma = app.get(PrismaService);
    sensitive = app.get(SensitiveWordService);
    search = app.get(SearchService);

    // 剧的 `creatorId` 必填 → 自建一个锚点 admin（seed 不再创建超管）
    const creator = await ensureAnchorAdmin(prisma);

    // 四部用于排序断言的剧（关键词相同、档位/播放量刻意错开）
    await createDrama({
      title: KEYWORD, // ① 完全匹配，播放量最低
      playCount: 1,
      creatorId: creator.id,
    });
    await createDrama({
      title: `${KEYWORD}甲`, // ② 前缀匹配，播放量中等
      playCount: 5_000,
      creatorId: creator.id,
    });
    await createDrama({
      title: `乙${KEYWORD}`, // ③ 仅包含，播放量最高（用来证明「不是按播放量排」）
      playCount: 99_999,
      creatorId: creator.id,
    });
    await createDrama({
      title: `丙剧${stamp}`, // ④ 标题不含关键词，只命中 description
      description: `简介里出现${KEYWORD}`,
      playCount: 1,
      creatorId: creator.id,
    });
    // 反例：同样命中关键词，但**未上线**（shelfStatus=OFFLINE）→ 绝不能出现在结果里
    await createDrama({
      title: `${KEYWORD}丁`,
      playCount: 999_999,
      shelfStatus: 'OFFLINE',
      creatorId: creator.id,
    });

    // 测试用户：用注册接口（顺带拿到 token），跑完删号
    const reg = await request(app.getHttpServer())
      .post('/api/user/auth/register')
      .send({ username: USERNAME, password: PASSWORD });
    expect(reg.body.code, `注册测试账号失败：${JSON.stringify(reg.body)}`).toBe(
      0,
    );
    token = reg.body.data.token as string;
    userId = reg.body.data.user.id as number;

    // BLOCK 级屏蔽词；插完**必须**让缓存失效，否则 isBlocked 看不到它
    const word = await prisma.sensitiveWord.create({
      data: { word: BLOCK_WORD, level: 'BLOCK' },
      select: { id: true },
    });
    createdSensitiveWordIds.push(word.id);
    await sensitive.invalidate();
  });

  afterAll(async () => {
    // ⚠️ 按外键方向清理（引用方先删）。**列全**：注册接口会建 `coin_account`
    //    行，漏任何一张引用 `user` 的表都会让最后那句 `user.deleteMany` 撞外键，
    //    整个 afterAll 崩掉 → 自建用户与剧留在库里（实测踩过）。
    await prisma.searchHistory.deleteMany({ where: { userId } });
    await prisma.playHistory.deleteMany({ where: { userId } });
    await prisma.userFavorite.deleteMany({ where: { userId } });
    await prisma.userLike.deleteMany({ where: { userId } });
    await prisma.commentLike.deleteMany({ where: { userId } });
    await prisma.comment.deleteMany({ where: { userId } });
    await prisma.report.deleteMany({ where: { reporterId: userId } });
    await prisma.coinLedger.deleteMany({ where: { userId } });
    await prisma.episodeUnlock.deleteMany({ where: { userId } });
    await prisma.vipOrder.deleteMany({ where: { userId } });
    await prisma.coinOrder.deleteMany({ where: { userId } });
    await prisma.coinAccount.deleteMany({ where: { userId } });
    await prisma.userDevice.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.sensitiveWord.deleteMany({
      where: { id: { in: createdSensitiveWordIds } },
    });
    // 让进程内的词库缓存忘掉刚删的词（不影响别的 spec，但保持干净）
    await sensitive.invalidate();
    // 自建的剧没有任何从属数据（无剧集/标签/收藏）→ 直接删
    await prisma.drama.deleteMany({ where: { id: { in: createdDramaIds } } });
    await app?.close();
  });

  const authed = (r: request.Test): request.Test =>
    r.set('Authorization', `Bearer ${token}`);

  /** 取某关键词在结果里的 id 顺序 */
  async function searchIds(q: string, withToken = true): Promise<number[]> {
    const req = request(app.getHttpServer())
      .get(API)
      .query({ q, pageSize: 50 });
    const res = await (withToken ? authed(req) : req);
    expect(res.body.code, JSON.stringify(res.body)).toBe(0);
    return res.body.data.list.map((d: { id: number }) => d.id);
  }

  // ────────────────────────── 热搜（公开） ──────────────────────────

  describe('GET /search/hot（公开）', () => {
    it('匿名可取，返回裸数组，元素只有 word / sort（**无 id/status**）', async () => {
      const expected = await prisma.searchHotWord.findMany({
        where: { status: 'ENABLED' },
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        select: { word: true, sort: true },
      });

      const res = await request(app.getHttpServer()).get(`${API}/hot`);

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toEqual(expected);
      for (const hot of res.body.data) {
        expect(Object.keys(hot).sort()).toEqual(['sort', 'word']);
      }
    });

    it('带坏 token 也能取（`@Public()`，不是 `@OptionalAuth()`）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/hot`)
        .set('Authorization', 'Bearer not-a-real-token');
      expect(res.body.code).toBe(0);
    });
  });

  // ────────────────────────── 搜索：匹配与排序 ──────────────────────────

  describe('GET /search：两列匹配 + 三档排序', () => {
    it('⚠️ 命中 `title` 与 `description` 两列（只搜标题会漏掉「丙剧」）', async () => {
      const ids = await searchIds(KEYWORD, false);

      // 4 部自建剧里：3 部标题命中 + 1 部仅 description 命中
      // （第 5 部是 OFFLINE 反例，必须不在）
      const titleMatched = await prisma.drama.findMany({
        where: { id: { in: ids }, title: { contains: KEYWORD } },
        select: { id: true },
      });
      const onlyDescription = await prisma.drama.findFirst({
        where: {
          id: { in: ids },
          title: { not: { contains: KEYWORD } },
          description: { contains: KEYWORD },
        },
        select: { id: true },
      });

      expect(titleMatched).toHaveLength(3);
      expect(onlyDescription).not.toBeNull();
      expect(ids).toContain(onlyDescription!.id);
    });

    it('⚠️ 三档排序：完全匹配 > 前缀匹配 > 播放量倒序（播放量最高的「仅包含」也不能插队）', async () => {
      const ids = await searchIds(KEYWORD, false);

      const [exact, prefix, contains, descOnly, offline] = await Promise.all(
        createdDramaIds.slice(0, 5).map((id) =>
          prisma.drama.findUnique({
            where: { id },
            select: { id: true, title: true, playCount: true },
          }),
        ),
      );

      // 顺序必须正好是：完全匹配 → 前缀匹配 → 仅包含（99_999 播放）→ 仅 description
      expect(ids.slice(0, 4)).toEqual([
        exact!.id,
        prefix!.id,
        contains!.id,
        descOnly!.id,
      ]);
      // 反例：未上线的那部（播放量 999_999，全场最高）不在结果里
      expect(ids).not.toContain(offline!.id);
    });

    it('⚠️ 只返回可见剧：未上线（OFFLINE）的剧不出现，即使它命中关键词', async () => {
      const ids = await searchIds(KEYWORD, false);
      const rows = await prisma.drama.findMany({
        where: { id: { in: ids } },
        select: { id: true, auditStatus: true, shelfStatus: true },
      });

      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.auditStatus).toBe('APPROVED');
        expect(row.shelfStatus).toBe('ONLINE');
      }
      // 自建的 OFFLINE 那部按标题一定命中关键词，却必须缺席
      const offline = await prisma.drama.findFirst({
        where: { id: { in: createdDramaIds }, shelfStatus: 'OFFLINE' },
        select: { id: true, title: true },
      });
      expect(offline).not.toBeNull();
      expect(offline!.title).toContain(KEYWORD);
      expect(ids).not.toContain(offline!.id);
    });

    it('卡片字段与 c03 的列表同构，且 cover 是**带签名的绝对 URL**', async () => {
      const res = await request(app.getHttpServer())
        .get(API)
        .query({ q: KEYWORD, pageSize: 50 });
      const list = res.body.data.list;

      expect(list.length).toBeGreaterThan(0);
      for (const card of list) {
        expect(Object.keys(card).sort()).toEqual(
          [
            'categoryName',
            'cover',
            'description',
            'favoriteCount',
            'finishStatus',
            'freeEpisodeCount',
            'id',
            'likeCount',
            'playCount',
            'title',
            'totalEpisodes',
          ].sort(),
        );
        expect(card.cover).toMatch(/^https?:\/\//);
      }
      expect(res.text).not.toContain('videoUrl');
    });

    it('分页是页码型（无 totalPages），total 是匹配总数', async () => {
      const res = await request(app.getHttpServer())
        .get(API)
        .query({ q: KEYWORD, page: 1, pageSize: 2 });

      expect(Object.keys(res.body.data).sort()).toEqual([
        'list',
        'page',
        'pageSize',
        'total',
      ]);
      expect(res.body.data.list).toHaveLength(2);
      expect(res.body.data.total).toBeGreaterThanOrEqual(4);
      expect(res.body.data).not.toHaveProperty('totalPages');
    });

    it('搜不到的词 → 空列表 + total 0（HTTP 200，不是错误）', async () => {
      const res = await request(app.getHttpServer())
        .get(API)
        .query({ q: `不存在的词${stamp}` });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.list).toEqual([]);
      expect(res.body.data.total).toBe(0);
    });

    it('⚠️ `q=%`（纯符号）→ 空结果，**不能变成全表匹配**', async () => {
      const res = await request(app.getHttpServer()).get(API).query({ q: '%' });

      expect(res.body.code).toBe(0);
      expect(res.body.data.list).toEqual([]);
      expect(res.body.data.total).toBe(0);
    });

    it('`q` 缺失 → 400 + 10001（参数校验）', async () => {
      const res = await request(app.getHttpServer()).get(API);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(10001);
    });
  });

  // ────────────────────────── 搜索历史 ──────────────────────────

  describe('搜索历史（需登录）', () => {
    it('⚠️ 匿名搜索**不记历史**；`GET/DELETE /history` 匿名 → 20003', async () => {
      const before = await prisma.searchHistory.count({ where: { userId } });

      await searchIds(KEYWORD, false);

      expect(await prisma.searchHistory.count({ where: { userId } })).toBe(
        before,
      );

      const get = await request(app.getHttpServer()).get(`${API}/history`);
      expect(get.body.code).toBe(20003);

      const del = await request(app.getHttpServer()).delete(`${API}/history`);
      expect(del.body.code).toBe(20003);

      // ⚠️ `@OptionalAuth()` 的语义：坏 token **不降级匿名**（20003）
      const badToken = await request(app.getHttpServer())
        .get(API)
        .query({ q: KEYWORD })
        .set('Authorization', 'Bearer not-a-real-token');
      expect(badToken.body.code).toBe(20003);
    });

    it('⚠️ 空词 `q=` → 空结果且**不记历史**', async () => {
      const before = await prisma.searchHistory.count({ where: { userId } });

      const res = await authed(
        request(app.getHttpServer()).get(API).query({ q: '   ' }),
      );

      expect(res.body.code).toBe(0);
      expect(res.body.data.total).toBe(0);
      expect(await prisma.searchHistory.count({ where: { userId } })).toBe(
        before,
      );
    });

    it('登录搜索 → 历史出现该词（字段 id/keyword/createdAt，**无 userId**）', async () => {
      await searchIds(KEYWORD, true);

      const res = await authed(
        request(app.getHttpServer()).get(`${API}/history`),
      );

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(Array.isArray(res.body.data)).toBe(true);
      const hit = res.body.data.find(
        (h: { keyword: string }) => h.keyword === KEYWORD,
      );
      expect(hit).toBeTruthy();
      expect(Object.keys(hit).sort()).toEqual(['createdAt', 'id', 'keyword']);
      expect(hit).not.toHaveProperty('userId');
      // createdAt 是 ISO 8601 UTC 字符串
      expect(hit.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    });

    it('⚠️ 连续搜同一个词 3 次 → 历史里只有 1 条（先删后插去重）', async () => {
      const kw = `重复词${stamp}`;
      for (let i = 0; i < 3; i++) await searchIds(kw, true);

      const rows = await prisma.searchHistory.findMany({
        where: { userId, keyword: kw },
      });
      expect(rows).toHaveLength(1);
    });

    // ⚠️ 这里给足超时：25 次串行「搜索 + 写历史 + 裁剪」在**远程** MySQL 上是
    //    上百次往返，30 秒（文件级默认）实测不够 —— 而且超时**不会取消已经发起的
    //    异步写入**，后台会继续插历史行、把 afterAll 的清理成果又破坏掉。
    it(
      '⚠️ 超过 20 条 → **删最旧的**，只保留最近 20（不是拒绝写入）',
      { timeout: 120_000 },
      async () => {
        // ⚠️ 这一段直接调 Service：25 次 HTTP 会把 30/min 的额度打光，
        //    后面的用例会集体变 429。被验的是「写历史 + 裁剪」这条逻辑，
        //    与限流无关（限流的 21101 另有独立 HTTP 验证）。
        const query = plainToInstance(SearchQueryDto, {
          q: KEYWORD,
          page: 1,
          pageSize: 20,
        });
        const words = Array.from(
          { length: 25 },
          (_, i) => `批量词${stamp}_${i}`,
        );
        for (const w of words) {
          await search.search(
            w,
            { id: userId } as unknown as CurrentUserEntity,
            query,
          );
        }

        const rows = await prisma.searchHistory.findMany({
          where: { userId },
          select: { keyword: true },
        });
        expect(rows.length).toBeLessThanOrEqual(20);

        const kept = new Set(rows.map((r) => r.keyword));
        // 最近 20 个词都在
        for (const w of words.slice(-20)) expect(kept.has(w), w).toBe(true);
        // 最早的 5 个词已被删（「删最旧」而不是「拒绝写入」）
        for (const w of words.slice(0, 5)) expect(kept.has(w), w).toBe(false);

        // GET /history 也只返回 20 条
        const res = await authed(
          request(app.getHttpServer()).get(`${API}/history`),
        );
        expect(res.body.data).toHaveLength(20);
      },
    );

    it('⚠️ 命中 BLOCK 屏蔽词 → 空结果，且 `search_history` **没有**这个词', async () => {
      const res = await authed(
        request(app.getHttpServer()).get(API).query({ q: BLOCK_WORD }),
      );

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.list).toEqual([]);
      expect(res.body.data.total).toBe(0);

      // 红线：命中屏蔽词还写库 == 把违规词存进用户历史
      const rows = await prisma.searchHistory.findMany({
        where: { userId, keyword: BLOCK_WORD },
      });
      expect(rows).toHaveLength(0);
    });

    it('⚠️ 清空历史：幂等，之后 `GET /history` 返回 `[]`', async () => {
      const first = await authed(
        request(app.getHttpServer()).delete(`${API}/history`),
      );
      expect(first.status).toBe(200);
      expect(first.body.code).toBe(0);
      expect(first.body.data).toEqual({ ok: true });

      const after = await authed(
        request(app.getHttpServer()).get(`${API}/history`),
      );
      expect(after.body.data).toEqual([]);

      // 再删一次（幂等）：没有历史也成功
      const second = await authed(
        request(app.getHttpServer()).delete(`${API}/history`),
      );
      expect(second.body.code).toBe(0);
      expect(second.body.data).toEqual({ ok: true });
    });
  });
});
