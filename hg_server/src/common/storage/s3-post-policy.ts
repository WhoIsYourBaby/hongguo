import {
  ALGORITHM as SIGV4_ALGORITHM,
  amzDate,
  deriveSigningKey,
  hmac,
} from './sigv4-presign.js';

/**
 * S3 浏览器直传的 **SigV4 预签名 POST（policy + signature）** —— **纯函数、同步**。
 *
 * ## 为什么是 POST 而不是 `AssumeRole` 临时密钥
 *
 * 产品决策：S3 侧直传**不再签发临时凭证**（那需要一条 IAM Role 与 `sts:AssumeRole`，
 * 且拿到的凭证能对**整个前缀**做任意 PUT —— 只要它想，就能把 200 GB 灌进桶里）。
 * 预签名 POST 把「能传什么」提前写进 policy：**不需要任何 IAM Role**，
 * 且能用 `content-length-range` 保住单对象 64 MB 上限。
 *
 * ## ⚠️ 明确放弃的能力：**「后缀必须是 `.ts`」的密钥防护**
 *
 * POST policy 只有三类条件：`{"field": value}`（eq）、`["starts-with", "$field", prefix]`、
 * `["content-length-range", min, max]`。**没有 `ends-with`**，所以「只允许写 `*.ts` /
 * `*index.m3u8`」这件事在 S3 侧表达不出来 —— 于是「AES 密钥写不进桶」这层
 * 防护**明确放弃**（已确认的决策，不要试图用别的方法绕过）。
 * 现存的兜底只剩服务端的两条：`complete` 的 `ListObjects` 清单校验
 * （`10420`，发现即删对象再拒）与 hls_tool 侧的上传过滤。
 * COS 侧不受影响：那是 policy 文档，`cos:content-length` 与后缀白名单都还在。
 *
 * ## ⚠️ 客户端必须**替换** `fields.key` 里的 `${filename}`，不是拼接
 *
 * policy 的 `starts-with "$key"` 只能钉住前缀，真实 key 由客户端提交的 `key`
 * 表单字段决定。这里给的 `fields.key` 是 `"<prefix>${filename}"`（**字面量**），
 * 客户端要：
 *
 * ```ts
 * form.append('key', fields.key.replace('${filename}', file.name));
 * ```
 *
 * 忘了替换**不会报错** —— 它会真的在桶里创建一个**名叫 `${filename}`** 的对象，
 * 而 `complete` 的清单校验只能看到「对象名字不对」，定位不到客户端漏了一步。
 *
 * ## ⚠️ 签名公式与「普通 SigV4」不同：**待签串就是 base64 policy 本身**
 *
 * POST 的 `x-amz-signature` 是 `hex(HMAC(signingKey, base64Policy))` ——
 * **没有** GET 预签名那套
 * `"AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + sha256hex(base64Policy)`
 * 的 4 行待签串。两处官方实现一致：
 *
 * - botocore（`boto3.generate_presigned_post` 的内核）`S3SigV4PostAuth.add_auth`：
 *   `fields['x-amz-signature'] = self.signature(fields['policy'], request)`，
 *   而 `SigV4Auth.signature()` 就是对传入串做 HMAC —— 传进去的正是 base64 policy。
 * - `@aws-sdk/s3-presigned-post` 的 `createPresignedPost()`：
 *   `const signature = await hmac(sha256, signingKey, encodedPolicy);`
 *
 * 用 4 行待签串算出来的签名**形状完全正常**（64 位 hex），但每次上传都会被 S3
 * 回 `403 SignatureDoesNotMatch` —— 与「policy 条件写错」同形，极难排查。
 * 签名密钥派生则与 GET 预签名**共用同一条链**（`deriveSigningKey`）。
 *
 * ## 与官方 SDK 的差异（有意为之）
 *
 * AWS 官方 `@aws-sdk/s3-presigned-post` 的 `createPresignedPost()` 算出来的
 * policy **不能逐字节对齐**，两处差异：
 *
 * 1. **条件顺序**：SDK 把调用方传入的条件放最前，再依次追加 `bucket`、
 *    `X-Amz-*`，最后才是 `starts-with $key`；本文件按 **AWS 官方文档的示例顺序**
 *    （见 <https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-HTTPPOSTConstructPolicy.html>）：
 *    `bucket` → `starts-with $key` → `content-length-range` → `x-amz-*`。
 * 2. **条件键与字段名大小写**：JS SDK 写 `{"X-Amz-Algorithm": ...}` 与 `Policy`，
 *    本文档示例与 botocore 都写 `{"x-amz-algorithm": ...}` 与 `policy`。
 *    本文件跟随文档 / botocore（且表单字段与条件大小写一致）。
 *
 * 因此签名值与 JS SDK 不可直接比对 —— spec 里有一条 KAT 把 **SDK 现算的
 * policy 原文与签名**双双钉住，再用本文件的 `signS3PostPolicy` 重放，必须逐字复现；
 * 另一条 KAT 钉本文件自己的 policy 原文与独立复算的签名。
 */
export interface S3PostPolicyInput {
  /** 不含 scheme 的主机（虚拟主机风格 `bucket.s3.region.amazonaws.com`，或自定义端点 host） */
  host: string;
  /** 默认 https */
  scheme?: 'http' | 'https';
  /** path-style（自定义端点 / MinIO）时 URL 要带 bucket 前缀：`https://host/bucket` */
  bucketInPath?: boolean;
  bucket: string;
  region: string;
  /** 对象键前缀，**必须以 `/` 结尾** */
  prefix: string;
  accessKeyId: string;
  secretAccessKey: string;
  /**
   * ⚠️ **这里没有 `sessionToken`（`x-amz-security-token`），因为临时凭证当前
   * 没有消费方**：`AssumeRole` 已整条删除，唯一签发方 `StsService.signPresignedPost`
   * 传的是服务端长期密钥。
   *
   * 将来若改用 Cognito / 实例角色等临时凭证，补回这里，且**两处都要加**：
   * policy 的 `conditions`（`{ "x-amz-security-token": … }`）与表单 `fields`
   * （`x-amz-security-token`）—— 只加一处，S3 一律回
   * `403 Policy Condition failed` / `SignatureDoesNotMatch`。
   */
  /** 有效期（秒） */
  expiresIn: number;
  /** 单对象上限（字节）。**必须从 `sts-policy.ts` 导入 `MAX_OBJECT_BYTES`**，不许写第二份数字 */
  maxBytes: number;
  /** 仅供测试钉住时刻 */
  now?: Date;
}

export interface S3PostPolicy {
  /** 表单 POST 的目标地址 */
  url: string;
  /** 直接塞进 FormData 的字段（含 policy / x-amz-signature） */
  fields: Record<string, string>;
}

/** SigV4 的服务名，进 credential scope */
const SERVICE = 's3';

/**
 * S3 侧预签名 POST 的**能力交换说明** —— 独立常量，不是 policy 的字段。
 *
 * ⚠️ 它替掉了原先 `sts-policy.ts` 里的 `AWS_POLICY_CAPABILITY_NOTE`（那条随
 * `AssumeRole` 一起删除）：**这次决策换来了什么、丢掉了什么，必须能被读到、
 * 也能被断言**，而不是只在 commit message 里。每个字都不进请求体
 * （POST policy 只有 `eq` / `starts-with` / `content-length-range` 三类条件，
 * 塞不进注释；签发是纯字符串拼装，也没有第二个存放处）。
 *
 * | 防护 | COS（policy 文档） | S3（预签名 POST） |
 * |---|---|---|
 * | 限定前缀只写 | ✅ `resource` 前缀 | ✅ `starts-with "$key"` |
 * | **单对象 ≤ 64MB** | ✅ `cos:content-length` | ✅ `content-length-range` |
 * | **拒写密钥类文件（后缀白名单）** | ✅ `{base}*{后缀}` | ❌ **表达不了后缀** |
 */
export const S3_POST_CAPABILITY_NOTE =
  '预签名 POST 用 `content-length-range` 保住了**单对象 ≤ 64MB** 的 policy 硬限，' +
  '但 POST policy 只有 `eq` / `starts-with` / `content-length-range` 三类条件，' +
  '**表达不了「后缀必须是 `.ts` / `index.m3u8`」** —— 所以 COS 侧那条' +
  '「`.key` / `.manifest.json` 根本写不进桶」的后缀白名单防护**在 S3 侧不存在**。' +
  '唯一兜底是 `complete` 的校验 12（ListObjects 发现 `.key` 就删除 + 拒绝），' +
  '而它的作用域更窄：凭证可写「整集」，校验 12 只列「当前版本目录」。';

/**
 * POST 的 `x-amz-signature`：**直接对 base64 policy 签名**。
 *
 * ⚠️ 待签串不是 GET 那套 4 行格式，就是 `base64Policy` 本身 —— 见文件头说明。
 * 单独导出是为了让 spec 能用**官方 SDK 现算的 policy**重放本函数（同一个代码路径，
 * 不是照抄一份公式）。
 */
export function signS3PostPolicy(input: {
  /** `base64(JSON.stringify(policy))`，必须与表单里 `policy` 字段**逐字节相同** */
  base64Policy: string;
  secretAccessKey: string;
  /** `YYYYMMDD` */
  dateStamp: string;
  region: string;
}): string {
  const signingKey = deriveSigningKey(
    input.secretAccessKey,
    input.dateStamp,
    input.region,
    SERVICE,
  );
  return hmac(signingKey, input.base64Policy).toString('hex');
}

export function buildS3PostPolicy(input: S3PostPolicyInput): S3PostPolicy {
  const { host, bucket, region, prefix, accessKeyId, secretAccessKey } = input;
  const scheme = input.scheme ?? 'https';
  const now = input.now ?? new Date();

  // ⚠️ 全部响亮失败：policy 拼错了，S3 只在**客户端上传时**回一个
  //    `403 Invalid according to Policy: Policy Condition failed: ...`，
  //    在服务端看来签发一切正常 —— 那是最难查的一类
  if (/^https?:\/\//i.test(host)) {
    throw new Error(`非法的 host "${host}"：不能带 scheme（scheme 由调用方单独传）`);
  }
  if (!bucket) throw new Error('bucket 不能为空');
  if (!prefix.endsWith('/')) {
    // `starts-with "$key"` 少了结尾的 `/`，`hls/1/2` 会放行 `hls/1/2evil.ts`
    throw new Error(`非法的对象键前缀 "${prefix}"：必须以 / 结尾`);
  }
  if (!Number.isInteger(input.expiresIn) || input.expiresIn < 1) {
    throw new Error(`非法的有效期 ${input.expiresIn}：必须是 >= 1 的整数秒`);
  }
  if (!Number.isInteger(input.maxBytes) || input.maxBytes < 1) {
    throw new Error(`非法的单对象上限 ${input.maxBytes}：必须是 >= 1 的整数字节`);
  }

  const stamp = amzDate(now); // YYYYMMDDTHHMMSSZ
  const dateStamp = stamp.slice(0, 8);
  const scope = `${dateStamp}/${region}/${SERVICE}/aws4_request`;
  const credential = `${accessKeyId}/${scope}`;

  // policy 的过期时刻：ISO8601，与 SDK 一致**去掉毫秒**（`...T11:00:00Z`）
  const expiration = new Date(now.getTime() + input.expiresIn * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z');

  const conditions: unknown[] = [
    { bucket },
    ['starts-with', '$key', prefix],
    // ⚠️ 上限在这里强制 —— 客户端申报的 size 服务端看不到，只有 S3 能拦
    ['content-length-range', 1, input.maxBytes],
    { 'x-amz-algorithm': SIGV4_ALGORITHM },
    { 'x-amz-credential': credential },
    { 'x-amz-date': stamp },
  ];
  // ⚠️ 这里**没有** `{"x-amz-security-token": …}` 条件：临时凭证无消费方
  //    （`AssumeRole` 已删除），见 `S3PostPolicyInput` 的说明。

  // ⚠️ **同一个字符串既做字段又做待签串**：先 stringify 一次拿到 policyJson，
  //    再 base64 它。重新 stringify 一遍对象（哪怕键序相同）都会让签名对不上
  const policyJson = JSON.stringify({ expiration, conditions });
  const base64Policy = Buffer.from(policyJson, 'utf8').toString('base64');

  const signature = signS3PostPolicy({
    base64Policy,
    secretAccessKey,
    dateStamp,
    region,
  });

  const fields: Record<string, string> = {
    // ⚠️ `bucket` 必须进表单：policy 里有 `{bucket}` 条件，表单不带这个字段
    //    就会被判 `Policy Condition failed`（官方 SDK 同样会带上它）
    bucket,
    // ⚠️ `${filename}` 是**字面量占位符**，客户端要 .replace 掉，不是拼在后面
    key: `${prefix}\${filename}`,
    policy: base64Policy,
    'x-amz-algorithm': SIGV4_ALGORITHM,
    'x-amz-credential': credential,
    'x-amz-date': stamp,
    'x-amz-signature': signature,
  };
  // ⚠️ 这里**没有** `x-amz-security-token` 字段：临时凭证无消费方
  //    （`AssumeRole` 已删除），见 `S3PostPolicyInput` 的说明。

  const url = `${scheme}://${host}${input.bucketInPath ? `/${bucket}` : ''}`;

  return { url, fields };
}
