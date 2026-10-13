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
 * - 虚拟主机风格寻址：`https://<bucket>.s3.<region>.amazonaws.com/<key>`
 * - `SignedHeaders` 只有 `host`（临时凭证时 `X-Amz-Security-Token`
 *   作为 **query 参数**参与待签串，不进 SignedHeaders —— 与 AWS SDK 一致）
 * - payload hash 用字面量 `UNSIGNED-PAYLOAD`
 * - 编码规则：RFC3986（`encodeURIComponent` 后再转义 `!'()*`），路径按段编码
 *
 * ## ⚠️ 已知边界
 *
 * - **只实现 GET**。PUT 直传在 P4 走预签名 POST（policy + `content-length-range`），
 *   不共用本模块 —— 两条路的待签串完全不同，硬合并只会两边都难维护。
 * - 路径段编码对 S3 的「双重编码」规则做了简化：本项目的 key 只含
 *   `[a-z0-9/._-]`（见 `s01-upload` 的前缀规则），够用；若将来 key 允许
 *   `%` 或空格，要回头核对 AWS 的 `UriEncode` 差异。
 */
export interface SigV4GetInput {
  /** 虚拟主机：`<bucket>.s3.<region>.amazonaws.com`（自定义端点另算） */
  host: string;
  /** 对象键，**不带前导 `/`** */
  key: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** 临时凭证必带 */
  sessionToken?: string;
  /** 有效期（秒）。SigV4 上限 7 天 */
  expiresIn: number;
  /** ⚠️ 仅供测试钉住时刻。生产不传 = `new Date()` */
  now?: Date;
}

const ALGORITHM = 'AWS4-HMAC-SHA256';
const SERVICE = 's3';
const MAX_EXPIRES = 604_800;

/** RFC3986 编码（AWS 要求比 `encodeURIComponent` 多转义四个字符） */
function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** 路径按段编码，保留 `/` */
function encodeKeyPath(key: string): string {
  return `/${key.split('/').map(uriEncode).join('/')}`;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest();
}

/** `YYYYMMDDTHHMMSSZ` */
function amzDate(now: Date): string {
  return `${now.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
}

export function presignS3GetUrl(input: SigV4GetInput): string {
  const { host, key, region, accessKeyId, secretAccessKey, sessionToken } = input;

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
  if (sessionToken) params.push(['X-Amz-Security-Token', sessionToken]);

  // SigV4 要求 query 按 **编码后的 key** 字典序排列
  const canonicalQuery = params
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonicalRequest = [
    'GET',
    encodeKeyPath(key),
    canonicalQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [ALGORITHM, stamp, credentialScope, sha256Hex(canonicalRequest)].join('\n');

  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), region), SERVICE),
    'aws4_request',
  );
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

  return `https://${host}${encodeKeyPath(key)}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
