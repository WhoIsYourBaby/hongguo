import {
  account,
  audit,
  content,
  income,
  interaction,
  operation,
  system,
  trade
} from "@/router/enums";

/**
 * 本地静态路由表 —— 菜单的**当前**来源。
 *
 * ⚠️ **这是过渡方案，不是终态。**
 *
 * 终态是后端下发菜单（`docs/b01-auth.md` 的 `GET /api/admin/auth/me` 返回
 * `menus` 字段），但菜单树要等后台路由定下来才能生成 —— 现在硬编码一份
 * 只会是错的。所以 **`menus` 暂不实现**，前端先用这张本地表。
 *
 * 换成后端下发时**只需要改 `src/api/routes.ts` 一个文件** ——
 * `initRouter()` 走的是 `getAsyncRoutes()` 这个接缝，不要绕过它直接
 * import 本文件。
 *
 * ---
 *
 * `meta.roles` 用的是**服务端的角色名**（`AdminRole` 枚举），
 * 不是 vue-pure-admin 模板原来的 `admin` / `common`：
 *
 * | 角色 | 含义 |
 * |---|---|
 * | `SUPER_ADMIN` | 超管，全部权限 |
 * | `ADMIN` | 普通管理员，**只有审核权**，没有内容生产权 |
 * | `CREATOR` | 创作者，只能管自己的作品 |
 *
 * 路由守卫（`src/router/index.ts`）与 `filterNoPermissionTree` 都按这个
 * 数组与登录后存下的 `roles` 求交集。
 *
 * ⚠️ **`roles` 要写在每一个子级（叶子）路由的 `meta` 上。** 只写父级的话
 * 菜单会正确隐藏、但**直接输 URL 能进** —— 原因见 `operationRouter` 的注释
 * （`formatFlatteningRoutes` 会拍平嵌套，父级不进 `to.matched`）。
 */

// ── 演示模块（system / monitor / permission / frame / tabs）──────────────
// 原先在此处定义并加入 `localAsyncRoutes`；2026-10-02 按「演示模块不出现在
// 路由/菜单中」摘出，源码存档在 `src/router/demo/async-routes.ts`
// （说明见 `src/router/demo/README.md`）。页面本身仍在 `src/views/` 下。

/**
 * 后台账号管理（`b02-account`）。
 *
 * ⚠️ **仅超管可见**（`roles: ["SUPER_ADMIN"]`），与服务端的
 * `@RequireRole(SUPER_ADMIN)` 对齐。
 *
 * ⚠️ 这只是**菜单可见性**，不是安全边界 —— 服务端才是。
 * 直接输 URL 仍会被拒（`20102`），页面要给出可读提示而不是白屏。
 *
 * `rank: account`（= 1）让它排在 `home`(0) 之后、全部演示模块之前。
 */
const accountRouter = {
  path: "/account",
  meta: {
    icon: "ri:user-settings-line",
    title: "menus.pureAccount",
    rank: account
  },
  children: [
    {
      path: "/account/creators",
      component: "account/creators/index",
      name: "AccountCreators",
      meta: {
        icon: "ri:video-line",
        title: "menus.pureCreators",
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/account/admins",
      component: "account/admins/index",
      name: "AccountAdmins",
      meta: {
        icon: "ri:admin-line",
        title: "menus.pureAdmins",
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      /**
       * C 端用户管理（`b05-user`）。
       *
       * ⚠️ **与前两个是两张表**：`/account/creators` 与 `/account/admins`
       * 管 `admin_user`（能进后台的账号），本页管 C 端 `user`（App 注册用户）。
       * 前缀 `/api/admin/user`、权限串 `user:manage`、错误码 `212xx`。
       *
       * ⚠️ `roles` 写在**叶子**上（原因见文件头）：只写父级的话菜单会正确隐藏、
       * 但**直接输 URL 能进**。服务端同样是 `@RequireRole(SUPER_ADMIN)` 类级门禁。
       *
       * 列表里**不设**详情子路由 —— 详情是抽屉（不消耗路由，也就不需要
       * `keepAlive: false` 和 `activePath` 那一套）。
       */
      path: "/account/users",
      component: "account/users/index",
      name: "AccountUsers",
      meta: {
        icon: "ri:user-line",
        title: "menus.pureUsers",
        roles: ["SUPER_ADMIN"]
      }
    }
  ]
};

/**
 * 内容管理（b03：剧库 / 剧集）。
 *
 * ⚠️ **受众是 `SUPER_ADMIN` + `CREATOR`** —— ADMIN 没有内容生产权
 * （服务端 `20102`），放进来只会得到一个满是灰按钮的页面。
 *
 * ⚠️ `roles` **写在每一个子级上**（原因见文件头）。
 *
 * ⚠️ `/content/dramas/:id/episodes` 是**隐藏路由**（`showLink: false`）
 * —— 它必须从剧库列表点进来，因为**离开 `:id` 就没有意义**。
 * 而且它**必须 `keepAlive: false`**：列表页按路由 `name` 缓存，
 * 同一个 `name` 配不同 `:id` 会互相污染，切剧时看到上一部剧的集。
 * （`handleAliveRoute` 只认 `name`，不认 params。）
 */
const CONTENT_ROLES = ["SUPER_ADMIN", "CREATOR"];

const contentRouter = {
  path: "/content",
  redirect: "/content/dramas",
  meta: {
    icon: "ri:film-line",
    title: "menus.pureContent",
    rank: content,
    roles: CONTENT_ROLES
  },
  children: [
    {
      path: "/content/dramas",
      component: "content/dramas/index",
      name: "ContentDramas",
      meta: {
        icon: "ri:video-line",
        title: "menus.pureDramas",
        roles: CONTENT_ROLES,
        /**
         * ⚠️ **必须写。** 侧边栏有一条「只有一个可见子项时把父级折叠掉」的逻辑
         * （`SidebarItem.vue` 的 `hasOneShowingChild`）—— 而 `/content` 目前
         * **只有 `剧库` 一个可见子项**（剧集路由是 `showLink: false`）。
         *
         * 不写的话侧边栏会把「内容管理」整个吃掉，只留一个光秃秃的「剧库」，
         * 于是三个业务分组里只有它不是分组（`账号管理`/`运营配置` 都有 ≥2 个子项），
         * 看起来像是把「剧库」误放到了顶层。
         *
         * `showParent` 是模板给的逃生口（`SidebarItem.vue:95`）。
         */
        showParent: true
      }
    },
    {
      path: "/content/dramas/:id/episodes",
      component: "content/episodes/index",
      name: "ContentDramaEpisodes",
      meta: {
        title: "menus.pureEpisodes",
        // ⚠️ 隐藏路由：不出现在侧边栏
        showLink: false,
        // ⚠️ 必须关掉 —— 见上面的说明
        keepAlive: false,
        // 高亮父菜单，否则进来后左侧没有任何选中项
        activePath: "/content/dramas",
        roles: CONTENT_ROLES
      }
    }
  ]
};

/**
 * 审核中心（b04：待审队列 / 详情 / 记录 / 重算）。
 *
 * ⚠️ **受众是 `SUPER_ADMIN` + `ADMIN`** —— 与内容管理**正好互补**
 * （那边是 SUPER_ADMIN + CREATOR）。审核员**只审不改**：
 * 详情页不提供任何字段编辑，理由见 `audit/dramas/detail.vue`。
 *
 * ⚠️ `roles` **写在每一个子级上**（原因见文件头：`formatFlatteningRoutes`
 * 会把父级 meta 丢掉，父级那份 `roles` 守不住 URL）。
 *
 * ⚠️ `recompute` 是**仅超管**的一项，所以它对 ADMIN 不可见 ——
 * 于是 ADMIN 的可见子项是「待审队列 + 审核记录」共 **2 个**，
 * 刚好躲开侧边栏「只有一个可见子项就折叠父级」的规则
 * （`SidebarItem.vue` 的 `hasOneShowingChild`）。
 */
const AUDIT_ROLES = ["SUPER_ADMIN", "ADMIN"];

const auditRouter = {
  path: "/audit",
  redirect: "/audit/queue",
  meta: {
    icon: "ri:shield-check-line",
    title: "menus.pureAudit",
    rank: audit,
    roles: AUDIT_ROLES
  },
  children: [
    {
      path: "/audit/queue",
      component: "audit/queue/index",
      name: "AuditQueue",
      meta: {
        icon: "ri:inbox-archive-line",
        title: "menus.pureAuditQueue",
        roles: AUDIT_ROLES
      }
    },
    {
      path: "/audit/logs",
      component: "audit/logs/index",
      name: "AuditLogs",
      meta: {
        icon: "ri:history-line",
        title: "menus.pureAuditLogs",
        roles: AUDIT_ROLES
      }
    },
    {
      path: "/audit/recompute",
      component: "audit/recompute/index",
      name: "AuditRecompute",
      meta: {
        icon: "ri:refresh-line",
        title: "menus.pureAuditRecompute",
        // ⚠️ 仅超管 —— 与服务端 `@RequireRole(SUPER_ADMIN)` 一致
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/audit/dramas/:id",
      component: "audit/dramas/detail",
      name: "AuditDramaDetail",
      meta: {
        title: "menus.pureAuditDetail",
        // ⚠️ 隐藏路由：必须从队列点进来，离开 `:id` 没有意义
        showLink: false,
        // ⚠️ 同剧集页：列表按路由 `name` 缓存，同一 name 配不同 `:id`
        //    会互相污染，切剧时看到上一部剧的集
        keepAlive: false,
        // 高亮父菜单，否则进来后左侧没有任何选中项
        activePath: "/audit/queue",
        roles: AUDIT_ROLES
      }
    }
  ]
};

/**
 * 运营配置（b03 批 3：分类 / 标签 / 运营位）。
 *
 * ⚠️ **为什么不并进「内容管理」**：这三类是**流量分配权**（与 `drama.sort`
 * 的推荐加权同类），受众是 ADMIN + 超管；而内容生产只给 CREATOR + 超管。
 * 服务端三个 controller 同挂 `/api/admin/content`，但**前端菜单按角色受众切**。
 *
 * ⚠️⚠️ `roles` **必须写在每一个子级上**，父级那份**守不住 URL**。
 *
 * 机制（实测，2026-10-01）：`router/utils.ts` 的 `formatFlatteningRoutes`
 * 会在注册前把嵌套路由**拍平**，父子各自 `addRoute` 成**平级**记录。
 * 于是访问 `/operation/categories` 时 `to.matched` 里**只有子路由**，
 * 父级的 `meta` 根本不参与合并 —— Vue Router 4 那句「子覆盖父」在这里
 * **不成立**，因为压根没有「父」。
 *
 * 而守卫是这么写的（`router/index.ts:171`）：
 * ```ts
 * if (to.meta?.roles && !isOneOfArray(to.meta.roles, userInfo?.roles)) next({path:"/error/403"})
 * ```
 * 子级没写 `roles` → `to.meta.roles` 是 `undefined` → **整个条件短路，直接放行**。
 * 实测：CREATOR 直接输 `#/operation/categories` 能**完整渲染出分类管理页**
 * （`accountRouter` 因为写在子级，同样条件下正确落到 403）。
 *
 * 菜单侧不受影响 —— `filterNoPermissionTree` 跑在**未拍平**的树上，
 * 父级那份 `roles` 照常生效，所以症状是「菜单里看不见，但输 URL 能进」。
 *
 * ⚠️ 前端拦住也只是 UX（给出 403 页而不是「页面能开、接口全报错」），
 * **真正的边界永远是服务端的 `@RequireRole`**。
 *
 * ⚠️ 父级**必须显式写 `redirect`**：`addAsyncRoutes` 会在角色过滤**之前**
 * 把没写 redirect 的父级指向 `children[0].path` —— 那是角色盲的，
 * 将来调整 children 顺序会让某个角色被送进 403。
 */
const OPERATION_ROLES = ["SUPER_ADMIN", "ADMIN"];

const operationRouter = {
  path: "/operation",
  redirect: "/operation/categories",
  meta: {
    icon: "ri:apps-2-line",
    title: "menus.pureOperation",
    rank: operation,
    roles: OPERATION_ROLES
  },
  children: [
    {
      path: "/operation/categories",
      component: "content/categories/index",
      name: "OperationCategories",
      meta: {
        icon: "ri:price-tag-3-line",
        title: "menus.pureCategories",
        roles: OPERATION_ROLES
      }
    },
    {
      path: "/operation/tags",
      component: "content/tags/index",
      name: "OperationTags",
      meta: {
        icon: "ri:hashtag",
        title: "menus.pureTags",
        roles: OPERATION_ROLES
      }
    },
    {
      path: "/operation/banners",
      component: "content/banners/index",
      name: "OperationBanners",
      meta: {
        icon: "ri:image-2-line",
        title: "menus.pureBanners",
        roles: OPERATION_ROLES
      }
    }
  ]
};

/**
 * 交易管理（`b06-trade`）—— 订单查询、收入概览、套餐与档位（读 ADMIN+、新增与启停仅超管、无编辑）。
 *
 * ⚠️ **受众 `SUPER_ADMIN` + `ADMIN`**（与 `b06-trade.md` §二 的接口表一致）：
 * - 订单 3 条：ADMIN+ 只读（`order:read`，客诉要逐单看金额）
 * - 收入概览 `/stats`：**仅超管**（`stats:revenue`，2026-10-13
 *   「ADMIN 不看资金聚合」）—— 所以那一个子级单独写 `roles: ["SUPER_ADMIN"]`
 * - 套餐两张列表：服务端 **读 ADMIN+、写仅超管**（Lead 2026-10 裁定）
 *
 * ⚠️ **订单仍然没有任何写操作** —— 订单是只读凭证（不提供退款 / 取消 /
 * 补单，`b06` §一）。套餐与档位**已有「新增 + 启停」两个写入口**
 * （2026-10-14），集中在 `/trade/plans`，由**按钮级** `CAP.tradePlanWrite`
 * （`plan:write`，仅超管）门控 —— 所以这条路由的 `roles` 仍是
 * `SUPER_ADMIN + ADMIN`（读口径），**不要**为了「写仅超管」把整页对
 * ADMIN 藏掉，服务端的读口径就是 ADMIN+。
 *
 * ⚠️ **编辑（改价 / 改天数）仍未提供**：服务端有 `PUT /vip-plans/:id` 与
 * `PUT /coin-plans/:id`（编辑语义），但页面刻意不接。要加先过需求方。
 *
 * ⚠️ `roles` 写在每一个子级上（父级 meta 不进 `to.matched`，只写父级等于没写）。
 */
const TRADE_ROLES = ["SUPER_ADMIN", "ADMIN"];

const tradeRouter = {
  path: "/trade",
  redirect: "/trade/orders",
  meta: {
    icon: "ri:exchange-dollar-line",
    title: "menus.pureTrade",
    rank: trade,
    roles: TRADE_ROLES
  },
  children: [
    {
      path: "/trade/orders",
      component: "trade/orders/index",
      name: "TradeOrders",
      meta: {
        icon: "ri:bill-line",
        title: "menus.pureTradeOrders",
        roles: TRADE_ROLES
      }
    },
    {
      path: "/trade/orders/:orderNo",
      component: "trade/orders/detail",
      name: "TradeOrderDetail",
      meta: {
        title: "menus.pureTradeOrderDetail",
        // 隐藏路由：必须从列表点进来，离开 `:orderNo` 没有意义
        showLink: false,
        // 同剧集页：列表按路由 `name` 缓存，同一 name 配不同 `:orderNo` 会互相污染
        keepAlive: false,
        // 高亮父菜单，否则进来后左侧没有任何选中项
        activePath: "/trade/orders",
        roles: TRADE_ROLES
      }
    },
    {
      path: "/trade/stats",
      component: "trade/stats/index",
      name: "TradeStats",
      meta: {
        icon: "ri:line-chart-line",
        title: "menus.pureTradeStats",
        // ⚠️ **不是 `TRADE_ROLES`**：收入概览是资金聚合，服务端方法级
        //    `@RequireRole(SUPER_ADMIN)`（`stats:revenue`）。写成 TRADE_ROLES
        //    会让 ADMIN 看见菜单、点进去必 `20102`。
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/trade/plans",
      component: "trade/plans/index",
      name: "TradePlans",
      meta: {
        icon: "ri:vip-crown-line",
        title: "menus.pureTradePlans",
        roles: TRADE_ROLES
      }
    }
  ]
};

/**
 * 评论与举报（`b07-interaction`）—— 评论管理、举报队列处置、屏蔽词库。
 *
 * ⚠️ **受众 `SUPER_ADMIN` + `ADMIN`**（服务端本模块 8 条路由都是这两个角色，
 * 权限串是 `interaction:manage`）。
 *
 * ⚠️ 有一项**仅超管**的能力藏在举报处置里：`OFFLINE_DRAMA`（下架整部剧）——
 * 按钮级用 `CAP.reportOfflineDrama`（`content:offline`）单独藏，
 * 而不是把整页对 ADMIN 藏掉。
 */
const INTERACTION_ROLES = ["SUPER_ADMIN", "ADMIN"];

const interactionRouter = {
  path: "/interaction",
  redirect: "/interaction/reports",
  meta: {
    icon: "ri:chat-poll-line",
    title: "menus.pureInteraction",
    rank: interaction,
    roles: INTERACTION_ROLES
  },
  children: [
    {
      path: "/interaction/reports",
      component: "interaction/reports/index",
      name: "InteractionReports",
      meta: {
        icon: "ri:flag-2-line",
        title: "menus.pureInteractionReports",
        roles: INTERACTION_ROLES
      }
    },
    {
      path: "/interaction/comments",
      component: "interaction/comments/index",
      name: "InteractionComments",
      meta: {
        icon: "ri:chat-3-line",
        title: "menus.pureInteractionComments",
        roles: INTERACTION_ROLES
      }
    },
    {
      path: "/interaction/words",
      component: "interaction/words/index",
      name: "InteractionWords",
      meta: {
        icon: "ri:filter-3-line",
        title: "menus.pureInteractionWords",
        roles: INTERACTION_ROLES
      }
    }
  ]
};

/**
 * 创作者收入（`b09-creator-income`）—— **只读**：概览 + 按剧明细。
 *
 * ## ⚠️ 受众是**三个角色全体** —— 与 b06/b07 **恰好相反**
 *
 * `b06` 的交易管理、`b07` 的评论举报都是 `ADMIN+`（创作者进去 `20102`），
 * 而这里 `CREATOR` **必须**进得来：他就是要看**自己**的收入。
 *
 * 「看谁的账」由**服务端**按角色决定（`AdminIncomeService.scopeWhere`），
 * 前端不做也不该做范围过滤 —— 同一张页面，创作者看到自己的、
 * 管理员/超管看到全站的（明细多一列「创作者」）。
 * 页面内部只用 `CAP.incomeAll` 决定要不要显示那一列，见 `views/income/index.vue`。
 *
 * ## ⚠️ 这是**单页**（没有子路由），因此直接作顶层叶子
 *
 * 一个概览 + 一张明细表；拆成两个菜单只会让「先看总数、再看明细」多一次点击。
 * 叶子必须**自己写 `meta.roles`**：`formatFlatteningRoutes` 会把嵌套路由拍平，
 * 父级 `meta` 不进 `to.matched`（这条由 `tests/unit/routes.test.ts` 全表扫描守着）。
 */
/**
 * ⚠️ **`ADMIN` 已被移出**（2026-10-13「ADMIN 不看资金聚合」）：
 * 服务端类级 `@RequireRole(SUPER_ADMIN, CREATOR)`，`ADMIN` 访问两条路由都是
 * `20102`。留在这里会让 ADMIN 看到一个点进去必失败的菜单。
 */
const INCOME_ROLES = ["SUPER_ADMIN", "CREATOR"];

const incomeRouter = {
  path: "/income",
  component: "income/index",
  name: "Income",
  meta: {
    icon: "ri:money-cny-circle-line",
    title: "menus.pureIncome",
    rank: income,
    roles: INCOME_ROLES
  }
};

/**
 * 系统（`b08-system`）—— 平台配置、操作日志。
 *
 * ⚠️ **数据看板已从本分组移走**（2026-10-13）：`/system/dashboard` 路由被
 * **删除**，看板内容改为**首页** —— `/welcome` 直接渲染
 * `views/system/dashboard/index.vue`（见 `src/router/modules/home.ts`）。
 * 理由：首页原本是模板自带的假数据演示页，而看板本来就要求三个角色都看得到
 * （范围由服务端按角色收敛），再让人先点一次「系统与看板」没有意义。
 *
 * ⚠️ 于是本分组**两个叶子都仅超管**（`system:manage`），父级 `roles` 也收窄
 * 成超管 —— `roles` 必须写在每个叶子上（父级 meta 拍平后会丢，
 * `tests/unit/routes.test.ts` 全表扫描守着这条）：
 *
 * | 叶子 | 角色 | 服务端判据 |
 * |---|---|---|
 * | `/system/config` | 仅超管 | `system:manage`（改配置立即全站生效） |
 * | `/system/logs` | 仅超管 | `system:manage`（审计凭证） |
 * | `/system/cos` | 仅超管 | `system:manage`（对象存储配置，只读诊断） |
 *
 * ⚠️ `redirect` 必须写，且目标（`/system/config`）必须存在：
 * `addAsyncRoutes` 会把没写 redirect 的父级指向 `children[0]`，
 * 而那一步发生在**角色过滤之前**（是角色盲的）。
 */
const SYSTEM_ROLES = ["SUPER_ADMIN"];

const systemRouter = {
  path: "/system",
  redirect: "/system/config",
  meta: {
    icon: "ri:settings-3-line",
    title: "menus.pureSystem",
    rank: system,
    roles: SYSTEM_ROLES
  },
  children: [
    {
      path: "/system/config",
      component: "system/config/index",
      name: "SystemConfig",
      meta: {
        icon: "ri:equalizer-2-line",
        title: "menus.pureSystemConfig",
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/system/logs",
      component: "system/logs/index",
      name: "SystemLogs",
      meta: {
        icon: "ri:file-list-3-line",
        title: "menus.pureSystemLogs",
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/system/cos",
      component: "system/cos/index",
      name: "SystemCos",
      meta: {
        icon: "ri:database-2-line",
        title: "menus.pureSystemCos",
        roles: ["SUPER_ADMIN"]
      }
    }
  ]
};

export const localAsyncRoutes = [
  accountRouter,
  contentRouter,
  auditRouter,
  operationRouter,
  tradeRouter,
  interactionRouter,
  incomeRouter,
  systemRouter
];
