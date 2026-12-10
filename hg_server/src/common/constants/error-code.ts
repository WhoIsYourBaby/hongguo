/**
 * 错误码总表 —— 各模块区间的单一事实来源。
 *
 * 区间按**模块**分配（不是按业务领域），详见 docs/00-OVERVIEW.md。
 * 新增模块时先在那里登记区间，再回到本文件加码值。
 *
 * ⚠️ `EC` 与 `ERROR_MESSAGE` 必须一一对应。
 *    `error-code.spec.ts` 有一条断言会检查两者的同步性。
 */

/** 命名常量，代码里引用这个 */
export const EC = {
  OK: 0,

  // ── 通用 10000-19999 ──
  INVALID_PARAM: 10001,
  NOT_FOUND: 10002,

  // ── s01-upload 10400-10499 ──
  UNSUPPORTED_FILE_TYPE: 10401,
  FILE_TOO_LARGE: 10402,
  UPLOAD_SCENE_FORBIDDEN: 10403,
  UPLOAD_SESSION_INVALID: 10404,
  M3U8_NOT_FOUND: 10405,
  SEGMENTS_MISSING: 10406,
  M3U8_INVALID: 10407,
  EPISODE_NOT_FOUND_OR_FORBIDDEN: 10408,
  // ⚠️ 10409 已删除，**不要补回来**。它叫「该剧集已上线，不允许重传」，
  //    而「按上线与否判断能否重传」正是审核绕过漏洞的根源：`shelfStatus=OFFLINE`
  //    有两种来源，其中一种是「曾过审、被整剧下架联动置离线」，那种绝不能放行。
  //    留着这个码名会诱导实现者按 shelfStatus 去判。状态违规一律用 10415。
  M3U8_SEGMENT_PATH_NOT_RELATIVE: 10410,
  M3U8_NOT_VOD: 10411,
  M3U8_NO_ENDLIST: 10412,
  M3U8_NO_DURATION: 10413,
  OBJECT_STORAGE_NOT_CONFIGURED: 10414,
  EPISODE_STATE_NOT_UPLOADABLE: 10415,
  KEY_MATERIAL_REQUIRED: 10416,
  KEY_MATERIAL_UNEXPECTED: 10417,
  KEY_URI_NOT_PLACEHOLDER: 10418,
  KEY_IV_MISMATCH: 10419,
  KEY_FILE_IN_UPLOAD: 10420,
  KEY_MATERIAL_INVALID: 10421,

  // ── c01-auth 20000-20099 ──
  USERNAME_TAKEN: 20001,
  BAD_CREDENTIALS: 20002,
  UNAUTHORIZED: 20003,
  USER_DISABLED: 20004,
  WEAK_PASSWORD: 20005,
  TOO_MANY_REQUESTS: 20006,
  INVITE_CODE_INVALID: 20007,
  REGISTER_CLOSED: 20008,

  // ── b01-auth 20100-20199 ──
  ADMIN_BAD_CREDENTIALS: 20101,
  FORBIDDEN: 20102,
  ADMIN_DISABLED: 20103,
  OLD_PASSWORD_WRONG: 20104,
  PASSWORD_UNCHANGED: 20105,
  /**
   * ⚠️ **B 端不复用 C 端的 `20005`**（见 `00-OVERVIEW.md` 「每个模块独占 100 个码值」）。
   *
   * 后台前端拿到 `20005` 时无法判断这是「C 端注册的提示」还是「后台改密的提示」——
   * 两个 App 的错误处理表会互相污染，且 C 端一次文案调整会波及后台。
   */
  ADMIN_WEAK_PASSWORD: 20106,
  /** 改密时账号已不存在（被并发删除）。**不复用 b02 的 `20303`** —— 同上的跨模块理由 */
  ADMIN_SELF_NOT_FOUND: 20107,

  // ── c02-account 20200-20299 ──
  NICKNAME_SENSITIVE: 20201,
  NICKNAME_LENGTH: 20202,
  AVATAR_NOT_AVAILABLE: 20203,
  FEEDBACK_EMPTY: 20204,
  FEEDBACK_TOO_FREQUENT: 20205,
  // 反馈配图不可用（不在本人的 `feedback/{userId}/` 目录下、或超张数上限）。
  // ⚠️ 与 `BANNER_IMAGE_INVALID: 20423` 同一类问题，**不要复用通用的 `10001`**：
  //    那个码在 DTO 校验失败时是 HTTP 400、在 Service 里抛时是 HTTP 200，
  //    按状态码分派的客户端会走错分支；而且它跨了模块段。
  FEEDBACK_IMAGE_INVALID: 20206,

  // ── b02-account 20300-20399 ──
  CANNOT_OPERATE_SELF: 20301,
  ADMIN_USERNAME_TAKEN: 20302,
  ADMIN_NOT_FOUND: 20303,
  SUPER_ADMIN_CREATION_FORBIDDEN: 20304,
  ADMIN_ACCOUNT_DISABLED: 20305,
  /**
   * 密码强度不足。
   *
   * ⚠️ **不复用 c01 的 `20005` 或 b01 的 `20106`** —— 每个模块独占 100 个码值，
   * 跨区间借码会让两个 App 的错误处理表互相污染（同 `20106` 的说明）。
   */
  ACCOUNT_WEAK_PASSWORD: 20306,
  /**
   * 不允许操作超级管理员账号。
   *
   * 与 `SUPER_ADMIN_CREATION_FORBIDDEN`（不允许**创建**）成对 ——
   * 两者合起来才封死超管铸造：不能创建，也不能通过重置密码/禁用
   * 去接管一个已存在的超管。
   */
  SUPER_ADMIN_OPERATION_FORBIDDEN: 20307,

  // ── b03-content 20400-20499 ──
  DRAMA_NOT_FOUND_OR_FORBIDDEN: 20401,
  DRAMA_NEEDS_EPISODE: 20402,
  DRAMA_COVER_REQUIRED: 20403,
  EPISODE_MEDIA_NOT_READY: 20404,
  DRAMA_PRICE_REQUIRED: 20405,
  FREE_EPISODES_EXCEED_TOTAL: 20406,
  DRAMA_CATEGORY_REQUIRED: 20407,
  CATEGORY_IN_USE: 20408,
  // ⚠️ **已停用**（产品口径 2026-10：剧**任何情况下都不允许删除**，见 `DRAMA_DELETE_FORBIDDEN`）
  //    —— 码位保留、不回收、不复用，只为不打断已有客户端的映射表。
  DRAMA_HAS_USER_DATA: 20409,
  DRAMA_STATE_FORBIDS_OPERATION: 20410,
  DRAMA_PRICE_LOCKED: 20411,
  DRAMA_NOT_RETRACTABLE: 20412,
  EPISODE_ALREADY_APPROVED: 20413,
  EPISODE_MEDIA_NOT_UPLOADED: 20414,
  EPISODE_NO_CONFLICT: 20415,
  // ⚠️ 常量名**不能**叫 `EPISODE_NOT_FOUND_OR_FORBIDDEN` —— 那个名字已被 s01 占用
  //    （值为 10408，文案恰好也是「剧集不存在或无权访问」）。同名会触发 TS1117
  //    （对象字面量里重复的属性名），且就算复用它，后台接口会返回 10408
  //    而不是 b03 断言的 20416。两个码语义不同：
  //    `10408` 是**上传侧**的（`episode/init` 的归属），本码是**内容管理侧**的。
  ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN: 20416,
  EPISODE_HAS_USER_DATA: 20417,
  // 分类 / 标签的 id 不存在。**不校验就会撞外键 → P2003 → 90002 + HTTP 500**，
  // 而「分类/标签写接口在批 3、`tag` 表当前是空的」意味着任何非空 tagIds
  // 今天都必然 500。这是把 500 转成可读业务错误的必需步骤。
  // ⚠️ 本码有**两个**消费点，不只是剧的写入侧：
  //    ① `POST/PUT /dramas` 的 `categoryId` / `tagIds` 外键前置校验
  //    ② taxonomy CRUD 自己的「分类 / 标签不存在」（`PUT/DELETE /categories/:id`）
  //    两者的语义完全一致（分类或标签不存在），复用同一个码让客户端只需处理一处。
  DRAMA_TAXONOMY_INVALID: 20418,
  // 分类 / 标签重名。**不能靠数据库的 unique 约束**：
  // `tag.name` 有 `@unique`，撞了是 P2002 → `90001` + HTTP 500；
  // `category.name` **一个约束都没有** —— 两个同名分类在 C 端就是两个
  // 一模一样的 tab，用户无法分辨。所以查重必须在 Service 显式做。
  TAXONOMY_NAME_DUPLICATED: 20419,
  BANNER_NOT_FOUND: 20420,
  // 运营位的跳转配置不合法：`linkType` 与 `linkValue` 不匹配。
  // 典型是 `linkType = DRAMA` 却填了一个不存在的剧 id → C 端点进去空白页。
  BANNER_LINK_INVALID: 20421,
  // 运营位的时间窗非法（`endAt` 不晚于 `startAt`）—— 那样的 banner 永远不会展示
  BANNER_TIME_RANGE_INVALID: 20422,
  // 运营位的图片不可用（桶内路径格式不对，或对象不存在）。
  // ⚠️ **不要复用通用的 `10001`** —— 那个码在 DTO 校验失败时是 HTTP 400、
  //    在 Service 里抛时是 HTTP 200，按状态码分派的客户端会走错分支；
  //    而且它跨了模块段（b03 拥有 20400-20499）。
  BANNER_IMAGE_INVALID: 20423,
  // 剧**任何情况下都不允许删除**（产品口径 2026-10）：只能下架 / 上架。
  // ⚠️ 路由**保留但恒定拒绝** —— 老客户端 / 脚本 / 运维工具拿到明确业务原因，
  //    而不是框架级 404；也留了一处可断言的点守住这条规则。
  DRAMA_DELETE_FORBIDDEN: 20424,
  /**
   * VIP 免费截止集数超过总集数（`0 <= vipFreeEpisodeCount <= totalEpisodes`）。
   *
   * 消费方：`PUT /dramas/:id`（更新）与 `POST /dramas/:id/submit`（提交审核）。
   * ⚠️ **建剧时不校验**（此刻 `totalEpisodes` 为 0，会堵死「先建剧再传片」），
   *    与 `FREE_EPISODES_EXCEED_TOTAL(20406)` 的现状同口径。
   * ⚠️ 不复用 `20406`：两个字段的上限判定文案与客户端处置不同（一个改免费集数，
   *    一个改 VIP 免费集数），复用会让「改哪个字段」不可判断。
   */
  DRAMA_VIP_FREE_EPISODES_EXCEED_TOTAL: 20425,

  // ── b04-audit 20500-20599 ──
  AUDIT_REMARK_REQUIRED: 20501,
  AUDIT_ALREADY_HANDLED: 20502,
  AUDIT_NOT_PENDING: 20503,
  AUDIT_MEDIA_NOT_READY: 20504,
  AUDIT_EPISODE_NOT_FOUND: 20505,
  // 预览凭证无效或已过期（type 不对 / eid 与路径不符 / 超时）
  // ⚠️ **不借 C 端的 `20804 PLAY_TOKEN_INVALID`** —— 每个模块独占 100 个码值，
  //    跨段借会让 C 端与后台的错误处理表互相污染（见 20106 的说明）
  AUDIT_PREVIEW_TOKEN_INVALID: 20506,
  // 该集不可预览（`mediaStatus != READY`）
  // ⚠️ 不复用 `20504`：那个的文案是「无法**通过**」，语义是审核动作被拒，
  //    而这里是「预览不了」，客户端要做的事不同（一个去重传，一个去刷新状态）
  AUDIT_PREVIEW_NOT_AVAILABLE: 20507,
  // 该集没有加密密钥（却请求了密钥端点）
  AUDIT_KEY_UNAVAILABLE: 20508,

  // ── c03-content 20600-20699 ──
  DRAMA_NOT_AVAILABLE: 20601,
  CATEGORY_NOT_FOUND: 20602,
  EPISODE_NOT_FOUND: 20603,

  // ── c04-feed 20700-20799 ──
  FEED_CURSOR_INVALID: 20701,

  // ── c05-play 20800-20899 ──
  PLAY_NOT_AVAILABLE: 20801,
  PLAY_MEDIA_NOT_READY: 20802,
  PLAY_HISTORY_NOT_FOUND: 20803,
  PLAY_TOKEN_INVALID: 20804,
  KEY_TOKEN_INVALID: 20805,
  NOT_ENCRYPTED: 20806,
  PLAYLIST_REWRITE_FAILED: 20807,

  // ── c06-interaction 20900-20999 ──
  COMMENT_SENSITIVE: 20901,
  COMMENT_NOT_FOUND_OR_FORBIDDEN: 20902,
  REPORT_DUPLICATED: 20903,
  REPORT_SELF: 20904,
  COMMENT_EMPTY: 20905,
  COMMENT_TOO_LONG: 20906,
  INTERACTION_TARGET_UNAVAILABLE: 20907,
  COMMENT_DISABLED: 20908,

  // ── c07-trade 21000-21099 ──
  COIN_INSUFFICIENT: 21001,
  UNLOCK_ALREADY: 21002,
  UNLOCK_FREE_EPISODE: 21003,
  UNLOCK_BY_VIP: 21004,
  TRADE_TARGET_UNAVAILABLE: 21005,
  ORDER_NOT_FOUND_OR_FORBIDDEN: 21006,
  ORDER_STATE_FORBIDS: 21007,
  PLAN_NOT_FOUND: 21008,
  ORDER_AMOUNT_INVALID: 21009,

  // ── c08-search 21100-21199 ──
  SEARCH_TOO_FREQUENT: 21101,
  SEARCH_KEYWORD_INVALID: 21102,

  // ── b05-user 21200-21299 ──
  COIN_BALANCE_NEGATIVE: 21201,
  USER_NOT_FOUND: 21202,
  ADJUST_REMARK_REQUIRED: 21203,
  ADJUST_AMOUNT_ZERO: 21204,
  VIP_EXPIRE_NEGATIVE: 21205,
  /**
   * 重置密码未过 `checkPassword()`（`b05` §5.11）。
   *
   * ⚠️ **不复用 C 端的 `20005`**（跨模块不复用错误码）：前端按 212xx 段
   * 分流 B 端用户管理的提示，混入 C 端码值会让「谁的密码不合规」这种
   * 判断在两端之间串味。具体原因文案用 `passwordProblemMessage()`。
   */
  USER_PASSWORD_WEAK: 21206,
  /** 对**已封禁**的用户重置密码（要先解封，同 `b02` 的 `20305`） */
  USER_ACCOUNT_DISABLED: 21207,

  // ── b06-trade 21300-21399 ──
  PLAN_NOT_FOUND_ADMIN: 21301,
  PLAN_HAS_ORDERS: 21302,
  ORDER_NOT_FOUND_ADMIN: 21303,
  PLAN_PRICE_NEGATIVE: 21304,
  PLAN_DAYS_INVALID: 21305,

  // ── b07-interaction 21400-21499 ──
  ADMIN_COMMENT_NOT_FOUND: 21401,
  REPORT_NOT_FOUND_OR_HANDLED: 21402,
  REPORT_ACTION_INVALID: 21403,
  SENSITIVE_WORD_EXISTS: 21404,
  SENSITIVE_WORD_EMPTY: 21405,

  // ── b08-system 21500-21599 ──
  CONFIG_VALUE_INVALID: 21501,
  CONFIG_KEY_NOT_FOUND: 21502,
  /** ⚠️ 暂无消费方：当前 `CONFIG_SCHEMA` 里没有「系统保留、不允许修改」的项，码位先留着 */
  CONFIG_KEY_READONLY: 21503,
  /**
   * ⚠️ **暂无消费方**：热搜词维护被移出 MVP（2026-10-13 产品裁定），
   *    `search_hot_word` 的数据只由 `pnpm seed` 播种。码位保留给将来做维护时用。
   */
  HOT_WORD_EXISTS: 21504,
  /**
   * 存储配置取值不合法（P3 的 `PUT /storage` 消费）。
   *
   * ⚠️ 与 `21501`（业务配置项越界）分开：那条管 `CONFIG_SCHEMA` 里的 7 项，
   *    这条管 driver / bucket / region 的形态，报错位置与修法都不同。
   */
  STORAGE_CONFIG_INVALID: 21505,
  /** 连通性自检失败（`POST /storage/check`）。原始错误摘要放在 `data.reason` 里 */
  STORAGE_CHECK_FAILED: 21506,
  /** ⚠️ 暂无消费方（P3 起）：该环境的存储配置由环境变量锁定，页面不允许改 */
  STORAGE_CONFIG_IMMUTABLE: 21507,
  /**
   * 该存储驱动尚未接入（数据面）。
   *
   * 消费方：`POST /storage/check` —— 解析出的 driver **不在**
   * `common/storage/storage-profile.ts` 的 `IMPLEMENTED_DRIVERS` 里时抛它。
   * ⚠️ 判据是「已接入集合」而不是「允许的驱动集合」（`STORAGE_DRIVERS`）：
   * 两者混用会把已经接上的驱动（`aws-s3`，P2 交付）误判成「尚未接入」，
   * 于是它的连通性自检**永远做不了**。
   *
   * ⚠️ **这个码保留**：`AssumeRole` / S3 数据面早已交付，它守的是**未来**
   * 那种错误 —— 「driver 名登记了、实现还没接」。加 OSS / R2 时同样用得上
   * （`CosService` 构造里也有一道同判据的响亮失败）。
   */
  STORAGE_DRIVER_UNSUPPORTED: 21508,

  // ── b09-creator-income 21600-21699 ──
  //
  // ⚠️ **本区间刻意为空**：`b09` 是**只读聚合**（概览 + 按剧明细），
  //    入参只有两个可选日期，形态非法由全局管道报 `10001`；
  //    「区间内没有数据」是**空列表**，不是错误 —— 与 `b06` 的 `/stats`
  //    （同样只读、同样不占码值）保持一致。真正需要时再补，码位不预支。

  // ── 系统级 90000-99999 ──
  INTERNAL_ERROR: 90001,
  DATABASE_ERROR: 90002,
  EXTERNAL_SERVICE_ERROR: 90003,
} as const;

export type ErrorCode = (typeof EC)[keyof typeof EC];

/** 错误码 → 默认文案。`BizException` 未显式传 message 时用它 */
export const ERROR_MESSAGE: Readonly<Record<number, string>> = {
  [EC.OK]: 'success',

  [EC.INVALID_PARAM]: '请求参数不合法',
  [EC.NOT_FOUND]: '接口不存在',

  [EC.UNSUPPORTED_FILE_TYPE]: '不支持的文件类型',
  [EC.FILE_TOO_LARGE]: '文件大小超出限制',
  [EC.UPLOAD_SCENE_FORBIDDEN]: '无权限上传该类型的文件',
  [EC.UPLOAD_SESSION_INVALID]: '上传会话不存在或已过期',
  [EC.M3U8_NOT_FOUND]: '未找到 index.m3u8',
  [EC.SEGMENTS_MISSING]: '切片文件缺失',
  [EC.M3U8_INVALID]: 'm3u8 文件格式非法',
  [EC.EPISODE_NOT_FOUND_OR_FORBIDDEN]: '剧集不存在或无权访问',
  [EC.M3U8_SEGMENT_PATH_NOT_RELATIVE]: 'm3u8 中的切片路径必须是纯文件名',
  [EC.M3U8_NOT_VOD]: 'm3u8 缺少 #EXT-X-PLAYLIST-TYPE:VOD',
  [EC.M3U8_NO_ENDLIST]: 'm3u8 缺少 #EXT-X-ENDLIST',
  [EC.M3U8_NO_DURATION]: '无法从 m3u8 解析出时长',
  [EC.OBJECT_STORAGE_NOT_CONFIGURED]: '对象存储未配置',
  [EC.EPISODE_STATE_NOT_UPLOADABLE]: '当前剧集状态不允许上传',
  [EC.KEY_MATERIAL_REQUIRED]: 'm3u8 是加密的，但未提供密钥材料',
  [EC.KEY_MATERIAL_UNEXPECTED]: '未加密的产物不应提交密钥',
  [EC.KEY_URI_NOT_PLACEHOLDER]: 'EXT-X-KEY 的 URI 必须是占位符 {KEY_URI}',
  [EC.KEY_IV_MISMATCH]: 'm3u8 里的 IV 与提交的 ivHex 不一致',
  // ⚠️ 是「**上传清单**」不是「切片目录」—— 本地切片目录里**本来就有**一个
  //    `<videoId>.key`（工具就是这么设计的），服务端根本看不到它。
  //    这条检查的是 ListObjects 拿到的 COS 清单。
  // ⚠️ **一个码管两类文件**：`*.key`（16 字节裸密钥）与 `*.manifest.json`
  //    （本地清单、旧版工具里还含 `keyBase64`）。它们是**同一个事故** ——
  //    把密钥材料传上了 CDN 前缀下的桶 —— 所以不拆成两个码。
  [EC.KEY_FILE_IN_UPLOAD]: '上传清单里出现了密钥类文件（.key 或 .manifest.json，密钥不应上传）',
  [EC.KEY_MATERIAL_INVALID]: '密钥材料非法（需为标准 base64 的 16 字节）',

  [EC.USERNAME_TAKEN]: '用户名已存在',
  [EC.BAD_CREDENTIALS]: '用户名或密码错误',
  [EC.UNAUTHORIZED]: '未登录或登录已过期',
  [EC.USER_DISABLED]: '账号已被禁用',
  [EC.WEAK_PASSWORD]: '密码强度不足（至少 8 位且不能全是数字）',
  [EC.TOO_MANY_REQUESTS]: '操作过于频繁，请稍后再试',
  [EC.INVITE_CODE_INVALID]: '邀请码无效',
  [EC.REGISTER_CLOSED]: '注册暂未开放',

  [EC.ADMIN_BAD_CREDENTIALS]: '账号或密码错误',
  [EC.FORBIDDEN]: '无权限执行此操作',
  [EC.ADMIN_DISABLED]: '账号已被禁用',
  [EC.OLD_PASSWORD_WRONG]: '原密码不正确',
  [EC.ADMIN_WEAK_PASSWORD]: '密码强度不足',
  [EC.ADMIN_SELF_NOT_FOUND]: '账号不存在',
  [EC.PASSWORD_UNCHANGED]: '新密码不能与原密码相同',

  [EC.NICKNAME_SENSITIVE]: '昵称包含敏感词',
  [EC.NICKNAME_LENGTH]: '昵称长度需在 1–20 字符之间',
  [EC.AVATAR_NOT_AVAILABLE]: '头像功能暂未开放',
  [EC.FEEDBACK_EMPTY]: '反馈内容不能为空',
  [EC.FEEDBACK_TOO_FREQUENT]: '反馈提交过于频繁',
  [EC.FEEDBACK_IMAGE_INVALID]: '反馈图片不可用（请先上传到自己的目录）',

  [EC.CANNOT_OPERATE_SELF]: '不能对自己执行此操作',
  [EC.ADMIN_USERNAME_TAKEN]: '该用户名已被占用',
  [EC.ADMIN_NOT_FOUND]: '账号不存在',
  [EC.SUPER_ADMIN_CREATION_FORBIDDEN]: '不允许创建超级管理员账号',
  [EC.ADMIN_ACCOUNT_DISABLED]: '该账号已被禁用',
  [EC.ACCOUNT_WEAK_PASSWORD]: '密码强度不足',
  [EC.SUPER_ADMIN_OPERATION_FORBIDDEN]: '不允许操作超级管理员账号',

  [EC.DRAMA_NOT_FOUND_OR_FORBIDDEN]: '剧不存在或无权访问',
  [EC.DRAMA_NEEDS_EPISODE]: '至少需要 1 集才能提交审核',
  [EC.DRAMA_COVER_REQUIRED]: '请先上传封面',
  [EC.EPISODE_MEDIA_NOT_READY]: '有剧集的切片文件尚未就绪',
  [EC.DRAMA_PRICE_REQUIRED]: '请填写单集定价',
  [EC.FREE_EPISODES_EXCEED_TOTAL]: '免费集数不能超过总集数',
  [EC.DRAMA_CATEGORY_REQUIRED]: '请选择分类',
  [EC.CATEGORY_IN_USE]: '该分类/标签下仍有剧，无法删除',
  [EC.DRAMA_HAS_USER_DATA]: '该剧已有用户数据，只能下架不能删除',
  [EC.DRAMA_STATE_FORBIDS_OPERATION]: '当前状态不允许此操作',
  [EC.DRAMA_PRICE_LOCKED]: '定价已锁定，上线后不可修改',
  [EC.DRAMA_NOT_RETRACTABLE]: '当前状态不允许撤回审核（需先下架）',
  [EC.EPISODE_ALREADY_APPROVED]: '该剧集已过审，不允许修改或删除',
  [EC.DRAMA_DELETE_FORBIDDEN]: '剧不允许删除，请改用下架',
  [EC.DRAMA_VIP_FREE_EPISODES_EXCEED_TOTAL]: 'VIP 免费集数不能超过总集数',
  [EC.EPISODE_MEDIA_NOT_UPLOADED]: '该剧集尚未上传切片文件',
  [EC.EPISODE_NO_CONFLICT]: '剧集序号分配冲突，请重试',
  [EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN]: '剧集不存在或无权访问',
  // ⚠️ 文案说的是「用户数据」不是「付费」—— 判据是解锁/观看/评论/点赞**任一**存在，
  //    不是只有付费记录（剧级的 20409 同理）
  [EC.EPISODE_HAS_USER_DATA]:
    '该剧集已有用户数据（解锁/观看/评论），只能下架不能删除',
  [EC.DRAMA_TAXONOMY_INVALID]: '分类或标签不存在',
  [EC.TAXONOMY_NAME_DUPLICATED]: '名称已存在',
  [EC.BANNER_NOT_FOUND]: '运营位不存在',
  [EC.BANNER_LINK_INVALID]: '跳转配置不合法',
  [EC.BANNER_TIME_RANGE_INVALID]: '结束时间必须晚于开始时间',
  [EC.BANNER_IMAGE_INVALID]: '运营位图片不可用（请先上传到 banner/ 目录）',

  [EC.AUDIT_REMARK_REQUIRED]: '驳回时必须填写理由',
  [EC.AUDIT_ALREADY_HANDLED]: '该内容已被其他管理员处理',
  [EC.AUDIT_NOT_PENDING]: '该内容当前不是待审核状态',
  [EC.AUDIT_MEDIA_NOT_READY]: '存在切片未就绪的剧集，无法通过',
  [EC.AUDIT_EPISODE_NOT_FOUND]: '剧集不存在或不属于可审范围',
  [EC.AUDIT_PREVIEW_TOKEN_INVALID]: '预览凭证无效或已过期',
  [EC.AUDIT_PREVIEW_NOT_AVAILABLE]: '该剧集不可预览',
  [EC.AUDIT_KEY_UNAVAILABLE]: '该剧集没有加密密钥',

  [EC.DRAMA_NOT_AVAILABLE]: '剧不存在或未上线',
  [EC.CATEGORY_NOT_FOUND]: '分类不存在',
  [EC.EPISODE_NOT_FOUND]: '剧集不存在',

  [EC.FEED_CURSOR_INVALID]: '游标格式非法',

  [EC.PLAY_NOT_AVAILABLE]: '剧集不存在或已下线',
  [EC.PLAY_MEDIA_NOT_READY]: '视频文件尚未就绪',
  [EC.PLAY_HISTORY_NOT_FOUND]: '观看历史不存在',
  [EC.PLAY_TOKEN_INVALID]: '播放凭证无效或已过期',
  [EC.KEY_TOKEN_INVALID]: '密钥凭证无效或已过期',
  [EC.NOT_ENCRYPTED]: '该集未加密，无需请求密钥',
  [EC.PLAYLIST_REWRITE_FAILED]: '播放列表改写不完整',

  [EC.COMMENT_SENSITIVE]: '内容包含违规词，请修改后重试',
  [EC.COMMENT_NOT_FOUND_OR_FORBIDDEN]: '评论不存在或无权删除',
  [EC.REPORT_DUPLICATED]: '你已举报过该内容',
  [EC.REPORT_SELF]: '不能举报自己',
  [EC.COMMENT_EMPTY]: '评论内容不能为空',
  [EC.COMMENT_TOO_LONG]: '评论长度超出限制',
  [EC.INTERACTION_TARGET_UNAVAILABLE]: '剧集不存在或已下线',
  [EC.COMMENT_DISABLED]: '评论功能暂未开放',

  [EC.COIN_INSUFFICIENT]: '金币余额不足',
  [EC.UNLOCK_ALREADY]: '该剧集已解锁，请勿重复购买',
  [EC.UNLOCK_FREE_EPISODE]: '免费剧集无需解锁',
  [EC.UNLOCK_BY_VIP]: '您是会员，可直接观看',
  [EC.TRADE_TARGET_UNAVAILABLE]: '剧集不存在或已下线',
  [EC.ORDER_NOT_FOUND_OR_FORBIDDEN]: '订单不存在或无权访问',
  [EC.ORDER_STATE_FORBIDS]: '订单状态不允许此操作',
  [EC.PLAN_NOT_FOUND]: '套餐不存在或已下架',
  [EC.ORDER_AMOUNT_INVALID]: '订单金额异常',

  [EC.SEARCH_TOO_FREQUENT]: '搜索过于频繁，请稍后再试',
  [EC.SEARCH_KEYWORD_INVALID]: '搜索关键词不合法',

  [EC.COIN_BALANCE_NEGATIVE]: '调整后余额不能为负数',
  [EC.USER_NOT_FOUND]: '用户不存在',
  [EC.ADJUST_REMARK_REQUIRED]: '调整理由不能为空',
  [EC.ADJUST_AMOUNT_ZERO]: '调整数值不能为 0',
  [EC.VIP_EXPIRE_NEGATIVE]: '调整后 VIP 到期时间不能为负数',
  // 实际文案由 `passwordProblemMessage()` 覆盖成具体原因（太短 / 全数字 / 过长）
  [EC.USER_PASSWORD_WEAK]: '密码强度不足',
  [EC.USER_ACCOUNT_DISABLED]: '该用户已被封禁，请先解封再重置密码',

  [EC.PLAN_NOT_FOUND_ADMIN]: '套餐不存在',
  [EC.PLAN_HAS_ORDERS]: '该套餐已有订单，无法删除',
  [EC.ORDER_NOT_FOUND_ADMIN]: '订单不存在',
  [EC.PLAN_PRICE_NEGATIVE]: '套餐价格不能为负',
  [EC.PLAN_DAYS_INVALID]: '套餐天数必须大于 0',

  [EC.ADMIN_COMMENT_NOT_FOUND]: '评论不存在',
  [EC.REPORT_NOT_FOUND_OR_HANDLED]: '举报不存在或已处理',
  [EC.REPORT_ACTION_INVALID]: '处理动作不合法',
  [EC.SENSITIVE_WORD_EXISTS]: '屏蔽词已存在',
  [EC.SENSITIVE_WORD_EMPTY]: '屏蔽词不能为空',

  [EC.CONFIG_VALUE_INVALID]: '配置项取值不合法',
  [EC.CONFIG_KEY_NOT_FOUND]: '配置项不存在',
  [EC.CONFIG_KEY_READONLY]: '该配置项不允许修改',
  [EC.HOT_WORD_EXISTS]: '热搜词已存在',
  [EC.STORAGE_CONFIG_INVALID]: '存储配置取值不合法',
  [EC.STORAGE_CHECK_FAILED]: '对象存储连通性自检失败',
  [EC.STORAGE_CONFIG_IMMUTABLE]: '该环境不允许在页面修改存储配置',
  [EC.STORAGE_DRIVER_UNSUPPORTED]: '该存储驱动尚未接入',

  [EC.INTERNAL_ERROR]: '系统繁忙，请稍后重试',
  [EC.DATABASE_ERROR]: '数据库操作异常',
  [EC.EXTERNAL_SERVICE_ERROR]: '外部服务异常',
};
