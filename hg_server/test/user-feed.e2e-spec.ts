import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';

/**
 * c04-feed（推荐流 `GET /api/user/feed`）e2e。
 *
 * ⚠️ **本 spec 是只读的** —— 一行数据都不写（不建剧、不动上下架）：
 *
 * - 要造「池内 ≥2 部可见剧」就得往**远程生产库**插 `APPROVED + ONLINE` 的剧。
 *   一旦崩溃/超时，它们会**留在线上 feed 里**（清理不执行），污染 App 联调样本；
 *   而唯一那部剧 4485 是「全库唯一有真实切片」的样本，**绝不能被下架**（09 §5.3）。
 * - 就算真插了，**本次进程也看不到**：候选池是「启动预构建 + 5 分钟缓存」
 *   （`c04-feed.md` §5.6），中途插入的剧进不了池。
 *
 * 所以本 spec **数据自适应**：现网只有 1 部可见剧（4485）时，多页分支自然退化为单页；
 * 真正的多页轮转、filler、池空、5 分钟刷新、20701 由单测在**可控候选池**上断言：
 * - `src/modules/user/feed/feed-score.spec.ts` —— 打分公式（w1..w5 / 30 天衰减）
 * - `src/modules/user/feed/feed-page.spec.ts` —— 游标截取 / filler 不进游标 / 池耗尽
 * - `src/modules/user/feed/feed.service.spec.ts` —— 候选池、已看降权、TTL、20701
 *
 * 本文件验证的是**真实 HTTP 契约**：信封、字段集、不含 `videoUrl`、
 * 游标链不重复、`hasMore` 与 `nextCursor` 一致、20701、无效 token 不降级匿名。
 */
describe('UserFeed (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;

  const API = '/api/user/feed';

  /**
   * 契约里条目**恰好**这 12 个字段（`c04-feed.md` 的响应契约）。
   *
   * ⚠️ **本数组必须保持字典序**：断言左边是 `Object.keys(item).sort()`，
   *    而数组 `toEqual` 顺序敏感 —— 顺序错了会「集合相同却变红」。
   *    字段顺序本身**没有语义**，别把它读成响应字段的排列顺序。
   */
  const ITEM_KEYS = [
    'categoryName',
    'commentCount',
    'cover',
    'description',
    'favoriteCount',
    'finishStatus',
    'firstEpisodeId',
    'freeEpisodeCount',
    'id',
    'isFavorite',
    'isLiked',
    'likeCount',
    'reason',
    'resumeEpisodeId',
    'resumeProgressMs',
    'title',
    'totalEpisodes',
  ];

  interface FeedItem {
    id: number;
    title: string;
    /** **带签名的绝对 URL**；库内空串时为 null（绝不是桶内裸 key） */
    cover: string | null;
    categoryName: string | null;
    totalEpisodes: number;
    freeEpisodeCount: number;
    finishStatus: string;
    resumeEpisodeId: number | null;
    resumeProgressMs: number | null;

    /**
     * 首集 id（无观看记录时起播用）。
     *
     * ⚠️ 必须**等于 c03 详情 `episodes[0].id`**（同一可见性口径），
     *    否则 App 走 feed 与走详情会拿到不同的集 —— 下面有跨模块断言守着。
     */
    firstEpisodeId: number | null;

    /**
     * 剧简介（首页「简介摘要（可展开）」用）。
     *
     * ⚠️ 与 c03 详情的同名字段**同源**（同一列、同一个 SELECT 多取的一列），
     *    所以两者必须相等 —— 下面有跨模块断言守着。
     */
    description: string | null;
    /** 整剧收藏数（社会证明，恒为整数、无 null）—— 首页 rail 收藏数的初值来源 */
    favoriteCount: number;
    /** **首个集**的点赞数（集维度） */
    likeCount: number;
    /** **首个集**的评论数（集维度） */
    commentCount: number;
    /** 当前用户收没收藏整剧。**未登录为 null**（不是 false），不得当 false 渲染 */
    isFavorite: boolean | null;
    /** 当前用户赞没赞首个集。**未登录为 null**（不是 false），同上 */
    isLiked: boolean | null;
    reason: string;
  }

  interface FeedPage {
    list: FeedItem[];
    nextCursor: string | null;
    hasMore: boolean;
  }

  /** 候选池里的剧 id（去重）—— 用 limit=100 扫一遍得到 */
  let poolIds: number[] = [];

  function callFeed(limit: number, cursor?: string, seed?: string | number) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor !== undefined) query.set('cursor', cursor);
    // `seed` 是 2026-10-10 加的会话种子（§5.10）；**不传 = 不打散 = 老行为**
    if (seed !== undefined) query.set('seed', String(seed));
    return request(app.getHttpServer()).get(`${API}?${query.toString()}`);
  }

  async function fetchPage(
    limit: number,
    cursor?: string,
    seed?: string | number,
  ): Promise<FeedPage> {
    const res = await callFeed(limit, cursor, seed);
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    const data = res.body.data as FeedPage;
    expect(Array.isArray(data.list)).toBe(true);
    // `hasMore` 由游标唯一决定（c04-feed.md §5.4）
    expect(data.hasMore).toBe(data.nextCursor !== null);
    return data;
  }

  /**
   * 用不透明游标一路翻到底。
   *
   * ⚠️ 现在能翻几页完全取决于**池里有几部剧** —— 契约本身不允许「循环推荐」
   * （`c04-feed.md` §5.7），所以翻到 `nextCursor: null` 就必须停。
   */
  async function sweepPages(limit: number): Promise<FeedPage[]> {
    const pages: FeedPage[] = [];
    let cursor: string | null = null;

    // 池上限 500（c04-feed.md §5.6），limit=1 最多 501 页；这里留足余量
    for (let guard = 0; guard < 600; guard++) {
      const page = await fetchPage(limit, cursor ?? undefined);
      pages.push(page);
      cursor = page.nextCursor;
      if (cursor === null) break;
    }

    expect(cursor).toBeNull(); // 必须真的翻到底，不允许无限翻
    return pages;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);

    // 先探一遍池内可见剧（现网应为 1 部：4485）
    const first = await fetchPage(100);
    poolIds = [...new Set(first.list.map((item) => item.id))];
  });

  afterAll(async () => {
    await app.close();
  });

  it('匿名可正常刷 feed（未登录是转化漏斗第一环）', async () => {
    const res = await callFeed(20);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ code: 0, message: 'success' });
    expect(res.body.data.list).toBeInstanceOf(Array);
    expect(typeof res.body.data.hasMore).toBe('boolean');
  });

  it('条目字段集与契约完全一致，且**绝不含 videoUrl**', async () => {
    const page = await fetchPage(20);

    for (const item of page.list) {
      expect(Object.keys(item).sort()).toEqual(ITEM_KEYS);
      expect(typeof item.id).toBe('number');
      expect(typeof item.title).toBe('string');
      // ⚠️ cover 必须是**带签名的绝对 URL**（桶是私有读写，裸 key 在客户端就是裂图）；
      //    库内为空串时给 null（§8.1），不允许是 `cover/162/xxx.jpg` 这种相对 key
      expect(item.cover === null || item.cover.startsWith('http')).toBe(true);
      if (item.cover !== null) expect(item.cover).not.toMatch(/^cover\//);
      expect(typeof item.totalEpisodes).toBe('number');
      expect(typeof item.freeEpisodeCount).toBe('number');
      expect(['ONGOING', 'FINISHED']).toContain(item.finishStatus);
      // 看过 → number，没看过 → null（§8.1 空值一律 null，不是 0 / ""）
      expect(
        item.resumeEpisodeId === null || typeof item.resumeEpisodeId === 'number',
      ).toBe(true);
      expect(
        item.resumeProgressMs === null ||
          typeof item.resumeProgressMs === 'number',
      ).toBe(true);
      expect(item.reason.length).toBeGreaterThan(0);
    }

    // 整个响应体里都不许出现播放地址（feed 只下发剧的元信息，c04-feed.md §5.3）
    const raw = JSON.stringify(await callFeed(20).then((res) => res.body));
    expect(raw).not.toContain('videoUrl');
    expect(raw).not.toContain('playUrl');
  });

    it('⚠️ 匿名：`isFavorite` / `isLiked` 必须是 **null**（不是 false），计数是整数', async () => {
      const page = await fetchPage(20);

      for (const item of page.list) {
        // `null` = 没登录/不知道；`false` = 确定没收藏/没点赞 —— 客户端据此区分渲染，
        // 给 `false` 会把「没登录」显示成「没收藏」
        expect(item.isFavorite).toBeNull();
        expect(item.isLiked).toBeNull();
        // 对照：三个计数是**社会证明**，与登录态无关、恒为整数
        expect(typeof item.favoriteCount).toBe('number');
        expect(typeof item.likeCount).toBe('number');
        expect(typeof item.commentCount).toBe('number');
        expect(item.favoriteCount).toBeGreaterThanOrEqual(0);
      }
    });

    it('⚠️ `favoriteCount` 与剧列表卡片的同名字段**同源同值**（首页 rail 的初值来源）', async () => {
      const page = await fetchPage(20);
      const withFirst = page.list.find((it) => it.firstEpisodeId !== null);
      if (!withFirst) return; // 现网没有带 ONLINE 集的剧就跳过（当前有 4485）

      const listed = await request(app.getHttpServer())
        .get('/api/user/content/dramas')
        .query({ pageSize: 50 });
      expect(listed.body.code).toBe(0);
      const same = (listed.body.data.list as { id: number; favoriteCount: number }[]).find(
        (d) => d.id === withFirst.id,
      );
      expect(same, `剧 ${withFirst.id} 应同时出现在 feed 与剧列表里`).toBeTruthy();
      expect(withFirst.favoriteCount).toBe(same!.favoriteCount);
    });

  it('首页条数符合「池内剧数 + limit」规则（含 1 部剧时的边界，裁定 A）', async () => {
    const limit = 20;
    const page = await fetchPage(limit);
    const poolSize = poolIds.length;

    /**
     * 规则（两处契约合并后）：
     * - 池空 → 空列表，**不造数据**（`c04-feed.md` §5.7）
     * - 池内 **1 部** → 如实 1 条（填充只会把同一部剧重复 limit 次 → 裁定 A）
     * - 池内 ≥2 部 → 首屏补足到 limit（`c04-feed.md` §5.7）
     */
    const expectedLength = poolSize === 0 ? 0 : poolSize === 1 ? 1 : limit;

    expect(page.list).toHaveLength(expectedLength);

    // 现网只有 1 部剧（4485）时，这一页必须收尾：不循环推荐
    if (poolSize === 1) {
      expect(page.list[0]!.id).toBe(poolIds[0]);
      expect(page.nextCursor).toBeNull();
      expect(page.hasMore).toBe(false);
    }
  });

  it('有内容时首页非空；池空时为空列表（不造数据）', async () => {
    const page = await fetchPage(10);
    expect(page.list.length === 0).toBe(poolIds.length === 0);
  });

  it('游标连续翻页不重复，翻到底 nextCursor 为 null 且 hasMore 为 false', async () => {
    // limit=1 才能逼出最多的页数（1 部剧时就是 1 页 —— 自适应，不依赖造数据）
    const pages = await sweepPages(1);
    const ids = pages.flatMap((page) => page.list.map((item) => item.id));

    expect(ids).toHaveLength(poolIds.length);
    expect(new Set(ids).size).toBe(ids.length); // 无重复
    expect([...ids].sort((a, b) => a - b)).toEqual(
      [...poolIds].sort((a, b) => a - b), // 不漏
    );

    const last = pages[pages.length - 1]!;
    expect(last.nextCursor).toBeNull();
    expect(last.hasMore).toBe(false);
    expect(last.list.length).toBeLessThanOrEqual(1);
  });

  it('不透明游标原样回传即可用（客户端不得构造）', async () => {
    const first = await fetchPage(1);
    // 现网只有 1 部剧时首页就是末页，没有下一页可验 —— 该分支随 S6 造数据自动生效
    if (first.nextCursor === null) return;

    const second = await fetchPage(1, first.nextCursor);
    expect(second.list[0]!.id).not.toBe(first.list[0]!.id);
  });

  it('非法游标 → 20701，且业务失败也是 HTTP 200', async () => {
    const res = await callFeed(10, 'not-a-cursor');

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(20701); // 契约码，见 c04-feed.md 第六节
    expect(typeof res.body.message).toBe('string');
    expect(res.body.message.length).toBeGreaterThan(0);
  });

  it('空串游标按首页处理（App 首屏模板就是 ?cursor=&limit=）', async () => {
    const res = await callFeed(10, '');

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data.list.length === 0).toBe(poolIds.length === 0);
  });

  it('limit 超出上限按 100 截断、非法值回落默认，都不报错', async () => {
    const huge = await fetchPage(999);
    expect(huge.list.length).toBeLessThanOrEqual(100);

    const zero = await fetchPage(0);
    expect(zero.list.length).toBeLessThanOrEqual(1);

    const junk = await request(app.getHttpServer()).get(`${API}?limit=abc`);
    expect(junk.status).toBe(200);
    expect(junk.body.code).toBe(0);
  });

  it('带了无效 token → 20003 拒绝，绝不降级匿名继续刷流', async () => {
    const invalid = await request(app.getHttpServer())
      .get(API)
      .set('Authorization', 'Bearer not-a-real-token');
    expect(invalid.status).toBe(200);
    expect(invalid.body.code).toBe(20003);

    // 头格式错误（不是 Bearer）也算无效凭证，同样拒绝
    const malformed = await request(app.getHttpServer())
      .get(API)
      .set('Authorization', 'Basic dXNlcjpwYXNz');
    expect(malformed.body.code).toBe(20003);
  });

  it('匿名没有历史 → 续播字段全为 null（走无个性化排序）', async () => {
    const page = await fetchPage(20);

    for (const item of page.list) {
      expect(item.resumeEpisodeId).toBeNull();
      expect(item.resumeProgressMs).toBeNull();
    }
  });

  it('⚠️ firstEpisodeId 必须等于 c03 详情 episodes[0].id（跨模块口径一致）', async () => {
    const page = await fetchPage(20);
    expect(page.list.length).toBeGreaterThan(0);

    for (const item of page.list) {
      // c03 详情：只含 ONLINE 的集、epNo 升序（与候选池里那次嵌套 select 的口径相同）
      const detailRes = await request(app.getHttpServer()).get(
        `/api/user/content/dramas/${item.id}`,
      );
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.code).toBe(0);

      const episodes = detailRes.body.data.episodes as { id: number }[];
      const firstFromDetail = episodes.length > 0 ? episodes[0]!.id : null;
      expect(item.firstEpisodeId).toBe(firstFromDetail);
    }
  });

  it('⚠️ description 必须等于 c03 详情的同名字段，且非空（首页简介块的数据源）', async () => {
    const page = await fetchPage(20);
    expect(page.list.length).toBeGreaterThan(0);

    for (const item of page.list) {
      const detailRes = await request(app.getHttpServer()).get(
        `/api/user/content/dramas/${item.id}`,
      );
      expect(detailRes.body.code).toBe(0);

      const detailDescription = detailRes.body.data.description as string | null;
      // 同一列、同一个 SELECT 多取的一列 → 两边必须一致
      expect(item.description).toBe(detailDescription);
    }

    // 现网样本（剧 4485）必须有简介 —— 否则首页信息区按规格要显示的那一块就没了。
    // ⚠️ **按 id 找，不要拿 `list[0]`**：`list[0]` 取决于打分排序，一旦库里
    //    混进别的可见剧（例如某次 e2e 被打断、其 `afterAll` 没跑而留下的自建剧），
    //    这条断言就会因为**别人的数据**变红，看起来像 feed 的回归。
    //    实测踩过：一次病态运行留下 4 部 `description=null` 的自建剧，
    //    把这条用例带崩，排查了很久才发现与本模块无关。
    const sample = page.list.find((x) => x.id === 4485);
    expect(sample, '现网样本剧 4485 应出现在推荐流里').toBeTruthy();
    expect(sample!.description).toBeTruthy();
  });

  it('⚠️ 首集 id 来自候选池：连续两屏请求不会让服务端多查一次库', async () => {
    // 池是「启动预构建 + 5 分钟缓存」，所以同一次运行内 repeated 请求不应产生额外查询。
    // ⚠️ 这里只能做**行为层**断言（响应稳定 + firstEpisodeId 不变）；
    //    「查询次数」的硬断言在单测里（mock 计数），见 feed.service.spec.ts。
    const first = await fetchPage(20);
    const second = await fetchPage(20);

    const idsOf = (list: { id: number; firstEpisodeId: number | null }[]) =>
      list.map((item) => `${item.id}:${item.firstEpisodeId}`);

    expect(idsOf(second.list)).toEqual(idsOf(first.list));
  });

  // ═════════════ 会话打散（§5.10）：每次启动推荐流不同 ═════════════
  //
  // ⚠️ 这几条是**数据自适应**的：现网可见剧只有 1 部时无从打散，如实退化为
  //    「与不打散逐项一致」而不是硬造数据（本 spec 全程只读，见文件头）。

  it('⚠️ 不传 seed = 老行为：两次请求的首屏逐项一致', async () => {
    const first = await fetchPage(20);
    const second = await fetchPage(20);

    expect(second.list.map((item) => item.id)).toEqual(
      first.list.map((item) => item.id),
    );
  });

  it('⚠️ 带 seed 与不带 seed 的首屏不同（池里有 ≥2 部可见剧时）', async () => {
    const plain = await fetchPage(20);
    const seeded = await fetchPage(20, undefined, 1000);

    // 同一批剧（打散只换顺序，不换成员）
    expect(seeded.list.map((i) => i.id).sort()).toEqual(
      plain.list.map((i) => i.id).sort(),
    );

    if (poolIds.length < 2) {
      // 只有 1 部剧：无处可打散 —— 如实断言「一样」，不当成失败
      expect(seeded.list.map((i) => i.id)).toEqual(plain.list.map((i) => i.id));
      return;
    }
    expect(seeded.list.map((i) => i.id)).not.toEqual(
      plain.list.map((i) => i.id),
    );
  });

  it('⚠️ 翻页以**游标内**的种子为准：翻页参数里传另一个 seed 也不会打乱顺序', async () => {
    const first = await fetchPage(2, undefined, 1000);
    if (first.nextCursor === null) return; // 池不足一页 → 没有翻页可言

    const sameSeed = await fetchPage(2, first.nextCursor, 1000);
    const otherSeed = await fetchPage(2, first.nextCursor, 987654321);

    // 游标自洽：query 里的 seed 被忽略（客户端漏传 / 传错都不影响翻页）
    expect(otherSeed.list.map((item) => item.id)).toEqual(
      sameSeed.list.map((item) => item.id),
    );
  });

  it('`seed` 非法值**夹取而不报错**（不返回 400 / 20701）', async () => {
    for (const bad of ['', 'abc', '-1', '4294967296']) {
      const res = await callFeed(10, undefined, bad);

      expect(res.status, `seed=${bad}`).toBe(200);
      expect(res.body.code, `seed=${bad}`).toBe(0);
    }
  });

  it('同一 seed 连翻到底：无重复剧 id（打散不破坏游标语义）', async () => {
    const seen: number[] = [];
    let cursor: string | null = null;

    // ⚠️ **必须 limit=1**：`limit` 大于池内剧数时首屏会被 filler 补足到 `limit`
    //    （`feed-page.ts` 的 `padFirstPage` 从池内**循环取**，本身就是重复），
    //    那样「连翻到底无重复」对 `2 ≤ 池内剧数 < limit` 恒不成立 —— 与同文件
    //    「池内 ≥2 部时首页长度恰为 limit」那条既是姊妹也是对立面。
    //    limit=1 时 filler 恒为 no-op，断言的才是**游标语义**本身（同既有 `sweepPages(1)`）。
    for (let guard = 0; guard < 600; guard++) {
      const page = await fetchPage(1, cursor ?? undefined, 1000);
      seen.push(...page.list.map((item) => item.id));
      cursor = page.nextCursor;
      if (cursor === null) break;
    }

    expect(cursor).toBeNull();
    expect(new Set(seen).size).toBe(seen.length);
  });
});
