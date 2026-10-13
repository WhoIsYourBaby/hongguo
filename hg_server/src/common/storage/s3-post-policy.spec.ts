import { createHash, createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { buildS3PostPolicy, signS3PostPolicy } from './s3-post-policy.js';
import { MAX_OBJECT_BYTES } from './sts-policy.js';

/** 固定时钟：policy 的 expiration / x-amz-date 都依赖时刻，不钉死就没有已知答案 */
const NOW = new Date('2026-10-13T10:00:00Z');

const CREDENTIALS = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
} as const;

const BASE = {
  host: 'hongguo-media.s3.ap-northeast-1.amazonaws.com',
  bucket: 'hongguo-media',
  region: 'ap-northeast-1',
  prefix: 'hls/1/2/',
  ...CREDENTIALS,
  expiresIn: 3600,
  // ⚠️ 上限只有这一个来源，spec 里也不许再写一份 67108864
  maxBytes: MAX_OBJECT_BYTES,
  now: NOW,
} as const;

/** 把 `fields.policy` 解回原文 —— 断言/重放都用**同一个字符串**，不重新 stringify */
function decodePolicy(fields: Record<string, string>): string {
  return Buffer.from(fields.policy, 'base64').toString('utf8');
}

describe('buildS3PostPolicy · 表单形状', () => {
  const { url, fields } = buildS3PostPolicy(BASE);

  it('虚拟主机风格：URL 只到 host，不带 bucket、不带结尾斜杠', () => {
    expect(url).toBe('https://hongguo-media.s3.ap-northeast-1.amazonaws.com');
    expect(new URL(url).pathname).toBe('/');
  });

  it('⚠️ path-style（自定义端点 / MinIO）：scheme 与 bucket 前缀都跟随入参', () => {
    const p = buildS3PostPolicy({
      ...BASE,
      host: 'minio.local:9000',
      scheme: 'http',
      bucketInPath: true,
    });
    expect(p.url).toBe('http://minio.local:9000/hongguo-media');
  });

  it('六个 SigV4 字段 + key + bucket 齐备，签名是 64 位小写 hex', () => {
    expect(fields['x-amz-algorithm']).toBe('AWS4-HMAC-SHA256');
    expect(fields['x-amz-credential']).toBe(
      'AKIAIOSFODNN7EXAMPLE/20261013/ap-northeast-1/s3/aws4_request',
    );
    expect(fields['x-amz-date']).toBe('20261013T100000Z');
    expect(fields.policy).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(fields['x-amz-signature']).toMatch(/^[0-9a-f]{64}$/);
    expect(fields.key).toBe('hls/1/2/${filename}');
    // ⚠️ policy 里有 {bucket} 条件 → 表单必须带 bucket 字段，否则 S3 判条件失败
    //    （官方 @aws-sdk/s3-presigned-post 同样会带上它）
    expect(fields.bucket).toBe('hongguo-media');
    expect(fields['x-amz-security-token']).toBeUndefined();
  });

  it('⚠️ `fields.key` 里是**字面量占位符**，客户端必须 replace 掉', () => {
    expect(fields.key).toContain('${filename}');
    // 正确用法：替换
    expect(fields.key.replace('${filename}', 'seg_0000.ts')).toBe('hls/1/2/seg_0000.ts');
    // 忘了替换的后果：桶里出现一个**真的叫 `${filename}`** 的对象（不报错）
    expect(fields.key).not.toBe('hls/1/2/seg_0000.ts');
  });

  it('policy 的三类条件都在，且上限来自 MAX_OBJECT_BYTES', () => {
    const policy = JSON.parse(decodePolicy(fields)) as {
      expiration: string;
      conditions: unknown[];
    };
    expect(policy.expiration).toBe('2026-10-13T11:00:00Z');
    expect(policy.conditions).toContainEqual({ bucket: 'hongguo-media' });
    expect(policy.conditions).toContainEqual(['starts-with', '$key', 'hls/1/2/']);
    expect(policy.conditions).toContainEqual([
      'content-length-range',
      1,
      MAX_OBJECT_BYTES,
    ]);
    expect(policy.conditions).toContainEqual({ 'x-amz-algorithm': 'AWS4-HMAC-SHA256' });
    expect(policy.conditions).toContainEqual({
      'x-amz-credential': 'AKIAIOSFODNN7EXAMPLE/20261013/ap-northeast-1/s3/aws4_request',
    });
    expect(policy.conditions).toContainEqual({ 'x-amz-date': '20261013T100000Z' });
  });
});

describe('buildS3PostPolicy · 响亮失败（少一个字符就是线上 403）', () => {
  it('⚠️ 前缀必须以 `/` 结尾，否则 starts-with 会放行 `hls/1/2evil.ts`', () => {
    expect(() => buildS3PostPolicy({ ...BASE, prefix: 'hls/1/2' })).toThrow(/前缀/);
  });

  it('host 不能带 scheme', () => {
    expect(() =>
      buildS3PostPolicy({ ...BASE, host: 'https://hongguo-media.s3.amazonaws.com' }),
    ).toThrow(/host/);
  });

  it('expiresIn / maxBytes 必须是正整数', () => {
    expect(() => buildS3PostPolicy({ ...BASE, expiresIn: 0 })).toThrow();
    expect(() => buildS3PostPolicy({ ...BASE, expiresIn: 1.5 })).toThrow();
    expect(() => buildS3PostPolicy({ ...BASE, maxBytes: 0 })).toThrow();
    expect(() => buildS3PostPolicy({ ...BASE, bucket: '' })).toThrow();
  });
});

describe('buildS3PostPolicy · 确定性', () => {
  it('同一输入 → 同一 policy / 同一签名', () => {
    const a = buildS3PostPolicy(BASE);
    const b = buildS3PostPolicy(BASE);
    expect(a).toEqual(b);
  });

  it('⚠️ 改 prefix / region / bucket / maxBytes / expiresIn 都会改签名（证明它们进了待签串）', () => {
    const sig = (over: Partial<Parameters<typeof buildS3PostPolicy>[0]>) =>
      buildS3PostPolicy({ ...BASE, ...over }).fields['x-amz-signature'];
    const base = sig({});
    expect(sig({ prefix: 'hls/9/9/' })).not.toBe(base);
    expect(sig({ region: 'us-east-1' })).not.toBe(base);
    expect(sig({ bucket: 'other-bucket' })).not.toBe(base);
    expect(sig({ maxBytes: MAX_OBJECT_BYTES - 1 })).not.toBe(base);
    expect(sig({ expiresIn: 60 })).not.toBe(base);
  });
});

/**
 * ## 已知答案测试（KAT）—— 本文件真正的验收点
 *
 * 上面的结构断言在签名公式写错时**会全绿**（它们只检查 64 位 hex 的形状）。
 * 算错的线上表现是**每一次直传 403 SignatureDoesNotMatch** —— 与「policy 条件写错」
 * 同形，排查成本极高。
 *
 * ⚠️ **POST 的待签串是 base64 policy 本身**，不是 GET 预签名那套
 * `"AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + sha256hex(base64Policy)`
 * 的 4 行格式。下面第三条测试就是钉这条公式（负向控制）。
 * 依据是两处官方实现：
 *
 * - `@aws-sdk/s3-presigned-post` 的 `createPresignedPost()`：
 *   `const signature = await hmac(sha256, signingKey, encodedPolicy);`
 * - botocore（`boto3.generate_presigned_post` 内核）`S3SigV4PostAuth.add_auth`：
 *   `fields['x-amz-signature'] = self.signature(fields['policy'], request)`，
 *   而 `SigV4Auth.signature(string_to_sign, request)` 就是对传入串做 HMAC。
 *
 * ⚠️ 期望值**不是** `buildS3PostPolicy` 自己抄回来的：
 * - KAT-1 的 policy 原文与签名由**独立的 Python HMAC 链**（hashlib + hmac，
 *   与 TS 侧零共享代码）复算一致；
 * - KAT-2 的 policy 原文与签名是**官方 SDK 现算**的（同一次调用成对导出，
 *   脚本见实施报告），本文件只负责用 `signS3PostPolicy` 重放复现。
 *
 * ⚠️ **两条 KAT 的期望值都无法只靠本仓库复现**：它们是现场用 `npx` +
 * `@aws-sdk/s3-presigned-post@3.1150.0` / `@aws-sdk/s3-request-presigner@3.1150.0`
 * 现算出来的，而**那两个包不在本仓依赖里**（`--no-save` 装的：
 * `package.json` / `package-lock.json` 里都搜不到，`git log -S"s3-presigned-post"`
 * 对这两个文件也没有输出），`node_modules` 里同样没有。
 * 要重算得自己再 `npx` 拉一次；**改动前不要假设「跑一遍测试就能复现」**。
 * 数值本身另有一份独立的 Python `hmac` 链（见上）作交叉验证，所以它们**不是**
 * 从被测实现回抄的。
 */
describe('buildS3PostPolicy · 已知答案（KAT）', () => {
  it('KAT-1 ⚠️ policy 原文逐字固定 + 签名固定（Python 独立复算一致）', () => {
    // 独立复算脚本（python3，hashlib+hmac 手写整条链）输出：
    //   python = b04d63bb0392645e09e0788b8c5ad3988367dba9097a83e176802625224b3561
    const EXPECTED_POLICY =
      '{"expiration":"2026-10-13T11:00:00Z","conditions":[{"bucket":"hongguo-media"},["starts-with","$key","hls/1/2/"],["content-length-range",1,67108864],{"x-amz-algorithm":"AWS4-HMAC-SHA256"},{"x-amz-credential":"AKIAIOSFODNN7EXAMPLE/20261013/ap-northeast-1/s3/aws4_request"},{"x-amz-date":"20261013T100000Z"}]}';
    const EXPECTED_SIGNATURE =
      'b04d63bb0392645e09e0788b8c5ad3988367dba9097a83e176802625224b3561';

    const { fields } = buildS3PostPolicy(BASE);

    // 逐字断言原文：键序变了、条件顺序变了，base64 与签名都会变
    expect(decodePolicy(fields)).toBe(EXPECTED_POLICY);
    expect(fields.policy).toBe(Buffer.from(EXPECTED_POLICY, 'utf8').toString('base64'));
    expect(fields['x-amz-signature']).toBe(EXPECTED_SIGNATURE);
  });

  it('KAT-2 ⚠️ 重放官方 SDK 现算的 policy，签名必须与 SDK 逐字相同', () => {
    // 期望值来源：**现场** `npx` + `@aws-sdk/s3-presigned-post@3.1150.0` 的
    // createPresignedPost()
    //   { Bucket: 'hongguo-media', Key: 'hls/1/2/${filename}', Expires: 3600,
    //     Conditions: [['content-length-range', 1, 67108864]] }
    // 与它的 X-Amz-Signature 来自**同一次调用**（脚本成对导出，未手工转录）。
    // ⚠️ 该包**不在本仓依赖里**（--no-save 装的，锁文件里没有），所以这条
    //    期望值无法只靠仓库复现 —— 重算要自己再 npx 拉一次（见本文件头）。
    // policy 原文与 JS SDK 不同：SDK 用大写 `X-Amz-*` 且条件顺序不同
    // （见 s3-post-policy.ts 文件头「与官方 SDK 的差异」）—— 这正是要重放而不是
    // 直接比对 policy 的原因：这一条只验证**签名链**（密钥派生 + HMAC + hex）。
    const SDK_POLICY =
      '{"expiration":"2026-10-13T13:10:11Z","conditions":[["content-length-range",1,67108864],{"bucket":"hongguo-media"},{"X-Amz-Algorithm":"AWS4-HMAC-SHA256"},{"X-Amz-Credential":"AKIAIOSFODNN7EXAMPLE/20261013/ap-northeast-1/s3/aws4_request"},{"X-Amz-Date":"20261013T121011Z"},["starts-with","$key","hls/1/2/"]]}';
    const SDK_SIGNATURE =
      '23595d01734a613a2f42d8c4b9d748a9cd5f3a7d2e63ecb717afecac3f603b6e';

    const base64Policy = Buffer.from(SDK_POLICY, 'utf8').toString('base64');
    expect(
      signS3PostPolicy({
        base64Policy,
        secretAccessKey: CREDENTIALS.secretAccessKey,
        dateStamp: '20261013',
        region: 'ap-northeast-1',
      }),
    ).toBe(SDK_SIGNATURE);
  });

  it('⚠️ 负向控制：**不是** 4 行 stringToSign 那套（那是 GET 预签名的待签串）', () => {
    const { fields } = buildS3PostPolicy(BASE);
    const base64Policy = fields.policy;
    const scope = '20261013/ap-northeast-1/s3/aws4_request';
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      '20261013T100000Z',
      scope,
      createHash('sha256').update(base64Policy, 'utf8').digest('hex'),
    ].join('\n');
    const h = (key: Buffer | string, value: string) =>
      createHmac('sha256', key).update(value, 'utf8').digest();
    const signingKey = h(
      h(h(h(`AWS4${CREDENTIALS.secretAccessKey}`, '20261013'), 'ap-northeast-1'), 's3'),
      'aws4_request',
    );
    const fourLineVariant = createHmac('sha256', signingKey)
      .update(stringToSign, 'utf8')
      .digest('hex');

    // 两个都是 64 位 hex（HMAC-SHA256 的输出必然如此，所以不断言形状），
    // 只有一个是 S3 认的 —— 负向控制就在这一句
    expect(fields['x-amz-signature']).not.toBe(fourLineVariant);
  });
});
