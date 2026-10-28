import type {
  ConfigSource,
  ConfigType,
  StatsScope,
  TopMetric,
  TrendMetric
} from "@/api/admin-system";
import { fmtYuan } from "@/utils/format";

/**
 * b08 看板 / 配置页的**展示字典**（纯数据 + 纯函数，可单测）。
 *
 * ⚠️ 这里不 import store / router —— `_shared/dict.ts` 在其它模块
 * （`views/content/_shared/dict.ts`）也是这么做的：字典是纯的，
 * 页面才去碰权限与请求。
 */

/** 数据范围的中文说明。`scope` 决定哪些字段是 `null`，文案要跟着变 */
export const SCOPE_HINT: Record<StatsScope, string> = {
  GLOBAL: "全站视角（超管）",
  AUDIT: "全站内容 / 审核维度（不含用户与资金）",
  OWN: "仅我名下作品"
};

export function scopeHint(scope: StatsScope | undefined): string {
  return scope ? SCOPE_HINT[scope] : "";
}

/** `sys_config` 行的来源标签 */
export const CONFIG_SOURCE_TAG: Record<
  ConfigSource,
  { label: string; type: "success" | "info" | "warning"; hint: string }
> = {
  DB: {
    label: "库里已配置",
    type: "success",
    hint: "当前生效的就是这一行的值"
  },
  DEFAULT: {
    label: "按默认值生效",
    type: "info",
    hint: "库里还没有这一行（不是错误），保存后会写入"
  },
  UNMANAGED: {
    label: "未登记（不可改）",
    type: "warning",
    hint: "库里有这一行但不在后端 CONFIG_SCHEMA 里（运维手改 / 历史遗留），后端拒绝修改"
  }
};

export function configSourceOf(source: ConfigSource) {
  // 后端将来新增来源时不要白屏：落回「未登记」并保留原始值可读
  return CONFIG_SOURCE_TAG[source] ?? CONFIG_SOURCE_TAG.UNMANAGED;
}

/** 能不能在界面上编辑（`unknown` 类型 = 后端未登记的遗留项） */
export function isEditableType(type: ConfigType): boolean {
  return type === "int" || type === "bool" || type === "string";
}

export interface MetricOption<T extends string> {
  value: T;
  label: string;
  /** 值以**分**为单位 → 展示前要 `fmtYuan` */
  money?: boolean;
  /** 一句话口径说明，直接显示给运营 */
  hint: string;
}

/**
 * 趋势指标。**顺序即下拉顺序**；`money` 决定要不要分转元。
 *
 * ⚠️ 可见性与这里无关 —— 谁能看到 `user` / `revenue` / `unlock`
 * 由页面按能力项过滤（`stats:revenue` 仅超管），后端也会兜底 `20102`。
 */
export const TREND_METRICS: MetricOption<TrendMetric>[] = [
  {
    value: "play",
    label: "播放（去重观看用户）",
    hint: "每天有观看行为的去重用户数；创作者只算自己名下作品"
  },
  {
    value: "user",
    label: "新增用户",
    hint: "按注册时间统计（仅全站视角可见）"
  },
  {
    value: "revenue",
    label: "收入",
    money: true,
    hint: "VIP 单 + 金币单，按支付时间统计（仅超管可见）"
  },
  {
    value: "unlock",
    label: "金币解锁笔数",
    hint: "含 VIP 权益放行与金币解锁（仅超管可见）"
  },
  {
    value: "comment",
    label: "新增评论",
    hint: "按创建时间统计，含被隐藏 / 删除的（仅全站视角可见）"
  }
];

export const TOP_METRICS: MetricOption<TopMetric>[] = [
  { value: "play", label: "播放榜", hint: "按剧的累计播放次数" },
  { value: "favorite", label: "收藏榜", hint: "按剧的收藏数" },
  {
    value: "revenue",
    label: "收入榜",
    money: true,
    hint: "按剧汇总的金币解锁收入（仅超管可见）"
  }
];

export function metricOption<T extends string>(
  options: MetricOption<T>[],
  value: T
): MetricOption<T> | undefined {
  return options.find(o => o.value === value);
}

/** 趋势点 → 展示文本（收入指标要分转元） */
export function trendValueText(metric: TrendMetric, value: number): string {
  return metric === "revenue" ? fmtYuan(value) : String(value);
}

/** 榜单值 → 展示文本（`unit` 由后端给：`cent` 才是钱） */
export function topValueText(unit: "count" | "cent", value: number): string {
  return unit === "cent" ? fmtYuan(value) : String(value);
}

/** 概览卡片的可空字段：`null` = 「该角色无权看」，渲染成 `—` + 说明 */
export function overviewValueText(
  value: number | null,
  kind: "count" | "cent" | "rate" = "count"
): string {
  if (value === null) return "—";
  if (kind === "cent") return fmtYuan(value);
  if (kind === "rate") return `${(value * 100).toFixed(2)}%`;
  return String(value);
}

/**
 * 对象存储驱动选项。
 *
 * ⚠️ `value` 刻意声明成 `string`，**不**复用 `@/api/admin-system` 的
 * `StorageDriver`：本文件是展示层，字典的取值由
 * `tests/unit/storage-dict.test.ts` 钉死即可；为这个联合类型再拉一条
 * 编译期依赖并不会多拦住什么，反而让这个纯数据文件多一个 import 边
 * （`dict.ts` 的既有约定是「不 import store / router」）。
 * `driverLabel()` 的关键契约是**未知值回落成原值**，不是类型收窄。
 */
export interface DriverOption {
  value: string;
  label: string;
  /** 一句话说明，直接显示给运维 */
  hint: string;
}

export const DRIVER_OPTIONS: DriverOption[] = [
  {
    value: "tencent-cos",
    label: "腾讯云 COS",
    hint: "国内部署。STS 临时凭证走 GetFederationToken，桶内资源形如 qcs::cos:..."
  },
  {
    value: "aws-s3",
    label: "AWS S3",
    hint: "海外部署。数据面与自检已接入；浏览器直传走预签名 POST（不需要 IAM Role）"
  },
  {
    value: "aliyun-oss",
    label: "阿里云 OSS（国际站）",
    hint: "海外部署。走 OSS 的 S3 兼容协议（仅虚拟主机风格寻址）；数据面与直传复用 S3 协议那套"
  }
];

/**
 * driver → 中文名。
 *
 * ⚠️ **未知值回落成原值，不抛也不返回空串**：后端将来加了 R2 / 华为 OBS 时，
 * 旧前端应该显示 `cloudflare-r2` 让运维看懂，而不是一片空白。
 */
export function driverLabel(driver: string): string {
  return DRIVER_OPTIONS.find(o => o.value === driver)?.label ?? driver;
}

/** 自检四步的中文名（顺序即展示顺序） */
export const CHECK_STEP_LABEL: Record<string, string> = {
  put: "写入探针对象",
  head: "读取对象元信息",
  get: "读取对象内容并比对",
  delete: "删除探针对象"
};

export function checkStepLabel(name: string): string {
  return CHECK_STEP_LABEL[name] ?? name;
}
