import { Injectable, Logger } from '@nestjs/common';
import STS from 'qcloud-cos-sts';

import { BizException } from '../exceptions/biz.exception.js';
import { EC } from '../constants/error-code.js';
import { CosService } from './cos.service.js';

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
   */
  resourcePrefix?: string;
}

/** 临时凭证有效期。切片总量不大，30 分钟足够传完一集（见 `s01-upload` 6.2） */
const DURATION_SECONDS = 1800;

/**
 * 单个对象的大小上限（字节）—— 由 **policy 在 COS 侧强制**，不是声明式校验。
 *
 * 实测单片约 2.5 MB（6 秒 @720p），`index.m3u8` 的校验上限是 2 MB
 * （`upload.service.ts` 的 `MAX_PLAYLIST_BYTES`）。
 * 取 64 MB 是**留足余量的兜底**：它拦的不是正常产物，而是「拿凭证往桶里
 * 灌一个几十 GB 的对象」—— 那种情况会直接打爆存储成本，且客户端申报的
 * `size` 根本拦不住（服务端看不到字节）。
 */
const MAX_OBJECT_BYTES = 64 * 1024 * 1024;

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
 * 允许客户端对**上传目录**执行的动作。
 *
 * ⚠️ **这个列表是安全边界，增删都要想清楚：**
 *
 * - 三个 `Multipart*` 是**分片上传必需**的：`cos-js-sdk-v5` 对超过 `SliceSize`
 *   （约 8 MB）的文件自动改走分片上传，缺这三个会报权限错误，
 *   而且错误信息极难定位（表现为"上传 m3u8 成功、传大 ts 失败"）。
 * - **没有 `GetObject`** —— 校验需要的 m3u8 内容由服务端用自己的密钥读。
 *   给客户端读权限反而变成横向读取他人切片的入口。
 * - **没有 `DeleteObject`** —— 删除只能走服务端接口（且服务端在
 *   `complete` 里确实要删，见校验 12），避免客户端误删已上线内容。
 * - **没有 `ListBucket`** —— 列目录由服务端做。
 */
const ALLOWED_ACTIONS = [
  'cos:PutObject',
  'cos:InitiateMultipartUpload',
  'cos:UploadPart',
  'cos:CompleteMultipartUpload',
];

/**
 * COS 临时凭证（STS）签发。**全项目唯一的签发点**。
 *
 * ⚠️ 这里签出去的是**限定前缀的写权限**。签发用的那对密钥（`STS_*`，
 * 缺省回退到 `COS_*`）只在**服务端内部**使用，**不会下发给客户端** ——
 * 客户端拿到的是 policy 限定过的临时凭证。见 `readStsConfig`。
 *
 * 没有本地降级路径 —— 未配置时直接抛 `10414`（见 `s01-upload` 6.10）。
 */
@Injectable()
export class StsService {
  private readonly logger = new Logger(StsService.name);
  private readonly secretId: string;
  private readonly secretKey: string;

  constructor(private readonly cos: CosService) {
    const config = readStsConfig();
    this.secretId = config?.secretId ?? '';
    this.secretKey = config?.secretKey ?? '';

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
   * 签发限定到 `prefix` 的**只写**凭证。
   *
   * `resource` 用 `{bucket}/{resourcePrefix}*` 的形式 —— 结尾的 `*` 是必须的，
   * 少了它只能写 `.../hls/12/88/1790000000000/` 这一个"对象"（一个目录名），
   * 而客户端要写的是它下面的文件。这个 `*` 漏掉的表现是所有上传都 403，
   * 但策略看起来完全正确。
   */
  async signUpload(opts: SignUploadOptions): Promise<StsCredentialVo> {
    this.assertCosReady();

    if (!this.secretId || !this.secretKey) {
      throw new BizException(
        EC.OBJECT_STORAGE_NOT_CONFIGURED,
        '上传凭证服务未配置（缺少 STS_SECRET_ID / STS_SECRET_KEY）',
      );
    }

    const resourcePrefix = opts.resourcePrefix ?? opts.prefix;
    const resource = [
      `qcs::cos:${this.cos.region}:uid/${this.cos.appId}:${this.cos.bucket}/${resourcePrefix}*`,
    ];

    const policy = {
      version: '2.0' as const,
      statement: [
        {
          effect: 'allow' as const,
          action: ALLOWED_ACTIONS,
          resource,
          /**
           * ⚠️ **这三条 `condition` 是 policy 相对预签名 URL 的核心优势。**
           *
           * 预签名 URL 的签名只覆盖「方法 + key + 有效期」，**表达不了任何条件** ——
           * 这正是当初「换成预签名」那次改动丢掉的东西。有了它们：
           *
           * · `cos:content-length` —— **服务端硬限单个对象大小**。
           *   没有它，客户端申报的 `size` 只是声明，传多大都拦不住。
           * · `cos:x-cos-acl` —— 把对象 ACL **限制成 private**。
           *   没有它，持有凭证的人可以用 `x-cos-acl: public-read` 把对象
           *   改成公有读，**绕开「私有桶 + 签名」整个模型，而且过期也吊销不掉**。
           * · 五个 `cos:x-cos-grant-*` —— **禁止把权限授予他人**。
           *   语义同样是「可以不带，带了就必须是空串」。
           *
           * 写法与 `pindou_web/webserver` 的 `buildSingleObjectPutPolicy` 一致
           * （那边已上线验证过）。**改动这里要同步那段**。
           */
          condition: {
            numeric_less_than_equal: {
              'cos:content-length': MAX_OBJECT_BYTES,
            },
            // ⚠️ **必须是 `string_equal_if_exist`，不能用 `string_equal`。**
            //    两者语义不同，而 `string_equal` 会把**正常上传也堵死**：
            //      · `string_equal`        = 「必须带这个头，且等于该值」
            //      · `string_equal_if_exist` = 「可以不带；带了就必须等于该值」
            //    客户端（cos-js-sdk-v5）默认**不带** `x-cos-acl`，用前者会让
            //    每一次上传都 403 AccessDenied。**实测确认过**（真桶）：
            //      string_equal            → 普通 PUT 403
            //      string_equal_if_exist   → 普通 PUT 200，public-read 403 ✅
            string_equal_if_exist: {
              'cos:x-cos-acl': 'private',
              'cos:x-cos-grant-full-control': '',
              'cos:x-cos-grant-read': '',
              'cos:x-cos-grant-write': '',
              'cos:x-cos-grant-read-acp': '',
              'cos:x-cos-grant-write-acp': '',
            },
          },
        },
      ],
    };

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
   * COS 必须先配好 —— 桶名与地域**都从 `CosService` 取**（见上面 `resource`
   * 的拼法），所以「凭证写进桶 A、服务端在桶 B 里 List」这种错配不可能发生。
   * 但 COS 没配时这两个值都是空串，拼出来的 `resource` 会是一条看起来合法、
   * 实际谁都不匹配的策略 —— 客户端拿到凭证后每个请求都 403。
   * 那种失败在客户端侧，排查成本很高，这里提前拦下。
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
