import { BizException } from '../../common/exceptions/biz.exception.js';
import { EC } from '../../common/constants/error-code.js';
import { AdminRole } from '../../generated/prisma/enums.js';

/**
 * 通用上传场景表（`s01-upload` §四）。
 *
 * **纯数据 + 纯函数，不碰数据库也不碰网络** —— 与 `m3u8.ts` 同理：
 * 越权判定这种一旦写错就是安全事故的东西，必须能脱离框架单测。
 */

/** 允许的 MIME → 落库用的扩展名。**MIME 是客户端申报的，扩展名才是我们写进前缀的依据** */
export type ContentTypeMap = Readonly<Record<string, string>>;

/** 5 MB。封面与反馈图都是小图 */
const IMAGE_MAX_SIZE = 5 * 1024 * 1024;

const IMAGE_TYPES: ContentTypeMap = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export interface UploadSceneSpec {
  /** 允许的**端**。`/admin/upload/sts` 只服务 `admin`，`/user/upload/sts` 只服务 `user` */
  end: 'admin' | 'user';
  /** 允许的角色。`null` = 任意已登录用户（C 端场景） */
  roles: readonly AdminRole[] | null;
  /** 申报大小上限（字节） */
  maxSize: number;
  contentTypes: ContentTypeMap;
  /**
   * 写入前缀。由服务端按调用者身份拼出，**不接受客户端传入** ——
   * 否则任何人都能把文件写进别人的目录。
   */
  prefix: (actorId: number) => string;
}

/**
 * ⚠️ **`episode_video` 与 `user_avatar` 刻意不在表里。**
 *
 * - `episode_video`：它的前缀由 `episode/init` 按「剧 / 集 / 时间戳」分配
 *   （见 `s01-upload` 6.7），推不出一个由调用者身份决定的固定前缀。
 *   放进本表会诱导实现者给它编一个 `hls/{adminId}/` 之类的假前缀。
 * - `user_avatar`：本期不实现（见 `s01-upload` §四与 `c02-account` 5.1）。
 *
 * 两者出现在请求里都会落到「scene 不在表中」→ `10403`，这正是期望行为。
 */
export const UPLOAD_SCENES: Readonly<Record<string, UploadSceneSpec>> = {
  drama_cover: {
    end: 'admin',
    // ⚠️ 不含 ADMIN —— ADMIN 有审核权，不能再有内容生产权（同 `b03-content`）
    roles: [AdminRole.SUPER_ADMIN, AdminRole.CREATOR],
    maxSize: IMAGE_MAX_SIZE,
    contentTypes: IMAGE_TYPES,
    prefix: (adminId) => `cover/${adminId}/`,
  },
  feedback_image: {
    end: 'user',
    roles: null,
    maxSize: IMAGE_MAX_SIZE,
    contentTypes: IMAGE_TYPES,
    prefix: (userId) => `feedback/${userId}/`,
  },
};

export interface ResolvedScene {
  spec: UploadSceneSpec;
  /** 客户端应当写入的前缀，如 `cover/42/` */
  prefix: string;
  /** 按申报的 MIME 推出的扩展名 */
  ext: string;
  /**
   * 该场景签发凭证时的**后缀白名单**（见 `StsService.signUpload` 的 `suffixes`）。
   *
   * ⚠️ 由 `contentTypes` 推导而不是各调用点自己拼 —— 这张表是「客户端能写
   * 什么」的唯一事实来源，改表即改 policy。曾经它在签发处被硬编码成切片的
   * `.ts`/`index.m3u8`，图片场景整类传不上去（COS 层 403、服务端无感）。
   */
  suffixes: string[];
}

/**
 * 校验 `scene` + 调用者身份 + 申报的两个字段，一次解析出全部结果。
 *
 * 合并成一个入口是为了让「越权判定」与「它依赖的入参校验」在同一个函数里 ——
 * 拆成三步由调用方串起来，漏掉任何一步都是静默的越权。
 */
export function resolveScene(
  scene: string,
  contentType: string,
  size: number,
  actor: { end: 'admin' | 'user'; id: number; role?: AdminRole },
): ResolvedScene {
  const spec = UPLOAD_SCENES[scene];
  // 失败一律 10403，**不区分「场景不存在」与「角色不允许」** ——
  // 区分开会让未授权者能枚举出系统里有哪些上传场景
  if (!spec) throw new BizException(EC.UPLOAD_SCENE_FORBIDDEN);

  // 端不匹配：拿 C 端的 `feedback_image` 去后台签署就是越权
  if (spec.end !== actor.end) throw new BizException(EC.UPLOAD_SCENE_FORBIDDEN);

  if (spec.roles !== null) {
    // 角色只在 B 端有意义；C 端场景的 roles 恒为 null，走不到这里
    if (actor.role === undefined || !spec.roles.includes(actor.role)) {
      throw new BizException(EC.UPLOAD_SCENE_FORBIDDEN);
    }
  }

  const ext = spec.contentTypes[contentType];
  if (!ext) {
    throw new BizException(
      EC.UNSUPPORTED_FILE_TYPE,
      `不支持的文件类型：${contentType}（允许：${Object.keys(spec.contentTypes).join(' / ')}）`,
    );
  }

  // ⚠️ 这两条是**声明式**校验，不是强制 —— 文件不流经服务端，客户端可以谎报。
  //    真正的强制点在 `complete`（那时才 ListObjects 拿得到真实大小）。
  //    见 `s01-upload` §四的说明与第九节待办 3。
  if (size > spec.maxSize) {
    throw new BizException(
      EC.FILE_TOO_LARGE,
      `文件大小超出限制：申报 ${size} 字节，上限 ${spec.maxSize} 字节`,
    );
  }

  return {
    spec,
    prefix: spec.prefix(actor.id),
    ext,
    suffixes: Object.values(spec.contentTypes).map((e) => `.${e}`),
  };
}
