import COS from "cos-js-sdk-v5";

import type { StsCredential } from "@/api/upload";

/**
 * COS 直传引擎（切片目录 → `hls/{剧}/{集}/{版本}/`）。
 *
 * ## ⚠️ 四条**必须**遵守的约束（每条都对应一个真实事故）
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
 * （含同一把密钥的 base64）。**它们绝不能上传**（§3.4.1）。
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
 */

/**
 * 允许上传的后缀。**与 `hg_server` 的 policy `resource` 一一对应** ——
 * 这里放行了但服务端没放行的，会在 COS 层 403。
 */
export const UPLOADABLE_SUFFIXES = [".ts", ".m3u8"] as const;

/**
 * **绝不允许上传**的后缀（§3.4.1 / §3.4.3）。两者都承载密钥材料。
 *
 * ⚠️ 与 `hg_server` 的 `SECRET_FILE_SUFFIXES` 保持同源。
 */
export const SECRET_SUFFIXES = [".key", ".manifest.json"] as const;

/** 播放列表的固定文件名。服务端只认它（多码率的 master playlist 不支持） */
export const PLAYLIST_NAME = "index.m3u8";

/** 是不是承载密钥材料的文件（大小写不敏感 —— `.KEY` 也算） */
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
  credentials: StsCredential;
  region: string;
  bucket: string;
  /** 服务端给的前缀，**以 `/` 结尾** */
  prefix: string;
  /** 并发数。默认 3（实测 3–5 都在带宽与限流之间比较舒服） */
  concurrency?: number;
  /** **额外**重试次数。默认 2（即最多试 3 次） */
  retries?: number;
  onProgress?: (p: UploadProgress) => void;
  signal?: AbortSignal;
}

/** 可重试的错误：网络抖动、限流、5xx。**403/404 不重试**（重试也不会好） */
function isRetryable(err: unknown): boolean {
  const status = (err as { statusCode?: number })?.statusCode;
  if (status === undefined) return true; // 网络层错误（超时、断连）
  if (status === 403 || status === 404 || status === 400) return false;
  return status >= 500 || status === 429;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** ContentType 按扩展名给（**不参与签名**，只是让桶里的元数据好看些） */
function contentTypeOf(name: string): string {
  return name.toLowerCase().endsWith(".m3u8")
    ? "application/vnd.apple.mpegurl"
    : "video/mp2t";
}

/**
 * 上传一批文件到 `prefix` 下。
 *
 * 返回**逐个文件**的结果而不是「成功/失败」—— 少传一个切片时，
 * `complete` 会返回 `10406` + `missing` 列表，客户端要能对照着重传。
 */
export async function uploadFiles(
  files: File[],
  opts: UploadOptions
): Promise<UploadOutcome[]> {
  const {
    credentials,
    region,
    bucket,
    prefix,
    concurrency = 3,
    retries = 2,
    onProgress,
    signal
  } = opts;

  const cos = new COS({
    SecretId: credentials.tmpSecretId,
    SecretKey: credentials.tmpSecretKey,
    SecurityToken: credentials.sessionToken
  });

  const outcomes: UploadOutcome[] = [];
  const running = new Set<string>();
  const emit = () =>
    onProgress?.({
      settled: outcomes.length,
      total: files.length,
      ok: outcomes.filter(o => o.ok).length,
      failed: outcomes.filter(o => !o.ok).length,
      current: [...running]
    });

  /** 单个文件：最多试 `retries + 1` 次 */
  const putOne = (file: File): Promise<UploadOutcome> => {
    const key = `${prefix}${file.name}`;
    let attempts = 0;

    const attempt = (): Promise<UploadOutcome> =>
      new Promise<UploadOutcome>(resolve => {
        attempts++;
        cos.putObject(
          {
            Bucket: bucket,
            Region: region,
            Key: key,
            Body: file,
            ContentType: contentTypeOf(file.name)
            // ⚠️ **刻意不传 ACL / GrantRead / GrantFullControl 等** ——
            //    见文件头约束 2，传了就是 403
          },
          err => {
            if (!err) return resolve({ name: file.name, ok: true, attempts });
            if (attempts <= retries && isRetryable(err)) {
              // 线性退避：第 1 次重试等 300ms，第 2 次等 600ms
              void sleep(300 * attempts)
                .then(attempt)
                .then(resolve);
              return;
            }
            resolve({
              name: file.name,
              ok: false,
              attempts,
              message:
                (err as { message?: string }).message ??
                (err as { error?: { Code?: string } }).error?.Code ??
                "上传失败"
            });
          }
        );
      });

    return attempt();
  };

  // ── 并发池：始终保持 `concurrency` 个在跑 ──
  const queue = [...files];
  const worker = async () => {
    for (;;) {
      if (signal?.aborted) return;
      const file = queue.shift();
      if (!file) return;
      running.add(file.name);
      emit();
      const outcome = await putOne(file);
      running.delete(file.name);
      outcomes.push(outcome);
      emit();
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, files.length) }, worker)
  );

  // 按原始顺序返回，方便调用方对照清单展示
  const byName = new Map(outcomes.map(o => [o.name, o]));
  return files.map(
    f =>
      byName.get(f.name) ?? {
        name: f.name,
        ok: false,
        attempts: 0,
        message: "未执行"
      }
  );
}
