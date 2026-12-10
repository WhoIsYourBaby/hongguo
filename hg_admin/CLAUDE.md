# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目定位

红果（hongguo）的**后台运营端**，骨架是 `vue-pure-admin` 6.3.0（Vue 3 + Vite 7 + TypeScript + Element Plus + Pinia + Tailwind + vue-i18n），在其上叠加了**七块自研业务模块**：账号管理（b02，菜单下另有 **C 端用户管理 b05** —— 与 b02 是**两张表**，见 `docs/account-management-plan.md` 的边界说明）、内容管理（b03）、审核中心（b04）、运营配置（b03）、交易管理（b06）、评论与举报（b07）、**创作者收入（b09，只读）**。后端是**同级目录的 `../hg_server`**（默认 3200 端口），前端只服务静态资源（dev server 8848）。

仓库里有两份**必须读**的设计文档，各模块的取舍与事故记录都写在里面，比代码注释更完整：

- `docs/server-integration.md` —— 与 hg_server 的契约差异、认证、动态路由、mock 迁移配方
- `docs/account-management-plan.md` —— 业务页面的写法样板（分页字段、错误码、交互约束）
- `tests/e2e/README.md` —— 端到端测试的三条断言铁律

## 常用命令

包管理器**只允许 pnpm**（`package.json` 的 `preinstall: npx only-allow pnpm`）。Node 需要 `^20.19.0 || >=22.13.0`（Vite 7 要求，见 `engines`；`.nvmrc` 是 v24.21.0）。

```bash
pnpm install
pnpm dev                    # vite，8848 端口；/api 代理到 .env.development 的 VITE_PROXY_TARGET（默认 http://localhost:3200）
pnpm build                  # rimraf hg_admin_dist && vite build && generate-version-file hg_admin_dist
pnpm build:staging          # vite build --mode staging
pnpm report                 # 打包分析，产出 report.html
pnpm preview                # 预览已构建产物
pnpm typecheck              # tsc --noEmit && vue-tsc --noEmit --skipLibCheck
pnpm test                   # vitest run（单元测试，秒级）
pnpm test:watch             # vitest（改代码自动重跑）
pnpm lint                   # = lint:eslint && lint:prettier && lint:stylelint（三者都带 --fix）
pnpm lint:eslint            # 可单独跑
pnpm svgo                   # 原地优化 svg
pnpm clean:cache            # ⚠️ 会连 pnpm-lock.yaml 一起删掉，再全量重装
```

`pnpm build` 末尾的 `generate-version-file` 来自 `version-rocket` 依赖，产出 `hg_admin_dist/version.json`；`src/App.vue` 用 `checkVersion` 读它来提示「有新版本」。**构建产物 `hg_admin_dist/` 已 gitignore，不要提交。**

### 端到端测试

```bash
pnpm test:e2e               # 五个套件全跑（audit / preview / password / users-reset / trade-plans）
pnpm test:e2e preview       # 只跑某一个
```

`tests/e2e/run.sh` 只负责编排**测试专用的** vite（8862）与无头 Chrome（CDP 9227）；**服务端与数据库由你自己起**（`cd hg_server && npm run start:dev` + 可达的 DATABASE_URL）。还需要 ffmpeg（生成 HLS 夹具）和 Chrome（可用 `CHROME_BIN` 覆盖）。断言纪律见 `tests/e2e/README.md` —— 最核心的两条：**业务失败是 HTTP 200，
判「被拒」要看响应体不能看状态码**；**断言结果而非过程**（数请求全绿而播放器
一个字节没播过）。

⚠️ 这些测试**会写真实数据**（造剧、传 COS、调审核接口）：必须 `finally` 清理；**绝不 DELETE 任何审计表**；不打印 JWT。

### 单元测试

```bash
pnpm test                   # vitest run
pnpm test:watch
```

用例在 `tests/unit/`，配置 `vitest.config.ts`（**别名直接复用 `build/utils.ts` 导出的那一份**，
不抄第二份）。环境是 `node` 而不是 `jsdom` —— 这里只放**纯函数与纯数据**；
真需要测组件再加，但先问一句：那段逻辑能不能拎出来变成纯函数？
（`pruneEmpty` 就是这么从 `usePagedList` 的闭包里拎到 `@/utils/query` 的。）

⚠️ **`hg_admin` 的业务模块传递性地耦合到 app 启动流程**：`@/utils/http` 为了做
401 登出 import 了 store，一路到 `@/router/index` 与 `@/plugins/i18n`。所以
「测一个纯函数却报了个莫名其妙的错」是常态，两个真实撞过的坑
（报 yaml 语法错、报 `undefined.split`）连同修法都写在 `vitest.config.ts` 里了。

**首选修法是「在用例里 `vi.mock` 掉那条边」**，不是把 app 的插件表 / env / DOM
搬进测试环境 —— 见 `tests/unit/review.test.ts`。现在这份配置**一个插件都不需要**。

**跟 e2e 的分工，别搞混：**

|        | 单元（`tests/unit/`）                      | 端到端（`tests/e2e/`）         |
| ------ | ------------------------------------------ | ------------------------------ |
| 跑什么 | 纯函数、纯数据                             | 真服务端 + 真数据库 + 真浏览器 |
| 速度   | 秒级                                       | 分钟级                         |
| 抓得到 | 分支、边界、**全表扫描**（如路由 `roles`） | 权限门控、跨源、播放器、时序   |
| 抓不到 | **任何需要真跑起来的东西**                 | ——                             |

⚠️ 本项目的几个大坑（切 tab 没换请求、预览全绿但一个字节没播、迟到响应覆盖列表）
**单元测试一个都抓不到** —— 别指望它能替代 e2e，反之亦然。

⚠️ 版本与 `hg_server` **不同**（这边 vitest 5、那边 4），这是有意的：
`hg_admin` 的 vite 7 是一等依赖，`vitest@5` 的 peer 明确覆盖它；`hg_server` 没有自己的 vite。
「同一个工具」指 API 一致，不是版本号相同。理由写在 `vitest.config.ts` 里了。

### 提交规范

husky + lint-staged 在仓库根的 pre-commit 跑 prettier/eslint/stylelint（只处理 `hg_admin/**`）；commit-msg 走根 `commitlint.config.js`（conventional commits，type 枚举见该文件，header ≤108 字符）。CI（根 `.github/workflows/admin-lint.yml`）在 Node 20 + pnpm 9 上跑 `pnpm lint` + `pnpm typecheck`。

## 架构

### 一、与 hg_server 的契约（改任何 API 之前先看这里）

- **响应信封**：服务端一律 `{code, message, data}`，且**业务失败也是 HTTP 200**。`src/utils/http/index.ts` 的 `unwrap()` 把它翻成 `{...body, success: code === 0}` —— 只多挂一个 `success`，`code`/`message`/`data` 原样保留。业务代码照常判 `res.success`、读 `res.data`；要看具体错误码就读 `res.code`。
- **框架级失败走 HTTP 错误**（400 参数校验 / 429 限流 / 404 / 5xx），**不进 `res.success` 分支** —— 调用处必须 `.catch`，并用 `src/utils/http-error.ts` 的 `httpErrorMessage()` 转文案。只接一条会表现为「点了没反应」，这是最难查的一类 bug。
- **代理没有 `rewrite`**：`vite.config.ts` 只转发 `/api`，前缀原样带给后端（hg_server 的路由挂在 `/api` 下，守卫靠它区分 B/C 端）。**不要加 rewrite。**
- **错误文案优先用服务端的 `message`**，不要自己编；错误码清单见 `docs/account-management-plan.md` §2.5。

### 二、认证

- 无 refresh token。**不要恢复模板的无感刷新** —— 服务端没有后台刷新接口，留着会让请求永久挂起（`retryOriginalToken` 等一个永远不来的 token，调用方 loading 永不结束且无报错）。token 失效靠服务端回 `20003`/`20103` → `http/index.ts` 统一登出跳登录页。
- 登录 = `POST /api/admin/auth/login` + 紧接着 `GET /api/admin/auth/me`，在 `src/api/user.ts` 的 `getLogin()` 里拼成 `setToken` 期望的形状（roles/permissions 都在 `/auth/me` 里，服务端是**单角色**，前端统一包成数组）。
- 请求拦截器**只给同源 URL 带 `Authorization`**（`isSameOrigin()`），且**调用方显式传了 Authorization 就不覆盖**（`getLogin` 依赖这点，否则会用旧 token 登录成别人）。
- `src/utils/sso.ts` **已删除，不要恢复**（URL 里带 accessToken 会换掉真实登录态）。`SET_ROLES` 强制数组化，因为 `isOneOfArray` 对「任一侧不是数组」返回 true（fail-open）。
- `mustChangePassword` 只有提示、没有强制，**且不落盘**（`setUserKey` 是白名单，出了 `getLogin` 就丢）。登录成功后**只弹一条 toast 提示**（2026-10-12 起不再自动跳到 `/account-settings?tab=password`，落点与普通登录一致）。将来做强制改密必须重新调 `/auth/me` 读它。登录页**只预填用户名，绝不预填密码**（会被打进生产产物）。

### 三、路由与菜单

- 入口链路：`main.ts` → `router.beforeEach`（`src/router/index.ts`）→ `initRouter()`（`src/router/utils.ts`）→ **`getAsyncRoutes()`（`src/api/routes.ts`）** → `handleAsyncRoutes()`。菜单当前来自**本地静态表** `src/router/async-routes.ts`，终态是服务端下发 —— 切换时**只改 `src/api/routes.ts` 这一个接缝**，不要在别处 import `localAsyncRoutes`。
- **模板演示模块不在路由里**（2026-10-02 起）：21 个静态路由模块归档在 `src/router/demo/modules/`（`index.ts` 的 glob 只扫 `src/router/modules/`，靠**目录边界**保证不注册，不用维护排除名单），5 个动态条目归档在 `src/router/demo/async-routes.ts`。页面源码保留在 `src/views/` 下作编码参考，转正方法见 `src/router/demo/README.md`；`tests/unit/routes.test.ts` 有两处断言钉住它们不回流。
- `meta.roles` 用**服务端角色名** `SUPER_ADMIN` / `ADMIN` / `CREATOR`（不是模板的 admin/common）。角色分工：ADMIN 只有审核权，CREATOR 只有内容生产权，内容管理与审核中心**正好互补**。
- ⚠️ **`roles` 必须写在每一个叶子路由上。** `formatFlatteningRoutes` 会把嵌套路由拍平后各自 `addRoute`，父级 meta 根本不进 `to.matched` —— 只写父级的话菜单会正确隐藏、但**直接输 URL 能进**。同理父级必须显式写 `redirect`（`addAsyncRoutes` 在过滤前把没写 redirect 的父级指向 `children[0]`，那是角色盲的）。
- 排序在 `src/router/enums.ts` 的 rank 常量：**0 被 `home` 独占**，业务模块用 1–99（account=1, content, audit, operation, system=14, monitor=15, tabs=16），模板演示模块统一在 100+。改 rank 只改 `enums.ts`，`modules/*.ts` 里是标识符引用。
- 隐藏路由（`showLink: false`，如 `/content/dramas/:id/episodes`、`/audit/dramas/:id`）**必须 `keepAlive: false`** —— 缓存按路由 `name` 算，同一个 name 配不同 `:id` 会互相污染。同时要写 `activePath` 让父菜单高亮。
- 路由是 **hash 模式**（所有环境 `VITE_ROUTER_HISTORY = "hash"`），浏览器里是 `#/...`；SPA 内 hash 跳转不触发整页加载。
- 菜单 title 是 i18n key，漏加 `locales/zh-CN.yaml` / `en.yaml` 的 key 会**显示成原始 key 且不报错**。
- `/content` 这类「只有一个可见子项」的分组要写 `showParent: true`，否则侧边栏会按 `hasOneShowingChild` 把父级折叠掉。

### 四、权限三层

| 层         | 依据                                   | 位置                                                       |
| ---------- | -------------------------------------- | ---------------------------------------------------------- |
| 菜单可见性 | `meta.roles` ∩ 登录时存的 `roles`      | `filterNoPermissionTree`（未拍平的树）                     |
| 页面守卫   | `to.meta.roles`                        | `src/router/index.ts` 的 `beforeEach`，不过 → `/error/403` |
| 按钮级     | store 里的 `permissions`（`hasPerms`） | `v-perms` 指令 / `can()`                                   |

- 按钮能力集中表在 **`src/utils/capability.ts` 的 `CAP`**，与 hg_server 各 controller 的 `@RequireRole` **逐条对齐**。优先用 `perms`（超管的 `*` 已在服务端展开）；只有当服务端「有 `@RequireRole` 但没对应权限串」时才用 `roles` 逃生口，**必须注释原因**，也不要图省事借用语义不同的权限串。
- `v-perms` 的两个坑（都会静默失效）：加在**根是 Fragment 的组件**上（`el-dropdown-item` 等）是彻底的空操作 —— 要改用 `v-if="can('key')"`；`mounted` 里做的是 `removeChild`，**不能加在 `v-for` 的根元素上**。
- ⚠️ **前端权限不是安全边界**，真正的拦截在服务端。前端藏起来只是避免「点了必 20102」。

### 五、API 层与 mock 迁移

`src/api/` 下按模块一文件（`content.ts` / `audit.ts` / `admin-account.ts` / `upload.ts` / `taxonomy.ts` / `banner.ts` / `trade.ts` / `interaction.ts` / `income.ts` / `user.ts` ...），共用类型在 `src/api/types.ts`（`ApiResult` / `PageData` / `PageQuery`），**服务端枚举的镜像在 `src/api/enums.ts`（逐字抄自 schema.prisma，改前先去核对）**。

**路径前缀是迁移状态的标志**：

- **带 `/api` 前缀 = 已迁到 hg_server**（经代理）：`user.ts`（认证部分）、`content.ts`、`audit.ts`、`admin-account.ts`、`taxonomy.ts`、`banner.ts`、`upload.ts`、`trade.ts`、`interaction.ts`、`income.ts`
- **裸路径 = 仍由 mock 提供**（`:vite-plugin-fake-server` 拦裸路径，与代理互不干扰）：`system.ts`、`user.ts` 里的 `getMineLogs`、`list.ts`，对应 `mock/system.ts`、`mock/mine.ts`、`mock/list.ts`、`mock/map.ts`

迁移一个模块的配方（`docs/server-integration.md` §5）：**先看服务端文档确认真实路径与方法（方法和分页方式都可能变，照抄旧路径直接 404）→ 改 api 文件 → 删掉对应的 mock 文件（最容易漏：mock 按路径拦截，文件还在就永远命中它，症状是「改了后端但页面没变化」且无报错）→ 形状不符就在 api 函数里显式转换。**

⚠️ **分页字段名：请求 `page`/`pageSize`，响应读 `data.page` —— 不是 `currentPage`。** 服务端 `pageResult()` 返回的是 `page`；写错分页器会永远停在第一页且不报错。但 element-plus 分页组件**自己的** `pagination.currentPage` / `v-model:current-page` 是 EP 的 API，**不要动**。mock 的响应也已被改成同形，就是为了让迁移只剩换路径。

### 六、列表页状态机

所有列表页走 **`src/hooks/usePagedList.ts`**，不要各写一份。它承担了四个踩过坑的职责，**不要「简化」掉任何一条**：

- **请求序号**：只有最新那次的结果允许写回，否则迟到的响应会覆盖新列表（切 tab / 连点查询都能触发）
- **`prunedQuery()` 去空串**：`el-input` 的 `clearable` 清空时 emit 空串，`qs` 序列化成 `dramaId=`，服务端 `enableImplicitConversion` 把它转成 `0` → `@Min(1)` 失败 → 400
- **`syncQueryToUrl`（可选）**：把筛选写回 URL，刷新回到原位置；数字键要显式列在 `numberKeys`、**布尔键要显式列在 `booleanKeys`**，否则「分类筛选 / 会员筛选」刷新后**显示为空**（值还在，只是类型不对选不中）。转换逻辑抽在 `utils/query.ts` 的 `restoreQueryFromUrl`（纯函数，`tests/unit/query.test.ts` 守着）
- **服务端夹取回写**：`page`/`pageSize` 越界时服务端夹取不报错，要把规范化后的值写回 query，否则组件状态与实际生效值不一致

### 七、上传与预览播放（两个鉴权模型相反的地方）

- **COS 直传**（`src/utils/cos-upload.ts` + `src/api/upload.ts`）：`init` 只签发 STS 凭证（限定到整集前缀），剧集要先建好。四条硬约束，每条对应一次真实事故：只用 `putObject`（`uploadFile` 会分片 → 403）；**不传任何 ACL/Grant 参数**；上传前**必须过滤 `.key` 与 `.manifest.json`**（服务端 policy 已在 COS 层拒绝，前端过滤是为了给出可读提示）；3–5 并发 + 重试。
- **审核预览播放器**（`src/views/audit/_shared/PreviewDialog.vue`，hls.js）：鉴权模型与全站**相反** —— 播放列表与密钥两条路是 `@Public()`，鉴权全靠 query token，**不要给它加 `Authorization`**（会因 CORS 预检失败）。`playUrl` 本身就是凭证，**不要写进日志/上报/URL**。凭证只有 **5 分钟**，必须处理过期（hls.js 致命网络错误 → 提示「预览凭证已过期」+ 重新签发）。切片行是独立签名的绝对地址、不带 token。

### 八、其他约定

- **mock 的两道闸**在 `build/plugins.ts`：`VITE_USE_MOCK`（dev 开、prod 关）+ `enableProd: false` 兜底。**生产环境绝不能有假数据接口。**
- 全局配置来自 `public/platform-config.json`（经 `src/config/index.ts` 的 `getPlatformConfig` 注入），不是 import 进来的 —— 改配置要找那个 json。
- 业务页面共用件在 `src/views/<模块>/_shared/`（如审核的 `review.ts`、内容的 `dict.ts` / `useDramaOps.ts`）。审核的**审核单元是「集」不是「剧」**，剧状态由服务端派生。
- 时间紧的风险点：`POST /audit/recompute` **可能会把剧推上线并写 `publishedAt`（永久锁死定价）** —— 页面文案必须给确认框，且不要说反。
- ⚠️ **Tailwind 工具类必须「未分层」且排在 element-plus 之后**（`src/style/tailwind.css` 顶部 + `src/main.ts` 的导入顺序，两处注释都写了原因）。CSS 级联里**未分层声明一律压过 `@layer` 里的声明，比较时跳过优先级**；EP 样式未分层，所以一旦把 utilities 写回 `@import "tailwindcss/utilities.css" layer(utilities)`，`class="w-[130px]"` 会**静默失效** —— `el-select` 退回 44px（只剩箭头），选中的值被裁掉，表现为「选了但框里不显示」，全站筛选栏都是。改这两行不会报错、typecheck 也过；`tests/unit/tailwind-layer.test.ts` 钉住了它。
