import { hasPerms } from "@/utils/auth";
import { useUserStoreHook } from "@/store/modules/user";

/**
 * 按钮级能力表 —— **与 `hg_server` 各 controller 的 `@RequireRole` 逐条对齐**。
 *
 * ## 为什么要有这张表
 *
 * 模板里做按钮级权限有两种散写法：`v-perms="['xxx']"` 直接在模板里写权限串、
 * 或者 `v-if` 里临时判角色。前者的问题是**权限串散落在几十个模板里**，
 * 改一处漏一处；后者的问题更严重 —— 它绕过了服务端的权限体系。
 *
 * 这张表把「UI 能力 → 服务端判据」的映射**集中到一处**，
 * 于是「和 `@RequireRole` 对不上」这件事**只有一处可能出错**。
 *
 * ## `perms` 与 `roles` 的分工
 *
 * · **`perms`**：服务端 `permissions.ts` 里的权限串。**优先用它** ——
 *   超管的通配符 `*` 已在服务端 `permissionsOf()` 里展开成具体串，
 *   前端不需要处理通配符。
 * · **`roles`**：**逃生口**。只在服务端「有 `@RequireRole` 但没有对应权限串」
 *   时使用，且**必须注释原因**。
 *
 * ⚠️ **前端权限不是安全边界。** 服务端才是（`RolesGuard` + 逐接口 `@RequireRole`）。
 * 这里藏起来的按钮，服务端也必须拒 —— 现状已经如此。
 */
export const CAP = {
  // ── 内容生产（服务端：SUPER_ADMIN, CREATOR）──
  dramaCreate: { perms: ["drama:write:own"] },
  dramaUpdate: { perms: ["drama:write:own"] },
  // ⚠️ 这里**没有** `dramaDelete`：剧任何状态都不允许删除（服务端恒定 `20424`，
  //    见 `hg_server/docs/b03-content.md` 5.9），剧库也摘掉了删除按钮。
  //    不要因为它"只是权限项"就加回来 —— 那会重新造出一个点了必失败的入口。
  dramaSubmit: { perms: ["drama:submit"] },

  /**
   * 标记完结 / 改回连载中（`PUT /dramas/:id/finish`）。
   *
   * ⚠️ 服务端是 `@RequireRole(SUPER_ADMIN, CREATOR)`，而 `permissions.ts` 里
   * **没有对应的权限串** —— 与 `dramaFreeEpisodes` 同一种情况，用 `roles` 逃生口。
   */
  dramaFinish: { roles: ["SUPER_ADMIN", "CREATOR"] },

  /**
   * 撤回审核（`POST /dramas/:id/withdraw`）。
   *
   * ⚠️ **不要图省事借用 `dramaSubmit`。** 两者今天恰好是同一组角色
   * (`SUPER_ADMIN, CREATOR`)，但那是**巧合**，不是约束：
   * 服务端撤回只有 `@RequireRole`、**没有对应权限串**，而 `drama:submit`
   * 是「提交」的权限。将来若把 `drama:submit` 加给第三个角色，
   * 撤回会**跟着一起打开**，而服务端仍然只认超管与创作者
   * —— 那就变成了真正的「显示可点、点了必 20102」。
   */
  dramaWithdraw: { roles: ["SUPER_ADMIN", "CREATOR"] },
  episodeWrite: { perms: ["episode:write:own"] },
  episodeUpload: { perms: ["episode:write:own"] },

  // ── 仅超管 ──
  /**
   * 上下架（`PUT /dramas/:id/shelf`）。
   * 服务端 `content:offline` 是「仅超管通过通配符获得」的权限串。
   */
  dramaShelf: { perms: ["content:offline"] },

  /**
   * ⚠️ **调整免费集数（`PUT /dramas/:id/free-episodes`）—— 这里有一条缝。**
   *
   * 服务端是 `@RequireRole(SUPER_ADMIN)`，但 `permissions.ts` 里
   * **没有对应的权限串**（`content:offline` 的语义是下架、`plan:write` 是套餐定价）。
   *
   * ⚠️ **不要借用 `content:offline`** —— 语义不同，将来给某个角色
   * 加上下架权时会**连带把免费集数也开出去**，而免费集数是转化率杠杆。
   *
   * ⚠️ 本表里用 `roles` 的地方**不止一处**（还有 `dramaFinish`、
   *    `dramaWithdraw`）—— 它们都是「服务端只有 `@RequireRole`、没有对应
   *    权限串」的同一类。服务端哪天补了权限串，逐个换过去。
   *
   *    反例（**该用 `perms` 的时候别用 `roles`**）：`auditRecompute` 是
   *    `@RequireRole(SUPER_ADMIN)`，而 `system:manage` 恰好就是超管专属的
   *    权限串 —— 那就用权限串，不必开逃生口。
   */
  dramaFreeEpisodes: { roles: ["SUPER_ADMIN"] },

  /**
   * 重算剧状态（`POST /audit/recompute`）。服务端 `system:manage` 是超管专属。
   */
  auditRecompute: { perms: ["system:manage"] },

  // ── 运营配置（服务端：SUPER_ADMIN, ADMIN）──
  dramaSort: { perms: ["drama:sort"] },

  // ────────────────────────── b04 审核中心 ──────────────────────────
  //
  // ⚠️ 服务端的 `admin-audit.controller.ts` 对 queue / review / logs / dramas/:id
  //    都是 `@RequireRole(SUPER_ADMIN, ADMIN)`，而 `permissions.ts` 里
  //    **只有 `audit:review` 一个权限串**覆盖这组角色 —— 所以这四条共用它。
  //
  //    这与「撤回借用 drama:submit」那条不同：那里是两个**语义不同**的动作
  //    恰好同角色；这里 queue/logs 本来就是「审核权」的一部分
  //    （有审核权才能看待审队列和审核记录），借它是**语义正确**的。

  /** 待审队列（`GET /audit/queue`） */
  auditQueue: { perms: ["audit:review"] },
  /** 通过 / 驳回（`POST /audit/review`）—— 本模块唯一的写入口 */
  auditReview: { perms: ["audit:review"] },
  /** 审核记录（`GET /audit/logs`） */
  auditLogs: { perms: ["audit:review"] },

  categoryWrite: { perms: ["category:write"] },
  tagWrite: { perms: ["tag:write"] },
  bannerWrite: { perms: ["banner:write"] },

  // ────────────────────────── b06 交易管理 ──────────────────────────
  //
  // ⚠️ 2026-10-13「ADMIN 不看资金聚合」后，订单控制器是**类级 + 方法级混用**：
  //    三条订单明细 = 类级 `@RequireRole(SUPER_ADMIN, ADMIN)` → `order:read`；
  //    `/stats`（收入概览）= **方法级** `@RequireRole(SUPER_ADMIN)`
  //    → `stats:revenue`（仅超管）。

  /** 订单三个查询（`/vip-orders`、`/coin-orders`、`/orders/:orderNo`） */
  tradeOrders: { perms: ["order:read"] },
  /**
   * 收入概览（`/stats`）—— **资金聚合，仅超管**。
   *
   * ⚠️ 权限串是 `stats:revenue`（不是 `stats:review`）：后者已被收紧为
   * 「全站**非资金**视角」。借 `stats:review` 会让 ADMIN 看到一个点了必
   * `20102` 的入口 —— 服务端才是边界，前端只是别造死按钮。
   */
  tradeStats: { perms: ["stats:revenue"] },

  /**
   * 套餐与档位的**读**（`GET /vip-plans`、`GET /coin-plans`）。
   *
   * ⚠️ **逃生口**：服务端这两条是逐方法标注的
   * `@RequireRole(SUPER_ADMIN, ADMIN)`（Lead 2026-10 裁定：读给 ADMIN+、写仅超管），
   * 而 `permissions.ts` 里**没有「读套餐」的权限串** —— `plan:write` 是**写**、
   * 且仅超管通过通配符获得。**不要借用 `plan:write`**：那会让 ADMIN
   * 连写按钮一起看见，而服务端会拒（`20102`）。
   */
  tradePlans: { roles: ["SUPER_ADMIN", "ADMIN"] },

  /**
   * 套餐与档位的**写**：**新增 + 启停**（服务端共 5 条写接口，本期用其中 4 条）。
   * 服务端仅 `SUPER_ADMIN`，权限串 `plan:write`。
   *
   * 消费方：`views/trade/plans/index.vue`（2026-10-14 起，工具栏「新增」
   * 与操作列「停用 / 启用」由它门控）。
   *
   * ⚠️ **编辑（改价 / 改天数）不在本期范围**：页面没有编辑入口，
   *    `api/trade.ts` 也不导出 update 函数。别用「服务端有接口」当理由
   *    把入口放出来 —— 范围是需求方定的，接口存在 ≠ 本期要做。
   *
   * ⚠️ 与 `tradePlans`（读）是**两个口径**：读给 `ADMIN+`，写仅超管。
   *    不要用本项去渲染「整页可见性」，那会让 ADMIN 连对账都做不了。
   */
  tradePlanWrite: { perms: ["plan:write"] },

  // ────────────────────────── b07 评论与举报 ──────────────────────────
  //
  // 服务端本模块 8 条路由都是 `@RequireRole(SUPER_ADMIN, ADMIN)`，
  // 对应权限串 `interaction:manage`（在 ADMIN 的权限数组里）。
  // b07 **没有更细的权限串**，所以本页不再拆细项。

  /** 评论管理 + 举报处置 + 屏蔽词库（本模块统一能力） */
  interactionManage: { perms: ["interaction:manage"] },

  /**
   * ⚠️ 举报处置里的「**下架整部剧**」（`OFFLINE_DRAMA`）—— **仅超管**。
   *
   * 依据：`b07-interaction.md` §5.4 的权限段 + `permissions.ts` 的
   * `content:offline`（超管专属，与 b03 的上下架同一个能力）。
   * **不要借用 `interaction:manage`** —— ADMIN 有这个串，
   * 借了就会显示一个点了必 `20102` 的动作。
   */
  reportOfflineDrama: { perms: ["content:offline"] },

  // ────────────────────────── b09 创作者收入 ──────────────────────────
  //
  // ⚠️ 本模块两条路由是类级 `@RequireRole(SUPER_ADMIN, CREATOR)` ——
  //    2026-10-13 起 `ADMIN` 被移出（「ADMIN 不看资金聚合」，`stats:revenue`）。
  //    对应的权限串仍是**两个**：`stats:own`（CREATOR）与 `stats:revenue`（超管）。
  //
  // ⚠️ **必须拆成两条，调用处取或** —— `hasPerms` 对数组是
  //    `isIncludeAllChildren`（**AND** 语义）。写成一条
  //    `perms: ["stats:own", "stats:revenue"]` 会让**所有角色都不满足**，
  //    页面永远显示「无权限」，而服务端其实是放行的。
  //
  // 两者都不是「按钮能力」，而是**数据范围**：
  // `incomeAll` 为真 → 明细里多显示「创作者」列、文案改成全站口径。

  /** 创作者看**自己**名下剧的收入（`stats:own`） */
  incomeOwn: { perms: ["stats:own"] },

  /** 超管看**全站**收入（`stats:revenue`，仅超管） */
  incomeAll: { perms: ["stats:revenue"] },

  // ────────────────────────── b05-user（C 端用户管理） ──────────────────────────
  //
  // ⚠️ **与 `accountManage` 是不同的东西**：`b02-account` 管 `admin_user`
  //    （能进后台的账号）→ `account:manage`；本模块管 C 端 `user`
  //    （App 注册用户）→ `user:manage`。两张表、两个前缀、两个错误码段。
  //
  // 服务端 `b05` 的 6 条路由是**类级** `@RequireRole(SUPER_ADMIN)`，
  // 而 `PERM.USER_MANAGE` 在 `PERMISSIONS_NEVER_FOR_ADMIN` 名单里 ——
  // 只有超管经通配符展开获得。**没有更细的权限串**，所以本页只有这一条能力项。

  /**
   * C 端用户管理（列表 / 详情 / 封禁解封 / 订单 / 解锁 / 流水）。
   *
   * ⚠️ 用 `user:manage`，**不要借用 `account:manage`** —— 两者今天恰好都是
   * 「仅超管」，但那是巧合不是约束：将来给某个角色开了其中一个，
   * 借用的那条会跟着一起打开，而服务端仍然只放行另一个。
   */
  userManage: { perms: ["user:manage"] },

  // ────────────────────────── b08 系统与看板 ──────────────────────────
  //
  // ⚠️ 本模块的权限是**逐方法**的（`admin-system.controller.ts`）：
  //    配置 / 日志 / 重算 = 仅超管（`system:manage`）；
  //    看板三条 = 三角色，**数据范围由服务端按角色收敛**。
  //
  // ⚠️ 看板的「能看到多少钱」取决于**两个不同的权限串**，不要合并：
  //    · `stats:revenue`（仅超管）= 全站**含资金**
  //    · `stats:review`（ADMIN+）= 全站**非资金**（内容 / 审核 / 互动）
  //    ADMIN 有后者、没有前者 —— 所以他的资金卡片是 `null`（不是 0），
  //    收入趋势 / 收入榜的入口也必须对他隐藏（否则点了必 `20102`）。

  /** 系统配置（读 + 改，`b08` 的 `/configs`）—— 仅超管 */
  systemConfig: { perms: ["system:manage"] },

  /** 操作日志查询（`/logs`）—— 仅超管：审计凭证含操作人 IP 与变更前后值 */
  systemLogs: { perms: ["system:manage"] },

  /** 对象存储配置（`/system/cos`）—— 仅超管：能改桶就等于能改全站内容地址 */
  systemCos: { perms: ["system:manage"] },

  /** 冗余计数重算（`/stats/rebuild-counts`）—— 仅超管，唯一会改全站数据的看板接口 */
  systemRebuild: { perms: ["system:manage"] },

  /** 看板**含资金**的全站视角（`stats:revenue`，仅超管）：用户 / 会员 / 收入 / 付费率 / 收入榜 */
  statsGlobal: { perms: ["stats:revenue"] },

  /** 看板**非资金**的全站视角（`stats:review`，ADMIN+）：内容 / 审核 / 互动 / 播放 */
  statsAudit: { perms: ["stats:review"] }
} as const;

export type CapKey = keyof typeof CAP;

interface CapRule {
  perms?: readonly string[];
  roles?: readonly string[];
}

/**
 * 判断当前登录账号是否具备某项能力。
 *
 * 用法：
 * ```vue
 * <!-- 有权限串的：保留指令形式，便于全局检索 -->
 * <el-button v-perms="CAP.dramaShelf.perms">下架</el-button>
 *
 * <!-- 缝里的那一条： -->
 * <el-button v-if="can('dramaFreeEpisodes')">调整免费集数</el-button>
 * ```
 *
 * ⚠️ **`v-perms` 是 `mounted` 钩子，不响应权限变化**（模板自己的注释就写了
 * 「该方式不能动态修改权限」）。本项目的权限只在登录时变，变则整页重载，可接受。
 *
 * ⚠️ **`v-perms` 做的是 `el.parentNode.removeChild(el)`** ——
 * 不要把它加在一个 `v-for` 的根元素上（会连带删掉同级的其他元素）。
 * 安全形态见 `views/account/components/AccountTable.vue` 的
 * 「`el-tooltip` 包 `span` 包 `el-button`」。
 *
 * ⚠️⚠️ **`v-perms` 只能加在「根是真实元素」的组件上**（`el-button` / `el-tag` /
 * 原生元素都行）。加在**根是 Fragment 的组件**（`el-dropdown-item`、
 * 以及任何渲染多根/条件根的组件）上时它是**彻底的空操作**：
 *
 * - Vue 的 `mounted` 指令钩子**只在 `mountElement` 里触发**
 *   （`@vue/runtime-core` 的 `invokeDirectiveHook(..., "mounted")`），
 *   而 Fragment 走 `processFragment` —— **一次都不会调**
 * - Vue 会在 dev 期打一条告警（`Runtime directive used on component with
 *   non-element root node`），**生产构建静默**
 * - 就算钩子跑了，`removeChild` 摘掉的也是 Fragment 的锚点文本节点，
 *   真正的 `<li>` 照样在
 *
 * 症状：**没权限的项照样渲染、照样可点，点了必 `20102`** ——
 * 正是「显示可点但必失败」那类最难查的问题。
 *
 * 这类组件要用 **`v-if="can('key')"`**，见 `DramaOpsDropdown.vue`。
 */
export function can(cap: CapKey): boolean {
  const rule = CAP[cap] as CapRule;

  if (rule.perms) return hasPerms([...rule.perms]);

  // roles 逃生口：`SET_ROLES` 已强制数组化（store/modules/user.ts:62），
  // 所以这里不会踩 `isOneOfArray` 的「任一侧不是数组就返回 true」那个 fail-open
  const { roles } = useUserStoreHook();
  return (rule.roles ?? []).some(r => roles.includes(r));
}
