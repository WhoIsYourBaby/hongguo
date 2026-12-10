# 后台接入 hg_server

> 本文记录 `hg_admin`（vue-pure-admin 骨架）从 mock 接口切到真实后端
> `hg_server` 的**已完成部分、契约差异与迁移配方**。
> 每迁移一个业务模块，按第五节的步骤走即可。

---

## 一、端口与代理

| 端                    | 端口     | 说明                                                                                                                    |
| --------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `hg_server`           | **3200** | 全部端统一指向它                                                                                                        |
| `hg_admin` dev server | 8848     | 只服务前端静态资源                                                                                                      |
| `hg_app`              | ——       | **已接后端（B0，2026-10-05）**：c01-auth 4 接口 + `POST /api/user/upload/sts` 可真联调；其余 C 端接口 404（待 c02–c08） |
| `hls_tool`            | —        | 尚未接后端（它是纯本地切片工具，产物由人工上传）                                                                        |

后端不能和前端 dev server 抢同一个端口，所以「统一 3200」指的是
**所有端都指向后端的 3200**，不是前端也跑在 3200。

代理配置在 `vite.config.ts`：

```ts
proxy: {
  "/api": { target: VITE_PROXY_TARGET, changeOrigin: true }
}
```

`VITE_PROXY_TARGET` 在 `.env.development` 里是 `http://localhost:3200`。

> ⚠️ **没有 `rewrite`，`/api` 前缀会原样带给后端** —— 这是对的。
> `hg_server` 的路由就挂在 `/api` 下，且**守卫靠这个前缀区分 C/B 端**
> （`/api/admin/*` 走 B 端密钥，其余走 C 端）。把它 rewrite 掉会让
> 所有后台请求变成 C 端路径。

---

## 二、响应契约的差异与适配（最关键的一节）

两边对「成功」的判据不同，**必须在前端适配，不能改后端**：

|                     | 成功                            | 失败                                |
| ------------------- | ------------------------------- | ----------------------------------- |
| `hg_server`         | `code === 0`（**HTTP 恒 200**） | `code !== 0`，HTTP 也可能是 4xx/5xx |
| vue-pure-admin 骨架 | `success === true`              | `success === false`                 |

适配点在 `src/utils/http/index.ts` 的响应拦截器：

```ts
{ code: 0, message, data } → { code, message, data, success: true }
```

**只多挂一个 `success`**，`data` / `code` / `message` 原样保留 ——
所以既有的 `res.success`、`res.data.xxx` 调用点**一行都不用改**，
需要看具体错误码的新代码直接读 `res.code`。

> 服务端那套信封是 `hg_server/docs/s00-common.md` 5.2 定死的，
> Flutter 端也按它写。**不要为了迁就后台前端去改服务端契约。**

### HTTP 状态码不是「错误」的同义词

服务端**刻意保留**语义化状态码（见 s00-common 5.2）：

| HTTP      | 含义                                   |
| --------- | -------------------------------------- |
| 400       | 参数校验失败（`10001`）                |
| 429       | 限流（`20006`）                        |
| 404 / 405 | 路由不存在（`10002`）                  |
| 5xx       | 未捕获异常（`90001`）—— 监控要靠它告警 |

响应拦截器的 error 分支**原样 reject**，不吞成「系统繁忙」。

---

## 三、认证

### 已接通的接口

| 前端调用        | 服务端                       |
| --------------- | ---------------------------- |
| 登录            | `POST /api/admin/auth/login` |
| 当前账号 + 权限 | `GET /api/admin/auth/me`     |

登录接口**只返回 token 和账号基本信息**，而前端要的 `roles` /
`permissions` 在 `/auth/me` 里。所以 `src/api/user.ts` 的 `getLogin`
在登录成功后**紧接着拉一次 `/auth/me`**，拼成 `setToken` 期望的形状 ——
这样登录页和 store 都不用改。

### 没有 token 刷新

`b01-auth` 只签发一个 7 天有效期的 access token，**没有 refresh token 机制**。
所以模板原有的无感刷新被**移除**了：

- `src/utils/http/index.ts` 的请求拦截器不再调 `/refresh-token`
- store 里的 `handRefreshToken` 已删除
- `mock/refreshToken.ts` 已删除

> ⚠️ 留着那段代码的后果不是「刷新失败」而是**请求永久挂起** ——
> `retryOriginalRequest` 会把请求推进队列，等一个永远不来的新 token，
> 调用方的 `loading` 永远不结束，页面卡死且没有任何报错。

token 失效的路径改为：**服务端回 `20003` → 响应拦截器统一登出并跳登录页**。
这是模板原本没有的能力（它只在用户主动点登出时清理）。

### 已知限制：改密不会让旧 token 失效

无状态 JWT 的必然结果，服务端 `docs/b01-auth.md` 已登记。**界面上不要
暗示「改密码即踢下线」** —— 超管会误以为被盗号后改密就安全了。
要真正踢人需要 Redis 黑名单（M2）。

### 尚未实现

- **`mustChangePassword` 只有提示、没有强制** —— **这是已接受的状态，
  不是待修的 bug**（2026-09-28 确认；2026-10-12 起提示方式收敛为 toast）。
  服务端对初始密码的账号返回 `mustChangePassword: true`，登录成功后
  前端弹一条 8 秒警告（文案里写明去「账号设置 → 修改密码」改），
  **落点与普通登录完全一致 —— 不自动跳转**。
  改密页本身是有的（`/account-settings?tab=password`），
  只是不再由登录处理器把用户带过去。
  将来若要闭环：**服务端在标志为 null 时拒绝业务请求**，或前端持久化 +
  路由守卫复查（后者要连带处理 `route.query.tab` 的监听）。

  > ⚠️ **曾经的行为**：登录后直接 `push` 到 `/account-settings?tab=password`。
  > 已按产品要求去掉（用户报「登录后被强行改道」）—— 别再顺手加回来，
  > 加回来还会连带给「返回」按钮造一个历史死场景，见 `src/utils/back.ts`。
  > 因此**部署后必须手工改掉 `superadmin` 的初始密码**，不能指望前端拦着。
  > ⚠️ **它没有被持久化** —— `setToken` 只存 `accessToken`/`expires`/
  > `roles`/`permissions` 等字段，`mustChangePassword` 出了 `getLogin`
  > 就丢了。将来做强制改密时**必须重新调一次 `/auth/me` 读它**，
  > 不能指望它还在 store 里。

- **登录页的图形验证码是纯前端的**（canvas 随机画 4 位数字，只做本地比对），
  不构成任何安全防护。真正的防刷靠服务端的 IP 限流（10 次/分钟）。

### ⚠️ 不要预填登录凭据

模板原本预填了演示账号。我们一度把 seed 的初始超管凭据填进去方便联调，
**那是错的** —— 那两行会被打进生产产物，`hg_admin_dist/static/js/*.js` 里能直接
搜到明文密码，任何人打开页面源码就拿到一组可用的超管账号。

现在只保留用户名（不是秘密），密码留空。
初始凭据见 `hg_server/prisma/seed.ts`。

---

## 三·补、两条安全约定

### 1. 只给**同源**请求带 `Authorization`

`src/utils/http/index.ts` 的 `isSameOrigin()`。模板原本无条件附加 token，
于是任何第三方绝对地址都会收到管理员的 7 天 JWT。模板里就有一个现成的
例子：`src/api/mock.ts` 的 `formUpload` 往 `https://run.mocky.io/...` 传文件，
而「账户设置 → 修改头像」正好会调它 —— **管理员换个头像，token 就发给了一个
公开的第三方 mock 服务**。

> ⚠️ `src/api/mock.ts` 的 `formUpload` 目前**仍指向 run.mocky.io** ——
> **已确认等 `s01-upload` 落地后再处理**（2026-09-28）。
> 届时改到自己的 `/api/admin/upload/...`。现在至少不会再泄漏 token 了。

### 2. 不要恢复模板的 `src/utils/sso.ts`

模板自带一个「简版单点登录」：URL 查询串里同时出现
`username` + `roles` + `accessToken` 时，它会清掉当前会话并用 URL 里的值
建一个新会话。**该文件已删除，`import "@/utils/sso"` 也已移除。**

接入真实后端之前它换掉的只是假数据；现在它会换掉真实的登录态：

- **登出炸弹** —— 把带这三个参数的链接发给管理员，他一点就被登出
- **会话固定** —— 攻击者用自己账号的 token 构造链接，受害者打开后
  界面显示攻击者指定的用户名，而所有操作都记在攻击者账号名下
- **角色绕过** —— URL 里取出的 `roles` 是**字符串**，而 `isOneOfArray`
  （`src/router/utils.ts`）对「任一侧不是数组」返回 `true`，
  页面级角色过滤整个失效

将来真要做单点登录，必须是**服务端换票**（一次性 code 换 token），
不能接受 URL 里直接带 `accessToken`。

> 另外 `SET_ROLES` 现在强制把角色包成数组（`store/modules/user.ts`），
> 即使将来又出现字符串来源，`isOneOfArray` 也不会被绕过。

---

## 四、动态路由与权限

### 菜单当前来自本地静态表

`src/router/async-routes.ts`。终态是服务端下发（`/auth/me` 的 `menus`），
但菜单树要与后台路由表一一对应，路由没定下来之前生成的就是错的 ——
所以服务端**暂不返回** `menus`。

**接缝保持不变**：`initRouter()` 走 `getAsyncRoutes()`（`src/api/routes.ts`），
将来切后端下发**只改那一个函数**。

> ⚠️ **不要在别处直接 import `localAsyncRoutes`** —— 那样将来切换会漏改，
> 表现为「菜单一部分来自后端、一部分来自本地」这种极难排查的状态。

### `meta.roles` 用服务端的角色名

不是模板原来的 `admin` / `common`，而是 `AdminRole` 枚举：

| 角色          | 含义                                     |
| ------------- | ---------------------------------------- |
| `SUPER_ADMIN` | 超管                                     |
| `ADMIN`       | 普通管理员，**只有审核权**，无内容生产权 |
| `CREATOR`     | 创作者，只能管自己的作品                 |

服务端 `/auth/me` 返回**单个** `role`，前端统一包成数组存进
`roles`（`roles: [me.data.role]`）。

当前静态表里 `/account/*` 仅 `SUPER_ADMIN`、`/content/*` 限
`SUPER_ADMIN` + `CREATOR` —— 与服务端各 controller 的 `@RequireRole` 逐条对齐。

⚠️ **2026-10-02 更新**：模板演示模块（含原举例的 `/system/*`、`/monitor/*`）
已归档、不注册（见 `src/router/demo/README.md`）——「业务页面还没建、
登录后只能看到演示页」的阶段已结束，菜单只剩四个业务模块。

### 按钮级权限

`hasPerms()` 读的是 `/auth/me` 返回的 `permissions`。
**超管的通配符已在服务端展开**（`permissionsOf()`），前端不用再处理 `*`。

---

## 五、迁移下一个模块的配方

以「账号管理」（`src/api/system.ts` 的 `getUserList`，当前是 mock 的
`POST /user`）为例：

1. **先去服务端文档确认真实路径与出入参** —— 不要凭前端现有的路径猜。
   账号管理在 `hg_server/docs/b02-account.md`，真实路由是：

   | 用途       | 真实路由                                   |
   | ---------- | ------------------------------------------ |
   | 管理员列表 | `GET /api/admin/account/admins`            |
   | 创作者列表 | `GET /api/admin/account/creators`          |
   | 禁用/启用  | `PUT /api/admin/account/admins/:id/status` |

   > ⚠️ 注意**方法和分页方式都可能变**：前端是 `POST /user` 带 body 传筛选，
   > 服务端契约是 `GET` + query（`PageQueryDto`）。照抄旧路径会直接 404。

2. **前端改 `src/api/system.ts`**：换成真实路径 + 真实方法，按服务端
   返回调整字段类型。

3. **删掉对应的 mock 文件**（或删掉该文件里的那一条 route）。

   > ⚠️ **这一步最容易漏。** mock 插件按路径拦截，只要文件还在，
   > 它就会先于代理命中裸路径，表现为「改了后端但页面没变化」，
   > 而且没有任何报错。

4. 如果响应形状不是 `{code, message, data}`，在 api 函数里显式转换
   （参考 `getLogin` 的写法）。

5. `npx vue-tsc --noEmit` + `npx vite build` 验证。

### ⚠️ 分页字段名：一律用服务端的 `page`，不要用 `currentPage`

**这是迁移时最容易踩、且踩了不报错的坑。**

vue-pure-admin 的模板（以及它自带的 mock）返回的分页字段是 `currentPage`：

```jsonc
// 模板 mock 的形状
{ "list": [...], "total": 137, "pageSize": 20, "currentPage": 1 }
```

而**服务端的 `pageResult()` 返回的是 `page`**：

```jsonc
// hg_server/src/common/dto/pagination.dto.ts
{ "list": [...], "total": 137, "page": 1, "pageSize": 20 }
```

页面里写 `pagination.currentPage = data.currentPage` 的话，迁移到真实接口后
`data.currentPage` 是 `undefined` → 分页器被赋成 `undefined` →
**永远停在第一页，翻页请求也发不出去，而且不报任何错**。

**已全量统一（2026-09-29）**：

| 位置                                                                                      | 处理                                              |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `mock/system.ts`（6 处）、`mock/mine.ts`（1 处）                                          | 响应字段改成 `page` —— **让 mock 与真实后端同形** |
| `src/api/system.ts`、`src/api/user.ts` 的 `ResultTable` 类型                              | `currentPage?: number` → `page?: number`          |
| 7 个消费页面（`system/user`、`system/role`、`monitor/*`、`account-settings/SecurityLog`） | 读 `data.page`                                    |

> **为什么连 mock 一起改**：不改的话，那些还在用 mock 的页面一旦迁到真实接口
> 就会静默失效。把 mock 改成与服务端同形之后，「迁移」这件事就只剩换路径，
> 不会顺带踩一个看不见的坑。

⚠️ **不要顺手全项目替换 `currentPage`。** 它有两个完全不同的身份：

| 身份                                | 例子                                             | 该不该动                        |
| ----------------------------------- | ------------------------------------------------ | ------------------------------- |
| **服务端响应字段**                  | `data.currentPage`（来自接口）                   | ❌ 已全改成 `page`              |
| **element-plus 分页组件自己的状态** | `pagination.currentPage`、`v-model:current-page` | ✅ **保持不动**，那是 EP 的 API |

同理 `src/views/table/**`、`views/able/pdf.vue`、`ReIcon/Select.vue` 里的
`currentPage` 都是纯前端 UI 状态，与服务端无关。

**写新页面时**：请求参数用 `page` / `pageSize`（`PageQueryDto`），
响应读 `data.page` / `data.pageSize` / `data.total` / `data.list`。

### 路径前缀的现状

`src/api/user.ts` 里的路径**带 `/api` 前缀**，其余 api 模块（`system.ts`
等）**还没有** —— 它们仍由 mock 提供，直连裸路径。

代理只转发 `/api`，mock 只拦截裸路径，**两者互不干扰**，
所以可以一个模块一个模块地搬，不需要一次性全切。

---

## 六、mock 的开关

`build/plugins.ts` 里有两道闸：

1. `VITE_USE_MOCK` —— `.env.development` 为 `true`（业务页面还需要它），
   `.env.production` 为 `false`
2. `enableProd: false` —— **即使误配了 `VITE_USE_MOCK=true` 去打包，
   生产构建也不会把 mock 打进产物**

> ⚠️ 模板原本是**无条件启用 + `enableProd: true`**，意味着生产构建里
> 也内嵌了一整套假数据接口，会拦截真实网络请求。

当前仍在用 mock 的文件：`mock/list.ts`、`mock/map.ts`、`mock/mine.ts`、
`mock/system.ts`。

已删除：`mock/login.ts`、`mock/asyncRoutes.ts`、`mock/refreshToken.ts`。

---

## 七、启动方式

```bash
# 终端 1 —— 后端（3200）
cd hg_server && npm run start:dev

# 终端 2 —— 后台前端（8848，/api 代理到 3200）
cd hg_admin && pnpm dev
```

浏览器打开 `http://localhost:8848`，用超管登录（口令由
`hg_server` 的 `pnpm bootstrap:super-admin` 注入，仓库里不保存默认值）：

```
superadmin / <部署时设置的口令>
```

> ⚠️ 早期 seed 建过 `admin` 与 `ligun123`，**这两个账号已被 `seed` 禁用**
> （见 `hg_server/prisma/seed.ts` 的 `disableLegacySuperAdmins`）——
> 旧凭据在跑过旧 seed 的环境里是一条活旁路。

> 登录页**只预填了用户名**，密码需要自己敲 —— 见上文
> 「不要预填登录凭据」。
>
> ⚠️ 口令由 `bootstrap-super-admin` / `restore-super-admin` 在部署时注入，
> **不要写回仓库或文档**。部署到任何能被访问到的环境后必须立刻改密。
