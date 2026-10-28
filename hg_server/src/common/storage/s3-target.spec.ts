import { describe, expect, it } from 'vitest';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

import { AwsS3Driver } from './aws-s3.driver.js';
import { resolveS3Target } from './s3-target.js';

/**
 * **端址三处同源**的回归测试 —— 这里**不 mock SDK**。
 *
 * ## 这条测试防的是什么
 *
 * 同一个对象存储的 host 由三处各自算出来：
 * 1. `resolveS3Target`（寻址推导，全项目唯一一份）；
 * 2. `AwsS3Driver.getSignedUrl`（GET 预签名 URL）；
 * 3. AWS SDK `S3Client` 的**数据面请求**（ListObjects / GetObject / PutObject）。
 *
 * 三者漂移**不会报任何错**：SigV4 不覆盖寻址风格，host 少一段、bucket 进了路径、
 * `http` 写成 `https`，算出来都是**完全合法的签名**。表现是「预签名 URL 能下载，
 * 直传 POST 却 404」或「自检能过，切片打不开」，而三个组件各自看起来都正常。
 *
 * ## 怎么拿到「SDK 实际请求的 host」
 *
 * 给 `S3Client` 传一个自定义 `requestHandler` 桩（不联网），在 `handle` 里抓
 * `request.hostname` / `request.path`。**响应体故意不完整**：SDK 某些命令在
 * 反序列化阶段会抛 `nodeStream.pipe is not a function` —— 那是预期内的，
 * 请求已经发出去了，我们只断言抓到的请求。
 *
 * ⚠️ **不测 `aws-s3` + `us-east-1`**：SDK 的数据面在该地域解析成
 * `{bucket}.s3.us-east-1.amazonaws.com`，而本项目预签名沿用「us-east-1 不带
 * 地域段」的**既有行为**（`resolveS3Target` 逐字保留，两个 host 都是合法 AWS
 * 域名）。这条差异早于本次改动，不在本文件断言范围内。
 */

const ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE';
const SECRET_ACCESS_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const BUCKET = 'hongguo-media';
const KEY = 'hls/12/88/1790000000000-a1b2c3/seg_0000.ts';

interface CapturedRequest {
  hostname: string;
  path: string;
  method: string;
  headers: Record<string, string>;
}

/** 抓到的请求。**响应体故意不完整**（见文件头），只关心请求本身 */
function capturingClient(options: {
  region: string;
  endpoint?: string;
  forcePathStyle?: boolean;
}): { client: S3Client; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const client = new S3Client({
    region: options.region,
    credentials: {
      accessKeyId: ACCESS_KEY_ID,
      secretAccessKey: SECRET_ACCESS_KEY,
    },
    ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
    ...(options.forcePathStyle === undefined
      ? {}
      : { forcePathStyle: options.forcePathStyle }),
    // 与 `AwsS3Driver` 的 aliyun 分支同款：关掉 SDK 默认的 CRC32 校验头
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    requestHandler: {
      handle: async (request: unknown) => {
        const req = request as CapturedRequest;
        requests.push({
          hostname: req.hostname,
          path: req.path,
          method: req.method,
          headers: req.headers ?? {},
        });
        return { response: { statusCode: 200, headers: {}, body: undefined } };
      },
    },
  });
  return { client, requests };
}

/**
 * 发一条 `PutObject`，返回 SDK 实际打到桩上的第一个请求。
 *
 * ⚠️ **必须吞掉 send 的异常**：响应体桩不完整时 SDK 会在反序列化阶段抛错，
 * 但请求已经发出去了（抓到的 `requests` 是完整的）。把异常当失败会让这条
 * 测试永远红 —— 那和「host 漂移」这个要防的问题完全无关。
 */
async function actualRequest(
  options: {
    region: string;
    endpoint?: string;
    forcePathStyle?: boolean;
  },
): Promise<CapturedRequest> {
  const { client, requests } = capturingClient(options);
  try {
    await client.send(
      new PutObjectCommand({ Bucket: BUCKET, Key: KEY, Body: 'probe' }),
    );
  } catch {
    // 预期内（见上面说明）；下面用抓到的请求断言
  }
  expect(requests.length, 'SDK 没有向 requestHandler 发出请求').toBeGreaterThan(0);
  return requests[0]!;
}

/** 把推导出的 host（可能带端口）归一成与 `URL.hostname` 同口径的值 */
function presignHostname(host: string): string {
  return new URL(`https://${host}`).hostname;
}

describe('⚠️ 端址三处同源：resolveS3Target / 预签名 / SDK 数据面 host 必须逐字一致', () => {
  it('aliyun-oss：虚拟主机 {bucket}.s3.oss-{region}.aliyuncs.com（三处一致，bucket 不进路径）', async () => {
    const endpoint = 'https://s3.oss-ap-southeast-1.aliyuncs.com';
    const target = resolveS3Target({
      driver: 'aliyun-oss',
      region: 'ap-southeast-1',
      bucket: BUCKET,
      endpoint,
    });

    // ① 推导
    expect(target).toEqual({
      host: `${BUCKET}.s3.oss-ap-southeast-1.aliyuncs.com`,
      scheme: 'https',
      bucketInPath: false,
    });

    // ② 预签名 URL 的 host
    const driver = new AwsS3Driver('aliyun-oss', {
      driver: 'aliyun-oss',
      region: 'ap-southeast-1',
      bucket: BUCKET,
      accessKeyId: ACCESS_KEY_ID,
      secretAccessKey: SECRET_ACCESS_KEY,
      endpoint,
    });
    expect(new URL(driver.getSignedUrl(KEY)).hostname).toBe(target.host);

    // ③ SDK 数据面实际请求的 host（真实 @aws-sdk/client-s3，不联网）
    const req = await actualRequest({
      region: 'ap-southeast-1',
      endpoint,
      forcePathStyle: false,
    });
    expect(req.hostname).toBe(target.host);
    // ⚠️ OSS 只支持虚拟主机风格：bucket 在 host 里，**不在路径里**
    expect(req.path).toBe(`/${KEY}`);
    expect(target.bucketInPath).toBe(false);

    // 决策 A7：aliyun 分支关掉了 SDK 默认加的 CRC32 校验头
    expect(req.headers['x-amz-sdk-checksum-algorithm']).toBeUndefined();
    expect(req.headers['x-amz-checksum-crc32']).toBeUndefined();
  });

  it('aws-s3 官方端点（不传 endpoint）：虚拟主机 {bucket}.s3.{region}.amazonaws.com（三处一致）', async () => {
    const target = resolveS3Target({
      driver: 'aws-s3',
      region: 'ap-northeast-1',
      bucket: BUCKET,
      endpoint: '',
    });
    expect(target).toEqual({
      host: `${BUCKET}.s3.ap-northeast-1.amazonaws.com`,
      scheme: 'https',
      bucketInPath: false,
    });

    const driver = new AwsS3Driver('aws-s3', {
      driver: 'aws-s3',
      region: 'ap-northeast-1',
      bucket: BUCKET,
      accessKeyId: ACCESS_KEY_ID,
      secretAccessKey: SECRET_ACCESS_KEY,
      endpoint: '',
    });
    expect(new URL(driver.getSignedUrl(KEY)).hostname).toBe(target.host);

    const req = await actualRequest({ region: 'ap-northeast-1' });
    expect(req.hostname).toBe(target.host);
    expect(req.path).toBe(`/${KEY}`);
  });

  it('aws-s3 自定义端点（MinIO）：path-style，host 是端点、bucket 在路径里（三处一致）', async () => {
    const endpoint = 'http://minio.local:9000';
    const target = resolveS3Target({
      driver: 'aws-s3',
      region: 'ap-northeast-1',
      bucket: BUCKET,
      endpoint,
    });
    expect(target).toEqual({
      host: 'minio.local:9000',
      scheme: 'http',
      bucketInPath: true,
    });

    const driver = new AwsS3Driver('aws-s3', {
      driver: 'aws-s3',
      region: 'ap-northeast-1',
      bucket: BUCKET,
      accessKeyId: ACCESS_KEY_ID,
      secretAccessKey: SECRET_ACCESS_KEY,
      endpoint,
    });
    // 预签名 URL 的 host 带端口 → 归一成 hostname 再与 SDK 比
    expect(new URL(driver.getSignedUrl(KEY)).hostname).toBe(
      presignHostname(target.host),
    );

    const req = await actualRequest({
      region: 'ap-northeast-1',
      endpoint,
      forcePathStyle: true,
    });
    expect(req.hostname).toBe(presignHostname(target.host));
    // ⚠️ path-style：bucket 必须在路径最前面（漏了它签名合法、请求必 404）
    expect(req.path).toBe(`/${BUCKET}/${KEY}`);
  });
});
