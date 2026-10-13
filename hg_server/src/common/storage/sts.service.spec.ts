import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';

/**
 * `StsService` 单测。
 *
 * ⚠️ **这里钉的是「策略串长什么样」** —— 它是一段字符串，拼错了不会编译报错、
 * 也不会在签发时失败：`resource` 少一个 `*`、`uid/{appId}` 位置写错，
 * 结果都是**客户端拿到凭证后每个请求都 403**，而服务端看起来一切正常。
 * 这类错误只能在签发前把入参抓下来比对。
 */

const getCredential = vi.fn();
/** 最后一次调用 `getCredential` 时传进去的 options */
let lastOptions: Record<string, unknown> | undefined;

vi.mock('qcloud-cos-sts', () => ({
  default: {
    getCredential: (opts: Record<string, unknown>) => {
      lastOptions = opts;
      return getCredential(opts);
    },
  },
}));

const { StsService, readStsConfig } = await import('./sts.service.js');

/** 一个只用到 region/bucket/appId/configured 的假 CosService */
function fakeCos(over: Partial<Record<string, unknown>> = {}) {
  return {
    region: 'ap-guangzhou',
    bucket: 'hongguo-1300000000',
    appId: '1300000000',
    configured: true,
    ...over,
  } as never;
}

const OK_CREDENTIAL = {
  startTime: 1790000000,
  expiredTime: 1790001800,
  credentials: {
    tmpSecretId: 'tmp-id',
    tmpSecretKey: 'tmp-key',
    sessionToken: 'session-token',
  },
  requestId: 'req-1',
};

function setStsEnv(on = true): void {
  if (on) {
    process.env['STS_SECRET_ID'] = 'sts-id';
    process.env['STS_SECRET_KEY'] = 'sts-key';
  } else {
    delete process.env['STS_SECRET_ID'];
    delete process.env['STS_SECRET_KEY'];
  }
  // ⚠️ COS_* 由各用例按需设置，这里统一清掉避免相互污染
  delete process.env['COS_SECRET_ID'];
  delete process.env['COS_SECRET_KEY'];
}

beforeEach(() => {
  getCredential.mockReset();
  getCredential.mockResolvedValue(OK_CREDENTIAL);
  lastOptions = undefined;
  setStsEnv();
});

afterEach(() => {
  setStsEnv(false);
  delete process.env['COS_SECRET_ID'];
  delete process.env['COS_SECRET_KEY'];
  delete process.env['COS_REGION'];
  delete process.env['COS_BUCKET'];
  delete process.env['COS_APP_ID'];
});

/** 从抓到的 options 里取 policy 的第一条 statement */
function statement(): {
  effect: string;
  action: string[];
  resource: string[];
  condition?: Record<string, Record<string, unknown>>;
} {
  const policy = lastOptions!['policy'] as {
    version: string;
    statement: Array<{
      effect: string;
      action: string[];
      resource: string[];
      condition?: Record<string, Record<string, unknown>>;
    }>;
  };
  return policy.statement[0]!;
}

/**
 * 本文件各用例自用的**输入夹具**：切片产物的后缀白名单。
 *
 * ⚠️ 它与生产值没有编译期联系（生产侧 `PLAYLIST_NAME` 未导出）；init 真实
 * 传的那一份由 `upload.service.spec.ts` 的精确 `toEqual` 钉住。
 */
const HLS_SUFFIXES = ['.ts', 'index.m3u8'] as const;

describe('StsService.signUpload', () => {
  describe('⚠️ policy 的形状（拼错了只会表现为客户端 403）', () => {
    it('resource 的格式：qcs::cos:{region}:uid/{appId}:{bucket}/{prefix}*{后缀}', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({
        prefix: 'hls/12/88/179-a1b2c3/',
        suffixes: HLS_SUFFIXES,
      });

      // ⚠️ **不是 `{prefix}*`** —— 白名单形态，密钥类文件根本写不进去（见下）
      expect(statement().resource).toEqual([
        'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/hls/12/88/179-a1b2c3/*.ts',
        'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/hls/12/88/179-a1b2c3/*index.m3u8',
      ]);
    });

    /**
     * ⚠️ **这条是「服务端拒绝密钥文件」那道闸的落点**（§3.4.1）。
     * 收窄成白名单形态之后，`.key` / `.manifest.json` 是**根本写不进去**，
     * 不依赖 `complete` 事后清理 —— 而那条清理的作用域（当前版本目录）
     * 比凭证的可写范围（整集）窄，传进别的版本目录就永远查不到。
     */
    it('❗资源是白名单形态：只放行调用方给的后缀（切片刻意只有 .ts 与 index.m3u8）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'hls/12/88/', suffixes: HLS_SUFFIXES });

      const [ts, m3u8] = statement().resource;
      expect(ts!.endsWith('hls/12/88/*.ts')).toBe(true);
      expect(m3u8!.endsWith('hls/12/88/*index.m3u8')).toBe(true);
      // ⚠️ 绝不能退化成裸 `{prefix}*` —— 那会连 `.key` 一起放行
      expect(statement().resource).not.toContain(
        'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/hls/12/88/*',
      );
    });

    /**
     * ⚠️ **回归用例：白名单按调用方给，图片场景是 `.jpg/.png/.webp`。**
     *
     * 白名单曾**写死**成 `.ts` + `index.m3u8`，于是图片场景
     * （`drama_cover` / `feedback_image`）签出来的凭证写图片必 403；
     * 而当时的断言 `toContain('cover/42/*')` 是子串匹配，恰好被
     * `cover/42/*.ts` 满足，bug 从单测眼皮底下溜了过去。这里断言
     * **精确的**模式列表 —— 写死任何一组都会让它变红。
     */
    it('⚠️ 图片场景：后缀照单展开，别写死成切片白名单', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({
        prefix: 'cover/42/',
        suffixes: ['.jpg', '.png', '.webp'],
      });

      expect(statement().resource).toEqual([
        'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/cover/42/*.jpg',
        'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/cover/42/*.png',
        'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/cover/42/*.webp',
      ]);
    });

    it('⚠️ 动作**只有** `PutObject`（三个 Multipart 是刻意删掉的）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });

      expect(statement().action).toEqual(['cos:PutObject']);
      expect(statement().effect).toBe('allow');
    });

    /**
     * ⚠️ **分片会打开三条口子**，所以三个 `Multipart*` 必须不在白名单里。
     * 删掉它们的理由见 `ALLOWED_ACTIONS` 的注释；这里钉住「不许加回来」。
     */
    it('⚠️ **不含**任何 Multipart / Copy 动作', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });

      for (const forbidden of [
        'cos:InitiateMultipartUpload',
        'cos:UploadPart',
        'cos:CompleteMultipartUpload',
        'cos:AbortMultipartUpload',
        'cos:UploadPartCopy',
      ]) {
        expect(statement().action, forbidden).not.toContain(forbidden);
      }
    });

    it('⚠️ **不含** GetObject / DeleteObject / ListBucket', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });

      const actions = statement().action;
      for (const forbidden of [
        'cos:GetObject',
        'cos:DeleteObject',
        'cos:ListBucket',
        'cos:GetBucket',
      ]) {
        expect(actions, forbidden).not.toContain(forbidden);
      }
    });

    it('policy 版本是 2.0', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });
      expect((lastOptions!['policy'] as { version: string }).version).toBe('2.0');
    });

    it('durationSeconds 是 1800（与文档 6.2 的 30 分钟一致）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });
      expect(lastOptions!['durationSeconds']).toBe(1800);
    });
  });

  /**
   * ⚠️ **这一组是 policy 相对预签名 URL 的核心优势所在**（也是当初「换成预签名」
   * 那次改动丢掉的东西）。预签名 URL 的签名只覆盖「方法 + key + 有效期」，
   * **表达不了任何条件**；policy 能。
   *
   * 三条条件各自堵一个真实的口子，缺哪条都能被利用 —— 所以每条都要能被
   * 变异实验证伪（把对应那行删掉，这里必须变红）。
   */
  /**
   * ⚠️ 白名单条目是**原样**拼进 policy 的（`{base}*{条目}`），「给错」必须在
   * 这里响亮失败：空串会退化成裸 `{base}*`（正是收窄掉的那个洞，密钥类文件
   * 又能写进来），含通配/斜杠会拼出谁都匹配不上的策略（该场景全 403）。
   * 两者的表现都是「客户端出错、服务端看似正常」，与本次修掉的故障同形 ——
   * 必填只兜住「漏给」，兜不住「给错」，所以条目要逐项校验。
   */
  describe('⚠️ 后缀白名单的条目校验', () => {
    it.each(['', '*', 'a/b', 'sub/'])(
      '非法条目 %j → 抛错，且不调 SDK',
      async (bad) => {
        const svc = new StsService(fakeCos());
        const e = await svc
          .signUpload({ prefix: 'p/', suffixes: [bad] })
          .then(
            () => null,
            (err: unknown) => err,
          );
        expect(e).toBeInstanceOf(Error);
        // 调用方编码错误 → 500，不是业务码
        expect(e).not.toBeInstanceOf(BizException);
        expect(getCredential).not.toHaveBeenCalled();
      },
    );

    it('空数组 → 抛错（签一张什么都写不进去的凭证一定是编码错误）', async () => {
      const svc = new StsService(fakeCos());
      await expect(
        svc.signUpload({ prefix: 'p/', suffixes: [] }),
      ).rejects.toThrow(/后缀白名单/);
    });

    it('空前缀 → 抛错（会拼出全拒的策略，同样是静默 403 一类）', async () => {
      const svc = new StsService(fakeCos());
      await expect(
        svc.signUpload({ prefix: '', suffixes: HLS_SUFFIXES }),
      ).rejects.toThrow(/不能为空/);
      expect(getCredential).not.toHaveBeenCalled();
    });

    it('合法条目照旧：`.ts` / `index.m3u8` / `.jpg` 都不含通配与斜杠', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({
        prefix: 'p/',
        suffixes: ['.ts', 'index.m3u8', '.jpg'],
      });
      expect(statement().resource).toHaveLength(3);
    });
  });

  describe('⚠️ policy 的条件（预签名 URL 表达不了的那部分）', () => {
    it('⚠️ 硬限单个对象大小（客户端申报的 size 拦不住）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });

      const limit = statement().condition?.['numeric_less_than_equal']?.[
        'cos:content-length'
      ];
      expect(typeof limit).toBe('number');
      // 单片约 2.5MB、m3u8 上限 2MB —— 上限必须显著大于它们，
      // 否则正常上传会被 COS 拒（表现为「传大文件必失败」）
      expect(limit as number).toBeGreaterThanOrEqual(8 * 1024 * 1024);
      expect(limit as number).toBeLessThanOrEqual(1024 * 1024 * 1024);
    });

    it('⚠️ 把对象 ACL 钉成 private（否则可改成公有读、且吊销不掉）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });

      // ⚠️ **必须是 `string_equal_if_exist`。** 用 `string_equal` 会让
      //    每一次正常上传都 403 —— 它要求客户端**必须带**这个头，
      //    而 cos-js-sdk-v5 默认不带。真桶实测确认过。
      expect(
        statement().condition?.['string_equal_if_exist']?.['cos:x-cos-acl'],
      ).toBe('private');
      // 反向断言：**不能**出现在 `string_equal` 里（那是会堵死上传的写法）
      expect(statement().condition?.['string_equal']).toBeUndefined();
    });

    it('⚠️ 禁止授予他人权限（五个 grant-* 必须为空）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });

      const ifExist = statement().condition?.['string_equal_if_exist'] ?? {};
      for (const h of [
        'cos:x-cos-grant-full-control',
        'cos:x-cos-grant-read',
        'cos:x-cos-grant-write',
        'cos:x-cos-grant-read-acp',
        'cos:x-cos-grant-write-acp',
      ]) {
        // 语义是「**如果**带了这个头，它必须等于空串」——
        // 也就是「可以不带，带了就必须是空」
        expect(ifExist[h], h).toBe('');
      }
    });

    it('⚠️ 条件挂在**那唯一一条 allow** 上（挂错地方等于没写）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });

      const st = statement();
      expect(st.effect).toBe('allow');
      expect(st.condition).toBeDefined();
    });
  });

  describe('resourcePrefix', () => {
    it('缺省时与 prefix 相同；结尾斜杠缺了会被补上', async () => {
      // ⚠️ 不补斜杠的话 `*` 跨 `/`，`hls/12/88*` 会把另一集 `hls/12/880/…`
      //    一起放行 —— 归属校验在服务端做，凭证却越了界
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'hls/12/88', suffixes: HLS_SUFFIXES });
      expect(statement().resource).toEqual([
        'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/hls/12/88/*.ts',
        'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/hls/12/88/*index.m3u8',
      ]);
    });

    it('⚠️ 给了就以它为准（init 用它把权限放宽到整集）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({
        prefix: 'hls/12/88/179-a1b2c3/',
        resourcePrefix: 'hls/12/88/',
        suffixes: HLS_SUFFIXES,
      });
      // 边界是整集，而不是这一版 —— 否则创作者重传时还得再要一次凭证
      expect(statement().resource[0]).toContain('hls/12/88/*');
      expect(statement().resource[0]).not.toContain('179-a1b2c3');
    });
  });

  describe('返回值', () => {
    it('把 SDK 的 credentials 摊平，并保留 expiredTime', async () => {
      const svc = new StsService(fakeCos());
      const r = await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });
      expect(r).toEqual({
        tmpSecretId: 'tmp-id',
        tmpSecretKey: 'tmp-key',
        sessionToken: 'session-token',
        expiredTime: 1790001800,
      });
    });

    it('不把 requestId / startTime 泄给客户端', async () => {
      const svc = new StsService(fakeCos());
      const r = await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });
      expect(r).not.toHaveProperty('requestId');
      expect(r).not.toHaveProperty('startTime');
    });
  });

  describe('⚠️ 密钥来源', () => {
    it('用 STS_SECRET_ID / STS_SECRET_KEY', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });
      expect(lastOptions!['secretId']).toBe('sts-id');
      expect(lastOptions!['secretKey']).toBe('sts-key');
    });

    it('⚠️ 没配 STS_* 时**回退到 COS_***', async () => {
      setStsEnv(false);
      process.env['COS_SECRET_ID'] = 'cos-id';
      process.env['COS_SECRET_KEY'] = 'cos-key';

      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });

      // 回退是安全的：签发用的密钥只决定「这次签发能不能成功」，
      // 临时凭证的能力**完全由 policy 决定**（见下面「policy 的条件」那组）
      expect(lastOptions!['secretId']).toBe('cos-id');
      expect(lastOptions!['secretKey']).toBe('cos-key');
    });

    it('⚠️ `STS_*` 优先于 `COS_*`（两者都配时用专门的）', async () => {
      process.env['COS_SECRET_ID'] = 'cos-id';
      process.env['COS_SECRET_KEY'] = 'cos-key';

      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });
      expect(lastOptions!['secretId']).toBe('sts-id');
    });

    it('⚠️ 两套都没有 → 10414，且**根本没调 SDK**', async () => {
      setStsEnv(false);
      const svc = new StsService(fakeCos());
      const e = await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES }).then(
        () => null,
        (err: unknown) => err,
      );
      expect(e).toBeInstanceOf(BizException);
      expect((e as BizException).code).toBe(EC.OBJECT_STORAGE_NOT_CONFIGURED);
      expect(getCredential).not.toHaveBeenCalled();
    });

    it('⚠️ 只配了半套（缺 KEY）不回退，也不当作已配置', () => {
      setStsEnv(false);
      process.env['STS_SECRET_ID'] = 'sts-id';
      process.env['COS_SECRET_ID'] = 'cos-id';
      // COS_SECRET_KEY 缺失
      expect(readStsConfig()).toBeNull();
    });

    it('⚠️ 全空格的 STS 密钥也算未配置（trim 过）', async () => {
      process.env['STS_SECRET_ID'] = '   ';
      process.env['STS_SECRET_KEY'] = '   ';
      const svc = new StsService(fakeCos());
      await expect(svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES })).rejects.toBeInstanceOf(
        BizException,
      );
    });
  });

  describe('⚠️ COS 未就绪时提前拦下', () => {
    it('COS 未配置 → 10414，且不调 SDK', async () => {
      const svc = new StsService(fakeCos({ configured: false }));
      const e = await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES }).then(
        () => null,
        (err: unknown) => err,
      );
      expect((e as BizException).code).toBe(EC.OBJECT_STORAGE_NOT_CONFIGURED);
      expect(getCredential).not.toHaveBeenCalled();
    });

    it('⚠️ bucket / region 为空串 → 也拦（否则拼出谁都匹配不上的策略）', async () => {
      // 那种失败在客户端侧（每个请求 403），服务端看起来一切正常，排查成本极高
      for (const bad of [{ bucket: '' }, { region: '' }]) {
        getCredential.mockClear();
        const svc = new StsService(fakeCos(bad));
        await expect(svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES })).rejects.toBeInstanceOf(
          BizException,
        );
        expect(getCredential).not.toHaveBeenCalled();
      }
    });
  });

  describe('SDK 失败', () => {
    it('向上抛（不吞成业务码 —— 那是云 API 故障，不是业务失败）', async () => {
      getCredential.mockRejectedValue(new Error('STS 服务不可用'));
      const svc = new StsService(fakeCos());
      const e = await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES }).then(
        () => null,
        (err: unknown) => err,
      );
      expect(e).toBeInstanceOf(Error);
      expect(e).not.toBeInstanceOf(BizException);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 以下为 **P2-3 追加的 AWS 分支用例**。上面既有用例（COS 的 policy 形状 / 条件 /
// 白名单 / 密钥来源 / 就绪守卫）**一行未改**。
// ─────────────────────────────────────────────────────────────────────────────

const { Logger } = await import('@nestjs/common');

const awsSts = vi.hoisted(() => ({
  send: vi.fn(),
  destroy: vi.fn(),
  instances: 0,
  lastClientConfig: undefined as unknown,
  lastCommand: undefined as unknown,
}));

vi.mock('@aws-sdk/client-sts', () => ({
  STSClient: class {
    constructor(config: unknown) {
      awsSts.instances += 1;
      awsSts.lastClientConfig = config;
    }
    send(command: unknown): unknown {
      awsSts.lastCommand = command;
      return awsSts.send(command);
    }
    destroy(): void {
      awsSts.destroy();
    }
  },
  AssumeRoleCommand: class {
    constructor(readonly input: Record<string, unknown>) {}
  },
  GetCallerIdentityCommand: class {
    constructor(readonly input: Record<string, unknown>) {}
  },
}));

/** `AssumeRole` 的正常返回（`Expiration` 是 `Date`，SDK 的类型如此） */
const AWS_OK_CREDENTIAL = {
  Credentials: {
    AccessKeyId: 'ASIA-TMP-ID',
    SecretAccessKey: 'aws-tmp-key',
    SessionToken: 'aws-session-token',
    Expiration: new Date('2026-10-13T12:00:00Z'),
  },
};
/** 上面那个 `Date` 的 **Unix 秒** —— 与毫秒值不同，用来钉住「不是毫秒」 */
const AWS_EXPIRED_SECONDS = 1791892800;

const AWS_ROLE_ARN = 'arn:aws:iam::123456789012:role/hongguo-upload';

interface AssumeRoleInput {
  RoleArn: string;
  RoleSessionName: string;
  DurationSeconds: number;
  Policy: string;
}

/** 抓到的最后一次 `AssumeRoleCommand` 入参 */
function assumeRoleInput(): AssumeRoleInput {
  return (awsSts.lastCommand as { input: AssumeRoleInput }).input;
}

describe('StsService.signUpload —— AWS 分支（driver=aws-s3）', () => {
  beforeEach(() => {
    awsSts.send.mockReset();
    awsSts.destroy.mockReset();
    awsSts.instances = 0;
    awsSts.lastClientConfig = undefined;
    awsSts.lastCommand = undefined;
    awsSts.send.mockResolvedValue(AWS_OK_CREDENTIAL);
    process.env['AWS_STS_ROLE_ARN'] = AWS_ROLE_ARN;
  });

  afterEach(() => {
    delete process.env['AWS_STS_ROLE_ARN'];
  });

  it('⚠️ driver=aws-s3 → 走 AssumeRole，**根本不碰 qcloud SDK**', async () => {
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));
    await svc.signUpload({ prefix: 'hls/12/88/', suffixes: HLS_SUFFIXES });

    expect(awsSts.send).toHaveBeenCalledTimes(1);
    expect(getCredential).not.toHaveBeenCalled();
    // 客户端按 CosService 的 region 建（Region 是签名的一部分）
    expect(awsSts.lastClientConfig).toEqual({ region: 'ap-guangzhou' });
  });

  it('driver=tencent-cos（显式）→ 仍走 qcloud SDK，不碰 AWS', async () => {
    const svc = new StsService(fakeCos({ driver: 'tencent-cos' }));
    await svc.signUpload({ prefix: 'hls/12/88/', suffixes: HLS_SUFFIXES });

    expect(getCredential).toHaveBeenCalledTimes(1);
    expect(awsSts.send).not.toHaveBeenCalled();
  });

  it('AssumeRole 的入参：RoleArn / RoleSessionName / 1800 秒', async () => {
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));
    await svc.signUpload({ prefix: 'hls/12/88/179-a1b2c3/', suffixes: HLS_SUFFIXES });

    const input = assumeRoleInput();
    expect(input.RoleArn).toBe(AWS_ROLE_ARN);
    expect(input.RoleSessionName).toBe('hongguo-upload');
    // 与 COS 分支同一个 DURATION_SECONDS（文档 6.2 的 30 分钟）
    expect(input.DurationSeconds).toBe(1800);
  });

  it('❗Session Policy：ARN 带后缀白名单，且**只有** AWS 认识的字段', async () => {
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));
    await svc.signUpload({
      prefix: 'hls/12/88/179-a1b2c3/',
      resourcePrefix: 'hls/12/88/',
      suffixes: HLS_SUFFIXES,
    });

    const raw = assumeRoleInput().Policy;
    const policy = JSON.parse(raw) as {
      Version: string;
      Statement: Array<{ Effect: string; Action: string[]; Resource: string[] }>;
    };

    expect(policy.Statement[0]!.Resource).toEqual([
      'arn:aws:s3:::hongguo-1300000000/hls/12/88/*.ts',
      'arn:aws:s3:::hongguo-1300000000/hls/12/88/*index.m3u8',
    ]);
    // ⚠️ 能力缺口只在常量里，**绝不能进 policy** —— 多一个字段就是
    //    一次 MalformedPolicyDocument，而失败只在创建者点上传时暴露
    expect(Object.keys(policy).sort()).toEqual(['Statement', 'Version']);
    expect(raw).not.toContain('__capabilityNote');
    expect(raw).not.toContain('content-length');
  });

  it('返回值映射成与 COS **相同的四个字段**，且 expiredTime 是**秒**', async () => {
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));
    const r = await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });

    expect(r).toEqual({
      tmpSecretId: 'ASIA-TMP-ID',
      tmpSecretKey: 'aws-tmp-key',
      sessionToken: 'aws-session-token',
      expiredTime: AWS_EXPIRED_SECONDS,
    });
    // 反向断言：不是毫秒时间戳（前端拿它跟本地时间求差定刷新时机）
    expect(r.expiredTime).not.toBe(AWS_OK_CREDENTIAL.Credentials.Expiration.getTime());
  });

  it('用完即销毁客户端（每次签发一个，别漏 keep-alive 连接）', async () => {
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));
    await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES });
    expect(awsSts.destroy).toHaveBeenCalledTimes(1);
  });

  it('⚠️ 缺 AWS_STS_ROLE_ARN → 10414，且**不调 AssumeRole**（不许静默降级）', async () => {
    delete process.env['AWS_STS_ROLE_ARN'];
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));
    const e = await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES }).then(
      () => null,
      (err: unknown) => err,
    );

    expect(e).toBeInstanceOf(BizException);
    expect((e as BizException).code).toBe(EC.OBJECT_STORAGE_NOT_CONFIGURED);
    expect((e as BizException).message).toContain('AWS_STS_ROLE_ARN');
    expect(awsSts.send).not.toHaveBeenCalled();
    expect(getCredential).not.toHaveBeenCalled();
  });

  it('⚠️ AWS 未就绪（configured=false）→ 10414，且不调 AssumeRole', async () => {
    const svc = new StsService(fakeCos({ driver: 'aws-s3', configured: false }));
    const e = await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES }).then(
      () => null,
      (err: unknown) => err,
    );

    expect((e as BizException).code).toBe(EC.OBJECT_STORAGE_NOT_CONFIGURED);
    expect(awsSts.send).not.toHaveBeenCalled();
  });

  it('⚠️ 欠配凭据字段时抛错，不返回半张凭证', async () => {
    awsSts.send.mockResolvedValue({ Credentials: { AccessKeyId: 'only-id' } });
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));
    await expect(svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES })).rejects.toThrow(
      /未返回完整临时凭证/,
    );
  });

  it('后缀白名单非法 → 抛错，且**没发出任何 AssumeRole**', async () => {
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));
    await expect(svc.signUpload({ prefix: 'p/', suffixes: ['*'] })).rejects.toThrow(
      /非法的后缀白名单条目/,
    );
    expect(awsSts.send).not.toHaveBeenCalled();
  });

  it('AssumeRole 失败向上抛（云 API 故障不是业务失败，也不吞成 10414）', async () => {
    awsSts.send.mockRejectedValue(new Error('AccessDenied: not authorized to perform sts:AssumeRole'));
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));
    const e = await svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES }).then(
      () => null,
      (err: unknown) => err,
    );

    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(BizException);
  });
});

describe('StsService.onModuleInit —— 自检探针按 driver 分派', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    awsSts.send.mockReset();
    awsSts.destroy.mockReset();
    awsSts.lastCommand = undefined;
    awsSts.send.mockResolvedValue(AWS_OK_CREDENTIAL);
    process.env['AWS_STS_ROLE_ARN'] = AWS_ROLE_ARN;
    // 探针失败用例会走 logger.error；这里静音，免得测试输出被刷屏
    errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
    delete process.env['AWS_STS_ROLE_ARN'];
  });

  it('AWS：启动探一次 AssumeRole（探针资源落在 __sts_probe__/）', async () => {
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));
    await svc.onModuleInit();

    expect(awsSts.send).toHaveBeenCalledTimes(1);
    expect(getCredential).not.toHaveBeenCalled();

    const policy = JSON.parse(assumeRoleInput().Policy) as {
      Statement: Array<{ Resource: string[] }>;
    };
    expect(policy.Statement[0]!.Resource[0]).toContain('__sts_probe__/*.probe');
  });

  it('⚠️ AWS：探针失败**只记日志、不抛错**（网络抖动不该让服务起不来）', async () => {
    awsSts.send.mockRejectedValue(new Error('AssumeRole 被拒'));
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));

    await expect(svc.onModuleInit()).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
  });

  it('⚠️ AWS：缺 AWS_STS_ROLE_ARN → 跳过探针，也不抛错', async () => {
    delete process.env['AWS_STS_ROLE_ARN'];
    const svc = new StsService(fakeCos({ driver: 'aws-s3' }));

    await expect(svc.onModuleInit()).resolves.toBeUndefined();
    expect(awsSts.send).not.toHaveBeenCalled();
  });

  it('AWS：未配置对象存储 → 直接跳过（init 本来就 10414）', async () => {
    const svc = new StsService(fakeCos({ driver: 'aws-s3', configured: false }));
    await expect(svc.onModuleInit()).resolves.toBeUndefined();
    expect(awsSts.send).not.toHaveBeenCalled();
  });

  it('COS：仍然探 qcloud 的 GetFederationToken（既有行为不变）', async () => {
    const svc = new StsService(fakeCos({ driver: 'tencent-cos' }));
    await svc.onModuleInit();

    expect(getCredential).toHaveBeenCalledTimes(1);
    expect(lastOptions!['durationSeconds']).toBe(60);
    expect(awsSts.send).not.toHaveBeenCalled();
  });
});
