import { randomBytes } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import { BizException } from '../../common/exceptions/biz.exception.js';
import { EC } from '../../common/constants/error-code.js';
import { JwtKeyService } from '../../common/auth/jwt-key.service.js';
import type { UploadJwtPayload } from '../../common/auth/jwt-payload.js';
import type {
  CurrentAdminEntity,
  CurrentUserEntity,
} from '../../common/auth/current-actor.js';
import { CosService, type CosObjectInfo } from '../../common/storage/cos.service.js';
import {
  isS3CompatibleDriver,
  type StorageDriver,
} from '../../common/storage/storage.types.js';
import {
  StsService,
  type StsCredentialVo,
} from '../../common/storage/sts.service.js';
import type { S3PostPolicy } from '../../common/storage/s3-post-policy.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  AdminRole,
  AuditStatus,
  MediaStatus,
} from '../../generated/prisma/enums.js';
import {
  KEY_URI_PLACEHOLDER,
  normalizeIv,
  parseKeyBase64,
  parseM3u8,
} from './m3u8.js';
import { resolveScene, type ResolvedScene } from './upload-scene.js';
import type {
  CompleteEpisodeUploadDto,
  InitEpisodeUploadDto,
  UploadStsDto,
} from './dto/upload.dto.js';

/** 播放列表的固定文件名。**只认它**，多码率的 master playlist 本期不支持 */
const PLAYLIST_NAME = 'index.m3u8';

/** 切片扩展名 */
const SEGMENT_EXT = '.ts';

/**
 * **绝不允许上传**的文件名后缀（§3.4.1 / §3.4.5）。
 *
 * `.key` 是 16 字节裸密钥（密钥唯一的本机载体）；`.manifest.json` 是工具产出的
 * **本地清单**、不属于产物集 —— 2026-10-02 起它不再含 `keyBase64`，但**旧版
 * 工具**产出的清单仍含，所以照旧一刀切排除。
 *
 * ⚠️ 上传端（**不在本仓库**，见 `s01-upload` 3.4.1 的两道防线表）也要按
 * 同一份名单过滤。服务端这边只有校验 12 一处消费点 —— 它是**兜底闸**，
 * 不是第一道防线。
 */
const SECRET_FILE_SUFFIXES = ['.key', '.manifest.json'];

/** `uploadToken` 有效期。比 STS 凭证（30 分钟）长，留出完整的上传时间 */
const UPLOAD_TOKEN_TTL = '2h';

/**
 * `index.m3u8` 的大小上限。
 *
 * 真实播放列表每切片约 60 字节，2 MB 够放三万多条。设上限的唯一目的是
 * **不让 `complete` 把任意大的对象读进内存** —— 见校验 1b。
 */
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;

export interface InitEpisodeUploadVo {
  episodeId: number;
  /** 带时间戳的版本化前缀，**每次 init 都不同**（见 6.7） */
  prefix: string;
  uploadToken: string;
  region: string;
  bucket: string;
  /**
   * COS 直传凭证。**与 `post` 恰好一个非空，由 `driver` 决定**：
   * `driver === 'tencent-cos'` 时为它，S3 协议驱动（`aws-s3` / `aliyun-oss`）时为 `null`。
   *
   * ⚠️ **S3 协议侧没有 STS 凭证** —— `AssumeRole` 已整条删除，直传只走
   * 预签名 POST（见 `post`）。客户端必须按 `driver` 取用，不能假定它非空。
   */
  credentials: StsCredentialVo | null;
  /**
   * S3 直传用的预签名 POST（`url` + `fields`）。**与 `credentials` 恰好一个非空，
   * 由 `driver` 决定**：S3 协议驱动（`aws-s3` / `aliyun-oss`）时为它，
   * `tencent-cos` 时为 `null`。
   *
   * ⚠️ 类型直接复用 `common/storage/s3-post-policy.ts` 的 `S3PostPolicy` ——
   * 另造一个同形接口会在两侧漂移时让客户端拿到的字段与签名对不上。
   */
  post: S3PostPolicy | null;
  /**
   * 本次直传该用哪套客户端 SDK。**必须由服务端下发**：
   * `cos-js-sdk-v5` 与 S3 完全不通，让客户端自己猜会在换云时
   * 表现成「上传全 403」。S3 协议驱动（`aws-s3` / `aliyun-oss`）都吃
   * `post`（PresignedPostVo），不需要再细分。
   */
  driver: StorageDriver;
}

export interface CompleteEpisodeUploadVo {
  mediaStatus: MediaStatus;
  segmentCount: number;
  durationMs: number;
  videoSize: number;
}

export interface EpisodeMediaStatusVo {
  episodeId: number;
  mediaStatus: MediaStatus;
  /** 16 字节密钥的标准 base64；**未加密时为 `null`** */
  hlsKey: string | null;
  segmentCount: number;
  durationMs: number;
  videoSize: number;
  videoUrl: string | null;
  updatedAt: Date;
}

export interface StsSceneVo {
  prefix: string;
  region: string;
  bucket: string;
  /**
   * COS 直传凭证。**与 `post` 恰好一个非空，由 `driver` 决定**：
   * `driver === 'tencent-cos'` 时为它，S3 协议驱动（`aws-s3` / `aliyun-oss`）时为 `null`。
   *
   * ⚠️ **S3 协议侧没有 STS 凭证**（不再有 `AssumeRole`），直传只走预签名 POST。
   */
  credentials: StsCredentialVo | null;
  /**
   * S3 直传用的预签名 POST（`url` + `fields`）。**与 `credentials` 恰好一个非空，
   * 由 `driver` 决定**：S3 协议驱动（`aws-s3` / `aliyun-oss`）时为它，
   * `tencent-cos` 时为 `null`。
   *
   * 与 `InitEpisodeUploadVo.post` 复用同一个类型（`S3PostPolicy`）。
   */
  post: S3PostPolicy | null;
  /**
   * 该场景的公开访问域名。**两个场景目前都是 `null`** ——
   * 封面/反馈图还没有配公开域名。
   *
   * 客户端拼对象名的依据是返回的 `prefix` + 它自己选的文件名：
   * 提交给 `b03-content` 的 `cover` 就是 `cover/{adminId}/{文件名}`，
   * 与 `videoUrl` 存相对路径是同一套约定（见 6.6）。
   */
  publicUrl: string | null;
  /**
   * 本次直传该用哪套客户端 SDK（与 `InitEpisodeUploadVo` 同源）。
   * 封面 / 运营位 / 反馈图走的是这条链路，客户端同样不许自己猜。
   */
  driver: StorageDriver;
}

/**
 * 上传模块（`s01-upload`）。**C 端与 B 端共用一个 Service，两个 Controller 分端**。
 *
 * 本模块的核心价值全在 `completeEpisodeUpload` 的校验清单里 ——
 * 签发凭证本身是薄薄一层，而「客户端传上来的东西是不是它声称的那样」
 * 只能在这里查。
 */
@Injectable()
export class UploadService {
  private readonly logger = new Logger(UploadService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly keys: JwtKeyService,
    private readonly cos: CosService,
    private readonly sts: StsService,
  ) {}

  // ────────────────────────── ① init ──────────────────────────

  /**
   * 对**已存在的剧集**签发直传凭证。
   *
   * ⚠️ **本接口不创建剧集记录**（见 6.11）。建行是 `b03-content` 的职责，
   * 两个入口都建行会撞 `UNIQUE(dramaId, epNo)`。
   */
  async initEpisodeUpload(
    admin: CurrentAdminEntity,
    dto: InitEpisodeUploadDto,
  ): Promise<InitEpisodeUploadVo> {
    const ep = await this.loadOwnedEpisode(admin, dto.episodeId);
    this.assertUploadable(ep.auditStatus, ep.drama.auditStatus);

    // ⚠️ 时间戳而不是自增版本号：版本号要在 drama_episode 上加 media_version
    //    字段（一次迁移），而时间戳零 schema 变更就达到「每次重传路径都不同」。
    //    这正是我们要的全部 —— 旧切片不会被同名覆盖，CDN 缓存不会混播。
    //
    // ⚠️ **后缀不是装饰**：`Date.now()` 只有毫秒精度，同一毫秒内的两次 `init`
    //    会得到**完全相同**的前缀 —— 于是「每次重传路径都不同」这条保证被击穿，
    //    两次上传互相覆盖，正是 6.7 要避免的 CDN 缓存混播。加 6 位随机后
    //    同毫秒碰撞概率可忽略（浏览器里正常也不会这么快，但脚本会）。
    const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`;
    const prefix = `hls/${ep.dramaId}/${ep.id}/${stamp}/`;

    const uploadToken = await this.jwt.signAsync(
      { type: 'upload', eid: ep.id, prefix, uid: admin.id } satisfies UploadJwtPayload,
      { secret: this.keys.adminSecret, expiresIn: UPLOAD_TOKEN_TTL },
    );

    // ⚠️ **两类直传机制不同，返回值恰好一个非空**（见两个 VO 的类型说明）：
    //    `tencent-cos` → `credentials`（限定前缀的临时凭证）；
    //    S3 协议驱动（`aws-s3` / `aliyun-oss`）→ `post`（预签名 POST）。
    //    **S3 协议侧没有 STS 凭证**，`AssumeRole` 已整条删除。
    // ⚠️ 分流判据用 `isS3CompatibleDriver`，不是 `=== 'aws-s3'`：新增第三朵
    //    S3 协议云时漏改一处就会走 COS 的 STS 通道（客户端全 403）。
    const direct =
      isS3CompatibleDriver(this.cos.driver)
        ? {
            credentials: null,
            // ⚠️ **D9 的能力缺口（事实说明，不是待办）**：`suffixes`（后缀白名单）
            //    在 S3 协议侧**被忽略** —— 预签名 POST 的 policy 只有 `eq` /
            //    `starts-with` / `content-length-range` 三类条件，表达不了
            //    「后缀必须是 `.ts`」，`signPresignedPost` 也因此只收 `prefix`。
            //    这份白名单在 COS 上是「密钥类文件根本写不进桶」的落点，
            //    在 S3 协议侧**不存在**：只剩 `complete` 的校验 12 兜底，
            //    而它只列**当前版本目录**。见 `s3-post-policy.ts` 的
            //    `S3_POST_CAPABILITY_NOTE`。
            post: await this.sts.signPresignedPost({ prefix }),
          }
        : {
            credentials: await this.sts.signUpload({
              prefix,
              // 权限边界放宽到「这一集」而不是「这一版」：创作者重传时不该再申请一次
              // 新凭证，而同一集的所有历史版本目录本来就归同一个人
              resourcePrefix: `hls/${ep.dramaId}/${ep.id}/`,
              // 切片产物只有这两类 —— 密钥类文件（`.key` / `.manifest.json`）
              // 在 COS 层就写不进去（见 StsService.signUpload 的说明）。
              // ⚠️ 用 `SEGMENT_EXT` 而不是字面量 `.ts`：凭证**放行**的后缀与
              //    complete **识别**切片的后缀必须是同一个事实来源
              suffixes: [SEGMENT_EXT, PLAYLIST_NAME],
            }),
            post: null,
          };

    return {
      episodeId: ep.id,
      prefix,
      uploadToken,
      region: this.cos.region,
      bucket: this.cos.bucket,
      ...direct,
      driver: this.cos.driver,
    };
  }

  // ────────────────────────── ② complete ──────────────────────────

  /**
   * 校验切片完整性。**本模块的核心价值**。
   *
   * 校验清单见 `s01-upload` 6.4；下面每条都标了编号，便于对照。
   * 编号 0 与 0b 必须在任何**写操作之前** —— 越权者不该有能力改动别人的剧集状态。
   */
  async completeEpisodeUpload(
    admin: CurrentAdminEntity,
    dto: CompleteEpisodeUploadDto,
  ): Promise<CompleteEpisodeUploadVo> {
    // ── 取前缀：从签名 token 里取，**不信客户端传的路径**（6.4.1）──
    const payload = await this.verifyUploadToken(dto.uploadToken);

    // token 里的 uid 是第二道：即使 token 泄露，他人也用不了
    if (payload.uid !== admin.id) {
      throw new BizException(EC.UPLOAD_SESSION_INVALID);
    }

    // ── 校验 0：归属。**init 校验过不算数**，本接口有副作用必须自己再查 ──
    const ep = await this.loadOwnedEpisode(admin, payload.eid);

    // ── 校验 0b：状态。同上，且这道更关键 ——
    //    init 与 complete 之间隔着整个上传时长（token 2 小时有效），
    //    这期间剧可能已经提交审核。不在写之前再查一次的话，
    //    「剧进入 PENDING 后仍能被 complete 置为 READY」就是一个真实路径。
    this.assertUploadable(ep.auditStatus, ep.drama.auditStatus);

    const prefix = payload.prefix;

    // ── 校验 0c：token 里的前缀必须指向**这一集**（纵深防御）──
    //    前缀只由服务端签发，所以正常路径上必然一致。这条防的是
    //    「token 被重放/串用」——那时 `eid` 与 `prefix` 会指向不同的集，
    //    而形态校验（0-1-2 的数字段）拦不住。
    if (!prefix.startsWith(`hls/${ep.dramaId}/${ep.id}/`)) {
      this.logger.error(
        `uploadToken 的 prefix 与剧集不匹配：episode=${ep.id} prefix=${prefix}`,
      );
      throw new BizException(EC.UPLOAD_SESSION_INVALID);
    }

    // ⚠️ 从这里往下全都是「内容校验 + 成功写入」。**整段包在 try 里，
    //    任何业务失败都统一置 INVALID** —— 而不是在每个 throw 前手写一次
    //    `markInvalid`。后者漏一处就会出现「10406 把集置成 INVALID、
    //    10407 却留在 PENDING」这种不一致，而客户端会照状态显示不同的文案。
    //
    // ⚠️ 校验 0 / 0b（归属与状态）**刻意留在 try 外面**：那是越权，
    //    越权者不该有能力改动别人的剧集状态。
    try {
      const files = await this.cos.listObjects(prefix);

      // ── 校验 12：清单里出现密钥类文件 → **删除 + 拒绝**（不只是拒绝）──
      //    删的理由有两个，缺一不可：① 密钥已在 CDN 加速前缀下，泄漏不可逆
      //    ② STS 凭证不给 DeleteObject，客户端删不掉，而重试复用同一个 prefix
      //    → 每一次 complete 都会再次命中 10420，创作者陷入无法自救的死循环
      //
      //  ⚠️ **`.manifest.json` 与 `.key` 同等对待。** 它是切片目录的**兄弟
      //     文件**、不属于上传产物集；**旧版工具**产出的清单里还含 `keyBase64`
      //     明文密钥（2026-10-02 起工具已删该字段，但旧产物仍可能在外）。
      //     原来只认 `.key` 的话，传上来的 manifest 会**静静留在桶里没人清理** ——
      //     旧格式与 `.key` 泄漏是同一个事故，只是换了个文件名。
      const leakedKeys = files.filter((f) =>
        SECRET_FILE_SUFFIXES.some((s) => f.key.toLowerCase().endsWith(s)),
      );
      if (leakedKeys.length > 0) {
        // ⚠️ **先记日志再删。** 删除是网络调用，可能失败；
        //    而"某集的密钥正躺在 CDN 加速前缀下"是**安全事件**，
        //    绝不能因为删除抛错就一行日志都没有 —— 早期实现把日志放在
        //    删除之后，删除一失败就既无业务码也无痕迹。
        // ⚠️ 用**相对前缀的路径**而不是 basename：同名的
        //    `a/k.key` 与 `b/k.key` 一起泄漏时，basename 会让
        //    `deleted` 与 `failed` 里出现同一个 `k.key`，客户端无法定位。
        //    与校验 4 的口径一致。
        const names = leakedKeys.map((f) => f.key.slice(prefix.length));
        this.logger.error(
          `上传清单里出现 .key 文件（密钥不应上传）：episode=${ep.id} prefix=${prefix} 文件=${names.join(', ')}`,
        );

        // ⚠️ 用 allSettled 而不是串行 await —— 串行时第一个失败会中断，
        //    后面那些**根本不会被尝试删除**，泄漏面白白留着。
        const results = await Promise.allSettled(
          leakedKeys.map((obj) => this.cos.deleteObject(obj.key)),
        );
        const failed = names.filter((_, i) => results[i]!.status === 'rejected');
        const deleted = names.filter((_, i) => results[i]!.status === 'fulfilled');

        if (failed.length > 0) {
          this.logger.error(
            `部分 .key 删除失败，需人工处理：episode=${ep.id} prefix=${prefix} 失败=${failed.join(', ')}`,
          );
        }

        // ⚠️ **无论删除结果如何都抛 10420。** 删除失败时若改抛 500，
        //    上传端只会看到一个框架错误，不知道是自己的过滤逻辑漏了，
        //    而重试是文档写明的恢复路径（见 6.4 校验 12）。
        throw new BizException(EC.KEY_FILE_IN_UPLOAD, undefined, {
          deleted,
          failed,
        });
      }

      // ── 校验 1：index.m3u8 存在 ──
      const playlistKey = `${prefix}${PLAYLIST_NAME}`;
      const playlist = files.find((f) => f.key === playlistKey);
      if (!playlist) {
        throw new BizException(EC.M3U8_NOT_FOUND);
      }

      // ── 校验 1b：播放列表大小上限 ──
      //    下面要把它整个读进内存。ListObjects 已经给了 Size，这里顺手拦一道 ——
      //    没有上限的话，一个被塞进几百 MB 的 `index.m3u8` 会让进程直接 OOM，
      //    而 OOM 是 `AllExceptionsFilter` 兜不住的。
      //    真实的播放列表是每切片约 60 字节，2 MB 够放三万多条。
      if (playlist.size > MAX_PLAYLIST_BYTES) {
        throw new BizException(
          EC.M3U8_INVALID,
          `index.m3u8 过大（${playlist.size} 字节，上限 ${MAX_PLAYLIST_BYTES}）`,
        );
      }

      // ── 校验 2：至少 1 个 .ts ──
      //
      // ⚠️ **只认前缀的「直接子文件」** —— `listObjects` 对前缀是**递归**的，
      //    所以 `{prefix}out/seg_0000.ts` 也在清单里。若拿 `basename` 去比
      //    （早期实现就是这么写的），它会让 m3u8 里引用的 `seg_0000.ts`
      //    被判成"已上传"，而播放器实际请求的是 `{prefix}seg_0000.ts` ——
      //    那个对象并不存在。于是**产物不完整却被判成完整**，
      //    正是本模块存在的理由被反过来用来骗过它自己。
      const directFiles = files.filter((f) =>
        isDirectChild(prefix, f.key),
      );
      const uploadedSegments = directFiles.filter((f) =>
        f.key.toLowerCase().endsWith(SEGMENT_EXT),
      );
      if (uploadedSegments.length === 0) {
        throw new BizException(EC.SEGMENTS_MISSING, undefined, {
          mediaStatus: MediaStatus.INVALID,
          missing: [],
        });
      }

      // ── 校验 3 / 5 / 6 / 7 / 8：内容解析（在 parseM3u8 里，失败各自抛码）──
      const content = await this.readPlaylist(playlistKey);
      const parsed = parseM3u8(content);

      // ── 校验 4：m3u8 引用的每个 ts 都已上传 ──
      //    只返回**缺了哪几个**，客户端补传即可，不必整个目录重传。
      //    比较的是**相对前缀的文件名**（两边都已经是直接子文件名，
      //    见校验 2 的说明），所以子目录里的同名文件骗不过去。
      const uploadedNames = new Set(
        uploadedSegments.map((f) => f.key.slice(prefix.length)),
      );
      const missing = parsed.segmentNames.filter((n) => !uploadedNames.has(n));
      if (missing.length > 0) {
        throw new BizException(
          EC.SEGMENTS_MISSING,
          `缺少 ${missing.length} 个切片文件`,
          { mediaStatus: MediaStatus.INVALID, missing },
        );
      }

      // ── 校验 9–11、13：加密一致性 ──
      const hlsKey = this.resolveKeyMaterial(parsed, dto);

      // ── 全部通过：一次性写入。密钥、videoUrl、状态在同一行同一条语句里，
      //    结构上不可能出现「标记 READY 但密钥没写」的中间态（见 6.12）──
      const videoSize = uploadedSegments.reduce((sum, f) => sum + f.size, 0);

      await this.prisma.dramaEpisode.update({
        where: { id: ep.id },
        data: {
          videoUrl: `${prefix}${PLAYLIST_NAME}`,
          hlsKey,
          mediaStatus: MediaStatus.READY,
          segmentCount: parsed.segmentNames.length,
          durationMs: parsed.durationMs,
          videoSize: BigInt(videoSize),
        },
      });

      return {
        mediaStatus: MediaStatus.READY,
        segmentCount: parsed.segmentNames.length,
        durationMs: parsed.durationMs,
        videoSize,
      };
    } catch (e) {
      if (e instanceof BizException) await this.markInvalid(ep.id);
      // 非 BizException（COS 挂了、DB 挂了）不置 INVALID ——
      // 那是运维故障不是产物问题，把集打成 INVALID 会让创作者以为要重传
      throw e;
    }
  }

  // ────────────────────────── ③ status ──────────────────────────

  async episodeMediaStatus(
    admin: CurrentAdminEntity,
    episodeId: number,
  ): Promise<EpisodeMediaStatusVo> {
    const ep = await this.loadOwnedEpisode(admin, episodeId);

    return {
      episodeId: ep.id,
      mediaStatus: ep.mediaStatus,
      // ⚠️ `Bytes` 列出来是 `Uint8Array`，必须显式转 base64。
      //    直接 `toString()` 会得到 "1,2,3,..." 这种逗号分隔的十进制串，
      //    而客户端按 base64 解 —— 又是一个"返回了但完全不能用"的响应。
      hlsKey: ep.hlsKey ? Buffer.from(ep.hlsKey).toString('base64') : null,
      segmentCount: ep.segmentCount,
      durationMs: ep.durationMs,
      videoSize: Number(ep.videoSize ?? 0),
      videoUrl: ep.videoUrl,
      updatedAt: ep.updatedAt,
    };
  }

  // ────────────────────────── ④ 通用凭证 ──────────────────────────

  /** B 端：`drama_cover` */
  async signAdminScene(
    admin: CurrentAdminEntity,
    dto: UploadStsDto,
  ): Promise<StsSceneVo> {
    const scene = resolveScene(dto.scene, dto.contentType, dto.size, {
      end: 'admin',
      id: admin.id,
      role: admin.role,
    });
    return this.signSceneInternal(scene);
  }

  /**
   * C 端：`feedback_image`。
   *
   * ⚠️ `user` 可空是类型使然（`@CurrentUser()` 在 `@OptionalAuth()` 下给 null），
   * 不是业务上允许匿名。**这里必须显式拒绝**，见控制器上的说明。
   */
  async signUserScene(
    user: CurrentUserEntity | null,
    dto: UploadStsDto,
  ): Promise<StsSceneVo> {
    if (!user) throw new BizException(EC.UNAUTHORIZED);

    const scene = resolveScene(dto.scene, dto.contentType, dto.size, {
      end: 'user',
      id: user.id,
    });
    return this.signSceneInternal(scene);
  }

  private async signSceneInternal(scene: ResolvedScene): Promise<StsSceneVo> {
    // ⚠️ 对象名由**客户端**定，所以前缀必须以 `/` 结尾 —— 少了它，
    //    `cover/42` 会与 `cover/4200/` 撞成一个前缀（`cover/420`），
    //    创作者之间就此出现互相覆盖的能力
    const prefix = scene.prefix.endsWith('/') ? scene.prefix : `${scene.prefix}/`;

    // ⚠️ 图片场景的凭证**按 scene 表推导的后缀白名单**放行（jpg/png/webp）——
    //    在 `resolveScene` 里与 `contentTypes` 同源推导，改 scene 表即改 policy。
    //    这组后缀不能省：白名单写死过 `.ts` + `index.m3u8`，那期间图片场景签出来的
    //    凭证**一张图都传不上去**（COS 层 403，见 StsService.signUpload）
    //
    // ⚠️ 按 driver 分流：**恰好一个非空**（同 `initEpisodeUpload`）。
    const direct =
      isS3CompatibleDriver(this.cos.driver)
        ? {
            credentials: null,
            // ⚠️ **D9 的能力缺口（事实说明，不是待办）**：`scene.suffixes`（后缀
            //    白名单）在 S3 协议侧**被忽略** —— 预签名 POST 的 policy 只有
            //    `eq` / `starts-with` / `content-length-range` 三类条件，表达不了
            //    「后缀必须是 `.jpg`」；`signPresignedPost` 也只收 `prefix`，没有这个参数。
            //    于是 S3 协议侧不存在「后缀不对就写不进桶」这层防护，只剩 `complete`
            //    的校验 12（且它只覆盖 HLS 链路，图片链路连兜底都没有）。
            //    见 `s3-post-policy.ts` 的 `S3_POST_CAPABILITY_NOTE`。
            post: await this.sts.signPresignedPost({ prefix }),
          }
        : {
            credentials: await this.sts.signUpload({
              prefix,
              suffixes: scene.suffixes,
            }),
            post: null,
          };

    return {
      prefix,
      region: this.cos.region,
      bucket: this.cos.bucket,
      ...direct,
      publicUrl: null,
      driver: this.cos.driver,
    };
  }

  // ────────────────────────── 内部 ──────────────────────────

  /**
   * 加载剧集并校验归属。
   *
   * ⚠️ 归属条件写进 `where` 而不是查出来再 if —— 后者在「查到了但不该给」
   * 与「压根不存在」两种情况下都要走同一分支，容易写漏一处。
   * 两种都返回 `10408`，**不区分**，避免探测出别人有哪些 episodeId。
   */
  private async loadOwnedEpisode(
    admin: CurrentAdminEntity,
    episodeId: number,
  ): Promise<{
    id: number;
    dramaId: number;
    auditStatus: AuditStatus;
    mediaStatus: MediaStatus;
    segmentCount: number;
    durationMs: number;
    videoSize: bigint | null;
    videoUrl: string | null;
    hlsKey: Uint8Array | null;
    updatedAt: Date;
    drama: { auditStatus: AuditStatus };
  }> {
    const ep = await this.prisma.dramaEpisode.findFirst({
      where: {
        id: episodeId,
        // 创作者只能碰自己的剧；超管不受限
        drama:
          admin.role === AdminRole.CREATOR ? { creatorId: admin.id } : {},
      },
      select: {
        id: true,
        dramaId: true,
        auditStatus: true,
        mediaStatus: true,
        segmentCount: true,
        durationMs: true,
        videoSize: true,
        videoUrl: true,
        hlsKey: true,
        updatedAt: true,
        drama: { select: { auditStatus: true } },
      },
    });

    if (!ep) throw new BizException(EC.EPISODE_NOT_FOUND_OR_FORBIDDEN);
    return ep;
  }

  /**
   * 能不能传片（`s01-upload` 6.3 的组合表）。
   *
   * ⚠️ **判据是 `auditStatus`，不是 `shelfStatus`。** 这是本模块最容易写错、
   * 后果最严重的地方 —— `shelfStatus = OFFLINE` 有**三种**来源：
   *
   *   ① 从未过审的增量集（`DRAFT`）→ 放行
   *   ② 曾过审、因整剧下架被联动置离线（`APPROVED`）→ **绝不能放行**
   *      （否则「下架 → 重传 → 重新上架」是一条完整的绕过审核路径）
   *   ③ 曾过审、被举报下架（`REJECTED`，b07 的 `OFFLINE_EPISODE`）→ **放行**
   *      —— 产品决策 2026-09-30：集已离线、用户看不到，创作者需要一个
   *      自纠错通道，改完必须重审才能上线。见 `b03-content.md` 5.1。
   *      （③ 之所以安全：集不是 `APPROVED`，5.10 的重新上架恢复不了它。）
   *
   * 后两种在 `shelfStatus` 上完全一样、在 `auditStatus` 上不同 —— 这就是
   * 判据必须落在 `auditStatus` 的原因。
   */
  private assertUploadable(
    episodeAudit: AuditStatus,
    dramaAudit: AuditStatus,
  ): void {
    // ① 剧在待审核 → 全字段锁（不允许加集，也不允许传片）
    if (dramaAudit === AuditStatus.PENDING) {
      throw new BizException(EC.EPISODE_STATE_NOT_UPLOADABLE);
    }

    // ② 该集已过审或正在审核 → 不允许传片。
    //    已过审 = 已播出内容，要改只能走「下架 → 撤回 → 编辑 → 重审」
    if (
      episodeAudit === AuditStatus.APPROVED ||
      episodeAudit === AuditStatus.PENDING
    ) {
      throw new BizException(EC.EPISODE_STATE_NOT_UPLOADABLE);
    }
  }

  /**
   * 读播放列表。
   *
   * 列清单时已经确认它存在，但**两次调用之间可能被删** ——
   * 所以这里用 `tryGetObject` 把「不存在」映射成 `10405`，
   * 而不是让它冒成一个 500。
   */
  private async readPlaylist(key: string): Promise<string> {
    // ⚠️ **有界读取，不是"先看 Size 再整个读"。**
    //    校验 1b 看的是 `ListObjects` 那一刻的 `Size`，而这次 `GetObject`
    //    是之后另一次往返 —— 中间对象可以被覆盖（上传凭证 30 分钟有效、
    //    权限边界是整集目录，见 6.2）。只靠那次检查的话，一个在窗口里被
    //    换成几 GB 的对象会直接把进程读 OOM，而 OOM 是全局过滤器兜不住的。
    //    `maxBytes` 走 HTTP `Range`，读多少由**这次请求自己**决定。
    const buf = await this.cos.tryGetObject(key, {
      maxBytes: MAX_PLAYLIST_BYTES,
    });
    if (!buf) throw new BizException(EC.M3U8_NOT_FOUND);

    // 带 `Range: bytes=0-N` 时最多拿到 N+1 字节 —— 多出来的那 1 字节
    // 就是"对象比上限大"的信号
    if (buf.length > MAX_PLAYLIST_BYTES) {
      throw new BizException(
        EC.M3U8_INVALID,
        `index.m3u8 超过 ${MAX_PLAYLIST_BYTES} 字节`,
      );
    }

    // m3u8 是纯文本，工具产出 UTF-8。
    // 这里不显式剥 BOM —— `parseM3u8` 的逐行 `trim()` 已经把 U+FEFF 当空白
    // 处理掉了，带 BOM 的产物照常能解析（有实测断言钉着这个行为）。
    // 显式再剥一次只会让人以为"不剥就会坏"。
    return buf.toString('utf8');
  }

  /**
   * 校验 9–11、13，返回要落库的密钥字节（未加密时为 `null`）。
   *
   * **判据是 m3u8 里有没有 `EXT-X-KEY`，不是请求体里有没有 `key`** ——
   * 两者不一致时分别报 10416 / 10417，四种组合见 6.12 的对照表。
   */
  private resolveKeyMaterial(
    parsed: ReturnType<typeof parseM3u8>,
    dto: CompleteEpisodeUploadDto,
  ): Uint8Array<ArrayBuffer> | null {
    const submitted = dto.key;

    // ⚠️ **判定「有没有提交密钥」看的是 `keyBase64` 有没有内容，不是
    //    `key` 对象在不在。** 上传端取密钥失败时会漏掉字段（而不是给空串），
    //    那时 `key` 可能是个残对象 —— 按「没提供密钥材料」处理才与
    //    3.4.5 的表格一致（字段缺失 → 走 6.12 的组合表判 10416/10417）。
    //    DTO 侧因此把两个字段都标成了可选，让这些输入能走到这里而不是
    //    被 ValidationPipe 拦成通用的 10001。
    const hasKeyMaterial = (submitted?.keyBase64 ?? '') !== '';

    if (parsed.hasKeyLine && !hasKeyMaterial) {
      throw new BizException(EC.KEY_MATERIAL_REQUIRED);
    }
    if (!parsed.hasKeyLine && hasKeyMaterial) {
      throw new BizException(EC.KEY_MATERIAL_UNEXPECTED);
    }
    if (!parsed.hasKeyLine) return null;

    // ── 校验 10：URI 必须是字面量占位符 ──
    //    工具版本不匹配时会把绝对地址写进来。不拦的话 `c05-play` 的替换失配，
    //    结果是**切片正常、上传正常、播放时才发现密钥取不到**。
    if (parsed.keyUri !== KEY_URI_PLACEHOLDER) {
      throw new BizException(
        EC.KEY_URI_NOT_PLACEHOLDER,
        `EXT-X-KEY 的 URI 必须是占位符 ${KEY_URI_PLACEHOLDER}，实际为 "${parsed.keyUri ?? '(缺失)'}"`,
      );
    }

    // ── 校验 11：IV 一致（必须归一化后比，见 normalizeIv 的说明）──
    if (parsed.keyIv === null) {
      throw new BizException(EC.KEY_IV_MISMATCH, 'm3u8 的 EXT-X-KEY 缺少 IV 属性');
    }
    const ivFromPlaylist = normalizeIv(parsed.keyIv);
    // ⚠️ `?? ''`：`ivHex` 缺失时交给 `normalizeIv` 报 `10419`
    //    （「归一化后不是 32 位 hex」），而不是在这里崩成 500
    const ivFromRequest = normalizeIv(submitted!.ivHex ?? '');
    if (ivFromPlaylist !== ivFromRequest) {
      throw new BizException(
        EC.KEY_IV_MISMATCH,
        `m3u8 里的 IV 与提交的 ivHex 不一致：${ivFromPlaylist} ≠ ${ivFromRequest}`,
      );
    }

    // ── 校验 13：密钥材料本身合法 ──
    //    不在这里拦的话，非法密钥会原样落库，直到播放时才在密钥端点炸出 500
    return parseKeyBase64(submitted!.keyBase64!);
  }

  /**
   * 校验失败时把该集置为 `INVALID`。
   *
   * **只记状态，不改内容** —— `videoUrl` / `hlsKey` 保持原值不动。
   * 失败的上传不该把上一版能用的地址清掉：创作者修好之后重传即可，
   * 而清掉会让「传错一次」变成「把原来能播的也弄没了」。
   */
  private async markInvalid(episodeId: number): Promise<void> {
    try {
      await this.prisma.dramaEpisode.update({
        where: { id: episodeId },
        data: { mediaStatus: MediaStatus.INVALID },
      });
    } catch (e) {
      // ⚠️ 置 INVALID 失败**绝不能掩盖原始错误** —— 客户端要看的是
      //    "缺 3 个切片"（10406），不是"数据库写失败"。同
      //    `OperationLogInterceptor` 的「写日志失败不影响业务」。
      this.logger.error(`标记 episode=${episodeId} 为 INVALID 失败`, e as Error);
    }
  }

  /** 校验 `uploadToken`。任何形态问题一律 `10404`，不向外区分原因 */
  private async verifyUploadToken(token: string): Promise<UploadJwtPayload> {
    let payload: UploadJwtPayload;
    try {
      payload = await this.jwt.verifyAsync<UploadJwtPayload>(token, {
        secret: this.keys.adminSecret,
      });
    } catch {
      throw new BizException(EC.UPLOAD_SESSION_INVALID);
    }

    // `type` 是第二道防线：即使两个密钥被配成一样，普通登录 token 也过不来
    if (payload.type !== 'upload') {
      throw new BizException(EC.UPLOAD_SESSION_INVALID);
    }
    // prefix 由服务端在 init 时定死，但它是 JWT 载荷、客户端能**看见**。
    // 这里只做形态校验，防的是一个被篡改的实现把 `../` 或绝对 URL 塞进来 ——
    // 签名保证了它改不了，这条是纵深防御，不是主防线。
    // （「这个前缀真的属于这一集」由 `complete` 里的校验 0c 负责。）
    if (!/^hls\/\d+\/\d+\/\d+-[0-9a-f]{6}\/$/.test(payload.prefix)) {
      this.logger.error(
        `uploadToken 里的 prefix 形态非法：${payload.prefix}（token 可能由非本服务签发）`,
      );
      throw new BizException(EC.UPLOAD_SESSION_INVALID);
    }

    return payload;
  }
}

/**
 * `key` 是否是 `prefix` 的**直接子文件**（不含子目录里的）。
 *
 * ⚠️ `listObjects` 对前缀是**递归**的，返回的清单里混着任意深度的对象。
 * 校验切片完整性时必须把它们排除掉，否则「子目录里有个同名文件」
 * 会被当成「这个切片已经传了」—— 见 `complete` 校验 2 的说明。
 */
function isDirectChild(prefix: string, key: string): boolean {
  if (!key.startsWith(prefix)) return false;
  const rel = key.slice(prefix.length);
  return rel !== '' && !rel.includes('/');
}

/** 类型出口，供控制器在需要时引用 */
export type { CosObjectInfo };
