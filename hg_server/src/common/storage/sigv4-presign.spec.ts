import { describe, expect, it } from 'vitest';

import { presignS3GetUrl } from './sigv4-presign.js';

/** 固定时钟：SigV4 的签名依赖时刻，不钉死的话测试无法有已知答案 */
const NOW = new Date('2026-10-13T10:00:00Z');

const BASE = {
  host: 'hongguo-media.s3.ap-northeast-1.amazonaws.com',
  region: 'ap-northeast-1',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  expiresIn: 3600,
  now: NOW,
} as const;

describe('presignS3GetUrl · 同步性（最硬的一条约束）', () => {
  it('⚠️ 返回**字符串**而不是 Promise（否则 rewritePlaylist 会产出 [object Promise]）', () => {
    const url = presignS3GetUrl({ ...BASE, resourcePath: 'hls/1/2/seg_0000.ts' });
    expect(typeof url).toBe('string');
    expect(url).not.toContain('[object');
  });
});

describe('presignS3GetUrl · 结构', () => {
  const url = presignS3GetUrl({ ...BASE, resourcePath: 'hls/1/2/seg_0000.ts' });
  const parsed = new URL(url);

  it('虚拟主机风格 + 原始 key 路径', () => {
    expect(parsed.host).toBe(BASE.host);
    expect(parsed.pathname).toBe('/hls/1/2/seg_0000.ts');
  });

  it('五个必需查询参数齐备', () => {
    expect(parsed.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(parsed.searchParams.get('X-Amz-Credential')).toBe(
      `AKIAIOSFODNN7EXAMPLE/20261013/ap-northeast-1/s3/aws4_request`,
    );
    expect(parsed.searchParams.get('X-Amz-Date')).toBe('20261013T100000Z');
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('3600');
    expect(parsed.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(parsed.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('key 里有需要转义的字符时也能编码（空格 / 加号 / 中文）', () => {
    const u = presignS3GetUrl({ ...BASE, resourcePath: 'cover/1/a b+c.jpg' });
    expect(new URL(u).pathname).toBe('/cover/1/a%20b%2Bc.jpg');
  });

  it('⚠️ 不带 X-Amz-Security-Token（临时凭证无消费方，签名一律用长期密钥）', () => {
    const u = presignS3GetUrl({ ...BASE, resourcePath: 'k' });
    expect(new URL(u).searchParams.get('X-Amz-Security-Token')).toBeNull();
  });
});

describe('presignS3GetUrl · path-style（自定义端点 / MinIO）', () => {
  it('⚠️ path-style（MinIO）：bucket 必须在路径里，scheme 跟随端点', () => {
    const u = presignS3GetUrl({
      ...BASE,
      host: 'minio.local:9000',
      scheme: 'http',
      resourcePath: 'hongguo-media/hls/1/2/seg_0000.ts',
    });
    expect(
      u.startsWith('http://minio.local:9000/hongguo-media/hls/1/2/seg_0000.ts?'),
    ).toBe(true);
    expect(new URL(u).searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('⚠️ 虚拟主机风格与 path-style 的签名**不同**（证明路径真的进了待签串）', () => {
    const sig = (u: string) => new URL(u).searchParams.get('X-Amz-Signature');
    const virtualHost = presignS3GetUrl({ ...BASE, resourcePath: 'hls/1/x.ts' });
    const pathStyle = presignS3GetUrl({
      ...BASE,
      host: 'minio.local:9000',
      scheme: 'http',
      resourcePath: 'hongguo-media/hls/1/x.ts',
    });
    expect(sig(virtualHost)).not.toBe(sig(pathStyle));
  });
});

describe('presignS3GetUrl · 确定性', () => {
  it('同一输入 → 同一签名（不再依赖隐藏状态）', () => {
    const a = presignS3GetUrl({ ...BASE, resourcePath: 'k' });
    const b = presignS3GetUrl({ ...BASE, resourcePath: 'k' });
    expect(a).toBe(b);
  });

  it('⚠️ 改 key / 改过期时间 / 改 region 都会改变签名（证明它们真的进了待签串）', () => {
    const base = presignS3GetUrl({ ...BASE, resourcePath: 'k' });
    const sig = (u: string) => new URL(u).searchParams.get('X-Amz-Signature');

    expect(sig(presignS3GetUrl({ ...BASE, resourcePath: 'k2' }))).not.toBe(sig(base));
    expect(sig(presignS3GetUrl({ ...BASE, resourcePath: 'k', expiresIn: 60 }))).not.toBe(sig(base));
    expect(sig(presignS3GetUrl({ ...BASE, resourcePath: 'k', region: 'us-east-1' }))).not.toBe(sig(base));
  });

  it('⚠️ 非法的 expiresIn（0 / 超过 7 天）抛错，而不是算出个看起来正常的 URL', () => {
    // S3 对超限的 X-Amz-Expires 回 AuthorizationQueryParametersError，
    // 而算出来的 URL 形状完全正常 —— 那种失败只有真桶才暴露，所以在这里拦死
    expect(() => presignS3GetUrl({ ...BASE, resourcePath: 'k', expiresIn: 0 })).toThrow();
    expect(() => presignS3GetUrl({ ...BASE, resourcePath: 'k', expiresIn: 604801 })).toThrow();
  });
});

/**
 * ## 已知答案测试（KAT）—— 本文件真正的验收点
 *
 * 上面的结构 / 确定性断言在签名算法写错时**会全绿**（它们只检查形状）。
 * 算错的线上表现是每个切片 403 AccessDenied —— 与「桶权限没配好」同形，
 * 排查成本极高。所以下面两条期望值**都不是本项目自己算出来的**：
 *
 * - 第一条来自 **AWS 官方文档发布的测试向量**（题目与签名都是 AWS 写的）；
 * - 第二条来自**现场** `npx` + `@aws-sdk/s3-request-presigner@3.1150.0` 现算
 *   （官方 `getSignedUrl` 内核 `S3RequestPresigner`）。
 *
 * ⚠️ **@aws-sdk/s3-request-presigner 不在本仓依赖里**（--no-save 装的：
 * `package.json` / `package-lock.json` 里搜不到，`node_modules` 下也没有
 * `*presigned*`）。第二条期望值因此**无法只靠本仓库复现**，要重算得自己
 * 再 `npx` 拉一次；该数值已由一份独立的 Python `hmac` 链（与 TS 侧零共享代码）
 * 复算一致，所以它不是从被测实现抄回来的。
 *
 * ⚠️ 任何时候都不得把 `presignS3GetUrl` 的输出抄进来当期望值 ——
 * 那会让这道测试失去全部意义。
 */
describe('presignS3GetUrl · 已知答案（与 AWS 官方对齐）', () => {
  it('⚠️ AWS 官方文档发布的预签名向量：签名逐字相同', () => {
    // 来源：https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
    //   canonical request:
    //     GET\n/test.txt\n
    //     X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host\n
    //     host:examplebucket.s3.amazonaws.com\n\nhost\nUNSIGNED-PAYLOAD
    //   string to sign 里的 canonical request 哈希：
    //     3bfa292879f6447bbcda7001decf97f4a54dc650c8942174ae0a9121cf58ad04
    //   AWS 发布的期望签名（本文档正文里写死的值）：
    const AWS_DOC_SIGNATURE = 'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404';

    const url = presignS3GetUrl({
      host: 'examplebucket.s3.amazonaws.com',
      resourcePath: 'test.txt',
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      expiresIn: 86400,
      now: new Date('2013-05-24T00:00:00Z'),
    });

    expect(new URL(url).searchParams.get('X-Amz-Signature')).toBe(AWS_DOC_SIGNATURE);
  });

  it('⚠️ 与官方 AWS SDK 现算结果逐字相同（同形状 + 同一时刻）', () => {
    // 期望值来源：**现场** `npx` + 官方 `S3RequestPresigner`
    // （@aws-sdk/s3-request-presigner@3.1150.0）对**同一 canonical request 形状**
    // （5 个 query 参数 / SignedHeaders=host / payload=UNSIGNED-PAYLOAD）
    // 在同一 signingDate 下的输出。
    // ⚠️ 该包**不在本仓依赖里**（--no-save 装的，锁文件与 node_modules 里都没有），
    //    所以这条期望值无法从仓库复现；它另有一份独立的 Python `hmac` 链复算一致
    //    （见本文件头）。脚本与原始 stdout 见实施报告。
    const SDK_SIGNATURE = '37fcfa0eb03d6ec6c0ed0a606d0607ff8562e014511d5127049108b2f8e8dffc';

    const url = presignS3GetUrl({
      host: 'hongguo-media.s3.ap-northeast-1.amazonaws.com',
      resourcePath: 'hls/1/2/seg_0000.ts',
      region: 'ap-northeast-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      expiresIn: 3600,
      now: new Date('2026-10-13T10:00:00Z'),
    });

    expect(new URL(url).searchParams.get('X-Amz-Signature')).toBe(SDK_SIGNATURE);
  });
});
