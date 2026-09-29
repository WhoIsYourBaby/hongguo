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
 * 从环境变量读出 STS 密钥。**缺任一项就算未配置。**
 *
 * ⚠️ 导出它是为了让**测试与调用方共用同一个判定** —— 与 `cos.service.ts`
 * 的 `readCosConfig` 同一个理由：e2e 里判断"这台机器能不能跑依赖 STS 的
 * 用例"必须与服务端同源，否则 `STS_SECRET_ID=" "` 这类输入会让测试以为
 * 可用、服务以为不可用，用例会以看起来像"功能坏了"的方式失败。
 *
 * ⚠️ **刻意不做 `|| COS_SECRET_ID` 的隐式回退** —— 见 `StsService` 的说明。
 */
export function readStsConfig(
  env: NodeJS.ProcessEnv = process.env,
): { secretId: string; secretKey: string } | null {
  const secretId = readEnv(env, 'STS_SECRET_ID');
  const secretKey = readEnv(env, 'STS_SECRET_KEY');
  if (!secretId || !secretKey) return null;
  return { secretId, secretKey };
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
 * ⚠️ 这里签出去的是**限定前缀的写权限**，与 `CosService` 用的服务端密钥
 * 是两回事：后者是桶级全权限，只在服务端内部使用。
 *
 * 没有本地降级路径 —— 未配置时直接抛 `10414`（见 `s01-upload` 6.10）。
 */
@Injectable()
export class StsService {
  private readonly logger = new Logger(StsService.name);
  private readonly secretId: string;
  private readonly secretKey: string;

  constructor(private readonly cos: CosService) {
    // ⚠️ **刻意不做 `STS_SECRET_ID || COS_SECRET_ID` 的隐式回退。**
    //    回退会让"生产必配 STS_SECRET_ID"那条启动断言变成谎言 ——
    //    一个只配了 COS_* 的部署能正常起来，却没人知道它其实在用桶级全权限
    //    密钥签发限权凭证。要用同一个密钥就显式写成同一个值。
    const config = readStsConfig();
    this.secretId = config?.secretId ?? '';
    this.secretKey = config?.secretKey ?? '';

    if (!config) {
      this.logger.warn(
        'STS 未配置（STS_SECRET_ID / STS_SECRET_KEY），上传凭证签发接口将返回 10414。' +
          '若与 COS_SECRET_ID / COS_SECRET_KEY 相同，显式填一遍即可',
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
