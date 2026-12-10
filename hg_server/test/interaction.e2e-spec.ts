import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { SensitiveWordService } from '../src/common/config/sensitive-word.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ensureAnchorAdmin, randomPassword } from './support/fixtures.js';

/**
 * c06-interaction（`S3-1`）e2e —— 契约 `docs/c06-interaction.md` **第七节验收清单**的机器化版本。
 *
 * ⚠️ **本文件由 Lead 串行执行**（连远程 MySQL / 真实服务），不在 `npm run test` 里。
 *
 * ## ⚠️ 完全自包含：不依赖预置账号、仓库外口令、任何 fixture id
 *
 * | 依赖 | 怎么来的 |
 * |---|---|
 * | 用户（3 个） | **自己调注册接口建**（`c06_e2e_*`），口令是本文件内的测试口令 |
 * | 剧 + 集（免费/付费各一） | **自己建**（`ONLINE + APPROVED`、集 `READY`） |
 * | `BLOCK` 敏感词 | **从库里读一个**（seed 的词表；读不到就跳过该断言并打印原因） |
 * | `REPLACE` 敏感词 | **自己插一个带本轮后缀的临时词**（seed 里只有 BLOCK 词），跑完删掉 |
 * | 剧下架 / 集下架 | 用例内**临时改自建数据的 `shelfStatus`**，`finally` 还原 |
 * | 管理员隐藏评论 | 直接 prisma 把自建评论置 `HIDDEN`（b07 未实现，验收要的是「隐藏后列表不返回、库里还在」） |
 *
 * ## 数据清理
 * 自建用户的收藏/点赞/评论/评论点赞/举报 + 临时剧（含集）+ 临时敏感词，`afterAll` 按外键顺序删净。
 *
 * ## 计数断言一律用**增量**
 * 上游用例会改变计数（收藏数、评论数、点赞数），绝对数值断言会在真实运行时假红
 * —— 这是 task-23 学到的教训。
 */
describe('UserInteraction (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const INTERACTION = '/api/user/interaction';
  const AUTH = '/api/user/auth';
  const suffix = Date.now().toString(36);

  /** ⚠️ 只用于**本文件自建**的用户 */
  const password = randomPassword();

  let aId = 0;
  let aToken = '';
  let bId = 0;
  let bToken = '';
  let cId = 0;
  let cToken = '';

  let dramaId = 0;
  let freeEpisodeId = 0;
  let paidEpisodeId = 0;

  /** 临时敏感词（REPLACE 级），跑完删除 */
  let tempReplaceWord = '';
  let tempReplaceWordCreated = false;
  /** 库里的 BLOCK 级敏感词（读不到就 null） */
  let blockWord: string | null = null;

  const createdUserIds: number[] = [];
  const createdDramaIds: number[] = [];
  const createdEpisodeIds: number[] = [];

  // ────────────────────────── 通用封装 ──────────────────────────

  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  async function api(
    method: 'get' | 'post' | 'delete',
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

  const it6 = (
    method: 'get' | 'post' | 'delete',
    path: string,
    opts: { token?: string; body?: unknown } = {},
  ) => api(method, `${INTERACTION}${path}`, opts);

  async function register(tag: string): Promise<{ id: number; token: string }> {
    const username = `c06_e2e_${tag}_${suffix}`;
    const res = await api('post', `${AUTH}/register`, {
      body: { username, password },
    });
    expect(res.code, `注册 ${username} 失败：${JSON.stringify(res)}`).toBe(0);
    const data = res.data as { token: string; user: { id: number } };
    createdUserIds.push(data.user.id);
    return { id: data.user.id, token: data.token };
  }

  async function dramaCounts(): Promise<{
    favoriteCount: number;
    commentCount: number;
  }> {
    const row = await prisma.drama.findUniqueOrThrow({
      where: { id: dramaId },
      select: { favoriteCount: true, commentCount: true },
    });
    return row;
  }

  async function episodeCounts(
    episodeId: number = paidEpisodeId,
  ): Promise<{ likeCount: number; commentCount: number }> {
    const row = await prisma.dramaEpisode.findUniqueOrThrow({
      where: { id: episodeId },
      select: { likeCount: true, commentCount: true },
    });
    return row;
  }

  beforeAll(async () => {
    // ⚠️ 顺序：**先插临时 REPLACE 词，再起应用** —— `SensitiveWordService`
    //    在 `onModuleInit` 里把词库一次性载入内存（TTL 60s），
    //    起完应用再插的词这一轮不会生效。
    tempReplaceWord = `c06e2e${suffix}`;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);

    prisma = app.get(PrismaService);

    // 临时 REPLACE 敏感词（幂等 upsert；记录"是不是本来就有"以免误删别人的词）
    const existed = await prisma.sensitiveWord.findUnique({
      where: { word: tempReplaceWord },
      select: { id: true },
    });
    if (!existed) {
      await prisma.sensitiveWord.create({
        data: { word: tempReplaceWord, level: 'REPLACE' },
      });
      tempReplaceWordCreated = true;
      // ⚠️ **必须显式 invalidate**：词库在内存里有缓存（兜底 TTL 60 秒），
      //    直接往库里插词不会立刻生效 —— 实测就因此让「REPLACE 命中替换为 *」
      //    那条用例拿到未替换的原文而失败。等 TTL 不现实（e2e 会平白多 60 秒）。
      await app.get(SensitiveWordService).invalidate();
    }

    // 库里现成的 BLOCK 词（seed 的词表）
    const block = await prisma.sensitiveWord.findFirst({
      where: { level: 'BLOCK' },
      select: { word: true },
    });
    blockWord = block?.word ?? null;

    // 自建剧 + 两集
    const creator = await ensureAnchorAdmin(prisma);
    const drama = await prisma.drama.create({
      data: {
        title: `c06 e2e 临时剧 ${suffix}`,
        cover: `cover/${creator.id}/c06-e2e.jpg`,
        description: '互动模块 e2e 自建数据',
        creatorId: creator.id,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        episodePriceCoin: 38,
        freeEpisodeCount: 1,
      },
      select: { id: true },
    });
    dramaId = drama.id;
    createdDramaIds.push(drama.id);

    const free = await prisma.dramaEpisode.create({
      data: {
        dramaId,
        epNo: 1,
        durationMs: 1000,
        videoUrl: `hls/${dramaId}/1/index.m3u8`,
        mediaStatus: 'READY',
        isFree: true,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      },
      select: { id: true },
    });
    freeEpisodeId = free.id;
    createdEpisodeIds.push(free.id);

    const paid = await prisma.dramaEpisode.create({
      data: {
        dramaId,
        epNo: 2,
        durationMs: 1000,
        videoUrl: `hls/${dramaId}/2/index.m3u8`,
        mediaStatus: 'READY',
        isFree: false,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      },
      select: { id: true },
    });
    paidEpisodeId = paid.id;
    createdEpisodeIds.push(paid.id);

    // 自建 3 个用户
    const a = await register('a');
    aId = a.id;
    aToken = a.token;
    const b = await register('b');
    bId = b.id;
    bToken = b.token;
    const c = await register('c');
    cId = c.id;
    cToken = c.token;
  });

  afterAll(async () => {
    // 顺序遵循外键方向（引用方先删）
    if (createdUserIds.length > 0) {
      await prisma.commentLike.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.comment.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.userLike.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.userFavorite.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.report.deleteMany({
        where: { reporterId: { in: createdUserIds } },
      });
      // ⚠️ 以下这些**必须一起清**，否则 `user.deleteMany` 会撞 `user_id` 外键
      //    （实测踩过：注册接口会建 `coin_account` 行，漏了它整个 afterAll 就崩，
      //     自建用户与剧留在库里 → 污染 feed 等依赖 `list[0]` 的 spec）。
      await prisma.coinLedger.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.episodeUnlock.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.vipOrder.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.coinOrder.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.coinAccount.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.userDevice.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.searchHistory.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.playHistory.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    // 兜底：清掉仍指向临时剧/集的互动行（别人或上一轮失败留下的）
    if (createdEpisodeIds.length > 0) {
      await prisma.commentLike.deleteMany({
        where: { comment: { episodeId: { in: createdEpisodeIds } } },
      });
      await prisma.comment.deleteMany({
        where: { episodeId: { in: createdEpisodeIds } },
      });
      await prisma.userLike.deleteMany({
        where: { episodeId: { in: createdEpisodeIds } },
      });
      await prisma.dramaEpisode.deleteMany({
        where: { id: { in: createdEpisodeIds } },
      });
    }
    if (createdDramaIds.length > 0) {
      await prisma.userFavorite.deleteMany({
        where: { dramaId: { in: createdDramaIds } },
      });
      await prisma.drama.deleteMany({ where: { id: { in: createdDramaIds } } });
    }
    // 只删本文件**新建**的临时敏感词
    if (tempReplaceWordCreated && tempReplaceWord) {
      await prisma.sensitiveWord.deleteMany({
        where: { word: tempReplaceWord },
      });
    }
  });

  // ══════════════════════════ 收藏（剧维度）══════════════════════════

  describe('收藏', () => {
    it('⚠️ 连点 3 次：`user_favorite` 只 1 条、`favoriteCount` 只 +1，返回变更后的计数', async () => {
      // 用 DELETE 端点清出干净起点（保持计数与行一致，不用 prisma 直删）
      await it6('delete', `/favorites/${dramaId}`, { token: aToken });
      const before = (await dramaCounts()).favoriteCount;

      // ⚠️ 这里是**顺序**连点（并发那条另有专门用例）
      const r1 = await it6('post', '/favorites', {
        token: aToken,
        body: { dramaId },
      });
      const r2 = await it6('post', '/favorites', {
        token: aToken,
        body: { dramaId },
      });
      const r3 = await it6('post', '/favorites', {
        token: aToken,
        body: { dramaId },
      });

      const rows = await prisma.userFavorite.count({
        where: { userId: aId, dramaId },
      });
      const after = (await dramaCounts()).favoriteCount;

      expect(rows, '同一用户同一剧只有一条收藏记录').toBe(1);
      expect(after - before, '计数只 +1').toBe(1);
      for (const r of [r1, r2, r3]) {
        expect(r.code).toBe(0);
        expect((r.data as { favorited: boolean }).favorited).toBe(true);
        expect(
          (r.data as { favoriteCount: number }).favoriteCount,
          '返回的必须是变更后的计数',
        ).toBe(after);
      }
    });

    it('⚠️ 并发 10 次收藏（同一用户同一剧）→ 计数只 +1，且每个响应都等于最终值', async () => {
      // 先取消，制造干净起点（走端点，保持计数与行一致）
      await it6('delete', `/favorites/${dramaId}`, { token: bToken });
      const before = (await dramaCounts()).favoriteCount;

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          it6('post', '/favorites', { token: bToken, body: { dramaId } }),
        ),
      );

      const after = (await dramaCounts()).favoriteCount;
      expect(
        await prisma.userFavorite.count({ where: { userId: bId, dramaId } }),
      ).toBe(1);
      expect(after - before).toBe(1);
      expect(
        results.every(
          (r) =>
            r.code === 0 &&
            (r.data as { favoriteCount: number }).favoriteCount === after,
        ),
      ).toBe(true);
    });

    it('⚠️ 收藏接口返回的 `favoriteCount` 与数据库一致', async () => {
      const res = await it6('post', '/favorites', {
        token: cToken,
        body: { dramaId },
      });
      const { favoriteCount } = await dramaCounts();
      expect((res.data as { favoriteCount: number }).favoriteCount).toBe(
        favoriteCount,
      );
    });

    it('是否已收藏：收藏前后各查一次', async () => {
      // ⚠️ 只用**自建的剧**与**自建用户**（不要去动现网剧的收藏态）
      await it6('delete', `/favorites/${dramaId}`, { token: cToken });
      const before = await it6('get', `/favorites/${dramaId}`, {
        token: cToken,
      });
      expect((before.data as { favorited: boolean }).favorited).toBe(false);

      await it6('post', '/favorites', { token: cToken, body: { dramaId } });
      const after = await it6('get', `/favorites/${dramaId}`, {
        token: cToken,
      });
      expect((after.data as { favorited: boolean }).favorited).toBe(true);
    });

    it('⚠️ 取消收藏：计数回到原值；重复取消幂等', async () => {
      await it6('delete', `/favorites/${dramaId}`, { token: cToken });
      await it6('post', '/favorites', { token: cToken, body: { dramaId } });
      const added = (await dramaCounts()).favoriteCount;

      const first = await it6('delete', `/favorites/${dramaId}`, {
        token: cToken,
      });
      const afterFirst = (await dramaCounts()).favoriteCount;
      expect(afterFirst).toBe(added - 1);
      expect((first.data as { favoriteCount: number }).favoriteCount).toBe(
        afterFirst,
      );

      const second = await it6('delete', `/favorites/${dramaId}`, {
        token: cToken,
      });
      expect((second.data as { favorited: boolean }).favorited).toBe(false);
      expect((await dramaCounts()).favoriteCount, '重复取消不再扣').toBe(
        afterFirst,
      );
      expect(
        await prisma.userFavorite.count({ where: { userId: cId, dramaId } }),
      ).toBe(0);
    });

    it('⚠️ 我的收藏：字段结构同剧卡片，`cover` 是带签名的绝对 URL', async () => {
      const res = await it6('get', '/favorites?page=1&pageSize=20', {
        token: aToken,
      });
      expect(res.code).toBe(0);
      const data = res.data as {
        list: Array<Record<string, unknown>>;
        total: number;
        page: number;
        pageSize: number;
      };
      expect(Object.keys(data).sort()).toEqual([
        'list',
        'page',
        'pageSize',
        'total',
      ]);
      expect(data).not.toHaveProperty('totalPages');

      const mine = data.list.find((d) => d.id === dramaId);
      expect(mine, '自己的收藏里应该能看到刚收的剧').toBeTruthy();
      if (mine) {
        expect(Object.keys(mine).sort()).toEqual([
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
        ]);
        // ⚠️ 必须是**带签名的绝对 URL**（直接吐 COS key 会让 App 封面全裂）
        expect(String(mine.cover)).toMatch(/^https?:\/\/.+/);
        expect(String(mine.cover)).not.toBe(`cover/${aId}/c06-e2e.jpg`);
      }
    });

    it('⚠️ 剧下架后「我的收藏」不展示它，但 `user_favorite` 记录仍在；重新上架恢复', async () => {
      await it6('delete', `/favorites/${dramaId}`, { token: bToken });
      await it6('post', '/favorites', { token: bToken, body: { dramaId } });

      try {
        await prisma.drama.update({
          where: { id: dramaId },
          data: { shelfStatus: 'OFFLINE' },
        });

        const hidden = await it6('get', '/favorites?page=1&pageSize=100', {
          token: bToken,
        });
        const hiddenList = (hidden.data as { list: Array<{ id: number }> })
          .list;
        expect(
          hiddenList.some((d) => d.id === dramaId),
          '下架的剧不出现在列表里',
        ).toBe(false);
        expect(
          await prisma.userFavorite.count({ where: { userId: bId, dramaId } }),
          '但收藏记录不删（重新上架要恢复）',
        ).toBe(1);
      } finally {
        await prisma.drama.update({
          where: { id: dramaId },
          data: { shelfStatus: 'ONLINE' },
        });
      }

      const restored = await it6('get', '/favorites?page=1&pageSize=100', {
        token: bToken,
      });
      const restoredList = (restored.data as { list: Array<{ id: number }> })
        .list;
      expect(
        restoredList.some((d) => d.id === dramaId),
        '重新上架后恢复展示',
      ).toBe(true);
    });

    it('收藏不存在 / 已下架的剧 → 20907', async () => {
      const missing = await it6('post', '/favorites', {
        token: aToken,
        body: { dramaId: 999_999_999 },
      });
      expect(missing.code).toBe(20907);
    });
  });

  // ══════════════════════════ 点赞（集维度）══════════════════════════

  describe('点赞单集', () => {
    it('⚠️ 并发 10 次点赞同一集 → `likeCount` 只 +1，返回变更后的计数', async () => {
      await prisma.userLike.deleteMany({
        where: { userId: aId, episodeId: paidEpisodeId },
      });
      const before = (await episodeCounts()).likeCount;

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          it6('post', '/likes', {
            token: aToken,
            body: { episodeId: paidEpisodeId },
          }),
        ),
      );

      const after = (await episodeCounts()).likeCount;
      expect(
        await prisma.userLike.count({
          where: { userId: aId, episodeId: paidEpisodeId },
        }),
      ).toBe(1);
      expect(after - before).toBe(1);
      expect(
        results.every(
          (r) =>
            r.code === 0 &&
            (r.data as { likeCount: number }).likeCount === after,
        ),
      ).toBe(true);
    });

    it('取消点赞：回到原值 + 幂等', async () => {
      const before = (await episodeCounts()).likeCount;
      const first = await it6('delete', `/likes/${paidEpisodeId}`, {
        token: aToken,
      });
      expect((first.data as { likeCount: number }).likeCount).toBe(before - 1);

      const second = await it6('delete', `/likes/${paidEpisodeId}`, {
        token: aToken,
      });
      expect((second.data as { liked: boolean }).liked).toBe(false);
      expect((await episodeCounts()).likeCount).toBe(before - 1);
    });

    it('⚠️ 集下架 / 剧下架 → 20907，且不计数', async () => {
      const before = (await episodeCounts()).likeCount;
      try {
        await prisma.dramaEpisode.update({
          where: { id: paidEpisodeId },
          data: { shelfStatus: 'OFFLINE' },
        });
        const epDown = await it6('post', '/likes', {
          token: bToken,
          body: { episodeId: paidEpisodeId },
        });
        expect(epDown.code).toBe(20907);
      } finally {
        await prisma.dramaEpisode.update({
          where: { id: paidEpisodeId },
          data: { shelfStatus: 'ONLINE' },
        });
      }

      try {
        await prisma.drama.update({
          where: { id: dramaId },
          data: { shelfStatus: 'OFFLINE' },
        });
        const dramaDown = await it6('post', '/likes', {
          token: bToken,
          body: { episodeId: paidEpisodeId },
        });
        expect(dramaDown.code, '剧级下架也要拦（双层校验）').toBe(20907);
      } finally {
        await prisma.drama.update({
          where: { id: dramaId },
          data: { shelfStatus: 'ONLINE' },
        });
      }

      expect((await episodeCounts()).likeCount).toBe(before);
      expect(await prisma.userLike.count({ where: { userId: bId } })).toBe(0);
    });

    it('⚠️ 免费集同样能点赞 + 评论（可见性只看状态，与是否付费无关）', async () => {
      const likeBefore = (await episodeCounts(freeEpisodeId)).likeCount;
      const like = await it6('post', '/likes', {
        token: cToken,
        body: { episodeId: freeEpisodeId },
      });
      expect(like.code).toBe(0);
      expect((await episodeCounts(freeEpisodeId)).likeCount).toBe(
        likeBefore + 1,
      );

      const comment = await it6('post', '/comments', {
        token: cToken,
        body: { episodeId: freeEpisodeId, content: `e2e 免费集评论 ${suffix}` },
      });
      expect(comment.code).toBe(0);
    });

    it('未登录 → 20003', async () => {
      const res = await it6('post', '/likes', {
        body: { episodeId: paidEpisodeId },
      });
      expect(res.code).toBe(20003);
    });
  });

  // ══════════════════════════ 评论 ══════════════════════════

  describe('评论', () => {
    it('⚠️ 发一条评论 → `drama_episode.commentCount` 与 `drama.commentCount` **都 +1**', async () => {
      const dramaBefore = await dramaCounts();
      const episodeBefore = await episodeCounts();

      const res = await it6('post', '/comments', {
        token: aToken,
        body: { episodeId: paidEpisodeId, content: `e2e 正常评论 ${suffix}` },
      });

      expect(res.code).toBe(0);
      const created = res.data as {
        id: number;
        content: string;
        createdAt: string;
      };
      expect(created.id).toBeGreaterThan(0);
      expect(created.content).toBe(`e2e 正常评论 ${suffix}`);
      expect(created.createdAt).toBeTruthy();

      const dramaAfter = await dramaCounts();
      const episodeAfter = await episodeCounts();
      expect(
        episodeAfter.commentCount - episodeBefore.commentCount,
        '集级 +1',
      ).toBe(1);
      expect(
        dramaAfter.commentCount - dramaBefore.commentCount,
        '剧级也要 +1',
      ).toBe(1);
    });

    it('⚠️ BLOCK 级敏感词 → 20901（且不落库、不计数）', async () => {
      if (!blockWord) {
        console.log('⚠️ 库里没有 BLOCK 级敏感词，跳过该断言');
        return;
      }
      const before = await episodeCounts();
      const count = await prisma.comment.count({
        where: { episodeId: paidEpisodeId },
      });

      const res = await it6('post', '/comments', {
        token: aToken,
        body: {
          episodeId: paidEpisodeId,
          content: `含违禁词 ${blockWord} 的评论`,
        },
      });

      expect(res.code).toBe(20901);
      expect(
        await prisma.comment.count({ where: { episodeId: paidEpisodeId } }),
      ).toBe(count);
      expect((await episodeCounts()).commentCount).toBe(before.commentCount);
    });

    it('⚠️ REPLACE 级敏感词 → 发布成功且命中词被替换为 `*`', async () => {
      const res = await it6('post', '/comments', {
        token: aToken,
        body: {
          episodeId: paidEpisodeId,
          content: `前缀${tempReplaceWord}后缀`,
        },
      });

      expect(res.code).toBe(0);
      const created = res.data as { id: number; content: string };
      expect(created.content).toBe(
        `前缀${'*'.repeat(tempReplaceWord.length)}后缀`,
      );
      // 库里的也是替换后的
      const row = await prisma.comment.findUniqueOrThrow({
        where: { id: created.id },
        select: { content: true },
      });
      expect(row.content).toBe(created.content);
    });

    it('空内容 / 纯空白 → 20905；超长（>1000）→ 20906', async () => {
      const empty = await it6('post', '/comments', {
        token: aToken,
        body: { episodeId: paidEpisodeId, content: '' },
      });
      expect(empty.code).toBe(20905);

      const blank = await it6('post', '/comments', {
        token: aToken,
        body: { episodeId: paidEpisodeId, content: '   ' },
      });
      expect(blank.code).toBe(20905);

      const tooLong = await it6('post', '/comments', {
        token: aToken,
        body: { episodeId: paidEpisodeId, content: 'x'.repeat(1001) },
      });
      expect(tooLong.code).toBe(20906);
    });

    it('⚠️ 评论列表：游标分页 + `isLiked` + 不返回 HIDDEN/DELETED', async () => {
      // 再发两条，保证够翻页
      await it6('post', '/comments', {
        token: bToken,
        body: { episodeId: paidEpisodeId, content: `e2e 第二条 ${suffix}` },
      });
      const third = await it6('post', '/comments', {
        token: bToken,
        body: { episodeId: paidEpisodeId, content: `e2e 第三条 ${suffix}` },
      });
      const thirdId = (third.data as { id: number }).id;

      const first = await it6(
        'get',
        `/comments?episodeId=${paidEpisodeId}&limit=2`,
        {
          token: aToken,
        },
      );
      expect(first.code).toBe(0);
      const page1 = first.data as {
        list: Array<{ id: number; isLiked: boolean; likeCount: number }>;
        nextCursor: string | null;
        hasMore: boolean;
      };
      expect(page1.list).toHaveLength(2);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).not.toBeNull();

      const second = await it6(
        'get',
        `/comments?episodeId=${paidEpisodeId}&limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`,
        { token: aToken },
      );
      const page2 = second.data as {
        list: Array<{ id: number }>;
        nextCursor: string | null;
      };
      const ids = [...page1.list, ...page2.list].map((c) => c.id);
      expect(new Set(ids).size, '两页不重复').toBe(ids.length);

      // HIDDEN 的评论不下发，但库里还在
      await prisma.comment.update({
        where: { id: thirdId },
        data: { status: 'HIDDEN' },
      });
      const afterHide = await it6(
        'get',
        `/comments?episodeId=${paidEpisodeId}&limit=100`,
        {
          token: aToken,
        },
      );
      const visible = (afterHide.data as { list: Array<{ id: number }> }).list;
      expect(
        visible.some((c) => c.id === thirdId),
        '隐藏后列表不再返回',
      ).toBe(false);
      expect(
        (
          await prisma.comment.findUniqueOrThrow({
            where: { id: thirdId },
            select: { status: true },
          })
        ).status,
        '但库里记录仍在（status=HIDDEN）',
      ).toBe('HIDDEN');
    });

    it('⚠️ 三层可见性：剧下架后评论列表 → 20907（不是返回空列表）', async () => {
      try {
        await prisma.drama.update({
          where: { id: dramaId },
          data: { shelfStatus: 'OFFLINE' },
        });
        const res = await it6('get', `/comments?episodeId=${paidEpisodeId}`, {
          token: aToken,
        });
        expect(res.code).toBe(20907);
      } finally {
        await prisma.drama.update({
          where: { id: dramaId },
          data: { shelfStatus: 'ONLINE' },
        });
      }
    });

    it('⚠️ 三层可见性：集下架后评论列表 → 20907', async () => {
      try {
        await prisma.dramaEpisode.update({
          where: { id: paidEpisodeId },
          data: { shelfStatus: 'OFFLINE' },
        });
        const res = await it6('get', `/comments?episodeId=${paidEpisodeId}`, {
          token: aToken,
        });
        expect(res.code).toBe(20907);
      } finally {
        await prisma.dramaEpisode.update({
          where: { id: paidEpisodeId },
          data: { shelfStatus: 'ONLINE' },
        });
      }
    });

    it('⚠️ 用户 A 删用户 B 的评论 → 20902，状态与计数都不变', async () => {
      const bComment = await it6('post', '/comments', {
        token: bToken,
        body: { episodeId: paidEpisodeId, content: `e2e B 的评论 ${suffix}` },
      });
      const bCommentId = (bComment.data as { id: number }).id;
      const before = await episodeCounts();

      const res = await it6('delete', `/comments/${bCommentId}`, {
        token: aToken,
      });

      expect(res.code).toBe(20902);
      expect(
        (
          await prisma.comment.findUniqueOrThrow({
            where: { id: bCommentId },
            select: { status: true },
          })
        ).status,
      ).toBe('NORMAL');
      expect((await episodeCounts()).commentCount).toBe(before.commentCount);
    });

    it('⚠️ 删自己的评论：软删除 + 两级 commentCount 各 -1；重复删除幂等', async () => {
      const created = await it6('post', '/comments', {
        token: cToken,
        body: { episodeId: paidEpisodeId, content: `e2e 待删评论 ${suffix}` },
      });
      const commentId = (created.data as { id: number }).id;
      const dramaBefore = await dramaCounts();
      const episodeBefore = await episodeCounts();

      const del = await it6('delete', `/comments/${commentId}`, {
        token: cToken,
      });
      expect(del.code).toBe(0);

      expect(
        (
          await prisma.comment.findUniqueOrThrow({
            where: { id: commentId },
            select: { status: true },
          })
        ).status,
        '软删除（保留证据链）',
      ).toBe('DELETED');
      expect((await episodeCounts()).commentCount).toBe(
        episodeBefore.commentCount - 1,
      );
      expect((await dramaCounts()).commentCount).toBe(
        dramaBefore.commentCount - 1,
      );

      // 幂等：再删一次不再扣
      const again = await it6('delete', `/comments/${commentId}`, {
        token: cToken,
      });
      expect(again.code).toBe(0);
      expect((await episodeCounts()).commentCount).toBe(
        episodeBefore.commentCount - 1,
      );
      expect((await dramaCounts()).commentCount).toBe(
        dramaBefore.commentCount - 1,
      );
    });

    it('⚠️ `HIDDEN → DELETED` 的 delta 是 0（隐藏时已扣过，不能再扣）', async () => {
      const created = await it6('post', '/comments', {
        token: cToken,
        body: {
          episodeId: paidEpisodeId,
          content: `e2e 先隐藏后自删 ${suffix}`,
        },
      });
      const commentId = (created.data as { id: number }).id;

      // 模拟管理员隐藏（b07 未实现）：隐藏这一步按契约要 -1，这里直接改状态并手动扣一次
      await prisma.$transaction([
        prisma.comment.update({
          where: { id: commentId },
          data: { status: 'HIDDEN' },
        }),
        prisma.dramaEpisode.update({
          where: { id: paidEpisodeId },
          data: { commentCount: { decrement: 1 } },
        }),
        prisma.drama.update({
          where: { id: dramaId },
          data: { commentCount: { decrement: 1 } },
        }),
      ]);
      const dramaBefore = await dramaCounts();
      const episodeBefore = await episodeCounts();

      const del = await it6('delete', `/comments/${commentId}`, {
        token: cToken,
      });

      expect(del.code).toBe(0);
      expect(
        (
          await prisma.comment.findUniqueOrThrow({
            where: { id: commentId },
            select: { status: true },
          })
        ).status,
      ).toBe('DELETED');
      expect(
        (await episodeCounts()).commentCount,
        'HIDDEN→DELETED 不能再扣一次',
      ).toBe(episodeBefore.commentCount);
      expect((await dramaCounts()).commentCount).toBe(dramaBefore.commentCount);
    });

    it('⚠️ 点赞评论：并发 10 次只 +1；取消幂等', async () => {
      const created = await it6('post', '/comments', {
        token: bToken,
        body: { episodeId: paidEpisodeId, content: `e2e 待点赞评论 ${suffix}` },
      });
      const commentId = (created.data as { id: number }).id;

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          it6('post', `/comments/${commentId}/like`, { token: aToken }),
        ),
      );
      const after = await prisma.comment.findUniqueOrThrow({
        where: { id: commentId },
        select: { likeCount: true },
      });
      expect(after.likeCount).toBe(1);
      expect(
        results.every(
          (r) =>
            r.code === 0 && (r.data as { likeCount: number }).likeCount === 1,
        ),
      ).toBe(true);

      const unlike = await it6('delete', `/comments/${commentId}/like`, {
        token: aToken,
      });
      expect((unlike.data as { likeCount: number }).likeCount).toBe(0);
      const unlikeAgain = await it6('delete', `/comments/${commentId}/like`, {
        token: aToken,
      });
      expect((unlikeAgain.data as { likeCount: number }).likeCount).toBe(0);
    });

    it('评论列表里 `isLiked` 反映当前用户的点赞态', async () => {
      const created = await it6('post', '/comments', {
        token: bToken,
        body: { episodeId: paidEpisodeId, content: `e2e isLiked ${suffix}` },
      });
      const commentId = (created.data as { id: number }).id;
      await it6('post', `/comments/${commentId}/like`, { token: aToken });

      const res = await it6(
        'get',
        `/comments?episodeId=${paidEpisodeId}&limit=100`,
        {
          token: aToken,
        },
      );
      const item = (
        res.data as { list: Array<{ id: number; isLiked: boolean }> }
      ).list.find((c) => c.id === commentId);
      expect(item?.isLiked).toBe(true);

      // B 没点过赞 → 在同一条上是 false
      const asB = await it6(
        'get',
        `/comments?episodeId=${paidEpisodeId}&limit=100`,
        {
          token: bToken,
        },
      );
      const itemB = (
        asB.data as { list: Array<{ id: number; isLiked: boolean }> }
      ).list.find((c) => c.id === commentId);
      expect(itemB?.isLiked).toBe(false);
    });

    it('未登录 → 20003（列表 / 发布 / 删除）', async () => {
      expect(
        (await it6('get', `/comments?episodeId=${paidEpisodeId}`)).code,
      ).toBe(20003);
      expect(
        (
          await it6('post', '/comments', {
            body: { episodeId: paidEpisodeId, content: 'x' },
          })
        ).code,
      ).toBe(20003);
      expect((await it6('delete', '/comments/1')).code).toBe(20003);
    });
  });

  // ══════════════════════════ 举报 ══════════════════════════

  describe('举报', () => {
    it('⚠️ 重复举报 → 20903（唯一索引兜底）', async () => {
      const created = await it6('post', '/comments', {
        token: bToken,
        body: { episodeId: paidEpisodeId, content: `e2e 被举报评论 ${suffix}` },
      });
      const commentId = (created.data as { id: number }).id;

      const first = await it6('post', '/reports', {
        token: aToken,
        body: {
          targetType: 'COMMENT',
          targetId: commentId,
          reason: '内容违规',
        },
      });
      expect(first.code).toBe(0);

      const second = await it6('post', '/reports', {
        token: aToken,
        body: {
          targetType: 'COMMENT',
          targetId: commentId,
          reason: '内容违规',
        },
      });
      expect(second.code).toBe(20903);
      expect(
        await prisma.report.count({
          where: {
            reporterId: aId,
            targetType: 'COMMENT',
            targetId: commentId,
          },
        }),
      ).toBe(1);
    });

    it('⚠️ 并发 5 次举报同一目标 → 只 1 条记录，其余 20903', async () => {
      const created = await it6('post', '/comments', {
        token: bToken,
        body: {
          episodeId: paidEpisodeId,
          content: `e2e 并发举报目标 ${suffix}`,
        },
      });
      const commentId = (created.data as { id: number }).id;

      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          it6('post', '/reports', {
            token: cToken,
            body: {
              targetType: 'COMMENT',
              targetId: commentId,
              reason: '低俗不良',
            },
          }),
        ),
      );

      expect(results.filter((r) => r.code === 0)).toHaveLength(1);
      expect(results.filter((r) => r.code === 20903)).toHaveLength(4);
      expect(
        await prisma.report.count({
          where: {
            reporterId: cId,
            targetType: 'COMMENT',
            targetId: commentId,
          },
        }),
      ).toBe(1);
    });

    it('⚠️ 举报自己发的评论 → 20904', async () => {
      const created = await it6('post', '/comments', {
        token: aToken,
        body: { episodeId: paidEpisodeId, content: `e2e 自己的评论 ${suffix}` },
      });
      const commentId = (created.data as { id: number }).id;

      const res = await it6('post', '/reports', {
        token: aToken,
        body: {
          targetType: 'COMMENT',
          targetId: commentId,
          reason: '内容违规',
        },
      });
      expect(res.code).toBe(20904);
      expect(
        await prisma.report.count({
          where: {
            reporterId: aId,
            targetType: 'COMMENT',
            targetId: commentId,
          },
        }),
      ).toBe(0);
    });

    it('举报剧集 / 剧：成功（只校验目标存在）', async () => {
      const episode = await it6('post', '/reports', {
        token: aToken,
        body: {
          targetType: 'EPISODE',
          targetId: paidEpisodeId,
          reason: '侵权盗版',
        },
      });
      expect(episode.code).toBe(0);

      const drama = await it6('post', '/reports', {
        token: aToken,
        body: {
          targetType: 'DRAMA',
          targetId: dramaId,
          reason: '其他',
          description: '补充说明',
        },
      });
      expect(drama.code).toBe(0);
    });

    it('举报不存在的目标 → COMMENT 走 20902；EPISODE/DRAMA 走 20907', async () => {
      const comment = await it6('post', '/reports', {
        token: aToken,
        body: {
          targetType: 'COMMENT',
          targetId: 999_999_999,
          reason: '内容违规',
        },
      });
      expect(comment.code).toBe(20902);

      const episode = await it6('post', '/reports', {
        token: aToken,
        body: {
          targetType: 'EPISODE',
          targetId: 999_999_999,
          reason: '内容违规',
        },
      });
      expect(episode.code).toBe(20907);
    });

    it('非法 targetType → 10001（HTTP 400，框架级）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${INTERACTION}/reports`)
        .set(auth(aToken))
        .send({ targetType: 'WRONG', targetId: dramaId, reason: 'x' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(10001);
    });

    it('未登录 → 20003', async () => {
      const res = await it6('post', '/reports', {
        body: { targetType: 'DRAMA', targetId: dramaId, reason: 'x' },
      });
      expect(res.code).toBe(20003);
    });
  });
});
