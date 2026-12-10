/**
 * 当前支持的存储驱动（一个部署环境固定一种，见 `storage-profile.ts`）。
 *
 * ⚠️ **定义在本文件（零 import）**：`storage-profile.ts` 从这里 import 并
 * re-export，消费方 import 路径不变；而 driver / `ObjectStorage` 又都要用它，
 * 类型模块零依赖是解开「先有鸡还是先有蛋」的唯一办法。
 */
export type StorageDriver = 'tencent-cos' | 'aws-s3' | 'aliyun-oss';

/** 走 **S3 兼容协议**的两个 driver（复用同一份寻址 / 签名 / 数据面实现） */
export type S3CompatibleDriver = 'aws-s3' | 'aliyun-oss';

/**
 * 是否是 S3 兼容协议的 driver —— **窄化判据的唯一实现**。
 *
 * ⚠️ 调用方一律用它分流，不要自己写 `d === 'aws-s3'`：新增第三个 S3 协议云时，
 * 漏改一处分支的表现是「走 COS 的 STS 通道」—— 拿空 `appId` 拼出一张
 * `qcs::cos:...:uid/:bucket/...` 的 policy，服务端看起来一切正常，
 * 客户端每个请求都 403。
 */
export function isS3CompatibleDriver(d: StorageDriver): d is S3CompatibleDriver {
  return d === 'aws-s3' || d === 'aliyun-oss';
}

/**
 * 从环境变量读出的 COS 配置。
 *
 * ⚠️ 导出它是为了让**测试与调用方共用同一个判定**：
 * e2e 里判断"这台机器能不能跑依赖 COS 的用例"必须与 `CosService` 的
 * 判定完全同源，否则 `COS_BUCKET=" "` 这类输入会让测试以为可用、
 * 而服务以为不可用 —— 用例会以一个看起来像"功能坏了"的方式失败。
 *
 * ⚠️ **定义在本文件（`storage.types.ts`，零 import）**，而不是 driver 或
 * `cos.service.ts`：driver 要 `implements ObjectStorage`，而 `ObjectStorage`
 * 又用 `CosConfig` 拼 `StorageDriverConfig` —— 定义放在任何一侧都会形成
 * 「先有鸡还是先有蛋」。类型模块零依赖是解开这个环的唯一办法。
 *
 * ⚠️ **缺任一项就整体算未配置**（不是部分可用）—— 判定口径在 `readCosConfig`。
 */
export interface CosConfig {
  region: string;
  bucket: string;
  appId: string;
  secretId: string;
  secretKey: string;
}

/** `listObjects` 的返回项。只保留调用方用得到的字段 */
export interface CosObjectInfo {
  /** 完整对象键，如 `hls/12/88/1790000000000/seg_0000.ts` */
  key: string;
  /** 字节数 */
  size: number;
  lastModified: string;
}

/**
 * 对象存储的**数据面**接口 —— 三个 driver 的唯一契约。
 *
 * ## 为什么必须抽这一层
 *
 * `s01-upload`（读 m3u8 / ListObjects / 删泄漏对象）与 `c05-play`（读 m3u8
 * 改写下发）共用同一组操作。如果海外部署走 S3 时另起一条实现，
 * 立刻会变成「两份错误处理、两份分页逻辑、两份桶配置」——
 * `s01-upload` §0.3 早就为 COS 记过这笔账（当时就是拒绝「两处各起一个客户端」）。
 *
 * ## ⚠️ 实现方必须逐字保持的三条语义（换 driver 不许变形）
 *
 * | 方法 | 必须保持的语义 | 破坏后果 |
 * |---|---|---|
 * | `getObject(key, {maxBytes})` | 靠 **HTTP Range** 只读 `maxBytes + 1` 字节 | 「先看 Size 再整个读」是先检查后使用，几 GB 对象会 **OOM 整进程** |
 * | `listObjects(prefix)` | **必须分页**，且跳过以 `/` 结尾的目录占位对象 | 截断的清单会让「校验 4：切片齐全」**静默通过** |
 * | `headObject(key)` | 不存在返回 `null`（不抛） | 「封面还没传」这个**正常状态**会表现成服务端错误 |
 *
 * ## ⚠️ `getSignedUrl` **必须是同步的**
 *
 * 它被塞进 `rewritePlaylist` 的同步 `signUrl` 回调（`common/play/slice-url.ts`）。
 * 换成 `async` 会让 `.map()` 回调变成 async，产物变成 `[object Promise]...`
 * ——每一行都是废的，但看起来「有内容」。
 *
 * 这条约束正是 **AWS 侧要自己实现 SigV4 预签名**的原因：AWS SDK v3 的
 * `getSignedUrl()` / `SignatureV4.presign()` 都返回 Promise（见 P2-1）。
 */
export interface ObjectStorage {
  /** driver 标识，供 `StsService` / `feedback-image` 分流 */
  readonly driver: StorageDriver;
  readonly region: string;
  readonly bucket: string;
  /** 是否已配置。**不要在业务代码里用它做分支** —— 直接调方法，让 10414 抛出来 */
  readonly configured: boolean;
  getSignedUrl(key: string, expires?: number): string;
  getObject(key: string, opts?: { maxBytes?: number }): Promise<Buffer>;
  tryGetObject(key: string, opts?: { maxBytes?: number }): Promise<Buffer | null>;
  listObjects(prefix: string): Promise<CosObjectInfo[]>;
  headObject(key: string): Promise<{ size: number } | null>;
  putObject(
    key: string,
    body: Buffer | string,
    contentType?: string,
  ): Promise<void>;
  deleteObject(key: string): Promise<void>;
}

/** 三个 driver 的构造入参：**解析好的配置**，不是 `process.env` */
export type StorageDriverConfig =
  | ({ driver: 'tencent-cos' } & CosConfig)
  | {
      driver: 'aws-s3';
      region: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      /** 自定义端点（MinIO / R2），空 = AWS 官方端点 */
      endpoint: string;
    }
  | {
      driver: 'aliyun-oss';
      region: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      /**
       * 派生端点 `https://s3.oss-{region}.aliyuncs.com`，**必非空**。
       *
       * ⚠️ OSS 的 S3 兼容协议**只支持虚拟主机风格**，且端点不接受环境变量
       * （见决策 A5：预签名 URL 与浏览器直传必须走公网端点）。空值意味着
       * 配置解析 / driver 分派有 bug —— driver 必须把它当「未配置」而不是
       * 退化成 AWS 官方端点。
       */
      endpoint: string;
    };
