import { http } from "@/utils/http";
import type { ApiResult, PageQuery, PageResult } from "./types";
import type {
  AuditStatus,
  CommentStatus,
  ReportAction,
  ReportStatus,
  ReportTargetType,
  SensitiveWordLevel,
  ShelfStatus
} from "./enums";

/**
 * 评论与举报（`b07-interaction`）—— 后台 8 条路由。
 *
 * 事实来源：`hg_server/docs/b07-interaction.md`（§二 接口清单 + action 矩阵、§六 错误码），
 * 实现：`hg_server/src/modules/admin/interaction/`。**两者不一致时以文档为准**，
 * 本文件的类型是逐字对着 Service 的 VO 抄的。
 *
 * 前缀 `/api/admin/interaction`（带 `/api` = 已迁到 hg_server，走 Vite 代理）。
 *
 * ## 枚举一律引用 `api/enums.ts`，不在本文件重定义
 *
 * `CommentStatus` / `ReportTargetType` / `ReportStatus` / `ReportAction` /
 * `SensitiveWordLevel` 的镜像都在 `api/enums.ts`（Lead 独占、已冻结）。
 * 这里**只 import**，重复定义会让「服务端加了枚举成员、前端漏跟」这件事
 * 变成两处都漏。
 *
 * ## 错误码（`21400-21499`，文案直接用服务端的 `message`）
 *
 * | 码 | 含义 | 页面应对 |
 * |---|---|---|
 * | `21401` | 评论不存在（含「已 `DELETED` 的评论不能再隐藏」） | 提示 + **刷新列表** |
 * | `21402` | **仅**表示举报不存在（「已处理」走幂等成功，不抛） | 提示 + 刷新列表 |
 * | `21403` | 动作与目标类型不匹配 / 该角色不可选该动作 | 正常 UI 走不到（矩阵已过滤） |
 * | `21404` | 屏蔽词已存在 —— **批量导入不抛它**（重复词进 `skipped`） | 只能由单条语义触发，本文件没有单条接口 |
 * | `21405` | 屏蔽词不能为空 | 前端前置拦住空词表 |
 * | `10001` | `remark` 为空 / 超 512 字（DTO 校验） | 前端前置拦住空 `remark` |
 */

// ══════════════════════ 评论管理 ══════════════════════

/**
 * 评论列表项。
 *
 * ⚠️ **后台口径含 `HIDDEN` / `DELETED`** —— 与 C 端的唯一区别就是不套
 * `status = NORMAL` 的可见性过滤。被隐藏 / 删除的评论是**证据链**，
 * 后台看不到就没法复查处置是否恰当，所以不要「顺手」加 `status: 'NORMAL'`。
 */
export interface AdminCommentVo {
  id: number;
  content: string;
  status: CommentStatus;
  userId: number;
  nickname: string;
  avatar: string | null;
  episodeId: number;
  epNo: number;
  episodeTitle: string | null;
  /** `comment` 表没有 `dramaId` —— 服务端穿过 `episode` 关系带出来 */
  dramaId: number;
  dramaTitle: string;
  likeCount: number;
  createdAt: string;
}

/** 隐藏 / 恢复 / 删除的响应。`changed === false` = **幂等命中**（当前已是目标态），不是失败 */
export interface CommentStatusVo {
  id: number;
  status: CommentStatus;
  changed: boolean;
}

export interface ListCommentsQuery extends PageQuery {
  dramaId?: number;
  episodeId?: number;
  userId?: number;
  /** 后台**可以**按 `HIDDEN` / `DELETED` 筛（证据链） */
  status?: CommentStatus;
}

export const listComments = (query: ListCommentsQuery) =>
  http.request<PageResult<AdminCommentVo>>(
    "get",
    "/api/admin/interaction/comments",
    { params: query }
  );

/**
 * 隐藏 / 恢复。
 *
 * ⚠️ **只有两个方向**（契约 5.3）：`HIDDEN` = 隐藏（计数 -1）、`NORMAL` = 恢复
 * （计数 +1）。服务端 DTO 是 `@IsIn([NORMAL, HIDDEN])`，**不收 `DELETED`** ——
 * 删除走 `deleteComment`，从请求体外部触发不了 `HIDDEN → DELETED`
 * 那条 delta 为 **0** 的转移。
 *
 * ⚠️ `DELETED → HIDDEN` 不在契约的 delta 表里，服务端会抛 `21401`
 * （「评论已删除，不能隐藏」）—— 所以界面上**不要**给已删除的评论显示「隐藏」。
 */
export const updateCommentStatus = (id: number, status: "NORMAL" | "HIDDEN") =>
  http.request<ApiResult<CommentStatusVo>>(
    "put",
    `/api/admin/interaction/comments/${id}/status`,
    { data: { status } }
  );

/**
 * 删除评论（**软删**，`DELETED`，保留证据链）。
 *
 * 服务端会依次尝试 `NORMAL → DELETED`（计数 -1）与 `HIDDEN → DELETED`（计数 0），
 * 并一并清理 `comment_like`。已经是 `DELETED` 时**幂等成功**（`changed: false`）。
 */
export const deleteComment = (id: number) =>
  http.request<ApiResult<CommentStatusVo>>(
    "delete",
    `/api/admin/interaction/comments/${id}`
  );

// ══════════════════════ 举报处理 ══════════════════════

/**
 * 举报的**目标预览**（判别联合，`type` 就是 `report.targetType`）。
 *
 * ⚠️ `report.targetId` 是**多态 id、没有外键**（C 端创建举报不校验可见性，
 * 目标可能已被删除），所以 `ReportVo.target` 是 `ReportTargetVo | null` ——
 * 列表渲染**必须容忍 `null`**，不能直接 `row.target.title`（会整页白屏）。
 */
export interface ReportTargetCommentVo {
  type: "COMMENT";
  id: number;
  content: string;
  status: CommentStatus;
  userId: number;
  nickname: string;
  episodeId: number;
  dramaId: number;
}

export interface ReportTargetDramaVo {
  type: "DRAMA";
  id: number;
  title: string;
  shelfStatus: ShelfStatus;
  auditStatus: AuditStatus;
}

export interface ReportTargetEpisodeVo {
  type: "EPISODE";
  id: number;
  epNo: number;
  title: string | null;
  shelfStatus: ShelfStatus;
  auditStatus: AuditStatus;
  dramaId: number;
  dramaTitle: string;
}

export type ReportTargetVo =
  | ReportTargetCommentVo
  | ReportTargetDramaVo
  | ReportTargetEpisodeVo;

/** 举报队列项 */
export interface ReportVo {
  id: number;
  targetType: ReportTargetType;
  targetId: number;
  reason: string;
  description: string | null;
  status: ReportStatus;
  createdAt: string;
  /**
   * 「已等待 X 小时」——**服务端算好的**（`floor((now - createdAt) / 1h)`）。
   *
   * ⚠️ 前端**不要**拿 `createdAt` 自己减：除了时钟漂移，还会与列表的
   * 排序口径（`created_at ASC`）产生「排序按服务端、时长按本地」的不一致。
   */
  waitingHours: number;
  reporterId: number;
  reporterNickname: string | null;
  handlerId: number | null;
  handlerNickname: string | null;
  handleRemark: string | null;
  handledAt: string | null;
  target: ReportTargetVo | null;
}

export interface ListReportsQuery extends PageQuery {
  status?: ReportStatus;
  targetType?: ReportTargetType;
}

/**
 * 举报队列。
 *
 * ⚠️ **顺序由服务端定**（`ORDER BY created_at ASC`，等得最久的排最前，契约 5.6）——
 * 前端**不要重排、也不要给「已等待」列加 `sortable`**：那会让运营以为能改口径，
 * 而 `sortable="custom"` 不写 `@sort-change` 就是个点了没反应的假按钮。
 */
export const listReports = (query: ListReportsQuery) =>
  http.request<PageResult<ReportVo>>("get", "/api/admin/interaction/reports", {
    params: query
  });

export interface HandleReportBody {
  action: ReportAction;
  /** **必填且非空**（服务端 DTO `@MinLength(1)` + Service `trim()`），空则 `10001` */
  remark: string;
}

/** 处置结果。**同一目标的多条 `PENDING` 一次处置**（契约 5.5） */
export interface HandleReportResultVo {
  reportId: number;
  targetType: ReportTargetType;
  targetId: number;
  action: ReportAction;
  status: ReportStatus;
  /** 本次一并处置的举报条数（含传入的那条）；`0` = 该目标已无 `PENDING` */
  handledReports: number;
  /** 内容是否真的变了；`false` = 目标已是目标态，未重复写日志 */
  contentChanged: boolean;
  /** 传入的那条举报此前已不是 `PENDING` —— **幂等成功，不是错误** */
  alreadyHandled: boolean;
}

/**
 * 处理举报。
 *
 * ⚠️⚠️ **「已处理」的举报再次处置 = 幂等成功**（契约 §六 `21402` 的修正说明）：
 * 响应 `alreadyHandled: true`、`handledReports: 0`，**不报错、不重复写日志**。
 * 调用方要**如实提示「该举报已处理」**（提示，不是错误），不要当失败处理。
 */
export const handleReport = (id: number, body: HandleReportBody) =>
  http.request<ApiResult<HandleReportResultVo>>(
    "post",
    `/api/admin/interaction/reports/${id}/handle`,
    { data: body }
  );

/**
 * `action` 取值矩阵 —— **逐字抄自 `b07-interaction.md` §二**（服务端
 * `AdminInteractionService.ACTION_MATRIX` 是同一份）。
 *
 * | 被举报目标 | 可选 action |
 * |---|---|
 * | `COMMENT` | `HIDE_COMMENT` / `DELETE_COMMENT` / `REJECT` |
 * | `DRAMA` | `OFFLINE_DRAMA` / `REJECT` |
 * | `EPISODE` | `OFFLINE_EPISODE` / `REJECT` |
 *
 * ⚠️ **给错组合服务端回 `21403`** —— 处置弹层的选项**必须**按被举报目标类型
 * 过滤（用 `reportActionsOf`），不能给一个写死的下拉。
 *
 * ⚠️ `EPISODE` 已无 C 端入口，但**枚举值与 `OFFLINE_EPISODE` 必须保留**：
 * 历史数据与其它渠道仍会产出 `EPISODE` 举报，删掉它这些举报永远停在 `PENDING`。
 */
export const REPORT_ACTION_MATRIX: Record<
  ReportTargetType,
  readonly ReportAction[]
> = {
  COMMENT: ["HIDE_COMMENT", "DELETE_COMMENT", "REJECT"],
  DRAMA: ["OFFLINE_DRAMA", "REJECT"],
  EPISODE: ["OFFLINE_EPISODE", "REJECT"]
};

/** 取某个目标类型的**全部**可选动作（权限那一层由页面用 `can()` 过滤 `OFFLINE_DRAMA`） */
export function reportActionsOf(targetType: ReportTargetType): ReportAction[] {
  return [...REPORT_ACTION_MATRIX[targetType]];
}

// ══════════════════════ 屏蔽词库 ══════════════════════

export interface SensitiveWordVo {
  id: number;
  word: string;
  level: SensitiveWordLevel;
  createdAt: string;
}

export interface ListSensitiveWordsQuery extends PageQuery {
  /** 对 `word` 模糊匹配（服务端 `contains`） */
  keyword?: string;
  level?: SensitiveWordLevel;
}

export const listSensitiveWords = (query: ListSensitiveWordsQuery) =>
  http.request<PageResult<SensitiveWordVo>>(
    "get",
    "/api/admin/interaction/sensitive-words",
    { params: query }
  );

export interface CreateSensitiveWordsBody {
  /** 一批词。服务端也接受「逗号 / 换行分隔的一整段文本」，但传干净数组更可控 */
  words: string[];
  /** 缺省 `REPLACE`（契约 5.9：短词默认替换而不是拒绝，减少误伤） */
  level?: SensitiveWordLevel;
}

/** 批量导入结果。`skipped` = **已存在而被跳过**的词，不是错误 */
export interface ImportSensitiveWordsVo {
  inserted: number;
  skipped: number;
}

/**
 * 新增屏蔽词（**批量**）。
 *
 * ⚠️ **重复词不是错误**：服务端用 `createMany({ skipDuplicates: true })`，
 * 重复词进 `skipped`（契约 5.8），**批量导入永远不会抛 `21404`**。
 * 只有「去空后一个词都没有」才是 `21405`（前端已经前置拦住）。
 *
 * ⚠️ **不需要任何前端缓存失效**：服务端插完自己调 `SensitiveWordService.invalidate()`
 * 刷新 C 端的过滤缓存（契约 5.7）。这里**不要**再加什么「刷新词库」的请求。
 */
export const createSensitiveWords = (body: CreateSensitiveWordsBody) =>
  http.request<ApiResult<ImportSensitiveWordsVo>>(
    "post",
    "/api/admin/interaction/sensitive-words",
    { data: { words: body.words, level: body.level } }
  );

/** 删除一个屏蔽词。**幂等**：删不到也返回成功（`sensitive_word` 没有「不存在」错误码） */
export const deleteSensitiveWord = (id: number) =>
  http.request<ApiResult<{ ok: true }>>(
    "delete",
    `/api/admin/interaction/sensitive-words/${id}`
  );

/**
 * 批量导入的分隔符 —— **与服务端 DTO 的 `WORD_SEPARATORS` 逐字对齐**。
 *
 * 中英文逗号 / 换行 / 分号 / 顿号都认：运营的清单从 Excel、微信、记事本里
 * 复制出来时分隔符五花八门，只认英文逗号会把整份清单变成「一个超长的词」。
 * 结果是导入「成功」但一个词也没拦住 —— 没有任何报错。
 */
const WORD_SEPARATORS = /[,\n\r;；、，]+/;

/**
 * 把输入框里的整段文本切成词表：**按分隔符切分 → trim → 去空 → 去重**。
 *
 * 抽成纯函数是为了让「预览将导入几个词」与「实际提交的数组」用**同一个实现** ——
 * 两处各写一份必然漂移（预览说 30 个、实际提交 31 个）。
 */
export function parseSensitiveWords(input: string): string[] {
  const out: string[] = [];
  for (const part of input.split(WORD_SEPARATORS)) {
    const word = part.trim();
    if (word !== "" && !out.includes(word)) out.push(word);
  }
  return out;
}
