import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { JwtKeyService } from '../src/common/auth/jwt-key.service.js';
import { readCosConfig } from '../src/common/storage/cos.service.js';
import { readStsConfig } from '../src/common/storage/sts.service.js';
import type { UploadJwtPayload } from '../src/common/auth/jwt-payload.js';
import { hashPassword, randomPassword } from './support/fixtures.js';

/**
 * s01 上传模块 e2e。
 *
 * ⚠️ **本模块的断言重点在「谁能往谁的剧目录传片」** —— 它是内容进站的入口，
 * 越权写入等于往别人的剧里塞视频。所以这里的用例密度集中在：
 *
 * 1. **模块门禁**：`ADMIN` 被 `@RequireRole` 挡在外面（`RolesGuard` 是
 *    fail-open 的，漏一个方法就让有审核权的人同时有了上传权）
 * 2. **归属**：三个接口（init / complete / status）**每个都要**校验归属，
 *    只测 init 会让「complete 漏校验」这种横向越权漏网
 * 3. **状态判据是 `auditStatus` 不是 `shelfStatus`** —— 6.3 用整节论证的
 *    绕过审核攻击路径，端到端一定要有一条
 *
 * ⚠️ **`complete` 的产物校验（10406/10410…）不在这里** ——
 * 那需要往 COS 里真传文件，且每条规则都已在 `upload.service.spec.ts` 与
 * `m3u8.spec.ts` 里逐条钉住。这里只验证**前缀来自 token**
 * （用空前缀换取一个"这一版什么都没传"的结论）。
 *
 * ⚠️ **环境依赖是显式声明的，不是隐含的**：
 *   - 「空前缀」那条需要 `listObjects` 能真的跑（否则拿到的是 10414）
 *   - STS 相关用例在**没配 STS 密钥**时会跳过成功分支
 * 两者都由下面的 `cosConfigured` / `stsConfigured` 控制，
 * 缺配置时用例会 skip 而不是以误导性的方式变红。
 *
 * 用例自带账号与剧集，不依赖 `npm run seed`。
 */
describe('Upload (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let keys: JwtKeyService;

  const suffix = Date.now().toString(36);
  const password = randomPassword();

  const API = '/api/admin/upload';
  const USER_API = '/api/user/upload';

  /** 本用例创建的数据，跑完按外键顺序清理 */
  const adminIds: number[] = [];
  const dramaIds: number[] = [];
  const userIds: number[] = [];

  let superToken = '';
  let adminToken = '';
  let creatorAToken = '';
  let creatorAId = 0;
  let creatorBToken = '';
  let creatorBId = 0;
  let userToken = '';

  /** creatorA 的剧 + 集 */
  let dramaAId = 0;
  let episodeAId = 0;
  /** 剧已提交审核（PENDING） */
  let episodeOfPendingDramaId = 0;
  /** 集已过审、但剧被下架（shelfStatus=OFFLINE）—— 绕过审核攻击路径的关键夹具 */
  let episodeApprovedOfflineId = 0;
  /**
   * 专供 status 用例的集。
   *
   * ⚠️ **不能复用 `episodeAId`** —— 前面的 `complete` 用例会把它置成
   * `INVALID`（那是正确行为：校验失败要改状态）。共用一个集会让 status
   * 的断言依赖用例执行顺序，而 vitest 的顺序不是契约。
   */
  let episodeForStatusId = 0;

  async function makeAdmin(
    role: 'SUPER_ADMIN' | 'ADMIN' | 'CREATOR',
    tag: string,
  ) {
    const created = await prisma.adminUser.create({
      data: {
        username: `s01_${tag}_${suffix}`,
        passwordHash: await hashPassword(password),
        nickname: `S01 ${tag}`,
        role,
        status: 'ACTIVE',
        passwordChangedAt: null,
      },
    });
    adminIds.push(created.id);
    return created;
  }

  async function adminLogin(username: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/admin/auth/login')
      .send({ username, password })
      .expect(200);
    expect(res.body.code, `登录 ${username} 失败`).toBe(0);
    return res.body.data.token as string;
  }

  /** 建一部剧 + 一集，返回 [dramaId, episodeId] */
  async function makeDramaWithEpisode(
    creatorId: number,
    over: {
      dramaAudit?: 'DRAFT' | 'PENDING' | 'APPROVED';
      epAudit?: 'DRAFT' | 'PENDING' | 'APPROVED';
    } = {},
  ): Promise<[number, number]> {
    const drama = await prisma.drama.create({
      data: {
        title: `E2E 剧 ${suffix}`,
        cover: 'cover/1/x.jpg',
        creatorId,
        auditStatus: over.dramaAudit ?? 'DRAFT',
        episodePriceCoin: 0,
      },
    });
    dramaIds.push(drama.id);

    const ep = await prisma.dramaEpisode.create({
      data: {
        dramaId: drama.id,
        epNo: 1,
        auditStatus: over.epAudit ?? 'DRAFT',
      },
    });
    return [drama.id, ep.id];
  }

  /** 手签一个 uploadToken —— 复刻 init 的载荷，用来单独驱动 complete */
  async function signUploadToken(opts: {
    eid: number;
    prefix: string;
    uid: number;
  }): Promise<string> {
    return jwt.signAsync(
      { type: 'upload', ...opts } satisfies UploadJwtPayload,
      { secret: keys.adminSecret, expiresIn: '2h' },
    );
  }

  /**
   * 环境能力判定。**必须在 describe 体求值，不能等到 `beforeAll`** ——
   * `it.skipIf(...)` 在**注册时**就求值了，那时 app 还没建起来，
   * 用 app 里的实例去判会恒为 false，把用例静默跳掉。
   *
   * ⚠️ 判定逻辑**直接复用服务自己的 `readCosConfig`**，不在这里重写一遍：
   *    重写的话 `COS_BUCKET=" "` 这类输入会让测试以为可用、服务以为不可用，
   *    用例就会以一个看起来像"功能坏了"的方式失败。
   */
  const stsConfigured = readStsConfig() !== null;
  const cosConfigured = readCosConfig() !== null;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.listen(0);

    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
    keys = app.get(JwtKeyService);

    const sup = await makeAdmin('SUPER_ADMIN', 'super');
    const adm = await makeAdmin('ADMIN', 'admin');
    const creatorA = await makeAdmin('CREATOR', 'creatorA');
    const creatorB = await makeAdmin('CREATOR', 'creatorB');
    creatorAId = creatorA.id;
    creatorBId = creatorB.id;

    superToken = await adminLogin(sup.username);
    adminToken = await adminLogin(adm.username);
    creatorAToken = await adminLogin(creatorA.username);
    creatorBToken = await adminLogin(creatorB.username);

    const user = await prisma.user.create({
      data: {
        username: `s01_user_${suffix}`,
        passwordHash: await hashPassword(password),
        nickname: 'S01 用户',
        status: 'ACTIVE',
      },
    });
    userIds.push(user.id);
    const userRes = await request(app.getHttpServer())
      .post('/api/user/auth/login')
      .send({ username: user.username, password })
      .expect(200);
    expect(userRes.body.code).toBe(0);
    userToken = userRes.body.data.token as string;

    // creatorA 的正常剧（DRAFT）
    [, episodeAId] = await makeDramaWithEpisode(creatorAId);
    // 剧在审核中
    [, episodeOfPendingDramaId] = await makeDramaWithEpisode(creatorAId, {
      dramaAudit: 'PENDING',
    });
    // ⚠️ 集已过审，但剧被下架 —— shelfStatus 是 OFFLINE，
    //    auditStatus 仍是 APPROVED。按 shelfStatus 判会放行重传。
    [, episodeApprovedOfflineId] = await makeDramaWithEpisode(creatorAId, {
      dramaAudit: 'APPROVED',
      epAudit: 'APPROVED',
    });
    await prisma.dramaEpisode.update({
      where: { id: episodeApprovedOfflineId },
      data: { shelfStatus: 'OFFLINE' },
    });
    [, episodeForStatusId] = await makeDramaWithEpisode(creatorAId);

    dramaAId = (
      await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: episodeAId },
        select: { dramaId: true },
      })
    ).dramaId;
  });

  afterAll(async () => {
    // ⚠️ 顺序：日志 → 剧集 → 剧 → 用户 → 管理员（外键都是 Restrict）
    await prisma.adminOperationLog.deleteMany({
      where: { adminUserId: { in: adminIds } },
    });
    await prisma.dramaEpisode.deleteMany({
      where: { dramaId: { in: dramaIds } },
    });
    await prisma.drama.deleteMany({ where: { id: { in: dramaIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: adminIds } } });
    await app.close();
  });

  // ══════════════════════════ 鉴权 ══════════════════════════

  describe('鉴权与角色门禁', () => {
    it('未登录调任意接口都是 20003', async () => {
      const probes: Array<[string, string, object?]> = [
        ['post', `${API}/episode/init`, { episodeId: episodeAId }],
        ['post', `${API}/episode/complete`, { uploadToken: 'x' }],
        ['get', `${API}/episode/${episodeAId}/status`],
        [
          'post',
          `${API}/sts`,
          { scene: 'drama_cover', contentType: 'image/png', size: 1 },
        ],
      ];
      for (const [method, path, body] of probes) {
        const res = await request(app.getHttpServer())
          [method as 'get'](path)
          .send(body ?? {});
        expect(res.body.code, `${method} ${path}`).toBe(20003);
      }
    });

    /**
     * ⚠️ 这条守的是「`@RequireRole` 必须挂类级」。
     *    `RolesGuard` 是 **fail-open** 的 —— 漏标一个方法，
     *    有审核权的 `ADMIN` 就能往任意剧里传片。
     *    这里遍历**每一个** admin 接口，漏标哪个都会红。
     */
    it('ADMIN 调任意接口都是 20102（职责分离）', async () => {
      const probes: Array<[string, string, object?]> = [
        ['post', `${API}/episode/init`, { episodeId: episodeAId }],
        ['post', `${API}/episode/complete`, { uploadToken: 'x' }],
        ['get', `${API}/episode/${episodeAId}/status`],
        [
          'post',
          `${API}/sts`,
          { scene: 'drama_cover', contentType: 'image/png', size: 1 },
        ],
      ];
      for (const [method, path, body] of probes) {
        const res = await request(app.getHttpServer())
          [method as 'get'](path)
          .set('Authorization', `Bearer ${adminToken}`)
          .send(body ?? {});
        expect(res.body.code, `${method} ${path}`).toBe(20102);
      }
    });

    it('SUPER_ADMIN 与 CREATOR 能过门禁（不是所有人被一刀切）', async () => {
      for (const token of [superToken, creatorAToken]) {
        const res = await request(app.getHttpServer())
          .get(`${API}/episode/${episodeAId}/status`)
          .set('Authorization', `Bearer ${token}`);
        expect(res.body.code).toBe(0);
      }
    });
  });

  // ══════════════════════════ 归属 ══════════════════════════

  describe('⚠️ 归属校验：三个接口每个都要查', () => {
    /**
     * 只测 `init` 会让「`complete` 漏校验归属」这种横向越权漏网 ——
     * 而 `complete` 才是**有副作用**的那个（能把别人的剧集置 READY/INVALID）。
     */
    it('creatorB 拿 creatorA 的 episodeId → 三个接口都 10408', async () => {
      const token = await signUploadToken({
        eid: episodeAId,
        prefix: `hls/${dramaAId}/${episodeAId}/1790000000000-a1b2c3/`,
        uid: creatorBId,
      });

      const probes: Array<[string, string, object?]> = [
        ['post', `${API}/episode/init`, { episodeId: episodeAId }],
        ['post', `${API}/episode/complete`, { uploadToken: token }],
        ['get', `${API}/episode/${episodeAId}/status`],
      ];

      for (const [method, path, body] of probes) {
        const res = await request(app.getHttpServer())
          [method as 'get'](path)
          .set('Authorization', `Bearer ${creatorBToken}`)
          .send(body ?? {});
        expect(res.body.code, `${method} ${path}`).toBe(10408);
      }
    });

    it('⚠️ 越权的 complete **不能**改动 creatorA 的剧集状态', async () => {
      // 10408 只是表面；实质危害是"拒绝之前偷偷把别人的剧集置成了 INVALID"
      const before = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: episodeAId },
        select: { mediaStatus: true },
      });

      const token = await signUploadToken({
        eid: episodeAId,
        prefix: `hls/${dramaAId}/${episodeAId}/1790000000000-a1b2c3/`,
        uid: creatorBId,
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/episode/complete`)
        .set('Authorization', `Bearer ${creatorBToken}`)
        .send({ uploadToken: token });
      expect(res.body.code).toBe(10408);

      const after = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: episodeAId },
        select: { mediaStatus: true },
      });
      expect(after.mediaStatus).toBe(before.mediaStatus);
    });

    it('超管能操作创作者 A 的剧（不按 creatorId 过滤）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/episode/${episodeAId}/status`)
        .set('Authorization', `Bearer ${superToken}`);
      expect(res.body.code).toBe(0);
    });

    it('剧集不存在 → 10408（与"不是自己的"同一个码，不泄露存在性）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/episode/init`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodeId: 999_999_999 });
      expect(res.body.code).toBe(10408);
    });
  });

  // ══════════════════════════ 状态 ══════════════════════════

  describe('⚠️ 状态判据是 auditStatus，不是 shelfStatus（6.3 的组合表）', () => {
    it('剧 PENDING → 10415（剧在审核，全字段锁）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/episode/init`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodeId: episodeOfPendingDramaId });
      expect(res.body.code).toBe(10415);
    });

    /**
     * ⚠️ **本文件里最重要的一条用例。**
     *
     * 剧被下架时会把在线集联动置 `OFFLINE`，但 `auditStatus` 仍是 `APPROVED`。
     * 按 `shelfStatus` 判会认为"这集没上线"，于是放行重传 ——
     * 完整路径是「下架 → 重传 → 重新上架 → 未审核内容直接上线」。
     */
    it('集 APPROVED 但 shelfStatus=OFFLINE → 仍 10415（绕过审核的入口）', async () => {
      const ep = await prisma.dramaEpisode.findUniqueOrThrow({
        where: { id: episodeApprovedOfflineId },
        select: { auditStatus: true, shelfStatus: true },
      });
      // 夹具本身要成立，否则这条用例测的是空气
      expect(ep.auditStatus).toBe('APPROVED');
      expect(ep.shelfStatus).toBe('OFFLINE');

      const res = await request(app.getHttpServer())
        .post(`${API}/episode/init`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodeId: episodeApprovedOfflineId });
      expect(res.body.code).toBe(10415);
    });

    it('⚠️ complete 也要查状态（init 查过不算数）', async () => {
      // init 与 complete 之间隔着整个上传时长（token 2 小时有效），
      // 这期间剧可能已提交审核
      const token = await signUploadToken({
        eid: episodeOfPendingDramaId,
        prefix: `hls/${dramaAId}/${episodeOfPendingDramaId}/1790000000000-a1b2c3/`,
        uid: creatorAId,
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/episode/complete`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ uploadToken: token });
      expect(res.body.code).toBe(10415);
    });

    it('DRAFT 剧 + DRAFT 集 → 状态这道放行（走到签发/校验那一步）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/episode/init`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ episodeId: episodeAId });
      // ⚠️ 本环境通常没配 STS，于是停在第 10414（对象存储未配置）。
      //    配了 STS 的机器上会真正签发成功。**两种都算通过** ——
      //    这里要证明的是"状态校验没有拦它"，不是"STS 能不能用"。
      expect([0, 10414]).toContain(res.body.code);
      if (res.body.code === 10414) {
        expect(stsConfigured).toBe(false);
      } else {
        expect(res.body.data.credentials.tmpSecretId).toBeTruthy();
      }
    });
  });

  // ══════════════════════════ uploadToken ══════════════════════════

  describe('⚠️ complete 的前缀来自 uploadToken', () => {
    it('token 被篡改 → 10404', async () => {
      const token = await signUploadToken({
        eid: episodeAId,
        prefix: `hls/${dramaAId}/${episodeAId}/1790000000000-a1b2c3/`,
        uid: creatorAId,
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/episode/complete`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ uploadToken: `${token}x` });
      expect(res.body.code).toBe(10404);
    });

    it('用 C 端 token 当 uploadToken → 10404（密钥不同，验签直接失败）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/episode/complete`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ uploadToken: userToken });
      expect(res.body.code).toBe(10404);
    });

    it('⚠️ 别人签的 token（uid 不匹配）→ 10404', async () => {
      // creatorB 拿着一个指向 creatorA 剧集的 token；归属校验会先拦（10408），
      // 但 uid 这道在它之前 —— 无论哪个码，都必须是拒绝
      const token = await signUploadToken({
        eid: episodeAId,
        prefix: `hls/${dramaAId}/${episodeAId}/1790000000000-a1b2c3/`,
        uid: creatorBId,
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/episode/complete`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ uploadToken: token });
      expect(res.body.code).toBe(10404);
    });

    it.skipIf(!cosConfigured)(
      '⚠️ 校验的是 **token 里的前缀**，不是客户端传的路径',
      async () => {
        // 指向一个不存在的目录 → 清单为空 → 10405（而不是去 List 别的目录）
        // ⚠️ 前缀形态必须合法（`\d+-6位hex`），否则先被令牌的形态校验拦成 10404，
        //    测的就不是"去 List 了 token 里的前缀"这件事了
        const emptyPrefix = `hls/${dramaAId}/${episodeAId}/1-000000/`;
        const token = await signUploadToken({
          eid: episodeAId,
          prefix: emptyPrefix,
          uid: creatorAId,
        });

        const res = await request(app.getHttpServer())
          .post(`${API}/episode/complete`)
          .set('Authorization', `Bearer ${creatorAToken}`)
          // 就算客户端额外塞一个 prefix 字段，也不该被采纳（DTO whitelist 会剥掉）
          .send({
            uploadToken: token,
            prefix: `hls/${dramaAId}/${episodeAId}/999/`,
          });

        expect(res.body.code).toBe(10405);
      },
    );

    it('prefix 形态非法 → 10404（纵深防御）', async () => {
      const token = await signUploadToken({
        eid: episodeAId,
        prefix: '../../../etc/',
        uid: creatorAId,
      });
      const res = await request(app.getHttpServer())
        .post(`${API}/episode/complete`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ uploadToken: token });
      expect(res.body.code).toBe(10404);
    });
  });

  // ══════════════════════════ 通用凭证 ══════════════════════════

  describe('通用 /sts（两个端）', () => {
    it('未登录调 C 端 → 20003', async () => {
      const res = await request(app.getHttpServer())
        .post(`${USER_API}/sts`)
        .send({ scene: 'feedback_image', contentType: 'image/png', size: 1 });
      expect(res.body.code).toBe(20003);
    });

    it('⚠️ 后台角色拿 C 端场景 → 10403（跨端）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/sts`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ scene: 'feedback_image', contentType: 'image/png', size: 1 });
      expect(res.body.code).toBe(10403);
    });

    it('⚠️ C 端用户拿后台场景 → 10403（否则任意用户能往 cover/ 写）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${USER_API}/sts`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({ scene: 'drama_cover', contentType: 'image/png', size: 1 });
      expect(res.body.code).toBe(10403);
    });

    it('未知 scene → 10403（文案与"角色不允许"一致，不泄露枚举）', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/sts`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ scene: 'episode_video', contentType: 'image/png', size: 1 });
      expect(res.body.code).toBe(10403);
    });

    it('contentType 不在白名单 → 10401', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/sts`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({
          scene: 'drama_cover',
          contentType: 'application/pdf',
          size: 1,
        });
      expect(res.body.code).toBe(10401);
    });

    it('申报 size 超限 → 10402', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/sts`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({
          scene: 'drama_cover',
          contentType: 'image/png',
          size: 6 * 1024 * 1024,
        });
      expect(res.body.code).toBe(10402);
    });

    it('合法请求：未配 STS 时返回 10414，配了则签发成功', async () => {
      const res = await request(app.getHttpServer())
        .post(`${API}/sts`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .send({ scene: 'drama_cover', contentType: 'image/jpeg', size: 1024 });

      if (stsConfigured) {
        expect(res.body.code).toBe(0);
        // ⚠️ 前缀按调用者 id 分配，客户端改不了
        expect(res.body.data.prefix).toBe(`cover/${creatorAId}/`);
      } else {
        expect(res.body.code).toBe(10414);
      }
    });
  });

  // ══════════════════════════ status ══════════════════════════

  describe('媒体状态查询', () => {
    it('返回形状正确，且未加密时 hlsKey 为 null', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/episode/${episodeForStatusId}/status`)
        .set('Authorization', `Bearer ${creatorAToken}`)
        .expect(200);

      expect(res.body.code).toBe(0);
      expect(res.body.data).toMatchObject({
        episodeId: episodeForStatusId,
        mediaStatus: 'PENDING',
        hlsKey: null,
        segmentCount: 0,
        durationMs: 0,
        videoSize: 0,
      });
    });

    it('⚠️ 加密集的 hlsKey 是 base64 字符串，不是逗号分隔的字节串', async () => {
      const bytes = new Uint8Array([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
      ]);
      await prisma.dramaEpisode.update({
        where: { id: episodeForStatusId },
        data: { hlsKey: bytes },
      });

      const res = await request(app.getHttpServer())
        .get(`${API}/episode/${episodeForStatusId}/status`)
        .set('Authorization', `Bearer ${creatorAToken}`);

      expect(res.body.data.hlsKey).toBe(Buffer.from(bytes).toString('base64'));
      expect(res.body.data.hlsKey).not.toContain(',');

      // 复原，别影响其它用例
      await prisma.dramaEpisode.update({
        where: { id: episodeForStatusId },
        data: { hlsKey: null },
      });
    });
  });
});
