import type { AdminRole } from '../../generated/prisma/enums.js';

/**
 * 权限字符串 —— 单一事实来源。
 *
 * 前端用它渲染菜单，`RolesGuard` 用它做细粒度拦截。**两者必须一致**。
 *
 * ⚠️ 各模块接口的 `@RequireRole` 必须与本表逐一对应 ——
 *    不一致会导致「菜单看得见、点进去 403」或更糟的「菜单看不见、接口能调」。
 *
 * ⚠️ ADMIN **没有** `content:write`、没有 `content:offline`：
 *    前者会让「自己传、自己审」成为可能，后者是超管专属。
 *    分类/标签/运营位/热搜词是纯运营配置，不涉及内容生产，所以给了 ADMIN。
 */
export const PERM = {
  // ── ADMIN ──
  AUDIT_REVIEW: 'audit:review',
  CONTENT_READ: 'content:read',
  CATEGORY_WRITE: 'category:write',
  TAG_WRITE: 'tag:write',
  BANNER_WRITE: 'banner:write',
  /**
   * 剧的**推荐加权**（`drama.sort`）。
   *
   * ⚠️ 它**不是内容字段，是流量分配权** —— `c04-feed` 的推荐流打分公式里
   * 它是唯一的人工项（`+ w5 × 人工加权(sort)`）。所以它和 `BANNER_WRITE`
   * 是同一类（运营配置），与 `CATEGORY_WRITE` / `TAG_WRITE` 一起归 ADMIN。
   *
   * 产品决策（2026-09-30）：**ADMIN + 超管**。日常编排交给 ADMIN，
   * 与运营位保持一致的分工。
   */
  DRAMA_SORT: 'drama:sort',
  HOTWORD_WRITE: 'hotword:write',
  INTERACTION_MANAGE: 'interaction:manage',
  ORDER_READ: 'order:read',
  /**
   * **全站「非资金」数据视角**（内容 / 互动 / 审核维度）。
   *
   * ⚠️ **2026-10-13 收紧语义**：它以前被当成「收入与数据的全站视角」，
   * 于是 `b06` 的 `/trade/stats`（收入概览）与 `b09` 的 `/income/*`
   * 都拿它当 ADMIN 的通行证 —— 而那两块全是钱。现在**资金维度归
   * `STATS_REVENUE`（仅超管）**，本串只覆盖不含金额的全站数据
   * （`b08` 看板的 `scope: 'AUDIT'`：内容 / 审核 / 互动 / 播放）。
   *
   * 前端 `CAP` 与两处页面（`trade/stats`、`income`）已同步改成 `stats:revenue`。
   */
  STATS_REVIEW: 'stats:review',

  // ── CREATOR ──
  DRAMA_WRITE_OWN: 'drama:write:own',
  EPISODE_WRITE_OWN: 'episode:write:own',
  DRAMA_SUBMIT: 'drama:submit',
  /**
   * **只看自己**的统计与收入。
   *
   * ⚠️ 本串的消费方是 `b09-income` 的两条路由：同一个接口，`CREATOR` 只拿到
   * 自己名下剧的数据，隔离由 Service 的 `scopeWhere` 保证（不是靠守卫）。
   * 前端 `CAP.incomeOwn` 与它同源 —— 改这里要同时看 `hg_admin/src/utils/capability.ts`。
   */
  STATS_OWN: 'stats:own',

  // ── 仅超管（通过通配符获得，不显式列在任何角色的数组里）──
  /** 上架 / 下架。给 ADMIN 会破坏内容审核的严肃性 */
  CONTENT_OFFLINE: 'content:offline',
  /** 套餐与定价配置。直接影响收入，属平台级决策 */
  PLAN_WRITE: 'plan:write',
  /** 创作者 / 管理员账号的创建与禁用 */
  ACCOUNT_MANAGE: 'account:manage',
  /** C 端用户管理与补偿 */
  USER_MANAGE: 'user:manage',
  /** 系统配置、操作日志、计数字段重算 */
  SYSTEM_MANAGE: 'system:manage',
  /**
   * **全站「资金」视角** —— 收入、金币消耗、解锁金额、付费率、收入榜。
   *
   * 产品裁定（2026-10-13）：**仅超管**。消费方三处，必须同时对齐：
   *
   * | 消费方 | 判据 |
   * |---|---|
   * | `b06` 的 `GET /trade/stats` | 逐方法 `@RequireRole(SUPER_ADMIN)` |
   * | `b09` 的 `/income/*` | 类级 `@RequireRole(SUPER_ADMIN, CREATOR)`（CREATOR 只看自己） |
   * | `b08` 看板的资金字段 / 收入趋势 / 收入榜 | `scope: 'GLOBAL'`（仅超管） |
   *
   * ⚠️ **订单明细不在此列**：`GET /trade/vip-orders`、`/coin-orders`、
   * `/orders/:orderNo` 仍是 `ADMIN+`（客诉要逐单看订单号与金额），
   * 所以这条边界是「**挡聚合、不挡明细**」。
   * 残余风险：ADMIN 理论上能翻页把明细自己加总 —— 要彻底封死就得连
   * `ORDER_READ` 一起收回，那会让 ADMIN 无法处理订单客诉，故本期不取。
   * 详见 `docs/b06-trade.md` §二 与 `docs/b08-system.md` §5.5。
   */
  STATS_REVENUE: 'stats:revenue',
} as const;

/**
 * `ADMIN` **绝对不能拥有**的权限 —— 职责分离的核心。
 *
 * 两条线：
 *
 * 1. **审核与生产分离**：ADMIN 拥有审核权。一旦给他内容生产权，就会出现
 *    「自己传、自己审」，审核制度形同虚设。
 * 2. **资金与运营分离**（2026-10-13 新增）：ADMIN 做审核与运营配置，
 *    **不看全站资金数据**（`stats:revenue`）。给的是「全站经营结果」，
 *    一旦泄露（离职 / 外包）无法追溯用途。
 *
 * `permissions.spec.ts` 有断言守着这两条线。
 */
export const PERMISSIONS_NEVER_FOR_ADMIN: readonly string[] = [
  PERM.DRAMA_WRITE_OWN,
  PERM.EPISODE_WRITE_OWN,
  PERM.DRAMA_SUBMIT,
  PERM.CONTENT_OFFLINE,
  PERM.PLAN_WRITE,
  PERM.ACCOUNT_MANAGE,
  PERM.USER_MANAGE,
  PERM.SYSTEM_MANAGE,
  PERM.STATS_REVENUE,
];

export type Permission = (typeof PERM)[keyof typeof PERM];

/** 通配符：超管拥有全部权限 */
export const WILDCARD = '*';

export const ROLE_PERMISSIONS: Record<AdminRole, readonly string[]> = {
  SUPER_ADMIN: [WILDCARD],

  ADMIN: [
    PERM.AUDIT_REVIEW,
    PERM.CONTENT_READ,
    PERM.CATEGORY_WRITE,
    PERM.TAG_WRITE,
    PERM.BANNER_WRITE,
    PERM.DRAMA_SORT,
    PERM.HOTWORD_WRITE,
    PERM.INTERACTION_MANAGE,
    PERM.ORDER_READ,
    PERM.STATS_REVIEW,
  ],

  CREATOR: [
    PERM.DRAMA_WRITE_OWN,
    PERM.EPISODE_WRITE_OWN,
    PERM.DRAMA_SUBMIT,
    PERM.STATS_OWN,
  ],
};

/** 某角色是否拥有某权限（超管的通配符对一切返回 true） */
export function roleHasPermission(role: AdminRole, permission: string): boolean {
  const perms = ROLE_PERMISSIONS[role];
  if (!perms) return false;
  return perms.includes(WILDCARD) || perms.includes(permission);
}

/** 某角色的完整权限列表（超管展开为全部具体权限，供前端菜单渲染） */
export function permissionsOf(role: AdminRole): string[] {
  const perms = ROLE_PERMISSIONS[role];
  if (!perms) return [];
  if (perms.includes(WILDCARD)) {
    return Object.values(PERM);
  }
  return [...perms];
}
