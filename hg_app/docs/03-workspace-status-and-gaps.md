# 工作区现状与缺口盘点（hg_server / hg_admin / hls_tool / hg_app）

> 用途：App 动手前的**地面实况**。哪些已经能跑、哪些只有纸面设计、哪些根本不存在。
> 数据来自逐文件读取 + **连接远程库与 COS 的实测**（2026-10-05）。
> 配套：[01-产品与页面拆分](01-app-product-and-pages.md)、[02-接口契约要点](02-app-api-contract-notes.md)。
>
> ⚠️ 本文不记录任何明文密码（仓库内不留凭据），账号可用性见「二·3 账号凭据」。

---

## 一、四方速览

| 仓库 | 技术 | 完成度 | 一句话 |
|---|---|---|---|
| `hg_server` | NestJS 12 + Prisma 7 + MySQL(远程) | **已实现 61 个接口**（B 端 56 + C 端 5）；**11 个模块零代码** | 设计 10523 行，实现落后于设计 |
| `hg_admin` | Vue3 + Vite 7 + Element Plus | **4 个业务模块 12 个页面**全部接真实后端 | 模板 demo 已归档不注册 |
| `hls_tool` | Flutter 桌面（macOS/Win） | **已完成** | 只产切片+清单，不上传 |
| `hg_app` | Flutter 3.38 / Dart 3.10 | **B0 骨架已落地（`f888266`，2026-10-05）** | core 分层 + 4 Tab 主壳 + 启动/登录/注册/设置；其余页面仍占位 |

### 远程环境实测（只读查询）

```
剧 1 部（APPROVED + ONLINE）· 集 1 个（READY、加密、9 切片）· 分类 10 · 标签 3
C 端用户 0 · B 端账号 6 · 解锁 0 · VIP 订单 0 · 运营位 0 · 屏蔽词 8 · 热搜词 5
VIP 套餐 1（月卡 10000 分/30 天） · 金币档位 1（600 金币 = 6000 分）
```

**唯一的内容样本**：

| 字段 | 值 |
|---|---|
| 剧 | `id=4485`「你好少年」· APPROVED + ONLINE · **`episodePriceCoin=38`** · `freeEpisodeCount=1` · `publishedAt=2026-10-03` · creator=`creator123` · categoryId=2 |
| 集 | `id=7279` · epNo=1 · APPROVED + ONLINE + **READY** · **`isFree=true`** · 9 个切片 · 49680ms · **`hlsKey` 非空（已加密）** |
| 对象 | `hls/4485/7279/1790993177593-4bd87a/index.m3u8`，COS 实读 491 字节；前缀下 10 个对象共 16.7 MB |

→ App 联调可用**这 1 部剧 1 集免费集**验证完整播放链路；列表/榜单/搜索/付费的**真实感测试需要先造数据**。

---

## 二、hg_server 现状

### 1. 已实现的 61 个接口

| 分组 | 数量 | 控制器 |
|---|---|---|
| c01-auth（C） | 4 | `modules/user/auth/auth.controller.ts` |
| s01-upload（C 部分） | 1 | `modules/upload/user-upload.controller.ts`（`POST /api/user/upload/sts`） |
| b01-auth | 4 | `modules/admin/auth/admin-auth.controller.ts` |
| b02-account | 11 | `modules/admin/account/admin-account.controller.ts` |
| b03-content（剧/集） | 17 | `modules/admin/content/admin-content.controller.ts` |
| b03（分类/标签） | 8 | `.../admin-taxonomy.controller.ts` |
| b03（运营位） | 4 | `.../admin-banner.controller.ts` |
| b04-audit | 7 | `modules/admin/audit/admin-audit.controller.ts`（含 2 个 `@Public` playlist/key） |
| s01-upload（B 部分） | 5 | `modules/upload/admin-upload.controller.ts` |

**零代码的 11 个模块**：`c02` `c03` `c04` `c05` `c06` `c07` `c08` `b05` `b06` `b07` `b08`
（错误码区间都已登记，只是没有控制器/服务）。

另有一些**文档提过但代码里根本没有**的散点接口：`GET /api/user/config`、`PUT /api/admin/system/hot-words/reorder`、
`POST /api/admin/system/stats/rebuild-counts`、`POST /api/user/trade/pay-callback/wechat` —— App 不要按存在来设计。

### 2. 数据模型（29 张表）

- 账号：`user` / `admin_user`（**零外键互通，物理分表**）/ `admin_operation_log` / `user_device`
- 内容：`category` · `drama` · `drama_episode` · `drama_audit_log` · `tag` · `drama_tag`
- 互动：`user_favorite`（剧维度）· `user_like`（集维度）· `comment`（集维度，自引用 `parentId`）·
  `comment_like` · `report`（**多态 targetType/targetId，无外键**）· `sensitive_word`
- 交易：`vip_plan` · `vip_order` · `coin_plan` · `coin_order` · `coin_account`（**主键就是 userId**）·
  `coin_ledger`（只增不改）· `episode_unlock`
- 行为：`play_history`（**每剧一条**，`UNIQUE(userId,dramaId)`）· `search_history` · `search_hot_word`
- 平台：`sys_config`（主键是 `key` 字符串）· `banner` · `feedback`

关键口径：`drama.episodePriceCoin` 整剧统一、**NOT NULL 无默认**（建剧必须给）· `drama.freeEpisodeCount` 默认 2 ·
`drama_episode.hls_key` 是 `VarBinary(16)`，**「是否加密」由它是否为空派生**（无布尔字段）·
`drama_episode.approvedAt` 只写一次、只用于「删除」保护 · **金额一律 `Int` 存分** · 金币是 `Int`。

**全库没有软删除字段**（无 `deletedAt`），软删全部靠状态枚举；35 个外键里除 4 处 `SET NULL`
（剧分类、审核日志的集、评论父级、举报处理人）**其余全部 RESTRICT，无 CASCADE**。
时间戳**全部是 `DateTime`（DATETIME(3)）**，唯一的 `BigInt` 列是 `drama_episode.video_size`（已打 `toJSON` 补丁转 Number）。

### 3. 账号凭据（实测 bcrypt 比对）

| 账号 | 角色 | 状态 | 可用性 |
|---|---|---|---|
| `creator123` | CREATOR | ACTIVE | ✅ 可建剧/传片/提交审核/看自己作品（密码在团队内部记录中） |
| `admin123` | ADMIN | ACTIVE | ✅ 可登录、可审核；**无内容生产与上传权**（设计如此） |
| `test123` | CREATOR | ACTIVE | ⚠️ **密码未知**（不在 seed、常见字典不匹配） |
| `ligun123` | SUPER_ADMIN | ACTIVE | ❌ **seed 里的密码已失效**（`passwordChangedAt=2026-10-02`） |
| C 端 | — | — | **seed 不造 C 端账号 → 只能自助注册** |

> ⚠️ **超管专属能力（上下架、账号管理、recompute、改免费集数）当前没有可用凭据**
> —— 需要重置密码或直接改库。这是 App 之外的一个待办。

### 4. seed 内容（`pnpm seed`，幂等）

- `sys_config` 8 条：`platform_name` 黄瓜短剧 · `default_free_episode_count=2` · `default_episode_price_coin=8` ·
  `default_vip_discount=0` · `coin_per_yuan=10` · `register_enabled=true` · `comment_enabled=true` ·
  `comment_max_length=1000`
- 分类 10 个：都市/逆袭/甜宠/战神/古装/悬疑/重生/萌宝/神豪/年代
- 套餐：VIP 月卡 10000 分/30 天 · 金币 600 金币 = 6000 分
- 屏蔽词 8 个（level=`BLOCK`）· 热搜词 5 个
- 超管 `ligun123`（**仅当不存在时创建**，存在则完全不改）
- **不造**：C 端用户、剧、集、标签、运营位、订单

### 5. 实现细节里对 App 有意义的几条

- **双守卫按路径前缀分流**：`isAdminRequest()` 取 `req.path` 且大小写不敏感；`@OptionalAuth()` 的头格式非法
  **一律 `20003` 拒绝、绝不降级匿名**（这就是 App 必须统一处理 `20003` 的根因）。
- **响应与异常**：`StreamableFile` 原样放行（播放列表/密钥靠它）；HTTP 场景强制 200；
  参数校验 400 → `10001` 且 `data` 是**扁平字段级明细**（如 `{"device.pushToken":[...]}`）；
  429 → `20006`；404/405 → `10002`；未捕获 → 500 + `90001`。
- **分页实况**：`{list,total,page,pageSize}`（**没有 totalPages**）；`page/pageSize` 越界是**夹取**
  （响应回显夹取后的值）；游标型 `{list,nextCursor,hasMore}`，游标是 base64url 不透明串。
  **目前所有已实现列表接口都是页码型**（游标型等 c04/c05/c06 落地）。
- **限流实测阈值**：全局 300 次/60 秒 · 注册 5/小时/IP · C 端登录 10/分 · 续签 20/分 · B 端登录 10/分 ·
  搜索 30/分（未实现）。`ThrottlerGuard` 排在鉴权守卫**之前**。
- **操作日志**：只记带 `@LogAction` 的 admin 接口，成功失败都记，写失败只打日志**绝不影响响应**；
  脱敏有精确名单 + 正则双保险。

### 6. 环境与联调前置

`.env` 已齐全（15 个键）：`NODE_ENV=development` · `PORT=3200` · `PUBLIC_BASE_URL=http://localhost:3200` ·
远程 `DATABASE_URL`（腾讯云 `124.222.125.31:3306/hongguo`）· 三个密钥 · COS 五键
（`COS_BUCKET=hongguo-1253701301`、`ap-shanghai`，**实测连通**）· `CDN_BASE` **为空** → 切片走 **COS 预签名**，
本地开发不需要 CDN。

- 生产环境缺任何 COS 键会拒绝启动；非生产缺 COS 配置时上传类接口全 `10414`，**没有本地降级**
  （`.env` 里「留空则写 ./storage/」的注释是**过期的**）。
- 服务当前**没有在运行**（`:3200` 无监听），联调前要 `npm run start:dev`。
- **注册限流 5 次/小时/IP 是联调最直接的阻碍** → 本地临时设 `THROTTLE_REGISTER_LIMIT=10000`。
- 迁移方式特殊：远程库账号无 `CREATE` 权限，`prisma migrate dev` 不可用，要
  `migrate diff --from-config-datasource` + `migrate deploy`。

---

## 三、hg_admin 现状

### 1. 真实业务：4 个模块 12 个页面（全部接真实后端）

| 模块 | 路由 | 页面 |
|---|---|---|
| 账号管理（`b02`） | `/account/creators`、`/account/admins` | 创作者管理（含统计）、管理员管理 |
| 内容管理（`b03`） | `/content/dramas`、`/content/dramas/:id/episodes` | 剧库、剧集管理（切片上传、重排、增量送审） |
| 审核中心（`b04`） | `/audit/queue`、`/audit/logs`、`/audit/recompute`、`/audit/dramas/:id` | 待审队列、审核记录、重算（超管）、审核详情（逐集预览播放） |
| 运营配置（`b03`） | `/operation/categories`、`/operation/tags`、`/operation/banners` | 分类、标签、运营位 |
| 杂项 | `/login`、`/welcome`、`/account-settings` | 登录（真实）· 首页（**纯静态模板**）· 账户设置（半成品） |

其余 21 个模板 demo 模块已归档到 `src/router/demo/`，**不在路由里**（靠目录边界保证）。

### 2. 仍在吃 mock / 静态数据的活页面

- 账户设置 → 安全日志：`GET /mine-logs`（本地 mock）
- 账户设置 → 修改头像：打到**第三方** `run.mocky.io`
- 账户设置 → 账户管理 / 偏好设置：**纯静态**
- `/welcome` 首页看板：写死的模板指标（「需求人数/提问数/满意度」）

### 3. 对 App 影响最大的两条缺口

1. **`b05–b08` 在后台零暴露**：C 端用户管理、订单、评论举报、系统配置**都没有后台页面**。
   → App 产生的**订单、评论、举报数据短期内无法运营**（看不了、处理不了）。
2. **内容样本只有 1 部剧 1 集** → 做不了列表/榜单/搜索的真实感测试。

### 4. 可复用的现成资产（App 设计应直接对齐）

- **状态枚举中文文案**（`src/views/content/_shared/dict.ts`）：`DRAFT`草稿 / `PENDING`待审核 /
  `APPROVED`已通过 / `REJECTED`已驳回；`ONLINE`已上架 / `OFFLINE`已下架；`ONGOING`连载中 /
  `FINISHED`已完结；`READY`已就绪 / `INVALID`文件异常 → **App 沿用同一套口径，不要另起一套词**。
- **角色分工**：`SUPER_ADMIN` / `ADMIN` / `CREATOR`；`content` 与 `audit` 菜单权限**正好互补**。
- **上传三条硬约束**（App 侧只有反馈图用到）：只用 `putObject`（分片会 403）、不传 ACL/Grant、
  **必须过滤 `.key` 与 `.manifest.json`**。
- **播放器鉴权模型**（与全站相反）：播放列表与密钥是 `@Public()`、**不能加 `Authorization`**
  → App 播放器沿用同一心智（凭证走 query token），只是 App 侧凭证 2 小时、审核预览 5 分钟。

---

## 四、hls_tool 现状（已完成）

- macOS/Windows 桌面应用，**无 web 目标、不可交叉编译**；产物是
  `<父目录>/<视频名>/`（`index.m3u8` + `seg_*.ts` + `<videoId>.key`）+ 兄弟 `<视频名>.manifest.json`。
- keyinfo 首行是字面量 `{KEY_URI}`（由服务端替换为真实地址）；密钥落在**切片目录内**；
  `manifest.json` 已**不含密钥材料**；上传端必须过滤 `*.key` 与 `*.manifest.json`。
- 对 App 无直接影响（App 只消费已上线切片），但解释了「为什么密钥请求要绑用户 token」。

---

## 五、hg_app 现状（⚠️ 本节已被 B0 落地取代）

> ⚠️ **本节写于 `f888266`（B0 骨架落地）之前约 11 秒，已过期。**
> 现状请以 [`hg_app/CLAUDE.md`](../CLAUDE.md) §架构 为准。以下保留原文仅作历史对照：
>
> - ~~`lib/main.dart` 是计数器 demo~~ → 现为 GetX + Dio/Retrofit 装配入口；
>   ~~一个 `init` commit~~ → 现有 6 个 commit（`d681aaf`→`f888266`）；无 remote 仍属实。
> - ~~**没有**状态管理 / 路由 / 网络层 / 本地化 / baseUrl 常量 —— **全部未选型**~~
>   → **已选型并落地（D9）**：`get` / `dio` / `retrofit` / `json_annotation` / `shared_preferences` 均已在
>   `pubspec.yaml`；`lib/core/{network,router,session,di,theme,storage,constants,widgets}` 齐备。
>   ~~仅「**assets 未声明**」与「**主 manifest 无 `INTERNET` 权限**」仍属实~~
>   → 「**assets 未声明**」仍属实（`pubspec.yaml:56` 有意不声明，启动页走「纯色底 + 品牌名」，仓库无 `assets/`）；
>   「**主 manifest 无 `INTERNET` 权限**」**已于 2026-10-12 修复**（`39b0caa`）：`android/app/src/main/AndroidManifest.xml`
>   补上 `<uses-permission android:name="android.permission.INTERNET"/>`。原缺陷是 `INTERNET` 只写在
>   `src/debug/` 与 `src/profile/` 两份 manifest 里，而 release 源集**不含**这两份 —— 所以 debug 联网正常、
>   release 包必然连不上网（应用 UID 不在 `inet` 组，建 socket 即 `EACCES`/errno 13）。
> - ~~目标平台：android / ios / **web**~~ → **D10 已定：只做 iOS / Android，不做 web**
>   （`lib/core/constants/app_config.dart` 直接用 `dart:io` 的 `Platform`，web 编译不过；`.metadata` 的 web 条目是残留）。
> - 包名仍是占位值（Android `com.example.hg_app`、iOS `com.example.hgApp`）；**显示名**同样是占位
>   （`android:label="hg_app"`、`CFBundleDisplayName="Hg App"`）；Android release **仍用 debug 签名**。
> - 语言下限 `Dart ^3.10.9` 是真实约束。

---

## 六、今天能联调什么（实测结论）

**能立刻打通的只有 5 个 C 端接口**：

| 接口 | 说明 |
|---|---|
| `POST /api/user/auth/register` | `register_enabled=true` 已确认；返回 `{token, user{id,username,nickname,avatar,isVip,vipExpireAt,inviteCode}}` |
| `POST /api/user/auth/login` | 可带嵌套 `device` 上报，上报失败不阻断登录 |
| `POST /api/user/auth/refresh` | 20/分；含 7 天宽限 + **30 天绝对上限** |
| `POST /api/user/auth/logout` | 空实现，返回 `{ok:true}` |
| `POST /api/user/upload/sts` | `scene=feedback_image`，jpg/png/webp ≤5MB，返回 `prefix=feedback/{userId}/` |

**打不通**：剧列表/详情/榜单/推荐流（c03/c04）、播放链路（c05：`canPlay()` 纯函数已写但**无消费方**）、
收藏点赞评论举报（c06）、交易与解锁（c07）、搜索（c08）、个人资料与反馈本体（c02）
—— 全是 **404 + `10002`**。

> 讽刺的一点：**反馈配图能上传成功，但反馈本体没有接口可提交**（`feedback` 表无写入点）。

**后台侧可以真跑**（b01–b04 + s01 已闭环）：用 `creator123` 建剧/传片/送审、用 `admin123` 审核；
唯一那集 `READY + 加密 + COS 对象齐全`，审核预览链路可完整验证。**但超管凭据失效**，
上下架/账号管理/recompute 暂时做不了。

---

## 七、对 App 的阻塞项与建议补齐顺序

| # | 缺口 | 阻塞什么 | 建议 |
|---|---|---|---|
| 1 | **c02/c03/c05/c07 未实现**（C 端 48 个接口只落地 5 个） | 一切真实联调 | 按依赖补：c03 → c05 → c07 → c02 → c06 → c08 |
| 2 | **c05 缺 `20804–20807` 错误码** | 播放页错误文案 | 后端小改动，建议先行 |
| 3 | **超管凭据失效** | 上下架、账号管理、recompute、改免费集数 | 重置超管密码（或直接改库） |
| 4 | **C 端无 banner 接口** | 首页轮播 / 开屏运营图 | 产品决定：加接口（表与后台页面已就绪）或砍掉 |
| 5 | **`rankings`/`tags`/`categories`/`orders`/`coin-ledger` 字段未定义** | App 无法定数据模型 | 后端补契约，再写客户端模型 |
| 6 | **无批量解锁接口** | 追剧式批量解锁 | **已决策（D7）：不做批量接口**，把批量语义交给 VIP（付费墙主推会员） |
| 7 | **内容样本仅 1 剧 1 集；C 端用户 0** | 列表/榜单/搜索/付费体验验证 | 造测试数据（admin + hls_tool，或脚本灌库） |
| 8 | **b05–b08 后台零页面** | App 数据无法运营 | 至少补订单与评论举报页面 |
| 9 | ~~`hg_app` 技术栈未选型~~ | —— | ✅ **已完成**：D9 选型 + B0 落地（见 [05](05-app-tech-decisions.md)）；剩余工作见 [09](09-agent-team-plan.md) 的 B1–B4 |
| 10 | 注册限流 5/小时/IP | 联调时反复注册 | 本地设 `THROTTLE_REGISTER_LIMIT=10000` |

---

## 八、代码与文档不一致处（避免被误导）

- `admin-content.controller.ts` 类注释仍写「分类/标签/运营位尚未实现」—— **过期注释，实际已实现**。
- `.env` 注释写「COS 留空则进入本地降级模式，文件写 ./storage/」—— **代码没有本地降级**。
- `schema.prisma` 注释举例审计 action 是 `AUDIT_APPROVE/REJECT/UPDATE_PRICE`，**实际写的是**
  `AUDIT_REVIEW`、`FREE_EPISODES`、`DRAMA_ONLINE/OFFLINE`、`SORT_DRAMA`、`FINISH_DRAMA`。
- `b04 recompute` 的 controller 注释写 `allowPublish: false`，**实际传 `true`** ——
  会把剧直接推上线并**永久锁死定价**，后台页面文案已如实提醒。
- `MediaStatus.UPLOADING`、`SensitiveWordService`、`canPlay()`、若干权限串已实现但**暂无消费方**
  （等 c02–c08 / b05–b08 落地）。
