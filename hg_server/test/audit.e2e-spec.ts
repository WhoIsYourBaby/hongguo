import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CosService } from '../src/common/storage/cos.service.js';
import { JwtService } from '@nestjs/jwt';
import { JwtKeyService } from '../src/common/auth/jwt-key.service.js';
import { hashPassword, randomPassword } from './support/fixtures.js';

/**
 * 审核（`b04-audit`）e2e —— **唯一的写入口 `POST /review`**。
 *
 * ⚠️ **这是「用真实接口产生库态」的第一个模块。**
 * `b03` 的 e2e 里有一批用例直接写库伪造 `APPROVED` / `approvedAt` /
 * `publishedAt`（`seedEpisode({ auditStatus: 'APPROVED' })`），因为当时
 * **造出这些状态的代码路径还不存在**。它们证明的是「b03 能处理这种库态」，
 * 不是「这种库态能被正常业务产生」。
 *
 * 本文件用真实接口走一遍，那个缺口才补得上 ——
 * 尤其是 `approvedAt`：全库为 NULL 时，b03 的删集保护链①**永不触发**，
 * 而伪造了字段的用例照样通过。
 */
describe('AdminAudit (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cos: CosService;

  const API = '/api/admin/audit';
  const suffix = Date.now().toString(36);
  const password = randomPassword();

  const adminIds: number[] = [];
  const dramaIds: number[] = [];

  let superToken = '';
  let adminToken = '';
  let creatorToken = '';
  let creatorId = 0;
  /** 超管账号 id —— 「签发后降级」那条用例要改它的角色 */
  let superId = 0;

  async function makeAccount(
    role: 'SUPER_ADMIN' | 'ADMIN' | 'CREATOR',
    tag: string,
  ) {
    const created = await prisma.adminUser.create({
      data: {
        username: `b04_${tag}_${suffix}`,
        passwordHash: await hashPassword(password),
        nickname: `B04 ${tag}`,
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

  /** 直接写库造一部剧（不走接口，好控制状态） */
  async function seedDrama(
    over: {
      auditStatus?: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED';
      shelfStatus?: 'ONLINE' | 'OFFLINE';
      publishedAt?: Date | null;
      cover?: string;
      categoryId?: number | null;
    } = {},
  ): Promise<number> {
    const d = await prisma.drama.create({
      data: {
        title: `B04 剧 ${suffix}`,
        cover: over.cover ?? '',
        categoryId: over.categoryId ?? null,
        freeEpisodeCount: 2,
        creatorId,
        auditStatus: over.auditStatus ?? 'PENDING',
        shelfStatus: over.shelfStatus ?? 'OFFLINE',
        publishedAt: over.publishedAt ?? null,
        episodePriceCoin: 8,
      },
    });
    dramaIds.push(d.id);
    return d.id;
  }

  /** 造一集。默认是「已提交待审」的形态 */
  async function seedEpisode(
    dramaId: number,
    over: {
      epNo?: number;
      auditStatus?: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED';
      shelfStatus?: 'ONLINE' | 'OFFLINE';
      mediaStatus?: 'PENDING' | 'UPLOADING' | 'READY' | 'INVALID';
      approvedAt?: Date | null;
    } = {},
  ): Promise<number> {
    const ep = await prisma.dramaEpisode.create({
      data: {
        dramaId,
        epNo: over.epNo ?? 1,
        auditStatus: over.auditStatus ?? 'PENDING',
        shelfStatus: over.shelfStatus ?? 'OFFLINE',
        mediaStatus: over.mediaStatus ?? 'READY',
        videoUrl: `hls/${dramaId}/x/index.m3u8`,
        approvedAt: over.approvedAt ?? null,
      },
    });
    return ep.id;
  }

  /**
   * 造一个**真实存在**的封面（`submit` 的六项前置之一要求它非空且真的在桶里）。
   *
   * ⚠️ 前缀必须是 `cover/{creatorId}/` —— `assertCoverUsable` 会校验归属。
   */
  async function makeCover(): Promise<string> {
    const key = `cover/${creatorId}/b04-${suffix}-${uploadedObjects.length}.jpg`;
    await cos.putObject(key, Buffer.from('fake-image-bytes'), 'image/jpeg');
    uploadedObjects.push(key);
    return key;
  }

  /**
   * 等一条审计日志落库。
   *
   * ⚠️ 拦截器是 **fire-and-forget**（`s00` §6.3 第 1 条：日志写失败绝不能让
   * 业务请求失败），所以它在响应**之后**才写库。请求一返回就查会稳定查不到 ——
   * 那是「还没写完」，不是「没写」。
   */
  async function waitFor<T>(fn: () => Promise<T | null>): Promise<T | null> {
    for (let i = 0; i < 40; i++) {
      const hit = await fn();
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  }

  /** 发一次 review */
  function review(token: string, body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .post(`${API}/review`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  }

  /** 本用例上传到 COS 的 m3u8 键，跑完清理 */
  const uploadedObjects: string[] = [];

  /**
   * 造一个**真实存在**的 m3u8。
   *
   * ⚠️ 预览接口的判据是「真的从 COS 读出了 m3u8 并改写」——
   * 不真上传的话测不到它想测的东西。
   */
  async function makePlaylist(encrypted: boolean): Promise<string> {
    const key = `hls/b04/${suffix}-${uploadedObjects.length}/index.m3u8`;
    const lines = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      ...(encrypted
        ? [
            '#EXT-X-KEY:METHOD=AES-128,URI="{KEY_URI}",IV=0x00112233445566778899aabbccddeeff',
          ]
        : []),
      '#EXTINF:6.000,',
      'seg_0000.ts',
      '#EXT-X-ENDLIST',
      '',
    ];
    await cos.putObject(
      key,
      Buffer.from(lines.join('\n')),
      'application/vnd.apple.mpegurl',
    );
    uploadedObjects.push(key);
    return key;
  }

  beforeAll(async () => {
    // ⚠️ **必须在建 TestingModule 之前设** —— service 在构造时读它们
    process.env.PUBLIC_BASE_URL = 'http://test.local';
    process.env.CDN_BASE = 'https://cdn.test.local';
    process.env.CDN_AUTH_KEY = 'test-cdn-key';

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
    superId = sup.id;

    superToken = await login(sup.username);
    adminToken = await login(adm.username);
    creatorToken = await login(creator.username);
  });

  afterAll(async () => {
    for (const key of uploadedObjects) {
      await cos.deleteObject(key).catch(() => undefined);
    }
    // ⚠️ 顺序遵循外键方向（都是 RESTRICT）
    const eps = await prisma.dramaEpisode.findMany({
      where: { dramaId: { in: dramaIds } },
      select: { id: true },
    });
    const epIds = eps.map((e) => e.id);
    await prisma.comment.deleteMany({ where: { episodeId: { in: epIds } } });
    await prisma.userLike.deleteMany({ where: { episodeId: { in: epIds } } });
    await prisma.episodeUnlock.deleteMany({
      where: { dramaId: { in: dramaIds } },
    });
    await prisma.playHistory.deleteMany({
      where: { dramaId: { in: dramaIds } },
    });
    await prisma.userFavorite.deleteMany({
      where: { dramaId: { in: dramaIds } },
    });
    // ⚠️ `drama_audit_log` 有两个 RESTRICT 外键（dramaId 与 auditorId），都要断
    await prisma.dramaAuditLog.deleteMany({
      where: {
        OR: [{ dramaId: { in: dramaIds } }, { auditorId: { in: adminIds } }],
      },
    });
    await prisma.dramaEpisode.deleteMany({
      where: { dramaId: { in: dramaIds } },
    });
    await prisma.dramaTag.deleteMany({ where: { dramaId: { in: dramaIds } } });
    await prisma.drama.deleteMany({ where: { id: { in: dramaIds } } });
    await prisma.adminOperationLog.deleteMany({
      where: { adminUserId: { in: adminIds } },
    });
    await prisma.adminUser.deleteMany({ where: { id: { in: adminIds } } });
    await app.close();
  });

  // ══════════════════════════ 权限 ══════════════════════════

  describe('⚠️ 权限：创作者不能审自己的剧', () => {
    it('`CREATOR` 调 `POST /review` → `20102`', async () => {
      const res = await review(creatorToken, {
        episodeIds: [1],
        action: 'approve',
      });
      expect(res.body.code).toBe(20102);
    });

    it('`ADMIN` 调 → 成功（有审核权）', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      const res = await review(adminToken, {
        episodeIds: [epId],
        action: 'approve',
      });
      expect(res.body.code).toBe(0);
    });
  });

  // ══════════════════════════ 通过 ══════════════════════════

  describe('通过', () => {
    it('⚠️ 通过全部待审集 → 剧变 `APPROVED + ONLINE` + `publishedAt` 非空', async () => {
      const dramaId = await seedDrama();
      const e1 = await seedEpisode(dramaId, { epNo: 1 });
      const e2 = await seedEpisode(dramaId, { epNo: 2 });

      const res = await review(superToken, {
        episodeIds: [e1, e2],
        action: 'approve',
      });
      expect(res.body.code).toBe(0);
      expect(res.body.data.processed).toBe(2);
      expect(res.body.data.skipped).toBe(0);

      const drama = await prisma.drama.findUnique({ where: { id: dramaId } });
      expect(drama?.auditStatus).toBe('APPROVED');
      expect(drama?.shelfStatus).toBe('ONLINE');
      expect(drama?.publishedAt, 'publishedAt 应被设置').not.toBeNull();
    });

    it('⚠️ **只传部分集 → 剧保持 `PENDING + OFFLINE`**（不可见）', async () => {
      // 这是「整剧审核」的语义：剧要上线，必须**全部**待审集都过
      const dramaId = await seedDrama();
      const e1 = await seedEpisode(dramaId, { epNo: 1 });
      await seedEpisode(dramaId, { epNo: 2 });

      const res = await review(superToken, {
        episodeIds: [e1],
        action: 'approve',
      });
      expect(res.body.code).toBe(0);

      const drama = await prisma.drama.findUnique({ where: { id: dramaId } });
      expect(drama?.auditStatus).toBe('PENDING');
      expect(drama?.shelfStatus).toBe('OFFLINE');
      expect(drama?.publishedAt).toBeNull();
    });

    it('通过后集变 `APPROVED + ONLINE`，`auditRemark` 被清空', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);
      await prisma.dramaEpisode.update({
        where: { id: epId },
        data: { auditRemark: '上次的驳回理由' },
      });

      await review(superToken, { episodeIds: [epId], action: 'approve' });

      const ep = await prisma.dramaEpisode.findUnique({ where: { id: epId } });
      expect(ep?.auditStatus).toBe('APPROVED');
      expect(ep?.shelfStatus).toBe('ONLINE');
      expect(ep?.auditRemark, '通过时要清掉过期的驳回理由').toBeNull();
    });
  });

  // ══════════════════════════ 驳回 ══════════════════════════

  describe('驳回', () => {
    it('不填理由 → `20501`，且**没有改动任何集**', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      const res = await review(superToken, {
        episodeIds: [epId],
        action: 'reject',
      });
      expect(res.body.code).toBe(20501);

      const ep = await prisma.dramaEpisode.findUnique({ where: { id: epId } });
      expect(ep?.auditStatus, '应仍是 PENDING').toBe('PENDING');
    });

    it('只填空格 → 同样 `20501`', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      const res = await review(superToken, {
        episodeIds: [epId],
        action: 'reject',
        remark: '   ',
      });
      expect(res.body.code).toBe(20501);
    });

    it('⚠️ 驳回后集 `REJECTED + OFFLINE`、`auditRemark` 有值（且已 trim）', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      await review(superToken, {
        episodeIds: [epId],
        action: 'reject',
        remark: '  画面有水印  ',
      });

      const ep = await prisma.dramaEpisode.findUnique({ where: { id: epId } });
      expect(ep?.auditStatus).toBe('REJECTED');
      expect(ep?.shelfStatus).toBe('OFFLINE');
      expect(ep?.auditRemark, '要存 trim 后的值').toBe('画面有水印');
    });

    it('⚠️ 剧详情页要能看到**具体哪一集**被驳回 → 集上带 remark', async () => {
      // 「创作者能知道是哪一集、为什么」全靠在集上留痕，
      // 而不是只在剧级记一句话
      const dramaId = await seedDrama();
      const e1 = await seedEpisode(dramaId, { epNo: 1 });
      const e2 = await seedEpisode(dramaId, { epNo: 2 });

      await review(superToken, {
        episodeIds: [e2],
        action: 'reject',
        remark: '第 2 集有问题',
      });

      const eps = await prisma.dramaEpisode.findMany({
        where: { dramaId },
        orderBy: { epNo: 'asc' },
        select: { id: true, auditStatus: true, auditRemark: true },
      });
      expect(eps.find((e) => e.id === e1)?.auditStatus).toBe('PENDING');
      expect(eps.find((e) => e.id === e2)?.auditRemark).toBe('第 2 集有问题');
    });
  });

  // ══════════════════════════ 批量与幂等 ══════════════════════════

  describe('批量语义：部分成功不是错误', () => {
    it('⚠️ 20 集里 2 集已被处理 → `{ processed: 18, skipped: 2 }`，不整体报错', async () => {
      const dramaId = await seedDrama();
      const ids: number[] = [];
      for (let i = 1; i <= 20; i++)
        ids.push(await seedEpisode(dramaId, { epNo: i }));

      // 先用另一批把其中 2 集审掉
      await review(adminToken, {
        episodeIds: ids.slice(0, 2),
        action: 'approve',
      });

      const res = await review(superToken, {
        episodeIds: ids,
        action: 'approve',
      });
      expect(res.body.code).toBe(0);
      expect(res.body.data.processed).toBe(18);
      expect(res.body.data.skipped).toBe(2);
    });

    it('⚠️ **两个管理员同时通过同一批 → 只有一个成功，日志只多一份**', async () => {
      // ⚠️ 守的是 `review` 里那条 `SELECT ... FOR UPDATE`。
      //    `findMany` 是**快照读**，两个事务都能捞到同一批 PENDING；
      //    胜负由 `FOR UPDATE`（当前读）决出 —— 少了它，
      //    后提交的会覆盖前一个的结果，而它的日志已经写下了，
      //    出现「日志说 A 批的、数据是 B 改的」
      const dramaId = await seedDrama();
      const ids: number[] = [];
      for (let i = 1; i <= 5; i++)
        ids.push(await seedEpisode(dramaId, { epNo: i }));
      const before = await prisma.dramaAuditLog.count({ where: { dramaId } });

      const [r1, r2] = await Promise.all([
        review(superToken, { episodeIds: ids, action: 'approve' }),
        review(adminToken, { episodeIds: ids, action: 'approve' }),
      ]);

      // 两边都拿到 200；`processed` 之和恰好等于 5（没有重复处理）
      const ok = [r1, r2].filter((r) => r.body.code === 0);
      expect(ok.length, '至少一个成功').toBeGreaterThanOrEqual(1);
      const processed = ok.reduce(
        (n, r) => n + (r.body.data.processed as number),
        0,
      );
      expect(processed, '五集只能被处理五次').toBe(5);

      const after = await prisma.dramaAuditLog.count({ where: { dramaId } });
      expect(after - before, '日志数与实际处理数一致').toBe(5);
    });

    it('全部已被处理 → `20502`', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);
      await review(adminToken, { episodeIds: [epId], action: 'approve' });

      const res = await review(superToken, {
        episodeIds: [epId],
        action: 'approve',
      });
      expect(res.body.code).toBe(20502);
    });

    it('⚠️ **重复 id 不算「已被他人处理」**', async () => {
      // `[id, id]` 不去重的话 `skipped` 会多算 1，
      // 前端提示「1 集已被他人处理」—— 与事实不符
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      const res = await review(superToken, {
        episodeIds: [epId, epId, epId],
        action: 'approve',
      });
      expect(res.body.code).toBe(0);
      expect(res.body.data.processed).toBe(1);
      expect(res.body.data.skipped).toBe(0);
    });

    it('⚠️ id 不存在 → `20505`（**不是** `20502` —— 两者语义不同）', async () => {
      const res = await review(superToken, {
        episodeIds: [99999999],
        action: 'approve',
      });
      expect(res.body.code).toBe(20505);
    });

    it('切片未就绪 → `20504`', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId, { mediaStatus: 'PENDING' });

      const res = await review(superToken, {
        episodeIds: [epId],
        action: 'approve',
      });
      expect(res.body.code).toBe(20504);

      const ep = await prisma.dramaEpisode.findUnique({ where: { id: epId } });
      expect(ep?.auditStatus, '整批都不该被改动').toBe('PENDING');
    });
  });

  // ══════════════════════════ approvedAt ══════════════════════════

  describe('⚠️ `approved_at` —— b03 删集保护链①的唯一载体', () => {
    it('通过后每个被通过的集 `approved_at` 非空', async () => {
      const dramaId = await seedDrama();
      const e1 = await seedEpisode(dramaId, { epNo: 1 });
      const e2 = await seedEpisode(dramaId, { epNo: 2 });

      await review(superToken, { episodeIds: [e1, e2], action: 'approve' });

      const eps = await prisma.dramaEpisode.findMany({
        where: { id: { in: [e1, e2] } },
        select: { approvedAt: true },
      });
      for (const e of eps) expect(e.approvedAt).not.toBeNull();
    });

    it('⚠️ **驳回不写 `approved_at`**（没播出过）', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      await review(superToken, {
        episodeIds: [epId],
        action: 'reject',
        remark: '不行',
      });

      const ep = await prisma.dramaEpisode.findUnique({ where: { id: epId } });
      expect(ep?.approvedAt).toBeNull();
    });

    it('⚠️ **重复通过不刷新 `approved_at`** —— 它是「首次通过」的历史事实', async () => {
      // ⚠️ 这条**只有重审路径才测得到**：首次通过用不上 `??`。
      //    走完整的「通过 → 下架 → 撤回 → 重新提审 → 再通过」太绕，
      //    这里直接把集重置回 PENDING 来模拟第二轮审核
      //    （`approvedAt` 保留，正是重审时的形态）。
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      await review(superToken, { episodeIds: [epId], action: 'approve' });
      const first = (
        await prisma.dramaEpisode.findUnique({ where: { id: epId } })
      )?.approvedAt;
      expect(first).not.toBeNull();

      // 模拟「下架重审」：集回到 PENDING，但 approvedAt 保留
      await prisma.dramaEpisode.update({
        where: { id: epId },
        data: { auditStatus: 'PENDING', shelfStatus: 'OFFLINE' },
      });
      await prisma.drama.update({
        where: { id: dramaId },
        data: { auditStatus: 'PENDING', shelfStatus: 'OFFLINE' },
      });

      await review(superToken, { episodeIds: [epId], action: 'approve' });

      const second = (
        await prisma.dramaEpisode.findUnique({ where: { id: epId } })
      )?.approvedAt;
      expect(second?.getTime(), '重审不能刷新「首次通过」的时间戳').toBe(
        first?.getTime(),
      );
    });
  });

  // ══════════════════════════ 已上线剧的特例 ══════════════════════════

  describe('⚠️ 已上线剧：审核通过是既成事实，剧状态不被增量集推翻', () => {
    it('已上线剧新增 3 集，驳回其中 1 集 → **剧状态完全不变**', async () => {
      // 理由见 `b04-audit` 6.3：那是上线时的**一次性既成事实**，
      // 后来的新增集出问题不该回溯推翻它。若改成实时反映，
      // `recompute` 分支 ④ 会把剧推成 `REJECTED + OFFLINE` ——
      // **整部剧在 C 端消失**，且超管点「重新上架」会被拒（它要求 APPROVED）
      const publishedAt = new Date('2026-01-01T00:00:00Z');
      const dramaId = await seedDrama({
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        publishedAt,
      });
      // 存量集（已过审、在架）—— 它不该被增量集的驳回影响
      await seedEpisode(dramaId, {
        epNo: 1,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        approvedAt: publishedAt,
      });
      const e2 = await seedEpisode(dramaId, { epNo: 2 });
      const e3 = await seedEpisode(dramaId, { epNo: 3 });

      await review(superToken, {
        episodeIds: [e2, e3],
        action: 'approve',
      });
      // ⚠️ **必须驳回一个 `PENDING` 的集。**
      //    早先这里写的是驳回 `e1`，而 e1 已经是 `APPROVED` ——
      //    `review` 第一步就把非 PENDING 的剔除，直接抛 `20502`，
      //    那次请求是**空操作**；而 helper 不返回断言，所以
      //    「驳回」从未发生、断言永真。这条用例本该守的回归
      //    （增量集的驳回不该推翻已上线剧）实际从没被验证过。
      const e4 = await seedEpisode(dramaId, { epNo: 4 });
      const rejected = await review(superToken, {
        episodeIds: [e4],
        action: 'reject',
        remark: '新增集有问题',
      });
      expect(rejected.body.code, '驳回必须真的发生').toBe(0);
      expect(rejected.body.data.processed).toBe(1);

      const drama = await prisma.drama.findUnique({ where: { id: dramaId } });
      expect(drama?.auditStatus, '剧不该被增量集推翻').toBe('APPROVED');
      expect(drama?.shelfStatus).toBe('ONLINE');
      expect(drama?.publishedAt?.getTime(), 'publishedAt 不该变').toBe(
        publishedAt.getTime(),
      );
      expect(drama?.auditRemark, '剧级不该被写上驳回理由').toBeNull();
    });

    it('⚠️ 通过新增集时，**原有集的 `updatedAt` 未被改动**', async () => {
      // recompute 只读集状态、只写剧，不该碰到别的集
      const publishedAt = new Date('2026-01-01T00:00:00Z');
      const dramaId = await seedDrama({
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        publishedAt,
      });
      const oldEp = await seedEpisode(dramaId, {
        epNo: 1,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        approvedAt: publishedAt,
      });
      const before = await prisma.dramaEpisode.findUnique({
        where: { id: oldEp },
        select: { updatedAt: true, approvedAt: true },
      });

      const newEp = await seedEpisode(dramaId, { epNo: 2 });
      await review(superToken, { episodeIds: [newEp], action: 'approve' });

      const after = await prisma.dramaEpisode.findUnique({
        where: { id: oldEp },
        select: { updatedAt: true, approvedAt: true },
      });
      expect(after?.updatedAt.getTime()).toBe(before?.updatedAt.getTime());
      expect(after?.approvedAt?.getTime()).toBe(before?.approvedAt?.getTime());
    });
  });

  // ══════════════════════════ 队列 ══════════════════════════

  describe('队列', () => {
    function queue(token: string, qs: string) {
      return request(app.getHttpServer())
        .get(`${API}/queue?${qs}`)
        .set('Authorization', `Bearer ${token}`);
    }

    it('⚠️ `level=drama` **不返回没有待审集的剧**', async () => {
      // 造一部「一集都没有」和一部「集都审完了」的剧，都不该出现在队列里
      await seedDrama();
      const done = await seedDrama();
      const epId = await seedEpisode(done);
      await review(superToken, { episodeIds: [epId], action: 'approve' });

      const res = await queue(superToken, 'level=drama&pageSize=100');
      expect(res.body.code).toBe(0);

      const ids = (res.body.data.list as Array<{ dramaId: number }>).map(
        (r) => r.dramaId,
      );
      expect(ids).not.toContain(done);
    });

    it('`level=drama` 的 `pendingCount` 是**待审**集数，不是总集数', async () => {
      const dramaId = await seedDrama();
      await seedEpisode(dramaId, { epNo: 1 });
      await seedEpisode(dramaId, { epNo: 2 });
      await seedEpisode(dramaId, { epNo: 3 });

      const res = await queue(superToken, 'level=drama&pageSize=100');
      const row = (
        res.body.data.list as Array<{ dramaId: number; pendingCount: number }>
      ).find((r) => r.dramaId === dramaId);

      expect(row?.pendingCount).toBe(3);
    });

    it('⚠️ `mediaStatus != READY` 的集**不进队列**', async () => {
      // 漏掉这个过滤的话，半成品会进队列，审核员点通过命中 20504
      const dramaId = await seedDrama();
      await seedEpisode(dramaId, { epNo: 1, mediaStatus: 'PENDING' });

      const res = await queue(superToken, 'level=drama&pageSize=100');
      const ids = (res.body.data.list as Array<{ dramaId: number }>).map(
        (r) => r.dramaId,
      );
      expect(ids, '只有未就绪的集，不该出现').not.toContain(dramaId);
    });

    it('`level=episode&dramaId=` 只返回该剧的待审集', async () => {
      const a = await seedDrama();
      const b = await seedDrama();
      await seedEpisode(a, { epNo: 1 });
      await seedEpisode(b, { epNo: 1 });

      const res = await queue(
        superToken,
        `level=episode&dramaId=${a}&pageSize=100`,
      );
      const rows = res.body.data.list as Array<{ dramaId: number }>;
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(r.dramaId).toBe(a);
    });

    it('⚠️ **全局 `level=episode`（不带 `dramaId`）只返回已上线剧的增量集**', async () => {
      // 场景 B：审「已上线剧的新增集」。
      // ⚠️ 剧级条件不能省 —— 否则一部「未过审却被误操作上架」的剧，
      //    其增量集会混进队列，通过后集变 ONLINE 但 C 端的
      //    `auditStatus = 'APPROVED'` 条件会把剧挡住 ——
      //    用户看到一部「有集在架但打不开」的剧
      const online = await seedDrama({
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
        publishedAt: new Date('2026-01-01T00:00:00Z'),
      });
      const newEp = await seedEpisode(online, { epNo: 99 });

      // 一部**未过审**的剧（剧 DRAFT/PENDING），它的集不该出现在全局列表里
      const draftDrama = await seedDrama({ auditStatus: 'DRAFT' });
      const draftEp = await seedEpisode(draftDrama);

      const res = await queue(superToken, 'level=episode&pageSize=100');
      const ids = (res.body.data.list as Array<{ episodeId: number }>).map(
        (r) => r.episodeId,
      );

      expect(ids, '已上线剧的增量集应在').toContain(newEp);
      expect(ids, '草稿剧的集不该出现').not.toContain(draftEp);
    });

    it('⚠️ 按**等待时长**升序（`updatedAt`，不是 `createdAt`）', async () => {
      // ⚠️ 必须造成**已上线**的剧 —— 全局 `level=episode` 的剧级条件
      //    是 `ONLINE + APPROVED`，用 `seedDrama()` 的默认 PENDING 会
      //    一个都查不到（`indexOf` 双双返回 -1，断言看着像"顺序错"）
      const online = () =>
        seedDrama({
          auditStatus: 'APPROVED',
          shelfStatus: 'ONLINE',
          publishedAt: new Date('2026-01-01T00:00:00Z'),
        });
      const older = await online();
      const newer = await online();
      const olderEp = await seedEpisode(older, { epNo: 1 });
      const newerEp = await seedEpisode(newer, { epNo: 1 });

      // 手工把 older 的 updatedAt 拨早 —— 注意 `createdAt` 反而更晚，
      // 用它排序会得到相反的顺序
      await prisma.dramaEpisode.update({
        where: { id: olderEp },
        data: { updatedAt: new Date('2026-01-01T00:00:00Z') },
      });
      await prisma.dramaEpisode.update({
        where: { id: newerEp },
        data: { updatedAt: new Date('2026-01-02T00:00:00Z') },
      });

      const res = await queue(superToken, 'level=episode&pageSize=100');
      const ids = (res.body.data.list as Array<{ episodeId: number }>).map(
        (r) => r.episodeId,
      );
      expect(ids.indexOf(olderEp), '等待更久的应排在前面').toBeLessThan(
        ids.indexOf(newerEp),
      );
    });

    it('`CREATOR` 访问队列 → `20102`', async () => {
      const res = await queue(creatorToken, 'level=drama');
      expect(res.body.code).toBe(20102);
    });
  });

  // ══════════════════════════ 详情 / 记录 / 重算（批 3）══════════════════════════

  describe('待审详情', () => {
    it('⚠️ 返回**全部**剧集，不只待审的', async () => {
      // 审核员要看「这部剧整体长什么样」，只给待审集的话他无法判断
      // 新增集与已有内容是否连贯
      const dramaId = await seedDrama();
      const e1 = await seedEpisode(dramaId, {
        epNo: 1,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });
      const e2 = await seedEpisode(dramaId, { epNo: 2 });

      const res = await request(app.getHttpServer())
        .get(`${API}/dramas/${dramaId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      expect(res.body.code).toBe(0);
      const eps = res.body.data.episodes as Array<{ episodeId: number }>;
      expect(eps.map((e) => e.episodeId).sort()).toEqual([e1, e2].sort());
      expect(res.body.data.pendingCount, '待审数只算 PENDING 的').toBe(1);
    });

    it('⚠️ 每集带 `encrypted` —— 前端据此决定要不要等密钥', async () => {
      const dramaId = await seedDrama();
      const plain = await seedEpisode(dramaId, { epNo: 1 });
      const enc = await seedEpisode(dramaId, { epNo: 2 });
      await prisma.dramaEpisode.update({
        where: { id: enc },
        data: { hlsKey: Buffer.from('0123456789abcdef') },
      });

      const res = await request(app.getHttpServer())
        .get(`${API}/dramas/${dramaId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      const eps = res.body.data.episodes as Array<{
        episodeId: number;
        encrypted: boolean;
      }>;
      expect(eps.find((e) => e.episodeId === plain)?.encrypted).toBe(false);
      expect(eps.find((e) => e.episodeId === enc)?.encrypted).toBe(true);
    });

    it('不存在的剧 → `20505`（不是 500）', async () => {
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas/99999999`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(res.body.code).toBe(20505);
    });

    it('`CREATOR` → `20102`', async () => {
      const dramaId = await seedDrama();
      const res = await request(app.getHttpServer())
        .get(`${API}/dramas/${dramaId}`)
        .set('Authorization', `Bearer ${creatorToken}`)
        .expect(200);
      expect(res.body.code).toBe(20102);
    });
  });

  describe('审核记录', () => {
    it('能按 `dramaId` 过滤，且带审核人昵称', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);
      await review(superToken, { episodeIds: [epId], action: 'approve' });

      const res = await request(app.getHttpServer())
        .get(`${API}/logs?dramaId=${dramaId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      expect(res.body.code).toBe(0);
      const row = (
        res.body.data.list as Array<{ action: string; auditorName: string }>
      )[0];
      expect(row?.action).toBe('APPROVED');
      expect(row?.auditorName, '要能回答「谁批的」').toBeTruthy();
    });
  });

  describe('⚠️ 重算（修复接口）', () => {
    async function recompute(token: string, dramaIds: number[]) {
      return request(app.getHttpServer())
        .post(`${API}/recompute`)
        .set('Authorization', `Bearer ${token}`)
        .send({ dramaIds });
    }

    it('能把人为改乱的剧状态修正回来', async () => {
      // 场景：全部集都已过审，但剧状态被人工改成了 DRAFT
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);
      await review(superToken, { episodeIds: [epId], action: 'approve' });
      await prisma.drama.update({
        where: { id: dramaId },
        data: { auditStatus: 'DRAFT', shelfStatus: 'OFFLINE' },
      });

      const res = await recompute(superToken, [dramaId]);
      expect(res.body.code).toBe(0);
      expect(res.body.data.dramas[0].auditStatus).toBe('APPROVED');
    });

    it('⚠️ **不会把「被驳回」的剧推上线**（有驳回集时）', async () => {
      // `allowPublish: true` 不意味着「什么都能上线」—— 分支 ④ 要求
      // 有 REJECTED 集时剧必须是 REJECTED，上线那一步根本走不到
      const dramaId = await seedDrama({ auditStatus: 'REJECTED' });
      await seedEpisode(dramaId, {
        epNo: 1,
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });
      await seedEpisode(dramaId, {
        epNo: 2,
        auditStatus: 'REJECTED',
        shelfStatus: 'OFFLINE',
      });

      await recompute(superToken, [dramaId]);

      const drama = await prisma.drama.findUnique({ where: { id: dramaId } });
      expect(drama?.auditStatus, '有驳回集，不该变成 APPROVED').toBe(
        'REJECTED',
      );
      expect(drama?.publishedAt, '更不该设置 publishedAt').toBeNull();
    });

    it('⚠️ **不会把「已下架」的剧重新上架**（分支 ① 早退）', async () => {
      // 下架是超管的处置动作，重算不该推翻它
      const publishedAt = new Date('2026-01-01T00:00:00Z');
      const dramaId = await seedDrama({
        auditStatus: 'APPROVED',
        shelfStatus: 'OFFLINE',
        publishedAt,
      });
      await seedEpisode(dramaId, {
        epNo: 1,
        auditStatus: 'APPROVED',
        shelfStatus: 'OFFLINE',
      });

      await recompute(superToken, [dramaId]);

      const drama = await prisma.drama.findUnique({ where: { id: dramaId } });
      expect(drama?.shelfStatus, '重算不该把它重新上架').toBe('OFFLINE');
      expect(drama?.publishedAt?.getTime()).toBe(publishedAt.getTime());
    });

    it('⚠️ 不存在的 `dramaId` → `20505`（**不是 `90002` + 500**）', async () => {
      // `recompute` 内部用 `findUniqueOrThrow`，id 不存在时抛 `P2025`，
      // 全局过滤器会把它压成「数据库操作异常」—— 一个修复接口报这个不可接受
      const res = await recompute(superToken, [99999999]);
      expect(res.body.code).toBe(20505);
    });

    it('⚠️ **不写 `drama_audit_log`**（这里没有审核发生）', async () => {
      const dramaId = await seedDrama();
      await seedEpisode(dramaId);
      const before = await prisma.dramaAuditLog.count({ where: { dramaId } });

      await recompute(superToken, [dramaId]);

      const after = await prisma.dramaAuditLog.count({ where: { dramaId } });
      expect(after, '重算不是审核动作').toBe(before);
    });

    it('**仅超管** —— `ADMIN` 调 → `20102`', async () => {
      const dramaId = await seedDrama();
      const res = await recompute(adminToken, [dramaId]);
      expect(res.body.code).toBe(20102);
    });
  });

  // ══════════════════════════ 预览（批 4）══════════════════════════

  describe('⚠️ 审核预览', () => {
    /** 造一部待审的剧 + 一集，并上传真实 m3u8 */
    async function seedReviewable(encrypted = false) {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId, { epNo: 1 });
      const key = await makePlaylist(encrypted);
      await prisma.dramaEpisode.update({
        where: { id: epId },
        data: {
          videoUrl: key,
          ...(encrypted ? { hlsKey: Buffer.from('0123456789abcdef') } : {}),
        },
      });
      return epId;
    }

    async function issue(token: string, epId: number) {
      return request(app.getHttpServer())
        .get(`${API}/episodes/${epId}/preview`)
        .set('Authorization', `Bearer ${token}`);
    }

    it('签发预览凭证 → `playUrl` 用 `PUBLIC_BASE_URL` 拼**绝对地址**', async () => {
      // ⚠️ 相对路径不行 —— 后台 SPA 与 API 通常不同源，
      //    hls.js 会按页面的 origin 解析 → 404
      const epId = await seedReviewable();
      const res = await issue(superToken, epId);

      expect(res.body.code).toBe(0);
      expect(res.body.data.playUrl).toMatch(
        /^http:\/\/test\.local\/api\/admin\/audit\/playlist\/\d+\?token=/,
      );
      expect(res.body.data.expiresInSeconds).toBe(300);
    });

    it('非待审的集 → `20503`（已过审的走正常播放，不该用审核通道）', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId, { auditStatus: 'APPROVED' });

      const res = await issue(superToken, epId);
      expect(res.body.code).toBe(20503);
    });

    it('切片未就绪 → `20507`', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId, { mediaStatus: 'PENDING' });

      const res = await issue(superToken, epId);
      expect(res.body.code).toBe(20507);
    });

    it('`CREATOR` 签发预览 → `20102`', async () => {
      const epId = await seedReviewable();
      const res = await issue(creatorToken, epId);
      expect(res.body.code).toBe(20102);
    });

    it('⚠️ **不带 `Authorization` 头也能取播放列表**（`@Public()`）', async () => {
      // ⚠️ 播放器（hls.js）**不带 `Authorization` 头** ——
      //    这条路由要是漏了 `@Public()`，必然 401
      const epId = await seedReviewable();
      const issueRes = await issue(superToken, epId);
      const url = new URL(issueRes.body.data.playUrl as string);
      const token = url.searchParams.get('token');

      const res = await request(app.getHttpServer()).get(
        `${url.pathname}?token=${token}`,
      );
      expect(res.status, '不该是 401').toBe(200);
    });

    it('⚠️ 返回的是**裸 m3u8**，不是 `{code,message,data}` 信封', async () => {
      // ⚠️ `return string` 会被全局 `ResponseInterceptor` 包成 JSON，
      //    播放器收到 JSON 后 HLS 立刻失败
      const epId = await seedReviewable();
      const issueRes = await issue(superToken, epId);
      const url = new URL(issueRes.body.data.playUrl as string);
      const token = url.searchParams.get('token');

      const res = await request(app.getHttpServer()).get(
        `${url.pathname}?token=${token}`,
      );
      expect(res.text.startsWith('#EXTM3U'), '应直接是 m3u8 文本').toBe(true);
      expect(res.text).not.toContain('"code"');
      expect(res.headers['content-type']).toContain('vnd.apple.mpegurl');
    });

    it('⚠️ 切片行被改写成**带签名的 CDN 绝对地址**', async () => {
      const epId = await seedReviewable();
      const issueRes = await issue(superToken, epId);
      const url = new URL(issueRes.body.data.playUrl as string);

      const res = await request(app.getHttpServer()).get(
        `${url.pathname}?token=${url.searchParams.get('token')}`,
      );
      expect(res.text).toContain('https://cdn.test.local/hls/b04/');
      expect(res.text, '原始相对路径不该残留').not.toMatch(/^seg_0000\.ts$/m);
      expect(res.text).toMatch(/\?sign=[0-9a-f]{32}&t=\d+/);
    });

    it('⚠️ 加密集：密钥行指向**本模块自己的**端点', async () => {
      const epId = await seedReviewable(true);
      const issueRes = await issue(superToken, epId);
      const url = new URL(issueRes.body.data.playUrl as string);

      const res = await request(app.getHttpServer()).get(
        `${url.pathname}?token=${url.searchParams.get('token')}`,
      );
      expect(res.text, '占位符必须被替换').not.toContain('{KEY_URI}');
      expect(res.text).toContain('http://test.local/api/admin/audit/key/');
    });

    it('⚠️ 加密集：`/key/:id` 返回**裸二进制**', async () => {
      const epId = await seedReviewable(true);
      const issueRes = await issue(superToken, epId);
      const url = new URL(issueRes.body.data.playUrl as string);
      const token = url.searchParams.get('token');

      const res = await request(app.getHttpServer()).get(
        `${API}/key/${epId}?token=${token}`,
      );
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('octet-stream');
      expect(
        Buffer.from(res.body as Buffer).toString(),
        '应是原始密钥字节',
      ).toBe('0123456789abcdef');
    });

    it('未加密的集请求密钥 → `20508`', async () => {
      const epId = await seedReviewable(false);
      const issueRes = await issue(superToken, epId);
      const token = new URL(
        issueRes.body.data.playUrl as string,
      ).searchParams.get('token');

      const res = await request(app.getHttpServer()).get(
        `${API}/key/${epId}?token=${token}`,
      );
      expect(res.body.code).toBe(20508);
    });

    it('⚠️ **签发后管理员被降级 → `20506`**（不能只靠签发时判）', async () => {
      // ⚠️ token 有 5 分钟窗口，期间管理员可能被降级。
      //    `AdminAuthGuard` 专门强调过「不信 token 里的 role」——
      //    预览 token 同理，必须在**每次使用时回查**
      const epId = await seedReviewable();
      const issueRes = await issue(superToken, epId);
      const token = new URL(
        issueRes.body.data.playUrl as string,
      ).searchParams.get('token');

      // 把签发者降级成 CREATOR
      await prisma.adminUser.update({
        where: { id: superId },
        data: { role: 'CREATOR' },
      });
      try {
        const res = await request(app.getHttpServer()).get(
          `${API}/playlist/${epId}?token=${token}`,
        );
        expect(res.body.code, '降级后不该再放行').toBe(20506);
      } finally {
        await prisma.adminUser.update({
          where: { id: superId },
          data: { role: 'SUPER_ADMIN' },
        });
      }
    });

    it('⚠️ 无效 token → `20506`', async () => {
      const epId = await seedReviewable();
      const res = await request(app.getHttpServer()).get(
        `${API}/playlist/${epId}?token=garbage`,
      );
      expect(res.body.code).toBe(20506);
    });

    it('⚠️ **拿 A 集的 token 取 B 集 → `20506`**', async () => {
      const a = await seedReviewable();
      const b = await seedReviewable();
      const issueRes = await issue(superToken, a);
      const token = new URL(
        issueRes.body.data.playUrl as string,
      ).searchParams.get('token');

      const res = await request(app.getHttpServer()).get(
        `${API}/playlist/${b}?token=${token}`,
      );
      expect(res.body.code).toBe(20506);
    });

    it('⚠️ **过期的 token → `20506`**（用 `expiresIn: -1s` 签）', async () => {
      // ⚠️ 不是「把 exp 改到过去」—— 那需要密钥，测试里做不到
      const epId = await seedReviewable();
      const jwt = app.get(JwtService);
      const keys = app.get(JwtKeyService);
      const expired = await jwt.signAsync(
        { eid: epId, aid: 1, type: 'preview' },
        { secret: keys.playlistSecret, expiresIn: '-1s' },
      );

      const res = await request(app.getHttpServer()).get(
        `${API}/playlist/${epId}?token=${expired}`,
      );
      expect(res.body.code).toBe(20506);
    });

    it('⚠️ **拿 C 端的 playlist token（`type` 不对）→ `20506`**', async () => {
      // 防「C 端播放列表 token 拿来调审核接口（反之亦然）」
      const epId = await seedReviewable();
      const jwt = app.get(JwtService);
      const keys = app.get(JwtKeyService);
      const wrongType = await jwt.signAsync(
        { eid: epId, uid: 1, type: 'playlist' },
        { secret: keys.playlistSecret, expiresIn: '5m' },
      );

      const res = await request(app.getHttpServer()).get(
        `${API}/playlist/${epId}?token=${wrongType}`,
      );
      expect(res.body.code).toBe(20506);
    });
  });

  // ══════════ ⚠️ 用真实接口重走 b03 的伪造用例（b04 验收标准的最后一节）══════════
  //
  // `b03` 的 e2e 里有一批用例**直接写库伪造** `APPROVED` / `approvedAt` /
  // `publishedAt`，因为当时造出这些状态的**代码路径还不存在**。
  // 它们证明的是「b03 能正确处理这种库态」，**不是**「这种库态能被正常业务产生」。
  //
  // 这一节用真实接口走一遍 —— 尤其是 `approved_at`：
  // **全库为 NULL 时，b03 的删集保护链①永不触发**，而伪造了字段的用例照样通过。
  // 这个缺口只有在这里才关得上。

  describe('⚠️ 用真实接口产生库态，验证 b03 的判定链', () => {
    const CONTENT = '/api/admin/content';

    it('⚠️ **`POST /review` 真的写入了 `approved_at`** —— 删集会因此被拦（链①）', async () => {
      // ⚠️ 这条是 `approved_at` 唯一的存在性证明。
      //    它没被写入的话，删除会跳过链①（播出过）走到链④（用户数据），
      //    而那种情况下返回的是 `20417` 或删除成功 —— 都不是 `20413`
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      const approved = await review(superToken, {
        episodeIds: [epId],
        action: 'approve',
      });
      expect(approved.body.code).toBe(0);

      const del = await request(app.getHttpServer())
        .delete(`${CONTENT}/episodes/${epId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      expect(del.body.code, '通过审核的集「播出过」，删除必须命中链①').toBe(
        20413,
      );
    });

    it('⚠️ 驳回的集**没有** `approved_at` —— 可以正常删除', async () => {
      // 对照组：驳回没写过 `approved_at`，链①不该触发。
      // 删得掉，才说明上一条拦下来的是链①而不是别的东西
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      await review(superToken, {
        episodeIds: [epId],
        action: 'reject',
        remark: '重传',
      });

      const del = await request(app.getHttpServer())
        .delete(`${CONTENT}/episodes/${epId}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      expect(del.body.code, '驳回的集没播出过，应可删').toBe(0);
    });

    it('⚠️ 删掉「最后一个被驳回的集」后，**剧不会自动上线**', async () => {
      // 反例（b03 的 `allowPublish` 就是为它加的）：剧有 E1(过审)、E2(驳回)，
      // 剧是 REJECTED。创作者删掉 E2 → 计数变成「全部过审」→
      // 若 `recompute` 分支 ⑤ 不看 `allowPublish`，**剧会自动上线**，
      // 而 §5.4 的六项提交前置一道都没跑；`publishedAt` 一落库，定价又永久锁死。
      const dramaId = await seedDrama();
      const e1 = await seedEpisode(dramaId, { epNo: 1 });
      const e2 = await seedEpisode(dramaId, { epNo: 2 });

      await review(superToken, { episodeIds: [e1], action: 'approve' });
      await review(superToken, {
        episodeIds: [e2],
        action: 'reject',
        remark: '第 2 集有问题',
      });

      // 此时剧应是 REJECTED（有驳回集）
      const mid = await prisma.drama.findUnique({ where: { id: dramaId } });
      expect(mid?.auditStatus).toBe('REJECTED');
      expect(mid?.publishedAt).toBeNull();

      // 创作者删掉那个被驳回的集
      const del = await request(app.getHttpServer())
        .delete(`${CONTENT}/episodes/${e2}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(del.body.code).toBe(0);

      // ⚠️ 删集**不得产生不可逆副作用**
      const after = await prisma.drama.findUnique({ where: { id: dramaId } });
      expect(after?.auditStatus, '删集不该让剧自动上线').toBe('REJECTED');
      expect(after?.publishedAt, '绝不能因此设置 publishedAt').toBeNull();
    });

    it('⚠️ 上一条之后**重新提交**才能真正上线（唯一出路，且会跑完整六项前置）', async () => {
      // ⚠️ **`submit` 的六项前置会真的跑**，这条用例一步一步撞上了它们：
      //    · 初版 `cover: ''` → `20403`（请先上传封面）
      //    · 补了封面后 `freeEpisodeCount: 2` 而只剩 1 集 → `20406`
      //      （免费集数不能超过总集数）
      //    这本身就是「六项前置没被绕过」的旁证
      const dramaId = await seedDrama({ cover: await makeCover() });
      // 删掉一集后只剩 1 集，免费集数要跟着降下来
      await prisma.drama.update({
        where: { id: dramaId },
        data: { freeEpisodeCount: 1 },
      });
      // 第三个前置：必须有分类（`20407`）—— 用 seed 里的第一个
      const anyCategory = await prisma.category.findFirst({
        select: { id: true },
      });
      expect(anyCategory, 'seed 应已建了分类').not.toBeNull();
      await prisma.drama.update({
        where: { id: dramaId },
        data: { categoryId: anyCategory!.id },
      });
      const e1 = await seedEpisode(dramaId, { epNo: 1 });
      const e2 = await seedEpisode(dramaId, { epNo: 2 });

      await review(superToken, { episodeIds: [e1], action: 'approve' });
      await review(superToken, {
        episodeIds: [e2],
        action: 'reject',
        remark: 'x',
      });
      await request(app.getHttpServer())
        .delete(`${CONTENT}/episodes/${e2}`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);

      // 撤回 → 重新提审（会跑六项前置）→ 审核通过
      await request(app.getHttpServer())
        .post(`${CONTENT}/dramas/${dramaId}/withdraw`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      const submitted = await request(app.getHttpServer())
        .post(`${CONTENT}/dramas/${dramaId}/submit`)
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
      expect(submitted.body.code).toBe(0);

      const pending = await prisma.dramaEpisode.findMany({
        where: { dramaId, auditStatus: 'PENDING' },
        select: { id: true },
      });
      await review(superToken, {
        episodeIds: pending.map((e) => e.id),
        action: 'approve',
      });

      const drama = await prisma.drama.findUnique({ where: { id: dramaId } });
      expect(drama?.auditStatus, '走完整流程后应上线').toBe('APPROVED');
      expect(drama?.shelfStatus).toBe('ONLINE');
      expect(drama?.publishedAt).not.toBeNull();
    });
  });

  // ══════════ 没配 CDN 时的兜底路径（开发/演示的默认形态）══════════
  //
  // ⚠️ 单测能证明 `buildSliceSigner` 逻辑对，但证明不了**接线对** ——
  //    `cosPresign: (key) => this.cos.getSignedUrl(key)` 这一行接错了，
  //    单测照样全绿。所以这里单独起一个**不设 CDN** 的 app 实例。

  describe('⚠️ 没配 CDN → 切片走 COS 预签名', () => {
    let app2: INestApplication;
    let prisma2: PrismaService;
    let cos2: CosService;
    let token2 = '';
    let epId2 = 0;
    const dramaIds2: number[] = [];
    const adminIds2: number[] = [];
    const objects2: string[] = [];

    beforeAll(async () => {
      // ⚠️ 清空 CDN 配置（**必须在建 TestingModule 之前** —— 构造函数里读）
      const savedBase = process.env.CDN_BASE;
      const savedKey = process.env.CDN_AUTH_KEY;
      process.env.CDN_BASE = '';
      process.env.CDN_AUTH_KEY = '';

      const mod = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      app2 = mod.createNestApplication();
      configureApp(app2);
      await app2.listen(0);
      prisma2 = app2.get(PrismaService);
      cos2 = app2.get(CosService);

      // 恢复，免得影响后面的用例
      process.env.CDN_BASE = savedBase;
      process.env.CDN_AUTH_KEY = savedKey;

      const admin = await prisma2.adminUser.create({
        data: {
          username: `b04_nocdn_${suffix}`,
          passwordHash: await hashPassword(password),
          nickname: 'B04 no-cdn',
          role: 'SUPER_ADMIN',
          status: 'ACTIVE',
          passwordChangedAt: null,
        },
      });
      adminIds2.push(admin.id);
      const login = await request(app2.getHttpServer())
        .post('/api/admin/auth/login')
        .send({ username: admin.username, password })
        .expect(200);
      token2 = login.body.data.token as string;

      const drama = await prisma2.drama.create({
        data: {
          title: `B04 无CDN ${suffix}`,
          cover: '',
          categoryId: null,
          freeEpisodeCount: 2,
          creatorId: admin.id,
          auditStatus: 'PENDING',
          shelfStatus: 'OFFLINE',
          publishedAt: null,
          episodePriceCoin: 8,
        },
      });
      dramaIds2.push(drama.id);
      const key = `hls/b04-nocdn/${suffix}/index.m3u8`;
      await cos2.putObject(
        key,
        Buffer.from(
          [
            '#EXTM3U',
            '#EXT-X-PLAYLIST-TYPE:VOD',
            '#EXTINF:6.000,',
            'seg_0000.ts',
            '#EXT-X-ENDLIST',
            '',
          ].join('\n'),
        ),
        'application/vnd.apple.mpegurl',
      );
      objects2.push(key);
      const ep = await prisma2.dramaEpisode.create({
        data: {
          dramaId: drama.id,
          epNo: 1,
          auditStatus: 'PENDING',
          shelfStatus: 'OFFLINE',
          mediaStatus: 'READY',
          videoUrl: key,
          hlsKey: null,
        },
      });
      epId2 = ep.id;
    });

    afterAll(async () => {
      for (const k of objects2)
        await cos2.deleteObject(k).catch(() => undefined);
      await prisma2.dramaEpisode.deleteMany({
        where: { dramaId: { in: dramaIds2 } },
      });
      await prisma2.drama.deleteMany({ where: { id: { in: dramaIds2 } } });
      await prisma2.adminOperationLog.deleteMany({
        where: { adminUserId: { in: adminIds2 } },
      });
      await prisma2.adminUser.deleteMany({ where: { id: { in: adminIds2 } } });
      await app2.close();
    });

    it('⚠️ 切片地址是 **COS 预签名 URL**（不是 CDN，也不是相对路径）', async () => {
      const issueRes = await request(app2.getHttpServer())
        .get(`${API}/episodes/${epId2}/preview`)
        .set('Authorization', `Bearer ${token2}`);
      expect(issueRes.body.code).toBe(0);

      const url = new URL(issueRes.body.data.playUrl as string);
      const res = await request(app2.getHttpServer()).get(
        `${url.pathname}?token=${url.searchParams.get('token')}`,
      );

      expect(res.text.startsWith('#EXTM3U')).toBe(true);
      // ⚠️ 应当是 COS 域名 + `q-signature`（COS 预签名的标志），
      //    而不是 CDN 域名 + `sign=`/`t=`
      expect(res.text, '应走 COS 预签名').toMatch(/myqcloud\.com|cos\./);
      expect(res.text).not.toMatch(/\?sign=[0-9a-f]{32}&t=/);
      expect(res.text, '原始相对路径不该残留').not.toMatch(/^seg_0000\.ts$/m);
    });
  });

  // ══════════════════════════ 日志 ══════════════════════════

  describe('审计', () => {
    it('⚠️ 通过 100 集 → `drama_audit_log` **新增 100 条**（逐集粒度）', async () => {
      // 整剧审核会产生 N 条日志 —— 这是刻意的：
      // 日志要能回答「这一集是谁在什么时候批的」
      const dramaId = await seedDrama();
      // ⚠️ 用 `createMany` 一次造完 —— 逐条 `create` 100 次光造数据就要十几秒，
      //    会把「review 本身是否够快」这件事掩盖掉
      await prisma.dramaEpisode.createMany({
        data: Array.from({ length: 100 }, (_, i) => ({
          dramaId,
          epNo: i + 1,
          auditStatus: 'PENDING' as const,
          shelfStatus: 'OFFLINE' as const,
          mediaStatus: 'READY' as const,
          videoUrl: `hls/${dramaId}/x-${i}/index.m3u8`,
        })),
      });
      const ids = (
        await prisma.dramaEpisode.findMany({
          where: { dramaId },
          select: { id: true },
        })
      ).map((e) => e.id);
      expect(ids.length).toBe(100);

      const t0 = Date.now();
      const res = await review(superToken, {
        episodeIds: ids,
        action: 'approve',
      });
      const elapsed = Date.now() - t0;
      expect(res.body.code).toBe(0);
      expect(res.body.data.processed).toBe(100);
      // ⚠️ 逐集写（`approvedAt` 逐集不同，不能 `updateMany`）意味着 N 次往返。
      //    这条是**性能哨兵**：真到几千集的剧时，这里会先红，
      //    提醒实现者去改成一条带 `COALESCE(approved_at, NOW())` 的 `$executeRaw`
      expect(elapsed, `100 集用了 ${elapsed}ms`).toBeLessThan(20_000);

      const logs = await prisma.dramaAuditLog.count({
        where: { dramaId, action: 'APPROVED' },
      });
      expect(logs).toBe(100);
    });

    it('⚠️ **只给真正改成功的集写日志**（部分成功时不多写）', async () => {
      const dramaId = await seedDrama();
      const ids: number[] = [];
      for (let i = 1; i <= 5; i++)
        ids.push(await seedEpisode(dramaId, { epNo: i }));

      await review(adminToken, {
        episodeIds: ids.slice(0, 2),
        action: 'approve',
      });
      const before = await prisma.dramaAuditLog.count({ where: { dramaId } });

      // 5 个 id 里只有 3 个还是 PENDING
      const res = await review(superToken, {
        episodeIds: ids,
        action: 'approve',
      });
      expect(res.body.data.processed).toBe(3);

      const after = await prisma.dramaAuditLog.count({ where: { dramaId } });
      expect(after - before, '只该多 3 条').toBe(3);
    });

    it('⚠️ `POST /review` 写 `admin_operation_log`：`AUDIT_REVIEW` + `targetId: null`', async () => {
      // ⚠️ 这是 `@LogAction` 的契约：**批量接口没有单个 targetId**，
      //    方向记在 `detail.body.action` 里。`log-action.decorator.ts` 的
      //    注释里就写着「批量接口（如 `POST /audit/review`）用不到
      //    `targetIdParam`」，契约早就预留好了 —— 但没有测试守它
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      await review(superToken, { episodeIds: [epId], action: 'approve' });

      const log = await waitFor(() =>
        prisma.adminOperationLog.findFirst({
          where: { action: 'AUDIT_REVIEW', targetType: 'episode' },
          orderBy: { id: 'desc' },
        }),
      );
      expect(log, '应有 AUDIT_REVIEW 日志').not.toBeNull();
      expect(log?.targetId, '批量接口不该有 targetId').toBeNull();
      expect(
        (log?.detail as { body?: { action?: string } } | null)?.body?.action,
        '方向要能被查出来',
      ).toBe('approve');
    });

    it('⚠️ `POST /recompute` 写 `admin_operation_log`（`REBUILD_COUNTS`）', async () => {
      const dramaId = await seedDrama();
      await seedEpisode(dramaId);

      await request(app.getHttpServer())
        .post(`${API}/recompute`)
        .set('Authorization', `Bearer ${superToken}`)
        .send({ dramaIds: [dramaId] })
        .expect(200);

      const log = await waitFor(() =>
        prisma.adminOperationLog.findFirst({
          where: { action: 'REBUILD_COUNTS' },
          orderBy: { id: 'desc' },
        }),
      );
      expect(log).not.toBeNull();
      expect(log?.targetId, '也是批量的').toBeNull();
    });

    it('驳回也写日志，带 remark', async () => {
      const dramaId = await seedDrama();
      const epId = await seedEpisode(dramaId);

      await review(superToken, {
        episodeIds: [epId],
        action: 'reject',
        remark: '画面有水印',
      });

      const log = await prisma.dramaAuditLog.findFirst({
        where: { episodeId: epId, action: 'REJECTED' },
      });
      expect(log?.remark).toBe('画面有水印');
      expect(log?.auditorId).toBeGreaterThan(0);
    });
  });
});
