# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

红果短剧服务端（NestJS 12 + Prisma 7 + MySQL）。**设计事实来源是 `docs/` 下的模块文档，不是代码注释**：仓库里没有 OpenAPI/Swagger，接口契约全部写在 `docs/` 里 —— `docs/00-OVERVIEW.md` 是总纲（路径规范、错误码分段、模块清单与施工顺序），`docs/s00-common.md` 是 common 层契约（"所有模块的前置依赖，动工前必读"）。文档按 `c*`（toC）/`b*`（toB）/`s*`（共享）编号，与模块一一对应。

## 常用命令

**依赖是 npm 装的**（仓库内为 `package-lock.json`，`node_modules` 是 npm 的扁平结构），**脚本用 pnpm 跑**（`pnpm start:dev`，与根目录 `.vscode` 配置一致）。两者执行脚本完全等价，下面统一写 pnpm。

```bash
npm install            # 装依赖（postinstall 会自动跑 prisma generate）
                       # ⚠️ 别跑 pnpm install —— 会生成 pnpm-lock.yaml，与 package-lock.json 漂移

pnpm start:dev         # 开发（watch）
pnpm start             # nest start
pnpm build             # nest build → hg_server_dist/（postbuild 生成部署清单，见下）
pnpm pack:deploy       # build + 生产 node_modules + .env → 可直接上传的完整包
pnpm start:prod        # node hg_server_dist/main.js

pnpm lint              # oxlint src/ test/
pnpm typecheck         # tsc --noEmit -p tsconfig.json
pnpm format            # prettier --write "src/**/*.ts" "test/**/*.ts"

pnpm test              # 单测（vitest run，匹配 **/*.spec.ts）
pnpm test:watch        # vitest（watch）
pnpm test:cov
pnpm test:e2e          # vitest run --config ./vitest.config.e2e.ts（**连真实 MySQL**）
```

**e2e 会真写数据库**（`test/content.e2e-spec.ts` 连的是远程库，还需要真实 COS 对象），靠 `afterAll` 按登记的 id 列表清理；写用例时遵守「**先登记，后断言**」（`docs/s00-common.md` 10.1 有详细说明与 `track()` 写法）。`vitest.config.e2e.ts` 里 `fileParallelism: false` 且给注册/登录接口放宽了限流阈值。

⚠️ 测试账号由各 spec 用 `test/support/fixtures.ts` **运行期自建**（口令每轮随机），不依赖任何预置账号；跑 e2e 必须指向测试库并显式声明测试环境：

```bash
DOTENV_CONFIG_PATH=.env.test pnpm test:e2e   # .env.test 里含 ALLOW_TEST_DATA=1
```

**部署打包**：

- `pnpm build`：编译 + `postbuild`（`scripts/prepare-deploy-manifest.mjs`）在 `hg_server_dist/` 生成裁剪版 `package.json`（保留基础字段与 `dependencies`，`start` 直接是 `node main.js`；**没有** devDependencies 和 `postinstall: prisma generate`）并复制 `package-lock.json`。
- `pnpm pack:deploy`：在 build 基础上再装好生产 `node_modules/` 并复制 `.env`，得到「上传即用」的完整包，服务器不需要执行 `npm ci`。`.env` 优先级：`DEPLOY_ENV_FILE` > `.env.production` > `.env`；development / test 配置默认放行（`pack:deploy` 已带 `--allow-development-env`，只打印警告；直接跑脚本时会拒绝）。
- `hg_server_dist/` 里含真实密钥与依赖，已 gitignore，不要分享或压缩后外发；服务器上的运行用户必须能读 `.env`（以 www 上传/解压，或 `chown -R www:www hg_server_dist`）。
- ⚠️ `nest-cli.json` 开了 `deleteOutDir`：`pnpm start:dev` / `pnpm start` / 直接 `nest build` 都会清空 `hg_server_dist/`。打包上传直接跑 `pnpm pack:deploy`（它内部先 build），不要依赖 dist 的长期状态；**pack 失败时 dist 可能只剩编译产物，不要上传失败后的目录**。

### 数据库

```bash
pnpm db:generate       # 改完 schema 重新生成客户端（产物在 src/generated/prisma，已 gitignore）
pnpm db:deploy         # prisma migrate deploy —— 应用迁移
pnpm db:studio
pnpm seed              # tsx prisma/seed.ts，只灌参考数据（不创建任何账号）
pnpm bootstrap:super-admin  # 首次部署/空库创建超管（口令必须外部注入）
```

⚠️ **`pnpm db:migrate`（`prisma migrate dev`）在本项目用不了** —— 远程 MySQL 账号 `hongguo` 无全局 `CREATE` 权限，建不了影子库。改 schema 的流程（`docs/00-OVERVIEW.md` 第八节）是：

```bash
# 1. 生成迁移 SQL（时间戳自取）
npx prisma migrate diff --from-config-datasource \
  --to-schema prisma/schema.prisma --script \
  -o prisma/migrations/$(date +%Y%m%d%H%M%S)_<变更名>/migration.sql
# 2. 应用
npx prisma migrate deploy
# 3. 重新生成客户端
pnpm db:generate
```

必须用 `--from-config-datasource`，**不要用 `--from-migrations`**（同样需要影子库，会直接报错）。Prisma 7 不再自动加载 `.env`，`prisma7.config.ts` 里显式 `import "dotenv/config"`。

### 启动前置条件

`.env` 从 `.env.example` 复制（后者会提交入库，不得写真实密钥）。环境变量契约见 `docs/s00-common.md` 第十一节。

- `NODE_ENV` **必填**，只能是 `development` / `test` / `staging` / `production`，缺失或非法**拒绝启动**（`src/common/env.ts` 是全项目唯一的 `NODE_ENV` 读取点）。
- `DATABASE_URL`：MySQL 连接串，经 `@prisma/adapter-mariadb` 驱动接入。
- **COS 无本地降级模式**：生产环境 `assertProductionConfig()`（`src/bootstrap.ts`）断言 `COS_BUCKET` / `COS_REGION` / `COS_APP_ID` / `COS_SECRET_ID` / `COS_SECRET_KEY` / `PUBLIC_BASE_URL` 非空（判空口径是 `trim()`），配不齐进程起不来；非生产缺 COS 配置时上传模块全部接口返回 `10414`，没有"写到本地"的退路。
- `CDN_BASE` / `CDN_AUTH_KEY` **可选**：不配时切片地址自动改走 COS 预签名 URL（见 `src/common/play/slice-url.ts`）。`STS_SECRET_ID` / `STS_SECRET_KEY` 也可选，缺省回退到 `COS_SECRET_ID` / `COS_SECRET_KEY`。
- 三个密钥（`JWT_SECRET_C` / `JWT_SECRET_B` / `PLAYLIST_SECRET`）必须互不相同；只有 `development` 允许开发兜底密钥。
- `pnpm seed` **不再创建超管**；首次部署/空库执行
  `BOOTSTRAP_SUPER_ADMIN_PASSWORD=<强密码> pnpm bootstrap:super-admin --apply`，
  重置密码用 `scripts/restore-super-admin.ts`。

## 架构大图

### 双端物理隔离

`GLOBAL_PREFIX = 'api'`（`src/common/auth/request-end.ts`）。C 端 `/api/user/*` 在 `src/modules/user/`，B 端 `/api/admin/*` 在 `src/modules/admin/`，两端在目录上就分开。控制器只声明后半段（`@Controller('admin/content')` → `/api/admin/content/*`）。鉴权头是标准的 `Authorization: Bearer <token>`，两端用各自的密钥（`JWT_SECRET_C` / `JWT_SECRET_B`，payload 里带 `type: 'user' | 'admin'` 作为第二道防线）。

鉴权**不靠开发者记得加装饰器，靠路径前缀**：`UserAuthGuard` / `AdminAuthGuard` / `RolesGuard` 都在 `AppModule` 里以 `APP_GUARD` 全局注册，`UserAuthGuard` 只管非 `/api/admin` 的请求，`AdminAuthGuard` 与 `RolesGuard` 只管 `/api/admin`。改动 `request-end.ts` 前先读它上面那两段实测复现记录 —— `isAdminRequest` 必须取 `req.path`（不是 `originalUrl`，否则 absolute-form 请求行能绕过端判定）且**必须大小写不敏感**（`/api/Admin/*` 会被 Express 5 路由命中后台控制器）。

`configureApp()`（`src/bootstrap.ts`）**`main.ts` 与 e2e 都必须调用** —— 全局前缀正是守卫区分 C/B 端的依据，测试不设前缀就会"通过但线上行为不同"。BigInt 的 `toJSON` 补丁也在这个文件的模块作用域里（Prisma 的 BigInt 列直接 `JSON.stringify` 会抛 500）。

### 请求处理管线（`src/app.module.ts`，注册顺序即执行顺序）

管道 `ValidationPipe`（`whitelist: true` + `transform`，`exceptionFactory` 换成 `validationExceptionFactory`，把嵌套错误树递归拍平成 `data: { "device.pushToken": [...] }`） → 守卫 `ThrottlerGuard` → `UserAuthGuard` → `AdminAuthGuard` → `RolesGuard` → 拦截器 `ResponseInterceptor`（外层） → `OperationLogInterceptor`（内层，看到业务原始返回值） → 过滤器 `AllExceptionsFilter`。

装饰器语义（`src/common/decorators/`）：`@Public()` 完全跳过鉴权；`@OptionalAuth()` 仅 C 端，无 `Authorization` 头按匿名放行，**但头格式错误一律 `20003` 拒绝、绝不降级匿名**；`@CurrentUser()` / `@CurrentAdmin()`（两个不同装饰器）；`@RequireRole(...)` 多角色是 OR 语义。

两个鉴权守卫都**回查数据库**取状态（`omit: { passwordHash: true }`，注入实体类型同步排除该字段）—— `status` 与 `role` 以库里的为准，token 里的只用于展示，因此封禁/降级立即生效。

### 响应与错误契约

成功恒为 HTTP 200 + `{ code: 0, message: 'success', data }`（`ResponseInterceptor` 把 Nest 默认的 POST 201 也压成 200）；业务失败**也是 HTTP 200**、`code` 非 0（由 `BizException` 抛出）；框架级拒绝保留语义化状态码（参数校验 400 / 路由 404 / 限流 429），未捕获异常才是 500。`data` 为 `undefined` 时转 `null`，字段始终存在。

错误码在 `src/common/constants/error-code.ts`，**按模块分配 100 个码值的区间**（`10400-10499` 上传、`20000-20099` c01-auth…… `90000+` 系统级），新增模块要先在 `docs/00-OVERVIEW.md` 登记区间。`EC` 与 `ERROR_MESSAGE` 必须一一对应，`error-code.spec.ts` 有同步性断言。**跨模块不复用错误码**（即使语义相似），理由见码表里的注释。

### 数据层

Prisma 7 + `@prisma/adapter-mariadb`（`src/prisma/prisma.adapter.ts`，`PrismaService` 与 `seed.ts` 共用这个工厂）。客户端生成到 `src/generated/prisma`（gitignore）。数据模型见 `prisma/schema.prisma`（29 张表，文件头列了 5 条核心设计约定：C/B 账号分表、收藏是剧维度/点赞评论是集维度、单集定价存 `Drama` 上、VIP 观看不写 `EpisodeUnlock`、金额一律用分）。事务统一走 `this.$transaction()`。

### 上传与 HLS 契约（`src/modules/upload/`，与 `../hls_tool` 对接）

**服务端不做转码** —— 切片由同仓库的离线桌面工具 `hls_tool` 生成，创作者在浏览器里持 STS 临时凭证直传 COS，文件不流经服务端。服务端侧的约定：

- `init` 返回**带时间戳的版本化前缀** `hls/{dramaId}/{episodeId}/{stamp}/`（每次 `init` 都不同，否则 CDN 的 immutable 缓存会混播旧切片），并签发**限定前缀的只写**临时凭证（`StsService`，policy 只放行**调用方给的后缀白名单**：切片是 `{prefix}*.ts` 与 `{prefix}*index.m3u8`，图片场景是 `*.jpg`/`*.png`/`*.webp`；`suffixes` 必填，三条 condition 见 `docs/s01-upload.md` 6.2）。
- **密钥不上 COS**：AES-128 密钥存在数据库列 `drama_episode.hls_key`（`Bytes? @db.VarBinary(16)`），随 `complete` 的请求体提交；"是否加密"由该列是否为 null 派生，不另设布尔字段。
- **上传清单不得含密钥材料**：`*.key`（16 字节裸密钥）与 `*.manifest.json`（本地清单，不属于产物集；旧版工具里还带 `keyBase64`）都要排除。三层防线：① 凭证 policy 让 COS 直接 403，② 上传端过滤，③ `complete` 的 `ListObjects` 校验兜底（`10420`，**发现即删除对象再拒绝**）。注意「切片目录 ⊃ 上传清单」—— 本地切片目录里**本来就有** `<videoId>.key`（密钥存 DB 的唯一本机来源，上传端直读它交给 `complete`），服务端看不到它，`10420` 检查的是 COS 清单。
- m3u8 里的密钥 URI 必须是**字面量占位符** `URI="{KEY_URI}"`（大小写敏感、每个 m3u8 恰好一次），违反报 `10418`；带域名的绝对地址会被 `complete` 拒掉。另外 m3u8 必须满足：切片路径为纯文件名、有 `#EXT-X-PLAYLIST-TYPE:VOD`、结尾有 `#EXT-X-ENDLIST`。
- `complete` 的**判定依据是 m3u8 里有没有 `EXT-X-KEY`，不是请求体里有没有 `key`**，四种组合分别报 `10416` / `10417`（DTO 里 `keyBase64` / `ivHex` 都是 `@IsOptional()`，就是为了让这些输入走到 Service 判而不是被管道拦成通用的 `10001`）。
- 能否传片的判据是集的 `auditStatus`（`DRAFT` / `REJECTED` 才可传），**不是 `shelfStatus`** —— 用 `shelfStatus` 判会开出绕过审核的路径（`10409` 已因此删除，不要补回来）。
- 时长由服务端解析 m3u8 的 `#EXTINF` 累加得出，不需要 ffmpeg/ffprobe。

### 播放链路（`src/common/play/`）

COS 是私有桶，m3u8 里的切片行是相对路径、不带签名，**必须服务端改写后下发**（服务端只代理几 KB 的播放列表，不碰视频流）。`rewrite-playlist.ts` 的 `rewritePlaylist` 是**纯函数、依赖全部参数化**（`signUrl` / `keyUri` 由调用方传），b04 审核预览与 c05 播放各传各的端点 —— 不要把模块常量或 CDN 配置读进依赖里。切片签名两条路按配置自动选（CDN TypeD / COS 预签名），见 `slice-url.ts`。

### 操作日志

`@LogAction({ action, targetType?, targetIdParam? })` 显式标注，`OperationLogInterceptor` **只记录带该装饰器的接口**（不做自动推断）。三条硬约束：写日志不阻塞响应（失败只吞掉）、必须脱敏（password / tmpSecretKey / sessionToken 等）、**变更前后对比由 Service 自己写**（拦截器只有请求体）。高危操作清单见 `docs/s00-common.md` 6.4。

### 非 JSON 响应

`ResponseInterceptor` 只放行 `StreamableFile`。返回播放列表 / 密钥 / 文件流的接口必须返回 `StreamableFile`，否则会被包成 `{code:0,data:"#EXTM3U..."}` → 播放器收到 JSON 立刻失败。已有的例子是 b04 审核预览的 `GET /api/admin/audit/playlist/:id` 与 `/key/:id`：它们标 `@Public()`（hls.js 不带 `Authorization` 头，鉴权由 query 里的短期 token 承担）、**不能同时标 `@RequireRole`**（`@Public()` 的路由没有 admin 身份，`RolesGuard` 会抛 `20003`）。

### 测试与代码风格约定

测试框架是 **vitest 不是 jest**：显式 `import { describe, expect, it } from 'vitest'`（虽然 `globals: true` 开着，既有 spec 一律显式 import，别混用），**相对导入要带 `.js` 后缀**（ESM，即使源文件是 `.ts`）。`tsconfig.json` 是 `module/moduleResolution: nodenext` + `strict`，源码里所有相对导入都带 `.js`。

### 当前实现范围

已落地：`common/`、`prisma/`、`upload`（s01）、
**C 端 `user/auth`（c01）、`user/account`（c02）、`user/content`（c03）、`user/feed`（c04）、
`user/play`（c05）、`user/interaction`（c06）、`user/trade`（c07）、`user/search`（c08）、
`user/app`（官网 Android 直链，`GET /api/user/app/android` `@Public`）**、
**B 端 `admin/auth`（b01）、`admin/account`（b02）、`admin/content`（b03）、`admin/audit`（b04）、
`admin/trade`（b06）、`admin/interaction`（b07）、`admin/income`（b09，只读创作者收入）、
`admin/user`（b05，**阶段一 7 条路由已交付**：列表/详情/封禁解封/重置密码/订单/解锁/流水）、
`admin/system`（b08，**7 条路由**：配置列表/改配置、日志查询、看板概览/趋势/Top、计数重算）**
—— 全部已在 `src/app.module.ts` 注册。

> ⚠️ `b08` 的**热搜词维护已移出 MVP**（2026-10-13 产品裁定）：没有
> `/hot-words` 路由，`search_hot_word` 只由 `pnpm seed` 播种；
> 错误码 `21504` 与权限串 `hotword:write` 保留定义但暂无消费方。
>
> ⚠️ **资金视角 `stats:revenue` 仅超管**（同一天裁定「`ADMIN` 不看资金聚合」）：
> `b06 /trade/stats` 改**逐方法** `@RequireRole(SUPER_ADMIN)`、
> `b09 /income/*` 类级踢掉 ADMIN、`b08` 看板资金字段为 `null` 且收入趋势/Top → `20102`。
> **三处必须同时成立**（消费方清单在 `permissions.ts` 的 `STATS_REVENUE`）；
> 边界是「**挡聚合、不挡明细**」—— 订单三条仍 `ADMIN+`（客诉要逐单核）。
> 前端 `CAP.tradeStats` / `CAP.incomeAll` 与两个路由的 `roles` 已同步。

**尚未实现**：`docs/00-OVERVIEW.md` 第六节施工顺序表里的模块已全部落地
（`b05` 只剩阶段 2 的补偿两条）。在 `docs/` 里读到不等于已实现，
动手前先对照 `src/modules/` 的实际目录。

> ⚠️ `b05` 的**补偿两条**（`PUT /users/:id/coin`、`/vip`）**尚未实现**（阶段 2）——
> 错误码 `21201/21203/21204/21205` 已定义但暂无消费方。见 `docs/b05-user.md` 开头的实现状态。

> 2026-10-12 更新：C 端八个模块全齐；B 端补到 b09（`b06`/`b07` 于 2026-10-09 交付、
> `b09` 于 2026-10-12 交付）。若又与 `src/modules/` 的实际目录不一致，**以实际目录为准**。
>
> 2026-10-13 更新：`b05` 阶段一交付（`admin/user`）。
