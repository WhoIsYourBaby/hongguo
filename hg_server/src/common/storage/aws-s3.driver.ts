import { Logger } from '@nestjs/common';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';

import { presignS3GetUrl } from './sigv4-presign.js';
import { resolveS3Target } from './s3-target.js';
import type {
  CosObjectInfo,
  ObjectStorage,
  S3CompatibleDriver,
  StorageDriverConfig,
} from './storage.types.js';

/**
 * S3 单次 `ListObjectsV2` 的上限。**必须分页，理由见 `listObjects`**
 * （与 COS 侧同值，理由相同）
 */
const MAX_KEYS_PER_PAGE = 1000;

/** 分页安全上限。防的是「前缀写错成桶根」这类情况下的无界循环 */
const MAX_LIST_PAGES = 100;

type S3Config = Extract<StorageDriverConfig, { driver: S3CompatibleDriver }>;

/**
 * 「配置齐全」判据 —— 缺任一项就整体算未配置（不是部分可用），
 * 与 `readCosConfig` 同一口径。
 *
 * ⚠️ **`aliyun-oss` 额外要求端点非空，这一条是防静默跨云的**：
 * 端点由 region 派生，值缺失说明配置解析 / driver 分派有 bug。此时若只按
 * region/bucket/密钥判「就绪」，`new S3Client({ region, credentials })`
 * **不传 endpoint** 会打向 `s3.<region>.amazonaws.com` —— 签名合法、网络可达，
 * 只是把对象读写到了 AWS 上。那是最难发现的一类事故（自检甚至可能是绿的），
 * 所以宁可在这里判未配置（调用时抛 `10414`）。
 *
 * ⚠️ `aws-s3` 的空端点是**合法**的（= AWS 官方端点），不能套用上面这条。
 */
function isReadyConfig(config: S3Config, driver: S3CompatibleDriver): boolean {
  return (
    config.region.trim() !== '' &&
    config.bucket.trim() !== '' &&
    config.accessKeyId.trim() !== '' &&
    config.secretAccessKey.trim() !== '' &&
    (driver === 'aws-s3' || config.endpoint.trim() !== '')
  );
}

/**
 * 对象存储访问（**S3 兼容协议**：`aws-s3` 与 `aliyun-oss` 两个 driver 共用一份实现）。
 * 与 `TencentCosDriver` 是同一个 `ObjectStorage` 契约下的两个实现，
 * 数据面语义**逐条等价**。
 *
 * ⚠️ **命名让步**：文件 / 类名仍叫 `AwsS3Driver`（历史方案文档大量引用），
 * 但行为上承载两个 S3 协议 driver。实现内所有 AWS 专属逻辑都必须按
 * `driver` 分支（目前只有寻址与 `S3Client` 构造两处）；将来再出现第三朵
 * S3 协议云时再统一改名。
 *
 * ⚠️ **`driver` 由构造入参显式传入，不从 config 推断**：`CosService` 在
 * 配置不完整时传 `null` config，而「当前是哪个 driver」必须照样能答对 ——
 * 否则未配置的阿里云部署会被报成 `aws-s3`，页面/日志全都在说另一朵云。
 *
 * ⚠️ 本类是 `CosService`（`@Global` 的 `CommonModule` 导出的 DI 令牌）的
 * **实现体**，由 `CosService` 手动 `new`，自身**不是 DI 令牌** ——
 * 所以这里没有 `@Injectable()`。
 *
 * ⚠️ **配置以构造入参传入**（不是自己读 `process.env`）：同一个进程里可能要
 * 按 profile 造不同 driver，而 env 只有一个。读 env 是**进程级绑定**，
 * 留在 `CosService` 那一层（与 `TencentCosDriver` 同一理由）。
 *
 * ⚠️ **签名必须同步算**（`getSignedUrl` 不能用 AWS SDK 的
 * `getSignedUrl()` / `SignatureV4.presign()`，它们都返回 Promise）——
 * 切片签名回调是同步的，换成异步会让 `rewritePlaylist` 的 `.map()` 产物
 * 变成 `[object Promise]...`。所以走 P2-1 的 `presignS3GetUrl`。
 */
export class AwsS3Driver implements ObjectStorage {
  private readonly logger = new Logger(AwsS3Driver.name);
  private readonly client: S3Client | null;

  /** `aws-s3` 或 `aliyun-oss`，由配置层决定，进程内不变 */
  readonly driver: S3CompatibleDriver;
  readonly region: string;
  readonly bucket: string;
  /**
   * 访问端点。
   * · `aws-s3`：自定义端点（MinIO / R2），空串 = AWS 官方端点；
   * · `aliyun-oss`：派生端点（**必非空**，空值按未配置处理，见下）。
   */
  readonly endpoint: string;

  /**
   * ⚠️ 服务端自己的密钥，**仅供 SigV4 签名用**，绝不外泄
   * （不进返回值、不进日志、不进错误信息）。
   */
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;

  constructor(driver: S3CompatibleDriver, config: S3Config | null) {
    this.driver = driver;
    this.region = config?.region ?? '';
    this.bucket = config?.bucket ?? '';
    this.endpoint = config?.endpoint ?? '';
    this.accessKeyId = config?.accessKeyId ?? '';
    this.secretAccessKey = config?.secretAccessKey ?? '';

    if (config === null || !isReadyConfig(config, driver)) {
      this.client = null;
    } else if (driver === 'aliyun-oss') {
      this.client = new S3Client({
        region: config.region,
        // ⚠️ 显式传凭据：不显式的话 SDK 会去读 ~/.aws/credentials 或
        //    实例角色，于是「本地能跑、线上跑的是另一个账号」——
        //    这类差异只在真桶上暴露
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
        // ⚠️ **OSS 只支持虚拟主机风格寻址**，所以绝不能 path-style。
        endpoint: config.endpoint,
        forcePathStyle: false,
        // ⚠️ 决策 A7：AWS SDK v3 默认给 PutObject 加
        //    `x-amz-sdk-checksum-algorithm: CRC32` / `x-amz-checksum-crc32`
        //    （实测 @aws-sdk/client-s3@3.1150）。OSS 的兼容层不保证接受这两个头，
        //    而它们**不影响签名形状** —— 失败只发生在真实 PUT 上（403/400），
        //    服务端看起来一切正常。这两个选项把默认校验关到「协议要求才加」。
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    } else {
      this.client = new S3Client({
        region: config.region,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
        // 自定义端点（MinIO）必须 path-style：它通常不做虚拟主机风格的
        // DNS 解析（`<bucket>.minio.local` 根本不存在）
        ...(config.endpoint.trim()
          ? { endpoint: config.endpoint, forcePathStyle: true }
          : {}),
      });
    }
  }

  /** 是否已配置。**不要在业务代码里用它做分支** —— 直接调方法，让 10414 抛出来 */
  get configured(): boolean {
    return this.client !== null;
  }

  /**
   * 未配置时抛业务错误（`10414`，与 COS 侧**同一个码** —— 消费方按
   * 「对象存储没配」这一件事处理，不关心是哪朵云）。
   */
  private assertConfigured(): S3Client {
    if (!this.client) throw new BizException(EC.OBJECT_STORAGE_NOT_CONFIGURED);
    return this.client;
  }

  /**
   * 预签名的寻址参数。推导本身在 `resolveS3Target`（`s3-target.ts`，
   * **与 `StsService.signPresignedPost` / `feedback-image` 共用同一份**，
   * 见那里的说明）；这里只把 `bucketInPath` 落成实际的 `resourcePath`。
   */
  private presignTarget(key: string): {
    host: string;
    scheme: 'http' | 'https';
    /** 不带前导 `/`；path-style 时把 bucket 拼在最前面 */
    resourcePath: string;
  } {
    const target = resolveS3Target({
      driver: this.driver,
      region: this.region,
      bucket: this.bucket,
      endpoint: this.endpoint,
    });

    return {
      host: target.host,
      scheme: target.scheme,
      resourcePath: target.bucketInPath ? `${this.bucket}/${key}` : key,
    };
  }

  /**
   * 生成一个**带签名的下载地址**（S3 SigV4 预签名 URL）。
   *
   * ⚠️ **同步**（见类注释）。有效期由 `X-Amz-Expires` 决定，SigV4 上限 7 天，
   * 这里夹到 604800 秒，避免超限的 URL 被 S3 直接拒（那种 URL 看起来完全正常）。
   */
  getSignedUrl(key: string, expires = 7200): string {
    this.assertConfigured();

    const target = this.presignTarget(key);
    return presignS3GetUrl({
      ...target,
      region: this.region,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      expiresIn: Math.min(expires, 604_800),
    });
  }

  /**
   * 读取对象内容。对象不存在时**抛错**（调用方要「不存在就换条路」的语义请用
   * `tryGetObject`）。
   *
   * ⚠️ **`maxBytes` 给了就真的只读那么多，靠 HTTP `Range` 而不是靠"先看一眼大小"。**
   * 「先用清单里的 `Size` 判一下、再整个读进来」是**先检查后使用**：两次调用之间
   * 对象可以被覆盖，于是那次检查形同虚设，而后果是把一个几 GB 的对象读进内存
   * —— **OOM 是全局异常过滤器兜不住的，那是整进程死**（理由与 COS 侧逐字相同）。
   */
  async getObject(key: string, opts: { maxBytes?: number } = {}): Promise<Buffer> {
    const client = this.assertConfigured();
    const { maxBytes } = opts;

    const data = await client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        // `bytes=0-N` 是**闭区间**，所以最多拿到 N+1 字节 —— 多出的那 1 字节
        // 正是"还有更多"的信号
        ...(maxBytes === undefined ? {} : { Range: `bytes=0-${maxBytes}` }),
      }),
    );

    const body = data.Body;
    if (body === undefined || body === null) {
      throw new Error(`S3 返回了空 Body：key=${key}`);
    }
    // ⚠️ `Body` 是**流**（Node 下是 Readable），必须读成 Buffer ——
    //    下游的 `.length` 判断与 m3u8 解析都依赖这一点
    return readBodyToBuffer(body);
  }

  /**
   * 读取对象，**不存在时返回 `null`**（不抛错）。
   *
   * ⚠️ **只认 `NoSuchKey`**（S3 的 `getObject` 对不存在的 key 返回它）——
   * 把 404 一律吞掉会让桶不存在 / 密钥错这类**配置事故**伪装成
   * 「文件没传」，掩盖真正的错因。
   */
  async tryGetObject(
    key: string,
    opts: { maxBytes?: number } = {},
  ): Promise<Buffer | null> {
    try {
      return await this.getObject(key, opts);
    } catch (e) {
      if (isNoSuchKey(e)) return null;
      throw e;
    }
  }

  /**
   * 列出前缀下的全部对象。
   *
   * ⚠️ **必须分页，`MaxKeys` 一次最多 1000。**
   * 不分页的话，「校验 4：m3u8 引用的每个 ts 都已上传」会在切片数超过 1000 时
   * **静默通过** —— 拿到的清单被截断，引用不到的切片被判为"缺失"或反之，
   * 而 1000 个切片（约 30 分钟视频）并不罕见。这类失败不报错，只是校验失去意义。
   */
  async listObjects(prefix: string): Promise<CosObjectInfo[]> {
    const client = this.assertConfigured();
    const out: CosObjectInfo[] = [];
    let continuationToken: string | undefined;

    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const data = await client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          MaxKeys: MAX_KEYS_PER_PAGE,
          ContinuationToken: continuationToken,
        }),
      );

      for (const item of data.Contents ?? []) {
        const key = item.Key;
        if (key === undefined) continue;
        // 目录占位对象（key 以 `/` 结尾、Size 为 0）不是文件，混进清单会
        // 让「至少 1 个 .ts」这类判断出现假阳性
        if (key.endsWith('/')) continue;
        out.push({
          key,
          size: Number(item.Size ?? 0),
          lastModified: item.LastModified
            ? new Date(item.LastModified).toISOString()
            : '',
        });
      }

      if (!data.IsTruncated) return out;

      continuationToken = data.NextContinuationToken;
      if (!continuationToken) {
        // 截断了却没给 token：再取一页会拿到同样的内容 → 无界循环。
        // 宁可少列也不能挂住进程。
        this.logger.error(
          `S3 ListObjectsV2 截断但未返回 NextContinuationToken，清单可能不完整：prefix=${prefix}`,
        );
        return out;
      }
    }

    throw new Error(
      `S3 ListObjectsV2 分页超过 ${MAX_LIST_PAGES} 页，疑似前缀错误：prefix=${prefix}`,
    );
  }

  /**
   * 只取对象的元信息（**不下载内容**）。对象不存在时返回 `null`。
   *
   * ⚠️ **「不存在」的判定与 `getObject` 不是同一个**：HEAD 请求没有响应体，
   * S3 只能返回泛化的 `NotFound`（`$metadata.httpStatusCode === 404`），
   * 拿不到 `getObject` 那样的 `NoSuchKey`。两者共用会让封面校验永远不成立。
   */
  async headObject(key: string): Promise<{ size: number } | null> {
    const client = this.assertConfigured();

    try {
      const data = await client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return { size: Number(data.ContentLength ?? 0) };
    } catch (e) {
      if (isHeadNotFound(e)) return null;
      throw e;
    }
  }

  /** 写入对象。**上传链路用不到它**（客户端直传），密钥导入等运维场景用 */
  async putObject(
    key: string,
    body: Buffer | string,
    contentType?: string,
  ): Promise<void> {
    const client = this.assertConfigured();

    await client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ...(contentType ? { ContentType: contentType } : {}),
      }),
    );
  }

  /**
   * 删除对象。
   *
   * ⚠️ **不是可选的** —— 校验 12 要求发现上传清单里有 `*.key` 时
   * 「**删除 + 拒绝**」；不删的话密钥就静静躺在 CDN 加速的 `hls/` 前缀下。
   */
  async deleteObject(key: string): Promise<void> {
    const client = this.assertConfigured();

    await client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

/**
 * 把 `GetObject` 的 `Body` 读成 Buffer。
 *
 * ⚠️ SDK 在 Node 下给的是 Readable 流（挂了 `transformToByteArray`）；
 * 但类型是联合类型，也可能直接给 `Uint8Array`（其它运行时 / 桩）。
 * 三种形态都要吃下，且**保证下游拿到的一定是 Buffer** ——
 * m3u8 的解析与 `.length` 判断都依赖这一点。
 */
async function readBodyToBuffer(body: unknown): Promise<Buffer> {
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);

  const withTransform = body as { transformToByteArray?: () => Promise<Uint8Array> };
  if (typeof withTransform.transformToByteArray === 'function') {
    return Buffer.from(await withTransform.transformToByteArray());
  }

  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * 对象不存在（**`getObject` 用**）。
 *
 * ⚠️ **只认 `NoSuchKey`，不认 404** —— 那个 404 也可能是桶不存在，那属于配置
 * 错误，不该被当成「文件没传」吞掉（与 COS 侧的 `isNoSuchKey` 同一口径）。
 */
function isNoSuchKey(e: unknown): boolean {
  return (e as { name?: unknown })?.name === 'NoSuchKey';
}

/**
 * 对象不存在（**`headObject` 专用**）。
 *
 * ⚠️ HEAD 请求没有响应体，S3 拿不到 `<Code>NoSuchKey</Code>`，返回的是
 * `NotFound` + `$metadata.httpStatusCode === 404`。这与 `getObject` 的行为
 * **不一样**，所以不能共用同一个判定。
 *
 * 代价：桶名配错时同样是 404，会被当成「对象不存在」。接受它 —— 反过来的话，
 * 「封面还没传」这个**正常状态**会表现成服务端错误（与 COS 侧同一取舍）。
 */
function isHeadNotFound(e: unknown): boolean {
  if ((e as { name?: unknown })?.name === 'NotFound') return true;
  return (e as { $metadata?: { httpStatusCode?: unknown } })?.$metadata
    ?.httpStatusCode === 404;
}
