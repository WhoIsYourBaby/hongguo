import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import {
  contentTypeOf,
  objectNameOf,
  runPool,
  withRetry,
  type UploadOptions,
  type UploadOutcome
} from "@/utils/cos-upload";

/**
 * S3 直传引擎（`driver = aws-s3`）。D6 定的是 **`AssumeRole` 临时凭证 +
 * 单对象 `PutObject`**（既不是预签名 POST，也不是 `lib-storage` 分片）。
 *
 * ## ⚠️ 三条**必须**遵守的约束（每条都对应一个真实事故）
 *
 * ### 1. 只能用 `PutObjectCommand`，**绝不能用 `Upload`（`@aws-sdk/lib-storage`）**
 *
 * 服务端签发的 Session Policy **只放行 `s3:PutObject` 一个动作**
 * （分片要用的 `s3:CreateMultipartUpload` / `s3:UploadPart` /
 * `s3:CompleteMultipartUpload` 是刻意删掉的 —— 分片会让单对象大小上限
 * 形同虚设）。而 `Upload` 默认按 **5MB** 分片 → **全部 403 `AccessDenied`**，
 * 报错只有一句 `AccessDenied`，看起来像「权限没配好」。
 *
 * 这与 COS 侧「禁用 `uploadFile`」是**同一个坑的两次出现**
 * （见 `cos-upload.ts` 文件头约束 1，以及 `hg_server` 的 `sts.service.ts`）。
 *
 * ### 2. 临时凭证**三个字段都要传**，尤其 `sessionToken`
 *
 * `accessKeyId` / `secretAccessKey` / `sessionToken` **缺一不可** ——
 * 这是 STS 的临时密钥，**漏了 `sessionToken` 就是 403**（签名不完整）。
 * 映射关系：`tmpSecretId → accessKeyId`、`tmpSecretKey → secretAccessKey`、
 * `sessionToken → sessionToken`（与 COS 那条路是同一组字段）。
 *
 * ### 3. 桶上必须配 CORS 规则（否则**所有上传都失败**）
 *
 * 与 COS 同一个坑：浏览器直传是跨源请求，预检（OPTIONS）与响应都要回
 * CORS 头。桶没配 / 没放行本后台的**源**时，表现是 403 + 控制台一条
 * CORS error，而 `init` 照常成功，看起来像「权限没配好」。
 * （COS 侧的实际事故见 `cos-upload.ts` 约束 5。）
 */

/**
 * 上传一批文件到 `prefix` 下（S3 路径）。
 *
 * ⚠️ 并发池 / 重试 / 进度回调与 COS 路径是**同一份实现**
 * （`cos-upload.ts` 的 `runPool` + `withRetry` + `objectNameOf`）——
 * 不要在本地再写一份，「实现各写各的」正是分片事故的重演条件。
 */
export async function uploadViaAwsSdk(
  files: File[],
  opts: UploadOptions
): Promise<UploadOutcome[]> {
  const { credentials, region, bucket, prefix, objectName, retries = 2 } = opts;

  const client = new S3Client({
    region,
    credentials: {
      accessKeyId: credentials.tmpSecretId,
      secretAccessKey: credentials.tmpSecretKey,
      // ⚠️ 临时凭证必带，漏了就是 403（见文件头约束 2）
      sessionToken: credentials.sessionToken
    }
  });

  /** 单个文件：最多试 `retries + 1` 次 */
  const putOne = (file: File): Promise<UploadOutcome> => {
    const name = objectNameOf(file, objectName);
    const key = `${prefix}${name}`;

    return withRetry(file.name, retries, async () => {
      // 单对象 putObject —— **与 COS 侧那条约束 1 完全同构**：
      // 绝不能用会分片的 MultipartUpload（Session Policy 只放行 s3:PutObject）
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: file,
          ContentType: contentTypeOf(name)
        })
      );
    });
  };

  return runPool(files, opts, putOne);
}
