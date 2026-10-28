import { createHash, createHmac } from 'node:crypto';

/**
 * S3 GET 对象的 **SigV4 query-string 预签名**（**同步**）。
 *
 * ## 为什么不用 AWS SDK
 *
 * AWS SDK v3 的 `getSignedUrl()` 与 `SignatureV4.presign()` 都返回 Promise，
 * 而本项目的切片签名回调**必须是同步的**（见 `storage.types.ts` 的说明与
 * `cos.service.ts:110-113` 那段实测记录）。所以这里按 SigV4 规范自己算一遍。
 *
 * ## 与 SDK 的一致性
 *
 * - 寻址风格由**调用方**决定（本函数只看 `host` / `resourcePath`）：
 *   · 虚拟主机风格（官方端点）：`https://<bucket>.s3.<region>.amazonaws.com/<resourcePath>`
 *   · path-style（MinIO / 自定义端点）：`http://minio.local:9000/<bucket>/<resourcePath>`
 * - `SignedHeaders` 只有 `host` —— 本项目一律用服务端自己的长期密钥签名，
 *   没有临时凭证，也就没有 `X-Amz-Security-Token`（见 `SigV4GetInput` 的说明）
 * - payload hash 用字面量 `UNSIGNED-PAYLOAD`
 * - 编码规则：RFC3986（`encodeURIComponent` 后再转义 `!'()*`），路径按段编码
 *
 * ## ⚠️ 已知边界
 *
 * - **只实现 GET**。PUT 直传走预签名 POST（policy + `content-length-range`），
 *   见 `s3-post-policy.ts` —— 两条路的**待签串完全不同**，硬合并只会两边都难维护；
 *   但底下有**四个**原语是共用的，本模块把它们导出给 POST 那份，**不复制第二份**：
 *   `ALGORITHM`（算法字面量）、`amzDate`（`YYYYMMDDTHHMMSSZ`）、`deriveSigningKey`
 *   （`AWS4<secret>` → date → region → service → `aws4_request`）、`hmac`。
 *   ⚠️ `uriEncode` / `sha256Hex` **只有本文件用**，所以不导出 ——
 *   多导出一个没有消费方的函数，下一个人会把它当成一份公共契约去依赖。
 * - 路径段编码对 S3 的「双重编码」规则做了简化：本项目的 key 只含
 *   `[a-z0-9/._-]`（见 `s01-upload` 的前缀规则），够用；若将来 key 允许
 *   `%` 或空格，要回头核对 AWS 的 `UriEncode` 差异。
 */
export interface SigV4GetInput {
  /** 端点的 host，**不含 scheme**：`hongguo-media.s3.ap-northeast-1.amazonaws.com` / `minio.local:9000` */
  host: string;
  /** 默认 `https`；自定义端点（MinIO）可能是 `http` */
  scheme?: 'http' | 'https';
  /**
   * 资源路径，**不带前导 `/`**，段之间用 `/` 分隔（函数内部逐段 URI 编码）。
   *
   * ⚠️ 调用方按**寻址风格**决定要不要带 bucket：
   * · 虚拟主机风格（官方端点）→ `hls/1/2/seg_0000.ts`
   * · path-style（自定义端点 / MinIO）→ `hongguo-media/hls/1/2/seg_0000.ts`
   */
  resourcePath: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /**
   * ⚠️ **这里没有 `sessionToken`（`X-Amz-Security-Token`），因为临时凭证当前
   * 没有消费方**：`AssumeRole` 已整条删除，两个真实调用方
   * （`AwsS3Driver.getSignedUrl` / `StsService.signPresignedPost`）传的都是服务端长期密钥。
   *
   * 将来若改用 Cognito / 实例角色等临时凭证，补回这里：`X-Amz-Security-Token`
   * 作为 **query 参数**参与待签串，**不进 `SignedHeaders`**（与 AWS SDK 一致）。
   */
  /** 有效期（秒）。SigV4 上限 7 天 */
  expiresIn: number;
  /** ⚠️ 仅供测试钉住时刻。生产不传 = `new Date()` */
  now?: Date;
}

/** SigV4 算法标识 —— 预签名 POST（`s3-post-policy.ts`）复用同一个字面量 */
export const ALGORITHM = 'AWS4-HMAC-SHA256';
const SERVICE = 's3';
const MAX_EXPIRES = 604_800;

/** RFC3986 编码（AWS 要求比 `encodeURIComponent` 多转义四个字符）。
 *  ⚠️ 不导出：只有本文件用（见文件头「已知边界」） */
function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** 路径按段编码，保留 `/` */
function encodeResourcePath(resourcePath: string): string {
  return `/${resourcePath.split('/').map(uriEncode).join('/')}`;
}

/** ⚠️ 不导出：只有本文件用（见文件头「已知边界」） */
function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest();
}

/** `YYYYMMDDTHHMMSSZ` */
export function amzDate(now: Date): string {
  return `${now.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
}

/**
 * SigV4 签名密钥派生：`AWS4<secret>` → date → region → service → `aws4_request`。
 *
 * ⚠️ 预签名 POST（`s3-post-policy.ts`）与本文件的 query 预签名共用这一条链 ——
 * 抽出来只为复用，**顺序与嵌套一层都不能动**。
 */
export function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string = SERVICE,
): Buffer {
  return hmac(
    hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), region), service),
    'aws4_request',
  );
}

export function presignS3GetUrl(input: SigV4GetInput): string {
  const { host, scheme, resourcePath, region, accessKeyId, secretAccessKey } = input;

  if (!Number.isInteger(input.expiresIn) || input.expiresIn < 1 || input.expiresIn > MAX_EXPIRES) {
    // ⚠️ 响亮失败：0 或超限的 X-Amz-Expires 会被 S3 直接拒（AuthorizationQueryParametersError），
    //    而算出来的 URL 看起来完全正常 —— 正是最难查的那种
    throw new Error(`非法的预签名有效期 ${input.expiresIn}：必须是 1..${MAX_EXPIRES} 的整数秒`);
  }

  const now = input.now ?? new Date();
  const stamp = amzDate(now);
  const dateStamp = stamp.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${SERVICE}/aws4_request`;

  const params: Array<[string, string]> = [
    ['X-Amz-Algorithm', ALGORITHM],
    ['X-Amz-Credential', `${accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', stamp],
    ['X-Amz-Expires', String(input.expiresIn)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  // ⚠️ 这里**没有** `X-Amz-Security-Token` 分支：临时凭证无消费方
  //    （`AssumeRole` 已删除），见 `SigV4GetInput` 的说明。

  // SigV4 要求 query 按 **编码后的 key** 字典序排列
  const canonicalQuery = params
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  // 寻址风格体现在路径里（path-style 由调用方把 bucket 也放进 resourcePath）
  const canonicalUri = encodeResourcePath(resourcePath);

  const canonicalRequest = [
    'GET',
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [ALGORITHM, stamp, credentialScope, sha256Hex(canonicalRequest)].join('\n');

  const signingKey = deriveSigningKey(secretAccessKey, dateStamp, region);
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

  return `${scheme ?? 'https'}://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
