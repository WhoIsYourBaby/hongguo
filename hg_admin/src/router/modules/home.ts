import { $t } from "@/plugins/i18n";
import { home } from "@/router/enums";
const { VITE_HIDE_HOME } = import.meta.env;
const Layout = () => import("@/layout/index.vue");

/**
 * 首页（`/` → `/welcome`）—— **渲染的是 B08 数据看板**。
 *
 * ⚠️ **首页不是模板自带的演示页**（2026-10-13 起）：原来指向的
 * `views/welcome/`（假数据的图表 / 表格 / 时间线）已删除，现在直接指向
 * `views/system/dashboard/index.vue` —— 也就是 B08 的数据看板。
 *
 * 看板原本挂在 `/system/dashboard`，那条路由已**删除**：它本来就是三个角色
 * （超管 / 管理员 / 创作者）都要看的第一屏，**范围由服务端按角色收敛**
 * （`scope`），放进「系统」分组只会让人先点一次分组、且 ADMIN / CREATOR
 * 还会被折叠的父子菜单绕一下。现在登录落点 `/welcome` 就是它。
 *
 * ⚠️ **组件路径复用 `views/system/dashboard/`，不另拷一份**：看板依赖的
 * `_shared/dict.ts` / `_shared/TrendChart.vue` 仍在 `views/system/_shared/`，
 * 拷一份等于两处维护。所以页面源码留原位，路由指过去。
 *
 * ⚠️ 路由 `name` 仍是 `Welcome`：多标签页的固定标签（`layout/types.ts` 的
 * `routerArrays`）与 `handleAliveRoute` 都按 `name` 缓存，不要顺手改名。
 */
export default {
  path: "/",
  name: "Home",
  component: Layout,
  redirect: "/welcome",
  meta: {
    icon: "ep/home-filled",
    title: $t("menus.pureHome"),
    rank: home
  },
  children: [
    {
      path: "/welcome",
      name: "Welcome",
      component: () => import("@/views/system/dashboard/index.vue"),
      meta: {
        title: $t("menus.pureHome"),
        showLink: VITE_HIDE_HOME === "true" ? false : true
      }
    }
  ]
} satisfies RouteConfigsTable;
