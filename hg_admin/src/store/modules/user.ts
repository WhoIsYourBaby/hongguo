import { defineStore } from "pinia";
import {
  type userType,
  store,
  router,
  resetRouter,
  routerArrays,
  storageLocal
} from "../utils";
import { type UserResult, getLogin } from "@/api/user";
import { useMultiTagsStoreHook } from "./multiTags";
import { type DataInfo, setToken, removeToken, userKey } from "@/utils/auth";

export const useUserStore = defineStore("pure-user", {
  state: (): userType => ({
    // 头像
    avatar: storageLocal().getItem<DataInfo<number>>(userKey)?.avatar ?? "",
    // 用户名
    username: storageLocal().getItem<DataInfo<number>>(userKey)?.username ?? "",
    // 昵称
    nickname: storageLocal().getItem<DataInfo<number>>(userKey)?.nickname ?? "",
    // 页面级别权限
    roles: storageLocal().getItem<DataInfo<number>>(userKey)?.roles ?? [],
    // 按钮级别权限
    permissions:
      storageLocal().getItem<DataInfo<number>>(userKey)?.permissions ?? [],
    // 前端生成的验证码（按实际需求替换）
    verifyCode: "",
    // 判断登录页面显示哪个组件（0：登录（默认）、1：手机登录、2：二维码登录、3：注册、4：忘记密码）
    currentPage: 0,
    // 是否勾选了登录页的免登录
    isRemembered: false,
    // 登录页的免登录存储几天，默认7天
    loginDay: 7
  }),
  actions: {
    /** 存储头像 */
    SET_AVATAR(avatar: string) {
      this.avatar = avatar;
    },
    /** 存储用户名 */
    SET_USERNAME(username: string) {
      this.username = username;
    },
    /** 存储昵称 */
    SET_NICKNAME(nickname: string) {
      this.nickname = nickname;
    },
    /**
     * 存储角色。
     *
     * ⚠️ **强制成数组，这不是多此一举。**
     *
     * `isOneOfArray`（`src/router/utils.ts`）的实现是「任一侧不是数组就返回
     * true」—— 也就是说 `roles` 一旦是个字符串，**所有 `meta.roles` 校验
     * 全部通过**，页面级权限过滤静默失效。
     *
     * 模板的 SSO 路径正好会写入字符串角色（URL 查询串里取出来的），
     * 那条路径已经删掉了，但这里再加一道不变量：无论谁调用，
     * `roles` 永远是数组。
     */
    SET_ROLES(roles: Array<string>) {
      this.roles = Array.isArray(roles) ? roles : roles ? [String(roles)] : [];
    },
    /** 存储按钮级别权限 */
    SET_PERMS(permissions: Array<string>) {
      this.permissions = permissions;
    },
    /** 存储前端生成的验证码 */
    SET_VERIFYCODE(verifyCode: string) {
      this.verifyCode = verifyCode;
    },
    /** 存储登录页面显示哪个组件 */
    SET_CURRENTPAGE(value: number) {
      this.currentPage = value;
    },
    /** 存储是否勾选了登录页的免登录 */
    SET_ISREMEMBERED(bool: boolean) {
      this.isRemembered = bool;
    },
    /** 设置登录页的免登录存储几天 */
    SET_LOGINDAY(value: number) {
      this.loginDay = Number(value);
    },
    /** 登入 */
    async loginByUsername(data) {
      return new Promise<UserResult>((resolve, reject) => {
        getLogin(data)
          .then(data => {
            // ⚠️ 必须同时判 `data.data` —— 失败时服务端返回 `data: null`，
            //    只判 `success` 靠不住（类型上 data 可空，运行时也确实是 null）
            if (data?.success && data.data) setToken(data.data);
            resolve(data);
          })
          .catch(error => {
            reject(error);
          });
      });
    },
    /** 前端登出（不调用接口） */
    logOut() {
      this.username = "";
      this.roles = [];
      this.permissions = [];
      removeToken();
      useMultiTagsStoreHook().handleTags("equal", [...routerArrays]);
      resetRouter();
      router.push("/login");
    }
    /**
     * ⚠️ **没有 `handRefreshToken`**。
     *
     * 模板原有的无感刷新依赖 `POST /refresh-token`，但**服务端没有后台
     * 刷新接口** —— `hg_server` 的 `b01-auth` 只签发一个 7 天有效期的
     * access token，没有 refresh token 机制。
     *
     * 留着它只会造成「请求永久挂起」（见 `src/utils/http/index.ts` 的说明）。
     * token 失效由服务端回 `20003` → 响应拦截器统一登出处理。
     * 等 M2 给后台也加上 refresh token，再把这段补回来。
     */
  }
});

export function useUserStoreHook() {
  return useUserStore(store);
}
