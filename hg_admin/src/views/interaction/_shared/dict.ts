import type {
  CommentStatus,
  ReportAction,
  ReportStatus,
  ReportTargetType,
  SensitiveWordLevel
} from "@/api/enums";

/**
 * 评论与举报（`b07`）的枚举 → 展示文案 / 标签颜色 / 动作说明。
 *
 * 为什么本模块自己一份（不并进 `views/content/_shared/dict.ts`）：
 * 那几个字典是**剧 / 集 / 审核**的状态，与举报处置没有交集；并进去会让
 * 「改剧库文案」和「改举报文案」变成同一个文件的写冲突点。项目约定本来就是
 * 「各模块 `_shared/` 各自集中」（见 CLAUDE.md 第八节）。
 *
 * ⚠️ 字典的 key 用 `Record<T, …>` 而不是 `Partial<Record<T, …>>` ——
 * 服务端加了枚举成员时 TS 会直接报错，而不是运行时显示空白标签。
 */

type TagType = "primary" | "success" | "warning" | "danger" | "info";

export interface DictItem {
  label: string;
  type: TagType;
}

/**
 * 评论状态。后台**含** `HIDDEN` / `DELETED`（用户端只给 `NORMAL`）。
 *
 * ⚠️ `DELETED` 必须是 `info` 而不是 `danger`：它是软删（证据链还在），
 * 标红会让运营以为「出事了」，而它其实是**已经处置好**的状态。
 */
export const COMMENT_STATUS: Record<CommentStatus, DictItem> = {
  NORMAL: { label: "正常", type: "success" },
  HIDDEN: { label: "已隐藏", type: "warning" },
  DELETED: { label: "已删除", type: "info" }
};

export const REPORT_STATUS: Record<ReportStatus, DictItem> = {
  PENDING: { label: "待处理", type: "warning" },
  HANDLED: { label: "已处理", type: "success" },
  REJECTED: { label: "已驳回", type: "info" }
};

export const REPORT_TARGET_TYPE: Record<ReportTargetType, DictItem> = {
  COMMENT: { label: "评论", type: "primary" },
  DRAMA: { label: "整部剧", type: "warning" },
  /**
   * ⚠️ C 端 2026-10 起**没有单集举报入口**了，但历史数据与其它受理渠道
   * 仍会产出 `EPISODE`：这个标签与 `OFFLINE_EPISODE` 动作都必须保留。
   */
  EPISODE: { label: "剧集", type: "info" }
};

export const SENSITIVE_WORD_LEVEL: Record<SensitiveWordLevel, DictItem> = {
  /** `REPLACE` = 命中后打码（`我笑*了`），短词用它减少误伤 */
  REPLACE: { label: "替换", type: "warning" },
  /** `BLOCK` = 直接拒发 */
  BLOCK: { label: "拦截", type: "danger" }
};

/**
 * 处置动作 → 标签 + **效果说明**。
 *
 * ⚠️ `effect` 会直接显示在处置弹层里：举报处置是最容易产生纠纷的环节，
 * 运营点下去之前必须知道「这一下会动到什么」——
 * 尤其 `OFFLINE_EPISODE`（连审核状态一起改成驳回）与 `REJECT`（只结案、不动内容）
 * 的区别，光看动作名看不出来。
 */
export const REPORT_ACTION: Record<
  ReportAction,
  DictItem & { effect: string }
> = {
  HIDE_COMMENT: {
    label: "隐藏评论",
    type: "warning",
    effect: "评论立即不可见，评论数 -1；可再「恢复」，保留证据链"
  },
  DELETE_COMMENT: {
    label: "删除评论",
    type: "danger",
    effect: "软删（DELETED），评论数 -1 并清理点赞；仍可从评论管理里恢复"
  },
  OFFLINE_DRAMA: {
    label: "下架整部剧",
    type: "danger",
    effect: "该剧与其全部在线剧集一并下架、立即停止播放；仅超级管理员可执行"
  },
  OFFLINE_EPISODE: {
    label: "下架该集",
    type: "danger",
    effect:
      "该集下架，并把审核状态置为「已驳回」——防止后续「重新上架」把它静默复活"
  },
  REJECT: {
    label: "举报不成立",
    type: "info",
    effect: "不处置内容，只把举报置为「已驳回」"
  }
};

/** 把字典转成 `el-select` 的 `options`（保持枚举声明顺序） */
export function toOptions<T extends string>(
  dict: Record<T, DictItem>
): Array<{ label: string; value: T }> {
  return (Object.keys(dict) as T[]).map(value => ({
    label: dict[value].label,
    value
  }));
}

/**
 * 取字典项，**取不到时返回安全占位**。
 *
 * ⚠️ 直接 `dict[value].label` 在「服务端加了新枚举成员、前端没跟上」时会抛
 * `Cannot read property 'label' of undefined` —— **整页白屏**。占位符至少
 * 能让运营看到「有个不认识的状态叫 XXX」。
 */
export function dictOf(
  dict: Record<string, DictItem>,
  value: string
): DictItem {
  return dict[value] ?? { label: value, type: "info" };
}
