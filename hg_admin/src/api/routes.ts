import { localAsyncRoutes } from "@/router/async-routes";

type Result = {
  success: boolean;
  data: Array<any>;
};

/**
 * 动态路由（菜单）来源。
 *
 * ⚠️ **当前返回本地静态表，不是后端下发的。**
 *
 * 服务端 `GET /api/admin/auth/me` 里有个 `menus` 字段是终态方案，
 * 但菜单树要和后台路由表一一对应，路由没定下来之前生成的就是错的 ——
 * 所以服务端**暂不返回** `menus`（见 `hg_server/docs/b01-auth.md`）。
 *
 * 这里保持 `getAsyncRoutes` 这个**接缝**不变，`initRouter()` 不用改。
 * 将来服务端下发菜单时，**只改这个函数**：
 *
 * ```ts
 * export const getAsyncRoutes = () => {
 *   return http.request<Result>("get", "/api/admin/auth/menus");
 * };
 * ```
 *
 * ⚠️ **不要在别处直接 import `localAsyncRoutes`** —— 那样将来切到后端下发时
 * 会漏改，表现为「菜单一部分来自后端、一部分来自本地」这种极难排查的状态。
 */
export const getAsyncRoutes = (): Promise<Result> => {
  return Promise.resolve({
    success: true,
    data: localAsyncRoutes
  });
};
