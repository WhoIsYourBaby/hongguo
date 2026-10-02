import { system, monitor, permission, frame, tabs } from "@/router/enums";

/**
 * 演示模块的动态路由条目 —— **存档，未注册**。
 *
 * 这五个定义原本在 `src/router/async-routes.ts` 的 `localAsyncRoutes` 里，
 * 2026-10-02 按「演示模块不出现在路由/菜单中」的要求摘出（源码保留作编码参考）。
 * 与它们配套的 21 个静态路由模块在 `./modules/`，说明见 `./README.md`。
 *
 * 转正：把需要的常量移回 `src/router/async-routes.ts`，
 * 加进 `localAsyncRoutes` 数组（或直接搬 `localDemoRoutes`）。
 * ⚠️ 它们的 `roles` 用的是模板演示口径（`ALL_ROLES`），
 * 搬回前先按红果的角色模型核对 —— 菜单可见性之外，服务端才是安全边界。
 */

/** 演示页（iframe / tabs / 权限演示）对三个角色都开放 */
export const ALL_ROLES = ["SUPER_ADMIN", "ADMIN", "CREATOR"];

/**
 * 系统管理（账号、角色、菜单、部门）—— **仅超管**。
 *
 * 对应服务端权限 `account:manage`。给 ADMIN 会破坏职责分离：
 * ADMIN 有审核权，能改账号就能给自己提权。
 */
export const systemManagementRouter = {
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
export const systemMonitorRouter = {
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

export const permissionRouter = {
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

export const frameRouter = {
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

export const tabsRouter = {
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

/** 五个演示模块的完整集合 —— 转正时整体搬回 `localAsyncRoutes` 即可 */
export const localDemoRoutes = [
  systemManagementRouter,
  systemMonitorRouter,
  permissionRouter,
  frameRouter,
  tabsRouter
];
