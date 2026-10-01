import { Injectable, Logger } from '@nestjs/common';
import COS from 'cos-nodejs-sdk-v5';

import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';

/** `listObjects` 的返回项。只保留调用方用得到的字段 */
export interface CosObjectInfo {
  /** 完整对象键，如 `hls/12/88/1790000000000/seg_0000.ts` */
  key: string;
  /** 字节数 */
  size: number;
  lastModified: string;
}

/**
 * 从环境变量读出 COS 配置。**缺任一项就整体算未配置**（不是部分可用）。
 *
 * ⚠️ 导出它是为了让**测试与调用方共用同一个判定**：
 * e2e 里判断"这台机器能不能跑依赖 COS 的用例"必须与 `CosService` 的
 * 判定完全同源，否则 `COS_BUCKET=" "` 这类输入会让测试以为可用、
 * 而服务以为不可用 —— 用例会以一个看起来像"功能坏了"的方式失败。
 */
export interface CosConfig {
  region: string;
  bucket: string;
  secretId: string;
  secretKey: string;
}

export function readCosConfig(
  env: NodeJS.ProcessEnv = process.env,
): CosConfig | null {
  const region = readEnv(env, 'COS_REGION');
  const bucket = readEnv(env, 'COS_BUCKET');
  const secretId = readEnv(env, 'COS_SECRET_ID');
  const secretKey = readEnv(env, 'COS_SECRET_KEY');

  if (!region || !bucket || !secretId || !secretKey) return null;
  return { region, bucket, secretId, secretKey };
}

/** COS 单次 `ListObjects` 的上限。**必须分页，理由见 `listObjects`** */
const MAX_KEYS_PER_PAGE = 1000;

/** 分页安全上限。防的是「前缀写错成桶根」这类情况下的无界循环 */
const MAX_LIST_PAGES = 100;

/**
 * 对象存储访问。**全项目唯一的 COS 客户端**。
 *
 * 由 `@Global` 的 `CommonModule` 导出，`s01-upload` 与 `c05-play` 直接注入
 * （见 `s01-upload` 0.3）。两处各起一个客户端会变成两份 SDK 初始化、
 * 两份错误处理、两份桶配置，迟早漂移。
 *
 * ⚠️ **本服务只碰切片与播放列表，不碰密钥。**
 * 切片密钥存在 `drama_episode.hls_key` 列里（见 `s01-upload` 0.1），
 * 早期设计里那个 `keys/` 前缀已废弃 —— 所以这里没有任何密钥相关的方法。
 *
 * ⚠️ 用的是**服务端自己的密钥**（`COS_SECRET_ID/KEY`），作用域是桶级。
 * 签发给客户端的是**限定到单个对象的预签名 URL**（见 `getSignedPutUrl`）——
 * 那是从这把密钥派生的、用完即弃的授权，不是另一套密钥。
 */
@Injectable()
export class CosService {
  private readonly logger = new Logger(CosService.name);
  private readonly client: COS | null;

  readonly region: string;
  readonly bucket: string;

  constructor() {
    // 环境变量在**构造时**读一次。运行中变更不会生效，这是刻意的：
    // 读一半旧一半新会产生「桶 A 写、桶 B 读」这种极难排查的状态。
    const config = readCosConfig();

    this.region = config?.region ?? '';
    this.bucket = config?.bucket ?? '';

    if (config) {
      this.client = new COS({
        SecretId: config.secretId,
        SecretKey: config.secretKey,
      });
    } else {
      this.client = null;
      // ⚠️ 不抛错。**本地开发没配桶是常态**，启动就崩会逼着所有人先配 COS 才能
      //    跑任何一个接口。改由调用时抛 `10414`（见 `assertConfigured`），
      //    只让真正需要对象存储的接口报错。
      //    生产环境另有一道：`bootstrap.ts` 的 assertProductionConfig 直接拒绝启动。
      this.logger.warn(
        'COS 未配置（COS_REGION / COS_BUCKET / COS_SECRET_ID / COS_SECRET_KEY 需全部就位），' +
          '需要对象存储的接口将返回 10414',
      );
    }
  }

  /**
   * 生成一个**带签名的下载地址**（COS 预签名 URL）。
   *
   * ⚠️ **这是没有 CDN 时的兜底**：桶是私有读写，切片地址必须带签名才取得到。
   * 配了 CDN 就走 CDN 签名（有边缘缓存、带宽更便宜），
   * 没配就走这里 —— 开发/演示环境不必为了跑通播放去配一个 CDN。
   *
   * ⚠️ **`getObjectUrl` 是同步的**（callback 参数可选、直接返回 URL），
   * 所以能用在 `rewritePlaylist` 那个同步的 `signUrl` 回调里 ——
   * 换成异步 API 会让 `.map()` 回调变成 async，产物变成
   * `[object Promise]...`（每一行都是废的，但看起来"有内容"）。
   *
   * @param expires 有效期（秒）。⚠️ 与 CDN 那边不同：**这里由代码决定**
   *                （COS 的签名把过期时刻算进签名里），所以这个参数是有效的
   */
  getSignedUrl(key: string, expires = 7200): string {
    const cos = this.assertConfigured();
    return cos.getObjectUrl({
      Bucket: this.bucket,
      Region: this.region,
      Key: key,
      Sign: true,
      Expires: expires,
    });
  }

  /**
   * 生成一个**限定到单个对象的写入授权**（预签名 PUT URL）。
   *
   * 客户端拿它直接 `PUT` 字节到 COS，服务端不中转文件（见 `s01-upload` 6.1）。
   *
   * ## ⚠️ 这是上传侧的唯一凭证机制，它取代了早先的 STS 临时密钥
   *
   * 早先走 `qcloud-cos-sts` 签发**前缀级**的临时密钥（`hls/{dramaId}/{episodeId}/*`）。
   * 换掉的理由：多两个环境变量、生产要建子账号、浏览器要装 `cos-js-sdk-v5`、
   * 而且**签出去就吊销不了**。预签名 URL 没这些问题，且授权粒度更细：
   *
   * | | STS 临时密钥 | 预签名 PUT URL |
   * |---|---|---|
   * | 作用域 | 前缀（整个目录） | **单个对象** |
   * | 动作 | PutObject + 三个 Multipart* | **只有 PutObject** |
   * | 读取/删除 | 靠 policy 显式不给 | **结构上就不存在** |
   * | 吊销 | ❌ 无接口 | 过期即失效 |
   *
   * 所以「换个 key 去 PUT」「拿它 GET」「拿它 DELETE」都会被 COS 拒 ——
   * 不是因为 policy 写对了，而是因为**签名里只有一个 key、一个方法**。
   *
   * ## ⚠️ 签名只覆盖 key 与有效期，**不覆盖 `Content-Type`**
   *
   * 没有传 `Headers`，所以客户端 PUT 时可以带任意 `Content-Type`，COS 不校验。
   * 这对切片无所谓（CDN 的缓存策略按**扩展名**判，见 6.9），
   * 但如果哪天要按 Content-Type 做安全判定，必须把它签进去 ——
   * 那时的表现会是「客户端漏传头就 403」，而不是静默放过。
   *
   * ⚠️ **同步**，与 `getSignedUrl` 同理（`getObjectUrl` 本身同步返回）。
   * 上传侧一次要签几十条，同步意味着**零网络往返**。
   */
  getSignedPutUrl(key: string, expires: number): string {
    const cos = this.assertConfigured();
    return cos.getObjectUrl({
      Bucket: this.bucket,
      Region: this.region,
      Key: key,
      Sign: true,
      // ⚠️ 少了它签出来的是 GET 授权：客户端 `PUT` 会 403，
      //    而 URL 看起来完全正常 —— 这类错误只能靠集成测试发现
      Method: 'PUT',
      Expires: expires,
    });
  }

  /** 是否已配置。**不要在业务代码里用它做分支** —— 直接调方法，让 10414 抛出来 */
  get configured(): boolean {
    return this.client !== null;
  }

  /**
   * 未配置时抛业务错误。
   *
   * ⚠️ 这里用 `10414`（s01 区间）而不是一个框架错误：`common/` 抛模块错误码
   * 是有意在 `s01-upload` 0.3 定下的 —— 该服务的两个消费方里，
   * 只有上传模块会真的在未配置状态下被调用（`c05-play` 的播放链路在生产
   * 必配 COS，否则 `assertProductionConfig` 已经拒绝启动了）。
   * 让失败**响亮且可读**比让分层好看更重要。
   */
  private assertConfigured(): COS {
    if (!this.client) throw new BizException(EC.OBJECT_STORAGE_NOT_CONFIGURED);
    return this.client;
  }

  /**
   * 读取对象内容。对象不存在时**抛错**（调用方要「不存在就换条路」的语义请用 `tryGetObject`）。
   *
   * ⚠️ **`maxBytes` 给了就真的只读那么多，靠 HTTP `Range` 而不是靠"先看一眼大小"。**
   *
   * 「先用 `ListObjects` 拿到的 `Size` 判一下、再整个读进来」是**先检查后使用**：
   * 两次调用之间对象可以被覆盖（预签名 PUT URL 在 30 分钟有效期内可重复写，
   * 见 `s01-upload` 6.2），于是那次检查形同虚设，而后果是把一个几 GB 的对象
   * 读进内存 —— **OOM 是全局异常过滤器兜不住的，那是整进程死**。
   *
   * 带 `Range` 之后读到的字节数**由这次请求自己**决定，与之前看过什么无关。
   * 代价是对象超限时返回的是 `maxBytes + 1` 个字节（不是完整内容），
   * 调用方据此判「超限」—— 见 `upload.service.ts` 的 `readPlaylist`。
   */
  async getObject(key: string, opts: { maxBytes?: number } = {}): Promise<Buffer> {
    const cos = this.assertConfigured();
    const { maxBytes } = opts;

    const data = await new Promise<COS.GetObjectResult>((resolve, reject) => {
      cos.getObject(
        {
          Bucket: this.bucket,
          Region: this.region,
          Key: key,
          // `bytes=0-N` 是**闭区间**，所以最多拿到 N+1 字节 —— 多出的那 1 字节
          // 正是"还有更多"的信号
          ...(maxBytes === undefined
            ? {}
            : { Range: `bytes=0-${maxBytes}` }),
        },
        (err, res) => (err ? reject(toError(err)) : resolve(res)),
      );
    });

    // ⚠️ `Body` 的类型声明是 `Buffer`，但走 HTTP 适配器时实测可能是
    //    `Uint8Array`。`Buffer.from` 对两者都安全，且保证下游拿到的一定是
    //    Buffer —— m3u8 的解析与 `.length` 判断都依赖这一点。
    const body = data.Body;
    if (body === undefined || body === null) {
      throw new Error(`COS 返回了空 Body：key=${key}`);
    }
    return Buffer.isBuffer(body) ? body : Buffer.from(body as Uint8Array);
  }

  /**
   * 读取对象，**不存在时返回 `null`**（不抛错）。
   *
   * 校验「index.m3u8 存在吗」用它，比 catch 一个异常再判类型干净。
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
    const cos = this.assertConfigured();
    const out: CosObjectInfo[] = [];
    let marker: string | undefined;

    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const data = await new Promise<COS.GetBucketResult>((resolve, reject) => {
        cos.getBucket(
          {
            Bucket: this.bucket,
            Region: this.region,
            Prefix: prefix,
            Marker: marker,
            MaxKeys: MAX_KEYS_PER_PAGE,
          },
          (err, res) => (err ? reject(toError(err)) : resolve(res)),
        );
      });

      for (const item of data.Contents ?? []) {
        // 目录占位对象（key 以 `/` 结尾、Size 为 0）不是文件，混进清单会
        // 让「至少 1 个 .ts」这类判断出现假阳性
        if (item.Key.endsWith('/')) continue;
        out.push({
          key: item.Key,
          size: Number(item.Size ?? 0),
          lastModified: item.LastModified ?? '',
        });
      }

      // `IsTruncated` 是字符串 `'true'` / `'false'`，不是布尔 —— SDK 的类型
      // 声明写的是 boolean，实测是字符串。用宽松比较，别用 `=== true`。
      const truncated = String(data.IsTruncated) === 'true';
      if (!truncated) return out;

      marker = data.NextMarker;
      if (!marker) {
        // 截断了却没给 marker：再取一页会拿到同样的内容 → 无界循环。
        // 宁可少列也不能挂住进程。
        this.logger.error(
          `COS ListObjects 截断但未返回 NextMarker，清单可能不完整：prefix=${prefix}`,
        );
        return out;
      }
    }

    throw new Error(
      `COS ListObjects 分页超过 ${MAX_LIST_PAGES} 页，疑似前缀错误：prefix=${prefix}`,
    );
  }

  /**
   * 只取对象的元信息（**不下载内容**）。对象不存在时返回 `null`。
   *
   * ⚠️ 存在的理由：`b03-content` 的 `20403 请先上传封面` 需要一个
   * 「这个对象真的存在吗」的判断，而封面图**没有 complete 步骤** ——
   * 服务端手里没有任何「已上传」的记录，只能问 COS。
   *
   * **不能用 `tryGetObject` 代替**：那会把整个对象读下来，
   * 而封面是图片、可能几 MB —— 只为判一个存在性就把它读进内存是浪费，
   * 且在批量校验时会被放大。
   */
  async headObject(key: string): Promise<{ size: number } | null> {
    const cos = this.assertConfigured();

    try {
      const data = await new Promise<COS.HeadObjectResult>((resolve, reject) => {
        cos.headObject(
          { Bucket: this.bucket, Region: this.region, Key: key },
          (err, res) => (err ? reject(toError(err)) : resolve(res)),
        );
      });
      return { size: Number(data.headers?.['content-length'] ?? 0) };
    } catch (e) {
      // ⚠️ 用 `isHeadNotFound` 而不是 `isNoSuchKey` —— 两者对 HEAD 的
      //    实际返回码不同（见该函数的说明，已实测）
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
    const cos = this.assertConfigured();

    await new Promise<void>((resolve, reject) => {
      cos.putObject(
        {
          Bucket: this.bucket,
          Region: this.region,
          Key: key,
          Body: body,
          ...(contentType ? { ContentType: contentType } : {}),
        },
        (err) => (err ? reject(toError(err)) : resolve()),
      );
    });
  }

  /**
   * 删除对象。
   *
   * ⚠️ **不是可选的** —— `s01-upload` 校验 12 要求发现上传清单里有 `*.key`
   * 时「**删除 + 拒绝**」。不删的话密钥就静静躺在 CDN 加速的 `hls/` 前缀下，
   * 而且客户端**拿不到删除授权**（预签名 URL 只签 PUT，见 6.2），
   * 重试时同一个 `prefix` 会永远命中同一条错误。
   */
  async deleteObject(key: string): Promise<void> {
    const cos = this.assertConfigured();

    await new Promise<void>((resolve, reject) => {
      cos.deleteObject(
        { Bucket: this.bucket, Region: this.region, Key: key },
        (err) => (err ? reject(toError(err)) : resolve()),
      );
    });
  }
}

function readEnv(env: NodeJS.ProcessEnv, name: string): string {
  return env[name]?.trim() ?? '';
}

/**
 * COS SDK 的错误是普通对象（不是 Error 实例），直接抛出去会丢掉堆栈。
 * 这里转成 Error。
 *
 * ⚠️ **`code` 与 `statusCode` 都要保留。** 早期只复制了 `code` ——
 * 而 `headObject` 探测一个不存在的对象时，COS 返回的是
 * `{ code: '404', statusCode: 404 }`（**`code` 就是字符串 `'404'`**，
 * 不是 `getObject` 那样的 `NoSuchKey`）。丢掉 `statusCode` 会让
 * 「对象不存在」的判定永远不成立，封面校验会把 404 当成服务端错误。
 */
function toError(err: unknown): Error & { code?: string; statusCode?: number } {
  if (err instanceof Error) return err as Error & { code?: string };
  const e = err as { code?: string; message?: string; statusCode?: number };
  const wrapped = new Error(
    `COS 请求失败：${e?.code ?? '未知错误'} ${e?.message ?? ''}`.trim(),
  ) as Error & { code?: string; statusCode?: number };
  wrapped.code = e?.code;
  wrapped.statusCode = e?.statusCode;
  return wrapped;
}

/**
 * 对象不存在（**`getObject` 用**）。
 *
 * ⚠️ **只认 `NoSuchKey`，不认 `statusCode === 404`** —— 那个 404 也可能是
 * 桶不存在，那属于配置错误，不该被当成「文件没传」吞掉。
 * 实测：`getObject` 对不存在的 key 返回 `{code:'NoSuchKey', statusCode:404}`。
 */
function isNoSuchKey(e: unknown): boolean {
  return (e as { code?: unknown })?.code === 'NoSuchKey';
}

/**
 * 对象不存在（**`headObject` 专用**）。
 *
 * ⚠️ HEAD 请求没有响应体，COS 拿不到 `<Code>NoSuchKey</Code>`，
 * 只能返回泛化的 `{ code: '404', statusCode: 404 }`（**实测**）。
 * 这与 `getObject` 的行为**不一样**，所以不能共用同一个判定。
 *
 * 代价：桶名配错时同样是 404，会被当成「对象不存在」。
 * 接受它 —— 反过来的话，「封面还没传」这个**正常状态**会表现成服务端错误，
 * 而桶配错是启动期就该发现的（`CosService` 构造时告警 +
 * `assertProductionConfig` 在生产直接拒绝启动）。
 */
function isHeadNotFound(e: unknown): boolean {
  if (isNoSuchKey(e)) return true;
  if ((e as { statusCode?: unknown })?.statusCode === 404) return true;
  return (e as { code?: unknown })?.code === '404';
}
