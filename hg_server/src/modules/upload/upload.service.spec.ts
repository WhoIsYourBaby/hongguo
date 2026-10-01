import { describe, expect, it, vi } from 'vitest';

import { BizException } from '../../common/exceptions/biz.exception.js';
import { EC } from '../../common/constants/error-code.js';
import {
  AdminRole,
  AuditStatus,
  MediaStatus,
} from '../../generated/prisma/enums.js';
import { MAX_PLAYLIST_BYTES, UploadService } from './upload.service.js';
import { KEY_URI_PLACEHOLDER } from './m3u8.js';

/**
 * Service 层单测。
 *
 * ⚠️ **这里测的四类东西，端到端都测不到或很难测到**：
 *
 * 1. **校验 0 必须发生在任何写操作之前**。走 API 时越权只会看到一个 `10408`，
 *    看不出「拒绝之前有没有偷偷把别人的剧集置成 INVALID」——
 *    而后者正是横向越权的实质危害。
 * 2. **校验 12 的「删除 + 拒绝」**。删成功与只拒绝，返回给客户端的是**同一个**
 *    `10420`；只有断言 `deleteObject` 被调用过才分得清。
 * 3. **失败时 `markInvalid` 只改状态、不动内容**。改了 `videoUrl`
 *    会表现为「传错一次把原来能播的也弄没了」，e2e 里要构造两版产物才看得见。
 * 4. **成功时四个字段在同一条 `update` 里**。分散成两次写会在中途失败时
 *    留下「READY 但没有密钥」，而那个状态在正常路径上永远不会被观察到。
 */

// ────────────────────────── 夹具 ──────────────────────────

const CREATOR_ID = 42;
const EPISODE_ID = 88;
const DRAMA_ID = 12;
const PREFIX = `hls/${DRAMA_ID}/${EPISODE_ID}/1790000000000-a1b2c3/`;

/** 16 字节密钥的标准 base64 */
const KEY_B64 = Buffer.from('0123456789abcdef').toString('base64');
const IV_BARE = 'a485cc88cd0517dfd7181cb9ac6de2a5';

const CREATOR = {
  id: CREATOR_ID,
  role: AdminRole.CREATOR,
} as never;

const SUPER = { id: 1, role: AdminRole.SUPER_ADMIN } as never;

/**
 * 一份合法的剧集行。
 *
 * ⚠️ **枚举字段上的 `as` 不能省。** 不加的话 TS 把它们推成**字面量类型**
 * （`AuditStatus.DRAFT` / `MediaStatus.PENDING`），于是下面
 * `Partial<typeof OK_EPISODE>` 的这两个字段**只接受那一个字面量** ——
 * 测试里传 `AuditStatus.APPROVED` 会编译报错（TS2322），
 * 而运行时根本没有这回事。`npm run build` 排除了 spec，所以一直没暴露。
 */
const OK_EPISODE = {
  id: EPISODE_ID,
  dramaId: DRAMA_ID,
  auditStatus: AuditStatus.DRAFT as AuditStatus,
  mediaStatus: MediaStatus.PENDING as MediaStatus,
  segmentCount: 0,
  durationMs: 0,
  videoSize: null as bigint | null,
  videoUrl: null as string | null,
  hlsKey: null as Uint8Array | null,
  updatedAt: new Date('2026-09-29T10:00:00Z'),
  drama: { auditStatus: AuditStatus.DRAFT as AuditStatus },
};

function episode(over: Partial<typeof OK_EPISODE> = {}) {
  return { ...OK_EPISODE, ...over };
}

/** 一份合法的加密产物（校验全部能过） */
function encryptedPlaylist(over: Partial<Record<string, string>> = {}): string {
  return (
    [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      over['key'] ??
        `#EXT-X-KEY:METHOD=AES-128,URI="${KEY_URI_PLACEHOLDER}",IV=0x${IV_BARE}`,
      '#EXTINF:6.000,',
      'seg_0000.ts',
      '#EXTINF:6.000,',
      'seg_0001.ts',
      '#EXT-X-ENDLIST',
    ].join('\n') + '\n'
  );
}

function plainPlaylist(): string {
  return [
    '#EXTM3U',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXTINF:6.000,',
    'seg_0000.ts',
    '#EXTINF:6.000,',
    'seg_0001.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
}

interface FakeObject {
  key: string;
  size: number;
  lastModified: string;
}

/** COS 清单：index.m3u8 + 两个切片 */
function defaultObjects(): FakeObject[] {
  return [
    { key: `${PREFIX}index.m3u8`, size: 240, lastModified: '2026-09-29T10:00:00Z' },
    { key: `${PREFIX}seg_0000.ts`, size: 1_000, lastModified: '2026-09-29T10:00:00Z' },
    { key: `${PREFIX}seg_0001.ts`, size: 2_000, lastModified: '2026-09-29T10:00:00Z' },
  ];
}

function makeService(
  opts: {
    episode?: ReturnType<typeof episode> | null;
    objects?: FakeObject[];
    playlist?: string | null;
    /** 覆盖 verifyAsync 的返回；默认是一份合法的 upload 载荷 */
    payload?: Record<string, unknown>;
    verifyError?: unknown;
    findError?: unknown;
  } = {},
) {
  const update = vi.fn(
    async (_args: { where: unknown; data: Record<string, unknown> }) => undefined,
  );
// ⚠️ 形参必须声明 —— 下面多处要读 `mock.calls[0]![0]` 断言入参，
//    写成 0 参 `vi.fn(async () => …)` 会让那些行报 `TS2493:
//    Tuple type '[]' of length '0' has no element at index '0'`
  const findFirst = vi.fn(async (..._args: unknown[]) => {
    if (opts.findError) throw opts.findError;
    return opts.episode === undefined ? episode() : opts.episode;
  });

  const listObjects = vi.fn(async () => opts.objects ?? defaultObjects());
  const getObject = vi.fn(
    async (
      _key: string,
      _opts?: { maxBytes?: number },
    ): Promise<Buffer> => {
      const text = opts.playlist === undefined ? encryptedPlaylist() : opts.playlist;
      if (text === null) throw Object.assign(new Error('没有'), { code: 'NoSuchKey' });
      return Buffer.from(text, 'utf8');
    },
  );
  const deleteObject = vi.fn(async () => undefined);
  const putObject = vi.fn(async () => undefined);

  const signAsync = vi.fn(async (..._args: unknown[]) => 'signed.upload.token');
  const verifyAsync = vi.fn(async () => {
    if (opts.verifyError) throw opts.verifyError;
    return (
      opts.payload ?? {
        type: 'upload',
        eid: EPISODE_ID,
        prefix: PREFIX,
        uid: CREATOR_ID,
      }
    );
  });

  /**
   * 预签名 PUT URL 的桩。
   *
   * ⚠️ 它必须**同步返回 string** —— 真实的 `CosService.getSignedPutUrl`
   * 就是同步的（`getObjectUrl` 同步返回）。写成 async 会让 `sign` 的实现
   * 看起来可以 await，而真实调用点拿不到 Promise。
   */
  const getSignedPutUrl = vi.fn(
    (key: string, _expires: number) => `https://stub.cos/${key}?sign=stub`,
  );
  /** 下载方向的签名（播放用）。与上传无关，但同一个 CosService 上 */
  const getSignedUrl = vi.fn((key: string) => `https://stub.cos/${key}?get=1`);

  const service = new UploadService(
    { dramaEpisode: { findFirst, update } } as never,
    { signAsync, verifyAsync } as never,
    { adminSecret: 'admin-secret' } as never,
    {
      region: 'ap-guangzhou',
      bucket: 'hongguo-1300000000',
      listObjects,
      tryGetObject: getObject,
      deleteObject,
      putObject,
      getSignedPutUrl,
      getSignedUrl,
      configured: true,
    } as never,
  );

  return {
    service,
    update,
    findFirst,
    listObjects,
    getObject,
    deleteObject,
    verifyAsync,
    signAsync,
    getSignedPutUrl,
    getSignedUrl,
  };
}

async function expectBiz(
  promise: Promise<unknown>,
  code: number,
  dataMatcher?: unknown,
): Promise<BizException> {
  const e = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e, '期望抛 BizException，实际成功返回了').toBeInstanceOf(BizException);
  expect((e as BizException).code).toBe(code);
  if (dataMatcher !== undefined) {
    expect((e as BizException).data).toEqual(dataMatcher);
  }
  return e as BizException;
}

// ────────────────────────── init ──────────────────────────

describe('initEpisodeUpload', () => {
  it('定前缀 + 发 uploadToken，**不签发任何 URL**（那是 sign 的事）', async () => {
    const { service, signAsync, getSignedPutUrl } = makeService();

    const r = await service.initEpisodeUpload(CREATOR, { episodeId: EPISODE_ID });

    expect(r.prefix).toMatch(
      new RegExp(`^hls/${DRAMA_ID}/${EPISODE_ID}/\\d+-[0-9a-f]{6}/$`),
    );
    expect(r.uploadToken).toBe('signed.upload.token');

    // token 载荷里必须有 prefix / eid / uid —— complete 全靠它取前缀
    const payload = signAsync.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload['type']).toBe('upload');
    expect(payload['eid']).toBe(EPISODE_ID);
    expect(payload['uid']).toBe(CREATOR_ID);
    expect(payload['prefix']).toBe(r.prefix);

    // ⚠️ `expiresAt` 取代了 STS 时代的 `credentials.expiredTime` ——
    //    客户端靠它决定何时重新 sign。少了它客户端只能盲猜或不做刷新
    const now = Math.floor(Date.now() / 1000);
    expect(r.expiresAt).toBeGreaterThan(now);
    expect(r.expiresAt).toBeLessThanOrEqual(now + 2 * 60 * 60 + 5);

    // ⚠️ init **不签 URL**：分开是因为重签必须以 token 为句柄、前缀不变
    expect(getSignedPutUrl).not.toHaveBeenCalled();
  });

  it('⚠️ 连续两次 init 的前缀**必然不同**（版本化，防 CDN 缓存混播）', async () => {
    // ⚠️ 这条曾经是同义反复：断言 `not.toBe('hls/12/88/v1/')` 只可能被
    //    "把版本段硬编码成 v1"这种改动弄红，等于没测。
    //    真正要守的是「同毫秒两次 init 也不能撞」—— `Date.now()` 只有毫秒精度，
    //    所以版本段里必须有随机成分。这里连调 5 次，只要有一次相同就是 bug。
    const { service } = makeService();
    const prefixes = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const r = await service.initEpisodeUpload(CREATOR, { episodeId: EPISODE_ID });
      prefixes.add(r.prefix);
    }
    expect(prefixes.size).toBe(5);
  });

  it('不是自己的剧 → 10408（归属条件写进 where）', async () => {
    const { service, findFirst } = makeService({ episode: null });
    await expectBiz(
      service.initEpisodeUpload(CREATOR, { episodeId: EPISODE_ID }),
      EC.EPISODE_NOT_FOUND_OR_FORBIDDEN,
    );
    // 创作者必须带上 creatorId 过滤；超管不带
    const where = findFirst.mock.calls[0]![0] as { where: Record<string, unknown> };
    expect(where.where['drama']).toEqual({ creatorId: CREATOR_ID });
  });

  it('超管不按 creatorId 过滤（能管所有剧）', async () => {
    const { service, findFirst } = makeService();
    await service.initEpisodeUpload(SUPER, { episodeId: EPISODE_ID });
    const where = findFirst.mock.calls[0]![0] as { where: Record<string, unknown> };
    expect(where.where['drama']).toEqual({});
  });

  describe('⚠️ 状态判据是 auditStatus，不是 shelfStatus（6.3 的组合表）', () => {
    it('剧 PENDING → 10415（全字段锁）', async () => {
      const { service } = makeService({
        episode: episode({ drama: { auditStatus: AuditStatus.PENDING } }),
      });
      await expectBiz(
        service.initEpisodeUpload(CREATOR, { episodeId: EPISODE_ID }),
        EC.EPISODE_STATE_NOT_UPLOADABLE,
      );
    });

    it('集 APPROVED + 剧 APPROVED → 10415', async () => {
      const { service } = makeService({
        episode: episode({
          auditStatus: AuditStatus.APPROVED,
          drama: { auditStatus: AuditStatus.APPROVED },
        }),
      });
      await expectBiz(
        service.initEpisodeUpload(CREATOR, { episodeId: EPISODE_ID }),
        EC.EPISODE_STATE_NOT_UPLOADABLE,
      );
    });

    it('⚠️ **集 APPROVED 但 shelfStatus=OFFLINE** → 仍 10415（绕过审核的入口）', async () => {
      // 这是整条攻击路径的关键一步：剧被下架后集被联动置 OFFLINE，
      // 但 auditStatus 还是 APPROVED。按 shelfStatus 判会放行，
      // 于是"下架 → 重传 → 重新上架"就能让未审核内容上线。
      const { service, findFirst, update } = makeService({
        episode: episode({
          auditStatus: AuditStatus.APPROVED,
          mediaStatus: MediaStatus.READY,
          drama: { auditStatus: AuditStatus.APPROVED },
        }),
      });
      await expectBiz(
        service.initEpisodeUpload(CREATOR, { episodeId: EPISODE_ID }),
        EC.EPISODE_STATE_NOT_UPLOADABLE,
      );
      // 拒绝发生在**任何写操作之前**（与 complete 的 0/0b 同一个要求）
      expect(update).not.toHaveBeenCalled();

      // ⚠️ 真正钉住「判据不读 shelfStatus」的方式是**看查了什么列**：
      //    这条断言在有人给 select 加上 shelfStatus 并据此分支时会红。
      //    （早期这里写的是 `expect(ShelfStatus.OFFLINE).toBe('OFFLINE')` ——
      //     恒真，永远不可能失败，是个假守卫。）
      const args = findFirst.mock.calls[0]![0] as {
        select: Record<string, unknown>;
      };
      expect(Object.keys(args.select)).not.toContain('shelfStatus');
    });

    it('集 PENDING（在审核）→ 10415（先撤回）', async () => {
      const { service } = makeService({
        episode: episode({
          auditStatus: AuditStatus.PENDING,
          drama: { auditStatus: AuditStatus.APPROVED },
        }),
      });
      await expectBiz(
        service.initEpisodeUpload(CREATOR, { episodeId: EPISODE_ID }),
        EC.EPISODE_STATE_NOT_UPLOADABLE,
      );
    });

    it('剧 APPROVED + 集 REJECTED → 放行（被驳回的集可以重传）', async () => {
      const { service } = makeService({
        episode: episode({
          auditStatus: AuditStatus.REJECTED,
          drama: { auditStatus: AuditStatus.APPROVED },
        }),
      });
      await expect(
        service.initEpisodeUpload(CREATOR, { episodeId: EPISODE_ID }),
      ).resolves.toBeDefined();
    });

    it('剧 REJECTED + 集 DRAFT → 放行（首次传片）', async () => {
      const { service } = makeService({
        episode: episode({ drama: { auditStatus: AuditStatus.REJECTED } }),
      });
      await expect(
        service.initEpisodeUpload(CREATOR, { episodeId: EPISODE_ID }),
      ).resolves.toBeDefined();
    });
  });
});

// ────────────────────────── complete ──────────────────────────

describe('completeEpisodeUpload', () => {
  const dto = { uploadToken: 'tok' };

  describe('uploadToken', () => {
    it('验签失败 → 10404', async () => {
      const { service } = makeService({ verifyError: new Error('bad signature') });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.UPLOAD_SESSION_INVALID,
      );
    });

    it('type 不是 upload → 10404（第二道防线）', async () => {
      const { service } = makeService({
        payload: { type: 'admin', sub: 1, prefix: PREFIX, uid: CREATOR_ID },
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.UPLOAD_SESSION_INVALID,
      );
    });

    it('uid 不是发起人 → 10404（token 泄露也用不了）', async () => {
      const { service } = makeService({
        payload: { type: 'upload', eid: EPISODE_ID, prefix: PREFIX, uid: 999 },
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.UPLOAD_SESSION_INVALID,
      );
    });

    it('prefix 形态非法 → 10404（纵深防御，签名本来就改不了它）', async () => {
      for (const bad of [
        '../../../etc/',
        'hls/12/88/',
        'https://evil.example.com/hls/12/88/179/',
        'hls/12/88/179/../../',
        '',
      ]) {
        const { service } = makeService({
          payload: { type: 'upload', eid: EPISODE_ID, prefix: bad, uid: CREATOR_ID },
        });
        await expectBiz(
          service.completeEpisodeUpload(CREATOR, dto),
          EC.UPLOAD_SESSION_INVALID,
        );
      }
    });

    it('⚠️ 用的是 token 里的 prefix，不是客户端传的任何路径', async () => {
      const { service, listObjects } = makeService();
      // 默认产物是加密的，得带 key 才能走完整条路径
      await service.completeEpisodeUpload(CREATOR, {
        ...dto,
        key: { keyBase64: KEY_B64, ivHex: IV_BARE },
      });
      expect(listObjects).toHaveBeenCalledWith(PREFIX);
    });
  });

  describe('⚠️ 校验 0 / 0b 必须在任何写操作之前', () => {
    it('越权 → 10408，且**一次 update 都没有**', async () => {
      const { service, update } = makeService({ episode: null });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.EPISODE_NOT_FOUND_OR_FORBIDDEN,
      );
      // 顺序反了的话这里会有一次 markInvalid —— 那意味着任何人都能把
      // 别人的剧集置成 INVALID
      expect(update).not.toHaveBeenCalled();
    });

    it('状态违规 → 10415，且**一次 update 都没有**', async () => {
      const { service, update } = makeService({
        episode: episode({
          auditStatus: AuditStatus.APPROVED,
          drama: { auditStatus: AuditStatus.APPROVED },
        }),
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.EPISODE_STATE_NOT_UPLOADABLE,
      );
      expect(update).not.toHaveBeenCalled();
    });

    it('⚠️ complete 也要校验状态（init 查过不算数）', async () => {
      // init 与 complete 之间隔着整个上传时长（token 2 小时有效），
      // 这期间剧可能已提交审核。不在这里再查一次，
      // 「剧进 PENDING 后仍被 complete 置为 READY」就是一条真实路径。
      const { service } = makeService({
        episode: episode({ drama: { auditStatus: AuditStatus.PENDING } }),
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.EPISODE_STATE_NOT_UPLOADABLE,
      );
    });
  });

  describe('⚠️ 校验 12：*.key 必须「删除 + 拒绝」', () => {
    it('先删对象，再抛 10420', async () => {
      const { service, deleteObject } = makeService({
        objects: [
          ...defaultObjects(),
          {
            key: `${PREFIX}3f2a9c1e.key`,
            size: 16,
            lastModified: '2026-09-29T10:00:00Z',
          },
        ],
      });

      const e = await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.KEY_FILE_IN_UPLOAD,
      );

      expect(deleteObject).toHaveBeenCalledTimes(1);
      expect(deleteObject).toHaveBeenCalledWith(`${PREFIX}3f2a9c1e.key`);
      expect(e.data).toEqual({ deleted: ['3f2a9c1e.key'], failed: [] });
    });

    it('大小写混写的 .KEY 也认（否则改个扩展名就绕过了）', async () => {
      const { service, deleteObject } = makeService({
        objects: [
          ...defaultObjects(),
          { key: `${PREFIX}SECRET.KEY`, size: 16, lastModified: '' },
        ],
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.KEY_FILE_IN_UPLOAD,
      );
      expect(deleteObject).toHaveBeenCalledWith(`${PREFIX}SECRET.KEY`);
    });

    it('多个 .key 全删（不能只删第一个）', async () => {
      const { service, deleteObject } = makeService({
        objects: [
          ...defaultObjects(),
          { key: `${PREFIX}a.key`, size: 16, lastModified: '' },
          { key: `${PREFIX}b.key`, size: 16, lastModified: '' },
        ],
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.KEY_FILE_IN_UPLOAD,
      );
      expect(deleteObject).toHaveBeenCalledTimes(2);
    });

    it('⚠️ 删除失败也**必须**抛 10420（不能变成 500）', async () => {
      // 抛 500 的话上传端只看到一个框架错误，不知道是自己的过滤逻辑漏了；
      // 而"重试"是文档写明的恢复路径。删不掉的事实通过 data.failed 传递。
      const { service, deleteObject } = makeService({
        objects: [
          ...defaultObjects(),
          { key: `${PREFIX}a.key`, size: 16, lastModified: '' },
        ],
      });
      deleteObject.mockRejectedValueOnce(new Error('COS 删失败'));

      const e = await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.KEY_FILE_IN_UPLOAD,
      );
      expect(e.data).toEqual({ deleted: [], failed: ['a.key'] });
    });

    it('⚠️ 同名文件在不同子目录时，deleted/failed 用**相对路径**区分', async () => {
      // 用 basename 的话 `a/k.key` 与 `b/k.key` 会让 deleted 和 failed
      // 里出现同一个 `k.key`，客户端无法定位是哪一个没删掉
      const { service, deleteObject } = makeService({
        objects: [
          ...defaultObjects(),
          { key: `${PREFIX}a/k.key`, size: 16, lastModified: '' },
          { key: `${PREFIX}b/k.key`, size: 16, lastModified: '' },
        ],
      });
      deleteObject.mockRejectedValueOnce(new Error('第一个失败'));

      const e = await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.KEY_FILE_IN_UPLOAD,
      );
      expect(e.data).toEqual({ deleted: ['b/k.key'], failed: ['a/k.key'] });
    });

    it('⚠️ 删除失败**不能中断**后续删除（能删的都要删掉）', async () => {
      // 串行 await 时第一个失败就跳出，后面那些根本不会被尝试 ——
      // 泄漏面白白留着
      const { service, deleteObject } = makeService({
        objects: [
          ...defaultObjects(),
          { key: `${PREFIX}a.key`, size: 16, lastModified: '' },
          { key: `${PREFIX}b.key`, size: 16, lastModified: '' },
          { key: `${PREFIX}c.key`, size: 16, lastModified: '' },
        ],
      });
      deleteObject.mockRejectedValueOnce(new Error('第一个就失败'));

      const e = await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.KEY_FILE_IN_UPLOAD,
      );
      expect(deleteObject).toHaveBeenCalledTimes(3);
      expect(e.data).toEqual({ deleted: ['b.key', 'c.key'], failed: ['a.key'] });
    });
  });

  describe('校验 1 / 2：清单结构', () => {
    it('没有 index.m3u8 → 10405', async () => {
      const { service } = makeService({
        objects: [
          { key: `${PREFIX}seg_0000.ts`, size: 1, lastModified: '' },
        ],
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.M3U8_NOT_FOUND,
      );
    });

    it('一个 .ts 都没有 → 10406', async () => {
      const { service } = makeService({
        objects: [{ key: `${PREFIX}index.m3u8`, size: 240, lastModified: '' }],
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.SEGMENTS_MISSING,
      );
    });
  });

  describe('⚠️ H1：子目录里的同名切片**不能**算已上传', () => {
    it('m3u8 引用 seg_0001.ts，而它只在子目录里 → 10406', async () => {
      // listObjects 对前缀是**递归**的，子目录对象也在清单里。
      // 早期实现拿 basename 比，于是 `out/seg_0001.ts` 会让 m3u8 里引用的
      // `seg_0001.ts` 被判成"已上传"—— 而播放器请求的是 `{prefix}seg_0001.ts`，
      // 那个对象并不存在。**产物不完整却被判成完整。**
      const { service } = makeService({
        objects: [
          { key: `${PREFIX}index.m3u8`, size: 240, lastModified: '' },
          { key: `${PREFIX}seg_0000.ts`, size: 1_000, lastModified: '' },
          { key: `${PREFIX}out/seg_0001.ts`, size: 2_000, lastModified: '' },
        ],
      });
      const e = await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.SEGMENTS_MISSING,
      );
      expect(e.data).toEqual({
        mediaStatus: MediaStatus.INVALID,
        missing: ['seg_0001.ts'],
      });
    });

    it('⚠️ 子目录里的 .ts **不计入 videoSize**（也不计入 segmentCount）', async () => {
      const { service, update } = makeService({
        objects: [
          { key: `${PREFIX}index.m3u8`, size: 240, lastModified: '' },
          { key: `${PREFIX}seg_0000.ts`, size: 1_000, lastModified: '' },
          { key: `${PREFIX}seg_0001.ts`, size: 2_000, lastModified: '' },
          { key: `${PREFIX}out/leftover.ts`, size: 999_999, lastModified: '' },
        ],
      });
      const r = await service.completeEpisodeUpload(CREATOR, {
        ...dto,
        key: { keyBase64: KEY_B64, ivHex: IV_BARE },
      });
      expect(r.segmentCount).toBe(2);
      expect(update.mock.calls[0]![0].data['videoSize']).toBe(3000n);
    });

    it('子目录里的 index.m3u8 不算数（必须在前缀根上）', async () => {
      const { service } = makeService({
        objects: [
          { key: `${PREFIX}sub/index.m3u8`, size: 240, lastModified: '' },
          { key: `${PREFIX}seg_0000.ts`, size: 1_000, lastModified: '' },
        ],
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.M3U8_NOT_FOUND,
      );
    });
  });

  describe('⚠️ M4：播放列表大小上限', () => {
    it('index.m3u8 超过上限 → 10407（拒绝把它读进内存）', async () => {
      const { service, getObject } = makeService({
        objects: [
          {
            key: `${PREFIX}index.m3u8`,
            // 从常量派生 —— 写死数字的话，改上限时这条会静默失效
            size: MAX_PLAYLIST_BYTES + 1,
            lastModified: '',
          },
          { key: `${PREFIX}seg_0000.ts`, size: 1_000, lastModified: '' },
        ],
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.M3U8_INVALID,
      );
      // ⚠️ 关键：**根本不该去读它** —— 读了就已经分配了内存
      expect(getObject).not.toHaveBeenCalled();
    });

    it('正好等于上限放行（边界是闭区间）', async () => {
      const { service } = makeService({
        objects: [
          { key: `${PREFIX}index.m3u8`, size: MAX_PLAYLIST_BYTES, lastModified: '' },
          { key: `${PREFIX}seg_0000.ts`, size: 1_000, lastModified: '' },
          { key: `${PREFIX}seg_0001.ts`, size: 1_000, lastModified: '' },
        ],
      });
      await expect(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: KEY_B64, ivHex: IV_BARE },
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('⚠️ M-1：读播放列表必须是**有界**的', () => {
    it('读取时带上 maxBytes（走 HTTP Range，不靠"先看 Size"）', async () => {
      const { service, getObject } = makeService();
      await service.completeEpisodeUpload(CREATOR, {
        ...dto,
        key: { keyBase64: KEY_B64, ivHex: IV_BARE },
      });
      expect(getObject).toHaveBeenCalledWith(`${PREFIX}index.m3u8`, {
        maxBytes: MAX_PLAYLIST_BYTES,
      });
    });

    it('⚠️ 对象实际比声明的 Size 大 → 10407（竞态兜底）', async () => {
      // 模拟 list 与 get 之间对象被覆盖：清单里 Size 很小，读回来却超限。
      // 只靠校验 1b 的话这次读取会把超大对象整个读进内存 → OOM。
      //
      // ⚠️ **填充必须是「合法但超长」的内容，不能是垃圾字节。**
      //    最初这条件用的是 `Buffer.alloc(…, '#')`，于是把长度兜底那行
      //    变异掉（`if (false)`）它**依然会红** —— 因为垃圾内容本来就会在
      //    首行断言处报同一个 10407。那样测的是"垃圾被拒"，不是"超长被拒"。
      //    现在填的是**一份合法播放列表 + 大量空行**（空行会被逐行 trim 掉，
      //    不影响解析），于是**只有**长度兜底能拒它。
      const { service, getObject } = makeService();
      const valid = Buffer.from(encryptedPlaylist(), 'utf8');
      const padded = Buffer.alloc(MAX_PLAYLIST_BYTES + 1, 0x0a); // 全是换行
      valid.copy(padded);
      getObject.mockResolvedValueOnce(padded);
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: KEY_B64, ivHex: IV_BARE },
        }),
        EC.M3U8_INVALID,
      );
    });

    it('正好等于上限 → 放行（边界是闭区间）', async () => {
      const { service, getObject } = makeService();
      // 合法播放列表打头，其余填空格（空格行会被逐行 trim 成空行）
      const body = Buffer.alloc(MAX_PLAYLIST_BYTES, 0x20);
      Buffer.from(encryptedPlaylist(), 'utf8').copy(body);
      getObject.mockResolvedValueOnce(body);
      await expect(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: KEY_B64, ivHex: IV_BARE },
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('⚠️ L4：token 的 prefix 必须指向这一集（0c）', () => {
    it('prefix 指向另一集 → 10404', async () => {
      const { service } = makeService({
        payload: {
          type: 'upload',
          // eid 是 88，prefix 却指向 77
          eid: EPISODE_ID,
          prefix: `hls/${DRAMA_ID}/77/1790000000000-a1b2c3/`,
          uid: CREATOR_ID,
        },
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.UPLOAD_SESSION_INVALID,
      );
    });

    it('prefix 指向另一部剧 → 10404', async () => {
      const { service } = makeService({
        payload: {
          type: 'upload',
          eid: EPISODE_ID,
          prefix: `hls/999/${EPISODE_ID}/1790000000000-a1b2c3/`,
          uid: CREATOR_ID,
        },
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.UPLOAD_SESSION_INVALID,
      );
    });

    it('⚠️ 这道校验发生在**任何写操作之前**', async () => {
      const { service, update, listObjects } = makeService({
        payload: {
          type: 'upload',
          eid: EPISODE_ID,
          prefix: `hls/${DRAMA_ID}/77/1790000000000-a1b2c3/`,
          uid: CREATOR_ID,
        },
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.UPLOAD_SESSION_INVALID,
      );
      expect(update).not.toHaveBeenCalled();
      expect(listObjects).not.toHaveBeenCalled();
    });
  });

  describe('校验 4：缺切片', () => {
    it('返回**缺了哪几个**，客户端据此补传', async () => {
      const { service } = makeService({
        objects: [
          { key: `${PREFIX}index.m3u8`, size: 240, lastModified: '' },
          { key: `${PREFIX}seg_0000.ts`, size: 1_000, lastModified: '' },
        ],
      });
      const e = await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.SEGMENTS_MISSING,
      );
      expect(e.data).toEqual({
        mediaStatus: MediaStatus.INVALID,
        missing: ['seg_0001.ts'],
      });
      expect(e.message).toContain('1');
    });
  });

  describe('校验 3/5/6/7/8：内容（由 parseM3u8 抛出，这里确认码能透传）', () => {
    it('播放列表非法 → 10407', async () => {
      const { service } = makeService({ playlist: 'not a playlist\n' });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.M3U8_INVALID,
      );
    });

    it('切片写成绝对路径 → 10410', async () => {
      const { service } = makeService({
        playlist: plainPlaylist().replace('seg_0000.ts', 'out/seg_0000.ts'),
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.M3U8_SEGMENT_PATH_NOT_RELATIVE,
      );
    });
  });

  describe('⚠️ 校验 9：加密一致性（四种组合）', () => {
    it('m3u8 有 KEY + 带 key → 通过', async () => {
      const { service } = makeService();
      const r = await service.completeEpisodeUpload(CREATOR, {
        ...dto,
        key: { keyBase64: KEY_B64, ivHex: IV_BARE },
      });
      expect(r.mediaStatus).toBe(MediaStatus.READY);
    });

    it('m3u8 有 KEY + 不带 key → 10416', async () => {
      const { service } = makeService();
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.KEY_MATERIAL_REQUIRED,
      );
    });

    it('⚠️ `key` 对象在、但 `keyBase64` **缺失** → 也是 10416（不是 10001）', async () => {
      // ⚠️ 这是上一轮修复漏掉的那个输入：只去掉 `@MinLength(1)` 只能修好
      //    空串，而真实的失败形态是**字段整段缺失**（上传端取密钥失败时
      //    漏掉字段）。DTO 必须 `@IsOptional()`，服务端按"没提供密钥材料"判。
      const { service } = makeService();
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { ivHex: IV_BARE },
        }),
        EC.KEY_MATERIAL_REQUIRED,
      );
    });

    it('⚠️ `key: {}`（空对象）→ 也是 10416', async () => {
      const { service } = makeService();
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, { ...dto, key: {} }),
        EC.KEY_MATERIAL_REQUIRED,
      );
    });

    it('⚠️ `keyBase64` 是空串 → 也是 10416', async () => {
      const { service } = makeService();
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: '', ivHex: IV_BARE },
        }),
        EC.KEY_MATERIAL_REQUIRED,
      );
    });

    it('未加密产物 + `key: {}` → 放行（没有密钥材料，不算提交了密钥）', async () => {
      const { service } = makeService({ playlist: plainPlaylist() });
      await expect(
        service.completeEpisodeUpload(CREATOR, { ...dto, key: {} }),
      ).resolves.toBeDefined();
    });

    it('m3u8 无 KEY + 带 key → 10417', async () => {
      const { service } = makeService({ playlist: plainPlaylist() });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: KEY_B64, ivHex: IV_BARE },
        }),
        EC.KEY_MATERIAL_UNEXPECTED,
      );
    });

    it('m3u8 无 KEY + 不带 key → 通过（不加密是允许的）', async () => {
      const { service } = makeService({ playlist: plainPlaylist() });
      const r = await service.completeEpisodeUpload(CREATOR, dto);
      expect(r.mediaStatus).toBe(MediaStatus.READY);
    });
  });

  describe('校验 10：URI 必须是占位符', () => {
    it('绝对地址 → 10418，且文案里带上实际值', async () => {
      const { service } = makeService({
        playlist: encryptedPlaylist({
          key: '#EXT-X-KEY:METHOD=AES-128,URI="https://old-cdn.example.com/k.key",IV=0x' + IV_BARE,
        }),
      });
      const e = await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: KEY_B64, ivHex: IV_BARE },
        }),
        EC.KEY_URI_NOT_PLACEHOLDER,
      );
      expect(e.message).toContain('old-cdn.example.com');
    });

    it('URI 缺失 → 也是 10418（不是 10419）', async () => {
      const { service } = makeService({
        playlist: encryptedPlaylist({
          key: `#EXT-X-KEY:METHOD=AES-128,IV=0x${IV_BARE}`,
        }),
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: KEY_B64, ivHex: IV_BARE },
        }),
        EC.KEY_URI_NOT_PLACEHOLDER,
      );
    });
  });

  describe('校验 11：IV 一致', () => {
    it('带 0x 的 m3u8 IV 与裸 hex 的 ivHex → 一致（归一化生效）', async () => {
      const { service } = makeService();
      // 默认产物就是 0x… 对 裸 hex，这里显式确认它真的过了
      await expect(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: KEY_B64, ivHex: IV_BARE },
        }),
      ).resolves.toBeDefined();
    });

    it('只差一个字符 → 10419', async () => {
      const { service } = makeService();
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: KEY_B64, ivHex: 'a485cc88cd0517dfd7181cb9ac6de2a6' },
        }),
        EC.KEY_IV_MISMATCH,
      );
    });

    it('⚠️ `ivHex` 缺失 → 10419（不是崩成 500）', async () => {
      const { service } = makeService();
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: KEY_B64 },
        }),
        EC.KEY_IV_MISMATCH,
      );
    });

    it('m3u8 缺 IV → 10419', async () => {
      const { service } = makeService({
        playlist: encryptedPlaylist({
          key: `#EXT-X-KEY:METHOD=AES-128,URI="${KEY_URI_PLACEHOLDER}"`,
        }),
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: KEY_B64, ivHex: IV_BARE },
        }),
        EC.KEY_IV_MISMATCH,
      );
    });
  });

  describe('校验 13：密钥材料本身', () => {
    it('base64 非法 → 10421', async () => {
      const { service } = makeService();
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: '@@@@', ivHex: IV_BARE },
        }),
        EC.KEY_MATERIAL_INVALID,
      );
    });

    it('解码后不是 16 字节 → 10421', async () => {
      const { service } = makeService();
      const short = Buffer.from('12345678').toString('base64');
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, {
          ...dto,
          key: { keyBase64: short, ivHex: IV_BARE },
        }),
        EC.KEY_MATERIAL_INVALID,
      );
    });
  });

  describe('成功写入', () => {
    it('⚠️ 四个字段在**同一条 update** 里（不会留下 READY 但没密钥的中间态）', async () => {
      const { service, update } = makeService();
      await service.completeEpisodeUpload(CREATOR, {
        ...dto,
        key: { keyBase64: KEY_B64, ivHex: IV_BARE },
      });

      expect(update).toHaveBeenCalledTimes(1);
      const call = update.mock.calls[0]![0];
      expect(call.where).toEqual({ id: EPISODE_ID });
      expect(Object.keys(call.data).sort()).toEqual(
        [
          'durationMs',
          'hlsKey',
          'mediaStatus',
          'segmentCount',
          'videoSize',
          'videoUrl',
        ].sort(),
      );
      expect(call.data['mediaStatus']).toBe(MediaStatus.READY);
      expect(call.data['videoUrl']).toBe(`${PREFIX}index.m3u8`);
      expect(call.data['segmentCount']).toBe(2);
      expect(call.data['durationMs']).toBe(12_000);
    });

    it('⚠️ videoSize 只累加 .ts，不含 m3u8', async () => {
      const { service, update } = makeService();
      await service.completeEpisodeUpload(CREATOR, {
        ...dto,
        key: { keyBase64: KEY_B64, ivHex: IV_BARE },
      });
      // 1000 + 2000，不含 index.m3u8 的 240
      expect(update.mock.calls[0]![0].data['videoSize']).toBe(3000n);
    });

    it('⚠️ 未加密时 hlsKey 落 `null`（不是 undefined、不是空 buffer）', async () => {
      const { service, update } = makeService({ playlist: plainPlaylist() });
      await service.completeEpisodeUpload(CREATOR, dto);
      const data = update.mock.calls[0]![0].data;
      expect('hlsKey' in data).toBe(true);
      expect(data['hlsKey']).toBeNull();
    });

    it('⚠️ 加密时落的是 16 字节二进制，不是 base64 字符串', async () => {
      const { service, update } = makeService();
      await service.completeEpisodeUpload(CREATOR, {
        ...dto,
        key: { keyBase64: KEY_B64, ivHex: IV_BARE },
      });
      const key = update.mock.calls[0]![0].data['hlsKey'] as Uint8Array;
      expect(key).toBeInstanceOf(Uint8Array);
      expect(key.length).toBe(16);
      expect(Buffer.from(key).toString()).toBe('0123456789abcdef');
    });
  });

  describe('⚠️ 校验失败时 markInvalid 只改状态', () => {
    it('不动 videoUrl / hlsKey（传错一次不该把能播的也弄没）', async () => {
      const { service, update } = makeService({
        episode: episode({
          videoUrl: 'hls/12/88/OLD/index.m3u8',
          hlsKey: new Uint8Array(16),
          mediaStatus: MediaStatus.READY,
        }),
        playlist: 'garbage\n',
      });

      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.M3U8_INVALID,
      );

      expect(update).toHaveBeenCalledTimes(1);
      const call = update.mock.calls[0]![0];
      expect(call.data).toEqual({ mediaStatus: MediaStatus.INVALID });
      expect(call.data).not.toHaveProperty('videoUrl');
      expect(call.data).not.toHaveProperty('hlsKey');
    });

    it('⚠️ 解析类失败（10407）也置 INVALID —— 与 10406 保持一致', async () => {
      // 这条是回归测试：最初的实现只在「校验 1/2/4/12」的 throw 前手写了
      // markInvalid，而 3/5/6/7/8 是 parseM3u8 抛的，**漏在外面**。
      // 结果是同样坏的产物，10406 把集置成 INVALID、10407 却留在 PENDING，
      // 客户端会照状态显示两套文案。
      const { service, update } = makeService({ playlist: 'garbage\n' });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.M3U8_INVALID,
      );
      expect(update).toHaveBeenCalledWith({
        where: { id: EPISODE_ID },
        data: { mediaStatus: MediaStatus.INVALID },
      });
    });

    it('加密类失败（10416）也置 INVALID', async () => {
      const { service, update } = makeService();
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.KEY_MATERIAL_REQUIRED,
      );
      expect(update).toHaveBeenCalledTimes(1);
      expect(update.mock.calls[0]![0].data).toEqual({
        mediaStatus: MediaStatus.INVALID,
      });
    });

    it('⚠️ 非业务失败（COS 挂了）**不**置 INVALID', async () => {
      // 运维故障不是产物问题。置成 INVALID 会让创作者以为要重传，
      // 而实际上他们什么都做错了 —— 等 COS 恢复即可
      const { service, listObjects, update } = makeService();
      listObjects.mockRejectedValueOnce(new Error('COS 连接超时'));
      await expect(
        service.completeEpisodeUpload(CREATOR, dto),
      ).rejects.toThrow('COS 连接超时');
      expect(update).not.toHaveBeenCalled();
    });

    it('⚠️ markInvalid 自身失败不能掩盖原始错误', async () => {
      const { service, update } = makeService({ playlist: 'garbage\n' });
      update.mockRejectedValueOnce(new Error('DB 挂了'));
      // 客户端应当收到 10407，而不是一个 500
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.M3U8_INVALID,
      );
    });

    it('校验 12（.key 泄漏）也会置 INVALID', async () => {
      const { service, update } = makeService({
        objects: [
          ...defaultObjects(),
          { key: `${PREFIX}a.key`, size: 16, lastModified: '' },
        ],
      });
      await expectBiz(
        service.completeEpisodeUpload(CREATOR, dto),
        EC.KEY_FILE_IN_UPLOAD,
      );
      expect(update).toHaveBeenCalledWith({
        where: { id: EPISODE_ID },
        data: { mediaStatus: MediaStatus.INVALID },
      });
    });
  });
});

// ────────────────────────── status ──────────────────────────

describe('episodeMediaStatus', () => {
  it('⚠️ hlsKey 转成 base64（不是 Uint8Array 的默认 toString）', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const { service } = makeService({ episode: episode({ hlsKey: bytes }) });

    const r = await service.episodeMediaStatus(CREATOR, EPISODE_ID);

    // `[...bytes].toString()` 会得到 "1,2,3,…"，客户端按 base64 解会失败
    expect(r.hlsKey).toBe(Buffer.from(bytes).toString('base64'));
    expect(r.hlsKey).not.toContain(',');
  });

  it('未加密 → hlsKey 为 null', async () => {
    const { service } = makeService();
    const r = await service.episodeMediaStatus(CREATOR, EPISODE_ID);
    expect(r.hlsKey).toBeNull();
  });

  it('videoSize 的 BigInt 转成 number（JSON 序列化不了 BigInt）', async () => {
    const { service } = makeService({
      episode: episode({ videoSize: 15_728_640n }),
    });
    const r = await service.episodeMediaStatus(CREATOR, EPISODE_ID);
    expect(r.videoSize).toBe(15_728_640);
    expect(typeof r.videoSize).toBe('number');
  });

  it('videoSize 为 null 时给 0（不是 null，客户端直接参与运算）', async () => {
    const { service } = makeService();
    const r = await service.episodeMediaStatus(CREATOR, EPISODE_ID);
    expect(r.videoSize).toBe(0);
  });

  it('不是自己的剧 → 10408', async () => {
    const { service } = makeService({ episode: null });
    await expectBiz(
      service.episodeMediaStatus(CREATOR, EPISODE_ID),
      EC.EPISODE_NOT_FOUND_OR_FORBIDDEN,
    );
  });
});

// ────────────────────────── 通用凭证 ──────────────────────────

// ────────────────────────── sign ──────────────────────────

/**
 * ⚠️ **这一组的头号目标是 `*.key` 红线**（§3.4.1）。
 *
 * 切片目录里的 `<videoId>.key` 是 16 字节裸密钥，传上去等于把内容白送。
 * 早先唯一的防线是「上传端自己过滤」——**一条自觉**；改成服务端签 URL 之后
 * 服务端能拒绝签名，这是新增的那道闸。
 *
 * ⚠️ **必须有单测，不能只靠 e2e**：e2e 要连库、在没配 COS 的机器上还会走
 * 另一条分支。把文件名校验整段删掉时，单测这里必须**立刻变红**
 * （变异实验验证过）。
 */
describe('⚠️ signEpisodeFiles：文件清单与 *.key 红线', () => {
  const files = (names: string[]) =>
    names.map((name) => ({ name, size: 100 }));

  it('⚠️ 清单里有 .key → 10420', async () => {
    const { service } = makeService();
    await expectBiz(
      service.signEpisodeFiles(CREATOR, {
        uploadToken: 't',
        files: files(['seg_0000.ts', '1790000000000.key']),
      }),
      EC.KEY_FILE_IN_UPLOAD,
    );
  });

  it('⚠️ `.KEY` 大写也拦（比较前必须归一化）', async () => {
    const { service } = makeService();
    await expectBiz(
      service.signEpisodeFiles(CREATOR, {
        uploadToken: 't',
        files: files(['a.KEY']),
      }),
      EC.KEY_FILE_IN_UPLOAD,
    );
  });

  it('⚠️ **整体拒绝**：有一个 .key 时，合法文件也拿不到 URL', async () => {
    const { service, getSignedPutUrl } = makeService();
    await expectBiz(
      service.signEpisodeFiles(CREATOR, {
        uploadToken: 't',
        files: files(['seg_0000.ts', 'seg_0001.ts', 'k.key']),
      }),
      EC.KEY_FILE_IN_UPLOAD,
    );
    // 部分签发会让客户端拿到「看起来成功、实际少文件」的清单 ——
    // 正是本模块要消灭的那类静默错
    expect(getSignedPutUrl).not.toHaveBeenCalled();
  });

  it('⚠️ 路径分隔符与 `..` → 10401（客户端无权决定写到哪）', async () => {
    const { service } = makeService();
    for (const name of ['../evil.ts', 'sub/seg.ts', 'a\\b.ts', '..\\x.ts']) {
      await expectBiz(
        service.signEpisodeFiles(CREATOR, {
          uploadToken: 't',
          files: files([name]),
        }),
        EC.UNSUPPORTED_FILE_TYPE,
      );
    }
  });

  it('后缀白名单之外 → 10401', async () => {
    const { service } = makeService();
    for (const name of ['movie.mp4', 'seg_0000', 'index.html']) {
      await expectBiz(
        service.signEpisodeFiles(CREATOR, {
          uploadToken: 't',
          files: files([name]),
        }),
        EC.UNSUPPORTED_FILE_TYPE,
      );
    }
  });

  it('合法清单 → 逐文件签发，key 是 **token 里的前缀 + 文件名**', async () => {
    const { service, getSignedPutUrl } = makeService();
    const r = await service.signEpisodeFiles(CREATOR, {
      uploadToken: 't',
      files: files(['index.m3u8', 'seg_0000.ts']),
    });

    expect(r.files).toHaveLength(2);
    expect(getSignedPutUrl).toHaveBeenNthCalledWith(1, `${PREFIX}index.m3u8`, expect.any(Number));
    expect(getSignedPutUrl).toHaveBeenNthCalledWith(2, `${PREFIX}seg_0000.ts`, expect.any(Number));
    expect(r.files[0]!.name).toBe('index.m3u8');
    expect(typeof r.expiresAt).toBe('number');
  });

  it('⚠️ 别人的 token（uid 不匹配）→ 10404，且不签任何 URL', async () => {
    const { service, getSignedPutUrl } = makeService({
      payload: { type: 'upload', eid: EPISODE_ID, prefix: PREFIX, uid: CREATOR_ID + 1 },
    });
    await expectBiz(
      service.signEpisodeFiles(CREATOR, { uploadToken: 't', files: files(['a.ts']) }),
      EC.UPLOAD_SESSION_INVALID,
    );
    expect(getSignedPutUrl).not.toHaveBeenCalled();
  });

  it('一次性签发超过上限 → 10401（防一次签上万条）', async () => {
    const { service } = makeService();
    const many = Array.from({ length: 501 }, (_, i) => `seg_${i}.ts`);
    await expectBiz(
      service.signEpisodeFiles(CREATOR, { uploadToken: 't', files: files(many) }),
      EC.UNSUPPORTED_FILE_TYPE,
    );
  });
});

describe('signAdminScene / signUserScene', () => {
  const dto = { scene: 'drama_cover', contentType: 'image/jpeg', size: 1024 };

  it('签发限定到调用者目录的预签名 PUT URL', async () => {
    const { service, getSignedPutUrl } = makeService();
    const r = await service.signAdminScene(CREATOR, dto);

    // ⚠️ 对象名**由服务端定**（`{uuid}.jpg`），客户端无权决定桶里的名字
    expect(r.key).toMatch(new RegExp(`^cover/${CREATOR_ID}/[0-9a-f-]{36}\\.jpg$`));
    expect(getSignedPutUrl).toHaveBeenCalledWith(r.key, expect.any(Number));
    expect(r.url).toContain(r.key);
    expect(r.publicUrl).toBeNull();
  });

  it('⚠️ 扩展名取自**申报的 contentType**，不是文件名', async () => {
    const { service } = makeService();
    const png = await service.signAdminScene(CREATOR, {
      ...dto,
      contentType: 'image/png',
    });
    expect(png.key.endsWith('.png')).toBe(true);
  });

  it('⚠️ 两次签发得到**不同**的 key（不能互相覆盖）', async () => {
    const { service } = makeService();
    const a = await service.signAdminScene(CREATOR, dto);
    const b = await service.signAdminScene(CREATOR, dto);
    expect(a.key).not.toBe(b.key);
  });

  it('⚠️ 前缀以 / 结尾（否则 cover/42 与 cover/420 会撞成一个前缀）', async () => {
    const { service } = makeService();
    const r = await service.signAdminScene(CREATOR, dto);
    expect(r.key.startsWith(`cover/${CREATOR_ID}/`)).toBe(true);
  });

  it('ADMIN 要封面凭证 → 10403', async () => {
    const { service } = makeService();
    await expectBiz(
      service.signAdminScene({ id: 7, role: AdminRole.ADMIN } as never, dto),
      EC.UPLOAD_SCENE_FORBIDDEN,
    );
  });

  it('C 端用户可签反馈图', async () => {
    const { service, getSignedPutUrl } = makeService();
    const r = await service.signUserScene({ id: 99 } as never, {
      scene: 'feedback_image',
      contentType: 'image/png',
      size: 1,
    });
    expect(r.key).toMatch(/^feedback\/99\/[0-9a-f-]{36}\.png$/);
    expect(getSignedPutUrl).toHaveBeenCalledWith(r.key, expect.any(Number));
  });

  it('⚠️ user 为 null → 20003（不能拿 null.id 拼出 feedback/null/）', async () => {
    const { service } = makeService();
    await expectBiz(service.signUserScene(null, dto), EC.UNAUTHORIZED);
  });

  it('B 端角色拿 C 端场景 → 10403', async () => {
    const { service } = makeService();
    await expectBiz(
      service.signAdminScene(CREATOR, { ...dto, scene: 'feedback_image' }),
      EC.UPLOAD_SCENE_FORBIDDEN,
    );
  });
});
