import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CosService } from '../src/common/storage/cos.service.js';
import { hashPassword, randomPassword } from './support/fixtures.js';

/**
 * 分类 / 标签 / 运营位（`b03-content` 批 3）e2e。
 *
 * ⚠️ **这些用例走真实数据库与真实 COS** —— 因为要验的正是
 * 「校验有没有真的问过库/问过 COS」，用 mock 会把它们全变成同义反复。
 *
 * 覆盖的重点是**两条只在真实环境才成立的事实**：
 *
 * 1. `drama.category_id` 是 `SET NULL` —— 少了引用检查，删分类会**静默成功**
 *    并清空剧的分类。所以断言必须包含「分类还在」。
 * 2. `drama_tag.tag_id` 是 `RESTRICT` —— 少了检查会撞 `P2003` 变成 500。
 *    两条 FK 行为不同，规则却是同一条（被引用就不许删）。
 */
/**
 * ⚠️ **写接口一律断言 HTTP `200`，不是 `201`。**
 * 本项目的响应 envelope 把业务失败也放在 `200` 里（`code` 才是判据），
 * `ResponseInterceptor` 统一了状态码 —— 写 201 会得到
 * 「expected 201, got 200」这种与被测逻辑无关的失败。
 */
// ⚠️ **`hookTimeout` 不能写在 `describe` 的 options 里** —— vitest 4 的
//    `SuiteOptions` 只 extends `TestOptions`（`timeout` / `retry` / `tags` …），
//    没有 `hookTimeout`。写了不会报运行时错，但被**静默忽略**，
//    而且让 `tsc --noEmit` 在这一行变红（`nest build` 排除了 test/，
//    所以一直没被发现）。`hookTimeout` 由 `vitest.config.e2e.ts` 统一设置。
describe('AdminTaxonomy (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cos: CosService;

  const API = '/api/admin/content';
  const suffix = Date.now().toString(36);
  const password = randomPassword();

  const adminIds: number[] = [];
  const dramaIds: number[] = [];
  const categoryIds: number[] = [];
  const tagIds: number[] = [];
  const bannerIds: number[] = [];
  const uploadedObjects: string[] = [];

  let superToken = '';
  let adminToken = '';
  let creatorToken = '';
  let creatorId = 0;

  /** 造一个**真实存在**的 banner 图，返回桶内相对路径 */
  async function makeBannerImage(): Promise<string> {
    const key = `banner/e2e-${suffix}-${uploadedObjects.length}.jpg`;
    await cos.putObject(key, Buffer.from('fake-image-bytes'), 'image/jpeg');
    uploadedObjects.push(key);
    return key;
  }

  async function makeAccount(
    role: 'SUPER_ADMIN' | 'ADMIN' | 'CREATOR',
    tag: string,
  ) {
    const created = await prisma.adminUser.create({
      data: {
        username: `b03t_${tag}_${suffix}`,
        passwordHash: await hashPassword(password),
        nickname: `B03T ${tag}`,
        role,
        status: 'ACTIVE',
        passwordChangedAt: null,
      },
    });
    adminIds.push(created.id);
    return created;
  }

  async function login(username: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/admin/auth/login')
      .send({ username, password })
      .expect(200);
    expect(res.body.code, `登录 ${username} 失败`).toBe(0);
    return res.body.data.token as string;
  }

  /**
   * 登记刚创建的资源，**在断言之前**调用。
   *
   * ⚠️ **顺序不能反。** 早期写法是「先 `expect(res.body.code).toBe(0)`
   * 再 `ids.push(...)`」—— 断言一失败就抛错，`push` **不执行**，
   * 但那一行**其实已经建好了**。`afterAll` 不知道它的存在，于是残留
   * 在库里：实测两轮失败的运行留下了 **22 个分类 + 6 个标签 + 6 个运营位
   * + 28 个管理员账号**。
   *
   * 修法是**先登记、后断言** —— 请求发出去了，就要按「可能已经成功」处理。
   */
  function track(
    list: number[],
    res: { body?: { code?: number; data?: { id?: unknown } } },
  ): number {
    const id = res.body?.data?.id;
    if (typeof id === 'number') {
      list.push(id);
      return id;
    }
    // ⚠️ **成功了却没有 `data.id`** = 响应契约坏了。此时**必须在这里失败** ——
    //    否则调用点会拿到 `undefined`，`PUT /banners/undefined` 被
    //    `ParseIntPipe` 拦成 400，断言打出「应被拒: expected 10001 to be 20102」，
    //    把锅甩给守卫，而真因是创建失败。
    //    （`code != 0` 时不在这里报错 —— 那是调用点 `expect(code)` 的活，
    //    它的错误信息更准确。）
    if (res.body?.code === 0) {
      expect.fail('接口返回成功但没有 data.id，后续断言不可信');
    }
    return undefined as unknown as number;
  }

  /** 建一个分类，用完清理 */
  async function makeCategory(name: string): Promise<number> {
    const res = await request(app.getHttpServer())
      .post(`${API}/categories`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name })
      .expect(200);
    const id = track(categoryIds, res);
    expect(res.body.code).toBe(0);
    return id;
  }

  async function makeTag(name: string): Promise<number> {
    const res = await request(app.getHttpServer())
      .post(`${API}/tags`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ name })
      .expect(200);
    const id = track(tagIds, res);
    expect(res.body.code).toBe(0);
    return id;
  }

  /**
   * 等一条审计日志落库。
   *
   * ⚠️ **审计是 fire-and-forget 的**（`s00-common` §6.3 第 1 条：日志写失败
   * 绝不能让业务请求失败），所以拦截器在响应**之后**才写库。
   * 请求返回就立刻查，会稳定地查不到 —— 那不是"没写日志"，
   * 而是「还没写完」，两者必须区分开。
   */
  type LogRow = {
    targetType: string;
    targetId: number | null;
    detail: { success?: boolean; body?: Record<string, unknown> } | null;
  };

  /**
   * 等一条**匹配内容**的审计日志落库。
   *
   * ⚠️ 两个坑叠在一起：
   *
   * 1. **异步**：拦截器是 fire-and-forget（`s00 §6.3` 第 1 条：日志写失败
   *    绝不能让业务请求失败），所以它在响应**之后**才写库。请求一返回就查
   *    会稳定查不到 —— 那是「还没写完」，不是「没写」。
   * 2. **串台**：同一 action 在整个文件里会出现多次（每个用例都建分类）。
   *    只按 `action` 取 `id desc` 会拿到**上一个用例**刚写的那条，
   *    断言随即指向错误的样本。所以必须按**内容**匹配 ——
   *    `POST` 没有 `targetId`，只能用 `detail.body` 里的字段。
   */
  async function waitForLog(
    where: { action: string; targetId?: number },
    match?: (log: LogRow) => boolean,
  ): Promise<LogRow | null> {
    for (let i = 0; i < 40; i++) {
      const logs = await prisma.adminOperationLog.findMany({
        where,
        orderBy: { id: 'desc' },
        take: 20,
      });
      const hit = (logs as unknown as LogRow[]).find((l) => !match || match(l));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  }

  /** 直接写库造一部剧（不走接口，好控制状态） */
  async function seedDrama(
    over: { categoryId?: number | null } = {},
  ): Promise<number> {
    const d = await prisma.drama.create({
      data: {
        title: `E2E 分类剧 ${suffix}`,
        cover: '',
        categoryId: over.categoryId ?? null,
        freeEpisodeCount: 2,
        creatorId,
        auditStatus: 'DRAFT',
        shelfStatus: 'OFFLINE',
        publishedAt: null,
        episodePriceCoin: 8,
      },
    });
    dramaIds.push(d.id);
    return d.id;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);

    prisma = app.get(PrismaService);
    cos = app.get(CosService);

    const sup = await makeAccount('SUPER_ADMIN', 'super');
    const adm = await makeAccount('ADMIN', 'admin');
    const creator = await makeAccount('CREATOR', 'creator');
    creatorId = creator.id;

    superToken = await login(sup.username);
    adminToken = await login(adm.username);
    creatorToken = await login(creator.username);
  });

  afterAll(async () => {
    for (const key of uploadedObjects) {
      await cos.deleteObject(key).catch(() => undefined);
    }
    // ⚠️ 顺序：引用方先删 —— `drama_tag.tag_id` 与 `drama.category_id` 都不允许
    //    在还被引用时删掉被引用方
    await prisma.dramaTag.deleteMany({ where: { dramaId: { in: dramaIds } } });
    // ⚠️ `drama_audit_log` 有**两个**指向外的外键：`dramaId`（RESTRICT）和
    //    `auditorId` → `admin_user`（RESTRICT）。漏删的话下面的
    //    `adminUser.deleteMany` 会撞 `P2003`，而 `afterAll` 一旦在某步抛错
    //    就会**跳过后续全部清理** —— 每轮留下几个管理员账号。
    await prisma.dramaAuditLog.deleteMany({
      where: {
        OR: [{ dramaId: { in: dramaIds } }, { auditorId: { in: adminIds } }],
      },
    });
    await prisma.drama.deleteMany({ where: { id: { in: dramaIds } } });
    await prisma.banner.deleteMany({ where: { id: { in: bannerIds } } });
    await prisma.tag.deleteMany({ where: { id: { in: tagIds } } });
    await prisma.category.deleteMany({ where: { id: { in: categoryIds } } });
    await prisma.adminOperationLog.deleteMany({
      where: { adminUserId: { in: adminIds } },
    });
    await prisma.adminUser.deleteMany({ where: { id: { in: adminIds } } });
    await app.close();
  });

  // ══════════════════════════ 权限 ══════════════════════════

  describe('⚠️ 权限：这三类 ADMIN 可写，创作者不可', () => {
    /**
     * ⚠️ 这是与「内容生产」相反的对照：ADMIN 建剧是 `20102`，
     * 但改分类**必须成功** —— 它是纯运营配置，不破坏审核的职责分离。
     * 早期若把 `@RequireRole` 统一写成 `SUPER_ADMIN, CREATOR`（照抄内容接口），
     * 这两条会同时红。
     */
    it('ADMIN 建分类 / 建标签 / 建运营位 → 全部成功', async () => {
      const cat = await request(app.getHttpServer())
        .post(`${API}/categories`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: `ADMIN建的分类-${suffix}` })
        .expect(200);
      track(categoryIds, cat);
      expect(cat.body.code).toBe(0);

      const tag = await request(app.getHttpServer())
        .post(`${API}/tags`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: `ADMIN建的标签-${suffix}` })
        .expect(200);
      track(tagIds, tag);
      expect(tag.body.code).toBe(0);

      const img = await makeBannerImage();
      const banner = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'ADMIN建的运营位', image: img, position: 'HOME' })
        .expect(200);
      track(bannerIds, banner);
      expect(banner.body.code).toBe(0);
    });

    it('ADMIN 能删自己建的（无引用）→ 成功', async () => {
      const id = categoryIds[categoryIds.length - 1]!;
      const res = await request(app.getHttpServer())
        .delete(`${API}/categories/${id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(res.body.code).toBe(0);
      // ⚠️ **删成功了才注销。** 写成 URL 模板里的 `categoryIds.pop()` 的话，
      //    id 在请求发出**之前**就被摘掉了 —— 这条用例一旦红（而它红的时候
      //    恰恰是最需要清理的时候），那条分类就永久留在共享库里
      categoryIds.splice(categoryIds.indexOf(id), 1);
    });

    it('⚠️ 创作者调写接口 → **全部 `20102`**，且**一个字节都没被改动**', async () => {
      // ⚠️ **必须打一次性资源，不能打 seed 里的分类 1 / 标签 1。**
      //
      //    这组探针的意义是「万一 `@RequireRole` 被删掉（`RolesGuard` 是
      //    fail-open，删掉装饰器即全部放行），测试要**干净地变红**」。
      //    若打的是真实老数据，守卫失灵会先把分类 1 改名、把标签 1 真删掉，
      //    后面所有的红都产生在被破坏的数据上 —— 排查成本极高，
      //    而且 `POST` 建出来的 `x` 没登记进清理列表，污染会跨轮累积。
      const catId = await makeCategory(`越权探针分类-${suffix}`);
      const tagId = await makeTag(`越权探针标签-${suffix}`);
      const img = await makeBannerImage();
      const banner = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          title: `越权探针运营位-${suffix}`,
          image: img,
          position: 'HOME',
        })
        .expect(200);
      const bannerId = track(bannerIds, banner);
      // ⚠️ 必须紧跟 `expect(code)` —— `track` 在「没有 data.id」时返回 undefined，
      //    而后面的 `PUT /banners/undefined` 会被 `ParseIntPipe` 拦成 400，
      //    断言打出「应被拒: expected 10001 to be 20102」，把锅甩给守卫。
      //    真因是这次创建没成功，该由这一行来报
      expect(banner.body.code).toBe(0);

      const probes: Array<[string, string, object?]> = [
        ['post', `${API}/categories`, { name: 'x' }],
        ['put', `${API}/categories/${catId}`, { name: 'x' }],
        ['delete', `${API}/categories/${catId}`],
        ['post', `${API}/tags`, { name: 'x' }],
        ['put', `${API}/tags/${tagId}`, { name: 'x' }],
        ['delete', `${API}/tags/${tagId}`],
        [
          'post',
          `${API}/banners`,
          { title: 'x', image: img, position: 'HOME' },
        ],
        ['put', `${API}/banners/${bannerId}`, { title: 'x' }],
        ['delete', `${API}/banners/${bannerId}`],
      ];

      for (const [method, url, body] of probes) {
        const res = await request(app.getHttpServer())
          [method as 'post'](url)
          .set('Authorization', `Bearer ${creatorToken}`)
          .send(body ?? {});

        // ⚠️ **守卫失灵时这三条 `POST` 会真的建出资源**（那正是探针的用途），
        //    不登记的话它们会留在库里跨轮累积 —— 而且从第二轮起
        //    `POST /tags {name:'x'}` 会先撞 `20419`（重名）而不是走到 `20102`，
        //    报错变成「expected 20419 to be 20102」，指向完全错误的方向
        const createdId = res.body?.data?.id;
        if (typeof createdId === 'number') {
          const bucket = url.includes('/categories')
            ? categoryIds
            : url.includes('/tags')
              ? tagIds
              : bannerIds;
          bucket.push(createdId);
        }

        expect(res.body.code, `${method.toUpperCase()} ${url} 应被拒`).toBe(
          20102,
        );
      }

      // ⚠️ 第二个断言才是重点：**拒绝之外还必须没有副作用**。
      //    只断言返回码的话，一个「先改再抛 20102」的实现也能骗过它
      const catAfter = await prisma.category.findUnique({
        where: { id: catId },
      });
      expect(catAfter?.name, '分类被改名了').toBe(`越权探针分类-${suffix}`);
      const tagAfter = await prisma.tag.findUnique({ where: { id: tagId } });
      expect(tagAfter?.name, '标签被改名了').toBe(`越权探针标签-${suffix}`);
      const bannerAfter = await prisma.banner.findUnique({
        where: { id: bannerId },
      });
      expect(bannerAfter?.title, '运营位被改名了').toBe(
        `越权探针运营位-${suffix}`,
      );
    });

    it('⚠️ 创作者**能读**分类 / 标签（建剧时要选）', async () => {
      for (const path of ['categories', 'tags']) {
        const res = await request(app.getHttpServer())
          .get(`${API}/${path}`)
          .set('Authorization', `Bearer ${creatorToken}`)
          .expect(200);
        expect(res.body.code, `GET ${path}`).toBe(0);
      }
    });
  });

  // ══════════════════════════ null 穿透 ══════════════════════════

  describe('⚠️ 客户端把空字段序列化成 `null` 时必须是 400，不是 500', () => {
    /**
     * ⚠️ 表单清空后按 `null` 序列化是**最常见的客户端行为**
     * （`JSON.stringify({title: null})`）。
     *
     * 而 class-validator 的 `@IsOptional()` 语义是「`null` **或** `undefined`
     * 时跳过全部校验」—— 于是 `null` 一路穿透到 Prisma，NOT NULL 列收到它
     * 后抛 `PrismaClientValidationError`（**它没有 `code`**，不是
     * `PrismaKnownError`），全局过滤器认不出，兜底成 `90001` + **HTTP 500**。
     *
     * 运营看到的是「系统坏了」，而正确答案是「这个字段不能为空」。
     */
    const cases: Array<[string, string, Record<string, unknown>]> = [
      ['分类', 'PUT', { name: null }],
      ['分类', 'PUT', { sort: null }],
      ['分类', 'PUT', { status: null }],
      ['标签', 'PUT', { name: null }],
      ['运营位', 'PUT', { title: null }],
      ['运营位', 'PUT', { image: null }],
      ['运营位', 'PUT', { position: null }],
      ['剧', 'PUT', { title: null }],
      ['剧', 'PUT', { episodePriceCoin: null }],
      ['剧', 'PUT', { freeEpisodeCount: null }],
    ];

    it.each(cases)(
      '%s 的 `PUT` 收到 %o → 400 + 字段级明细（不是 500）',
      async (kind, _method, body) => {
        const url =
          kind === '分类'
            ? `${API}/categories/1`
            : kind === '标签'
              ? `${API}/tags/1`
              : kind === '运营位'
                ? `${API}/banners/1`
                : `${API}/dramas/1`;

        const res = await request(app.getHttpServer())
          .put(url)
          .set('Authorization', `Bearer ${superToken}`)
          .send(body);

        expect(
          res.status,
          `应被 ValidationPipe 拦成 400，实际 ${res.status}`,
        ).toBe(400);
        expect(res.body.code).toBe(10001);
        // ⚠️ `data` 里必须有**字段名** —— 客户端要能直接定位到输入框
        const field = Object.keys(body)[0]!;
        expect(Object.keys(res.body.data as object)).toContain(field);
      },
    );

    it('⚠️ `{"categoryId": null}` 是**清空分类**，不是 500', async () => {
      // ⚠️ 这条是「可空列放行 `null`」里唯一一个**要再过一次数据库**的字段：
      //    `assertTaxonomyExists` 若用 `!== undefined` 判，`null` 会被拿去查库，
      //    而 `prisma.category.count({ where: { id: null } })` 对主键传 `null`
      //    抛 `PrismaClientValidationError`（**没有 `code`**）→ `90001` + 500。
      //
      //    触发面不小：草稿剧允许没有分类（`20407` 只在提交审核时卡），
      //    前端保存整表单会把 `categoryId: null` 原样传回来，
      //    一次「改标题」就是 500。
      const catId = await makeCategory(`待清空分类-${suffix}`);
      const dramaId = await seedDrama({ categoryId: catId });

      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${dramaId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ categoryId: null })
        .expect(200);

      expect(res.body.code).toBe(0);
      const after = await prisma.drama.findUnique({ where: { id: dramaId } });
      expect(after?.categoryId, '分类应被清空').toBeNull();
    });

    it('⚠️ `{"categoryId": 不存在的id}` → `20418`（存在性校验仍要生效）', async () => {
      // 对照组：修 `null` 不能把存在性校验一起放过
      const dramaId = await seedDrama({ categoryId: null });
      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${dramaId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ categoryId: 99999999 })
        .expect(200);

      expect(res.body.code).toBe(20418);
    });

    it('⚠️ `{"tagIds": null}` = **清空全部标签**（不是 500，也不是忽略）', async () => {
      // ⚠️ `tagIds` 是关联表（不是列），语义靠实现细节成立：
      //    `new Set(null)` 是**空集**（不抛），于是「删光关联、不建新的」
      //    —— 与 `categoryId: null` 的「清空」语义自洽。
      //    钉住它，免得将来有人把 `dto.tagIds !== undefined` 改成 `!= null`
      //    之后，「清空」悄悄变成「忽略」而没人发现。
      const tagId = await makeTag(`待清空标签-${suffix}`);
      const dramaId = await seedDrama();
      await prisma.dramaTag.create({ data: { dramaId, tagId } });

      const res = await request(app.getHttpServer())
        .put(`${API}/dramas/${dramaId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ tagIds: null })
        .expect(200);

      expect(res.body.code).toBe(0);
      const left = await prisma.dramaTag.count({ where: { dramaId } });
      expect(left, '标签应被清空').toBe(0);
    });

    it('⚠️ 可空列的 `null` 仍要放行（它是「清空」的表达方式）', async () => {
      const id = await makeCategory(`可空图标-${suffix}`);
      const res = await request(app.getHttpServer())
        .put(`${API}/categories/${id}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ icon: null })
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data.icon).toBeNull();
    });
  });

  // ══════════════════════════ 删除保护 ══════════════════════════

  describe('⚠️ 删除保护：被引用就拒绝（20408）', () => {
    it('⚠️ 分类被剧引用 → `20408`，**且分类没有被删掉**', async () => {
      // ⚠️ 第二个断言才是重点：`drama.category_id` 是 `SET NULL`，
      //    少了引用检查，删除会**成功**并静默清空剧的分类 ——
      //    那部剧从此提交不了审核（20407），而它可能已经上线、改不了分类
      const catId = await makeCategory(`被引用的分类-${suffix}`);
      await seedDrama({ categoryId: catId });

      const res = await request(app.getHttpServer())
        .delete(`${API}/categories/${catId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(res.body.code).toBe(20408);

      const still = await prisma.category.findUnique({ where: { id: catId } });
      expect(still, '分类不该被删掉').not.toBeNull();
    });

    it('⚠️ 标签被剧引用 → `20408`（不是 500）', async () => {
      // `drama_tag.tag_id` 是 RESTRICT：漏了检查会撞 P2003 → 90002 + HTTP 500
      const tagId = await makeTag(`被引用的标签-${suffix}`);
      const dramaId = await seedDrama();
      await prisma.dramaTag.create({ data: { dramaId, tagId } });

      const res = await request(app.getHttpServer())
        .delete(`${API}/tags/${tagId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(res.body.code).toBe(20408);

      const still = await prisma.tag.findUnique({ where: { id: tagId } });
      expect(still, '标签不该被删掉').not.toBeNull();
    });

    it('⚠️ 引用解除后就能删了（拒绝不是永久的，除非引用真的不会消失）', async () => {
      const tagId = await makeTag(`可解除引用的标签-${suffix}`);
      const dramaId = await seedDrama();
      await prisma.dramaTag.create({ data: { dramaId, tagId } });

      await prisma.dramaTag.deleteMany({ where: { dramaId, tagId } });

      const res = await request(app.getHttpServer())
        .delete(`${API}/tags/${tagId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(res.body.code).toBe(0);
      tagIds.splice(tagIds.indexOf(tagId), 1);
    });

    it('⚠️ 被引用的分类删不掉，但可以**禁用**（唯一出路）', async () => {
      // ⚠️ 这条守的是「20408 不是死胡同」：已上线剧的 `categoryId` 不可编辑
      //    （5.1 矩阵），所以引用**不会随时间消失** —— 没有 DISABLED 通道，
      //    运营就再也无法让这个分类从 C 端消失
      const catId = await makeCategory(`要下线的分类-${suffix}`);
      await seedDrama({ categoryId: catId });

      const del = await request(app.getHttpServer())
        .delete(`${API}/categories/${catId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(del.body.code).toBe(20408);

      const res = await request(app.getHttpServer())
        .put(`${API}/categories/${catId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ status: 'DISABLED' })
        .expect(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.status).toBe('DISABLED');
    });

    it('删除不存在的分类 / 标签 / 运营位 → `20418` / `20418` / `20420`', async () => {
      const cases: Array<[string, number]> = [
        [`${API}/categories/99999999`, 20418],
        [`${API}/tags/99999999`, 20418],
        [`${API}/banners/99999999`, 20420],
      ];
      for (const [url, code] of cases) {
        const res = await request(app.getHttpServer())
          .delete(url)
          .set('Authorization', `Bearer ${superToken}`)
          .expect(200);
        expect(res.body.code, url).toBe(code);
      }
    });
  });

  // ══════════════════════════ 重名 ══════════════════════════

  describe('⚠️ 重名（20419）—— 数据库拦不住分类', () => {
    it('分类重名 → `20419`', async () => {
      // ⚠️ `category.name` **一个约束都没有**：数据库不会拦，
      //    两个同名分类在 C 端就是两个一模一样的 tab
      const name = `重名分类-${suffix}`;
      await makeCategory(name);

      const res = await request(app.getHttpServer())
        .post(`${API}/categories`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ name })
        .expect(200);
      expect(res.body.code).toBe(20419);
    });

    it('⚠️ 标签重名 → `20419`（不是 `90001` + 500）', async () => {
      // `tag.name` 有 unique：靠数据库的话是 P2002 → 90001，客户端拿不到原因
      const name = `重名标签-${suffix}`;
      await makeTag(name);

      const res = await request(app.getHttpServer())
        .post(`${API}/tags`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ name })
        .expect(200);
      expect(res.body.code).toBe(20419);
    });

    it('⚠️ 改名成**自己**的名字不算重名（前端会把 name 原样回传）', async () => {
      const name = `改自己名字-${suffix}`;
      const catId = await makeCategory(name);

      const res = await request(app.getHttpServer())
        .put(`${API}/categories/${catId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ name, icon: 'x.png' })
        .expect(200);
      expect(res.body.code).toBe(0);
    });

    it('⚠️ 首尾空白会被归一：`" 重名 "` 与 `"重名"` 视为同一个', async () => {
      const name = `空白归一-${suffix}`;
      await makeCategory(name);

      const res = await request(app.getHttpServer())
        .post(`${API}/categories`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ name: `  ${name}  ` })
        .expect(200);
      expect(res.body.code).toBe(20419);
    });
  });

  // ══════════════════════════ 运营位 ══════════════════════════

  describe('运营位（banner）', () => {
    it('⚠️ `linkType = DRAMA` 指向不存在的剧 → `20421`', async () => {
      const img = await makeBannerImage();
      const res = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          title: '死链',
          image: img,
          position: 'HOME',
          linkType: 'DRAMA',
          linkValue: '99999999',
        })
        .expect(200);
      expect(res.body.code).toBe(20421);
    });

    it('`linkType = DRAMA` 指向存在的剧 → 成功', async () => {
      const dramaId = await seedDrama();
      const img = await makeBannerImage();

      const res = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          title: '跳剧',
          image: img,
          position: 'HOME',
          linkType: 'DRAMA',
          linkValue: String(dramaId),
        })
        .expect(200);
      track(bannerIds, res);
      expect(res.body.code).toBe(0);
    });

    it('⚠️ `linkType = NONE` 却填了跳转值 → `20421`', async () => {
      const img = await makeBannerImage();
      const res = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          title: '矛盾',
          image: img,
          position: 'HOME',
          linkType: 'NONE',
          linkValue: 'https://x.com',
        })
        .expect(200);
      expect(res.body.code).toBe(20421);
    });

    it('⚠️ `javascript:` 跳转 → `20421`（存储型 XSS）', async () => {
      const img = await makeBannerImage();
      const res = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          title: 'xss',
          image: img,
          position: 'HOME',
          linkType: 'URL',
          linkValue: 'javascript:alert(1)',
        })
        .expect(200);
      expect(res.body.code).toBe(20421);
    });

    it('⚠️ 时间窗写反 → `20422`', async () => {
      const img = await makeBannerImage();
      const res = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          title: '时间窗',
          image: img,
          position: 'HOME',
          startAt: '2026-06-01T00:00:00.000Z',
          endAt: '2026-05-01T00:00:00.000Z',
        })
        .expect(200);
      expect(res.body.code).toBe(20422);
    });

    it('⚠️ 图片不存在 → `20423`（**真的问了 COS**）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          title: '裂图',
          image: `banner/does-not-exist-${suffix}.jpg`,
          position: 'HOME',
        })
        .expect(200);
      expect(res.body.code).toBe(20423);
    });

    it('外域图片地址 → `20423`', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          title: '外域',
          image: 'https://evil.example.com/x.jpg',
          position: 'HOME',
        })
        .expect(200);
      expect(res.body.code).toBe(20423);
    });

    it('⚠️ 只传 `linkType: NONE` → 旧的 `linkValue` 被**自动清空**', async () => {
      // 不特判的话，运营要把「带链接的 banner」改成「纯图片」会撞 20421 ——
      // 因为库里那个他根本不知道的旧值会被当成"本次要写的值"
      const img = await makeBannerImage();
      const created = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          title: '改回纯图片',
          image: img,
          position: 'HOME',
          linkType: 'URL',
          linkValue: 'https://example.com/a',
        })
        .expect(200);
      const id = track(bannerIds, created);
      expect(created.body.code).toBe(0);

      const res = await request(app.getHttpServer())
        .put(`${API}/banners/${id}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ linkType: 'NONE' })
        .expect(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.linkValue).toBeNull();
    });
  });

  // ══════════════════════════ 生命周期联动 ══════════════════════════

  describe('⚠️ 剧不允许删除（产品口径 2026-10）', () => {
    it('删剧恒定 `20424`；指向它的运营位**保持 DRAMA 跳转不变**（剧还在，不产生死链）', async () => {
      // 演变史：R1 之前剧可删，那时靠 `deleteDrama` 里的 banner 降级防死链；
      // 2026-10 起**任何状态都不允许删剧**（`EC.DRAMA_DELETE_FORBIDDEN = 20424`），
      // 降级逻辑随之删除 —— 剧不会消失，所以那条 banner 必须原样保留。
      const dramaId = await seedDrama();
      const img = await makeBannerImage();

      const created = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          title: '指向剧的',
          image: img,
          position: 'HOME',
          linkType: 'DRAMA',
          linkValue: String(dramaId),
        })
        .expect(200);
      const bannerId = track(bannerIds, created);
      expect(created.body.code, '运营位没建成，后续断言不可信').toBe(0);

      const del = await request(app.getHttpServer())
        .delete(`${API}/dramas/${dramaId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(del.body.code).toBe(20424);

      // 剧仍在（没有被连带删除）
      expect(await prisma.drama.count({ where: { id: dramaId } })).toBe(1);

      const after = await prisma.banner.findUnique({ where: { id: bannerId } });
      expect(after?.linkType).toBe('DRAMA');
      expect(after?.linkValue).toBe(String(dramaId));
      expect(after?.image).toBe(img);
    });
  });

  // ══════════════════════════ 列表口径 ══════════════════════════

  describe('列表口径', () => {
    it('⚠️ 按 `sort` **升序**（与 `drama.sort` 的降序相反）', async () => {
      const a = `排序A-${suffix}`;
      const b = `排序B-${suffix}`;
      const idA = await makeCategory(a);
      const idB = await makeCategory(b);
      await request(app.getHttpServer())
        .put(`${API}/categories/${idA}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ sort: 100 })
        .expect(200);
      await request(app.getHttpServer())
        .put(`${API}/categories/${idB}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ sort: -100 })
        .expect(200);

      const res = await request(app.getHttpServer())
        .get(`${API}/categories?pageSize=100`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      const list = res.body.data.list as Array<{ id: number }>;
      const posB = list.findIndex((c) => c.id === idB);
      const posA = list.findIndex((c) => c.id === idA);
      expect(posB, 'sort 小的应排在前面').toBeLessThan(posA);
    });

    it('⚠️ 不带 `status` 时返回**全部**（含 DISABLED）', async () => {
      // 管理端要能看到被禁用的项并重新启用，否则禁用就是单向门
      const id = await makeCategory(`禁用的-${suffix}`);
      await request(app.getHttpServer())
        .put(`${API}/categories/${id}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ status: 'DISABLED' })
        .expect(200);

      const res = await request(app.getHttpServer())
        .get(`${API}/categories?pageSize=100`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      const list = res.body.data.list as Array<{ id: number }>;
      expect(
        list.some((c) => c.id === id),
        '禁用的分类仍应出现在管理端列表',
      ).toBe(true);
    });

    it('⚠️ 列表带 `dramaCount` —— 运营点删除前就能看到会不会失败', async () => {
      const catId = await makeCategory(`计数-${suffix}`);
      await seedDrama({ categoryId: catId });

      const res = await request(app.getHttpServer())
        .get(`${API}/categories?pageSize=100`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      const row = (
        res.body.data.list as Array<{ id: number; dramaCount: number }>
      ).find((c) => c.id === catId);
      expect(row?.dramaCount).toBe(1);
    });
  });

  // ══════════════════════════ 审计 ══════════════════════════

  describe('审计（5.16）', () => {
    it('⚠️ `targetType` 是 `category` / `banner`，不是 `content`', async () => {
      // ⚠️ 缺省时拦截器会从控制器路径推导 `targetType`，而三个控制器
      //    都是 `@Controller('admin/content')` —— 推导出来全是 `content`，
      //    三种资源就分不开了。所以每个 `@LogAction` 都显式传了 targetType。
      const catName = `审计分类-${suffix}`;
      await makeCategory(catName);
      const catLog = await waitForLog(
        { action: 'CREATE_CATEGORY' },
        (l) => l.detail?.body?.['name'] === catName,
      );
      expect(catLog, '应有一条 CREATE_CATEGORY 日志').not.toBeNull();
      expect(catLog?.targetType).toBe('category');
      expect(catLog?.detail).toMatchObject({
        success: true,
        body: { name: catName },
      });

      const img = await makeBannerImage();
      const banner = await request(app.getHttpServer())
        .post(`${API}/banners`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ title: `审计运营位-${suffix}`, image: img, position: 'HOME' })
        .expect(200);
      track(bannerIds, banner);
      expect(banner.body.code, '运营位没建成，后续断言不可信').toBe(0);

      const bannerLog = await waitForLog(
        { action: 'CREATE_BANNER' },
        (l) => l.detail?.body?.['title'] === `审计运营位-${suffix}`,
      );
      expect(bannerLog?.targetType).toBe('banner');
    });

    it('⚠️ `POST` 的 `targetId` 是 **null** —— 新资源的 id 只有 Service 知道', async () => {
      // ⚠️ 这不是 bug，是拦截器的固有限制：它只有 `req.params` 和 `req.body`，
      //    而 `POST /categories` 的路径里没有 id。**要查「谁建了哪个分类」
      //    得靠 `detail.body.name`**（名称唯一，且 Service 会查重）。
      //
      //    文档 §5.16 已登记这个取舍。真需要 id 的话只能让 Service 写日志，
      //    但那会与拦截器产生两条语义重复的日志。
      const name = `审计无名-${suffix}`;
      await makeCategory(name);

      const log = await waitForLog(
        { action: 'CREATE_CATEGORY' },
        (l) => l.detail?.body?.['name'] === name,
      );
      expect(log?.targetId).toBeNull();
      expect(log?.detail).toMatchObject({ body: { name } });
    });

    it('⚠️ 有 `:id` 的接口 `targetId` 记得**准确**', async () => {
      const tagId = await makeTag(`审计标签-${suffix}`);
      await request(app.getHttpServer())
        .put(`${API}/tags/${tagId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ sort: 3 })
        .expect(200);

      const log = await waitForLog({ action: 'UPDATE_TAG', targetId: tagId });
      expect(log?.targetType).toBe('tag');
      expect(log?.detail).toMatchObject({ success: true, body: { sort: 3 } });
    });

    it('⚠️ 失败也记（`success: false`）—— 审计要能回答「谁尝试做了什么」', async () => {
      const catId = await makeCategory(`审计失败-${suffix}`);
      await seedDrama({ categoryId: catId });

      await request(app.getHttpServer())
        .delete(`${API}/categories/${catId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      const log = await waitForLog({
        action: 'DELETE_CATEGORY',
        targetId: catId,
      });
      expect(log?.detail).toMatchObject({ success: false });
    });
  });
});
