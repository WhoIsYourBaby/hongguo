import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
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
 * ## ⚠️ **只有 `PutObject` —— 三个 `Multipart*` 是刻意删掉的**
 *
 * 早先留着它们是因为「`cos-js-sdk-v5` 的大文件会自动走分片上传」。
 * 但分片会打开三条真实的口子：
 *
 * 1. **大小上限被绕过** —— `cos:content-length` 限的是**单次请求**，不是单个
 *    对象。分片下最多可拼出 `10000 × 64MB ≈ 640GB` 的对象，
 *    `MAX_OBJECT_BYTES` 形同虚设（那正是要防的成本攻击）。
 * 2. **`InitiateMultipartUpload` 同样接受 `x-cos-acl`** —— 而那条 condition
 *    是否对该动作求值**未经验证**，是唯一「动作被允许、条件是否生效存疑」的组合。
 * 3. **`UploadPartCopy`** 是另一条服务端复制路径，同样未被实测覆盖。
 *
 * 而这三个动作**本项目根本用不到**：实测单片约 2.5 MB、`index.m3u8` 上限
 * 2 MB —— 客户端用**单对象的 `putObject`** 即可（COS 简单 PUT 支持到 5 GB）。
 *
 * > ⚠️ **客户端必须用 `putObject`，不能用 `cos-js-sdk-v5` 的 `uploadFile`。**
 * > 后者默认 `SliceSize` 是 1 MB，会把每个切片都拆成分片上传 → 全部 403，
 * > 且报错是 `AccessDenied`、看起来像权限没配好。
 *
 * ## 另外三个「没有」同样是有意的
 *
 * - **没有 `GetObject`** —— 校验需要的 m3u8 由**服务端用自己的密钥**读。
 *   给客户端读权限，`x-cos-copy-source` 就能借签名者身份读任意对象。
 * - **没有 `DeleteObject`** —— 删除走服务端接口（`complete` 的校验 12 要删）。
 * - **没有 `ListBucket`** —— 列目录由服务端做。
 */
const ALLOWED_ACTIONS = ['cos:PutObject'];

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
    this.assertCosReady();

    if (!this.secretId || !this.secretKey) {
      throw new BizException(
        EC.OBJECT_STORAGE_NOT_CONFIGURED,
        '上传凭证服务未配置（缺少 STS_SECRET_ID / STS_SECRET_KEY）',
      );
    }

    // ⚠️ 前缀必须以 `/` 结尾再拼 `*`：少了它 `hls/12/88` 会拼成 `hls/12/88*`，
    //    而 `*` 跨 `/`（实测）—— 另一集目录 `hls/12/880/…` 会被一并放行。
    //    归属校验在服务端做，凭证却越了界；调用方忘了给结尾斜杠就这里补上。
    const declared = opts.resourcePrefix ?? opts.prefix;
    // 空前缀会拼出谁都匹配不上的策略（该场景每次上传都 403，而策略看起来
    // 完全正确）—— 与本文件其他守卫同一理由：静默失败换响亮失败
    if (!declared) {
      throw new Error('prefix / resourcePrefix 不能为空：会签出一张全拒的凭证');
    }
    const resourcePrefix = declared.endsWith('/') ? declared : `${declared}/`;
    const base = `qcs::cos:${this.cos.region}:uid/${this.cos.appId}:${this.cos.bucket}/${resourcePrefix}`;

    /**
     * ## ⚠️ 资源是**调用方给定的后缀白名单**，不是 `{prefix}*`
     *
     * 早先是 `{prefix}*` —— 那允许往目录里写**任何**文件名，包括
     * `<videoId>.key`（16 字节裸密钥）与 `*.manifest.json`（本地清单，
     * 旧版工具里还含 `keyBase64`）。服务端只能在 `complete` 时事后发现并
     * 删除（校验 12），而那条路径**作用域更窄**：凭证可写「整集」，
     * 校验 12 只列「当前版本目录」—— 传进同集**其它版本目录**的密钥，
     * 任何一次 `complete` 都不会列到它。
     *
     * 收窄成白名单之后，密钥类文件**根本写不进去**，不依赖任何事后清理。
     * 真桶实测（`hongguo` 桶，后缀为 `['.ts', 'index.m3u8']`）：
     *
     * | 目标 key | 结果 |
     * |---|---|
     * | `{版本目录}/seg_0000.ts` | 200 |
     * | `{版本目录}/index.m3u8` | 200 |
     * | **另一版本目录**的 `.ts`（重传要用） | 200 |
     * | `{版本目录}/evil.key` / `.manifest.json` / `movie.mp4` / `other.m3u8` | **403** |
     *
     * ⚠️ 白名单**按调用方给**（`suffixes`）：切片是 `.ts` + `index.m3u8`，
     * 图片场景是 `.jpg` / `.png` / `.webp`。它曾经写死成前一组，于是
     * 图片场景（`drama_cover` / `feedback_image`）签出来的凭证**一张图都
     * 传不上去**（每次上传都 403，而服务端看起来一切正常）—— 这正是
     * `suffixes` 必填、由调用方按场景决定的原因。
     *
     * ⚠️ `*` **会跨 `/`**（实测），所以子目录里的 `.ts` 也被放行 —— 可接受，
     * 校验 2 只认「直接子文件」，子目录里的切片不会污染清单。
     *
     * ⚠️ 同理 `*index.m3u8` 是**子串模式**：`evilindex.m3u8` 也会被放行。
     * 它不含密钥、也没有任何读取路径，可接受；要更紧可把条目换成
     * `/index.m3u8`，但那会让 6.2 的真桶实测表失效、需要重测（见 `s01-upload` 6.2）。
     *
     * ⚠️ 切片路径两个后缀缺一不可：只留 `*.ts` 会让 `index.m3u8` 传不上去。
     */
    // ⚠️ 白名单条目会被**原样**拼成 `{base}*{条目}`：空串会退化成裸 `{base}*`
    //    （正是收窄掉的那个洞 —— 密钥类文件又能写进来了），含 `*` 或 `/` 的
    //    条目要么把白名单扩大化、要么拼出谁都匹配不上的策略（全 403）。
    //    两类都是调用方的编码错误：抛出去（500）比静默签一张过宽/全拒的
    //    凭证强 —— 后者的表现与本次修掉的故障同形，排查成本极高。
    if (opts.suffixes.length === 0) {
      throw new Error('后缀白名单不能为空：签一张什么都写不进去的凭证一定是编码错误');
    }
    for (const suffix of opts.suffixes) {
      if (!suffix || suffix.includes('*') || suffix.includes('/')) {
        throw new Error(
          `非法的后缀白名单条目 ${JSON.stringify(suffix)}：不得为空、不得含 "*" 或 "/"`,
        );
      }
    }

    const resource = opts.suffixes.map((suffix) => `${base}*${suffix}`);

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
