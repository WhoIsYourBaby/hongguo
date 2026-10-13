import { Injectable, Logger } from '@nestjs/common';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { coinToCents } from '../../../common/config/coin-to-cents.js';
import {
  CONFIG_SCHEMA,
  coerceConfig,
  isKnownConfigKey,
  validateConfigValue,
  type ConfigKey,
  type ConfigDef,
} from '../../../common/config/config-schema.js';
import { SysConfigService } from '../../../common/config/sys-config.service.js';
import { EC } from '../../../common/constants/error-code.js';
import {
  pageResult,
  type PageResult,
} from '../../../common/dto/pagination.dto.js';
import { dateRange } from '../../../common/dto/query-transforms.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
// ⚠️ **值导入，不是 `import type`** —— `design:paramtypes` 需要运行时类引用，
//    写成类型导入会让 Nest 报 `can't resolve dependencies ... index [0]`
//    （本模块的装配冒烟测试 `admin-system.module.spec.ts` 就是守这条的）
import { PrismaService } from '../../../prisma/prisma.service.js';

import {
  RebuildScope,
  TOP_LIMIT_DEFAULT,
  TREND_DAYS_DEFAULT,
  TopMetric,
  TrendMetric,
  type ListOperationLogsDto,
  type RebuildCountsDto,
  type StatsTopDto,
  type StatsTrendDto,
  type UpdateConfigDto,
} from './dto/admin-system.dto.js';
import { shanghaiDayStart, shanghaiDayWindow, toDayKey } from './stats-time.js';

/**
 * 系统与看板（`docs/b08-system.md`，前缀 `/api/admin/system`）。
 *
 * ## 一、MVP 范围（2026-10-13 产品裁定）
 *
 * | 功能块 | MVP | 说明 |
 * |---|---|---|
 * | 系统配置读写 | ✅ | 7 个配置项的**唯一写入口**（`CONFIG_SCHEMA` 是取值契约） |
 * | 操作日志查询 | ✅ | **只读** —— 没有删除 / 修改接口（审计凭证，5.3） |
 * | 数据看板（概览 / 趋势 / Top） | ✅ | 三角色，**数据范围不同**（5.5） |
 * | 冗余计数重算 | ✅ | 兜底对账（5.9） |
 * | 热搜词维护 | ❌ **MVP 不做** | `search_hot_word` 只由 `pnpm seed` 播种；C 端 `/user/search/hot` 照常可读 |
 *
 * ## 二、看板的数据范围（5.5，本模块最要紧的一条）
 *
 * | 角色 | `scope` | 能看 | 看不到（`null`） |
 * |---|---|---|---|
 * | `SUPER_ADMIN` | `GLOBAL` | 全站：内容 + 用户 + 收入 + 互动 + 审核 | — |
 * | `ADMIN` | `AUDIT` | 全站**内容 / 审核 / 互动 / 播放** | 用户数、会员数、收入、金币消耗、付费率 |
 * | `CREATOR` | `OWN` | **只有自己名下作品**：作品数、总播放、总收藏、总点赞 | 全站任何数字、一切收入 |
 *
 * 三条硬约束：
 *
 * 1. **`CREATOR` 的过滤合并进 `where`**，不是查出来再 `if` —— 同一口径见
 *    `b03-content` / `b09-income` 的 `scopeWhere`。同行的播放量就是商业机密。
 * 2. **`null` 表示「该角色无权看」，不是 0**（`s00-common` 8.1 的空值约定）。
 *    返回 0 会被读成「收入是 0」，而事实是「看不到」。
 * 3. **`ADMIN` 不返回全站收入** —— 依据是本模块 5.5 与第七节验收标准
 *    （「超管看板返回全站数据；`ADMIN` 返回审核维度」）。
 *    ⚠️ 这与 `b06` / `b09` 把全站收入开给 `ADMIN` 的口径**不一致**，
 *    已在交付说明里上报产品；真要放开，改 `SCOPE_BY_ROLE` 一处即可，
 *    但**必须同步改文档与验收标准**。
 *
 * ## 三、缓存：60 秒，**key 必须含 `role` 和 `adminId`**（5.8）
 *
 * 看板是后台打开最频繁、数据变化最慢的页面。key 少了 `role` / `id` 的
 * 后果不是「慢」而是**越权**：超管先访问把全站数据写进缓存，创作者命中
 * 同一条就看到全站数字。`statsCacheKey()` 是唯一的构造点。
 *
 * 权限检查（`assertTrendMetricAllowed` / Top 的收入榜）在**取缓存之前**执行，
 * 不能放进 loader —— 否则被拒的请求永远不会走到检查。
 *
 * ## 四、时区（5.6）
 *
 * 「今日」按 **Asia/Shanghai** 切分，边界计算全在 `stats-time.ts`
 * （+08:00 写死，不依赖进程 TZ），趋势分桶在 SQL 里
 * `DATE_ADD(col, INTERVAL 8 HOUR)`。两处偏移量必须同源。
 */

/** 看板内存缓存 TTL（5.8 指定 60 秒） */
const STATS_CACHE_TTL_MS = 60_000;

/** 缓存条数上限（管理员数量级很小，这是防 map 无界增长的兜底） */
const STATS_CACHE_MAX = 500;

/** 重算计数的分批大小（按主键区间，5.9） */
const REBUILD_BATCH_SIZE = 1_000;

/** 角色 → 数据范围。用 `Record` 而不是 `switch`：新增角色时**编译期**报错 */
const SCOPE_BY_ROLE: Record<AdminRole, StatsScope> = {
  [AdminRole.SUPER_ADMIN]: 'GLOBAL',
  [AdminRole.ADMIN]: 'AUDIT',
  [AdminRole.CREATOR]: 'OWN',
};

/** 每个趋势指标允许的角色范围 */
const TREND_METRIC_SCOPES: Record<TrendMetric, readonly StatsScope[]> = {
  [TrendMetric.PLAY]: ['GLOBAL', 'AUDIT', 'OWN'],
  [TrendMetric.USER]: ['GLOBAL'],
  [TrendMetric.REVENUE]: ['GLOBAL'],
  [TrendMetric.UNLOCK]: ['GLOBAL'],
  [TrendMetric.COMMENT]: ['GLOBAL', 'AUDIT'],
};

/** 每个榜单指标允许的角色范围 */
const TOP_METRIC_SCOPES: Record<TopMetric, readonly StatsScope[]> = {
  [TopMetric.PLAY]: ['GLOBAL', 'AUDIT', 'OWN'],
  [TopMetric.FAVORITE]: ['GLOBAL', 'AUDIT', 'OWN'],
  [TopMetric.REVENUE]: ['GLOBAL'],
};

const TREND_METRIC_LABEL: Record<TrendMetric, string> = {
  [TrendMetric.PLAY]: '播放趋势',
  [TrendMetric.USER]: '新增用户趋势',
  [TrendMetric.REVENUE]: '收入趋势',
  [TrendMetric.UNLOCK]: '解锁趋势',
  [TrendMetric.COMMENT]: '评论趋势',
};

const TOP_METRIC_LABEL: Record<TopMetric, string> = {
  [TopMetric.PLAY]: '播放榜',
  [TopMetric.FAVORITE]: '收藏榜',
  [TopMetric.REVENUE]: '收入榜',
};

export type StatsScope = 'GLOBAL' | 'AUDIT' | 'OWN';

/** 原生 SQL 的「日期 → 计数」两列 */
interface RawDayValueRow {
  d: unknown;
  v: unknown;
}

/** `GET /configs` 的一项 */
export interface ConfigItemVo {
  key: string;
  /** 按 `CONFIG_SCHEMA` 转型后的值；未登记项是库里原样的字符串 */
  value: number | boolean | string | null;
  /** 库里原样的字符串（`sys_config.value` 是 Text） */
  rawValue: string | null;
  type: ConfigDef['type'] | 'unknown';
  /** schema 默认值；未登记项为 `null` */
  default: number | boolean | string | null;
  min: number | null;
  max: number | null;
  description: string;
  /**
   * `DB` = 库里有行；`DEFAULT` = 库里缺 key、当前按默认值生效；
   * `UNMANAGED` = 库里有行但**不在 `CONFIG_SCHEMA` 里**（运维手改 / 历史遗留）
   */
  source: 'DB' | 'DEFAULT' | 'UNMANAGED';
  updatedAt: Date | null;
}

/** `PUT /configs/:key` 的响应 */
export interface ConfigUpdateVo {
  key: string;
  value: number | boolean | string;
  previousValue: number | boolean | string;
  /** 值是否真的变了（不变也写审计日志，见 `updateConfig`） */
  changed: boolean;
  updatedAt: Date;
}

/** `GET /logs` 的行 */
export interface OperationLogVo {
  id: number;
  adminUserId: number;
  adminUsername: string | null;
  adminNickname: string | null;
  action: string;
  targetType: string;
  targetId: number | null;
  detail: unknown;
  ip: string | null;
  createdAt: Date;
}

/** `GET /stats/overview` —— 字段按 `scope` 填，**无权看的字段是 `null`** */
export interface StatsOverviewVo {
  scope: StatsScope;
  /** 内容（GLOBAL / AUDIT） */
  dramaOnline: number | null;
  episodeTotal: number | null;
  commentTotal: number | null;
  /** 播放（GLOBAL / AUDIT = 全站；OWN = 仅自己作品） */
  playToday: number | null;
  playTotal: number | null;
  /** 审核（GLOBAL / AUDIT） */
  pendingDramaAudit: number | null;
  pendingEpisodeAudit: number | null;
  auditToday: number | null;
  pendingReports: number | null;
  /** 用户与财务（**仅 GLOBAL**） */
  userTotal: number | null;
  userToday: number | null;
  vipCount: number | null;
  vipRevenueCents: number | null;
  coinRevenueCents: number | null;
  coinConsumed: number | null;
  unlockTotal: number | null;
  /** 付费用户数 / 总用户数，保留 4 位小数 */
  payRate: number | null;
  /** 创作者（**仅 OWN**） */
  myDramaCount: number | null;
  myFavoriteTotal: number | null;
  myLikeTotal: number | null;
}

/** `GET /stats/trend` 的一个点。无数据的日期**返回 0，不跳过**（5.7） */
export interface TrendPointVo {
  date: string;
  value: number;
}

/** `GET /stats/top` 的一行 */
export interface TopRankVo {
  rank: number;
  dramaId: number;
  title: string;
  cover: string;
  creatorId: number;
  creatorNickname: string;
  value: number;
}

/** `GET /stats/top` 的响应 */
export interface TopListVo {
  metric: TopMetric;
  limit: number;
  /** `count` = 次数（播放 / 收藏）；`cent` = 分（收入榜） */
  unit: 'count' | 'cent';
  list: TopRankVo[];
}

/** `POST /stats/rebuild-counts` 的响应 */
export interface RebuildCountsVo {
  scope: RebuildScope;
  /** `drama` 表被修正的行数（收藏数 / 评论数任一不一致即计入） */
  dramaFixed: number;
  /** `drama_episode` 表被修正的行数（点赞数 / 评论数任一不一致即计入） */
  episodeFixed: number;
  /** `comment` 表被修正的行数（评论点赞数） */
  commentFixed: number;
  elapsedMs: number;
}

/**
 * 把 DTO 传来的取值**归一化**成要写进 `sys_config.value` 的字符串。
 *
 * ⚠️ 前端复选框提交的是**真正的布尔**（`true`），只认 `'true'` 字符串的话
 * 运营会看到「取值必须是 true 或 false」—— 明明传的就是 `true`。
 * 非法值**原样返回**（不在这里抛），交给 `validateConfigValue` 统一报 `21501`，
 * 这样错误文案只有一处。
 */
export function normalizeConfigInput(
  type: ConfigDef['type'],
  value: string | number | boolean,
): string {
  if (type === 'bool') {
    if (value === true) return 'true';
    if (value === false) return 'false';
    const text = String(value).trim().toLowerCase();
    if (text === 'true' || text === '1') return 'true';
    if (text === 'false' || text === '0') return 'false';
    return text;
  }
  if (type === 'int') return String(value).trim();
  return String(value);
}

@Injectable()
export class AdminSystemService {
  private readonly logger = new Logger(AdminSystemService.name);

  /**
   * 看板缓存。⚠️ key 必须含 `role` + `adminId`（见类注释第三节），
   * 唯一构造点是 `statsCacheKey()`。
   */
  private readonly statsCache = new Map<
    string,
    { at: number; value: unknown }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly sysConfig: SysConfigService,
  ) {}

  // ══════════════════════════ 系统配置 ══════════════════════════

  /**
   * `GET /configs` —— schema 里的每一项 + 库里未登记的遗留项。
   *
   * 为什么把 `UNMANAGED` 也列出来：那张表是**可被运维直接改**的，
   * 一旦出现 schema 之外的行，它在后台不可见、也不可改，却可能真的
   * 被某个模块读到 —— 列出来让漂移可见（改它会返回 `21502`）。
   */
  async listConfigs(): Promise<ConfigItemVo[]> {
    const rows = await this.prisma.sysConfig.findMany({
      select: { key: true, value: true, description: true, updatedAt: true },
    });
    const byKey = new Map(rows.map((row) => [row.key, row]));

    const items: ConfigItemVo[] = [];
    for (const [key, def] of Object.entries(CONFIG_SCHEMA)) {
      const row = byKey.get(key);
      byKey.delete(key);
      items.push({
        key,
        value: row ? coerceConfig(key as ConfigKey, row.value) : def.default,
        rawValue: row?.value ?? null,
        type: def.type,
        default: def.default,
        min: def.type === 'int' ? (def.min ?? null) : null,
        max: def.type === 'int' ? (def.max ?? null) : null,
        description: row?.description ?? def.description,
        source: row ? 'DB' : 'DEFAULT',
        updatedAt: row?.updatedAt ?? null,
      });
    }

    for (const row of byKey.values()) {
      items.push({
        key: row.key,
        value: row.value,
        rawValue: row.value,
        type: 'unknown',
        default: null,
        min: null,
        max: null,
        description:
          row.description ?? '未登记的配置项（不在 CONFIG_SCHEMA 中）',
        source: 'UNMANAGED',
        updatedAt: row.updatedAt,
      });
    }

    return items;
  }

  /**
   * `PUT /configs/:key` —— 校验 → 落库 → **清缓存** → 写审计。
   *
   * 三条要点：
   *
   * 1. **必须 `invalidate()`** —— 配置被读进内存（`SysConfigService` 缓存、
   *    各模块启动时读入的阈值），不失效就是「改了但没生效」（5.2）。
   * 2. **变更前后由本方法写日志**，不是 `@LogAction` —— 拦截器只有请求体、
   *    拿不到变更前的值（`s00-common` 6.3 第三条）。所以控制器**不标**
   *    `@LogAction`，避免同一件事写两条。
   * 3. **值没变也写一条**（`changed: false`）—— 审计凭证记的是「谁在什么时候
   *    点了保存」，过滤掉会让「明明点了却没记录」变成争议点。
   *    靠 `changed` 字段区分即可。
   */
  async updateConfig(
    admin: CurrentAdminEntity,
    key: string,
    dto: UpdateConfigDto,
    ip: string | null,
  ): Promise<ConfigUpdateVo> {
    if (!isKnownConfigKey(key)) {
      // ⚠️ 库里有行但不在 schema 里 → 同样拒绝（5.1「每个配置项必须有消费方」）。
      //    放开它等于给运营一个「改了没人读」的开关。
      throw new BizException(EC.CONFIG_KEY_NOT_FOUND);
    }
    const def = CONFIG_SCHEMA[key];
    const next = normalizeConfigInput(def.type, dto.value);

    const invalid = validateConfigValue(key, next);
    if (invalid !== null) {
      throw new BizException(EC.CONFIG_VALUE_INVALID, invalid);
    }

    // 审计里的「变更前」用**库里的原值**，不用 `SysConfigService` 的缓存 ——
    // 缓存可能落后一个 TTL，会让日志里的 before/after 对不上真正的落库序列。
    // ⚠️ 这一读**必须和写在同一个事务里**：两个管理员同时改同一个 key 时，
    //    事务外的读会拿到提交前的旧值，日志就会记出一段没发生过的转移
    //    （before=X, after=Y，而库里实际是 Z→Y）。
    const { saved, previousRaw, changed } = await this.prisma.$transaction(
      async (tx) => {
        const previousRow = await tx.sysConfig.findUnique({
          where: { key },
          select: { value: true },
        });
        const before = previousRow?.value ?? null;
        const isChanged = before !== next;

        const row = await tx.sysConfig.upsert({
          where: { key },
          update: { value: next },
          create: { key, value: next, description: def.description },
          select: { key: true, value: true, updatedAt: true },
        });
        await tx.adminOperationLog.create({
          data: {
            adminUserId: admin.id,
            action: 'UPDATE_CONFIG',
            targetType: 'sys_config',
            targetId: null,
            ip,
            detail: {
              key,
              before,
              after: next,
              changed: isChanged,
            } as Prisma.InputJsonValue,
          },
        });
        return { saved: row, previousRaw: before, changed: isChanged };
      },
    );

    // 事务提交后再失效缓存：读到的必须是**改完之后**的值（见 SysConfigService
    // 的 `invalidate` 注释：它刻意不 join 在途刷新，就是为了这一条）
    await this.sysConfig.invalidate();

    return {
      key: saved.key,
      value: coerceConfig(key, saved.value),
      previousValue: coerceConfig(key, previousRaw),
      changed,
      updatedAt: saved.updatedAt,
    };
  }

  // ══════════════════════════ 操作日志 ══════════════════════════

  /**
   * `GET /logs` —— **只读**（5.3：没有删除 / 修改接口，也不加「清空」）。
   *
   * 排序 `createdAt DESC, id DESC`：同一毫秒写入的两条必须有稳定次序，
   * 否则翻页会漏行 / 重复（同 `b09` 的稳定排序要求）。
   */
  async listLogs(
    query: ListOperationLogsDto,
  ): Promise<PageResult<OperationLogVo>> {
    const range = dateRange(query.startDate, query.endDate);
    const where: Prisma.AdminOperationLogWhereInput = {
      ...(query.adminUserId ? { adminUserId: query.adminUserId } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.targetType ? { targetType: query.targetType } : {}),
      ...(query.targetId ? { targetId: query.targetId } : {}),
      ...(range ? { createdAt: range } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.adminOperationLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.take,
        select: {
          id: true,
          adminUserId: true,
          action: true,
          targetType: true,
          targetId: true,
          detail: true,
          ip: true,
          createdAt: true,
          adminUser: { select: { username: true, nickname: true } },
        },
      }),
      this.prisma.adminOperationLog.count({ where }),
    ]);

    const list: OperationLogVo[] = rows.map((row) => ({
      id: row.id,
      adminUserId: row.adminUserId,
      adminUsername: row.adminUser?.username ?? null,
      adminNickname: row.adminUser?.nickname ?? null,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      detail: row.detail ?? null,
      ip: row.ip,
      createdAt: row.createdAt,
    }));

    return pageResult(list, total, query);
  }

  // ══════════════════════════ 数据看板 ══════════════════════════

  /** `GET /stats/overview` */
  async getOverview(admin: CurrentAdminEntity): Promise<StatsOverviewVo> {
    return this.cached(this.statsCacheKey('overview', admin), async () => {
      switch (SCOPE_BY_ROLE[admin.role]) {
        case 'GLOBAL':
          return this.loadGlobalOverview();
        case 'AUDIT':
          return this.loadAuditOverview();
        case 'OWN':
          return this.loadOwnOverview(admin.id);
      }
    });
  }

  /**
   * `GET /stats/trend` —— 按**上海日**分桶，无数据的日期补 `value: 0`。
   *
   * ⚠️ **补零不是可选项**：前端折线图按数组下标画点，跳过空日期会让
   * 曲线把「9 月 1 日」和「9 月 5 日」连在一起，图形是错的（5.7）。
   *
   * ⚠️ **播放趋势是近似口径**：`play_history` 是「每用户每剧一行、
   * `updated_at` 随观看前移」，所以这里数的是「当天有观看行为的去重用户数」
   * —— 与概览的 `playToday` 同口径。**不是**逐次播放事件（表里没有事件流）。
   * M2 引入 `daily_stats` 汇总表后修正，接口形态不变。
   */
  async getTrend(
    admin: CurrentAdminEntity,
    query: StatsTrendDto,
  ): Promise<TrendPointVo[]> {
    const scope = SCOPE_BY_ROLE[admin.role];
    // 默认值在 Service 取（`?metric=` 空串会被 DTO 压成 undefined，见 DTO 注释）
    const metric = query.metric ?? TrendMetric.PLAY;
    const days = query.days ?? TREND_DAYS_DEFAULT;
    // ⚠️ 权限检查放在缓存**之前** —— 放进 loader 的话，被拒的请求
    //    永远走不到检查（命中缓存就返回了）
    this.assertMetricAllowed(
      TREND_METRIC_SCOPES[metric],
      scope,
      TREND_METRIC_LABEL[metric],
    );

    return this.cached(
      this.statsCacheKey('trend', admin, `${metric}:${days}`),
      () => this.loadTrend(admin, metric, days),
    );
  }

  /** `GET /stats/top` */
  async getTop(
    admin: CurrentAdminEntity,
    query: StatsTopDto,
  ): Promise<TopListVo> {
    const scope = SCOPE_BY_ROLE[admin.role];
    const metric = query.metric ?? TopMetric.PLAY;
    const limit = query.limit ?? TOP_LIMIT_DEFAULT;
    this.assertMetricAllowed(
      TOP_METRIC_SCOPES[metric],
      scope,
      TOP_METRIC_LABEL[metric],
    );

    return this.cached(
      this.statsCacheKey('top', admin, `${metric}:${limit}`),
      () => this.loadTop(admin, metric, limit),
    );
  }

  /**
   * `POST /stats/rebuild-counts` —— 冗余计数的兜底对账（5.9）。
   *
   * 语义是「**把冗余列改回与明细一致**」，所以：
   * - 用 `UPDATE ... JOIN` 一条语句批量重算，**不逐行循环**
   * - 只写**真正不一致**的行（`WHERE ... <>`），返回值即「修了几条」，
   *   顺便避免全表写入
   * - 分批**按主键区间**，不用 `LIMIT` —— MySQL 的多表 `UPDATE ... JOIN`
   *   不支持 `ORDER BY` / `LIMIT`，写了直接语法报错（5.9 的实测记录）
   * - **不动 `updated_at`**：这是对账，不是业务变更。刷了它会让
   *   「按更新时间排序」的出口（如 `drama-status` 的驳回理由回溯）
   *   把一次维护看成一次编辑。
   *
   * `POST` 而非 `GET` —— 它是有副作用的写操作；仅超管，且写审计日志。
   */
  async rebuildCounts(
    admin: CurrentAdminEntity,
    dto: RebuildCountsDto,
    ip: string | null,
  ): Promise<RebuildCountsVo> {
    const startedAt = Date.now();
    const scope = dto.scope ?? RebuildScope.ALL;

    let dramaFixed = 0;
    let episodeFixed = 0;
    let commentFixed = 0;

    if (scope === RebuildScope.ALL || scope === RebuildScope.DRAMA) {
      dramaFixed = await this.runBatches(
        await this.maxId('drama'),
        (from, to) => this.rebuildDramaCounters(from, to),
      );
    }
    if (scope === RebuildScope.ALL || scope === RebuildScope.EPISODE) {
      episodeFixed = await this.runBatches(
        await this.maxId('drama_episode'),
        (from, to) => this.rebuildEpisodeCounters(from, to),
      );
    }
    if (scope === RebuildScope.ALL || scope === RebuildScope.COMMENT) {
      commentFixed = await this.runBatches(
        await this.maxId('comment'),
        (from, to) => this.rebuildCommentCounters(from, to),
      );
    }

    const elapsedMs = Date.now() - startedAt;

    // 差异数持续增长说明某处的原子维护有 bug —— 这条日志就是告警信号（5.9）
    this.logger.log(
      `重算冗余计数：scope=${scope} dramaFixed=${dramaFixed} ` +
        `episodeFixed=${episodeFixed} commentFixed=${commentFixed} elapsedMs=${elapsedMs}`,
    );

    await this.prisma.adminOperationLog.create({
      data: {
        adminUserId: admin.id,
        action: 'REBUILD_COUNTS',
        targetType: 'stats',
        targetId: null,
        ip,
        detail: {
          scope,
          dramaFixed,
          episodeFixed,
          commentFixed,
          elapsedMs,
        } as Prisma.InputJsonValue,
      },
    });

    return { scope, dramaFixed, episodeFixed, commentFixed, elapsedMs };
  }

  // ══════════════════════════ 看板：概览 ══════════════════════════

  /** 全空壳子。**无权看的字段一律 `null`，不是 0**（见类注释第二节） */
  private emptyOverview(scope: StatsScope): StatsOverviewVo {
    return {
      scope,
      dramaOnline: null,
      episodeTotal: null,
      commentTotal: null,
      playToday: null,
      playTotal: null,
      pendingDramaAudit: null,
      pendingEpisodeAudit: null,
      auditToday: null,
      pendingReports: null,
      userTotal: null,
      userToday: null,
      vipCount: null,
      vipRevenueCents: null,
      coinRevenueCents: null,
      coinConsumed: null,
      unlockTotal: null,
      payRate: null,
      myDramaCount: null,
      myFavoriteTotal: null,
      myLikeTotal: null,
    };
  }

  /** 超管：全站。口径见文档 5.6 的表格 */
  private async loadGlobalOverview(): Promise<StatsOverviewVo> {
    const now = new Date();
    const todayStart = shanghaiDayStart(now);

    const [
      userTotal,
      userToday,
      dramaOnline,
      episodeTotal,
      playAgg,
      vipCount,
      vipRevenue,
      coinRevenue,
      ledger,
      unlockTotal,
      commentTotal,
      pendingDramaAudit,
      pendingEpisodeAudit,
      auditToday,
      pendingReports,
      playToday,
      vipPayers,
      coinPayers,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({ where: { createdAt: { gte: todayStart } } }),
      this.prisma.drama.count({ where: { shelfStatus: 'ONLINE' } }),
      this.prisma.dramaEpisode.count(),
      this.prisma.drama.aggregate({ _sum: { playCount: true } }),
      // ⚠️ 会员数是 `vip_expire_at > NOW()`，**不是** `IS NOT NULL`（5.6）
      this.prisma.user.count({ where: { vipExpireAt: { gt: now } } }),
      this.prisma.vipOrder.aggregate({
        where: { status: 'PAID' },
        _sum: { amountCents: true },
      }),
      this.prisma.coinOrder.aggregate({
        where: { status: 'PAID' },
        _sum: { amountCents: true },
      }),
      this.prisma.coinLedger.aggregate({
        where: { type: 'UNLOCK' },
        _sum: { change: true },
      }),
      this.prisma.episodeUnlock.count(),
      // 评论数用「可见评论数」口径（与 `commentCount` 冗余列一致），
      // 不数被隐藏 / 删除的
      this.prisma.comment.count({ where: { status: 'NORMAL' } }),
      this.prisma.drama.count({ where: { auditStatus: 'PENDING' } }),
      this.prisma.dramaEpisode.count({ where: { auditStatus: 'PENDING' } }),
      this.prisma.dramaAuditLog.count({
        where: { createdAt: { gte: todayStart } },
      }),
      this.prisma.report.count({ where: { status: 'PENDING' } }),
      // ⚠️ 「今日播放」= 当天有 `play_history.updated_at` 更新的**去重用户数**，
      //    不是 `drama.play_count` 的增量（5.6 的口径表）
      this.prisma.playHistory.findMany({
        where: { updatedAt: { gte: todayStart } },
        select: { userId: true },
        distinct: ['userId'],
      }),
      this.prisma.vipOrder.findMany({
        where: { status: 'PAID' },
        select: { userId: true },
        distinct: ['userId'],
      }),
      this.prisma.coinOrder.findMany({
        where: { status: 'PAID' },
        select: { userId: true },
        distinct: ['userId'],
      }),
    ]);

    // 跨两张订单表去重：同一个人既买会员又充金币只算一个付费用户
    const payerCount = new Set([
      ...vipPayers.map((row) => row.userId),
      ...coinPayers.map((row) => row.userId),
    ]).size;

    return {
      ...this.emptyOverview('GLOBAL'),
      userTotal,
      userToday,
      dramaOnline,
      episodeTotal,
      playToday: playToday.length,
      playTotal: playAgg._sum?.playCount ?? 0,
      vipCount,
      vipRevenueCents: vipRevenue._sum?.amountCents ?? 0,
      coinRevenueCents: coinRevenue._sum?.amountCents ?? 0,
      // 流水的 UNLOCK 是负数（出账），取反即「消耗」。`|| 0` 是必须的：
      // `-0` 在 `Object.is` 语义下不等于 `0`，会让「空库全 0」的断言与
      // JSON 序列化出现脏值（同 `b06`）
      coinConsumed: -(ledger._sum?.change ?? 0) || 0,
      unlockTotal,
      commentTotal,
      pendingDramaAudit,
      pendingEpisodeAudit,
      auditToday,
      pendingReports,
      payRate:
        userTotal > 0
          ? Math.round((payerCount / userTotal) * 10_000) / 10_000
          : 0,
    };
  }

  /**
   * `ADMIN`：全站**内容 / 审核 / 互动 / 播放**。
   *
   * 用户与财务字段保持 `null`（见类注释第二节的依据与已上报的口径冲突）。
   */
  private async loadAuditOverview(): Promise<StatsOverviewVo> {
    const todayStart = shanghaiDayStart(new Date());

    const [
      dramaOnline,
      episodeTotal,
      playAgg,
      playToday,
      commentTotal,
      pendingDramaAudit,
      pendingEpisodeAudit,
      auditToday,
      pendingReports,
    ] = await Promise.all([
      this.prisma.drama.count({ where: { shelfStatus: 'ONLINE' } }),
      this.prisma.dramaEpisode.count(),
      this.prisma.drama.aggregate({ _sum: { playCount: true } }),
      this.prisma.playHistory.findMany({
        where: { updatedAt: { gte: todayStart } },
        select: { userId: true },
        distinct: ['userId'],
      }),
      this.prisma.comment.count({ where: { status: 'NORMAL' } }),
      this.prisma.drama.count({ where: { auditStatus: 'PENDING' } }),
      this.prisma.dramaEpisode.count({ where: { auditStatus: 'PENDING' } }),
      this.prisma.dramaAuditLog.count({
        where: { createdAt: { gte: todayStart } },
      }),
      this.prisma.report.count({ where: { status: 'PENDING' } }),
    ]);

    return {
      ...this.emptyOverview('AUDIT'),
      dramaOnline,
      episodeTotal,
      playToday: playToday.length,
      playTotal: playAgg._sum?.playCount ?? 0,
      commentTotal,
      pendingDramaAudit,
      pendingEpisodeAudit,
      auditToday,
      pendingReports,
    };
  }

  /** `CREATOR`：**只有自己名下作品**，且不含任何收入（5.5） */
  private async loadOwnOverview(creatorId: number): Promise<StatsOverviewVo> {
    const todayStart = shanghaiDayStart(new Date());

    const [myDramaCount, favoriteAgg, likeAgg, playAgg, playToday] =
      await Promise.all([
        this.prisma.drama.count({ where: { creatorId } }),
        this.prisma.drama.aggregate({
          where: { creatorId },
          _sum: { favoriteCount: true },
        }),
        this.prisma.dramaEpisode.aggregate({
          where: { drama: { creatorId } },
          _sum: { likeCount: true },
        }),
        this.prisma.drama.aggregate({
          where: { creatorId },
          _sum: { playCount: true },
        }),
        this.prisma.playHistory.findMany({
          where: { drama: { creatorId }, updatedAt: { gte: todayStart } },
          select: { userId: true },
          distinct: ['userId'],
        }),
      ]);

    return {
      ...this.emptyOverview('OWN'),
      playToday: playToday.length,
      playTotal: playAgg._sum?.playCount ?? 0,
      myDramaCount,
      myFavoriteTotal: favoriteAgg._sum?.favoriteCount ?? 0,
      myLikeTotal: likeAgg._sum?.likeCount ?? 0,
    };
  }

  // ══════════════════════════ 看板：趋势 ══════════════════════════

  private async loadTrend(
    admin: CurrentAdminEntity,
    metric: TrendMetric,
    days: number,
  ): Promise<TrendPointVo[]> {
    // `CREATOR` 的播放趋势只数自己名下剧的观看
    const creatorId = admin.role === AdminRole.CREATOR ? admin.id : null;
    const { start, end, keys } = shanghaiDayWindow(days);

    let buckets = new Map<string, number>();
    switch (metric) {
      case TrendMetric.PLAY:
        buckets = await this.trendPlay(creatorId, start, end);
        break;
      case TrendMetric.USER:
        buckets = await this.trendSingle(
          Prisma.sql`
            SELECT DATE_FORMAT(DATE_ADD(u.created_at, INTERVAL 8 HOUR), '%Y-%m-%d') AS d,
                   COUNT(*) AS v
              FROM \`user\` u
             WHERE u.created_at >= ${start} AND u.created_at < ${end}
             GROUP BY d`,
        );
        break;
      case TrendMetric.REVENUE: {
        const [vip, coin] = await Promise.all([
          this.trendSingle(
            Prisma.sql`
              SELECT DATE_FORMAT(DATE_ADD(o.paid_at, INTERVAL 8 HOUR), '%Y-%m-%d') AS d,
                     SUM(o.amount_cents) AS v
                FROM vip_order o
               WHERE o.status = 'PAID'
                 AND o.paid_at >= ${start} AND o.paid_at < ${end}
               GROUP BY d`,
          ),
          this.trendSingle(
            Prisma.sql`
              SELECT DATE_FORMAT(DATE_ADD(o.paid_at, INTERVAL 8 HOUR), '%Y-%m-%d') AS d,
                     SUM(o.amount_cents) AS v
                FROM coin_order o
               WHERE o.status = 'PAID'
                 AND o.paid_at >= ${start} AND o.paid_at < ${end}
               GROUP BY d`,
          ),
        ]);
        buckets = vip;
        for (const [key, value] of coin) {
          buckets.set(key, (buckets.get(key) ?? 0) + value);
        }
        break;
      }
      case TrendMetric.UNLOCK:
        buckets = await this.trendSingle(
          Prisma.sql`
            SELECT DATE_FORMAT(DATE_ADD(eu.created_at, INTERVAL 8 HOUR), '%Y-%m-%d') AS d,
                   COUNT(*) AS v
              FROM episode_unlock eu
             WHERE eu.created_at >= ${start} AND eu.created_at < ${end}
             GROUP BY d`,
        );
        break;
      case TrendMetric.COMMENT:
        buckets = await this.trendSingle(
          Prisma.sql`
            SELECT DATE_FORMAT(DATE_ADD(c.created_at, INTERVAL 8 HOUR), '%Y-%m-%d') AS d,
                   COUNT(*) AS v
              FROM comment c
             WHERE c.created_at >= ${start} AND c.created_at < ${end}
             GROUP BY d`,
        );
        break;
    }

    // ⚠️ 补零：没有数据的日期返回 0，**不能跳过**（5.7）
    return keys.map((date) => ({ date, value: buckets.get(date) ?? 0 }));
  }

  /**
   * 播放趋势：每日**去重观看用户数**。
   *
   * `CREATOR` 时多一个 `JOIN drama` 限定归属 —— 这是「同行的播放量」这道
   * 商业机密红线的落点，`creatorId` 为 null 表示全站（超管 / ADMIN）。
   */
  private async trendPlay(
    creatorId: number | null,
    start: Date,
    end: Date,
  ): Promise<Map<string, number>> {
    if (creatorId === null) {
      return this.trendSingle(
        Prisma.sql`
          SELECT DATE_FORMAT(DATE_ADD(ph.updated_at, INTERVAL 8 HOUR), '%Y-%m-%d') AS d,
                 COUNT(DISTINCT ph.user_id) AS v
            FROM play_history ph
           WHERE ph.updated_at >= ${start} AND ph.updated_at < ${end}
           GROUP BY d`,
      );
    }
    return this.trendSingle(
      Prisma.sql`
        SELECT DATE_FORMAT(DATE_ADD(ph.updated_at, INTERVAL 8 HOUR), '%Y-%m-%d') AS d,
               COUNT(DISTINCT ph.user_id) AS v
          FROM play_history ph
          JOIN drama dr ON dr.id = ph.drama_id
         WHERE dr.creator_id = ${creatorId}
           AND ph.updated_at >= ${start} AND ph.updated_at < ${end}
         GROUP BY d`,
    );
  }

  /** 执行一条「日期 + 计数」的原生聚合，并把结果折成 `日期 → 值` */
  private async trendSingle(sql: Prisma.Sql): Promise<Map<string, number>> {
    const rows = await this.prisma.$queryRaw<RawDayValueRow[]>(sql);
    const buckets = new Map<string, number>();
    for (const row of rows) {
      const key = toDayKey(row.d);
      // 键解析不出来就跳过：补零靠键相等，塞一个脏键只会多出一个孤儿点。
      // 正常路径下 SQL 里的 `DATE_FORMAT` 保证是 `YYYY-MM-DD`。
      if (key === null) continue;
      // `COUNT(*)` / `SUM()` 经驱动回来可能是 BigInt / Decimal，一律 Number
      buckets.set(key, (buckets.get(key) ?? 0) + Number(row.v ?? 0));
    }
    return buckets;
  }

  // ══════════════════════════ 看板：Top 榜 ══════════════════════════

  private async loadTop(
    admin: CurrentAdminEntity,
    metric: TopMetric,
    limit: number,
  ): Promise<TopListVo> {
    const scope = SCOPE_BY_ROLE[admin.role];
    // `CREATOR` 只看自己名下剧；`AUDIT`（ADMIN）看全站内容指标
    const ownOnly = scope === 'OWN';

    if (metric === TopMetric.REVENUE) {
      return this.loadRevenueTop(limit);
    }

    const orderBy =
      metric === TopMetric.PLAY
        ? [{ playCount: 'desc' as const }, { id: 'asc' as const }]
        : [{ favoriteCount: 'desc' as const }, { id: 'asc' as const }];

    const dramas = await this.prisma.drama.findMany({
      where: ownOnly ? { creatorId: admin.id } : {},
      orderBy,
      take: limit,
      select: {
        id: true,
        title: true,
        cover: true,
        creatorId: true,
        playCount: true,
        favoriteCount: true,
        creator: { select: { nickname: true } },
      },
    });

    return {
      metric,
      limit,
      unit: 'count',
      list: dramas.map((drama, index) => ({
        rank: index + 1,
        dramaId: drama.id,
        title: drama.title,
        cover: drama.cover,
        creatorId: drama.creatorId,
        creatorNickname: drama.creator.nickname,
        value:
          metric === TopMetric.PLAY ? drama.playCount : drama.favoriteCount,
      })),
    };
  }

  /**
   * 收入榜：按剧汇总金币解锁 vs `coin_per_yuan` 折成**分**。
   *
   * ⚠️ 与 `b09` 的明细同口径（`coinToCents` 是同一份实现）——
   * 两块牌子上的数字必须能对上，否则运营会以为其中一个坏了。
   * 排序稳定（金额相同时按 `dramaId` 升序），否则同分剧在两次请求里换位。
   */
  private async loadRevenueTop(limit: number): Promise<TopListVo> {
    const [groups, coinPerYuan] = await Promise.all([
      this.prisma.episodeUnlock.groupBy({
        by: ['dramaId'],
        _sum: { coinCost: true },
      }),
      this.sysConfig.get('coin_per_yuan'),
    ]);

    const ranked = groups
      .map((group) => ({
        dramaId: group.dramaId,
        coins: group._sum.coinCost ?? 0,
      }))
      .sort((a, b) => b.coins - a.coins || a.dramaId - b.dramaId)
      .slice(0, limit);

    const dramas = ranked.length
      ? await this.prisma.drama.findMany({
          where: { id: { in: ranked.map((row) => row.dramaId) } },
          select: {
            id: true,
            title: true,
            cover: true,
            creatorId: true,
            creator: { select: { nickname: true } },
          },
        })
      : [];
    const byId = new Map(dramas.map((drama) => [drama.id, drama]));

    const list: TopRankVo[] = [];
    for (const row of ranked) {
      const drama = byId.get(row.dramaId);
      // 剧不允许删除（`b03` 的 20424），取不到只可能是有人直接改库 ——
      // 与其编一个空标题，不如如实跳过（同 `b09` 的做法）
      if (!drama) continue;
      list.push({
        rank: list.length + 1,
        dramaId: drama.id,
        title: drama.title,
        cover: drama.cover,
        creatorId: drama.creatorId,
        creatorNickname: drama.creator.nickname,
        value: coinToCents(row.coins, coinPerYuan),
      });
    }

    return { metric: TopMetric.REVENUE, limit, unit: 'cent', list };
  }

  // ══════════════════════════ 看板：重算计数 ══════════════════════════

  /**
   * `drama`：`favorite_count` ← `user_favorite`，
   * `comment_count` ← **可见（`NORMAL`）**评论数（与 c06 的维护口径一致）。
   */
  private async rebuildDramaCounters(
    from: number,
    to: number,
  ): Promise<number> {
    return this.prisma.$executeRaw(Prisma.sql`
      UPDATE drama d
      LEFT JOIN (
        SELECT f.drama_id, COUNT(*) AS c
          FROM user_favorite f
         GROUP BY f.drama_id
      ) fav ON fav.drama_id = d.id
      LEFT JOIN (
        SELECT e.drama_id, COUNT(*) AS c
          FROM comment cm
          JOIN drama_episode e ON e.id = cm.episode_id
         WHERE cm.status = 'NORMAL'
         GROUP BY e.drama_id
      ) cmt ON cmt.drama_id = d.id
         SET d.favorite_count = IFNULL(fav.c, 0),
             d.comment_count  = IFNULL(cmt.c, 0)
       WHERE d.id > ${from}
         AND d.id <= ${to}
         AND (d.favorite_count <> IFNULL(fav.c, 0)
              OR d.comment_count <> IFNULL(cmt.c, 0))`);
  }

  /** `drama_episode`：`like_count` ← `user_like`，`comment_count` ← 可见评论数 */
  private async rebuildEpisodeCounters(
    from: number,
    to: number,
  ): Promise<number> {
    return this.prisma.$executeRaw(Prisma.sql`
      UPDATE drama_episode e
      LEFT JOIN (
        SELECT ul.episode_id, COUNT(*) AS c
          FROM user_like ul
         GROUP BY ul.episode_id
      ) lk ON lk.episode_id = e.id
      LEFT JOIN (
        SELECT cm.episode_id, COUNT(*) AS c
          FROM comment cm
         WHERE cm.status = 'NORMAL'
         GROUP BY cm.episode_id
      ) cmt ON cmt.episode_id = e.id
         SET e.like_count    = IFNULL(lk.c, 0),
             e.comment_count = IFNULL(cmt.c, 0)
       WHERE e.id > ${from}
         AND e.id <= ${to}
         AND (e.like_count <> IFNULL(lk.c, 0)
              OR e.comment_count <> IFNULL(cmt.c, 0))`);
  }

  /** `comment`：`like_count` ← `comment_like` */
  private async rebuildCommentCounters(
    from: number,
    to: number,
  ): Promise<number> {
    return this.prisma.$executeRaw(Prisma.sql`
      UPDATE comment c
      LEFT JOIN (
        SELECT cl.comment_id, COUNT(*) AS c
          FROM comment_like cl
         GROUP BY cl.comment_id
      ) lk ON lk.comment_id = c.id
         SET c.like_count = IFNULL(lk.c, 0)
       WHERE c.id > ${from}
         AND c.id <= ${to}
         AND c.like_count <> IFNULL(lk.c, 0)`);
  }

  /** 表的主键上界（分批遍历的终点） */
  private async maxId(
    table: 'drama' | 'drama_episode' | 'comment',
  ): Promise<number> {
    switch (table) {
      case 'drama':
        return (
          (await this.prisma.drama.aggregate({ _max: { id: true } }))._max
            ?.id ?? 0
        );
      case 'drama_episode':
        return (
          (await this.prisma.dramaEpisode.aggregate({ _max: { id: true } }))
            ._max?.id ?? 0
        );
      case 'comment':
        return (
          (await this.prisma.comment.aggregate({ _max: { id: true } }))._max
            ?.id ?? 0
        );
    }
  }

  /**
   * 按主键区间分批跑，累加「修了几条」。
   *
   * ⚠️ **不能用「影响行数为 0 就停」** —— 某一批恰好没有差异不代表后面
   * 也没有（5.9 明确写了这一条）。终止条件只能是「越过主键上界」。
   */
  private async runBatches(
    maxId: number,
    run: (from: number, to: number) => Promise<number>,
  ): Promise<number> {
    let fixed = 0;
    for (let from = 0; from < maxId; from += REBUILD_BATCH_SIZE) {
      fixed += await run(from, from + REBUILD_BATCH_SIZE);
    }
    return fixed;
  }

  // ══════════════════════════ 内部 ══════════════════════════

  /**
   * 看板缓存的 key —— **唯一构造点**。
   *
   * ⚠️ 必须同时含 `role` 与 `adminId`：同一个接口按角色返回**完全不同范围**
   * 的数据，少了任何一段都是越权（5.8 的示例写了两种错误 key 的后果）。
   */
  private statsCacheKey(
    kind: 'overview' | 'trend' | 'top',
    admin: CurrentAdminEntity,
    extra?: string,
  ): string {
    return `stats:${kind}:${admin.role}:${admin.id}${extra ? `:${extra}` : ''}`;
  }

  private async cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const hit = this.statsCache.get(key);
    if (hit && Date.now() - hit.at < STATS_CACHE_TTL_MS) {
      return hit.value as T;
    }
    const value = await loader();
    if (this.statsCache.size >= STATS_CACHE_MAX) {
      // Map 保持插入序，第一个就是最旧的。管理员 + 指标组合的量级很小，
      // 这里只是防无界增长的兜底，AIMD 之类的策略对本场景没有意义。
      const oldest = this.statsCache.keys().next().value;
      if (oldest !== undefined) this.statsCache.delete(oldest);
    }
    this.statsCache.set(key, { at: Date.now(), value });
    return value;
  }

  /** 指标 × 角色范围校验，不通过即 `20102`（不是 400：这是权限问题） */
  private assertMetricAllowed(
    allowed: readonly StatsScope[],
    scope: StatsScope,
    label: string,
  ): void {
    if (!allowed.includes(scope)) {
      throw new BizException(EC.FORBIDDEN, `${label}仅全站视角可见`);
    }
  }
}
