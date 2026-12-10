import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';
import { MAX_OBJECT_BYTES } from './sts-policy.js';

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

/** 一个只用到 driver/region/bucket/appId/configured 的假 CosService */
function fakeCos(over: Partial<Record<string, unknown>> = {}) {
  return {
    // ⚠️ `driver` 必须给：`signUpload` 的守卫是 `driver !== 'tencent-cos'`，
    //    缺了它每个用例都会走「响亮失败」分支
    driver: 'tencent-cos',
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
  // 三个 driver 的选择与 S3 协议的密钥变量（各 describe 会按需设置）
  delete process.env['STORAGE_DRIVER'];
  delete process.env['AWS_ACCESS_KEY_ID'];
  delete process.env['AWS_SECRET_ACCESS_KEY'];
  delete process.env['ALIYUN_OSS_ACCESS_KEY_ID'];
  delete process.env['ALIYUN_OSS_ACCESS_KEY_SECRET'];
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
// 以下为 **S3 预签名 POST 分支（driver=aws-s3）** 的用例 —— 它取代了原先的
// `AssumeRole` 那一组（随该能力整条删除，连带 `@aws-sdk/client-sts` 依赖）。
// 上面既有用例（COS 的 policy 形状 / 条件 / 白名单 / 密钥来源 / 就绪守卫）**一行未改**。
// ─────────────────────────────────────────────────────────────────────────────

const { Logger } = await import('@nestjs/common');

/**
 * AWS 部署用的假 `CosService`。
 *
 * ⚠️ **不复用 COS 那个 `fakeCos`**：那一个没有 `endpoint`，而预签名 POST 的
 * 寻址（官方虚拟主机 vs path-style）全由 `region`/`bucket`/`endpoint` 三个值决定 ——
 * 只在 AWS 的夹具里给出它们，COS 的既有用例就一个字都不用动。
 */
function fakeAwsCos(over: Partial<Record<string, unknown>> = {}) {
  return {
    driver: 'aws-s3',
    region: 'ap-northeast-1',
    bucket: 'hongguo-media',
    endpoint: '',
    configured: true,
    ...over,
  } as never;
}

const AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE';
const AWS_SECRET_ACCESS_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';

function setAwsKeyEnv(on = true): void {
  if (on) {
    process.env['AWS_ACCESS_KEY_ID'] = AWS_ACCESS_KEY_ID;
    process.env['AWS_SECRET_ACCESS_KEY'] = AWS_SECRET_ACCESS_KEY;
  } else {
    delete process.env['AWS_ACCESS_KEY_ID'];
    delete process.env['AWS_SECRET_ACCESS_KEY'];
  }
}

/** 把 `fields.policy` 解回原文（断言/取值都用**同一个字符串**，不重新 stringify） */
function decodePolicy(fields: Record<string, string>): {
  expiration: string;
  conditions: unknown[];
} {
  return JSON.parse(Buffer.from(fields.policy, 'base64').toString('utf8')) as {
    expiration: string;
    conditions: unknown[];
  };
}

describe('StsService.signPresignedPost —— S3 预签名 POST（driver=aws-s3）', () => {
  beforeEach(() => {
    setAwsKeyEnv();
    // ⚠️ **必须同时设 STORAGE_DRIVER**：签名的密钥变量名由
    //    `resolveStorageProfile().credentialIdEnv` 决定（不再写死 `AWS_*`），
    //    env 里没有它时 profile 会回落到 tencent-cos → 读成 COS_SECRET_*
    process.env['STORAGE_DRIVER'] = 'aws-s3';
    // ⚠️ S3 侧**不依赖**任何 COS / STS 密钥 —— 清掉它们，证明这张 policy 用不到
    setStsEnv(false);
  });

  afterEach(() => {
    setAwsKeyEnv(false);
    setStsEnv(false);
    delete process.env['STORAGE_DRIVER'];
  });

  it('⚠️ prefix 透传：policy 的 starts-with 与表单的 key 都用它', async () => {
    const svc = new StsService(fakeAwsCos());
    const r = await svc.signPresignedPost({ prefix: 'hls/12/88/179-a1b2c3/' });

    expect(decodePolicy(r.fields).conditions).toContainEqual([
      'starts-with',
      '$key',
      'hls/12/88/179-a1b2c3/',
    ]);
    // ⚠️ `${filename}` 是字面量占位符，客户端必须 replace 掉（见 s3-post-policy.ts）
    expect(r.fields.key).toBe('hls/12/88/179-a1b2c3/${filename}');
  });

  it('⚠️ 官方端点：URL 是虚拟主机形式（与 AwsS3Driver 的 GET 预签名**同一份寻址**）', async () => {
    const svc = new StsService(fakeAwsCos());
    const r = await svc.signPresignedPost({ prefix: 'hls/1/2/' });
    expect(r.url).toBe('https://hongguo-media.s3.ap-northeast-1.amazonaws.com');
  });

  it('⚠️ us-east-1 的 host 不带地域（S3 的历史行为，不许两边各写一份）', async () => {
    const svc = new StsService(fakeAwsCos({ region: 'us-east-1' }));
    const r = await svc.signPresignedPost({ prefix: 'hls/1/2/' });
    expect(r.url).toBe('https://hongguo-media.s3.amazonaws.com');
  });

  it('⚠️ 自定义端点（MinIO）：host 用它、bucket 在路径里、scheme 跟随端点', async () => {
    const svc = new StsService(fakeAwsCos({ endpoint: 'http://minio.local:9000' }));
    const r = await svc.signPresignedPost({ prefix: 'hls/1/2/' });

    // ⚠️ 只断言 host 是不够的：SigV4 不覆盖 scheme 与寻址风格 ——
    //    「缺 bucket」或「http 写成 https」的 URL 照样带合法签名，一路静默到 404
    expect(r.url).toBe('http://minio.local:9000/hongguo-media');
  });

  it('⚠️ 表单字段 7 个：没有临时凭证时**不该**多出第 8 个 x-amz-security-token', async () => {
    const svc = new StsService(fakeAwsCos());
    const r = await svc.signPresignedPost({ prefix: 'hls/1/2/' });

    expect(Object.keys(r.fields).sort()).toEqual([
      'bucket',
      'key',
      'policy',
      'x-amz-algorithm',
      'x-amz-credential',
      'x-amz-date',
      'x-amz-signature',
    ]);
    // 服务端用的是自己的长期密钥（没有 STS 会话）→ 不该凭空多一个字段
    expect(r.fields['x-amz-security-token']).toBeUndefined();
    expect(r.fields['x-amz-signature']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('有效期沿用 DURATION_SECONDS（1800s），单对象上限来自 MAX_OBJECT_BYTES', async () => {
    const before = Date.now();
    const svc = new StsService(fakeAwsCos());
    const r = await svc.signPresignedPost({ prefix: 'hls/1/2/' });

    const policy = decodePolicy(r.fields);
    // ⚠️ 这里用的是真实时钟，所以只验证「落在 1800s 附近（±10s）」而不是钉死时刻
    const delta = new Date(policy.expiration).getTime() - before;
    expect(delta).toBeGreaterThan(1800_000 - 10_000);
    expect(delta).toBeLessThan(1800_000 + 10_000);

    // ⚠️ 上限只有 `sts-policy.ts` 一个来源（spec 里也不许再写一份 67108864）
    expect(policy.conditions).toContainEqual(['content-length-range', 1, MAX_OBJECT_BYTES]);
  });

  it('⚠️ 用的是**服务端自己的** AWS 密钥（AWS_ACCESS_KEY_ID 进 credential scope）', async () => {
    const svc = new StsService(fakeAwsCos());
    const r = await svc.signPresignedPost({ prefix: 'hls/1/2/' });

    expect(r.fields['x-amz-credential']).toContain(`${AWS_ACCESS_KEY_ID}/`);
    expect(r.fields['x-amz-credential']).toContain('/ap-northeast-1/s3/aws4_request');
  });

  it('⚠️ 缺 AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY → 10414，且**不签半张 policy**', async () => {
    for (const missing of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] as const) {
      setAwsKeyEnv();
      delete process.env[missing];

      const svc = new StsService(fakeAwsCos());
      const e = await svc.signPresignedPost({ prefix: 'hls/1/2/' }).then(
        () => null,
        (err: unknown) => err,
      );

      expect(e, missing).toBeInstanceOf(BizException);
      expect((e as BizException).code).toBe(EC.OBJECT_STORAGE_NOT_CONFIGURED);
      expect((e as BizException).message).toContain(missing);
    }
  });

  it('⚠️ 全空格的 AWS 密钥也算未配置（trim 过，与其余配置同一口径）', async () => {
    process.env['AWS_ACCESS_KEY_ID'] = '   ';
    process.env['AWS_SECRET_ACCESS_KEY'] = '   ';

    const svc = new StsService(fakeAwsCos());
    await expect(svc.signPresignedPost({ prefix: 'hls/1/2/' })).rejects.toBeInstanceOf(BizException);
  });

  it('⚠️ 不碰 qcloud SDK（S3 侧的签发不经过 COS 那条通道）', async () => {
    const svc = new StsService(fakeAwsCos());
    await svc.signPresignedPost({ prefix: 'hls/1/2/' });
    expect(getCredential).not.toHaveBeenCalled();
  });

  it('⚠️ 未就绪（configured=false）→ 10414（空桶名/地域会签出全拒的 policy）', async () => {
    const svc = new StsService(fakeAwsCos({ configured: false }));
    await expect(svc.signPresignedPost({ prefix: 'hls/1/2/' })).rejects.toMatchObject({
      code: EC.OBJECT_STORAGE_NOT_CONFIGURED,
    });
  });

  it('⚠️ prefix 不以 `/` 结尾 → 抛错（starts-with 会放行 hls/1/2evil.ts）', async () => {
    const svc = new StsService(fakeAwsCos());
    await expect(svc.signPresignedPost({ prefix: 'hls/1/2' })).rejects.toThrow(/前缀/);
  });

  it('driver=tencent-cos（显式）→ 仍走 qcloud SDK，不碰这条签名路径', async () => {
    // 本组 beforeEach 会清掉 COS/STS 密钥（证明 S3 侧用不到它们），这里补回来
    setStsEnv();

    const svc = new StsService(fakeCos({ driver: 'tencent-cos' }));
    await svc.signUpload({ prefix: 'hls/12/88/', suffixes: HLS_SUFFIXES });

    expect(getCredential).toHaveBeenCalledTimes(1);
  });

  it('⚠️ 在 aws-s3 上调 signUpload → **响亮失败**（绝不静默落到 COS 分支）', async () => {
    // 静默落到 COS 分支的后果：拿空 `appId` 拼出一张 `qcs::cos:...:uid/:bucket/...`
    // 的 policy —— 服务端看起来一切正常，客户端每个请求都 403
    const svc = new StsService(fakeAwsCos());
    await expect(svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES })).rejects.toThrow(
      /signPresignedPost/,
    );
    expect(getCredential).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 阿里云 OSS（driver=aliyun-oss）—— 与 aws-s3 共用**同一条**预签名 POST 路径，
// 但密钥变量名、端点与寻址全部不同。这一组钉住「换云后这三处都对」。
// ─────────────────────────────────────────────────────────────────────────────

const ALIYUN_ACCESS_KEY_ID = 'LTAI5tExample1234';
const ALIYUN_ACCESS_KEY_SECRET = 'aliyun-secret-value';

/** 阿里云部署用的假 `CosService`（端点由 region 派生，恒非空） */
function fakeAliyunCos(over: Partial<Record<string, unknown>> = {}) {
  return {
    driver: 'aliyun-oss',
    region: 'ap-southeast-1',
    bucket: 'hongguo-media',
    endpoint: 'https://s3.oss-ap-southeast-1.aliyuncs.com',
    configured: true,
    ...over,
  } as never;
}

function setAliyunEnv(on = true): void {
  if (on) {
    process.env['STORAGE_DRIVER'] = 'aliyun-oss';
    process.env['ALIYUN_OSS_ACCESS_KEY_ID'] = ALIYUN_ACCESS_KEY_ID;
    process.env['ALIYUN_OSS_ACCESS_KEY_SECRET'] = ALIYUN_ACCESS_KEY_SECRET;
  } else {
    delete process.env['STORAGE_DRIVER'];
    delete process.env['ALIYUN_OSS_ACCESS_KEY_ID'];
    delete process.env['ALIYUN_OSS_ACCESS_KEY_SECRET'];
  }
}

describe('StsService.signPresignedPost —— 阿里云 OSS（driver=aliyun-oss）', () => {
  beforeEach(() => {
    setAliyunEnv();
    setStsEnv(false);
  });

  afterEach(() => {
    setAliyunEnv(false);
    setStsEnv(false);
  });

  it('⚠️ URL 是**虚拟主机** {bucket}.s3.oss-{region}.aliyuncs.com（不是 path-style）', async () => {
    const svc = new StsService(fakeAliyunCos());
    const r = await svc.signPresignedPost({ prefix: 'hls/1/2/' });

    // ⚠️ OSS 只支持 virtual-hosted style：bucket 必须在 host 里、**不在路径里**。
    //    套用 aws 自定义端点的 path-style 逻辑会签出 `.../hongguo-media` —— 请求必 404
    expect(r.url).toBe(
      'https://hongguo-media.s3.oss-ap-southeast-1.aliyuncs.com',
    );
    expect(r.fields.key).toBe('hls/1/2/${filename}');
  });

  it('⚠️ 从 ALIYUN_OSS_* 读密钥（credential scope 用 OSS region）', async () => {
    // 同时把 AWS_* 配成别的值：若实现退回写死的 AWS 变量名，credential 会露馅
    process.env['AWS_ACCESS_KEY_ID'] = 'AKIA-SHOULD-NOT-BE-USED';
    process.env['AWS_SECRET_ACCESS_KEY'] = 'aws-secret-should-not-be-used';

    const svc = new StsService(fakeAliyunCos());
    const r = await svc.signPresignedPost({ prefix: 'hls/1/2/' });

    expect(r.fields['x-amz-credential']).toContain(
      `${ALIYUN_ACCESS_KEY_ID}/`,
    );
    expect(r.fields['x-amz-credential']).toContain('/ap-southeast-1/s3/aws4_request');
    expect(r.fields['x-amz-credential']).not.toContain('AKIA-SHOULD-NOT-BE-USED');
    expect(r.fields['x-amz-signature']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('⚠️ 缺 ALIYUN_OSS_ACCESS_KEY_ID / SECRET → 10414，且**不签半张 policy**', async () => {
    for (const missing of [
      'ALIYUN_OSS_ACCESS_KEY_ID',
      'ALIYUN_OSS_ACCESS_KEY_SECRET',
    ] as const) {
      setAliyunEnv();
      delete process.env[missing];

      const svc = new StsService(fakeAliyunCos());
      const e = await svc.signPresignedPost({ prefix: 'hls/1/2/' }).then(
        () => null,
        (err: unknown) => err,
      );

      expect(e, missing).toBeInstanceOf(BizException);
      expect((e as BizException).code).toBe(EC.OBJECT_STORAGE_NOT_CONFIGURED);
      expect((e as BizException).message).toContain(missing);
    }
  });

  it('⚠️ 全空格的 ALIYUN_OSS 密钥也算未配置（trim 过，与其余配置同一口径）', async () => {
    process.env['ALIYUN_OSS_ACCESS_KEY_ID'] = '   ';
    process.env['ALIYUN_OSS_ACCESS_KEY_SECRET'] = '   ';

    const svc = new StsService(fakeAliyunCos());
    await expect(svc.signPresignedPost({ prefix: 'hls/1/2/' })).rejects.toBeInstanceOf(
      BizException,
    );
  });

  it('⚠️ 在 aliyun-oss 上调 signUpload → **响亮失败**（绝不静默落到 COS 分支）', async () => {
    const svc = new StsService(fakeAliyunCos());
    await expect(
      svc.signUpload({ prefix: 'p/', suffixes: HLS_SUFFIXES }),
    ).rejects.toThrow(/signPresignedPost/);
    expect(getCredential).not.toHaveBeenCalled();
  });

  it('⚠️ 端点为空 → 抛错（响亮失败，绝不静默退化成 AWS 官方端点）', async () => {
    // 端点由 region 派生，空值说明配置解析 / 分派有 bug；退化成 AWS 官方端点
    // 会把对象读写到另一朵云上，而签名完全合法。
    const svc = new StsService(fakeAliyunCos({ endpoint: '' }));
    await expect(svc.signPresignedPost({ prefix: 'hls/1/2/' })).rejects.toThrow(
      /aliyun-oss/,
    );
  });

  it('⚠️ 不碰 qcloud SDK（S3 协议侧的签发不经过 COS 那条通道）', async () => {
    const svc = new StsService(fakeAliyunCos());
    await svc.signPresignedPost({ prefix: 'hls/1/2/' });
    expect(getCredential).not.toHaveBeenCalled();
  });
});

describe('StsService.onModuleInit —— AWS 部署不再有任何 STS 自检', () => {
  it('⚠️ driver=aws-s3 → **不调任何 STS**，只记一行日志（预签名 POST 没有可探的能力）', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const svc = new StsService(fakeAwsCos());
      await expect(svc.onModuleInit()).resolves.toBeUndefined();

      // 数据面连通性由 `POST /storage/check` 覆盖，启动期不再探任何东西
      expect(getCredential).not.toHaveBeenCalled();
      const lines = logSpy.mock.calls.map((call) => String(call[0]));
      expect(
        lines.some((l) =>
          l.includes('driver=aws-s3：直传走预签名 POST，无 AssumeRole 自检'),
        ),
      ).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('⚠️ driver=aliyun-oss → 同样不调 STS，日志点名 aliyun-oss', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const svc = new StsService(fakeAliyunCos());
      await expect(svc.onModuleInit()).resolves.toBeUndefined();

      expect(getCredential).not.toHaveBeenCalled();
      const lines = logSpy.mock.calls.map((call) => String(call[0]));
      expect(
        lines.some((l) =>
          l.includes('driver=aliyun-oss：直传走预签名 POST，无 AssumeRole 自检'),
        ),
      ).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('COS：仍然探 qcloud 的 GetFederationToken（既有行为不变）', async () => {
    const svc = new StsService(fakeCos({ driver: 'tencent-cos' }));
    await svc.onModuleInit();

    expect(getCredential).toHaveBeenCalledTimes(1);
    expect(lastOptions!['durationSeconds']).toBe(60);
  });
});
