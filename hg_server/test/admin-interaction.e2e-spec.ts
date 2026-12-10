import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { hashPassword, randomPassword } from './support/fixtures.js';

/**
 * b07-interaction（`S5-2`）e2e —— 契约 `docs/b07-interaction.md` **第七节验收清单**的机器化版本。
 *
 * ⚠️ **本文件由 Lead 串行执行**（连远程 MySQL），不在 `npm run test` 里；本文件作者不跑。
 *
 * ## 完全自包含
 *
 * | 依赖 | 怎么来的 |
 * |---|---|
 * | 三个后台账号（超管 / ADMIN / CREATOR） | 自己 `prisma.adminUser.create` + 登录接口取 token |
 * | 6 个 C 端用户 | 自己调注册接口建（`b07_e2e_*`） |
 * | 剧 + 3 集（`ONLINE + APPROVED + READY`） | 自己 `prisma` 建 |
 * | 评论 / 举报 | 用 **C 端接口**产生（真正走通 `c06` 的写入路径） |
 * | 屏蔽词 | 用**本模块接口**建，前缀 `b07e2e{suffix}_` 便于清理 |
 *
 * ## 几条必须遵守的写法
 *
 * - **先登记后断言**（`track()`）：请求发出去那一行可能已经建好了，断言失败会
 *   跳过登记 → `afterAll` 清不掉 → 跨轮污染（`s00` §10.1 有实测记录）。
 * - **举报 id 一律用复合唯一键回查**（`reporterId + targetType + targetId`）——
 *   库里可能留有别的 spec / 上一轮的 `PENDING` 举报，`findFirst` 会捞到别人的，
 *   于是「下架了别的剧」这种错误会伪装成断言失败。
 * - **计数断言一律用增量**（同一部自建剧上多个用例会改计数）。
 * - 剧 / 集的**状态用例放在最后**（下架是不可逆方向），避免影响前面的可见性用例。
 */
describe('AdminInteraction (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const API = '/api/admin/interaction';
  const C = '/api/user/interaction';
  const suffix = Date.now().toString(36);

  const adminPassword = randomPassword();
  const userPassword = randomPassword();

  let superId = 0;
  let superToken = '';
  let adminId = 0;
  let adminToken = '';
  let creatorToken = '';

  /** 6 个 C 端用户：a 发评论，b–f 举报 */
  const userIds: number[] = [];
  const userTokens: string[] = [];

  let dramaId = 0;
  let ep1 = 0;
  let ep2 = 0;
  let ep3 = 0;

  const createdAdminIds: number[] = [];
  const createdUserIds: number[] = [];
  const createdDramaIds: number[] = [];
  const createdEpisodeIds: number[] = [];
  const createdCommentIds: number[] = [];

  /** 临时屏蔽词前缀（清理用） */
  const wordPrefix = `b07e2e${suffix}_`;

  // ────────────────────────── 通用封装 ──────────────────────────

  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  async function call(
    method: 'get' | 'post' | 'put' | 'delete',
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

  /** 本模块接口（`/api/admin/interaction`） */
  const adm = (
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    opts: { token?: string; body?: unknown } = {},
  ) => call(method, `${API}${path}`, opts);

  /** C 端互动接口 */
  const c6 = (
    method: 'get' | 'post' | 'delete',
    path: string,
    opts: { token?: string; body?: unknown } = {},
  ) => call(method, `${C}${path}`, opts);

  /** 先登记，后断言（`s00` §10.1）：读不到 id 也不抛，交给后面的断言去报错 */
  function track(list: number[], res: { data?: unknown }): number {
    const data = res?.data;
    const id =
      data !== null && typeof data === 'object' && 'id' in data
        ? (data as { id?: unknown }).id
        : undefined;
    if (typeof id === 'number') list.push(id);
    return id as number;
  }

  async function makeAdmin(
    role: 'SUPER_ADMIN' | 'ADMIN' | 'CREATOR',
    tag: string,
  ) {
    const row = await prisma.adminUser.create({
      data: {
        username: `b07_${tag}_${suffix}`,
        passwordHash: await hashPassword(adminPassword),
        nickname: `B07 ${tag}`,
        role,
        status: 'ACTIVE',
        passwordChangedAt: null,
      },
      select: { id: true, username: true },
    });
    createdAdminIds.push(row.id);
    const res = await call('post', '/api/admin/auth/login', {
      body: { username: row.username, password: adminPassword },
    });
    expect(
      res.code,
      `后台登录 ${row.username} 失败：${JSON.stringify(res)}`,
    ).toBe(0);
    return { id: row.id, token: (res.data as { token: string }).token };
  }

  async function registerUser(
    tag: string,
  ): Promise<{ id: number; token: string }> {
    const username = `b07_e2e_${tag}_${suffix}`;
    const res = await call('post', '/api/user/auth/register', {
      body: { username, password: userPassword },
    });
    expect(res.code, `注册 ${username} 失败：${JSON.stringify(res)}`).toBe(0);
    const data = res.data as { token: string; user: { id: number } };
    createdUserIds.push(data.user.id);
    return { id: data.user.id, token: data.token };
  }

  /** 两级 `commentCount`（增量断言用） */
  async function counts(
    episodeId: number,
  ): Promise<{ episode: number; drama: number }> {
    const [ep, dr] = await Promise.all([
      prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: episodeId },
        select: { commentCount: true },
      }),
      prisma.drama.findUniqueOrThrow({
        where: { id: dramaId },
        select: { commentCount: true },
      }),
    ]);
    return { episode: ep.commentCount, drama: dr.commentCount };
  }

  /** C 端评论列表里可见的评论 id（隐藏/删除后必须消失） */
  async function visibleCommentIds(
    token: string,
    episodeId = ep1,
  ): Promise<number[]> {
    const res = await c6('get', `/comments?episodeId=${episodeId}&limit=100`, {
      token,
    });
    expect(res.code, `评论列表失败：${JSON.stringify(res)}`).toBe(0);
    return ((res.data as { list: Array<{ id: number }> }).list ?? []).map(
      (c) => c.id,
    );
  }

  /** 用 C 端接口发一条评论（走通 c06 的写入路径），返回评论 id */
  async function postComment(
    token: string,
    content: string,
    episodeId = ep1,
  ): Promise<number> {
    const res = await c6('post', '/comments', {
      token,
      body: { episodeId, content },
    });
    expect(res.code, `发评论失败：${JSON.stringify(res)}`).toBe(0);
    const id = track(createdCommentIds, res);
    expect(typeof id).toBe('number');
    return id;
  }

  /**
   * 用 C 端接口举报，并按**复合唯一键**回查它自己的 report id。
   *
   * ⚠️ 不要用 `findFirst({ targetType, targetId, status: 'PENDING' })` ——
   *    库里可能还有别的 spec / 上一轮留下的同类型 PENDING 举报（`findFirst` 默认
   *    按主键升序，会捞到最老的那条），于是处置会落到别的目标上。
   */
  async function postReport(
    reporterId: number,
    token: string,
    targetType: 'COMMENT' | 'DRAMA' | 'EPISODE',
    targetId: number,
    reason = '违规内容',
  ): Promise<number> {
    const res = await c6('post', '/reports', {
      token,
      body: { targetType, targetId, reason },
    });
    expect(res.code, `举报失败：${JSON.stringify(res)}`).toBe(0);
    const row = await prisma.report.findUniqueOrThrow({
      where: {
        reporterId_targetType_targetId: { reporterId, targetType, targetId },
      },
      select: { id: true },
    });
    return row.id;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);
    prisma = app.get(PrismaService);

    const superAdmin = await makeAdmin('SUPER_ADMIN', 'super');
    superId = superAdmin.id;
    superToken = superAdmin.token;
    const admin = await makeAdmin('ADMIN', 'admin');
    adminId = admin.id;
    adminToken = admin.token;
    const creator = await makeAdmin('CREATOR', 'creator');
    creatorToken = creator.token;

    // 自建剧 + 3 集（ep3 专供 OFFLINE_EPISODE，避免影响评论用例所在的 ep1）
    const anchorCreator = creator;
    const drama = await prisma.drama.create({
      data: {
        title: `b07 e2e 临时剧 ${suffix}`,
        cover: `cover/${anchorCreator.id}/b07-e2e.jpg`,
        description: '评论与举报模块 e2e 自建数据',
        creatorId: anchorCreator.id,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        episodePriceCoin: 38,
        freeEpisodeCount: 1,
      },
      select: { id: true },
    });
    dramaId = drama.id;
    createdDramaIds.push(drama.id);

    for (let epNo = 1; epNo <= 3; epNo += 1) {
      const ep = await prisma.dramaEpisode.create({
        data: {
          dramaId,
          epNo,
          durationMs: 1000,
          videoUrl: `hls/${dramaId}/${epNo}/index.m3u8`,
          mediaStatus: 'READY',
          isFree: epNo === 1,
          auditStatus: 'APPROVED',
          shelfStatus: 'ONLINE',
        },
        select: { id: true },
      });
      createdEpisodeIds.push(ep.id);
      if (epNo === 1) ep1 = ep.id;
      if (epNo === 2) ep2 = ep.id;
      if (epNo === 3) ep3 = ep.id;
    }

    // 6 个 C 端用户：a 发评论，b–f 举报（同一评论被 5 人举报）
    for (const tag of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const u = await registerUser(tag);
      userIds.push(u.id);
      userTokens.push(u.token);
    }
  });

  afterAll(async () => {
    // ⚠️ 顺序遵循外键方向（引用方先删）
    if (createdEpisodeIds.length > 0) {
      await prisma.commentLike.deleteMany({
        where: { comment: { episodeId: { in: createdEpisodeIds } } },
      });
      await prisma.comment.deleteMany({
        where: { episodeId: { in: createdEpisodeIds } },
      });
    }
    if (createdCommentIds.length > 0) {
      await prisma.commentLike.deleteMany({
        where: { commentId: { in: createdCommentIds } },
      });
      await prisma.comment.deleteMany({
        where: { id: { in: createdCommentIds } },
      });
    }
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
      // ⚠️ report 必须在 admin_user / user 之前删（reporterId / handlerId 都是外键）
      await prisma.report.deleteMany({
        where: { reporterId: { in: createdUserIds } },
      });
    }
    if (createdDramaIds.length > 0) {
      await prisma.dramaAuditLog.deleteMany({
        where: { dramaId: { in: createdDramaIds } },
      });
    }
    if (createdAdminIds.length > 0) {
      await prisma.adminOperationLog.deleteMany({
        where: { adminUserId: { in: createdAdminIds } },
      });
    }
    if (createdUserIds.length > 0) {
      // ⚠️ 注册接口会建 `coin_account` 等行，漏一个 `user.deleteMany` 就撞外键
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
    if (createdEpisodeIds.length > 0) {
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
    // 只删本文件建的临时屏蔽词（前缀隔离）
    await prisma.sensitiveWord.deleteMany({
      where: { word: { startsWith: wordPrefix } },
    });

    // ⚠️ **`admin_user` 本体必须删** —— 上面只删了 `adminOperationLog`
    //    （那是它的外键引用），漏掉本体就会每跑一次在库里留下 3 个测试管理员。
    //    2026-10-09 首次执行时实测泄漏 `b07_{super,admin,creator}_<suffix>` 3 个，
    //    已补此处并复跑确认。
    if (createdAdminIds.length > 0) {
      await prisma.adminUser.deleteMany({
        where: { id: { in: createdAdminIds } },
      });
    }

    await app.close();
  });

  // ══════════════════════════ 1. 模块门禁 ══════════════════════════

  describe('权限（§七第 10 条）', () => {
    it('CREATOR 访问全部 8 条路由都是 20102', async () => {
      const probes: Array<[string, string, object?]> = [
        ['get', '/comments'],
        ['put', '/comments/1/status', { status: 'HIDDEN' }],
        ['delete', '/comments/1'],
        ['get', '/reports'],
        ['post', '/reports/1/handle', { action: 'REJECT', remark: 'x' }],
        ['get', '/sensitive-words'],
        ['post', '/sensitive-words', { words: ['x'] }],
        ['delete', '/sensitive-words/1'],
      ];

      for (const [method, path, body] of probes) {
        const res = await adm(method as 'get', path, {
          token: creatorToken,
          body,
        });
        expect(res.code, `${method.toUpperCase()} ${path}`).toBe(20102);
      }
    });

    it('ADMIN 可读评论 / 举报 / 词库（本模块门禁不是「仅超管」）', async () => {
      for (const path of ['/comments', '/reports', '/sensitive-words']) {
        const res = await adm('get', path, { token: adminToken });
        expect(res.code, `GET ${path}`).toBe(0);
      }
    });
  });

  // ══════════════════════════ 2. 屏蔽词库 ══════════════════════════

  describe('屏蔽词库', () => {
    it('新增 BLOCK 词后**立即**生效：C 端发含该词的评论被拦（§七第 7 条）', async () => {
      const word = `${wordPrefix}blockword`;

      const created = await adm('post', '/sensitive-words', {
        token: adminToken,
        body: { words: word, level: 'BLOCK' },
      });
      expect(created.code).toBe(0);
      expect(created.data).toEqual({ inserted: 1, skipped: 0 });

      // ⚠️ 不刷新缓存的话这里会拿到 0（最长 60 秒才生效）
      const blocked = await c6('post', '/comments', {
        token: userTokens[0]!,
        body: { episodeId: ep1, content: `这里含 ${word} 的评论` },
      });
      expect(blocked.code, '新增的 BLOCK 词必须立即生效').toBe(20901);

      // 列表搜得到 + 删除后失效
      const list = await adm(
        'get',
        `/sensitive-words?keyword=${encodeURIComponent(word)}`,
        {
          token: adminToken,
        },
      );
      const rows = (list.data as { list: Array<{ id: number; word: string }> })
        .list;
      const row = rows.find((r) => r.word === word);
      expect(row, '刚建的词必须能在列表里搜到').toBeTruthy();

      const removed = await adm('delete', `/sensitive-words/${row!.id}`, {
        token: adminToken,
      });
      expect(removed.code).toBe(0);

      // 删词也要立刻刷新缓存：同一个词不再拦截
      const afterDelete = await c6('post', '/comments', {
        token: userTokens[0]!,
        body: { episodeId: ep1, content: `删除词后 ${word} 可以发了` },
      });
      expect(afterDelete.code, '删除词后必须立即放行').toBe(0);
      track(createdCommentIds, afterDelete);
    });

    it('批量导入 300 词 < 2 秒；重复词被跳过（§七第 8 条）', async () => {
      const words = Array.from({ length: 300 }, (_, i) => `${wordPrefix}w${i}`);

      const started = Date.now();
      const first = await adm('post', '/sensitive-words', {
        token: adminToken,
        body: { words, level: 'BLOCK' },
      });
      const elapsed = Date.now() - started;

      expect(first.code).toBe(0);
      expect(first.data).toEqual({ inserted: 300, skipped: 0 });
      expect(elapsed, `300 词批量导入耗时 ${elapsed}ms`).toBeLessThan(2000);

      // ⚠️ 单条插入 300 次会把接口拖垮 —— 这里必须是「一条 INSERT ... IGNORE」
      const second = await adm('post', '/sensitive-words', {
        token: adminToken,
        body: { words, level: 'BLOCK' },
      });
      expect(second.data).toEqual({ inserted: 0, skipped: 300 });
    });

    it('逗号 / 换行分隔的一整段文本也能导入；空词表 → 21405', async () => {
      const res = await adm('post', '/sensitive-words', {
        token: adminToken,
        body: {
          words: `${wordPrefix}comma,\n${wordPrefix}newline；${wordPrefix}upper、`,
        },
      });
      expect(res.code).toBe(0);
      expect(res.data).toMatchObject({ inserted: 3, skipped: 0 });

      const empty = await adm('post', '/sensitive-words', {
        token: adminToken,
        body: { words: '   \n , , ' },
      });
      expect(empty.code).toBe(21405);
    });

    it('删除不存在的词幂等成功；词库处置写 admin_operation_log', async () => {
      const res = await adm('delete', '/sensitive-words/99999999', {
        token: adminToken,
      });
      expect(res.code).toBe(0);
      expect(res.data).toEqual({ ok: true });

      const logs = await prisma.adminOperationLog.count({
        where: { adminUserId: adminId, action: 'SENSITIVE_WORD_CREATE' },
      });
      expect(logs).toBeGreaterThanOrEqual(1);
    });
  });

  // ══════════════════════════ 3. 评论处置 ══════════════════════════

  describe('评论管理（§七第 1–3、9 条）', () => {
    let target = 0;

    it('隐藏 → C 端列表不再返回、两级 commentCount 各 -1；恢复 → +1', async () => {
      target = await postComment(
        userTokens[0]!,
        `b07 e2e 待处置评论 ${suffix}`,
      );
      // 让「删除清理 comment_like」有数据可清
      await c6('post', `/comments/${target}/like`, { token: userTokens[1]! });
      expect(await visibleCommentIds(userTokens[1]!)).toContain(target);

      const before = await counts(ep1);
      const hide = await adm('put', `/comments/${target}/status`, {
        token: adminToken,
        body: { status: 'HIDDEN' },
      });
      expect(hide.code).toBe(0);
      expect(hide.data).toMatchObject({
        id: target,
        status: 'HIDDEN',
        changed: true,
      });

      const afterHide = await counts(ep1);
      expect(afterHide.episode, '集级计数要减 1').toBe(before.episode - 1);
      expect(afterHide.drama, '剧级计数要减 1（两级口径）').toBe(
        before.drama - 1,
      );
      expect(await visibleCommentIds(userTokens[1]!)).not.toContain(target);

      // 幂等：再隐藏一次不双扣
      const hideAgain = await adm('put', `/comments/${target}/status`, {
        token: adminToken,
        body: { status: 'HIDDEN' },
      });
      expect(hideAgain.code).toBe(0);
      expect(hideAgain.data).toMatchObject({ changed: false });
      expect(await counts(ep1)).toEqual(afterHide);

      const restore = await adm('put', `/comments/${target}/status`, {
        token: adminToken,
        body: { status: 'NORMAL' },
      });
      expect(restore.code).toBe(0);
      expect(restore.data).toMatchObject({ status: 'NORMAL', changed: true });
      expect(await counts(ep1)).toEqual(before);
      expect(await visibleCommentIds(userTokens[1]!)).toContain(target);

      // 处置留痕（幂等那次不写）
      expect(
        await prisma.adminOperationLog.count({
          where: {
            action: 'COMMENT_HIDE',
            targetType: 'comment',
            targetId: target,
          },
        }),
      ).toBe(1);
      expect(
        await prisma.adminOperationLog.count({
          where: { action: 'COMMENT_RESTORE', targetId: target },
        }),
      ).toBe(1);
    });

    it('隐藏不存在的评论 → 21401', async () => {
      const res = await adm('put', '/comments/99999999/status', {
        token: adminToken,
        body: { status: 'HIDDEN' },
      });
      expect(res.code).toBe(21401);
    });

    it('删除 → 软删 + comment_like 一并清理 + 计数 -1；重复删除幂等', async () => {
      expect(target).toBeGreaterThan(0);
      const before = await counts(ep1);
      expect(
        await prisma.commentLike.count({ where: { commentId: target } }),
      ).toBe(1);

      const del = await adm('delete', `/comments/${target}`, {
        token: adminToken,
      });
      expect(del.code).toBe(0);
      expect(del.data).toMatchObject({
        id: target,
        status: 'DELETED',
        changed: true,
      });

      // ⚠️ 软删：行还在（证据链），状态是 DELETED
      const row = await prisma.comment.findUniqueOrThrow({
        where: { id: target },
      });
      expect(row.status).toBe('DELETED');
      expect(
        await prisma.commentLike.count({ where: { commentId: target } }),
      ).toBe(0);
      expect(await visibleCommentIds(userTokens[1]!)).not.toContain(target);

      const afterDel = await counts(ep1);
      expect(afterDel.episode).toBe(before.episode - 1);
      expect(afterDel.drama).toBe(before.drama - 1);

      const delAgain = await adm('delete', `/comments/${target}`, {
        token: adminToken,
      });
      expect(delAgain.code).toBe(0);
      expect(delAgain.data).toMatchObject({ changed: false });
      expect(await counts(ep1)).toEqual(afterDel);

      expect(
        await prisma.adminOperationLog.count({
          where: { action: 'COMMENT_DELETE', targetId: target },
        }),
      ).toBe(1);
    });

    it('评论列表按剧 / 集 / 用户 / 状态筛选，且后台能看到 HIDDEN', async () => {
      const hidden = await postComment(
        userTokens[0]!,
        `b07 e2e 隐藏态评论 ${suffix}`,
      );
      await adm('put', `/comments/${hidden}/status`, {
        token: adminToken,
        body: { status: 'HIDDEN' },
      });

      const byDrama = await adm(
        'get',
        `/comments?dramaId=${dramaId}&pageSize=100`,
        {
          token: adminToken,
        },
      );
      expect(byDrama.code).toBe(0);
      expect(
        (byDrama.data as { list: Array<{ id: number }> }).list.map((c) => c.id),
      ).toContain(hidden);

      const byStatus = await adm(
        'get',
        `/comments?episodeId=${ep1}&status=HIDDEN&pageSize=100`,
        {
          token: adminToken,
        },
      );
      expect(
        (byStatus.data as { list: Array<{ id: number }> }).list.map(
          (c) => c.id,
        ),
      ).toContain(hidden);

      const byUser = await adm(
        'get',
        `/comments?userId=${userIds[0]}&pageSize=100`,
        {
          token: adminToken,
        },
      );
      expect(byUser.code).toBe(0);
      expect(
        (byUser.data as { list: Array<{ userId: number }> }).list.every(
          (c) => c.userId === userIds[0],
        ),
      ).toBe(true);
    });
  });

  // ══════════════════════════ 4. 举报处置 ══════════════════════════

  describe('举报队列与处置（§七第 4–6、9 条）', () => {
    let target = 0;

    it('队列默认按等待时长升序（§七第 6 条）', async () => {
      // 造一条「2 小时前提交」的举报（直接落库，才能造出等待时长差异）
      const backdated = await prisma.report.create({
        data: {
          reporterId: userIds[0]!,
          targetType: 'DRAMA',
          targetId: dramaId,
          reason: '积压举报',
          createdAt: new Date(Date.now() - 2 * 3600_000),
        },
        select: { id: true, createdAt: true },
      });

      const res = await adm(
        'get',
        '/reports?status=PENDING&targetType=DRAMA&pageSize=50',
        {
          token: adminToken,
        },
      );
      expect(res.code).toBe(0);
      const list = (
        res.data as {
          list: Array<{ id: number; createdAt: string; waitingHours: number }>;
        }
      ).list;
      expect(list.length).toBeGreaterThanOrEqual(1);

      // 全局：非递减
      const times = list.map((r) => new Date(r.createdAt).getTime());
      expect([...times].sort((a, b) => a - b)).toEqual(times);

      // 我这条 2 小时前的必须出现在「不比它晚」的举报之后（允许库里还有更老的积压）
      const idx = list.findIndex((r) => r.id === backdated.id);
      expect(idx, '自己造的举报必须在列表里').toBeGreaterThanOrEqual(0);
      const mine = list[idx]!;
      expect(mine.waitingHours).toBeGreaterThanOrEqual(2);
      for (const before of list.slice(0, idx)) {
        expect(new Date(before.createdAt).getTime()).toBeLessThanOrEqual(
          new Date(mine.createdAt).getTime(),
        );
      }
    });

    it('一条评论被 5 人举报：处理一条后其余 4 条同态，且字段非空（§七第 4、5 条）', async () => {
      target = await postComment(
        userTokens[0]!,
        `b07 e2e 被举报评论 ${suffix}`,
      );

      const reportIds: number[] = [];
      for (let i = 1; i <= 5; i += 1) {
        reportIds.push(
          await postReport(
            userIds[i]!,
            userTokens[i]!,
            'COMMENT',
            target,
            '含违规信息',
          ),
        );
      }
      expect(
        new Set(reportIds).size,
        '5 个不同用户对同一评论各有一条举报',
      ).toBe(5);

      const res = await adm('post', `/reports/${reportIds[0]!}/handle`, {
        token: adminToken,
        body: { action: 'HIDE_COMMENT', remark: '含违规信息' },
      });
      expect(res.code, JSON.stringify(res)).toBe(0);
      expect(res.data).toMatchObject({
        handledReports: 5,
        contentChanged: true,
      });

      const rows = await prisma.report.findMany({
        where: { id: { in: reportIds } },
        orderBy: { id: 'asc' },
      });
      expect(rows).toHaveLength(5);
      for (const row of rows) {
        expect(row.status).toBe('HANDLED');
        // ⚠️ 三者都不得为空（契约 5.4）—— 举报处置最容易产生纠纷
        expect(row.handlerId, `report#${row.id} handlerId`).toBe(adminId);
        expect(row.handleRemark).toBe('含违规信息');
        expect(row.handledAt).not.toBeNull();
      }

      const comment = await prisma.comment.findUniqueOrThrow({
        where: { id: target },
      });
      expect(comment.status).toBe('HIDDEN');

      // ⚠️ 5 条举报 → 只写 1 条日志（不是 5 条）
      expect(
        await prisma.adminOperationLog.count({
          where: {
            action: 'REPORT_HANDLE',
            targetType: 'comment',
            targetId: target,
          },
        }),
      ).toBe(1);

      // 重复处置同一目标 → 幂等：不报错、不重复写日志
      const again = await adm('post', `/reports/${reportIds[0]!}/handle`, {
        token: adminToken,
        body: { action: 'HIDE_COMMENT', remark: '含违规信息' },
      });
      expect(again.code, '重复处置同一目标不得报错').toBe(0);
      expect(again.data).toMatchObject({
        handledReports: 0,
        contentChanged: false,
      });
      expect(
        await prisma.adminOperationLog.count({
          where: {
            action: 'REPORT_HANDLE',
            targetType: 'comment',
            targetId: target,
          },
        }),
      ).toBe(1);
    });

    it('REJECT：同目标举报一起置 REJECTED，内容不动', async () => {
      const commentId = await postComment(
        userTokens[0]!,
        `b07 e2e 被驳回举报 ${suffix}`,
      );
      const r1 = await postReport(
        userIds[2]!,
        userTokens[2]!,
        'COMMENT',
        commentId,
        '疑似违规',
      );
      const r2 = await postReport(
        userIds[3]!,
        userTokens[3]!,
        'COMMENT',
        commentId,
        '疑似违规',
      );

      const res = await adm('post', `/reports/${r1}/handle`, {
        token: adminToken,
        body: { action: 'REJECT', remark: '举报不成立' },
      });
      expect(res.code).toBe(0);
      expect(res.data).toMatchObject({ status: 'REJECTED', handledReports: 2 });

      const rows = await prisma.report.findMany({
        where: { id: { in: [r1, r2] } },
      });
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.status === 'REJECTED')).toBe(true);
      const comment = await prisma.comment.findUniqueOrThrow({
        where: { id: commentId },
      });
      expect(comment.status, 'REJECT 不得改评论状态').toBe('NORMAL');
    });

    it('action 与目标类型不符 → 21403；举报不存在 → 21402；空 remark → 10001', async () => {
      const notFound = await adm('post', '/reports/99999999/handle', {
        token: adminToken,
        body: { action: 'REJECT', remark: 'x' },
      });
      expect(notFound.code).toBe(21402);

      const dramaReport = await postReport(
        userIds[4]!,
        userTokens[4]!,
        'DRAMA',
        dramaId,
        '整剧违规',
      );

      const mismatch = await adm('post', `/reports/${dramaReport}/handle`, {
        token: adminToken,
        body: { action: 'HIDE_COMMENT', remark: 'x' },
      });
      expect(mismatch.code).toBe(21403);

      // 空 remark 由 DTO 拦住（**HTTP 400** + 10001，框架级）——「handlerId 非空」的前提
      const emptyRemark = await request(app.getHttpServer())
        .post(`${API}/reports/${dramaReport}/handle`)
        .set(auth(adminToken))
        .send({ action: 'REJECT', remark: '   ' })
        .expect(400);
      expect(emptyRemark.body.code).toBe(10001);
    });

    it('ADMIN 对 DRAMA 举报：OFFLINE_DRAMA 仅超管 → 20102；REJECT 可用', async () => {
      // ⚠️ 换一个举报人：`(reporterId, targetType, targetId)` 唯一，
      //    同一个人对同一部剧只能举报一次（e 在前面那条用例里已经举报过这部剧）
      const dramaReport = await postReport(
        userIds[3]!,
        userTokens[3]!,
        'DRAMA',
        dramaId,
        '整剧违规',
      );

      const forbidden = await adm('post', `/reports/${dramaReport}/handle`, {
        token: adminToken,
        body: { action: 'OFFLINE_DRAMA', remark: '整剧下架' },
      });
      expect(forbidden.code, '下架整剧仅超管（同 content:offline）').toBe(
        20102,
      );

      const drama = await prisma.drama.findUniqueOrThrow({
        where: { id: dramaId },
      });
      expect(drama.shelfStatus, '被拒后不得改剧状态').toBe('ONLINE');

      const rejected = await adm('post', `/reports/${dramaReport}/handle`, {
        token: adminToken,
        body: { action: 'REJECT', remark: '举报不成立' },
      });
      expect(rejected.code).toBe(0);
      expect(rejected.data).toMatchObject({ status: 'REJECTED' });
    });
  });

  // ══════════════════════════ 5. OFFLINE_EPISODE ══════════════════════════

  describe('OFFLINE_EPISODE（契约 5.4 的专项说明）', () => {
    it('下架该集时**同时**把 auditStatus 置 REJECTED，写 drama_audit_log，且不碰剧状态', async () => {
      const report = await postReport(
        userIds[2]!,
        userTokens[2]!,
        'EPISODE',
        ep3,
        '这一集违规',
      );

      const res = await adm('post', `/reports/${report}/handle`, {
        token: superToken,
        body: { action: 'OFFLINE_EPISODE', remark: '含违规画面' },
      });
      expect(res.code, JSON.stringify(res)).toBe(0);
      expect(res.data).toMatchObject({
        handledReports: 1,
        contentChanged: true,
      });

      const ep = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: ep3 },
      });
      expect(ep.shelfStatus).toBe('OFFLINE');
      // ⚠️ 关键：只改 shelfStatus 会被「重新上架」静默复活
      expect(ep.auditStatus).toBe('REJECTED');

      const auditLog = await prisma.dramaAuditLog.findFirst({
        where: { episodeId: ep3, action: 'REJECTED' },
        orderBy: { id: 'desc' },
      });
      expect(auditLog, '必须留一条集级 REJECTED 审核日志').toBeTruthy();
      expect(auditLog!.remark).toBe('举报处置：含违规画面');

      // ⚠️ **不调 recompute**：剧状态与 `auditRemark` 保持原样
      const drama = await prisma.drama.findUniqueOrThrow({
        where: { id: dramaId },
        select: { auditStatus: true, auditRemark: true, shelfStatus: true },
      });
      expect(drama.auditStatus, '举报处置不是审核结论，不得改写剧状态').toBe(
        'APPROVED',
      );
      expect(
        drama.auditRemark,
        '「举报处置：…」不得混进审核驳回理由',
      ).toBeNull();

      // 处置留痕
      expect(
        await prisma.adminOperationLog.count({
          where: {
            action: 'REPORT_HANDLE',
            targetType: 'episode',
            targetId: ep3,
            adminUserId: superId,
          },
        }),
      ).toBe(1);
    });

    it('「剧下架 → 重新上架」不得让被举报下架的集复活', async () => {
      const shelf = (status: 'OFFLINE' | 'ONLINE') =>
        call('put', `/api/admin/content/dramas/${dramaId}/shelf`, {
          token: superToken,
          body: { shelfStatus: status },
        });

      expect((await shelf('OFFLINE')).code).toBe(0);
      const online = await shelf('ONLINE');
      expect(online.code, JSON.stringify(online)).toBe(0);

      const ep3Row = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: ep3 },
      });
      expect(
        ep3Row.shelfStatus,
        'auditStatus=REJECTED 的集必须被重新上架排除在外',
      ).toBe('OFFLINE');
      // 其余已过审的集正常回到 ONLINE（下架是联动全部，不是只动这一集）
      const ep2Row = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: ep2 },
      });
      expect(ep2Row.shelfStatus).toBe('ONLINE');
    });
  });

  // ══════════════════════════ 6. OFFLINE_DRAMA ══════════════════════════

  describe('OFFLINE_DRAMA（仅超管，复用 b03 5.10）', () => {
    it('下架整剧：剧 + 全部在线集一起 OFFLINE，DRAMA_OFFLINE 与 REPORT_HANDLE 都有记录', async () => {
      const report = await postReport(
        userIds[5]!,
        userTokens[5]!,
        'DRAMA',
        dramaId,
        '整剧违规',
      );

      const res = await adm('post', `/reports/${report}/handle`, {
        token: superToken,
        body: { action: 'OFFLINE_DRAMA', remark: '整剧违规下架' },
      });
      expect(res.code, JSON.stringify(res)).toBe(0);

      const drama = await prisma.drama.findUniqueOrThrow({
        where: { id: dramaId },
      });
      expect(drama.shelfStatus).toBe('OFFLINE');
      const eps = await prisma.dramaEpisode.findMany({
        where: { dramaId },
        select: { id: true, shelfStatus: true },
      });
      expect(eps.length).toBe(3);
      expect(
        eps.every((e) => e.shelfStatus === 'OFFLINE'),
        '全部集一起下架',
      ).toBe(true);

      // b03 的 updateShelf 写 DRAMA_OFFLINE；本模块写 REPORT_HANDLE（语义不同，各一条）
      expect(
        await prisma.adminOperationLog.count({
          where: {
            action: 'DRAMA_OFFLINE',
            targetType: 'drama',
            targetId: dramaId,
          },
        }),
      ).toBeGreaterThanOrEqual(1);
      expect(
        await prisma.adminOperationLog.count({
          where: {
            action: 'REPORT_HANDLE',
            targetType: 'drama',
            targetId: dramaId,
          },
        }),
      ).toBeGreaterThanOrEqual(1);
    });

    it('对已下线的剧再 OFFLINE_DRAMA：幂等（不报错、不再写 DRAMA_OFFLINE）', async () => {
      const before = await prisma.adminOperationLog.count({
        where: {
          action: 'DRAMA_OFFLINE',
          targetType: 'drama',
          targetId: dramaId,
        },
      });

      // b 之前只举报过评论 / 剧集，没举报过这部剧 —— 复合唯一键不冲突
      const report = await postReport(
        userIds[1]!,
        userTokens[1]!,
        'DRAMA',
        dramaId,
        '又一条整剧举报',
      );

      const res = await adm('post', `/reports/${report}/handle`, {
        token: superToken,
        body: { action: 'OFFLINE_DRAMA', remark: '再次处置' },
      });
      expect(res.code, '重复处置同一目标不得报错').toBe(0);

      const after = await prisma.adminOperationLog.count({
        where: {
          action: 'DRAMA_OFFLINE',
          targetType: 'drama',
          targetId: dramaId,
        },
      });
      expect(after, '已经下线的剧不得重复写 DRAMA_OFFLINE').toBe(before);
    });
  });
});
