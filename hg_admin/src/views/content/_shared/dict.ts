import type {
  AuditStatus,
  BannerPosition,
  EnabledStatus,
  FinishStatus,
  LinkType,
  MediaStatus,
  ShelfStatus
} from "@/api/enums";

/**
 * 状态枚举 → 展示文案 / 标签颜色 / 可选项。
 *
 * ⚠️ **集中一处**：这几个枚举在剧库、剧集、审核队列、审核详情、审核记录
 * 里都要渲染成 `el-tag`，各写各的必然出现「同一状态在 A 页是绿的、
 * 在 B 页是灰的」。
 *
 * ⚠️ 字典的 key **必须覆盖枚举的全部成员** —— 用 `Record<T, …>` 而不是
 * `Partial<Record<T, …>>`，这样漏一个 TS 会直接报错（枚举加了新成员时尤为有用）。
 */

type TagType = "primary" | "success" | "warning" | "danger" | "info";

export interface DictItem {
  label: string;
  type: TagType;
}

export const AUDIT_STATUS: Record<AuditStatus, DictItem> = {
  DRAFT: { label: "草稿", type: "info" },
  PENDING: { label: "待审核", type: "warning" },
  APPROVED: { label: "已通过", type: "success" },
  REJECTED: { label: "已驳回", type: "danger" }
};

export const SHELF_STATUS: Record<ShelfStatus, DictItem> = {
  ONLINE: { label: "已上架", type: "success" },
  OFFLINE: { label: "已下架", type: "info" }
};

export const FINISH_STATUS: Record<FinishStatus, DictItem> = {
  ONGOING: { label: "连载中", type: "primary" },
  FINISHED: { label: "已完结", type: "success" }
};

export const MEDIA_STATUS: Record<MediaStatus, DictItem> = {
  PENDING: { label: "待上传", type: "info" },
  UPLOADING: { label: "上传中", type: "warning" },
  READY: { label: "已就绪", type: "success" },
  INVALID: { label: "文件异常", type: "danger" }
};

export const ENABLED_STATUS: Record<EnabledStatus, DictItem> = {
  ENABLED: { label: "启用", type: "success" },
  DISABLED: { label: "禁用", type: "info" }
};

export const BANNER_POSITION: Record<BannerPosition, DictItem> = {
  SPLASH: { label: "开屏", type: "primary" },
  HOME: { label: "首页", type: "success" },
  POPUP: { label: "弹窗", type: "warning" }
};

export const LINK_TYPE: Record<LinkType, DictItem> = {
  NONE: { label: "无跳转", type: "info" },
  DRAMA: { label: "跳剧集", type: "primary" },
  URL: { label: "跳链接", type: "warning" }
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
 * 取字典项，**取不到时返回一个安全的占位**。
 *
 * ⚠️ 服务端加了新枚举成员而前端字典没跟上的话，直接 `dict[value].label`
 * 会抛 `Cannot read property 'label' of undefined` —— 整页白屏。
 * 返回占位符至少能让运营看到「有个不认识的状态叫 XXX」。
 */
export function dictOf(
  dict: Record<string, DictItem>,
  value: string
): DictItem {
  return dict[value] ?? { label: value, type: "info" };
}
