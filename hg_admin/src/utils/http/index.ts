import Axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  type CustomParamsSerializer
} from "axios";
import type {
  PureHttpError,
  RequestMethods,
  PureHttpResponse,
  PureHttpRequestConfig
} from "./types.d";
import { stringify } from "qs";
import { getToken, formatToken } from "@/utils/auth";
import { useUserStoreHook } from "@/store/modules/user";

/**
 * 服务端统一响应信封。
 *
 * ⚠️ **后端（hg_server）的成功/失败判据是 `code`，不是 HTTP 状态码**：
 * 业务失败也返回 HTTP 200 + 非 0 `code`（见 `hg_server/docs/s00-common.md` 5.2）。
 *
 * 但本前端（vue-pure-admin 的骨架）到处判的是 `success`。两边都不改
 * 判据的前提下，**在响应拦截器里把 `code === 0` 翻译成 `success`** ——
 * 于是 `res.success` 与 `res.data` 在全部既有调用点原样可用，
 * 不需要逐个改业务页面。
 *
 * 这是在**前端适配服务端的契约**，不是反过来。服务端那套信封是文档定的，
 * Flutter 端也按它写，不能为了迁就后台前端而改。
 */
const CODE_OK = 0;
/** 未登录 / 登录已过期（`EC.UNAUTHORIZED`）—— 服务端用它表示 token 失效 */
const CODE_UNAUTHORIZED = 20003;
/** 账号已被禁用（`EC.ADMIN_DISABLED`）—— 会话中途被禁用时每次请求都会收到它 */
const CODE_ADMIN_DISABLED = 20103;

interface ApiEnvelope<T = unknown> {
  code: number;
  message: string;
  data: T;
}

function isEnvelope(body: unknown): body is ApiEnvelope {
  return (
    typeof body === "object" &&
    body !== null &&
    typeof (body as ApiEnvelope).code === "number"
  );
}

/**
 * 把服务端信封翻译成前端各处期望的形状。
 *
 * `{code: 0, message, data}` → `{code, message, data, success: true}`
 *
 * 只**多挂一个 `success`**，`data` / `code` / `message` 原样保留 ——
 * 所以既有的 `res.success`、`res.data.xxx` 调用点都不用改，
 * 需要看具体错误码的新代码也能直接读 `res.code`。
 *
 * 非信封的响应（比如将来某个接口直接返回数组）原样透传，
 * 不做任何假设。
 */
/** 请求发出时记录在 config 上的 token 字段名（见请求拦截器） */
const AUTH_TOKEN_FIELD = "__pureAuthToken";

/** 取出这条请求发出时用的 token */
function authTokenOf(config?: PureHttpRequestConfig): string | undefined {
  return (config as Record<string, unknown> | undefined)?.[AUTH_TOKEN_FIELD] as
    | string
    | undefined;
}

/**
 * 是否应该把 `Authorization` 头带给这个 URL。
 *
 * ⚠️ **只给同源请求带 token。**
 *
 * 模板原本是无条件附加的，于是任何绝对地址的第三方接口都会收到
 * 管理员的 7 天有效期 JWT。模板里就有一个现成的例子：
 * `src/api/mock.ts` 的 `formUpload` 往 `https://run.mocky.io/...` 传文件，
 * 而「账户设置 → 修改头像」正好会调它 —— 管理员换个头像，
 * token 就发给了一个公开的第三方 mock 服务。任何能看到那次请求的人
 * 都拿到了一个可用的管理员令牌。
 *
 * 相对路径（`/api/...`）当然算同源，这是本项目的正常用法。
 */
function isSameOrigin(url: string | undefined): boolean {
  if (!url) return true;
  // 相对路径：既没有 scheme 也不是 protocol-relative
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("//")) return true;
  try {
    return new URL(url, location.origin).origin === location.origin;
  } catch {
    return false;
  }
}

function unwrap(body: unknown, config?: PureHttpRequestConfig): any {
  if (!isEnvelope(body)) return body;

  if (body.code === CODE_UNAUTHORIZED || body.code === CODE_ADMIN_DISABLED) {
    /**
     * 会话已不可用 —— 统一登出，避免每个页面各写一遍。
     *
     * `20103`（账号被禁用）也要走这里：服务端的守卫是每次请求**回查数据库**
     * 判 `status`，所以超管把某人禁用后，那个人手里的 token 仍然「有效」，
     * 只是每个请求都回 `20103`。不处理的话页面会一直报错、会话悬在那里，
     * 用户完全不知道该重新登录。
     */
    PureHttp.handleUnauthorized(authTokenOf(config));
  }

  return { ...body, success: body.code === CODE_OK };
}

// 相关配置请参考：www.axios-js.com/zh-cn/docs/#axios-request-config-1
const defaultConfig: AxiosRequestConfig = {
  // 请求超时时间
  timeout: 10000,
  headers: {
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest"
  },
  // 数组格式参数序列化（https://github.com/axios/axios/issues/5142）
  paramsSerializer: {
    serialize: stringify as unknown as CustomParamsSerializer
  }
};

class PureHttp {
  constructor() {
    this.httpInterceptorsRequest();
    this.httpInterceptorsResponse();
  }

  /** 初始化配置对象 */
  private static initConfig: PureHttpRequestConfig = {};

  /** 保存当前`Axios`实例对象 */
  private static axiosInstance: AxiosInstance = Axios.create(defaultConfig);

  /**
   * `token` 失效时统一登出。
   *
   * 模板原本**没有**服务端驱动的会话失效处理 —— 只在用户主动点登出时清理。
   * 后台的 token 有效期 7 天且**没有刷新接口**（`b01-auth` 只签发一个
   * access token），所以「过期」只能靠服务端回 `20003`/`20103` 来发现。
   *
   * ⚠️ **靠比对 token 判「这条失败是否还属于当前会话」，不用时间窗。**
   *
   * 早先的实现是一个布尔标志 + 1 秒后复位。问题是它无法区分
   * 「这条 20003 是当前会话的」还是「是一条用旧 token 发出的慢请求迟到的」：
   *
   *   1. 请求 A 带着旧 token 发出（服务端慢，10 秒超时）
   *   2. 会话过期，用户重新登录，新 token 写入 storage
   *   3. 请求 A 终于返回 20003 → 触发登出 → **把刚建立的新会话踢掉**
   *
   * 现在每条请求在发出时把自己的 token 记在 config 上，返回时比对：
   * 失败的 token 已经不是当前 token，说明是迟到的旧响应，直接忽略。
   */
  static handleUnauthorized(failedToken?: string): void {
    const current = getToken()?.accessToken;
    // 已经没有 token 了 —— 说明已经登出过，不要重复跳转
    if (!current) return;
    // 失败的是**旧 token**（用户期间重新登录过）—— 忽略这条迟到的响应
    if (failedToken && failedToken !== current) return;

    useUserStoreHook().logOut();
  }

  /** 请求拦截 */
  private httpInterceptorsRequest(): void {
    PureHttp.axiosInstance.interceptors.request.use(
      async (config: PureHttpRequestConfig): Promise<any> => {
        // 优先判断post/get等方法是否传入回调，否则执行初始化设置等回调
        if (typeof config.beforeRequestCallback === "function") {
          config.beforeRequestCallback(config);
          return config;
        }
        if (PureHttp.initConfig.beforeRequestCallback) {
          PureHttp.initConfig.beforeRequestCallback(config);
          return config;
        }
        /**
         * 请求白名单：不需要带 `token` 的接口。
         *
         * ⚠️ **登录接口必须在名单里** —— 否则登录时会把上一次登录残留的
         * `Authorization` 头带上，服务端先按 token 校验而不是按账号密码。
         */
        const whiteList = ["/login"];
        if (whiteList.some(url => config.url.endsWith(url))) return config;

        /**
         * ⚠️ **调用方显式传了 `Authorization` 就不要覆盖它。**
         *
         * `getLogin` 拿 `/auth/me` 时必须显式传刚拿到的 token ——
         * 那一刻新 token 还没写进 storage，storage 里可能还留着**上一次
         * 会话的旧 token**（cookie 是 7 天有效的，浏览器重启后
         * `multiple-tabs` 会话 cookie 没了会跳登录页，但旧 token 还在）。
         *
         * 无条件赋值会把新 token 覆盖成旧的，后果是：
         *   - 旧 token 仍有效 → 用**别人的身份**登录成功（昵称/头像/菜单全错）
         *   - 旧 token 已失效 → 服务端回 20003 → 触发登出 →
         *     正确的账号密码却提示「登录失败」
         *
         * 这是个实测复现过的 bug，不是理论风险。显式传参的优先级永远高于
         * 拦截器的隐式补全。
         */
        const hasExplicitAuth = Object.keys(config.headers ?? {}).some(
          k => k.toLowerCase() === "authorization"
        );
        const data = getToken();
        if (!hasExplicitAuth && data?.accessToken && isSameOrigin(config.url)) {
          /**
           * ⚠️ **这里刻意不做「无感刷新」。**
           *
           * 模板原本会在 `expires` 到点后调 `/refresh-token` 换新 token；
           * 但**服务端没有后台刷新接口** —— `b01-auth` 只签发一个 7 天有效期
           * 的 access token，没有 refresh token 机制。
           *
           * 留着那段代码的后果不是「刷新失败」而是**请求永久挂起**：
           * `retryOriginalRequest` 会把请求推进队列等一个永远不来的新 token，
           * 调用方的 `loading` 永远不结束，页面卡死且没有任何报错。
           *
           * 所以改成：过期的 token 照发，服务端回 `20003`，
           * 由响应拦截器统一登出并跳登录页 —— 路径清晰且有反馈。
           */
          config.headers["Authorization"] = formatToken(data.accessToken);
          // 记下这条请求用的是哪个 token —— 响应回来时用它判断
          // 「这条 20003 是否还属于当前会话」（见 handleUnauthorized）
          (config as Record<string, unknown>)[AUTH_TOKEN_FIELD] =
            data.accessToken;
        }
        return config;
      },
      error => {
        return Promise.reject(error);
      }
    );
  }

  /** 响应拦截 */
  private httpInterceptorsResponse(): void {
    const instance = PureHttp.axiosInstance;
    instance.interceptors.response.use(
      (response: PureHttpResponse) => {
        const $config = response.config;
        // 优先判断post/get等方法是否传入回调，否则执行初始化设置等回调
        if (typeof $config.beforeResponseCallback === "function") {
          $config.beforeResponseCallback(response);
          return unwrap(response.data, response.config);
        }
        if (PureHttp.initConfig.beforeResponseCallback) {
          PureHttp.initConfig.beforeResponseCallback(response);
          return unwrap(response.data, response.config);
        }
        return unwrap(response.data, response.config);
      },
      (error: PureHttpError) => {
        const $error = error;
        $error.isCancelRequest = Axios.isCancel($error);
        /**
         * HTTP 层错误（网络断开、超时、5xx、404…）。
         *
         * ⚠️ 服务端 **4xx/5xx 是有意义的**：参数校验 400、限流 429、
         * 接口不存在 404、崩溃 500（见 s00-common 5.2）。这里不能一律
         * 当成「系统繁忙」吞掉 —— 原样 reject，让调用方和监控看得到。
         */
        if ($error.response?.status === 401 && !$error.isCancelRequest) {
          PureHttp.handleUnauthorized();
        }
        return Promise.reject($error);
      }
    );
  }

  /** 通用请求工具函数 */
  public request<T>(
    method: RequestMethods,
    url: string,
    param?: AxiosRequestConfig,
    axiosConfig?: PureHttpRequestConfig
  ): Promise<T> {
    const config = {
      method,
      url,
      ...param,
      ...axiosConfig
    } as PureHttpRequestConfig;

    // 单独处理自定义请求/响应回调
    return new Promise((resolve, reject) => {
      PureHttp.axiosInstance
        .request(config)
        .then((response: undefined) => {
          resolve(response);
        })
        .catch(error => {
          reject(error);
        });
    });
  }

  /** 单独抽离的`post`工具函数 */
  public post<T, P>(
    url: string,
    params?: AxiosRequestConfig<P>,
    config?: PureHttpRequestConfig
  ): Promise<T> {
    return this.request<T>("post", url, params, config);
  }

  /** 单独抽离的`get`工具函数 */
  public get<T, P>(
    url: string,
    params?: AxiosRequestConfig<P>,
    config?: PureHttpRequestConfig
  ): Promise<T> {
    return this.request<T>("get", url, params, config);
  }
}

export const http = new PureHttp();
