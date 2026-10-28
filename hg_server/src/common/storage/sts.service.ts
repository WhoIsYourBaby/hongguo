import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import STS from 'qcloud-cos-sts';

import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';
import { CosService } from './cos.service.js';
import { resolveS3Target } from './s3-target.js';
import { buildS3PostPolicy, type S3PostPolicy } from './s3-post-policy.js';
import { resolveStorageProfile } from './storage-profile.js';
import { buildCosUploadPolicy, MAX_OBJECT_BYTES } from './sts-policy.js';
import { isS3CompatibleDriver } from './storage.types.js';

/** 签发给客户端的临时凭证。**三处接口（`episode/init` 与两个 `/sts`）形状必须一致** */
export interface StsCredentialVo {
  tmpSecretId: string;
  tmpSecretKey: string;
  sessionToken: string;
  /** Unix 秒 */
  expiredTime: number;
}

export interface SignUploadOptions {
  /**
   * 客户端真正写入的前缀，如 `hls/12/88/1790000000000/`。
   * **由服务端决定**，不接受客户端传入（见 `s01-upload` 6.4.1）。
   */
  prefix: string;
  /**
   * 权限边界。默认与 `prefix` 相同；`episode/init` 传更宽的
   * `hls/{dramaId}/{episodeId}/` —— 一集的所有历史版本目录都归同一个创作者。
   *
   * 结尾 `/` 缺了会被自动补上（不补的话 `*` 跨 `/`，兄弟目录会被误放行）。
   */
  resourcePrefix?: string;
  /**
   * 可写文件名的**后缀白名单**，每条被原样拼成 policy 资源 `{base}*{条目}`。
   * 条目**不得为空、不得含 `*` 或 `/`**（会抛错，见 `signUpload`）。
   *
   * ⚠️ **必填，刻意没有默认值。** 白名单是「密钥类文件在 COS 层就写不进去」
   * 那道闸的落点（见 `signUpload` 里的说明）：给错/漏给的表现全是
   * **客户端 403**，服务端看起来一切正常。必填让「漏给」在编译期暴露，
   * 空串/通配这类「给错」由 `signUpload` 的条目校验兜住。
   *
   * 两个调用方的取值：
   * · `episode/init` → `['.ts', 'index.m3u8']`（切片产物只有这两类）
   * · 通用场景（`/sts`）→ 该 scene 的图片扩展名（`.jpg` / `.png` / `.webp`），
   *   在 `upload-scene.ts` 的 `resolveScene` 里与 `contentTypes` 同源推导
   */
  suffixes: readonly string[];
}

/** 临时凭证有效期。切片总量不大，30 分钟足够传完一集（见 `s01-upload` 6.2） */
const DURATION_SECONDS = 1800;

/**
 * 从环境变量读出 STS 密钥。**缺任一项就算未配置。**
 *
 * ⚠️ 导出它是为了让**测试与调用方共用同一个判定** —— 与 `cos.service.ts`
 * 的 `readCosConfig` 同一个理由：e2e 里判断"这台机器能不能跑依赖 STS 的
 * 用例"必须与服务端同源，否则 `STS_SECRET_ID=" "` 这类输入会让测试以为
 * 可用、服务以为不可用，用例会以看起来像"功能坏了"的方式失败。
 *
 * ⚠️ **`STS_SECRET_ID` 缺省时回退到 `COS_SECRET_ID`。**
 * 这两把密钥的**职责不同**，回退是安全的：
 *
 * | | 作用 |
 * |---|---|
 * | 调 `GetFederationToken` 用的密钥 | 只决定**这一次签发**能不能成功 |
 * | 签出去的临时凭证 | 它的能力**完全由 policy 决定**（见 `signUpload`） |
 *
 * 所以「用桶级密钥去签发」不会让临时凭证变强 —— 拿回 COS 桶级读权限的
 * 是**服务端**，客户端拿到的仍然只有 policy 里那一条 `PutObject`。
 *
 * ⚠️ 原来这里刻意拒绝隐式回退，理由是「回退会让『生产必配 STS_*』那条启动
 * 断言变成谎言，没人知道它在用桶级密钥签发」。那个顾虑是**可观测性**问题，
 * 不是权限问题 —— 现在由构造函数里的 `logger.log` 明确打出「用的是哪一把」
 * 来消解，而不是靠强制多配一份同样的值。
 *
 * ⚠️ 但**回退是有条件的**：`COS_*` 那把密钥必须真的能调 `GetFederationToken`
 * （主账号密钥天然可以；子账号需要 `sts:GetFederationToken` 策略）。
 * 不能调时 `getCredential` 会抛错，表现是 `init` 失败而不是静默降级。
 */
export function readStsConfig(
  env: NodeJS.ProcessEnv = process.env,
): { secretId: string; secretKey: string; source: 'sts' | 'cos' } | null {
  const stsId = readEnv(env, 'STS_SECRET_ID');
  const stsKey = readEnv(env, 'STS_SECRET_KEY');
  if (stsId && stsKey) {
    return { secretId: stsId, secretKey: stsKey, source: 'sts' };
  }

  const cosId = readEnv(env, 'COS_SECRET_ID');
  const cosKey = readEnv(env, 'COS_SECRET_KEY');
  if (cosId && cosKey) {
    return { secretId: cosId, secretKey: cosKey, source: 'cos' };
  }

  return null;
}

/**
 * 直传凭证/签名的签发。**全项目唯一的签发点**（COS / AWS S3 / 阿里云 OSS 三个 driver）。
 *
 * ⚠️ **两朵云的直传机制不同，且不再是同一个方法**（看 `CosService.driver`，进程内不变）：
 * · `tencent-cos` → `signUpload`：`GetFederationToken` + 限定前缀的 COS policy
 *   （resource 白名单 + 三条 condition，见 `buildCosUploadPolicy`）；
 * · `aws-s3` / `aliyun-oss` → `signPresignedPost`：**预签名 POST**
 *   （`policy` + `x-amz-signature`，见 `s3-post-policy.ts`），服务端**不签发任何临时凭证**。
 *   ⚠️ 这条改动丢掉了 S3 协议侧的后缀白名单（密钥类文件能在桶里写出来了），
 *   代价逐字写在 `S3_POST_CAPABILITY_NOTE` 里 —— 别以为它还在。
 *
 * ⚠️ COS 侧签发的返回值（`StsCredentialVo` 那四个字段）与 S3 侧的
 * `S3PostPolicy`（`url` + `fields`）**形状不同**，由各自的消费方按 driver 取用。
 *
 * ⚠️ 这里签出去的临时凭证是**限定前缀的写权限**。COS 侧签发用的那对密钥
 * （`STS_*`，缺省回退到 `COS_*`）只在**服务端内部**使用，**不会下发给客户端** ——
 * 客户端拿到的是 policy 限定过的临时凭证。见 `readStsConfig`。
 *
 * ⚠️ **S3 协议侧用的服务端密钥不在这里硬编码变量名**：由
 * `resolveStorageProfile()` 的 `credentialIdEnv` / `credentialKeyEnv` 决定
 * （`aws-s3` → `AWS_*`，`aliyun-oss` → `ALIYUN_OSS_*`）。写死任何一组都会在
 * 换云后「读错密钥 → 全部 403」，而服务端看起来一切正常。
 *
 * 没有本地降级路径 —— 未配置时直接抛 `10414`（见 `s01-upload` 6.10）。
 */
@Injectable()
export class StsService implements OnModuleInit {
  private readonly logger = new Logger(StsService.name);
  private readonly secretId: string;
  private readonly secretKey: string;
  /** 签发密钥的来源。`'cos'` = 走兜底 */
  private readonly source: 'sts' | 'cos' | null;

  constructor(private readonly cos: CosService) {
    const config = readStsConfig();
    this.secretId = config?.secretId ?? '';
    this.secretKey = config?.secretKey ?? '';
    this.source = config?.source ?? null;

    if (!config) {
      this.logger.warn(
        'STS 未配置（STS_SECRET_ID / STS_SECRET_KEY，也没有可回退的 COS_SECRET_ID / COS_SECRET_KEY），' +
          '上传凭证签发接口将返回 10414',
      );
    } else {
      // ⚠️ **明确打出用的是哪一把**，这是「回退」这个设计里唯一需要人知道的事：
      //    凭证的能力由 policy 决定、与签发密钥无关，但运维仍应清楚
      //    签发调用消耗的是哪个密钥的配额与权限。
      this.logger.log(
        config.source === 'sts'
          ? 'STS 签发密钥：STS_SECRET_ID'
          : 'STS 签发密钥：回退到 COS_SECRET_ID（未配置 STS_SECRET_ID/KEY）',
      );
    }
  }

  /**
   * 启动期**探一次** `GetFederationToken`，把「密钥不能签发」这件事
   * 提前到启动时暴露。
   *
   * ⚠️ 为什么需要它：`bootstrap.ts` 的 `assertProductionConfig` 自述的原则是
   * **「宁可起不来，也不要上线后才发现」** —— 但 `STS_*` 回退到 `COS_*` 之后，
   * 一个「有 COS 数据面权限、没有 `sts:GetFederationToken`」的部署
   * **能正常启动**，直到创作者点「上传」才炸。那正是这条原则要避免的。
   *
   * ⚠️ **只记日志、不抛错**（否则一个网络抖动就会让服务起不来，比问题本身更糟）。
   * 未配置 COS 时跳过 —— 那种情况下 `init` 本来就返回 10414，
   * 是另一条已经写清楚的失败路径。
   *
   * ⚠️ **非 COS 的 driver（`aws-s3` / `aliyun-oss`）直接跳过**：那一侧没有
   * `GetFederationToken` 也没有 `AssumeRole` 可探，只有一行日志（见方法内注释）。
   */
  async onModuleInit(): Promise<void> {
    // ⚠️ **非 COS 的 driver 没有可探的东西了**：直传走预签名 POST
    //    （见 `signPresignedPost`），服务端不再有 `sts:AssumeRole` 这条依赖 ——
    //    探针若留着，探的是一个已经没有任何消费方的能力（本仓文化：没有消费方的
    //    能力要删）。数据面连通性不靠这里：它由 `POST /storage/check` 覆盖
    //    （见 `storage-status.service.ts`），那条路径检查的正是真正要用的东西。
    if (this.cos.driver !== 'tencent-cos') {
      this.logger.log(
        `driver=${this.cos.driver}：直传走预签名 POST，无 AssumeRole 自检`,
      );
      return;
    }

    // ── 以下为 COS 分支（行为逐字不变）──
    if (!this.source || !this.cos.configured || !this.cos.bucket) return;

    // 用一个**必然匹配不到任何对象**的资源做探针：只验证「能不能签发」，
    // 不给任何真实前缀授权（万一这个凭证泄漏也没有可写的东西）
    try {
      await STS.getCredential({
        secretId: this.secretId,
        secretKey: this.secretKey,
        region: this.cos.region,
        durationSeconds: 60,
        policy: {
          version: '2.0',
          statement: [
            {
              effect: 'allow',
              action: ['name/cos:PutObject'],
              resource: [
                `qcs::cos:${this.cos.region}:uid/${this.cos.appId}:${this.cos.bucket}/__sts_probe__/*`,
              ],
            },
          ],
        },
      });
      this.logger.log('STS 签发自检通过');
    } catch (e) {
      this.logger.error(
        `⚠️ STS 签发自检**失败**（用的是 ${this.source === 'sts' ? 'STS_SECRET_ID' : 'COS_SECRET_ID 兜底'}）：` +
          `${e instanceof Error ? e.message : String(e)} —— ` +
          '上传接口会在 init 时失败。常见原因：这把密钥没有 sts:GetFederationToken 权限。',
      );
    }
  }

  /**
   * 签发限定到 `prefix` 的**只写**凭证。**只服务 `tencent-cos`**
   * （S3 协议驱动 `aws-s3` / `aliyun-oss` 的直传签名是 `signPresignedPost`，
   * 形状与语义都不同）。
   *
   * `resource` 的每条是 `{bucket}/{resourcePrefix}*{后缀}` 的形式 ——
   * `{base}` 后面的 `*` 是必须的，少了它只能写
   * `.../hls/12/88/1790000000000/` 这一个"对象"（一个目录名），
   * 而客户端要写的是它下面的文件。这个 `*` 漏掉的表现是所有上传都 403，
   * 但策略看起来完全正确。
   */
  async signUpload(opts: SignUploadOptions): Promise<StsCredentialVo> {
    // ⚠️ **非 COS 的 driver 不再从这里签发**（原来是 `sts:AssumeRole` 的临时凭证）。
    //    直传改走预签名 POST（`signPresignedPost`），两者的返回形状不同，没有可以
    //    「顺手转发」的路径。这里**必须响亮失败**：放行到下面的 COS 分支会
    //    拿空 `appId` 拼出一张 `qcs::cos:...:uid/:bucket/...` 的 COS policy ——
    //    服务端看起来一切正常，客户端每个请求都 403。
    //    走到这里说明调用方漏了按 driver 分流（编码错误 → 500）。
    if (this.cos.driver !== 'tencent-cos') {
      throw new Error(
        `driver=${this.cos.driver} 的直传走预签名 POST（signPresignedPost），不再签发临时凭证：` +
          '调用方必须按 CosService.driver 分流，不能把 signUpload 用在 S3 协议部署上',
      );
    }

    // ── 以下为 COS 分支（行为逐字不变）──
    this.assertCosReady();

    if (!this.secretId || !this.secretKey) {
      throw new BizException(
        EC.OBJECT_STORAGE_NOT_CONFIGURED,
        '上传凭证服务未配置（缺少 STS_SECRET_ID / STS_SECRET_KEY）',
      );
    }

    // ⚠️ 前缀规整（补结尾 `/`）、空前缀校验、后缀白名单的逐项校验都在
    //    `buildCosUploadPolicy` 里（AWS 侧曾经共用过这份判定，现在那边没有
    //    后缀白名单可校验了 —— 见 `s3-post-policy.ts` 的 `S3_POST_CAPABILITY_NOTE`）。
    const policy = buildCosUploadPolicy({
      region: this.cos.region,
      appId: this.cos.appId,
      bucket: this.cos.bucket,
      resourcePrefix: opts.resourcePrefix ?? opts.prefix,
      suffixes: opts.suffixes,
    });

    const data = await STS.getCredential({
      secretId: this.secretId,
      secretKey: this.secretKey,
      region: this.cos.region,
      durationSeconds: DURATION_SECONDS,
      policy,
    });

    return {
      tmpSecretId: data.credentials.tmpSecretId,
      tmpSecretKey: data.credentials.tmpSecretKey,
      sessionToken: data.credentials.sessionToken,
      // SDK 给的是**签发方时钟**的秒级时间戳。客户端用它与本地时间求差来定
      // 刷新时机，所以这里不要改成毫秒、也不要不要做时区转换。
      expiredTime: data.expiredTime,
    };
  }

  /**
   * S3 协议驱动（`aws-s3` / `aliyun-oss`）的直传签发：
   * **预签名 POST**（`policy` + `x-amz-signature`）。
   *
   * ⚠️ 旧名 `signAwsPost` 已改名 —— AWS 与阿里云 OSS 共用同一条预签名 POST
   * 路径，旧名字会让人以为只服务 AWS。调用方 `upload.service.ts` 两处同步改名。
   *
   * ⚠️ **不再签发临时凭证** —— 原来的 `sts:AssumeRole` 已整条删除（连带
   * `AWS_STS_ROLE_ARN` 与 `@aws-sdk/client-sts`）。预签名 POST **不需要任何
   * IAM Role**，且能把「能传什么」提前写进 policy：`content-length-range`
   * **保住了单对象 ≤ 64MB 的硬限** —— 这正是 `AssumeRole` 那套在 S3 侧丢掉的东西。
   *
   * ⚠️ **代价是后缀白名单没了**：POST policy 只有 `eq` / `starts-with` /
   * `content-length-range` 三类条件，表达不了「后缀必须是 `.ts` / `index.m3u8`」。
   * 逐字写在 `s3-post-policy.ts` 的 `S3_POST_CAPABILITY_NOTE` 里 —— 别以为它还在。
   *
   * ⚠️ **缺服务端密钥时抛 10414，绝不静默降级、也绝不签半张 policy**：
   * 读哪两个变量由 `resolveStorageProfile()` 的 `credentialIdEnv` /
   * `credentialKeyEnv` 决定（`aws-s3` → `AWS_*`，`aliyun-oss` → `ALIYUN_OSS_*`），
   * 与 `CosService` 分派到 driver 时读的是**同一对名字**。空 `accessKeyId`
   * 同样能算出一个形状完全正常的签名（64 位 hex），只是每次直传都被回
   * `403 SignatureDoesNotMatch` —— 与服务端看起来一切正常同形，极难排查。
   *
   * ⚠️ region / bucket / endpoint **全部从 `CosService` 取**，寻址走
   * `resolveS3Target` —— 与 `AwsS3Driver` 的 GET 预签名、`feedback-image` 的
   * 允许宿主**共用同一份推导**。两份实现漂移的表现是「下载地址能拿到、
   * 直传 POST 却 404」，而两边各自看起来都正常（SigV4 不覆盖 scheme 与寻址风格）。
   *
   * 有效期沿用 `DURATION_SECONDS`（与 COS 侧同一口径，30 分钟）。
   */
  async signPresignedPost(opts: { prefix: string }): Promise<S3PostPolicy> {
    this.assertCosReady();

    // ⚠️ **必须按 driver 窄化**：在 COS 部署上调这里会拿 COS 的「凭证变量名」
    //    （`COS_SECRET_*`）去签一张 S3 policy —— 签名形状正常、请求全 403。
    //    走到这里说明调用方漏了按 driver 分流（编码错误 → 500）。
    const driver = this.cos.driver;
    if (!isS3CompatibleDriver(driver)) {
      throw new Error(
        `driver=${driver} 的直传走临时凭证（signUpload），不是预签名 POST：` +
          '调用方必须按 CosService.driver 分流',
      );
    }

    // ⚠️ 密钥变量名**只有 profile 一个来源**（不在本文件写死 AWS_* / ALIYUN_OSS_*）
    const profile = resolveStorageProfile();
    const accessKeyId = readEnv(process.env, profile.credentialIdEnv);
    const secretAccessKey = readEnv(process.env, profile.credentialKeyEnv);
    if (!accessKeyId || !secretAccessKey) {
      throw new BizException(
        EC.OBJECT_STORAGE_NOT_CONFIGURED,
        `${driver} 直传签名未配置（缺少 ${profile.credentialIdEnv} / ${profile.credentialKeyEnv}）`,
      );
    }

    return buildS3PostPolicy({
      // ⚠️ host / scheme / path-style 由**唯一一份**寻址推导给出（见 resolveS3Target）
      ...resolveS3Target({
        driver,
        region: this.cos.region,
        bucket: this.cos.bucket,
        endpoint: this.cos.endpoint,
      }),
      region: this.cos.region,
      bucket: this.cos.bucket,
      prefix: opts.prefix,
      accessKeyId,
      secretAccessKey,
      expiresIn: DURATION_SECONDS,
      // ⚠️ 上限只有这一个来源（`sts-policy.ts`），别在这里再写一份 67108864
      maxBytes: MAX_OBJECT_BYTES,
    });
  }

  /**
   * 对象存储必须先配好 —— 桶名与地域**都从 `CosService` 取**（见上面 `resource`
   * 的拼法），所以「凭证写进桶 A、服务端在桶 B 里 List」这种错配不可能发生。
   * 但没配时这两个值都是空串，拼出来的 `resource` 会是一条看起来合法、
   * 实际谁都不匹配的策略 —— 客户端拿到凭证后每个请求都 403。
   * 那种失败在客户端侧，排查成本很高，这里提前拦下。
   *
   * ⚠️ **三个 driver 共用这一道守卫**：S3 协议侧的 `bucket` / `region` 同样要拼进
   *    policy（POST policy 的 `{bucket}` 条件与 `starts-with "$key"`），空值的后果
   *    与 COS 侧逐字相同（一张全拒的签名 + 客户端 403）。
   */
  private assertCosReady(): void {
    if (!this.cos.configured || !this.cos.bucket || !this.cos.region) {
      throw new BizException(EC.OBJECT_STORAGE_NOT_CONFIGURED);
    }
  }
}

function readEnv(env: NodeJS.ProcessEnv, name: string): string {
  return env[name]?.trim() ?? '';
}
