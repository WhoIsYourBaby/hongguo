import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * `c03-content`（C 端内容查询）e2e。
 *
 * 与其它 spec 不同，**本轮是只读的** —— c03 的 5 个接口全部只读（收藏/点赞/
 * 评论的写操作在 c06），所以这里不造任何数据、也不需要在 `afterAll` 清理。
 * 断言直接打在**真实库**上（`docs/c03-content.md` 的口径只有在真库上才成立）。
 *
 * 覆盖的重点，逐条对应 §七验收标准：
 *
 * 1. **全文没有 `videoUrl`**（§5.1）—— 用原始响应文本断言，避免只看字段名漏掉嵌套
 * 2. **只返回已上线已过审的剧**（§5.3）：列表与详情两头都验
 * 3. **未过审的增量集不出现在 `episodes`**（§5.4），且**不按 `totalEpisodes` 补齐**
 * 4. **未登录 `isFavorite` 是 `null`**（不是 `false`）
 * 5. **`/dramas?sort=hot` 第 1 条 === `/rankings?type=hot` 第 1 条**（§2.2 与 §5.5 不漂移）
 * 6. 非法 `sort` / 缺失 `type` → `10001` + HTTP 400
 * 7. `@OptionalAuth()` 的语义：坏 token **不降级匿名**（20003），
 *    而 `categories` / `tags` / `rankings` 是 `@Public()`（带坏 token 也能过）
 *
 * 【前置数据】剧 `4485`「你好少年」必须存在且 APPROVED + ONLINE。
 * 这是任务卡登记的本轮验收数据；缺失时 `beforeAll` 会**明确失败**，
 * 而不是让断言在模糊的 20601 上翻车。
 */
// ⚠️ `hookTimeout` 不能写在 `describe` 的 options 里（vitest 4 的 SuiteOptions
//    没有它，写了被静默忽略，还会让 `tsc --noEmit` 变红）。
//    超时由 `vitest.config.e2e.ts` 统一设置。
describe('UserContent (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const API = '/api/user/content';

  /** 任务卡登记的验收剧：APPROVED + ONLINE，freeEpisodeCount=1，episodePriceCoin=38 */
  const DRAMA_ID = 4485;

  /** `/dramas` 的 list[] 与 `/rankings` 的元素**逐个字段相同** */
  const CARD_KEYS = [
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
  ].sort();

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    // ⚠️ 必须调 —— 全局前缀 `/api` 是守卫区分 C/B 端的依据
    configureApp(app);
    await app.init();

    prisma = app.get(PrismaService);

    const fixture = await prisma.drama.findFirst({
      where: { id: DRAMA_ID, auditStatus: 'APPROVED', shelfStatus: 'ONLINE' },
      select: { id: true, freeEpisodeCount: true },
    });
    if (!fixture) {
      throw new Error(
        `e2e 前置数据缺失：剧 ${DRAMA_ID} 不存在或不是 APPROVED + ONLINE。` +
          '请先按任务卡准备验收数据（docs/s00-common.md 10.1）。',
      );
    }
  });

  afterAll(async () => {
    // 只读 spec，没有要清理的数据；关掉 Nest 以释放数据库连接
    await app?.close();
  });

  // ────────────────────────── 分类 / 标签 ──────────────────────────

  describe('GET /categories（公开、裸数组）', () => {
    it('匿名可访问，返回全部 ENABLED 分类，排序 sort ASC, id ASC', async () => {
      const expected = await prisma.category.findMany({
        where: { status: 'ENABLED' },
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        select: { id: true, sort: true },
      });

      const res = await request(app.getHttpServer()).get(`${API}/categories`);

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(Array.isArray(res.body.data)).toBe(true);
      // 本轮验收数据：10 个分类
      expect(res.body.data.map((c: { id: number }) => c.id)).toEqual(
        expected.map((c) => c.id),
      );
      expect(res.body.data.map((c: { sort: number }) => c.sort)).toEqual(
        expected.map((c) => c.sort),
      );
    });

    it('元素字段只有 id/name/icon/sort —— **不返回 status**', async () => {
      const res = await request(app.getHttpServer()).get(`${API}/categories`);

      for (const category of res.body.data) {
        expect(Object.keys(category).sort()).toEqual([
          'icon',
          'id',
          'name',
          'sort',
        ]);
      }
    });
  });

  describe('GET /tags（公开、裸数组）', () => {
    it('匿名可访问，返回全部 ENABLED 标签', async () => {
      const expected = await prisma.tag.findMany({
        where: { status: 'ENABLED' },
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });

      const res = await request(app.getHttpServer()).get(`${API}/tags`);

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.map((t: { id: number }) => t.id)).toEqual(
        expected.map((t) => t.id),
      );
    });

    it('⚠️ 元素**没有 `icon` 字段**（tag 表无该列，也不许 null 占位）', async () => {
      const res = await request(app.getHttpServer()).get(`${API}/tags`);

      for (const tag of res.body.data) {
        expect(Object.keys(tag).sort()).toEqual(['id', 'name', 'sort']);
        expect(tag).not.toHaveProperty('icon');
      }
    });
  });

  // ────────────────────────── 剧列表 ──────────────────────────

  describe('GET /dramas（可选登录）', () => {
    it('匿名可访问；响应是 {list,total,page,pageSize}，**没有 totalPages**', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ page: 1, pageSize: 5 });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(Object.keys(res.body.data).sort()).toEqual([
        'list',
        'page',
        'pageSize',
        'total',
      ]);
      expect(res.body.data.page).toBe(1);
      expect(res.body.data.pageSize).toBe(5);
      expect(res.body.data.list.length).toBeLessThanOrEqual(5);
    });

    it('⚠️ 只返回已上线已过审的剧（逐条回库核对）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ pageSize: 100 });

      expect(res.body.code).toBe(0);
      const ids = res.body.data.list.map((d: { id: number }) => d.id);
      expect(ids.length).toBeGreaterThan(0);

      const rows = await prisma.drama.findMany({
        where: { id: { in: ids } },
        select: { id: true, auditStatus: true, shelfStatus: true },
      });
      // 列表里的 id 必须全部真实存在
      expect(rows).toHaveLength(ids.length);
      for (const row of rows) {
        expect(row.auditStatus).toBe('APPROVED');
        expect(row.shelfStatus).toBe('ONLINE');
      }
    });

    it('卡片字段与契约一一对应（无 videoUrl、无单集定价）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ pageSize: 3 });

      expect(res.text).not.toContain('videoUrl');
      for (const card of res.body.data.list) {
        expect(Object.keys(card).sort()).toEqual(CARD_KEYS);
      }
    });

    it('越界 page 是**空列表**而不是报错（夹取口径，回显请求值）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ page: 999_999, pageSize: 20 });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.list).toEqual([]);
      expect(res.body.data.page).toBe(999_999);
      expect(typeof res.body.data.total).toBe('number');
    });

    it('pageSize 超上限 100 被夹取（不报错）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ pageSize: 9999 });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.pageSize).toBe(100);
      expect(res.body.data.list.length).toBeLessThanOrEqual(100);
    });

    it('categoryId 生效（返回项的 categoryId 全部一致，total 与库内 count 相符）', async () => {
      const fixture = await prisma.drama.findFirst({
        where: {
          auditStatus: 'APPROVED',
          shelfStatus: 'ONLINE',
          categoryId: { not: null },
        },
        select: { categoryId: true },
      });
      // 可见剧必有分类（b03 提交审核时校验 20407）
      expect(fixture?.categoryId).toBeTruthy();
      const categoryId = fixture!.categoryId!;

      const res = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ categoryId, pageSize: 100 });

      expect(res.body.code).toBe(0);
      expect(res.body.data.list.length).toBeGreaterThan(0);

      const expectedTotal = await prisma.drama.count({
        where: {
          auditStatus: 'APPROVED',
          shelfStatus: 'ONLINE',
          categoryId,
        },
      });
      expect(res.body.data.total).toBe(expectedTotal);

      const rows = await prisma.drama.findMany({
        where: { id: { in: res.body.data.list.map((d: { id: number }) => d.id) } },
        select: { categoryId: true },
      });
      for (const row of rows) expect(row.categoryId).toBe(categoryId);
    });

    it('tagId 生效（返回项都带该标签）；不存在的 tagId → 空列表', async () => {
      const link = await prisma.dramaTag.findFirst({
        where: {
          drama: { auditStatus: 'APPROVED', shelfStatus: 'ONLINE' },
        },
        select: { tagId: true },
      });

      if (link) {
        const res = await request(app.getHttpServer())
          .get(`${API}/dramas`)
          .query({ tagId: link.tagId, pageSize: 100 });

        expect(res.body.code).toBe(0);
        const ids = res.body.data.list.map((d: { id: number }) => d.id);
        const tagged = await prisma.dramaTag.findMany({
          where: { tagId: link.tagId, dramaId: { in: ids } },
          select: { dramaId: true },
        });
        expect(tagged.map((t) => t.dramaId).sort()).toEqual([...ids].sort());
      }

      // `tag` 表当前可能是空的 —— 用一个必然不存在的 id 钉住「过滤真的下推到了 SQL」
      const none = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ tagId: 2_000_000_000 });
      expect(none.body.code).toBe(0);
      expect(none.body.data.list).toEqual([]);
      expect(none.body.data.total).toBe(0);
    });

    it('⚠️ sort 与榜单同口径：`/dramas?sort=hot` 第 1 条 === `/rankings?type=hot` 第 1 条', async () => {
      const list = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ sort: 'hot', page: 1, pageSize: 1 });
      const ranking = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'hot', limit: 1 });

      expect(list.body.data.list.length).toBeGreaterThan(0);
      expect(ranking.body.data.length).toBeGreaterThan(0);
      expect(list.body.data.list[0].id).toBe(ranking.body.data[0].id);
    });

    it('⚠️ sort=newest 与 type=newest 同样一致（`newest` 不是后台口径）', async () => {
      const list = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ sort: 'newest', page: 1, pageSize: 1 });
      const ranking = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'newest', limit: 1 });

      expect(list.body.data.list[0].id).toBe(ranking.body.data[0].id);
    });

    it('⚠️ 非法 sort → HTTP 400 + 10001（不是静默回落 default）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ sort: 'xxx' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(10001);
      expect(res.body.data).toHaveProperty('sort');
    });

    it('`rising` / `finished` 不是列表的合法 sort（榜单专有维度）', async () => {
      for (const sort of ['rising', 'finished']) {
        const res = await request(app.getHttpServer())
          .get(`${API}/dramas`)
          .query({ sort });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe(10001);
      }
    });
  });

  // ────────────────────────── 剧详情 ──────────────────────────

  describe('GET /dramas/:id（可选登录）', () => {
    it('匿名可访问；⚠️ 整个响应体里没有 videoUrl / hlsKey / 播放地址', async () => {
      const res = await request(app.getHttpServer()).get(
        `${API}/dramas/${DRAMA_ID}`,
      );

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.text).not.toContain('videoUrl');
      expect(res.text).not.toContain('hlsKey');
      expect(res.text).not.toContain('m3u8');
    });

    it('详情字段与契约一致（含 tags / creatorName / episodePriceCoin）', async () => {
      const res = await request(app.getHttpServer()).get(
        `${API}/dramas/${DRAMA_ID}`,
      );
      const data = res.body.data;

      expect(data.id).toBe(DRAMA_ID);
      expect(typeof data.title).toBe('string');
      expect(typeof data.cover).toBe('string');
      expect(data.episodePriceCoin).toBe(38);
      expect(typeof data.creatorName).toBe('string');
      expect(data.tags.length).toBeGreaterThanOrEqual(0);
      for (const tag of data.tags) {
        // ⚠️ tags 元素只有 id / name（tag 表没有 icon）
        expect(Object.keys(tag).sort()).toEqual(['id', 'name']);
      }
    });

    it('⚠️ 详情 `favoriteCount`：存在、整数、与列表卡片及库内**同源同值**', async () => {
      const detail = await request(app.getHttpServer()).get(
        `${API}/dramas/${DRAMA_ID}`,
      );
      const list = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .query({ pageSize: 100 });

      const data = detail.body.data;

      // 是数字且非 null（`null` 语义只属于 isFavorite）
      expect(typeof data.favoriteCount).toBe('number');
      expect(Number.isInteger(data.favoriteCount)).toBe(true);

      // 与库内 `drama.favorite_count` 一致
      const row = await prisma.drama.findUnique({
        where: { id: DRAMA_ID },
        select: { favoriteCount: true },
      });
      expect(data.favoriteCount).toBe(row!.favoriteCount);

      // 与列表卡片同源同值（同一列，两个出口）
      const card = list.body.data.list.find(
        (d: { id: number }) => d.id === DRAMA_ID,
      );
      expect(card).toBeTruthy();
      expect(card.favoriteCount).toBe(data.favoriteCount);
    });

    it('详情响应字段集合与契约 §2 示例逐个一致（多一个少一个都算违约）', async () => {
      const res = await request(app.getHttpServer()).get(
        `${API}/dramas/${DRAMA_ID}`,
      );

      expect(Object.keys(res.body.data).sort()).toEqual(
        [
          'id',
          'title',
          'cover',
          'description',
          'categoryId',
          'categoryName',
          'tags',
          'totalEpisodes',
          'freeEpisodeCount',
          'episodePriceCoin',
          // ⚠️ 会员折扣（2026-10 剧级会员折扣）：原价 + 折后价，两个都要在契约里
          'vipDiscount',
          'vipPriceCoin',
          'finishStatus',
          'playCount',
          'favoriteCount',
          'isFavorite',
          'creatorName',
          'resumeEpisodeId',
          'resumeProgressMs',
          'episodes',
        ].sort(),
      );
    });

    it('⚠️ 未登录 `isFavorite` 是 `null`（不是 false）；resume 为 null', async () => {
      const res = await request(app.getHttpServer()).get(
        `${API}/dramas/${DRAMA_ID}`,
      );

      expect(res.body.data.isFavorite).toBeNull();
      expect(res.body.data.resumeEpisodeId).toBeNull();
      expect(res.body.data.resumeProgressMs).toBeNull();
    });

    it('⚠️ 未登录 `episodes[].isLiked` 是 `null`（不是 false）—— 点赞动作的初值来源', async () => {
      const res = await request(app.getHttpServer()).get(
        `${API}/dramas/${DRAMA_ID}`,
      );
      const episodes = res.body.data.episodes as {
        isLiked: unknown;
        likeCount: unknown;
      }[];

      expect(episodes.length).toBeGreaterThan(0);
      for (const ep of episodes) {
        // `null` 才能让客户端区分「没登录」与「没点赞」；给 `false` 会渲染成「未点赞」
        expect(ep.isLiked).toBeNull();
        // 对照：`likeCount` 是**社会证明**，与登录态无关，恒为整数（不是 null）
        expect(typeof ep.likeCount).toBe('number');
      }
    });

    it('episodes 元素字段集合与契约一致（含 isLiked，多一个少一个都算违约）', async () => {
      const res = await request(app.getHttpServer()).get(
        `${API}/dramas/${DRAMA_ID}`,
      );
      const first = (res.body.data.episodes as Record<string, unknown>[])[0]!;

      expect(Object.keys(first).sort()).toEqual(
        [
          'id',
          'epNo',
          'title',
          'durationMs',
          'isFree',
          'likeCount',
          'commentCount',
          'isLiked',
          'canPlay',
        ].sort(),
      );
    });

    it('⚠️ episodes 只含 ONLINE 的集，按 epNo 升序，且与库内 ONLINE 集数一致', async () => {
      const res = await request(app.getHttpServer()).get(
        `${API}/dramas/${DRAMA_ID}`,
      );
      const episodes = res.body.data.episodes;

      const epNos = episodes.map((e: { epNo: number }) => e.epNo);
      expect(epNos).toEqual([...epNos].sort((a, b) => a - b));

      const rows = await prisma.dramaEpisode.findMany({
        where: { id: { in: episodes.map((e: { id: number }) => e.id) } },
        select: { id: true, shelfStatus: true },
      });
      expect(rows).toHaveLength(episodes.length);
      for (const row of rows) expect(row.shelfStatus).toBe('ONLINE');

      const onlineCount = await prisma.dramaEpisode.count({
        where: { dramaId: DRAMA_ID, shelfStatus: 'ONLINE' },
      });
      expect(episodes).toHaveLength(onlineCount);
    });

    it('⚠️ totalEpisodes 可能大于 episodes.length，**不补齐数组**', async () => {
      const res = await request(app.getHttpServer()).get(
        `${API}/dramas/${DRAMA_ID}`,
      );
      const { totalEpisodes, episodes } = res.body.data;

      // 数组长度由「已过审上线的集」决定，不是 totalEpisodes
      expect(episodes.length).toBeLessThanOrEqual(totalEpisodes);
      expect(episodes).toHaveLength(
        await prisma.dramaEpisode.count({
          where: { dramaId: DRAMA_ID, shelfStatus: 'ONLINE' },
        }),
      );
    });

    it('⚠️ 免费集的 canPlay=true，非免费集匿名 canPlay=false（验收点：那 1 集可播）', async () => {
      const res = await request(app.getHttpServer()).get(
        `${API}/dramas/${DRAMA_ID}`,
      );
      const episodes = res.body.data.episodes;

      expect(episodes.length).toBeGreaterThan(0);
      expect(episodes.some((e: { canPlay: boolean }) => e.canPlay)).toBe(true);

      for (const ep of episodes) {
        expect(ep.canPlay).toBe(ep.isFree);
      }
      expect(
        episodes.filter((e: { isFree: boolean }) => e.isFree).length,
      ).toBeGreaterThan(0);
    });

    /**
     * ⚠️ **不存在 / 未过审 / 已下架统一 `20601`**，不区分三者
     * （区分等于给了一条探测未发布内容的旁路）。
     *
     * 现网 `drama` 表只有 1 行（4485，APPROVED + ONLINE），**不存在天然的非可见剧**；
     * 而本 spec 声明「只读、不造数据」，就无法活体造出一部未过审/已下架的剧
     * （造剧要按 e2e 纪律 `track()` 登记 + `afterAll` 清理，还得填
     * `episodePriceCoin` 等必填列 —— 那等于放弃「只读」这个优点）。
     *
     * 所以采用**降级但不失真**的写法：
     *
     * ① **不存在的 id** 永远断言 —— 覆盖 `20601` 这条出口本身；
     * ② 若库里**恰好**存在非可见剧（S6 造数据后就会自然出现），顺手再验一次 ——
     *    分支自动生效，不需要改测试；
     * ③ 「未上线剧也走 `20601`」的**判据**由**单测**覆盖
     *    （`content.service.spec.ts` 断言了 `findFirst` 的 `where` 含
     *    `auditStatus` + `shelfStatus`、以及查不到 → `20601`）；
     *    现网单样本库无法活体验证。
     */
    it('⚠️ 不存在 / 未过审 / 已下架的剧统一 → 20601（HTTP 200）', async () => {
      // ① 不存在的 id：单样本库下唯一能活体验证的形态
      const missing = await request(app.getHttpServer()).get(
        `${API}/dramas/2147483000`,
      );

      expect(missing.status).toBe(200);
      expect(missing.body.code).toBe(20601);

      // ② 只读探测（不造数据）；库里没有非可见剧时该分支不执行，属预期
      const hidden = await prisma.drama.findFirst({
        where: {
          OR: [
            { auditStatus: { not: 'APPROVED' } },
            { shelfStatus: { not: 'ONLINE' } },
          ],
        },
        orderBy: { id: 'desc' },
        select: { id: true },
      });

      if (hidden !== null) {
        const res = await request(app.getHttpServer()).get(
          `${API}/dramas/${hidden.id}`,
        );

        expect(res.status).toBe(200);
        expect(res.body.code).toBe(20601);
      }
    });
  });

  // ────────────────────────── 榜单 ──────────────────────────

  describe('GET /rankings（公开、裸数组）', () => {
    it('四个 type 都返回**裸数组**，元素没有 rank、没有 videoUrl', async () => {
      for (const type of ['hot', 'rising', 'newest', 'finished']) {
        const res = await request(app.getHttpServer())
          .get(`${API}/rankings`)
          .query({ type, limit: 10 });

        expect(res.status).toBe(200);
        expect(res.body.code).toBe(0);
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBeLessThanOrEqual(10);
        expect(res.text).not.toContain('videoUrl');

        for (const card of res.body.data) {
          expect(card).not.toHaveProperty('rank');
          expect(Object.keys(card).sort()).toEqual(CARD_KEYS);
        }
      }
    });

    it('hot 按 playCount 倒序（并列时 id 倒序兜底，次序确定）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'hot', limit: 100 });

      const cards = res.body.data;
      for (let i = 1; i < cards.length; i++) {
        const prev = cards[i - 1];
        const cur = cards[i];
        expect(
          prev.playCount > cur.playCount ||
            (prev.playCount === cur.playCount && prev.id > cur.id),
        ).toBe(true);
      }
    });

    it('newest 按 publishedAt 倒序（回库核对）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'newest', limit: 20 });
      const ids = res.body.data.map((d: { id: number }) => d.id);

      const rows = await prisma.drama.findMany({
        where: { id: { in: ids } },
        select: { id: true, publishedAt: true },
      });
      const publishedAt = new Map(
        rows.map((r) => [r.id, r.publishedAt?.getTime() ?? 0]),
      );

      for (let i = 1; i < ids.length; i++) {
        expect(
          publishedAt.get(ids[i - 1]!)! >= publishedAt.get(ids[i]!)!,
        ).toBe(true);
      }
    });

    it('finished 只含 FINISHED，且按 playCount 倒序', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'finished', limit: 100 });

      for (const card of res.body.data) {
        expect(card.finishStatus).toBe('FINISHED');
      }
      for (let i = 1; i < res.body.data.length; i++) {
        expect(
          res.body.data[i - 1].playCount >= res.body.data[i].playCount,
        ).toBe(true);
      }
    });

    it('rising 口径 = playCount / max(1, daysSince(publishedAt)) 降序（回库核算）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'rising', limit: 10 });
      const ids = res.body.data.map((d: { id: number }) => d.id);

      const rows = await prisma.drama.findMany({
        where: { id: { in: ids } },
        select: { id: true, playCount: true, publishedAt: true },
      });
      const DAY = 24 * 60 * 60 * 1000;
      const now = Date.now();
      const velocity = new Map(
        rows.map((r) => [
          r.id,
          r.publishedAt ? r.playCount / Math.max(1, (now - r.publishedAt.getTime()) / DAY) : 0,
        ]),
      );

      // 只断言**单调不增**，不复算全站的期望序列 ——
      // 缓存是几分钟前填的，用当前 now 复算会有极微小的漂移，
      // 断言单调性既验了口径又不会因浮点漂移而假红。
      for (let i = 1; i < ids.length; i++) {
        expect(velocity.get(ids[i - 1]!)!).toBeGreaterThanOrEqual(
          velocity.get(ids[i]!)!,
        );
      }
    });

    it('limit 默认 20、上限 100（超出夹取不报错）', async () => {
      const defaultLimit = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'hot' });
      expect(defaultLimit.body.data.length).toBeLessThanOrEqual(20);

      const clamped = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'hot', limit: 999 });
      expect(clamped.body.code).toBe(0);
      expect(clamped.body.data.length).toBeLessThanOrEqual(100);
    });

    it('⚠️ 缺失 type / 非法 type → HTTP 400 + 10001', async () => {
      const missing = await request(app.getHttpServer()).get(
        `${API}/rankings`,
      );
      expect(missing.status).toBe(400);
      expect(missing.body.code).toBe(10001);

      const invalid = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'new' });
      expect(invalid.status).toBe(400);
      expect(invalid.body.code).toBe(10001);
    });

    it('⚠️ 榜单**不分页**：响应是数组，没有 total / page / pageSize / nextCursor', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'hot', limit: 3 });

      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).not.toHaveProperty('list');
      expect(res.body.data).not.toHaveProperty('total');
      expect(res.body.data).not.toHaveProperty('nextCursor');
    });
  });

  // ────────────────────────── 鉴权边界 ──────────────────────────

  describe('⚠️ @OptionalAuth() vs @Public()', () => {
    it('坏 token 不降级匿名：/dramas 与 /dramas/:id → 20003', async () => {
      const list = await request(app.getHttpServer())
        .get(`${API}/dramas`)
        .set('Authorization', 'Bearer not-a-real-token');
      expect(list.body.code).toBe(20003);

      const detail = await request(app.getHttpServer())
        .get(`${API}/dramas/${DRAMA_ID}`)
        .set('Authorization', 'Bearer not-a-real-token');
      expect(detail.body.code).toBe(20003);
    });

    it('categories / tags / rankings 是 @Public()：带坏 token 也照常返回', async () => {
      for (const path of ['categories', 'tags']) {
        const res = await request(app.getHttpServer())
          .get(`${API}/${path}`)
          .set('Authorization', 'Bearer not-a-real-token');
        expect(res.body.code).toBe(0);
      }

      const rankings = await request(app.getHttpServer())
        .get(`${API}/rankings`)
        .query({ type: 'hot', limit: 1 })
        .set('Authorization', 'Bearer not-a-real-token');
      expect(rankings.body.code).toBe(0);
    });
  });
});
