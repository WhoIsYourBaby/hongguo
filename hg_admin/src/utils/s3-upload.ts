import type { PresignedPostVo } from "@/api/upload";
import {
  objectNameOf,
  runPool,
  withRetry,
  type UploadOptions,
  type UploadOutcome
} from "@/utils/cos-upload";

/**
 * S3 直传引擎（`driver = aws-s3` / `aliyun-oss`：两条 S3 协议驱动共用）。
 *
 * D9 定的是 **预签名 POST + 裸 `fetch`**（既不是 `AssumeRole` 临时凭证，
 * 也不是 `lib-storage` 分片）。阿里云 OSS（国际站）走它的 S3 兼容协议，
 * 表单字段与签名算法同形，所以本实现**不为 aliyun-oss 单开分支** ——
 * 端点、虚拟主机寻址等差异全部在服务端（见 `hg_server` 的 `s3-target.ts`）。
 *
 * ## ⚠️ 四条**必须**遵守的约束（每条都对应一个真实事故）
 *
 * ### 1. **绝不手动设 `Content-Type` 头**
 *
 * multipart 的 `Content-Type` 必须带 `boundary`，而 boundary 是**浏览器
 * 构造 `FormData` 时自己生成的**。手动写 `Content-Type: multipart/form-data`
 * 会把 boundary 一起抹掉 → S3 解不出表单 → `MalformedPOSTRequest`。
 * 交给浏览器（`fetch(url, { body: form })` 会自动补全带 boundary 的头）。
 *
 * ⚠️ 同理**不发 `Content-Type` 表单字段**（COS 侧那条 `ContentType` 在这里没有
 * 对应物）：POST policy 的规则是「除 `file` / `policy` / `x-amz-signature` 外，
 * 每个表单字段都必须出现在 `conditions` 里」，而服务端的 policy 没放行它 ——
 * 发了就是 403。对象因此落成 `binary/octet-stream`，对 HLS 播放无影响。
 *
 * ### 2. **每次重试都要重建 `FormData`**
 *
 * `FormData` 被 `fetch` 消费过之后**不能复用**（body 已被读空），
 * 第二次尝试会发出一个空 body。重试是常态（见 `withRetry`），
 * 所以重建必须发生在 `withRetry` 的**回调内部**，而不是外面。
 *
 * ### 3. `fields.key` 里的 `${filename}` 要**替换**，不是拼接
 *
 * 服务端给的 `fields.key` 是字面量 `"<prefix>${filename}"`。见
 * `buildPostFormFields`：拼成 `prefix + ${filename} + name` 会在桶里创建一个
 * 名字完全不对的对象，且**不会报错**。
 *
 * ### 4. 桶上必须配 CORS 规则（否则**所有上传都失败**）
 *
 * 与 COS 同一个坑：浏览器直传是跨源请求，预检（OPTIONS）与响应都要回
 * CORS 头。桶没配 / 没放行本后台的**源**时，表现是 403 + 控制台一条
 * CORS error，而 `init` 照常成功，看起来像「权限没配好」。
 * （COS 侧的实际事故见 `cos-upload.ts` 约束 5。）
 *
 * ⚠️ 单对象 64 MB 上限由 policy 的 `content-length-range` 兜底，超了会回
 * `EntityTooLarge` —— 这里**不做**客户端预检（服务端才是边界）。
 */

/**
 * 把 `post.fields` + 真实文件名转成要 append 进 `FormData` 的键值对（纯函数）。
 *
 * ⚠️ **只做 `key` 的 `${filename}` → `name` 替换**，其余字段**原样**照搬
 * （`policy` / `x-amz-signature` / `x-amz-credential` ... 少一个都会签名不符）。
 *
 * ⚠️ `fields` 里**没有 `key` 就抛错** —— 那说明服务端给的表单不完整，
 * 此时若放过去，会传出一个「键名错的对象」（或被 S3 回一句看不懂的 403），
 * 比当场失败更难查。
 */
export function buildPostFormFields(
  post: PresignedPostVo,
  name: string
): Array<[string, string]> {
  const { fields } = post;
  // ⚠️ 用 `Object.hasOwn` 而不是 `fields.key` 的真值判断：
  //    空串 `key` 同样是「不完整」，要一起拒掉
  if (!Object.hasOwn(fields, "key") || !fields.key) {
    throw new Error("预签名 POST 缺少 key 字段（服务端表单不完整）");
  }
  return Object.entries(fields).map(([k, v]) => [
    k,
    k === "key" ? v.replace("${filename}", name) : v
  ]);
}

/**
 * 尽量把 S3 回的 XML 错误（`<Code>` / `<Message>`）转成可读文案。
 *
 * ⚠️ 拿不到就**退化成 HTTP 状态码** —— 绝不能吞掉失败（那会变成
 * 「传完了但桶里没有」）。读 body 失败（流已被消费 / 网络断）同样退化。
 *
 * ⚠️ 状态码要挂在错的 **`statusCode`** 属性上：`cos-upload.ts` 的
 * `isRetryable` 只认这个字段 —— 裸 `fetch` 抛的 `Error` 没有它，会被当成
 * 「网络层错误」**一律重试**，于是 403（post 过期 / policy 不符）白重试两次。
 */
async function postError(res: Response): Promise<Error> {
  const fallback = `上传失败（HTTP ${res.status}）`;
  let message = fallback;
  try {
    const text = await res.text();
    const code = /<Code>([^<]*)<\/Code>/.exec(text)?.[1];
    const msg = /<Message>([^<]*)<\/Message>/.exec(text)?.[1];
    const detail = [code, msg].filter(Boolean).join(": ");
    if (detail) message = detail;
  } catch {
    // 读不出 body 就用状态码兜底（message 已是 fallback）
  }
  return Object.assign(new Error(message), { statusCode: res.status });
}

/**
 * 上传一批文件到 `prefix` 下（S3 路径）。
 *
 * ⚠️ 并发池 / 重试 / 进度回调与 COS 路径是**同一份实现**
 * （`cos-upload.ts` 的 `runPool` + `withRetry` + `objectNameOf`）——
 * 不要在本地再写一份，「实现各写各的」正是分片事故的重演条件。
 *
 * ⚠️ **不使用任何 AWS SDK** —— 预签名 POST 就是一次普通表单提交，
 * 浏览器原生 `fetch` 足够；引 SDK 只会把 `lib-storage` 的分片坑带回来
 * （S3 policy 里根本没有 `s3:CreateMultipartUpload`）。
 */
export async function uploadViaPresignedPost(
  files: File[],
  opts: UploadOptions
): Promise<UploadOutcome[]> {
  const { post, objectName, retries = 2, signal } = opts;

  if (!post) {
    throw new Error(
      "S3 协议驱动（aws-s3 / aliyun-oss）但服务端没有下发预签名 POST（post 为空）"
    );
  }

  /** 单个文件：最多试 `retries + 1` 次 */
  const putOne = (file: File): Promise<UploadOutcome> => {
    const name = objectNameOf(file, objectName);

    return withRetry(file.name, retries, async () => {
      // ⚠️ FormData 在**每次尝试内**重建（约束 2：被 fetch 消费过就不能复用）
      const form = new FormData();
      for (const [k, v] of buildPostFormFields(post, name)) form.append(k, v);
      // ⚠️ 文件字段名固定是 `file`（S3 POST 的约定），且必须在所有表单字段**之后**
      form.append("file", file);

      // ⚠️ **绝不设 `Content-Type`**（约束 1）：boundary 由浏览器生成
      // ⚠️ `signal` 照实透传（与 `uploadViaCos` 那条路一致）：没有它，
      //    关掉向导 / 取消上传时在途请求不会中断
      const res = await fetch(post.url, { method: "POST", body: form, signal });
      // 失败要 reject（带可读 message + statusCode）—— withRetry 靠它判重试
      if (!res.ok) throw await postError(res);
    });
  };

  return runPool(files, opts, putOne);
}

/**
 * `base64 → 字符串`，**按 UTF-8 解码**。
 *
 * ## ⚠️ 为什么不能直接用 `atob`
 *
 * 服务端的 policy 是 `Buffer.from(policyJson, 'utf8').toString('base64')`，
 * 即 base64 里装的是 **UTF-8 字节**；而 `atob` 返回的是 **Latin-1 字节串**
 * （每个字符 = 一个字节）。policy 里一旦有非 ASCII —— 例如
 * `["starts-with","$key","剧集/1/"]` —— `atob` 会**静默乱码**
 * （实测：`atob` 解出 `æ¡¶-æµè¯`，本函数解出 `桶-测试`），
 * 解出来的 JSON 文本与真实内容不符。
 *
 * 单独导出是为了让用例能直接钉住「按 UTF-8 解」这条语义
 * （`postExpiresAt` 只看 ASCII 的 `expiration`，从它的返回值上看不出乱码）。
 */
export function decodeBase64Utf8(base64: string): string {
  return new TextDecoder().decode(
    Uint8Array.from(atob(base64), c => c.charCodeAt(0))
  );
}

/**
 * 预签名 POST 的到期时刻（Unix **秒**）；解析不出来时返回 `null`。
 *
 * ## 为什么需要它
 *
 * 服务端的 `post` 里**没有**独立的到期字段 —— 到期时间只存在于
 * `fields.policy` 的 base64 JSON 的 `expiration`（ISO 8601）。不解它的话，
 * S3 协议驱动（`aws-s3` / `aliyun-oss`）的部署下向导**永远认为会话未过期** ——
 * POST 一旦过期就是整批 403，用户只能靠重选目录 / 重开向导换会话
 * （COS 那条路有 `credentials.expiredTime`，所以这个坑只在 S3 侧出现）。
 *
 * ## ⚠️ 两条刻意的保守设计
 *
 * 1. **解析失败一律返回 `null`，调用方按「未过期」处理**：宁可让服务端拒
 *    （403 有明确报错），也不要因为解不出来就每次上传都重新 `init` ——
 *    那会换掉版本前缀，让「补传落在同一前缀」这条不变量失效
 *    （见 `EpisodeUploadWizard.vue` 里 `session` 的说明）。
 * 2. **字段名大小写不敏感地取**：我们的服务端用小写 `policy`，而官方 JS SDK
 *    用大写 `Policy`（S3 对表单字段名大小写不敏感）。两种都认，换实现不会静默失效。
 */
export function postExpiresAt(
  post: PresignedPostVo | null | undefined
): number | null {
  const fields = post?.fields;
  if (!fields) return null;

  const policy = fields["policy"] ?? fields["Policy"];
  if (!policy) return null;

  try {
    // ⚠️ 必须按 **UTF-8** 解码（不能用 `atob` 直接喂 `JSON.parse`）——
    //    policy 是服务端 `Buffer(..., 'utf8').toString('base64')` 的产物，
    //    `atob` 会把非 ASCII **静默**解成乱码。见 `decodeBase64Utf8`。
    const parsed = JSON.parse(decodeBase64Utf8(policy)) as {
      expiration?: unknown;
    };
    if (typeof parsed.expiration !== "string") return null;
    const ms = Date.parse(parsed.expiration);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  } catch {
    return null;
  }
}
