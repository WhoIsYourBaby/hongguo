import { http } from "@/utils/http";
import type { ApiResult, PageQuery, PageResult } from "./types";
import type {
  AuditStatus,
  FinishStatus,
  MediaStatus,
  ShelfStatus
} from "./enums";

/**
 * 内容管理（`b03-content`）。
 *
 * 与后端 `admin-content.controller.ts` 一一对应（**17 条路由**）。
 *
 * ## ⚠️ 四条会「静默做错事」的业务规则
 *
 * 1. **`epNo` / `isFree` / `videoUrl` / 任何状态字段都不在编辑接口里。**
 *    · `videoUrl` 由 `s01-upload` 的 `complete` **独占**写入 —— 编辑接口只改元数据
 *    · `isFree` 由 `drama.freeEpisodeCount` **派生**（改免费集数时服务端会重算）
 *    · `epNo` 由 `reorder` 调整；`POST /dramas/:id/episodes` 建集时**不传 epNo**，
 *      服务端按 `max(epNo) + 1` 生成
 *
 * 2. **可编辑性随状态变，且判在服务端**（`20410` / `20411`）：
 *    | 字段 | 何时可改 |
 *    |---|---|
 *    | 标题/简介/封面/分类/标签 | 剧 `auditStatus ∈ {DRAFT, REJECTED}` |
 *    | `episodePriceCoin` | 同上 **且** 从未上架过（`publishedAt IS NULL`），否则 `20411` |
 *    | `vipDiscount` | 同上**且**从未上架过（`publishedAt IS NULL`），否则 `20411` |
 *    | `vipFreeEpisodeCount` | 同上 **且** 从未上架过（`publishedAt IS NULL`），否则 `20411` |
 *    | `freeEpisodeCount` | 同上 **且** 从未上架过，否则 `20410`（只能走超管接口） |
 *
 *    ⚠️ `vipFreeEpisodeCount` 另受 `0 <= N <= totalEpisodes` 约束（`20425`）：
 *    **建剧时不判**（草稿阶段总集数可能是 0），更新剧 / 提交审核时判。
 *
 *    ⚠️ **`publishedAt` 与 `shelfStatus` 是两件事**：下架过的剧 `shelfStatus`
 *    回到 `OFFLINE`，但定价**永久锁死**。前端判「能不能改价」要看
 *    `publishedAt !== null`，**不是** `shelfStatus === 'ONLINE'`。
 *
 * 3. **`reorder` 必须是本剧全部剧集的一个排列** —— 少了、多了、有重复、
 *    混进别人的，一律 `20410`。只传一部分会让其余集永久留在偏移区间里。
 *
 * 4. **列表默认排序 `sort DESC, createdAt DESC`**，与 C 端口径一致 ——
 *    前端**不要**再排一次，否则运营看到的顺序和用户看到的不是一回事。
 *
 * 5. **剧不允许删除**（产品口径 2026-10）：服务端保留了 `DELETE /dramas/:id`
 *    这条路由但**恒定拒绝 `20424`**，所以本文件**不再导出 `deleteDrama`** ——
 *    剧库里也没有删除入口。处置一部剧只能下架 / 上架。见 5.9。
 *    （剧集仍可删，判据是「未过审且从未播出过」，见 5.12。）
 */

// ────────────────────────── 类型 ──────────────────────────

/** 剧。`publishedAt` / `createdAt` / `updatedAt` 都是 ISO **字符串** */
export interface DramaVo {
  id: number;
  title: string;
  /** ⚠️ 桶内相对路径（`cover/42/abc.jpg`），**不是可访问的 URL**；可能为 `''` */
  cover: string;
  description: string | null;
  categoryId: number | null;
  creatorId: number;
  auditStatus: AuditStatus;
  /** 驳回理由。仅 `auditStatus === 'REJECTED'` 时有值 */
  auditRemark: string | null;
  shelfStatus: ShelfStatus;
  finishStatus: FinishStatus;
  freeEpisodeCount: number;
  episodePriceCoin: number;
  /**
   * 会员折扣（折，0–10）：0 = 会员免费，10 = 会员全额付费。
   * ⚠️ 与 `episodePriceCoin` 同组：`publishedAt` 非空后永久锁定（`20411`）。
   */
  vipDiscount: number;
  /**
   * **VIP 免费截止集数**：`0` = 关闭（与改动前行为逐字一致）；`> 0` 时
   * `epNo <= N` 的**付费集**对**有效 VIP** 免费，其余集仍按会员折扣 / 原价付费
   * （`isFree` 的集本来所有人都能看，与此字段无关）。
   *
   * ⚠️ **只读不写**：VIP 窗口内可看不写 `episode_unlock`，VIP 到期立即失效。
   *
   * ⚠️ 与 `episodePriceCoin` / `vipDiscount` 同组：`publishedAt` 非空后
   * **永久锁定**（`20411`）。另外 `N > totalEpisodes` 会被服务端拒（`20425`）。
   */
  vipFreeEpisodeCount: number;
  totalEpisodes: number;
  playCount: number;
  likeCount: number;
  favoriteCount: number;
  commentCount: number;
  sort: number;
  /**
   * ⚠️ **「是否曾经上架过」的判据**，也是定价/免费集数**永久锁死**的标志。
   * `null` = 从未上架过。
   */
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * 标签 id。
   *
   * ⚠️ **只有 `GET /dramas/:id` 返回它**（实测，2026-10-01）——
   * 列表、**创建**、**编辑**的响应里都**没有**这个字段。
   *
   * 所以 `createDrama(...).data.tagIds` / `updateDrama(...).data.tagIds`
   * 拿到的是 `undefined`，**不会报错**。要在保存后拿到标签，
   * 得重新 `getDrama(id)`（`DramaFormDialog` 就是这么做的）。
   */
  tagIds?: number[];
}

export interface EpisodeVo {
  id: number;
  dramaId: number;
  /** 集号。由服务端生成，**不要在前端改** */
  epNo: number;
  title: string | null;
  durationMs: number;
  /** `null` = 切片还没上传完 */
  videoUrl: string | null;
  /** ⚠️ **number** —— BigInt 已在服务端序列化过，不要当字符串处理 */
  videoSize: number;
  segmentCount: number;
  mediaStatus: MediaStatus;
  /** 由 `drama.freeEpisodeCount` 派生，**只读** */
  isFree: boolean;
  auditStatus: AuditStatus;
  auditRemark: string | null;
  shelfStatus: ShelfStatus;
  /**
   * 首次审核通过的时间；**从未播出过为 `null`**。
   *
   * ⚠️ 服务端有意暴露它，就是为了让前端**提前**把「删除」置灰，
   * 而不是等点了才拿到 `20413`。
   */
  approvedAt: string | null;
  playCount: number;
  createdAt: string;
  updatedAt: string;
}

/** `POST /episodes/submit` 的返回，与审核模块的 `review` 同形 */
export interface SubmitEpisodesVo {
  /** 实际推进到 `PENDING` 的集数 */
  processed: number;
  /** 被跳过的（已是 `APPROVED` / `PENDING`，幂等） */
  skipped: number;
}

/**
 * 剧状态的**派生结果**（`drama-status.service.ts`）。
 *
 * ⚠️ **不是完整的 `DramaVo`** —— 服务端只回这四个字段，
 * 前端要拿新标题之类的信息得重新拉一次。
 *
 * ⚠️ 字段叫 **`dramaId`** 而不是 `id`（与审核模块的响应样例保持一致）。
 */
export interface DramaStatusVo {
  dramaId: number;
  auditStatus: AuditStatus;
  shelfStatus: ShelfStatus;
  /** ⚠️ 提交成功后会从 `null` 变成时间戳 —— 这就是**钱组从此锁死**的时刻 */
  publishedAt: string | null;
}

// ────────────────────────── 请求体 ──────────────────────────

export interface CreateDramaPayload {
  title: string;
  /** 桶内相对路径。可留空先建草稿，**提交审核时**才强制（`20403`） */
  cover?: string;
  description?: string;
  categoryId?: number;
  /** **整体替换**语义：传了就覆盖 */
  tagIds?: number[];
  /** 不传则取 `sys_config` 的默认值（8） */
  episodePriceCoin?: number;
  /** 会员折扣（折，0–10）。不传则取 `sys_config` 的 `default_vip_discount`（0 = 会员免费） */
  vipDiscount?: number;
  /**
   * **VIP 免费截止集数**。不传 = 服务端默认 `0`（关闭）；`0` 显式传也是关闭。
   *
   * ⚠️ 编辑时 `N > totalEpisodes` 由服务端拒（`20425`），建剧时不校验。
   * ⚠️ 与 `episodePriceCoin` / `vipDiscount` 同组：上线后锁定（`20411`）。
   */
  vipFreeEpisodeCount?: number;
  /** 不传则取 `sys_config` 的默认值（2） */
  freeEpisodeCount?: number;
}

/**
 * 编辑剧 —— **部分更新，只传要改的字段**。
 *
 * ⚠️ 传 `tagIds: []` 是「清空标签」，传 `undefined` 才是「不动标签」。
 * 两者语义不同，别用 `||` 合并。
 */
export type UpdateDramaPayload = Partial<CreateDramaPayload>;

export interface ListDramasQuery extends PageQuery {
  /** 对 `title` 模糊匹配 */
  keyword?: string;
  auditStatus?: AuditStatus;
  shelfStatus?: ShelfStatus;
  finishStatus?: FinishStatus;
  categoryId?: number;
}

/** ⚠️ 建集**只有标题** —— `epNo` 由服务端生成，传了会撞唯一约束 */
export interface CreateEpisodePayload {
  title?: string;
}

/** ⚠️ 编辑单集**只有标题**（见文件头规则 1） */
export type UpdateEpisodePayload = CreateEpisodePayload;

export interface ListEpisodesQuery extends PageQuery {
  auditStatus?: AuditStatus;
}

// ────────────────────────── 剧：读 ──────────────────────────

export const listDramas = (params: ListDramasQuery) =>
  http.request<PageResult<DramaVo>>("get", "/api/admin/content/dramas", {
    params
  });

/** 详情。**比列表多一个 `tagIds`** —— 编辑弹窗要靠它回填标签 */
export const getDrama = (id: number) =>
  http.request<ApiResult<DramaVo>>("get", `/api/admin/content/dramas/${id}`);

// ────────────────────────── 剧：写 ──────────────────────────

/**
 * 建剧。
 *
 * ⚠️ 响应是 `DramaVo`，但**不含 `tagIds`**（只有 `GET /dramas/:id` 带）——
 * 见 `DramaVo.tagIds` 的说明。
 */
export const createDrama = (data: CreateDramaPayload) =>
  http.request<ApiResult<DramaVo>>("post", "/api/admin/content/dramas", {
    data
  });

/** 编辑剧。⚠️ 同样**不含 `tagIds`** */
export const updateDrama = (id: number, data: UpdateDramaPayload) =>
  http.request<ApiResult<DramaVo>>("put", `/api/admin/content/dramas/${id}`, {
    data
  });

/**
 * ⚠️ **剧不允许删除**（产品口径 2026-10，见 `hg_server/docs/b03-content.md` 5.9）。
 *
 * 所以这里**没有** `deleteDrama`：服务端 `DELETE /dramas/:id` 保留路由但
 * **恒定拒绝 `20424`**，前端留一个必失败的入口只会让运营点一次错一次。
 * 处置一部剧只能**下架 / 上架**（`updateShelf`，仅超管）。
 *
 * ⚠️ 剧集（`deleteEpisode`）仍然可以删，但判据是「**未过审且从未播出过**」
 * （`approvedAt` 为 null **且** `auditStatus ≠ 'APPROVED'` → 否则 `20413`）。
 */

// ────────────────────────── 剧：状态流转 ──────────────────────────

/**
 * 提交审核（`DRAFT` / `REJECTED` → `PENDING`）。
 *
 * ⚠️ 提交前服务端会校验：有集（`20402`）、封面（`20403`）、分类（`20407`）、
 * 定价（`20405`）、全部集 `mediaStatus === 'READY'`（`20404`）。
 * 前端**也**要提前置灰，但**不能只靠前端**。
 */
export const submitDrama = (id: number) =>
  http.request<ApiResult<DramaStatusVo>>(
    "post",
    `/api/admin/content/dramas/${id}/submit`
  );

/**
 * 撤回（`PENDING` → `DRAFT`）。仅 `PENDING` 可撤，否则 `20412`。
 *
 * ⚠️ 服务端返回 **`void`**（不是剧对象）—— 撤回是**显式**设置剧状态，
 * 不走 `recompute` 的派生路径（见 `drama-status.service.ts` 的说明）。
 */
export const withdrawDrama = (id: number) =>
  http.request<ApiResult>("post", `/api/admin/content/dramas/${id}/withdraw`);

/**
 * 上下架。**仅超管**（`content:offline`）。
 *
 * ⚠️ 服务端会**联动剧集**的 `shelfStatus` —— 只改剧的话播放闸门仍放行，
 * 下架就形同虚设。
 */
export const updateShelf = (id: number, shelfStatus: ShelfStatus) =>
  http.request<ApiResult<DramaVo>>(
    "put",
    `/api/admin/content/dramas/${id}/shelf`,
    { data: { shelfStatus } }
  );

/** 推荐加权。**ADMIN + 超管**（`drama:sort`）。区间 ±9999，服务端会拒越界 */
export const updateSort = (id: number, sort: number) =>
  http.request<ApiResult<DramaVo>>(
    "put",
    `/api/admin/content/dramas/${id}/sort`,
    { data: { sort } }
  );

/** 完结 / 连载中。**双向、任何状态都可改**（不影响鉴权判定） */
export const updateFinish = (id: number, finishStatus: FinishStatus) =>
  http.request<ApiResult<DramaVo>>(
    "put",
    `/api/admin/content/dramas/${id}/finish`,
    { data: { finishStatus } }
  );

/** 调整免费集数。**仅超管** —— 上限是服务端**现算**的 `totalEpisodes`（`20406`） */
export const updateFreeEpisodes = (id: number, freeEpisodeCount: number) =>
  http.request<ApiResult<DramaVo>>(
    "put",
    `/api/admin/content/dramas/${id}/free-episodes`,
    { data: { freeEpisodeCount } }
  );

// ────────────────────────── 剧集 ──────────────────────────

export const listEpisodes = (dramaId: number, params: ListEpisodesQuery) =>
  http.request<PageResult<EpisodeVo>>(
    "get",
    `/api/admin/content/dramas/${dramaId}/episodes`,
    { params }
  );

/** 新增集。**这是创建剧集记录的唯一入口**（上传侧只对已存在的集签发凭证） */
export const createEpisode = (dramaId: number, data: CreateEpisodePayload) =>
  http.request<ApiResult<EpisodeVo>>(
    "post",
    `/api/admin/content/dramas/${dramaId}/episodes`,
    { data }
  );

export const updateEpisode = (id: number, data: UpdateEpisodePayload) =>
  http.request<ApiResult<EpisodeVo>>(
    "put",
    `/api/admin/content/episodes/${id}`,
    { data }
  );

/**
 * 删集。
 *
 * ⚠️ **播出过的集删不掉**（`approvedAt !== null` → `20413`）；有用户数据也是
 * （`20417`）。前端用 `approvedAt` **提前置灰**，别让创作者点一次错一次。
 */
export const deleteEpisode = (id: number) =>
  http.request<ApiResult>("delete", `/api/admin/content/episodes/${id}`);

/**
 * 批量提交集审核 —— 这是给**已上线的剧追加新集**用的，不是通用提交入口。
 *
 * ## ⚠️ 前置：剧必须是 `APPROVED` + `ONLINE`
 *
 * 剧**不在架**时整批拒绝（`20410`）。新建的剧要先走
 * `POST /dramas/:id/submit` 提交整剧审核，通过并上架之后才能用这个接口。
 * 两者是**两条不同的路**，别混：
 *
 * | | 整剧提交 | 本接口 |
 * |---|---|---|
 * | 用途 | 新剧首次送审 | 已上线的剧追加集 |
 * | 顺序 | 先逐集传片 → 再整剧提交 | 先传片 → 再批量提交 |
 *
 * 归属校验是**整体**的：任一 id 不属于调用者可操作的剧就整体拒绝（`20416`）。
 *
 * ⚠️ **切片未就绪是整批拒绝**：target 里任一 `mediaStatus !== 'READY'` → `20414`，
 * **不是**跳过那一行。所以调用方要**先过滤**（前端用 `:selectable` 勾不上，
 * 见 `episodes/index.vue`）。
 *
 * ⚠️ **幂等**：已是 `PENDING` / `APPROVED` 的集进 `skipped`，
 * 客户端要提示「N 集已跳过」而**不是**当失败。
 */
export const submitEpisodes = (ids: number[]) =>
  http.request<ApiResult<SubmitEpisodesVo>>(
    "post",
    "/api/admin/content/episodes/submit",
    { data: { ids } }
  );

/**
 * 重排剧集。返回 **`void`** —— 排完要重新拉列表。
 *
 * ⚠️ `episodeIds` 必须是**本剧全部剧集的一个排列** —— 服务端会校验
 * 长度与集合，少一个就是 `20410`。
 *
 * ⚠️ **只能在 `DRAFT` / `REJECTED` 时重排**（服务端 `assertDramaContentEditable`）。
 *
 * ⚠️ **重排会连带改变 `isFree`** —— `isFree` 是按 `epNo` 与 `freeEpisodeCount`
 * 派生的，服务端会重跑同步。所以「把第 5 集拖到第 1 集」会让它变成免费集。
 */
export const reorderEpisodes = (dramaId: number, episodeIds: number[]) =>
  http.request<ApiResult>(
    "put",
    `/api/admin/content/dramas/${dramaId}/episodes/reorder`,
    { data: { episodeIds } }
  );

// ────────────────────────── 错误码 → 表单字段 ──────────────────────────

/**
 * 把业务码绑到表单字段上，让 `el-form-item` 能标红。
 *
 * ⚠️ **只绑「位置唯一确定」的码。** 服务端的分工是「码给程序、文案给人」，
 * 硬猜字段会让提示标在错误的位置 —— 比不标更让人困惑。
 *
 * 所以下面这些**有意不绑**，一律走服务端文案：
 * · `20411` 定价/会员折扣/VIP 免费集数已锁定 —— **一个码覆盖三个字段**，标哪个都会错
 * · `20410` 状态不允许该操作 —— 可能是定价、也可能是免费集数，**无法唯一确定**
 * · `20418` 分类或标签无效 —— 一个码覆盖两个字段
 * · `20401` / `20409` / `20402` / `20404` / `20405` —— 都是整单失败，不指向单个输入框
 */
export function dramaFieldOfErrorCode(code?: number): string | null {
  switch (code) {
    // 封面必填（提交审核时）
    case 20403:
      return "cover";
    // 分类必填
    case 20407:
      return "categoryId";
    // 免费集数超过现有总集数
    case 20406:
      return "freeEpisodeCount";
    // VIP 免费集数超过现有总集数
    case 20425:
      return "vipFreeEpisodeCount";
    default:
      return null;
  }
}
