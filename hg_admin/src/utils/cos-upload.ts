import COS from "cos-js-sdk-v5";

import type { PresignedPostVo, StsCredential } from "@/api/upload";
import { uploadViaPresignedPost } from "@/utils/s3-upload";

/**
 * COS 直传引擎（切片目录 → `hls/{剧}/{集}/{版本}/`）。
 *
 * ## ⚠️ 五条**必须**遵守的约束（每条都对应一个真实事故）
 *
 * ### 1. 只能用 `putObject`，**绝不能用 `uploadFile`**
 *
 * 服务端签发的凭证**只给了 `PutObject` 一个动作**（三个 `Multipart*` 是
 * 刻意删掉的 —— 分片会让 `cos:content-length` 的大小上限形同虚设）。
 * 而 `uploadFile` 的默认 `SliceSize` 是 **1MB**，会把每个 2.5MB 的切片
 * 都拆成分片上传 → **全部 403**，报错只有一句 `AccessDenied`，
 * 看起来像权限没配好。见 `hg_server` 的 `sts.service.ts`。
 *
 * ### 2. 不传 `ACL` / `GrantRead` / `Grant*` 任何一项
 *
 * 这些参数会变成 `x-cos-acl` / `x-cos-grant-*` 请求头，而服务端的 policy
 * 把它们限成「**不带**，或必须是 `private` / 空」。传了就是 403。
 * 具体地说，`ACL: 'default'` 也是**合法值但会被拒** —— 别手贱传它。
 *
 * ### 3. 上传前**过滤掉密钥类文件**
 *
 * 切片目录里有 `<videoId>.key`（16 字节裸密钥）与 `*.manifest.json`
 * （本地清单，不属于产物集）。**它们绝不能上传**（§3.4.1）——
 * 后者在 `hls_tool` 删掉 `keyBase64` 之后已不含密钥材料，但旧工具
 * 产出的清单仍含，继续排除；`.key` 本身则始终是真密钥。
 *
 * > ⚠️ 服务端的凭证 policy 已经在 **COS 层**拒绝了这两个后缀
 * > （`resource` 只放行 `*.ts` 与 `*index.m3u8`）—— 也就是说漏过滤
 * > 会**传不上去**而不是泄漏。这里仍然过滤，是为了**给出可读的错误提示**，
 * > 而不是让用户对着一个 403 猜。**纵深防御的第二道，不是唯一防线。**
 *
 * ### 4. 并发要克制、失败要重试
 *
 * 一集 20 个切片，全并发会把带宽打满、也更容易触发限流。3–5 并发 + 2 次重试
 * 是实测够用的配置。
 *
 * ### 5. 桶上必须配 CORS 规则（否则**所有上传都失败**）
 *
 * 浏览器直传是跨源请求：预检（OPTIONS）与响应都要 COS 回 CORS 头。
 * 桶没配、或没放行本后台的**源**时，表现是 COS 直接 `403 AccessForbidden`
 * + 控制台一条 CORS error —— 而 `init` 照常成功，看起来像"权限没配好"。
 * 规则样例（源 / 方法 / 头 / 暴露头）与「e2e 为什么验不出它」：
 * 见 `hg_server/docs/s01-upload.md` §6.1。
 * （2026-10-03 实际事故：桶未配 CORS，全部切片上传 403。）
 */

/**
 * **绝不允许上传**的后缀（§3.4.1 / §3.4.3）。
 *
 * `.key` 是 16 字节裸密钥（真密钥）；`.manifest.json` 是工具的本地清单，
 * 不属于产物集 —— `hls_tool` 删掉 `keyBase64` 之后它已不含密钥材料，
 * 但旧工具产出的清单仍含，继续一刀切排除。
 *
 * ⚠️ 与 `hg_server` 的 `SECRET_FILE_SUFFIXES` 保持同源。
 */
export const SECRET_SUFFIXES = [".key", ".manifest.json"] as const;

/** 播放列表的固定文件名。服务端只认它（多码率的 master playlist 不支持） */
export const PLAYLIST_NAME = "index.m3u8";

/** 是不是密钥类文件（大小写不敏感 —— `.KEY` 也算） */
export function isSecretFile(name: string): boolean {
  const lower = name.toLowerCase();
  return SECRET_SUFFIXES.some(s => lower.endsWith(s));
}

/** 是不是允许上传的产物（`.ts` 或 `index.m3u8`） */
export function isUploadable(name: string): boolean {
  const lower = name.toLowerCase();
  if (isSecretFile(name)) return false;
  if (lower === PLAYLIST_NAME) return true;
  return lower.endsWith(".ts");
}

/**
 * 把选中的文件分成「可传」与「跳过」两组。
 *
 * ⚠️ **跳过而不是静默丢弃** —— 调用方要把 `skipped` 显示给用户，
 * 否则「我明明选了 21 个文件，只传了 20 个」会变成一个查不出来的疑问。
 */
export function partitionFiles(files: File[]): {
  uploadable: File[];
  skipped: string[];
} {
  const uploadable: File[] = [];
  const skipped: string[] = [];
  for (const f of files) {
    if (isUploadable(f.name)) {
      uploadable.push(f);
    } else {
      skipped.push(f.name);
    }
  }
  return { uploadable, skipped };
}

/** 一个文件的最终状态 */
export interface UploadOutcome {
  name: string;
  ok: boolean;
  /** 失败原因（`ok=false` 时有值） */
  message?: string;
  /** 试了几次（含首次） */
  attempts: number;
}

export interface UploadProgress {
  /** 已结束（成功或最终失败）的文件数 */
  settled: number;
  total: number;
  ok: number;
  failed: number;
  /** 正在传的文件名 */
  current: string[];
}

export interface UploadOptions {
  /**
   * 存储驱动，**由服务端下发**（`init` / `sts` 两个 VO 的 `driver` 字段，
   * 见 `@/api/upload`）。**必填** —— 缺省不许猜。
   *
   * ⚠️ 这里声明成 `string` 而**不是** `"tencent-cos" | "aws-s3" | "aliyun-oss"`
   * 联合类型：类型层不能替运行层「假装排除」掉未知值。未知/缺省的 driver 必须走到
   * `pickUploader` 抛错，而不是默默按 COS 传（换云时会全 403）。
   */
  driver: string;
  /**
   * COS 的 STS 临时凭证。**只有 `tencent-cos` 用**（S3 协议驱动 `aws-s3` /
   * `aliyun-oss` 时服务端给的是 `post`，见下）—— 两条 VO 里它都是
   * `StsCredential | null`，**恰好与 `post` 一个非空**，所以这里也照实收
   * `? | null`，不许假定非空。
   */
  credentials?: StsCredential | null;
  /**
   * S3 的预签名 POST。**只有 S3 协议驱动（`aws-s3` / `aliyun-oss`）用** ——
   * 与 `credentials` 恰好一个非空（`driver` 决定）。见 `@/api/upload` 的
   * `PresignedPostVo`。
   */
  post?: PresignedPostVo | null;
  region: string;
  bucket: string;
  /** 服务端给的前缀，**以 `/` 结尾** */
  prefix: string;
  /**
   * 对象名生成器。缺省用文件名本身（切片流程）；
   * 封面等场景用它换成安全名（见 `buildImageObjectName`）。
   */
  objectName?: (file: File) => string;
  /** 并发数。默认 3（实测 3–5 都在带宽与限流之间比较舒服） */
  concurrency?: number;
  /** **额外**重试次数。默认 2（即最多试 3 次） */
  retries?: number;
  onProgress?: (p: UploadProgress) => void;
  signal?: AbortSignal;
}

/**
 * 按服务端下发的 `driver` 选实现 —— **驱动名 → 实现的唯一映射**。
 *
 * ⚠️ **未知值 / 缺省必须抛错**，不许 fallback 到 COS。静默走错实现的表现是
 * 整批 `403 AccessDenied`，看起来像「权限没配好」而不是「选错了 SDK」，
 * 排查成本极高（两条路的网络行为完全不同）。
 *
 * D9 已定 S3 协议驱动（`aws-s3` / `aliyun-oss`）走**预签名 POST + 裸 `fetch`**
 * （不再是 `AssumeRole` + `PutObject`，也不再引任何 AWS SDK）。返回的
 * `'presigned-post'` 就是那个实现（`s3-upload.ts`），`cos-upload.test.ts`
 * 的分派断言与它对齐。
 */
export function pickUploader(driver: string): "cos" | "presigned-post" {
  if (driver === "tencent-cos") return "cos";
  // OSS 走的是 S3 兼容协议（预签名 POST 表单同形），与 aws-s3 共用一条实现；
  // 直传侧不区分两者 —— 寻址差异（虚拟主机风格）全部在服务端
  if (driver === "aws-s3" || driver === "aliyun-oss") return "presigned-post";
  throw new Error(
    `未知的存储驱动：${String(driver)}（服务端下发了不认识的 driver，拒绝按默认实现上传）`
  );
}

/** 可重试的错误：网络抖动、限流、5xx。**403/404 不重试**（重试也不会好） */
function isRetryable(err: unknown): boolean {
  const status = (err as { statusCode?: number })?.statusCode;
  if (status === undefined) return true; // 网络层错误（超时、断连）
  if (status === 403 || status === 404 || status === 400) return false;
  return status >= 500 || status === 429;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** 失败的可读文案：SDK 的 `message` 优先，其次是 COS 的 `error.Code` */
function errorMessageOf(err: unknown): string {
  return (
    (err as { message?: string })?.message ??
    (err as { error?: { Code?: string } }).error?.Code ??
    "上传失败"
  );
}

/** 一次「发送单个文件」的动作（**不含**重试与并发）。失败要 reject */
type SendOnce = () => Promise<void>;

/**
 * **两条路共用**的重试包装：把「发送一次」包成「最多试 `retries + 1` 次」。
 *
 * ⚠️ 重试策略（哪些错误可重试、退避多久）只此一份 —— 哪个驱动自己写一份，
 * 就会和另一条路的语义漂移。`s3-upload.ts` 直接复用它。
 */
export function withRetry(
  name: string,
  retries: number,
  send: SendOnce
): Promise<UploadOutcome> {
  let attempts = 0;

  const attempt = (): Promise<UploadOutcome> =>
    new Promise<UploadOutcome>(resolve => {
      attempts++;
      send().then(
        () => resolve({ name, ok: true, attempts }),
        err => {
          if (attempts <= retries && isRetryable(err)) {
            // 线性退避：第 1 次重试等 300ms，第 2 次等 600ms
            void sleep(300 * attempts)
              .then(attempt)
              .then(resolve);
            return;
          }
          resolve({
            name,
            ok: false,
            attempts,
            message: errorMessageOf(err)
          });
        }
      );
    });

  return attempt();
}

/** 单个文件的上传实现：**自行重试**，返回该文件的最终结果 */
type PutOne = (file: File) => Promise<UploadOutcome>;

/**
 * **两条路共用**的并发池 + 进度回调 + 结果按**输入下标**回填。
 *
 * ⚠️ **回填与「正在传」都必须按输入下标（唯一键），绝不能按文件名**：
 * 用户选到**父目录**时，两集各有 `index.m3u8` / `seg_0000.ts` 是常态，
 * 按名字回填会让后一个结果覆盖前一个 —— 一个文件的状态被复制给另一个
 * （成功被报成失败，或反之），排查成本极高。进度里的「正在传」同理：
 * 用 `Set<string>` 时两个同名文件只会显示一个。
 *
 * ⚠️ 不要在任何一条驱动里另写一份 —— 「`uploadFile` 分片事故」
 * （见文件头约束 1）正是「实现各写各的」会重演的地方。
 * `s3-upload.ts` 直接复用它。
 */
export async function runPool(
  files: File[],
  opts: Pick<UploadOptions, "concurrency" | "onProgress" | "signal">,
  putOne: PutOne
): Promise<UploadOutcome[]> {
  const { concurrency = 3, onProgress, signal } = opts;

  /** 按**输入下标**存结果：`undefined` = 还没结束（含被 abort 的） */
  const outcomes: (UploadOutcome | undefined)[] = new Array(files.length);
  /** 已结束的结果，只用于进度统计 */
  const settled: UploadOutcome[] = [];
  /** 正在传的**下标**（不是文件名 —— 同名文件不能互相顶掉） */
  const running = new Set<number>();
  const emit = () =>
    onProgress?.({
      settled: settled.length,
      total: files.length,
      ok: settled.filter(o => o.ok).length,
      failed: settled.filter(o => !o.ok).length,
      current: [...running].map(i => files[i].name)
    });

  // ── 并发池：始终保持 `concurrency` 个在跑 ──
  let next = 0;
  const worker = async () => {
    for (;;) {
      if (signal?.aborted) return;
      const index = next++;
      if (index >= files.length) return;
      const file = files[index];
      running.add(index);
      emit();
      const outcome = await putOne(file);
      running.delete(index);
      outcomes[index] = outcome;
      settled.push(outcome);
      emit();
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, files.length) }, worker)
  );

  // 按**原始顺序**返回，方便调用方对照清单展示
  return files.map(
    (f, i) =>
      outcomes[i] ?? {
        name: f.name,
        ok: false,
        attempts: 0,
        message: "未执行"
      }
  );
}

/** 对象名：`objectName` 缺省用文件名本身（两条路共用，别各拼一份） */
export function objectNameOf(
  file: File,
  objectName: UploadOptions["objectName"]
): string {
  return objectName?.(file) ?? file.name;
}

/**
 * 图片场景的 MIME → 扩展名。**与 `hg_server` 的 `upload-scene.ts` 的
 * `IMAGE_TYPES` 保持同源** —— 这里放行了但服务端没放行的会被拒（`10401`）。
 *
 * ⚠️ 扩展名还决定 STS 凭证 policy 放行的文件名后缀（`.jpg` / `.png` / `.webp`），
 * 所以对象名一律用这里的小写扩展名（`buildImageObjectName`）。
 */
export const IMAGE_EXT: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};

/** 图片大小上限（字节）。**与 `hg_server` 的 `IMAGE_MAX_SIZE` 同源（5 MB）** */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/**
 * 生成图片的对象名。对象名**由客户端定**是契约允许的（s01 §四）；
 * 时间戳 + 随机避免撞名与中文/怪字符，扩展名取 `IMAGE_EXT`（必须小写，
 * 凭证 policy 按后缀白名单放行）。
 *
 * MIME 不在白名单时返回 `null`（调用方给可读提示）。
 */
export function buildImageObjectName(
  mime: string,
  now: number = Date.now(),
  rand: string = Math.random().toString(36).slice(2, 8)
): string | null {
  const key = mime.toLowerCase();
  // ⚠️ 必须用 `Object.hasOwn`：裸下标会命中 `Object.prototype` 上的键 ——
  //    `IMAGE_EXT["constructor"]` 返回一个函数、`"__proto__"` 返回原型对象，
  //    于是「不在白名单 → null」这条契约失效，拼出垃圾对象名直传，
  //    最后在 COS 层吃一句看不懂的 AccessDenied。
  if (!Object.hasOwn(IMAGE_EXT, key)) return null;
  return `${now.toString(36)}-${rand}.${IMAGE_EXT[key]}`;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp"
};

/**
 * ContentType 按扩展名给（**不参与签名**，只是让桶里的元数据好看些 ——
 * 但要让对象以后能被当图片渲染，就不能给图片塞 `video/mp2t`）。
 *
 * ⚠️ 现在**只有 COS 那条路用它**：S3 走预签名 POST，表单字段里塞
 * `Content-Type` 会与 policy 的条件对不上，而服务端的 policy 没放行它 ——
 * 所以 S3 侧刻意不发这个字段（见 `s3-upload.ts` 约束 1）。
 */
export function contentTypeOf(name: string): string {
  const dot = name.lastIndexOf(".");
  const ext = dot === -1 ? "" : name.slice(dot).toLowerCase();
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

/**
 * COS 直传实现（`driver = tencent-cos`）。
 *
 * ⚠️ 本函数是从原 `uploadFiles` 里**逐字平移**出来的：并发池、重试、
 * 进度回调、对象名与 ContentType 的算法一条都没变（共用 `runPool` +
 * `withRetry`），文件头那五条约束一条都没放宽。
 */
export async function uploadViaCos(
  files: File[],
  opts: UploadOptions
): Promise<UploadOutcome[]> {
  const { credentials, region, bucket, prefix, objectName, retries = 2 } = opts;

  // ⚠️ 走到这里必须有凭证（分派处已拦一次，这里的第二道是为了类型收窄，
  //    也拦住绕过 `uploadFiles` 直接调本函数的调用方）—— 缺了就是空签名请求
  if (!credentials) {
    throw new Error("driver=tencent-cos 但服务端没有下发 credentials");
  }

  const cos = new COS({
    SecretId: credentials.tmpSecretId,
    SecretKey: credentials.tmpSecretKey,
    SecurityToken: credentials.sessionToken
  });

  /** 单个文件：最多试 `retries + 1` 次 */
  const putOne = (file: File): Promise<UploadOutcome> => {
    const name = objectNameOf(file, objectName);
    const key = `${prefix}${name}`;

    return withRetry(
      file.name,
      retries,
      () =>
        new Promise<void>((resolve, reject) => {
          cos.putObject(
            {
              Bucket: bucket,
              Region: region,
              Key: key,
              Body: file,
              ContentType: contentTypeOf(name)
              // ⚠️ **刻意不传 ACL / GrantRead / GrantFullControl 等** ——
              //    见文件头约束 2，传了就是 403
            },
            err => (err ? reject(err) : resolve())
          );
        })
    );
  };

  return runPool(files, opts, putOne);
}

/**
 * 上传一批文件到 `prefix` 下。
 *
 * 返回**逐个文件**的结果而不是「成功/失败」—— 少传一个切片时，
 * `complete` 会返回 `10406` + `missing` 列表，客户端要能对照着重传。
 *
 * ⚠️ 本函数只做**分派**：按服务端下发的 `driver`（`pickUploader`，
 * 未知值直接抛错）选一条实现，两条实现**共用**同一份并发池 / 重试 /
 * 进度回调 / `isUploadable` 过滤（后者在 `partitionFiles`，调用方共用）。
 */
export async function uploadFiles(
  files: File[],
  opts: UploadOptions
): Promise<UploadOutcome[]> {
  switch (pickUploader(opts.driver)) {
    case "cos": {
      // ⚠️ 缺 credentials 就当场抛错，**别默默传 undefined** —— 那会发出一个
      //    没有任何签名的请求，表现是一整批 403，看起来像「权限没配好」
      if (!opts.credentials) {
        throw new Error("driver=tencent-cos 但服务端没有下发 credentials");
      }
      return uploadViaCos(files, opts);
    }
    case "presigned-post":
      // S3 的表单缺失由 uploadViaPresignedPost 自己拦（同一条纪律）
      return uploadViaPresignedPost(files, opts);
  }
}
