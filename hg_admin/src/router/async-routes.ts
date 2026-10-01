import {
  account,
  audit,
  content,
  operation,
  system,
  monitor,
  permission,
  frame,
  tabs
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

/** 演示页（iframe / tabs / 权限演示）对三个角色都开放 */
const ALL_ROLES = ["SUPER_ADMIN", "ADMIN", "CREATOR"];

/**
 * 系统管理（账号、角色、菜单、部门）—— **仅超管**。
 *
 * 对应服务端权限 `account:manage`。给 ADMIN 会破坏职责分离：
 * ADMIN 有审核权，能改账号就能给自己提权。
 */
const systemManagementRouter = {
  path: "/system",
  meta: {
    icon: "ri:settings-3-line",
    title: "menus.pureSysManagement",
    rank: system
  },
  children: [
    {
      path: "/system/user/index",
      name: "SystemUser",
      meta: {
        icon: "ri:admin-line",
        title: "menus.pureUser",
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/system/role/index",
      name: "SystemRole",
      meta: {
        icon: "ri:admin-fill",
        title: "menus.pureRole",
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/system/menu/index",
      name: "SystemMenu",
      meta: {
        icon: "ep:menu",
        title: "menus.pureSystemMenu",
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/system/dept/index",
      name: "SystemDept",
      meta: {
        icon: "ri:git-branch-line",
        title: "menus.pureDept",
        roles: ["SUPER_ADMIN"]
      }
    }
  ]
};

/**
 * 系统监控（在线用户、登录日志、操作日志、系统日志）—— **仅超管**。
 *
 * 对应服务端权限 `system:manage`。操作日志是审计凭证，
 * 让被审计的角色自己看日志等于把审计作废。
 */
const systemMonitorRouter = {
  path: "/monitor",
  meta: {
    icon: "ep:monitor",
    title: "menus.pureSysMonitor",
    rank: monitor
  },
  children: [
    {
      path: "/monitor/online-user",
      component: "monitor/online/index",
      name: "OnlineUser",
      meta: {
        icon: "ri:user-voice-line",
        title: "menus.pureOnlineUser",
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/monitor/login-logs",
      component: "monitor/logs/login/index",
      name: "LoginLog",
      meta: {
        icon: "ri:window-line",
        title: "menus.pureLoginLog",
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/monitor/operation-logs",
      component: "monitor/logs/operation/index",
      name: "OperationLog",
      meta: {
        icon: "ri:history-fill",
        title: "menus.pureOperationLog",
        roles: ["SUPER_ADMIN"]
      }
    },
    {
      path: "/monitor/system-logs",
      component: "monitor/logs/system/index",
      name: "SystemLog",
      meta: {
        icon: "ri:file-search-line",
        title: "menus.pureSystemLog",
        roles: ["SUPER_ADMIN"]
      }
    }
  ]
};

const permissionRouter = {
  path: "/permission",
  meta: {
    title: "menus.purePermission",
    icon: "ep:lollipop",
    rank: permission
  },
  children: [
    {
      path: "/permission/page/index",
      name: "PermissionPage",
      meta: {
        title: "menus.purePermissionPage",
        roles: ALL_ROLES
      }
    },
    {
      path: "/permission/button",
      meta: {
        title: "menus.purePermissionButton",
        roles: ALL_ROLES
      },
      children: [
        {
          path: "/permission/button/router",
          component: "permission/button/index",
          name: "PermissionButtonRouter",
          meta: {
            title: "menus.purePermissionButtonRouter",
            // ⚠️ 这三个是**按钮级**权限，要和登录后 `/auth/me` 返回的
            //    `permissions` 对得上才会显示对应按钮。
            //    服务端目前不发这三个（它们是模板自带的演示值），
            //    所以这个页面上的按钮**都不会显示** —— 这是预期行为，
            //    正好可以直观验证「按钮级权限真的在生效」。
            auths: [
              "permission:btn:add",
              "permission:btn:edit",
              "permission:btn:delete"
            ]
          }
        },
        {
          path: "/permission/button/login",
          component: "permission/button/perms",
          name: "PermissionButtonLogin",
          meta: {
            title: "menus.purePermissionButtonLogin"
          }
        }
      ]
    }
  ]
};

const frameRouter = {
  path: "/iframe",
  meta: {
    icon: "ri:links-fill",
    title: "menus.pureExternalPage",
    rank: frame
  },
  children: [
    {
      path: "/iframe/embedded",
      meta: {
        title: "menus.pureEmbeddedDoc"
      },
      children: [
        {
          path: "/iframe/colorhunt",
          name: "FrameColorHunt",
          meta: {
            title: "menus.pureColorHuntDoc",
            frameSrc: "https://colorhunt.co/",
            keepAlive: true,
            roles: ALL_ROLES
          }
        },
        {
          path: "/iframe/uigradients",
          name: "FrameUiGradients",
          meta: {
            title: "menus.pureUiGradients",
            frameSrc: "https://uigradients.com/",
            keepAlive: true,
            roles: ALL_ROLES
          }
        },
        {
          path: "/iframe/ep",
          name: "FrameEp",
          meta: {
            title: "menus.pureEpDoc",
            frameSrc: "https://element-plus.org/zh-CN/",
            keepAlive: true,
            roles: ALL_ROLES
          }
        },
        {
          path: "/iframe/tailwindcss",
          name: "FrameTailwindcss",
          meta: {
            title: "menus.pureTailwindcssDoc",
            frameSrc: "https://tailwindcss.com/docs/installation",
            keepAlive: true,
            roles: ALL_ROLES
          }
        },
        {
          path: "/iframe/vue3",
          name: "FrameVue",
          meta: {
            title: "menus.pureVueDoc",
            frameSrc: "https://cn.vuejs.org/",
            keepAlive: true,
            roles: ALL_ROLES
          }
        },
        {
          path: "/iframe/vite",
          name: "FrameVite",
          meta: {
            title: "menus.pureViteDoc",
            frameSrc: "https://cn.vitejs.dev/",
            keepAlive: true,
            roles: ALL_ROLES
          }
        },
        {
          path: "/iframe/pinia",
          name: "FramePinia",
          meta: {
            title: "menus.purePiniaDoc",
            frameSrc: "https://pinia.vuejs.org/zh/index.html",
            keepAlive: true,
            roles: ALL_ROLES
          }
        },
        {
          path: "/iframe/vue-router",
          name: "FrameRouter",
          meta: {
            title: "menus.pureRouterDoc",
            frameSrc: "https://router.vuejs.org/zh/",
            keepAlive: true,
            roles: ALL_ROLES
          }
        }
      ]
    },
    {
      path: "/iframe/external",
      meta: {
        title: "menus.pureExternalDoc"
      },
      children: [
        {
          path: "/external",
          name: "https://pure-admin.cn/",
          meta: {
            title: "menus.pureExternalLink",
            roles: ALL_ROLES
          }
        },
        {
          path: "/pureUtilsLink",
          name: "https://pure-admin-utils.netlify.app/",
          meta: {
            title: "menus.pureUtilsLink",
            roles: ALL_ROLES
          }
        }
      ]
    }
  ]
};

const tabsRouter = {
  path: "/tabs",
  meta: {
    icon: "ri:bookmark-2-line",
    title: "menus.pureTabs",
    rank: tabs
  },
  children: [
    {
      path: "/tabs/index",
      name: "Tabs",
      meta: {
        title: "menus.pureTabs",
        roles: ALL_ROLES
      }
    },
    // query 传参模式
    {
      path: "/tabs/query-detail",
      name: "TabQueryDetail",
      meta: {
        // 不在menu菜单中显示
        showLink: false,
        activePath: "/tabs/index",
        roles: ALL_ROLES
      }
    },
    // params 传参模式
    {
      path: "/tabs/params-detail/:id",
      component: "params-detail",
      name: "TabParamsDetail",
      meta: {
        // 不在menu菜单中显示
        showLink: false,
        activePath: "/tabs/index",
        roles: ALL_ROLES
      }
    }
  ]
};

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

export const localAsyncRoutes = [
  accountRouter,
  contentRouter,
  auditRouter,
  operationRouter,
  systemManagementRouter,
  systemMonitorRouter,
  permissionRouter,
  frameRouter,
  tabsRouter
];
