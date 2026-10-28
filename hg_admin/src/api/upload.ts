import { http } from "@/utils/http";
import type { ApiResult } from "./types";
import type { MediaStatus } from "./enums";

/**
 * 上传（`s01-upload`）。与后端 `admin-upload.controller.ts` 一一对应。
 *
 * ## ⚠️ 三条决定整个向导形态的契约
 *
 * 1. **`init` 只签发凭证，不建剧集记录** —— 剧集要先由
 *    `POST /dramas/:id/episodes` 建好，这里只对**已存在**的集签发。
 * 2. **直传凭据的形态由 `driver` 决定，两种 VO 各带一个** —— COS 走
 *    `credentials`（STS 临时密钥，限定到「整集」前缀），S3 协议驱动
 *    （`aws-s3` / `aliyun-oss`）走 `post`（预签名 POST：`url` + `fields`）。
 *    **两者恰好一个非空**，客户端拿到后
 *    **自己决定传哪些文件** —— 服务端不逐个签发 URL。
 * 3. **`complete` 要带密钥材料**（加密产物）：密钥的原始字节在创作者本机，
 *    浏览器读不到任意路径，必须由上传端**主动读出来**再放进请求体。
 *    见 `docs/s01-upload.md` §3.4.5。
 */

// ────────────────────────── 类型 ──────────────────────────

/** STS 临时凭证。**只有 COS 那条路用它**（S3 侧不再签发临时凭证） */
export interface StsCredential {
  tmpSecretId: string;
  tmpSecretKey: string;
  sessionToken: string;
  /**
   * ⚠️ **签发方时钟**的 Unix 秒（不是毫秒、不做时区转换）。
   * 客户端用它算刷新时机：`expiredTime - now` 就是剩余有效期。
   */
  expiredTime: number;
}

/**
 * S3 浏览器直传的**预签名 POST**（S3 协议驱动 `aws-s3` / `aliyun-oss` 时才有值）。
 *
 * ⚠️ **`fields.key` 里的 `${filename}` 必须由客户端替换成真实文件名**，
 * 不是拼接 —— 服务端给的是字面量 `"<prefix>${filename}"`。忘了替换**不会报错**：
 * 它会在桶里创建一个**名叫 `${filename}`** 的对象，而 `complete` 的清单校验
 * 只看到「对象名不对」，定位不到漏了这一步（见 `s3-upload.ts`）。
 */
export interface PresignedPostVo {
  /** 表单 POST 的目标地址 */
  url: string;
  /** 直接塞进 FormData 的字段（含 `policy` / `x-amz-signature` / `key`） */
  fields: Record<string, string>;
}

/** `POST /admin/upload/episode/init` 的返回 */
export interface InitEpisodeUploadVo {
  episodeId: number;
  /**
   * 服务端当前生效的存储驱动。**客户端据此选 SDK，不许自己猜**
   * （`cos-upload.ts` 的 `pickUploader` 认不出来就抛错，不 fallback）。
   *
   * ⚠️ 声明成 `string` 而不是 `"tencent-cos" | "aws-s3" | "aliyun-oss"` 联合类型：
   * 换云 / 新增驱动时，类型层不能替运行层「假装排除」掉未知值 —— 未知 driver
   * 必须由 `pickUploader` 抛错暴露，而不是默默按 COS 传（那会全 403）。
   */
  driver: string;
  /**
   * 版本化前缀 `hls/{dramaId}/{episodeId}/{时间戳}-{6位随机}/`。
   *
   * ⚠️ **每次 `init` 都不同**（防 CDN 缓存混播）。所以：
   * · 前缀要在整个上传过程里**记住**，不要重复调 `init`
   * · 重新 `init` 会让已传的文件变成孤儿（而 `complete` 按**新**前缀校验）
   */
  prefix: string;
  /** `complete` 时要原样回传 */
  uploadToken: string;
  /** ⚠️ 桶名与地域**由服务端给**，不要在前端硬编码 */
  region: string;
  bucket: string;
  /**
   * COS 直传凭证。**与 `post` 恰好一个非空，由 `driver` 决定**：
   * `driver === "tencent-cos"` 时为它，S3 协议驱动（`aws-s3` / `aliyun-oss`）
   * 时为 `null`（S3 侧不再有 `AssumeRole` 临时凭证）。客户端要按 `driver`
   * 取用，不能假定它非空。
   */
  credentials: StsCredential | null;
  /**
   * S3 直传用的预签名 POST。**与 `credentials` 恰好一个非空，由 `driver` 决定**：
   * S3 协议驱动（`aws-s3` / `aliyun-oss`）时为它，`tencent-cos` 时为 `null`。
   */
  post: PresignedPostVo | null;
}

/** 密钥材料。见 `docs/s01-upload.md` §3.4.3 */
export interface KeyMaterial {
  /** 工具侧 `manifest.json` 里的 `videoId`。**仅作溯源，不参与寻址** */
  videoId?: string;
  /** 16 字节裸密钥的**标准 base64**（带 `=` padding，不是 base64url） */
  keyBase64?: string;
  /** 32 位小写裸 hex，**无 `0x` 前缀**。必须与 m3u8 里的 `IV` 一致 */
  ivHex?: string;
}

/** `POST /admin/upload/episode/complete` 的返回 */
export interface CompleteEpisodeUploadVo {
  mediaStatus: MediaStatus;
  segmentCount: number;
  durationMs: number;
  videoSize: number;
}

/** `GET /admin/upload/episode/:id/status` 的返回 */
export interface EpisodeMediaStatusVo {
  episodeId: number;
  mediaStatus: MediaStatus;
  /** 16 字节密钥的标准 base64；**未加密时为 `null`** */
  hlsKey: string | null;
  segmentCount: number;
  durationMs: number;
  videoSize: number;
  videoUrl: string | null;
  updatedAt: string;
}

/** 通用场景（封面等）的签发结果 */
export interface StsSceneVo {
  /**
   * 服务端当前生效的存储驱动（语义与 `InitEpisodeUploadVo.driver` 一致）。
   * ⚠️ 封面 / 运营位图片走的就是这条链路，漏读它 S3 环境下封面会传不上去。
   */
  driver: string;
  /**
   * ⚠️ **客户端应当写入的前缀**（`cover/{adminId}/`），**以 `/` 结尾**。
   *
   * ⚠️ **对象名由客户端定** —— 提交给 `b03-content` 的 `cover` 就是
   * `prefix + 你选的文件名`，与 `videoUrl` 存相对路径是同一套约定。
   */
  prefix: string;
  region: string;
  bucket: string;
  /**
   * COS 直传凭证。**与 `post` 恰好一个非空，由 `driver` 决定**：
   * `driver === "tencent-cos"` 时为它，S3 协议驱动（`aws-s3` / `aliyun-oss`）时为 `null`。
   */
  credentials: StsCredential | null;
  /**
   * S3 直传用的预签名 POST。**与 `credentials` 恰好一个非空，由 `driver` 决定**：
   * S3 协议驱动（`aws-s3` / `aliyun-oss`）时为它，`tencent-cos` 时为 `null`。
   */
  post: PresignedPostVo | null;
  /** 该场景的公开访问域名，没配时为 `null` */
  publicUrl: string | null;
}

// ────────────────────────── 接口 ──────────────────────────

/**
 * 对**已存在的剧集**签发上传凭证。
 *
 * ⚠️ **本接口不创建剧集记录** —— 建行是 `POST /dramas/:id/episodes` 的职责。
 * 两个入口都建行会撞 `UNIQUE(dramaId, epNo)`。
 */
export const initEpisodeUpload = (episodeId: number) =>
  http.request<ApiResult<InitEpisodeUploadVo>>(
    "post",
    "/api/admin/upload/episode/init",
    { data: { episodeId } }
  );

/**
 * 校验切片完整性。通过则把该集置为 `READY`。
 *
 * ⚠️ 失败时**也是 HTTP 200**，`code` 非 0，`data` 里带 `mediaStatus: INVALID`
 * 与 `missing` 列表（缺哪些切片）—— 客户端据此**补传**，不必整个目录重传。
 *
 * ⚠️ `key` 的传法：**加密产物必填、未加密产物必须不传**。
 * 这条「⇔」由服务端按 **m3u8 里有没有 `EXT-X-KEY`** 判定 ——
 * 两边不一致时分别报 `10416` / `10417`。
 */
export const completeEpisodeUpload = (uploadToken: string, key?: KeyMaterial) =>
  http.request<ApiResult<CompleteEpisodeUploadVo>>(
    "post",
    "/api/admin/upload/episode/complete",
    { data: key ? { uploadToken, key } : { uploadToken } }
  );

/** 查询该集的媒体状态。归属校验同 `init`（不是自己的 → `10408`） */
export const episodeMediaStatus = (episodeId: number) =>
  http.request<ApiResult<EpisodeMediaStatusVo>>(
    "get",
    `/api/admin/upload/episode/${episodeId}/status`
  );

/**
 * 通用场景凭证（封面图等）。`scene` 合法性由服务端判（`10403`）。
 *
 * ⚠️ `contentType` / `size` 是**客户端申报**的声明字段 —— 服务端看不到字节，
 * 这条只能防笔误，不是安全边界（真正的边界是凭证的 policy）。
 */
export const signAdminScene = (data: {
  scene: string;
  contentType: string;
  size: number;
}) =>
  http.request<ApiResult<StsSceneVo>>("post", "/api/admin/upload/sts", {
    data
  });
