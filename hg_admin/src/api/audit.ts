import { http } from "@/utils/http";
import type { ApiResult, PageQuery, PageResult } from "./types";
import type {
  AuditStatus,
  MediaStatus,
  QueueLevel,
  ReviewAction
} from "./enums";
import type { DramaStatusVo } from "./content";

/**
 * 审核中心（`b04-audit`）。
 *
 * 与后端 `admin-audit.controller.ts` 对应 —— **但只对应批 3 那 5 条**：
 *
 * | 本文件 | 服务端 | 说明 |
 * |---|---|---|
 * | `getQueue` | `GET /queue` | 两种口径共用一条路由 |
 * | `getAuditDrama` | `GET /dramas/:id` | |
 * | `reviewEpisodes` | `POST /review` | **本模块唯一的写入口** |
 * | `listAuditLogs` | `GET /logs` | |
 * | `recomputeDramas` | `POST /recompute` | **仅超管** |
 *
 * 另外三条（`episodes/:id/preview`、`playlist/:id`、`key/:id`）属于预览播放器，
 * 不在这里 —— 它们是另一套鉴权模型（后两条是 `@Public()`），
 * 混在一起会让「哪些要 Bearer」这件事变模糊。
 *
 * ## ⚠️ 审核的核心模型：**审核单元是「集」，不是「剧」**
 *
 * 这一点决定了本文件里几乎所有的形状：
 *
 * - `ReviewDto` **没有 `dramaId`** —— 剧的状态由服务端从集状态**派生**，
 *   客户端不指定
 * - 「整剧审核」不是另一种流程，只是「一次传该剧全部待审集的 id」
 * - 所以 `ReviewVo.dramas` 回的是**派生后**的剧状态
 */

// ────────────────────────── 队列 ──────────────────────────

/**
 * ⚠️ `QueueLevel` / `ReviewAction` 定义在 **`api/enums.ts`**，这里只引用。
 *
 * 服务端是同一个 `GET /queue` 靠 `level` 分流，且两条分支的**响应类型完全
 * 不同**（`DramaQueueVo` vs `EpisodeQueueVo`）—— 用交叉类型糊在一起会丢掉
 * 这个区别，所以下面拆成两个函数。
 *
 * ⚠️ 但**拆函数不等于分流**：两个函数打的是同一条 URL、同一份 `params`，
 * 真正决定服务端走哪条分支的是 `params.level`。调用方必须保证
 * 「选中的分支」与「发出去的 level」是同一个值（见 `queue/index.vue`）。
 */
export type { QueueLevel };

/** 按**剧**聚合的待办（队列列表页） */
export interface DramaQueueVo {
  dramaId: number;
  title: string;
  cover: string;
  creatorName: string;
  /** 该剧还有多少集待审 */
  pendingCount: number;
  /**
   * 该剧**最早**那集的提交时刻。
   *
   * ⚠️ 服务端用的是 `updatedAt` 而不是 `createdAt` —— `createdAt` 是**建集时间**，
   * 增量集可以建好几天后才提交，拿它算积压会**严重虚高**。
   */
  submittedAt: string;
  /** 已等待小时数（服务端算好的，前端**不要再自己算**） */
  waitHours: number;
}

/** 按**集**展开的待审明细 */
export interface EpisodeQueueVo {
  episodeId: number;
  dramaId: number;
  dramaTitle: string;
  epNo: number;
  title: string | null;
  durationMs: number;
  segmentCount: number;
  mediaStatus: MediaStatus;
  submittedAt: string;
  waitHours: number;
}

/** `GET /queue?level=drama` 的查询 */
export interface QueueDramaQuery extends PageQuery {
  level: "drama";
}

/**
 * `GET /queue?level=episode` 的查询。
 *
 * ⚠️ **`dramaId` 可省略，且两种形态的过滤条件完全不同**：
 *
 * | `dramaId` | 场景 | 服务端过滤 |
 * |---|---|---|
 * | 给了 | 审某部剧的「首次上架」 | 要求**剧** `auditStatus = PENDING` |
 * | 省略 | 全局的「待审新增集」 | 要求**剧** `ONLINE + APPROVED` |
 *
 * 所以「省略就是不带条件」是**错的** —— 它是一条独立的业务口径。
 */
export interface QueueEpisodeQuery extends PageQuery {
  level: "episode";
  dramaId?: number;
}

export const listDramaQueue = (query: QueueDramaQuery) =>
  http.request<PageResult<DramaQueueVo>>("get", "/api/admin/audit/queue", {
    params: query
  });

export const listEpisodeQueue = (query: QueueEpisodeQuery) =>
  http.request<PageResult<EpisodeQueueVo>>("get", "/api/admin/audit/queue", {
    params: query
  });

// ────────────────────────── 详情 ──────────────────────────

export interface AuditEpisodeVo {
  episodeId: number;
  epNo: number;
  title: string | null;
  durationMs: number;
  segmentCount: number;
  mediaStatus: MediaStatus;
  auditStatus: AuditStatus;
  shelfStatus: string;
  auditRemark: string | null;
  /** 非 null 即「播出过」—— 也是不可删的判据（`20413`） */
  approvedAt: string | null;
  /** 是否加密切片。审核员据此知道要不要走 key 接口 */
  encrypted: boolean;
}

/**
 * 待审详情。
 *
 * ⚠️ **含「全部」剧集，不只待审的** —— 审核员要能看到这部剧已有的内容
 * 来judge新集，只看待审的会失去上下文。
 *
 * ⚠️ **这里不含任何预览地址**。服务端刻意不签：一次签 N 个 token 会让它们
 * **同时开始计时**，而审核员可能只看其中一集。预览按需走
 * `GET /episodes/:id/preview`（批 6 接入）。
 */
export interface AuditDramaDetailVo {
  dramaId: number;
  title: string;
  cover: string;
  description: string | null;
  creatorId: number;
  creatorName: string;
  auditStatus: AuditStatus;
  shelfStatus: string;
  publishedAt: string | null;
  episodePriceCoin: number;
  /**
   * 会员折扣（折，0–10）：0 = 会员免费，10 = 会员全额付费。
   * ⚠️ 与 `episodePriceCoin` 同组，`publishedAt` 非空后永久锁定（`20411`）。
   */
  vipDiscount: number;
  freeEpisodeCount: number;
  /** 待审集数 */
  pendingCount: number;
  episodes: AuditEpisodeVo[];
}

export const getAuditDrama = (id: number) =>
  http.request<ApiResult<AuditDramaDetailVo>>(
    "get",
    `/api/admin/audit/dramas/${id}`
  );

// ────────────────────────── 审核（唯一写入口）──────────────────────────

/**
 * ⚠️ `ReviewAction` 同样定义在 `api/enums.ts`（**不是 Prisma 枚举** ——
 * 它是接口层的语义，落库时才映射成 `AuditStatus.APPROVED`/`REJECTED`，小写）。
 */
export type { ReviewAction };

export interface ReviewBody {
  /**
   * 要审的集。
   *
   * ⚠️ 服务端会**先去重**（`[...new Set(...)]`）。不去重的话 `skipped`
   * 会多算，前端提示「N 集已被他人处理」就与事实不符。
   * 前端仍然应该传干净的数组 —— 别依赖服务端兜底。
   */
  episodeIds: number[];
  action: ReviewAction;
  /** 驳回理由。**通过时忽略**；驳回不填 → `20501` */
  remark?: string;
}

export interface ReviewVo {
  /** 实际处理的集数 */
  processed: number;
  /** 已被他人处理的集数。**部分成功不是错误** */
  skipped: number;
  /** 受影响的剧的**派生后**状态，供前端直接刷新列表 */
  dramas: DramaStatusVo[];
}

/**
 * 通过 / 驳回。**本模块唯一的写入口。**
 *
 * ⚠️ **`skipped > 0` 不是失败** —— 它表示「别的审核员抢先处理了」。
 * 提示要写成「N 集通过，M 集已被他人处理」，不要弹错误。
 *
 * ⚠️ 驳回**必须填理由**（`20501`）。服务端的理由是业务判定而不是 DTO 校验，
 * 所以拿到的是 `20501` 而不是 `10001` —— 前端应当**提前拦住**空理由，
 * 别让审核员点一次错一次。
 */
export const reviewEpisodes = (body: ReviewBody) =>
  http.request<ApiResult<ReviewVo>>("post", "/api/admin/audit/review", {
    data: body
  });

// ────────────────────────── 审核记录 ──────────────────────────

export interface AuditLogVo {
  id: number;
  dramaId: number;
  dramaTitle: string;
  /** 整剧级的记录这里是 null（本模块的审核都是逐集的） */
  episodeId: number | null;
  auditorId: number;
  auditorName: string;
  /**
   * ⚠️ 是**字符串**不是 `AuditStatus` —— 这张表(`drama_audit_log`)也记
   * `PENDING` 这类**状态迁移**，不只记通过/驳回。筛选项只有两个值
   * （`logs` 的 `action` 参数是 `AuditStatus`），但返回值比它宽。
   */
  action: string;
  remark: string | null;
  createdAt: string;
}

export interface ListAuditLogsQuery extends PageQuery {
  dramaId?: number;
  auditorId?: number;
  /** 只看「通过」或「驳回」 */
  action?: AuditStatus;
}

export const listAuditLogs = (query: ListAuditLogsQuery) =>
  http.request<PageResult<AuditLogVo>>("get", "/api/admin/audit/logs", {
    params: query
  });

// ────────────────────────── 预览（批 6）──────────────────────────

/**
 * 签发预览凭证。
 *
 * ## ⚠️ 这里的鉴权模型与全站相反，别照着别的接口抄
 *
 * 返回的 `playUrl` 指向 `GET /api/admin/audit/playlist/:id?token=` ——
 * 那条路是 **`@Public()`** 的：hls.js 取播放列表与分片时**不带
 * `Authorization` 头**，鉴权完全由 query token 承担。
 *
 * 两个直接推论：
 *
 * 1. **`playUrl` 本身就是凭证**，谁拿到谁能播 —— 不要写进日志、上报或 URL
 * 2. **不要给它加 `Authorization`** —— 加了会因为 CORS 预检失败而播不了
 *
 * ⚠️ **有效期只有 5 分钟**（`PREVIEW_TTL_SECONDS`，不是 C 端播放 token 的
 * 2 小时）—— 审核预览是一次性的，刻意缩短泄露窗口。
 *
 * ⚠️ 但**别把这条说得比实际严重**（我第一版就写过头了）：只有播放列表与密钥
 * 两条请求带这个 token，而播放列表是 VOD（只取一次）、密钥开播前取一次并缓存，
 * **切片行是独立签名的绝对地址、不带 token**（COS 默认 7200 秒）。
 * 所以**开播之后 token 过期不会打断播放**；真正会踩到的是
 * 「打开时票就已经失效/无效」那一下（见 `PreviewDialog` 的错误处理）。
 *
 * 服务端只给 **`PENDING` + `READY`** 的集签：非待审 → `20503`，
 * 切片未就绪 → `20507`。所以按钮要照这个门控，否则点了必失败。
 */
export interface PreviewTicketVo {
  /** 绝对地址（服务端用 `PUBLIC_BASE_URL` 拼的）—— 后台 SPA 与它通常不同源 */
  playUrl: string;
  expiresInSeconds: number;
}

export const getPreviewTicket = (episodeId: number) =>
  http.request<ApiResult<PreviewTicketVo>>(
    "get",
    `/api/admin/audit/episodes/${episodeId}/preview`
  );

// ────────────────────────── 重算（仅超管）──────────────────────────

export interface RecomputeBody {
  dramaIds: number[];
}

/**
 * 重算剧状态。**仅超管**（`@RequireRole(SUPER_ADMIN)`）。
 *
 * ⚠️ **这不是审核动作，是修复工具** —— 用于「人工改库、脚本出错」之后
 * 把 `drama.auditStatus` 与集状态的一致性修回来。
 * 它写 `admin_operation_log`（`REBUILD_COUNTS`），但**不写**
 * `drama_audit_log` —— 后者记的是「谁审了什么」，这里没有审核发生。
 *
 * ## ⚠️⚠️ 它**会**把剧推上线 —— 而且那是不可逆的
 *
 * 服务端传的是 **`allowPublish: true`**（`admin-audit.service.ts` 的
 * `recompute`，那里有一段注释解释为什么从最初的 `false` 改成了 `true`：
 * 传 `false` 会让「集全部过审、剧却被改成 `DRAFT`」这种脏数据**修不回来**，
 * 而那恰恰是最需要修的一种）。
 *
 * ⚠️ **`admin-audit.controller.ts` 的 JSDoc 至今还写着 `false`，那是过期注释。**
 * 前端曾经照抄它，把「不会推上线」写进了页面文案 —— **方向正好说反**。
 * 以 service 的实现为准。
 *
 * 触发条件是收敛的（服务端注释列了四条）：只有「集全部过审、剧却在下面」
 * 的才会上线；已上线且过审的、以及被下架的剧都会在「分支 ①」早退，
 * **不会被重新上架**。
 *
 * ⚠️ 但上线时**会写 `publishedAt`**（`?? new Date()`，已有值不刷新），
 * 而 `publishedAt` 一落库，**定价与免费集数就永久锁死**（`b03-content` 5.1）。
 * 所以这是一个**可能产生不可逆副作用**的工具 —— UI 必须给确认框，
 * 不能让它变成一个点一下就发生的事。
 */
export const recomputeDramas = (body: RecomputeBody) =>
  http.request<ApiResult<{ dramas: DramaStatusVo[] }>>(
    "post",
    "/api/admin/audit/recompute",
    { data: body }
  );
