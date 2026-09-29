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

const { StsService } = await import('./sts.service.js');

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
} {
  const policy = lastOptions!['policy'] as {
    version: string;
    statement: Array<{ effect: string; action: string[]; resource: string[] }>;
  };
  return policy.statement[0]!;
}

describe('StsService.signUpload', () => {
  describe('⚠️ policy 的形状（拼错了只会表现为客户端 403）', () => {
    it('resource 的格式：qcs::cos:{region}:uid/{appId}:{bucket}/{prefix}*', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'hls/12/88/179-a1b2c3/' });

      expect(statement().resource).toEqual([
        'qcs::cos:ap-guangzhou:uid/1300000000:hongguo-1300000000/hls/12/88/179-a1b2c3/*',
      ]);
    });

    it('⚠️ 结尾的 `*` 必须在（少了它只能写"目录名"这一个对象）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'cover/42/' });
      const r = statement().resource[0]!;
      // 少了 `*` 的表现是**所有上传都 403，而策略看起来完全正确**
      expect(r.endsWith('cover/42/*')).toBe(true);
      expect(r.endsWith('cover/42/')).toBe(false);
    });

    it('⚠️ 动作恰好是「PutObject + 三个 Multipart」（多一个都是权限放大）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/' });

      expect(statement().action.sort()).toEqual(
        [
          'cos:CompleteMultipartUpload',
          'cos:InitiateMultipartUpload',
          'cos:PutObject',
          'cos:UploadPart',
        ].sort(),
      );
      expect(statement().effect).toBe('allow');
    });

    it('⚠️ **不含** GetObject / DeleteObject / ListBucket', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/' });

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
      await svc.signUpload({ prefix: 'p/' });
      expect((lastOptions!['policy'] as { version: string }).version).toBe('2.0');
    });

    it('durationSeconds 是 1800（与文档 6.2 的 30 分钟一致）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/' });
      expect(lastOptions!['durationSeconds']).toBe(1800);
    });
  });

  describe('resourcePrefix', () => {
    it('缺省时与 prefix 相同', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'cover/42/' });
      expect(statement().resource[0]).toContain('cover/42/*');
    });

    it('⚠️ 给了就以它为准（init 用它把权限放宽到整集）', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({
        prefix: 'hls/12/88/179-a1b2c3/',
        resourcePrefix: 'hls/12/88/',
      });
      // 边界是整集，而不是这一版 —— 否则创作者重传时还得再要一次凭证
      expect(statement().resource[0]).toContain('hls/12/88/*');
      expect(statement().resource[0]).not.toContain('179-a1b2c3');
    });
  });

  describe('返回值', () => {
    it('把 SDK 的 credentials 摊平，并保留 expiredTime', async () => {
      const svc = new StsService(fakeCos());
      const r = await svc.signUpload({ prefix: 'p/' });
      expect(r).toEqual({
        tmpSecretId: 'tmp-id',
        tmpSecretKey: 'tmp-key',
        sessionToken: 'session-token',
        expiredTime: 1790001800,
      });
    });

    it('不把 requestId / startTime 泄给客户端', async () => {
      const svc = new StsService(fakeCos());
      const r = await svc.signUpload({ prefix: 'p/' });
      expect(r).not.toHaveProperty('requestId');
      expect(r).not.toHaveProperty('startTime');
    });
  });

  describe('⚠️ 密钥来源', () => {
    it('用 STS_SECRET_ID / STS_SECRET_KEY', async () => {
      const svc = new StsService(fakeCos());
      await svc.signUpload({ prefix: 'p/' });
      expect(lastOptions!['secretId']).toBe('sts-id');
      expect(lastOptions!['secretKey']).toBe('sts-key');
    });

    it('⚠️ **不**回退到 COS_SECRET_ID（回退会让生产断言变成谎言）', async () => {
      setStsEnv(false);
      process.env['COS_SECRET_ID'] = 'cos-id';
      process.env['COS_SECRET_KEY'] = 'cos-key';

      const svc = new StsService(fakeCos());
      const e = await svc.signUpload({ prefix: 'p/' }).then(
        () => null,
        (err: unknown) => err,
      );
      expect(e).toBeInstanceOf(BizException);
      expect((e as BizException).code).toBe(EC.OBJECT_STORAGE_NOT_CONFIGURED);
      // 关键：**根本没调 SDK** —— 不是"调了但用了错的密钥"
      expect(getCredential).not.toHaveBeenCalled();
    });

    it('⚠️ 全空格的 STS 密钥也算未配置（trim 过）', async () => {
      process.env['STS_SECRET_ID'] = '   ';
      process.env['STS_SECRET_KEY'] = '   ';
      const svc = new StsService(fakeCos());
      await expect(svc.signUpload({ prefix: 'p/' })).rejects.toBeInstanceOf(
        BizException,
      );
    });
  });

  describe('⚠️ COS 未就绪时提前拦下', () => {
    it('COS 未配置 → 10414，且不调 SDK', async () => {
      const svc = new StsService(fakeCos({ configured: false }));
      const e = await svc.signUpload({ prefix: 'p/' }).then(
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
        await expect(svc.signUpload({ prefix: 'p/' })).rejects.toBeInstanceOf(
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
      const e = await svc.signUpload({ prefix: 'p/' }).then(
        () => null,
        (err: unknown) => err,
      );
      expect(e).toBeInstanceOf(Error);
      expect(e).not.toBeInstanceOf(BizException);
    });
  });
});
