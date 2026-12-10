import { afterEach, describe, expect, it } from 'vitest';

import {
  fingerprintOf,
  isStorageDriver,
  readStorageDriver,
  resolveStorageProfile,
} from './storage-profile.js';

/** 被测的环境变量全集，每个用例前后都要清干净（避免相互污染） */
const MANAGED = [
  'STORAGE_DRIVER',
  'COS_REGION',
  'COS_BUCKET',
  'COS_APP_ID',
  'COS_SECRET_ID',
  'COS_SECRET_KEY',
  'AWS_REGION',
  'AWS_S3_BUCKET',
  'AWS_S3_ENDPOINT',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'ALIYUN_OSS_REGION',
  'ALIYUN_OSS_BUCKET',
  'ALIYUN_OSS_ACCESS_KEY_ID',
  'ALIYUN_OSS_ACCESS_KEY_SECRET',
] as const;

const FULL_COS: Record<string, string> = {
  COS_REGION: 'ap-guangzhou',
  COS_BUCKET: 'hongguo-1300000000',
  COS_APP_ID: '1300000000',
  COS_SECRET_ID: 'AKID-abcdefgh1234',
  COS_SECRET_KEY: 'super-secret-key-value',
};

const FULL_AWS: Record<string, string> = {
  AWS_REGION: 'ap-northeast-1',
  AWS_S3_BUCKET: 'hongguo-media',
  AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE1234',
  AWS_SECRET_ACCESS_KEY: 'aws-secret-value',
};

const FULL_ALIYUN: Record<string, string> = {
  ALIYUN_OSS_REGION: 'ap-southeast-1',
  ALIYUN_OSS_BUCKET: 'hongguo-media',
  ALIYUN_OSS_ACCESS_KEY_ID: 'LTAI5tExample1234',
  ALIYUN_OSS_ACCESS_KEY_SECRET: 'aliyun-secret-value',
};

function envOf(over: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...over };
}

afterEach(() => {
  for (const k of MANAGED) delete process.env[k];
});

describe('storage-profile · driver 解析', () => {
  it('未设 STORAGE_DRIVER → 默认 tencent-cos（现有部署行为不变）', () => {
    const p = resolveStorageProfile(envOf(FULL_COS));
    expect(p.driver).toBe('tencent-cos');
    expect(p.missing).toEqual([]);
  });

  it('未设 STORAGE_DRIVER 且 COS 也没配 → tencent-cos + 列出缺失项', () => {
    const p = resolveStorageProfile(envOf());
    expect(p.driver).toBe('tencent-cos');
    expect(p.missing).toEqual([
      'COS_REGION 未配置',
      'COS_BUCKET 未配置',
      'COS_APP_ID 未配置',
      'COS_SECRET_ID 未配置',
      'COS_SECRET_KEY 未配置',
    ]);
  });

  it('STORAGE_DRIVER=aws-s3 → aws-s3，且只校验 AWS_* 一组', () => {
    const p = resolveStorageProfile(envOf({ STORAGE_DRIVER: 'aws-s3', ...FULL_AWS }));
    expect(p.driver).toBe('aws-s3');
    expect(p.missing).toEqual([]);
    expect(p.region).toBe('ap-northeast-1');
    expect(p.bucket).toBe('hongguo-media');
    expect(p.appId).toBeNull();
    expect(p.credentialIdEnv).toBe('AWS_ACCESS_KEY_ID');
    expect(p.credentialKeyEnv).toBe('AWS_SECRET_ACCESS_KEY');
  });

  it('STORAGE_DRIVER=aliyun-oss → 只校验 ALIYUN_OSS_* 四项，端点由 region 派生', () => {
    const p = resolveStorageProfile(
      envOf({ STORAGE_DRIVER: 'aliyun-oss', ...FULL_ALIYUN }),
    );
    expect(p.driver).toBe('aliyun-oss');
    expect(p.missing).toEqual([]);
    expect(p.region).toBe('ap-southeast-1');
    expect(p.bucket).toBe('hongguo-media');
    // OSS 桶名没有 appid 后缀，也不需要 COS 的 APP_ID
    expect(p.appId).toBeNull();
    expect(p.credentialIdEnv).toBe('ALIYUN_OSS_ACCESS_KEY_ID');
    expect(p.credentialKeyEnv).toBe('ALIYUN_OSS_ACCESS_KEY_SECRET');
    // ⚠️ 端点**派生**：`https://s3.oss-{region}.aliyuncs.com`
    expect(p.endpoint).toBe('https://s3.oss-ap-southeast-1.aliyuncs.com');
  });

  it('⚠️ aliyun-oss 未配置时只报 4 项（不连带刷 COS_* / AWS_*）', () => {
    const p = resolveStorageProfile(envOf({ STORAGE_DRIVER: 'aliyun-oss' }));
    expect(p.driver).toBe('aliyun-oss');
    expect(p.missing).toEqual([
      'ALIYUN_OSS_REGION 未配置',
      'ALIYUN_OSS_BUCKET 未配置',
      'ALIYUN_OSS_ACCESS_KEY_ID 未配置',
      'ALIYUN_OSS_ACCESS_KEY_SECRET 未配置',
    ]);
    // region 缺失 → 派生端点也无从谈起
    expect(p.endpoint).toBeNull();
  });

  it('aliyun-oss 两侧空白 / 缺 region 时的端点语义（trim 后判空）', () => {
    const p = resolveStorageProfile(
      envOf({ STORAGE_DRIVER: 'aliyun-oss', ...FULL_ALIYUN, ALIYUN_OSS_REGION: '   ' }),
    );
    expect(p.region).toBeNull();
    expect(p.endpoint).toBeNull();
    expect(p.missing).toContain('ALIYUN_OSS_REGION 未配置');

    const trimmed = resolveStorageProfile(
      envOf({
        STORAGE_DRIVER: 'aliyun-oss',
        ...FULL_ALIYUN,
        ALIYUN_OSS_REGION: ' ap-southeast-1 ',
      }),
    );
    expect(trimmed.region).toBe('ap-southeast-1');
    expect(trimmed.endpoint).toBe('https://s3.oss-ap-southeast-1.aliyuncs.com');
  });

  it('⚠️ aliyun-oss 不读 COS_* / AWS_*（换了 driver 就不许看别的云的变量）', () => {
    const p = resolveStorageProfile(
      envOf({ STORAGE_DRIVER: 'aliyun-oss', ...FULL_COS, ...FULL_AWS }),
    );
    expect(p.missing).toEqual([
      'ALIYUN_OSS_REGION 未配置',
      'ALIYUN_OSS_BUCKET 未配置',
      'ALIYUN_OSS_ACCESS_KEY_ID 未配置',
      'ALIYUN_OSS_ACCESS_KEY_SECRET 未配置',
    ]);
    expect(p.region).toBeNull();
    expect(p.bucket).toBeNull();
  });

  it('⚠️ STORAGE_DRIVER 非法 → 回落默认 driver，且**只**报这一条（不连带刷 COS 的缺失）', () => {
    // ⚠️ 非法示例用 `aliyun-cos`（**不是** `aliyun-oss` —— 后者已是合法驱动）。
    const p = resolveStorageProfile(envOf({ STORAGE_DRIVER: 'aliyun-cos', ...FULL_COS }));
    expect(p.driver).toBe('tencent-cos');
    expect(p.missing).toHaveLength(1);
    expect(p.missing[0]).toContain('STORAGE_DRIVER="aliyun-cos"');
    expect(p.bucket).toBeNull();
    expect(p.region).toBeNull();
  });

  it('两侧空白一律 trim 后再判（与 CosService 同口径）', () => {
    const p = resolveStorageProfile(
      envOf({ ...FULL_COS, STORAGE_DRIVER: '  ', COS_BUCKET: ' hongguo-x ' }),
    );
    expect(p.driver).toBe('tencent-cos');
    expect(p.bucket).toBe('hongguo-x');
  });

  it('⚠️ `COS_BUCKET=" "` 视为未配置（不许出现「页面说就绪、服务说未配」）', () => {
    const p = resolveStorageProfile(envOf({ ...FULL_COS, COS_BUCKET: '   ' }));
    expect(p.bucket).toBeNull();
    expect(p.missing).toContain('COS_BUCKET 未配置');
    expect(p.missing.some((m) => m.startsWith('COS_REGION'))).toBe(false);
  });

  it('aws-s3 的 AWS_S3_ENDPOINT 可选：不配是 null，配了就原样带出', () => {
    expect(resolveStorageProfile(envOf({ STORAGE_DRIVER: 'aws-s3', ...FULL_AWS })).endpoint).toBeNull();
    expect(
      resolveStorageProfile(
        envOf({ STORAGE_DRIVER: 'aws-s3', ...FULL_AWS, AWS_S3_ENDPOINT: 'https://minio.local' }),
      ).endpoint,
    ).toBe('https://minio.local');
  });

  it('⚠️ AWS_S3_ENDPOINT 漏写 scheme → 进 missing（否则会签出 host 为空的 URL）', () => {
    // 实测：`new URL('minio.local:9000')` **不抛**（把 `minio.local:` 当 scheme），
    // host 为空 → `getSignedUrl` 会产出 `https:///bucket/key?...&X-Amz-Signature=…`
    // （签名完全合法），`buildS3PostPolicy` 的 url 同样残缺。
    // `s3.example.com` 那种写法则在 `new URL` 处抛裸 `Invalid URL` —— 两条都要拦在配置层。
    const p = resolveStorageProfile(
      envOf({ STORAGE_DRIVER: 'aws-s3', ...FULL_AWS, AWS_S3_ENDPOINT: 'minio.local:9000' }),
    );
    expect(p.missing).toHaveLength(1);
    expect(p.missing[0]).toContain('AWS_S3_ENDPOINT');
    expect(p.missing[0]).toContain('minio.local:9000');
    expect(p.missing[0]).toContain('http(s)://host');

    const bare = resolveStorageProfile(
      envOf({ STORAGE_DRIVER: 'aws-s3', ...FULL_AWS, AWS_S3_ENDPOINT: 's3.example.com' }),
    );
    expect(bare.missing.some((m) => m.includes('AWS_S3_ENDPOINT'))).toBe(true);
  });

  it('AWS_S3_ENDPOINT 的放行口径：http(s) + 非空 host（没配才是合法省略）', () => {
    const p = (endpoint: string) =>
      resolveStorageProfile(envOf({ STORAGE_DRIVER: 'aws-s3', ...FULL_AWS, AWS_S3_ENDPOINT: endpoint }));

    for (const ok of ['http://minio.local:9000', 'https://s3.example.com', 'http://10.0.0.1:9000']) {
      expect(p(ok).missing, `${ok} 被误判为非法`).toEqual([]);
    }
    for (const bad of ['ftp://minio.local', 'https://', 'minio.local:9000', 's3.example.com']) {
      expect(p(bad).missing, `${bad} 被误判为合法`).toHaveLength(1);
    }
  });
});

describe('storage-profile · 凭据只暴露指纹', () => {
  it('指纹取自 **ID** 的末 4 位，密钥只回布尔', () => {
    const p = resolveStorageProfile(envOf(FULL_COS));
    expect(p.credentialIdFingerprint).toBe('…1234');
    expect(p.secretConfigured).toBe(true);

    // 阿里云 RAM AccessKey 同样只暴露末 4 位
    const aliyun = resolveStorageProfile(
      envOf({ STORAGE_DRIVER: 'aliyun-oss', ...FULL_ALIYUN }),
    );
    expect(aliyun.credentialIdFingerprint).toBe('…1234');
    expect(aliyun.secretConfigured).toBe(true);
  });

  it('⚠️ 返回结构里**不含任何密钥值**（序列化后逐字断言）', () => {
    const p = resolveStorageProfile(envOf(FULL_COS));
    const serialized = JSON.stringify(p);
    expect(serialized).not.toContain(FULL_COS['COS_SECRET_KEY']);
    expect(serialized).not.toContain('super-secret');
    // ID 也只能出现末 4 位
    expect(serialized).not.toContain('AKID-abcdefgh');
  });

  it('密钥缺失时 secretConfigured=false，但指纹照常给（便于核对配的是哪把钥匙）', () => {
    const rest = { ...FULL_COS };
    delete rest['COS_SECRET_KEY'];
    const p = resolveStorageProfile(envOf(rest));
    expect(p.secretConfigured).toBe(false);
    expect(p.credentialIdFingerprint).toBe('…1234');
    expect(p.missing).toContain('COS_SECRET_KEY 未配置');
  });

  it('fingerprintOf：空 → null；≤4 位原样；>4 位取末 4', () => {
    expect(fingerprintOf('')).toBeNull();
    expect(fingerprintOf('   ')).toBeNull();
    expect(fingerprintOf('abc')).toBe('abc');
    expect(fingerprintOf('abcdefgh')).toBe('…efgh');
  });

  it('isStorageDriver 只认登记过的三个值', () => {
    expect(isStorageDriver('tencent-cos')).toBe(true);
    expect(isStorageDriver('aws-s3')).toBe(true);
    expect(isStorageDriver('aliyun-oss')).toBe(true);
    // 近似值 / 别的云一律不是
    expect(isStorageDriver('aws')).toBe(false);
    expect(isStorageDriver('aliyun-cos')).toBe(false);
    expect(isStorageDriver('')).toBe(false);
  });
});

describe('storage-profile · readStorageDriver', () => {
  it('未设 → 默认 tencent-cos（不是 null）', () => {
    expect(readStorageDriver({})).toBe('tencent-cos');
    // ⚠️ 全是空白也算「未设」—— 判空口径与 resolveStorageProfile 同源
    expect(readStorageDriver({ STORAGE_DRIVER: '   ' })).toBe('tencent-cos');
  });

  it('合法值 → 原样返回', () => {
    expect(readStorageDriver({ STORAGE_DRIVER: 'aws-s3' })).toBe('aws-s3');
    expect(readStorageDriver({ STORAGE_DRIVER: 'tencent-cos' })).toBe('tencent-cos');
    expect(readStorageDriver({ STORAGE_DRIVER: 'aliyun-oss' })).toBe('aliyun-oss');
    expect(readStorageDriver({ STORAGE_DRIVER: ' aws-s3 ' })).toBe('aws-s3');
  });

  it('⚠️ 非法值 → **null**（这是它与「未设」唯一的区别，启动断言靠它拦下）', () => {
    // `aliyun-oss` 已是合法驱动（见上面那条），非法示例改用 `aliyun-cos`
    expect(readStorageDriver({ STORAGE_DRIVER: 'aliyun-cos' })).toBeNull();
    expect(readStorageDriver({ STORAGE_DRIVER: 'aws' })).toBeNull();
  });
});
