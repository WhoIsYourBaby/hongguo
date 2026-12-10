import { http } from "@/utils/http";
import type { ApiResult, ListQuery, PageResult } from "./types";

/**
 * 系统与看板（`b08-system`）—— 后台 7 条路由。
 *
 * 事实来源：`hg_server/docs/b08-system.md`（§二 接口清单、§5.5 数据范围）、
 * 实现：`hg_server/src/modules/admin/system/`。本文件的类型**逐字对着 Service 的 VO 抄**。
 *
 * 前缀 `/api/admin/system`（带 `/api` = 已迁到 hg_server，走 Vite 代理）。
 *
 * ## ⚠️ 权限是**逐方法**的，不是整模块一刀切
 *
 * | 路由 | 角色 |
 * |---|---|
 * | `configs`（读 / 改） | 仅 `SUPER_ADMIN`（`system:manage`） |
 * | `logs` | 仅 `SUPER_ADMIN`（审计凭证） |
 * | `stats/rebuild-counts` | 仅 `SUPER_ADMIN`（能改全站数据） |
 * | `stats/overview` / `trend` / `top` | 三角色，**数据范围由服务端按角色收敛** |
 *
 * ## ⚠️ 看板的 `null` 是「无权看」，**不是 0**（`b08` §5.5 约束 2）
 *
 * `ADMIN` 拿到的 `userTotal` / `vipRevenueCents` / `payRate` 等字段是 `null`。
 * 界面上必须显示「—（无权限）」这类文案 —— 直接 `?? 0` 会变成「收入是 0」，
 * 而事实是「这个角色看不到」。`scope` 字段就是给前端判断用哪套文案的。
 *
 * ## ⚠️ 收入类指标对 `ADMIN` / `CREATOR` 返回 `20102`
 *
 * `trend?metric=revenue|user|unlock`、`top?metric=revenue` 是**资金视角**
 * （仅超管）。入口要按能力项隐藏，而不是发出去等 `20102` ——
 * 用户看不懂「无权限」为什么只针对某一个下拉项。
 *
 * ## 错误码
 *
 * | 码 | 含义 | 页面应对 |
 * |---|---|---|
 * | `21501` | 配置项取值不合法 | 服务端 `message` 已说明边界，直接展示 |
 * | `21502` | 配置项不存在（含库里未登记的遗留项） | 提示 + 刷新列表 |
 * | `20102` | 该角色无权看这个指标 / 接口 | 隐藏入口；兜底提示 |
 * | `10001` | 参数不合法（如 `metric=xxx`） | 正常 UI 走不到 |
 */

// ══════════════════════ 系统配置 ══════════════════════

/**
 * 配置项来源：
 * - `DB` —— 库里有行，当前生效的就是它
 * - `DEFAULT` —— 库里缺 key，当前按 schema 默认值生效（**不是错误**）
 * - `UNMANAGED` —— 库里有行但**不在 `CONFIG_SCHEMA` 里**（运维手改 / 历史遗留）：
 *   可见但**不可改**（改它会返回 `21502`）
 */
export type ConfigSource = "DB" | "DEFAULT" | "UNMANAGED";

export type ConfigType = "int" | "bool" | "string" | "unknown";

/** `GET /configs` 的一项 */
export interface ConfigItemVo {
  key: string;
  /** 按 schema 转型后的值；`UNMANAGED` 项是库里原样的字符串 */
  value: number | boolean | string | null;
  /** 库里的原字符串（`sys_config.value` 是 Text） */
  rawValue: string | null;
  type: ConfigType;
  /** schema 默认值；未登记项为 `null` */
  default: number | boolean | string | null;
  min: number | null;
  max: number | null;
  description: string;
  source: ConfigSource;
  updatedAt: string | null;
}

/** `PUT /configs/:key` 的响应 */
export interface ConfigUpdateVo {
  key: string;
  value: number | boolean | string;
  previousValue: number | boolean | string;
  /** 值是否真的变了（没变也会写一条审计日志） */
  changed: boolean;
  updatedAt: string;
}

// ══════════════════════ 操作日志 ══════════════════════

/** `GET /logs` 的行 */
export interface OperationLogVo {
  id: number;
  adminUserId: number;
  adminUsername: string | null;
  adminNickname: string | null;
  /** 动作码，如 `UPDATE_CONFIG` / `REBUILD_COUNTS` / `DRAMA_OFFLINE` */
  action: string;
  targetType: string;
  targetId: number | null;
  /** 变更前后的关键字段（`{ key, before, after, changed }` 这类），结构随 action 而定 */
  detail: unknown;
  ip: string | null;
  createdAt: string;
}

/** `GET /logs` 的筛选（都可不传） */
export interface ListLogsQuery extends ListQuery {
  /** 操作人（后台账号 id，精确） */
  adminUserId?: number;
  /** 动作码，精确匹配 */
  action?: string;
  /** 目标类型，精确匹配（`drama` / `episode` / `sys_config` / `stats` …） */
  targetType?: string;
  targetId?: number;
  startDate?: string;
  endDate?: string;
}

// ══════════════════════ 数据看板 ══════════════════════

/** 看板数据范围：`GLOBAL` 全站（超管）/ `AUDIT` 全站非资金（ADMIN）/ `OWN` 仅自己作品（CREATOR） */
export type StatsScope = "GLOBAL" | "AUDIT" | "OWN";

/**
 * `GET /stats/overview`。
 *
 * ⚠️ **可空字段的 `null` 表示「该角色无权看」，不是 0**。哪些字段有值由 `scope` 决定：
 *
 * | 字段组 | GLOBAL | AUDIT | OWN |
 * |---|---|---|---|
 * | 内容 / 审核 / 播放 | ✅ | ✅ | ❌（播放字段例外：OWN 只算自己作品） |
 * | 用户 / 会员 / 收入 / 付费率 | ✅ | ❌ | ❌ |
 * | `my*`（的作品指标） | ❌ | ❌ | ✅ |
 */
export interface StatsOverviewVo {
  scope: StatsScope;
  dramaOnline: number | null;
  episodeTotal: number | null;
  commentTotal: number | null;
  playToday: number | null;
  playTotal: number | null;
  pendingDramaAudit: number | null;
  pendingEpisodeAudit: number | null;
  auditToday: number | null;
  pendingReports: number | null;
  userTotal: number | null;
  userToday: number | null;
  vipCount: number | null;
  /** 单位：**分** */
  vipRevenueCents: number | null;
  /** 单位：**分** */
  coinRevenueCents: number | null;
  /** 单位：**金币数**（不是钱） */
  coinConsumed: number | null;
  unlockTotal: number | null;
  /** 付费用户数 / 总用户数，4 位小数 */
  payRate: number | null;
  myDramaCount: number | null;
  myFavoriteTotal: number | null;
  myLikeTotal: number | null;
}

/** `GET /stats/trend` 的一个点。无数据的日期服务端会补 `value: 0` */
export interface TrendPointVo {
  date: string;
  value: number;
}

export type TrendMetric = "play" | "user" | "revenue" | "unlock" | "comment";

export interface TrendQuery {
  metric?: TrendMetric;
  /** 天数（含今天）。服务端夹取到 1–90，默认 30 */
  days?: number;
}

export type TopMetric = "play" | "favorite" | "revenue";

/** `GET /stats/top` 的一行 */
export interface TopRankVo {
  rank: number;
  dramaId: number;
  title: string;
  cover: string;
  creatorId: number;
  creatorNickname: string;
  /** 含义随 `unit` 而定：`count` = 次数，`cent` = 分 */
  value: number;
}

export interface TopListVo {
  metric: TopMetric;
  limit: number;
  /** `count` = 次数（播放 / 收藏）；`cent` = 分（收入榜） */
  unit: "count" | "cent";
  list: TopRankVo[];
}

export interface TopQuery {
  metric?: TopMetric;
  /** 条数，服务端夹取到 1–50，默认 10 */
  limit?: number;
}

/** 重算范围 */
export type RebuildScope = "all" | "drama" | "episode" | "comment";

/** `POST /stats/rebuild-counts` */
export interface RebuildCountsVo {
  scope: RebuildScope;
  dramaFixed: number;
  episodeFixed: number;
  commentFixed: number;
  elapsedMs: number;
}

// ══════════════════════ 请求 ══════════════════════

/** 配置列表（schema 全项 + 库里未登记的遗留项） */
export const listConfigs = () =>
  http.request<ApiResult<ConfigItemVo[]>>("get", "/api/admin/system/configs");

/**
 * 改一项配置。
 *
 * ⚠️ **布尔项传真正的 `true` / `false`**（服务端两种形态都收，但传布尔最自然）；
 * 整型项传数字。服务端会按 `CONFIG_SCHEMA` 校验并**立即失效缓存**
 * （运营侧 5 秒内生效，不需要重启）。
 *
 * ⚠️ **这里没有「批量保存」**：服务端是逐 key 的 `PUT`，批量要自己串行调，
 * 而中途失败会让「保存了一半」——所以界面是**逐项保存**。
 */
export const updateConfig = (key: string, value: string | number | boolean) =>
  http.request<ApiResult<ConfigUpdateVo>>(
    "put",
    `/api/admin/system/configs/${key}`,
    { data: { value } }
  );

/** 操作日志（只读；服务端没有删除 / 修改接口） */
export const listOperationLogs = (query: ListLogsQuery) =>
  http.request<PageResult<OperationLogVo>>("get", "/api/admin/system/logs", {
    params: query
  });

/** 看板概览（字段按角色收敛，无权看的字段是 `null`） */
export const getStatsOverview = () =>
  http.request<ApiResult<StatsOverviewVo>>(
    "get",
    "/api/admin/system/stats/overview"
  );

/**
 * 趋势曲线。服务端按 **Asia/Shanghai 日历日**分桶，缺失日期补 `0`，
 * 所以返回的数组长度恒等于 `days`（默认 30）。
 */
export const getStatsTrend = (query: TrendQuery = {}) =>
  http.request<ApiResult<TrendPointVo[]>>(
    "get",
    "/api/admin/system/stats/trend",
    { params: query }
  );

/** Top 榜单（`revenue` 榜仅超管） */
export const getStatsTop = (query: TopQuery = {}) =>
  http.request<ApiResult<TopListVo>>("get", "/api/admin/system/stats/top", {
    params: query
  });

/**
 * 重算冗余计数（兜底对账，**仅超管**）。
 *
 * ⚠️ 这是**唯一会写库**的看板接口，且只修「与明细不一致的行」——
 * 库里一致时返回全 0，属于**正常结果**（不是失败）。
 * 界面上要有二次确认：它会改全站数据（虽然是往正确值上改）。
 */
export const rebuildCounts = (scope: RebuildScope = "all") =>
  http.request<ApiResult<RebuildCountsVo>>(
    "post",
    "/api/admin/system/stats/rebuild-counts",
    { data: { scope } }
  );

// ══════════════════════ 对象存储（/#/system/cos） ══════════════════════

/** `storage-profile.ts` 的 `StorageDriver` 镜像 */
export type StorageDriver = "tencent-cos" | "aws-s3" | "aliyun-oss";

/** `GET /storage` —— ⚠️ 服务端**不回显任何密钥值** */
export interface StorageInfoVo {
  driver: StorageDriver;
  /** `STORAGE_DRIVER` 原样；`null` = 未设（走默认 tencent-cos） */
  driverEnv: string | null;
  ready: boolean;
  region: string | null;
  bucket: string | null;
  appId: string | null;
  endpoint: string | null;
  credentialIdEnv: string;
  /** ID 的末 4 位，如 `…1234`；**不是密钥** */
  credentialIdFingerprint: string | null;
  credentialKeyEnv: string;
  /** 密钥是否已配置（值永不回显） */
  secretConfigured: boolean;
  /** 缺失 / 非法项的人话描述 */
  missing: string[];
  cdnBase: string | null;
  publicBaseUrl: string | null;
  driverSupported: boolean;
  editable: boolean;
  editableReason: string | null;
}

export interface StorageCheckStepVo {
  name: "put" | "head" | "get" | "delete";
  ok: boolean;
  ms: number;
  error: string | null;
}

/** `POST /storage/check` */
export interface StorageCheckVo {
  ok: boolean;
  driver: StorageDriver;
  probeKey: string;
  steps: StorageCheckStepVo[];
}

/**
 * 当前生效的对象存储配置（只读诊断）。
 *
 * ⚠️ 决策 D1/D5：一个部署环境固定一种云，密钥只来自环境变量 ——
 * 所以本页**没有保存按钮**，改配置走部署环境变量 + 重启。
 */
export const getStorageInfo = () =>
  http.request<ApiResult<StorageInfoVo>>("get", "/api/admin/system/storage");

/**
 * 连通性自检（服务端跑 `put → head → get → delete` 四步）。
 *
 * ⚠️ 用 `POST` 而不是 `GET`：它有副作用（往桶里写一个探针对象再删掉）。
 * ⚠️ 无请求体：自检的永远是**当前生效配置**。
 * ⚠️ 自检失败**不是** HTTP 错误 —— 返回 `ok: false` + 逐步骤原因，要展示给运维。
 */
export const checkStorage = () =>
  http.request<ApiResult<StorageCheckVo>>(
    "post",
    "/api/admin/system/storage/check"
  );
