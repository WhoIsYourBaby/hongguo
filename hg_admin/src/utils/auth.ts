import Cookies from "js-cookie";
import { useUserStoreHook } from "@/store/modules/user";
import { storageLocal, isString, isIncludeAllChildren } from "@pureadmin/utils";

export interface DataInfo<T> {
  /** token */
  accessToken: string;
  /**
   * `accessToken`的过期时间。
   *
   * 实际存的是**毫秒数**（`decodeJwtExpires` 从 JWT 的 `exp` 解出）。
   * 泛型参数是模板遗留的：`setToken` 收 `DataInfo<Date>`，但运行时
   * `new Date(number)` 就是按毫秒解析的，两者等价。
   */
  expires: T;
  /** 用于调用刷新accessToken的接口时所需的token */
  refreshToken: string;
  /** 头像 */
  avatar?: string;
  /** 用户名 */
  username?: string;
  /** 昵称 */
  nickname?: string;
  /** 当前登录用户的角色 */
  roles?: Array<string>;
  /** 当前登录用户的按钮级别权限 */
  permissions?: Array<string>;
}

export const userKey = "user-info";
export const TokenKey = "authorized-token";
/**
 * 通过`multiple-tabs`是否在`cookie`中，判断用户是否已经登录系统，
 * 从而支持多标签页打开已经登录的系统后无需再登录。
 * 浏览器完全关闭后`multiple-tabs`将自动从`cookie`中销毁，
 * 再次打开浏览器需要重新登录系统
 * */
export const multipleTabsKey = "multiple-tabs";

/** 获取`token` */
export function getToken(): DataInfo<number> {
  // 此处与`TokenKey`相同，此写法解决初始化时`Cookies`中不存在`TokenKey`报错
  return Cookies.get(TokenKey)
    ? JSON.parse(Cookies.get(TokenKey))
    : storageLocal().getItem(userKey);
}

/**
 * @description 设置`token`以及一些必要信息并采用无感刷新`token`方案
 * 无感刷新：后端返回`accessToken`（访问接口使用的`token`）、`refreshToken`（用于调用刷新`accessToken`的接口时所需的`token`，`refreshToken`的过期时间（比如30天）应大于`accessToken`的过期时间（比如2小时））、`expires`（`accessToken`的过期时间）
 * 将`accessToken`、`expires`、`refreshToken`这三条信息放在key值为authorized-token的cookie里（过期自动销毁）
 * 将`avatar`、`username`、`nickname`、`roles`、`permissions`、`refreshToken`、`expires`这七条信息放在key值为`user-info`的localStorage里（利用`multipleTabsKey`当浏览器完全关闭后自动销毁）
 */
export function setToken(data: DataInfo<Date | number>) {
  let expires = 0;
  const { accessToken, refreshToken } = data;
  const { isRemembered, loginDay } = useUserStoreHook();
  // 本项目（hg_server）给的是**毫秒数**（`decodeJwtExpires` 从 JWT 的 exp 解出），
  // 模板原本期待日期字符串。两种都收，显式分支而不是靠 `new Date` 的隐式重载 ——
  // 后者在联合类型下会静默走错分支。
  expires =
    typeof data.expires === "number"
      ? data.expires
      : new Date(data.expires).getTime();
  const cookieString = JSON.stringify({ accessToken, expires, refreshToken });

  /**
   * ⚠️ **判据是「剩余有效期」，不是「时间戳是否为正数」。**
   *
   * 模板写的是 `expires > 0`（时间戳为正）—— 一个**已经过期但仍是正数**
   * 的时间戳会走第一个分支，算出**负的** cookie 存活天数，js-cookie 直接写一个
   * 过去的时间 → cookie 当场被删。用户看到的现象是：点了登录、提示「登录成功」、
   * 立刻被弹回登录页，再登一次还是这样，**形成登录死循环**。
   *
   * 客户端时钟比服务端快、或 token 接近过期时都会触发。
   *
   * 修法：只有**确实还有剩余有效期**才设置过期时间；否则退化成会话 cookie
   * （浏览器关闭即失效，但**不会立刻删除**），token 本身是否有效交给服务端判。
   */
  const remainingMs = expires - Date.now();
  const hasRealExpiry = expires > 0 && remainingMs > 0;

  hasRealExpiry
    ? Cookies.set(TokenKey, cookieString, {
        expires: remainingMs / 86400000
      })
    : Cookies.set(TokenKey, cookieString);

  /**
   * ⚠️ `multiple-tabs` 的存活时间**不能长于 token**。
   *
   * 它是「本浏览器已登录」的标记：守卫看到它 + `user-info` 就认为无需重新登录。
   * 若它的寿命比 token cookie 长（勾了「记住我」是 7 天，token cookie 却因为
   * 解不出 `exp` 退化成了会话 cookie），重启浏览器后守卫会认为已登录，
   * 但 `getToken()` 回退读 localStorage 的 `user-info` —— 那里面**没有
   * `accessToken`** → 所有请求匿名发出 → 第一个请求就 20003 被踢，
   * 「记住我」静默失效。
   *
   * 所以拿不到真实有效期时，这里也只给会话 cookie，两者保持一致。
   */
  Cookies.set(
    multipleTabsKey,
    "true",
    isRemembered && hasRealExpiry
      ? {
          expires: loginDay
        }
      : {}
  );

  function setUserKey({ avatar, username, nickname, roles, permissions }) {
    useUserStoreHook().SET_AVATAR(avatar);
    useUserStoreHook().SET_USERNAME(username);
    useUserStoreHook().SET_NICKNAME(nickname);
    useUserStoreHook().SET_ROLES(roles);
    useUserStoreHook().SET_PERMS(permissions);
    storageLocal().setItem(userKey, {
      refreshToken,
      expires,
      avatar,
      username,
      nickname,
      roles,
      permissions
    });
  }

  if (data.username && data.roles) {
    const { username, roles } = data;
    setUserKey({
      avatar: data?.avatar ?? "",
      username,
      nickname: data?.nickname ?? "",
      roles,
      permissions: data?.permissions ?? []
    });
  } else {
    const avatar =
      storageLocal().getItem<DataInfo<number>>(userKey)?.avatar ?? "";
    const username =
      storageLocal().getItem<DataInfo<number>>(userKey)?.username ?? "";
    const nickname =
      storageLocal().getItem<DataInfo<number>>(userKey)?.nickname ?? "";
    const roles =
      storageLocal().getItem<DataInfo<number>>(userKey)?.roles ?? [];
    const permissions =
      storageLocal().getItem<DataInfo<number>>(userKey)?.permissions ?? [];
    setUserKey({
      avatar,
      username,
      nickname,
      roles,
      permissions
    });
  }
}

/** 删除`token`以及key值为`user-info`的localStorage信息 */
export function removeToken() {
  Cookies.remove(TokenKey);
  Cookies.remove(multipleTabsKey);
  storageLocal().removeItem(userKey);
}

/** 格式化token（jwt格式） */
export const formatToken = (token: string): string => {
  return "Bearer " + token;
};

/**
 * 从 JWT 里解出**毫秒**级过期时间，解不出来返回 `null`。
 *
 * ⚠️ 只做 base64 解码，**不验签** —— 它只用来判断「本地这个 token 大概
 * 什么时候过期」，以便决定要不要提前提示用户。**真正的鉴权在服务端**，
 * 前端解出来的值不可信，也绝不能拿它当权限依据。
 *
 * 服务端 `JWT_EXPIRES_IN` 默认 7 天，且后台**没有刷新接口**，
 * 所以这个值只影响「何时提示重新登录」，不影响安全。
 */
export function decodeJwtExpires(token: string): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    // JWT 用的是 base64url，`atob` 只认标准 base64，要先补回字符集与填充
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(
      base64.length + ((4 - (base64.length % 4)) % 4),
      "="
    );
    const json = decodeURIComponent(
      atob(padded)
        .split("")
        .map(c => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    const exp = JSON.parse(json)?.exp;
    return typeof exp === "number" ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** 是否有按钮级别的权限（根据登录接口返回的`permissions`字段进行判断）*/
export const hasPerms = (
  value: string | Array<string> | readonly string[]
): boolean => {
  if (!value) return false;
  const allPerms = "*:*:*";
  const { permissions } = useUserStoreHook();
  if (!permissions) return false;
  if (permissions.length === 1 && permissions[0] === allPerms) return true;
  const isAuths = isString(value)
    ? permissions.includes(value)
    : // ⚠️ `[...value]` 展开成可变数组 —— 库的签名要 `unknown[]`，
      //    而 `utils/capability.ts` 的 `CAP` 用了 `as const`（readonly）
      isIncludeAllChildren([...value], permissions);
  return isAuths ? true : false;
};
