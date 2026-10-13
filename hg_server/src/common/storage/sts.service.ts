import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts';
import STS from 'qcloud-cos-sts';

import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';
import { CosService } from './cos.service.js';
import { buildAwsSessionPolicy, buildCosUploadPolicy } from './sts-policy.js';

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
 * 启动自检那次 `AssumeRole` 的有效期（AWS 的 `DurationSeconds` **下限就是 900**）。
 * 探针只为验证「这对密钥能不能扮演这个角色」，不写任何东西。
 */
const AWS_PROBE_DURATION_SECONDS = 900;

/**
 * 浏览器直传用的 IAM Role。**没有缺省值、也不回退** —— 缺了就直接 10414
 * （见 `signAwsUpload`）：AWS 侧没有「用桶级密钥签发」这种兜底，
 * 静默降级只会签出一对**没有 policy 约束**的凭证或干脆失败。
 */
const AWS_ROLE_ARN_ENV = 'AWS_STS_ROLE_ARN';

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
 * 临时凭证（STS）签发。**全项目唯一的签发点**（COS / AWS S3 两个 driver）。
 *
 * ⚠️ **按 driver 分派**（看 `CosService.driver`，进程内不变）：
 * · `tencent-cos` → `GetFederationToken` + 限定前缀的 COS policy
 *   （resource 白名单 + 三条 condition，见 `buildCosUploadPolicy`）；
 * · `aws-s3` → `sts:AssumeRole` + Session Policy（ARN 白名单 + 显式 deny ACL），
 *   ⚠️ **S3 侧没有 `s3:content-length` 条件键**，单对象大小上限在这一侧丢失
 *   （见 `sts-policy.ts` 的 `AWS_POLICY_CAPABILITY_NOTE`）。
 *
 * ⚠️ 两边的返回值形状**必须完全一致**（`StsCredentialVo` 那四个字段）——
 * `admin-upload.controller` 与前端只认这四个字段。
 *
 * ⚠️ 这里签出去的是**限定前缀的写权限**。COS 侧签发用的那对密钥（`STS_*`，
 * 缺省回退到 `COS_*`）只在**服务端内部**使用，**不会下发给客户端** ——
 * 客户端拿到的是 policy 限定过的临时凭证。见 `readStsConfig`。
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
   */
  async onModuleInit(): Promise<void> {
    // ⚠️ **探针也要按 driver 分派**：AWS 部署的判据是「AWS 密钥 + 角色 ARN」，
    //    与 COS 的 `STS_*`/`COS_*` 无关 —— 不分派的话 AWS 部署会静默跳过自检。
    if (this.cos.driver === 'aws-s3') {
      await this.probeAwsAssumeRole();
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
   * 签发限定到 `prefix` 的**只写**凭证。
   *
   * `resource` 的每条是 `{bucket}/{resourcePrefix}*{后缀}` 的形式 ——
   * `{base}` 后面的 `*` 是必须的，少了它只能写
   * `.../hls/12/88/1790000000000/` 这一个"对象"（一个目录名），
   * 而客户端要写的是它下面的文件。这个 `*` 漏掉的表现是所有上传都 403，
   * 但策略看起来完全正确。
   */
  async signUpload(opts: SignUploadOptions): Promise<StsCredentialVo> {
    if (this.cos.driver === 'aws-s3') return this.signAwsUpload(opts);

    // ── 以下为 COS 分支（行为逐字不变）──
    this.assertCosReady();

    if (!this.secretId || !this.secretKey) {
      throw new BizException(
        EC.OBJECT_STORAGE_NOT_CONFIGURED,
        '上传凭证服务未配置（缺少 STS_SECRET_ID / STS_SECRET_KEY）',
      );
    }

    // ⚠️ 前缀规整（补结尾 `/`）、空前缀校验、后缀白名单的逐项校验都在
    //    `buildCosUploadPolicy` 里 —— 与 AWS 分支**共用同一份**判定，
    //    两边的入参形状不同（`qcs::` vs `arn:aws:s3:::`），校验却必须一致。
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
   * AWS 侧的签发：`sts:AssumeRole` 换一对带 Session Policy 的临时凭证。
   *
   * ⚠️ **缺 `AWS_STS_ROLE_ARN` 时抛 10414，绝不静默降级** ——
   * 不带 Session Policy 的 `AssumeRole` 会签出「角色有多大权限就有多大权限」
   * 的凭证，比不签更糟；而「什么都不返回」会让前端拿到 undefined 后
   * 表现成难以定位的上传失败。宁可在这里响亮失败。
   *
   * ⚠️ 返回值映射成与 COS 分支**完全相同的四个字段**：
   * `Credentials.AccessKeyId/SecretAccessKey/SessionToken` 换个名字，
   * `Expiration`（`Date`）换成 **Unix 秒** —— 前端只认这四个字段。
   */
  private async signAwsUpload(opts: SignUploadOptions): Promise<StsCredentialVo> {
    this.assertCosReady();

    const roleArn = readEnv(process.env, AWS_ROLE_ARN_ENV);
    if (!roleArn) {
      throw new BizException(
        EC.OBJECT_STORAGE_NOT_CONFIGURED,
        'AWS 直传凭证未配置（缺少 AWS_STS_ROLE_ARN）',
      );
    }

    const policy = buildAwsSessionPolicy({
      bucket: this.cos.bucket,
      resourcePrefix: opts.resourcePrefix ?? opts.prefix,
      suffixes: opts.suffixes,
    });

    // ⚠️ 凭据走 SDK 的默认链（`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`）：
    //    AWS 部署的这两个变量是 `CosService` 判定「已配置」的组成部分，
    //    未配置时上面那句 `assertCosReady` 已经拦下了。
    //    端点不带 `AWS_S3_ENDPOINT` —— STS 是 AWS 自己的服务，
    //    把 S3 的自定义端点塞进来只会把请求打到 MinIO 上。
    const client = new STSClient({ region: this.cos.region });
    try {
      const data = await client.send(
        new AssumeRoleCommand({
          RoleArn: roleArn,
          RoleSessionName: 'hongguo-upload',
          DurationSeconds: DURATION_SECONDS,
          // ⚠️ **这里就是 Session Policy 的唯一去处**：`buildAwsSessionPolicy`
          //    的返回值必须**只含 AWS 认识的字段**，多一个就是
          //    `MalformedPolicyDocument`（见 `sts-policy.ts`）。
          Policy: JSON.stringify(policy),
        }),
      );

      const creds = data.Credentials;
      if (
        !creds?.AccessKeyId ||
        !creds.SecretAccessKey ||
        !creds.SessionToken ||
        !creds.Expiration
      ) {
        // 少任何一项都签不出可用的凭证；抛 500 而不是返回半张凭证
        throw new Error('AWS AssumeRole 未返回完整临时凭证（凭证字段缺失）');
      }

      return {
        tmpSecretId: creds.AccessKeyId,
        tmpSecretKey: creds.SecretAccessKey,
        sessionToken: creds.SessionToken,
        // ⚠️ **秒，不是毫秒**（前端用它与本地时间求差定刷新时机）——
        //    与 COS 分支的 `data.expiredTime` 同一个口径。
        expiredTime: Math.floor(creds.Expiration.getTime() / 1000),
      };
    } finally {
      // 每次签发建一个客户端只为拿一次凭证；不销毁会留下 keep-alive 连接
      client.destroy();
    }
  }

  /**
   * AWS 侧的启动自检：**探一次 `AssumeRole`**（与真实签发同一条路径、
   * 同一个 Session Policy 形状，只是资源落在 `__sts_probe__/` 上）。
   *
   * ⚠️ 用 `AssumeRole` 而不是 `GetCallerIdentity`：后者只证明「这对密钥有效」，
   * 证明不了「它能扮演这个角色」—— 而后者才是上传接口真正依赖的能力。
   *
   * ⚠️ **只记日志、不抛错**（与 COS 侧同一理由：一个网络抖动不该让服务起不来）。
   * 未配置时跳过 —— 那种情况下 `init` 本来就返回 10414。
   */
  private async probeAwsAssumeRole(): Promise<void> {
    if (!this.cos.configured || !this.cos.bucket || !this.cos.region) return;

    const roleArn = readEnv(process.env, AWS_ROLE_ARN_ENV);
    if (!roleArn) {
      this.logger.warn(
        'AWS 直传凭证未配置（缺少 AWS_STS_ROLE_ARN）：上传接口会在 init 时返回 10414',
      );
      return;
    }

    try {
      const policy = buildAwsSessionPolicy({
        bucket: this.cos.bucket,
        resourcePrefix: '__sts_probe__/',
        suffixes: ['.probe'],
      });
      const client = new STSClient({ region: this.cos.region });
      try {
        await client.send(
          new AssumeRoleCommand({
            RoleArn: roleArn,
            RoleSessionName: 'hongguo-sts-probe',
            DurationSeconds: AWS_PROBE_DURATION_SECONDS,
            Policy: JSON.stringify(policy),
          }),
        );
      } finally {
        client.destroy();
      }
      this.logger.log('STS 签发自检通过（AWS AssumeRole）');
    } catch (e) {
      this.logger.error(
        '⚠️ AWS STS 签发自检**失败**：' +
          `${e instanceof Error ? e.message : String(e)} —— ` +
          '上传接口会在 init 时失败。常见原因：这对密钥没有 sts:AssumeRole 权限，' +
          '或角色的信任策略没有放行它。',
      );
    }
  }

  /**
   * 对象存储必须先配好 —— 桶名与地域**都从 `CosService` 取**（见上面 `resource`
   * 的拼法），所以「凭证写进桶 A、服务端在桶 B 里 List」这种错配不可能发生。
   * 但没配时这两个值都是空串，拼出来的 `resource` 会是一条看起来合法、
   * 实际谁都不匹配的策略 —— 客户端拿到凭证后每个请求都 403。
   * 那种失败在客户端侧，排查成本很高，这里提前拦下。
   *
   * ⚠️ **两个 driver 共用这一道守卫**：AWS 侧的 ARN 也是拿 `bucket` 拼的，
   *    空桶名的后果与 COS 侧逐字相同（一张全拒的凭证 + 客户端 403）。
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
