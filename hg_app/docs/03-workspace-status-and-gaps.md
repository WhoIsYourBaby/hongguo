# 工作区现状与缺口盘点（hg_server / hg_admin / hls_tool / hg_app）

> 用途：**地面实况**。哪些已经能跑、哪些只有纸面设计、哪些根本不存在。
> 数据来自逐文件读取 + **连接远程库的只读实测**。
>
> | 版本 | 日期 | 复核范围 |
> |---|---|---|
> | 初版 | 2026-10-05 | B0 骨架落地前夜；C 端只落地 5 个接口 |
> | **本版** | **2026-10-14** | 全量复核：三个仓 HEAD 逐文件读取 + 远程库只读 COUNT/SELECT |
>
> ⚠️ **本文的每个数字都来自本轮实测**，不是从别处转抄。逐账号的密码可用性**不再断言**
> （见 §二·4）。本文不记录任何明文密码，也不记录用户身份信息。
> 配套：[01-产品与页面拆分](01-app-product-and-pages.md)、[02-接口契约要点](02-app-api-contract-notes.md)。

---

## 一、四方速览

| 仓库 | 技术 | 完成度 | 一句话 |
|---|---|---|---|
| `hg_server` | NestJS 12 + Prisma 7 + MySQL(远程) | **141 个接口全部落地**（B 端 93 + C 端 48），22 个 controller 全部注册；单测 70 文件 **1572 例**（实跑 `pnpm test` 全绿）；e2e 18 个文件 | 设计与实现**已对齐**，无零代码模块 |
| `hg_admin` | Vue3 + Vite 7 + Element Plus | **8 个业务模块 23 个页面**（菜单可见 20）；12 个 api 文件走真实后端，仅 4 个仍是裸路径 | 业务页面全量接真后端 |
| `hls_tool` | Flutter 桌面（macOS/Win） | **已完成且冻结**（2026-10-05 起 0 提交） | 只产切片+清单，不上传 |
| `hg_app` | Flutter 3.38 / Dart 3.10 | **B0–B4 全部落地**；`lib/modules/` 13 个模块 / 20 个页面 / 15 条路由；41 个测试文件；`flutter analyze` 0 issue | 已接 C 端全部 8 个模块，无占位页 |

### 远程环境实测（2026-10-14，只读）

```
剧 21 部（全部 APPROVED + ONLINE）· 集 46 个（全部 READY，其中仅 2 个加密）
  每剧 1–3 集 · 定价 38–68 金币 · freeEpisodeCount 全为 1 · vipDiscount 全为 0
分类 10 · 标签 3（关联 2）· C 端用户 10 · B 端账号 13 · 运营位 0 · 屏蔽词 11 · 热搜词 5
解锁 3（全 COIN）· 金币流水 4（RECHARGE 2 / UNLOCK 2）· 金币账户 10
VIP 订单 2 · 金币订单 2（**全部 PAID**）· 评论 2 · 举报 6 · 收藏 1 · 点赞 1
观看记录 21 · 搜索历史 1 · 反馈 0 · 剧审核日志 66 · 后台操作日志 825
VIP 套餐 1（会员月卡 10000 分/30 天）· 金币档位 1（600 金币 = 6000 分，无赠送）
```

**唯一那个手写样本仍在**：`drama.id=4485` 与 `drama_episode.id=7279`（那集 `READY + 加密` 的免费首集）
依然存在；其余 20 部剧是 2026-10-08 由创作者账号批量造的测试数据（`episodePriceCoin` 38/48/68，
含「战神归来」「迷雾追凶」等）。

> **与上一版最大的差别**：上一版是「1 部剧 1 集 + C 端 0 用户」，现在是「21 部剧 46 集 + 10 个 C 端用户
> + 4 笔已支付订单」—— **列表 / 榜单 / 搜索 / 付费链路都有真数据可跑了**，不再需要先造数据。

⚠️ **一处线上与 seed 的偏离**：`sys_config.default_episode_price_coin` 线上是 **18**，
而 `prisma/seed.ts` 写的是 **8** —— 说明有人从后台配置页改过它（seed 只在 key 不存在时插入，不会覆盖）。
其余 7 条与 seed 一致。

---

## 二、hg_server 现状

### 1. 已实现的 141 个接口

22 个 controller 全部在 `app.module.ts` 注册，**没有被注释掉的路由**，也没有重复的 METHOD+PATH。

**B 端 `/api/admin/*` —— 93 条**

| 分组 | 数量 | 控制器 |
|---|---|---|
| b02-account | 11 | `modules/admin/account/admin-account.controller.ts` |
| b04-audit | 8 | `modules/admin/audit/admin-audit.controller.ts`（含 2 个 `@Public` playlist/key） |
| b01-auth | 4 | `modules/admin/auth/admin-auth.controller.ts` |
| b03-content（剧/集） | 17 | `modules/admin/content/admin-content.controller.ts` |
| b03（分类/标签） | 8 | `.../admin-taxonomy.controller.ts` |
| b03（运营位） | 4 | `.../admin-banner.controller.ts` |
| b09-income | 2 | `modules/admin/income/admin-income.controller.ts` |
| b07-interaction | 8 | `modules/admin/interaction/admin-interaction.controller.ts` |
| b08-system | 9 | `modules/admin/system/admin-system.controller.ts`（含 2 条对象存储诊断） |
| b06-trade（订单） | 4 | `modules/admin/trade/admin-trade-order.controller.ts` |
| b06-trade（套餐） | 7 | `.../admin-trade-plan.controller.ts` |
| b05-user | 7 | `modules/admin/user/admin-user.controller.ts` |
| s01-upload（B 部分） | 4 | `modules/upload/admin-upload.controller.ts` |

**C 端 `/api/user/*` —— 48 条**

| 分组 | 数量 | 控制器 |
|---|---|---|
| c01-auth | 4 | `modules/user/auth/auth.controller.ts` |
| c02-account | 5 | `modules/user/account/account.controller.ts` |
| c03-content | 5 | `modules/user/content/content.controller.ts` |
| c04-feed | 1 | `modules/user/feed/feed.controller.ts` |
| c06-interaction | 12 | `modules/user/interaction/interaction.controller.ts` |
| c05-play | 7 | `modules/user/play/play.controller.ts` |
| c08-search | 4 | `modules/user/search/search.controller.ts` |
| c07-trade | 9 | `modules/user/trade/trade.controller.ts` |
| s01-upload（C 部分） | 1 | `modules/upload/user-upload.controller.ts` |

**仍然不存在的散点接口**（文档提过、代码里没有）：`GET /api/user/config`、
`PUT /api/admin/system/hot-words/reorder`、`POST /api/user/trade/pay-callback/wechat`（真支付的预留位）。
~~`POST /api/admin/system/stats/rebuild-counts`~~ **已实现**（b08）。

### 2. 存储层：已从「只有 COS」变成**双 driver**（2026-10-05 后新增）

`src/common/storage/` 是整块新增的（10 个源文件 + 9 个 spec，155 条单测）。

| driver | 数据面 | 浏览器直传方式 |
|---|---|---|
| `tencent-cos`（**默认**） | `tencent-cos.driver.ts` | **STS 临时凭证**（`GetFederationToken` + 限定前缀的 COS policy） |
| `aws-s3` | `aws-s3.driver.ts` | **预签名 POST**：返回 `{url, fields}`，**不签发任何临时凭证** |

- 驱动由 `STORAGE_DRIVER` 选（`storage-profile.ts` 是唯一判定点）：未设 → `tencent-cos`；
  **非法值在生产直接拒绝启动**（`bootstrap.ts`）。分派在 `CosService` 构造时完成、**进程内不变**。
- 上传 VO 同时带 `credentials` / `post` 两个槽、**恰好一个非空**，并下发 `driver` 供客户端选 SDK。
- ⚠️ **S3 侧丢掉了后缀白名单**：POST policy 表达不了「后缀必须是 `.ts` / `index.m3u8`」，
  所以「`.key` 写不进桶」这层防护在 S3 侧**明确放弃**，只剩 `complete` 的 ListObjects 兜底
  （`10420`，发现即删）与 hls_tool 侧过滤。**COS 部署不受影响。**
- ⚠️ `AWS_STS_ROLE_ARN` 与 `@aws-sdk/client-sts` **已整条删除**（旧版走的 `AssumeRole`）——别再照旧文档配它。
- 新增后台诊断接口 2 条：`GET /api/admin/system/storage`（只读配置，**不回显密钥**，只给 ID 末 4 位指纹）
  与 `POST /api/admin/system/storage/check`（四步探针 `put→head→get→delete`）。

> 环境变量契约落在 `src/common/storage/storage-profile.ts` 的 `DRIVER_VARS` 与 `src/bootstrap.ts`，
> ⚠️ **不在 `src/common/env.ts`**（那个文件只管 `NODE_ENV`）—— 旧文档若写「见 env.ts」是找错文件。

### 3. 数据模型（29 张表，未变）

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

迁移共 **8 个**；远程库账号无 `CREATE` 权限，`prisma migrate dev` 用不了，要
`migrate diff --from-config-datasource` + `migrate deploy`。

### 4. 账号凭据（⚠️ 本节口径已改）

上一版逐账号断言过「哪个密码可用、哪个已失效」。**本版不再做这种断言** —— 那需要逐个实登，
本轮没有做，转抄旧结论只会把过时信息当成事实。

**能确证的（来自 `prisma/seed.ts` 与库内聚合计数）：**

- seed 只在 `superadmin` **不存在时**创建它（`SUPER_ADMIN`），存在则**完全不改任何字段**（保护改过的密码）。
- seed 会把遗留账号 `admin` / `ligun123` 置为 `DISABLED`（**不删除** —— 三张引用表是 RESTRICT）。
- 库里现有 **13 个 B 端账号**：`SUPER_ADMIN` 启用 1 / 停用 4，`ADMIN` 启用 2 / 停用 2，
  `CREATOR` 启用 3 / 停用 1。**改过密码的只有 2 个**。
- **seed 不造 C 端账号**（C 端只能自助注册）—— 库里现有 10 个 C 端用户。

**上一版那条待办仍然成立**：超管专属能力（上下架、账号管理、recompute、改免费集数）
在上架前需要确认有可用凭据 —— 确认方式是自己实登一次，别信本文。

### 5. seed 内容（`pnpm seed`，幂等）

- `sys_config` 8 条：`platform_name` 黄瓜短剧 · `default_free_episode_count=2` ·
  `default_episode_price_coin=8` · `default_vip_discount=0` · `coin_per_yuan=10` ·
  `register_enabled=true` · `comment_enabled=true` · `comment_max_length=1000`
- 分类 10 个：都市/逆袭/甜宠/战神/古装/悬疑/重生/萌宝/神豪/年代
- 套餐：VIP 月卡 10000 分/30 天 · 金币 600 金币 = 6000 分（`bonusCoin=0`）
- 屏蔽词 8 个（level=`BLOCK`）· 热搜词 5 个
- 超管 `superadmin`（**仅当不存在时创建**）
- **不造**：C 端用户、剧、集、标签、运营位、订单
- ⚠️ 线上 `default_episode_price_coin` 已被改成 **18**（见 §一 的偏离说明）

### 6. 实现细节里对 App 有意义的几条

- **双守卫按路径前缀分流**：`isAdminRequest()` 取 `req.path` 且大小写不敏感；`@OptionalAuth()` 的头格式非法
  **一律 `20003` 拒绝、绝不降级匿名**（这就是 App 必须统一处理 `20003` 的根因）。
- **响应与异常**：`StreamableFile` 原样放行（播放列表/密钥靠它）；HTTP 场景强制 200；
  参数校验 400 → `10001` 且 `data` 是**扁平字段级明细**（如 `{"device.pushToken":[...]}`）；
  429 → `20006`；404/405 → `10002`；未捕获 → 500 + `90001`。
- **分页有两型，都已落地**：页码型 `{list,total,page,pageSize}`（**没有 totalPages**，
  `page/pageSize` 越界是**夹取**、响应回显夹取后的值）；游标型 `{list,nextCursor,hasMore}`，
  游标是 base64url 不透明串 —— **c04 推荐流用的就是游标型**（`user/feed/feed-page.ts`）。
  上一版写「游标型等 c04/c05/c06 落地」，现已落地。
- **限流实测阈值**：全局 **300 次/60 秒**（写死在 `app.module.ts`，**不可用环境变量覆盖**）；
  以下 6 条在 `src/common/throttle.ts`，**每条都可用 `THROTTLE_*` 环境变量覆盖** ——
  注册 5/小时/IP · C 端登录 10/分 · 续签 20/分 · B 端登录 10/分 · 搜索 30/分 · 意见反馈 10/分/IP。
  `ThrottlerGuard` 排在鉴权守卫**之前**。
  反馈限流与业务级的 `20205`（同用户 60 秒冷静期）**是两个层次，别互相替代**。
- **操作日志**：只记带 `@LogAction` 的 admin 接口，成功失败都记，写失败只打日志**绝不影响响应**；
  脱敏有精确名单 + 正则双保险。
- **错误码**：`EC` 共 141 个条目（140 个业务码），按模块分区（`10400-10499` 上传、`20000-20099` c01……
  `21500-21599` b08、`90000+` 系统级，`21600-21699` b09 刻意留空）。
  **16 个码在生产代码里无消费方** —— 15 个只被「错误码表同步性断言」引用
  （`20602` `20603` `20803` `21102` `21201` `21203` `21204` `21205` `21404` `21503`
  `21504` `21505` `21506` `21507` `90003`），另 1 个 `21302 PLAN_HAS_ORDERS` 出现在 b06 的 service spec 里。
  其中 `21201/21203/21204/21205` 正是 **b05 阶段二补偿两条**要用的码。

### 7. 环境与联调前置

`.env` 已齐全（18 个键）：`NODE_ENV=development` · `PORT=3200` · `PUBLIC_BASE_URL=http://localhost:3200` ·
远程 `DATABASE_URL`（腾讯云，**实测连通**）· 三个密钥 · COS 五键（**实测连通**）·
`CDN_BASE` **为空** → 切片走 **COS 预签名**，本地开发不需要 CDN ·
**`THROTTLE_{REGISTER,LOGIN,ADMIN_LOGIN}_LIMIT=10000`** —— 联调最直接的阻碍（注册 5 次/小时）
**本地已经绕过了**，上一版「建议设一下」这条待办已完成。

- 生产环境缺任何 COS 键会拒绝启动；非生产缺 COS 配置时上传类接口全 `10414`，**没有本地降级**
  （`.env` 里「留空则写 ./storage/」的注释是**过期的**，见 §八）。
- 服务**是否在运行要以实测为准**：`lsof -nP -i :3200`，并比对启动时间 —— 本项目有过
  「陈旧进程占着端口、新起的不生效」的坑。
- `pnpm db:migrate`（= `prisma migrate dev`）在本项目**用不了**，`package.json` 里留着这个脚本会误导。

---

## 三、hg_admin 现状

### 1. 真实业务：8 个模块 23 个页面（全部接真实后端）

路由表在 `src/router/async-routes.ts`；**菜单可见 20 项**（3 个是 `showLink: false` 的隐藏子页）。

| 模块 | 受众 | 页面 |
|---|---|---|
| 账号管理 | 超管 | 创作者管理 · 管理员管理 · **C 端用户管理**（b05，含封禁解封 / 重置密码 / 详情抽屉） |
| 内容管理 | 超管 + CREATOR | 剧库 · 剧集管理（切片上传、重排、增量送审） |
| 审核中心 | 超管 + ADMIN | 待审队列 · 审核记录 · 重算（**仅超管**）· 审核详情（逐集预览播放） |
| 运营配置 | 超管 + ADMIN | 分类 · 标签 · 运营位 |
| 交易管理 | 超管 + ADMIN | 订单列表 · 订单详情 · 套餐（只读）· 收入概览（**仅超管**） |
| 评论与举报 | 超管 + ADMIN | 举报队列 · 评论管理 · 屏蔽词库 |
| 创作者收入 | 超管 + CREATOR | 单页只读（ADMIN **已移出**，2026-10-13「ADMIN 不看资金聚合」） |
| 系统 | 仅超管 | 平台配置 · 操作日志 · **对象存储诊断**（只读） |

另有 `/login`、`/welcome`（**已改为数据看板**，不再是模板假数据页）、`/account-settings`（半成品，见下）。

21 个模板 demo 模块已归档到 `src/router/demo/`，**不在路由里**（靠 `import.meta.glob` 的目录边界保证）。

### 2. 仍在吃 mock / 静态数据的活页面

裸路径**只剩 4 个文件**：其中 **16 个函数由 `vite-plugin-fake-server` 拦截**
（`system.ts` 13 + `user.ts` 1 + `list.ts` 1 + `mock.ts` 的 `mapJson` 1），
另有 `mock.ts` 的 `formUpload` 打的是**第三方 `run.mocky.io`**（不属 fake-server 管辖）：

| 文件 | 函数 |
|---|---|
| `src/api/system.ts` | 13 个（`getUserList` `/user`、`getRoleList` `/role`、`getMenuList` `/menu`、`getDeptList` `/dept`、各种 logs …）—— **模板 system 演示页专用**，业务页面不用 |
| `src/api/user.ts` | `getMineLogs` → `/mine-logs`（账户设置 → 安全日志） |
| `src/api/list.ts` | `getCardList` → `/get-card-list`（演示页） |
| `src/api/mock.ts` | `mapJson` `/get-map-info`（演示页）· `formUpload` → **第三方 `run.mocky.io`** |

**仍在向 `run.mocky.io` 发请求的入口只剩一个**：账户设置 → 个人信息 → 更新头像
（`src/views/account-settings/components/Profile.vue`，经 `src/api/mock.ts` 的 `formUpload`）。
`/account-settings` 除「修改密码」（真实 `PUT /api/admin/auth/password`）与「个人信息」的读取
（真实 `GET /api/admin/auth/me`）外，**偏好设置 / 账户管理是纯静态，安全日志走 mock**。

其余 **12 个 api 文件**（`content` / `audit` / `admin-account` / `admin-user` / `admin-system` /
`taxonomy` / `banner` / `upload` / `trade` / `interaction` / `income` / `user` 的认证部分）
**全部走 `/api` 真实后端**。

### 3. 对 App 影响最大的缺口

1. ~~`b05–b08` 在后台零暴露~~ → **已补齐**：C 端用户管理、订单、评论举报、系统配置、
   创作者收入、对象存储诊断**都有页面了**。App 产生的数据现在**可运营**。
2. ~~内容样本只有 1 部剧 1 集~~ → **已补齐**：21 部剧 46 集（见 §一）。
3. **套餐管理页仍是只读**（`/trade/plans`）—— 增改启停是超管接口，本批没做管理页。
4. **`/account-settings` 仍是半成品**（不影响 App，但别把它当成品演示）。

### 4. 可复用的现成资产（App 设计应直接对齐）

- **状态枚举中文文案**（`src/views/content/_shared/dict.ts`）：`DRAFT`草稿 / `PENDING`待审核 /
  `APPROVED`已通过 / `REJECTED`已驳回；`ONLINE`已上架 / `OFFLINE`已下架；`ONGOING`连载中 /
  `FINISHED`已完结；`READY`已就绪 / `INVALID`文件异常 → **App 沿用同一套口径，不要另起一套词**。
  交易模块的字典在 `src/views/trade/_shared/dict.ts`（订单状态 / 支付渠道 / 订单类型）。
- **角色分工**：`SUPER_ADMIN` / `ADMIN` / `CREATOR`。**ADMIN 只有审核权**（+ 运营配置、交易订单、
  评论举报），**CREATOR 只有内容生产权**（+ 看自己的收入）—— 两者的「内容管理」与「审核中心」
  **正好互补**。`src/utils/capability.ts` 的 `CAP`（32 项）与 hg_server 的 `@RequireRole` 逐条对齐。
- **上传三条硬约束**：只用 `putObject`（分片会 403）、不传 ACL/Grant、
  **必须过滤 `.key` 与 `.manifest.json`**。
- **播放器鉴权模型**（与全站相反）：播放列表与密钥是 `@Public()`、**不能加 `Authorization`**
  → App 播放器沿用同一心智（凭证走 query token），只是 App 侧凭证 2 小时、审核预览 5 分钟。

---

## 四、hls_tool 现状（已完成，2026-10-05 起零提交）

- macOS/Windows 桌面应用，**无 web 目标、不可交叉编译**；产物是
  `<父目录>/<视频名>/`（`index.m3u8` + `seg_*.ts` + `<videoId>.key`）+ 兄弟 `<视频名>.manifest.json`。
- keyinfo 首行是字面量 `{KEY_URI}`（由服务端替换为真实地址）；密钥落在**切片目录内**；
  `manifest.json` **不含密钥材料**；上传端必须过滤 `*.key` 与 `*.manifest.json`。
- 对 App 无直接影响（App 只消费已上线切片），但解释了「为什么密钥请求要绑用户 token」。
- ⚠️ 唯一的后续影响：S3 driver 下少了后缀白名单这层防护，**hls_tool 侧的过滤从「多一道保险」
  变成「S3 部署下的主防线」**。

---

## 五、hg_app 现状（B0–B4 全部落地）

### 1. 规模与结构

- `lib/modules/` **13 个模块**：`auth`（登录/注册）· `splash` · `shell`（4 Tab 主壳）· `feed` ·
  `theater` · `ranking` · `search` · `drama_detail` · `play` · `interaction` · `trade`
  （`vip_plans` / `coin_recharge` / `coin_wallet` / `order_list`）· `profile` · `feedback`。
  **20 个 `*_view.dart` 页面**，**无占位页**。
- `lib/core/router/app_routes.dart` 定义 **15 条路由**：`/splash` `/` `/login` `/register`
  `/drama/:id` `/play/:dramaId/:episodeId` `/play/:dramaId` `/history` `/vip` `/coins/recharge`
  `/wallet` `/orders` `/feedback` `/search` `/favorites`。
  （付费墙**不是路由** —— 它是播放页内自行装配的组件。）
- `lib/core/{network,router,session,di,theme,storage,constants,widgets,debug}` 齐备。
- **41 个测试用例文件**（`test/` 下共 48 个文件，另 7 个是 `fake_*` 桩与 `play_real_smoke.dart`）；
  实跑 `flutter analyze`：**No issues found**。

### 2. 已接线（C 端 8 个模块**全部**）

c01-auth（注册/登录/续签/登出）· c02-account（资料/设备/反馈）· c03-content（分类/标签/剧列表/详情/榜单）·
c04-feed（推荐流）· c05-play（凭证/播放列表/密钥/观看历史）· c06-interaction（收藏/点赞/评论/举报）·
c07-trade（金币/会员/订单）· c08-search（搜索/热搜/历史）。

⚠️ **图片上传是唯一的例外：`POST /api/user/upload/sts` 没有接线。**
反馈页的配图入口是**刻意留的空壳** —— `feedback_logic.dart` 的 `addImage()` 只设一句提示
（「配图上传将在上传链路接入后开放，本期请用文字描述问题」），**界面不假装上传成功**，
`uploadedImages` 恒为空；三步前端校验（数量 ≤3 / 单张 ≤5MB / jpg·png·webp）已备好待接。
**用户头像上传同样未做**（`avatar` 恒为 null）。

> 这条**上一版和 `hg_app/CLAUDE.md` 都写错了**（都把它列进「已接线」）—— 见 §八·C。

### 3. 上一版这一节列的占位项，现状

| 项 | 现状 |
|---|---|
| ~~包名是占位 `com.example.hg_app`~~ | ✅ **已改**：两端统一 `com.huangguaapp.ai`（2026-10-12）。⚠️ 已登记的包名**不可再改** |
| ~~显示名是 `hg_app` / `Hg App`~~ | ✅ **已改**：`android:label` 与 iOS `CFBundleDisplayName`/`CFBundleName` 均为**黄瓜短剧**；端内品牌名 `AppConfig.appName` 同步 |
| ~~主 manifest 无 `INTERNET` 权限（release 必连不上网）~~ | ✅ **已修**（2026-10-12）：`src/main/AndroidManifest.xml` 已带该权限 |
| ~~`lib/modules/settings/` 设置页~~ | ✅ **已删**：整页并入 `modules/profile/`，「别再新增设置页」 |
| assets 未声明 | ⛔ **仍如此**（有意）：`pubspec.yaml:56` 注释说明启动页走「纯色底 + 品牌名」，仓库无 `assets/` |
| Android release **仍用 debug 签名** | ⛔ **仍如此**：正式出包前必须配签名 |
| ~~技术栈未选型~~ | ✅ **已定**（D9）：GetX + Dio/Retrofit + `video_player`；目标平台只做 iOS/Android（D10） |

> ⚠️ `红果` / `hongguo` / `hg_*` 仍指**工作区与仓库名**；C 端品牌是**黄瓜短剧**。别顺手改前者。

---

## 六、联调现状

**上一版说「只能打通 5 个 C 端接口，其余全是 404」—— 这句话已经完全不成立。**

C 端 **48 条接口全部可用**（22 个 controller 全注册），B 端 93 条同理。联调只剩环境问题：

1. 起服务：`cd hg_server && pnpm start:dev`（先 `lsof -nP -i :3200` 确认没有陈旧进程占端口）。
2. App 打后端：`flutter run --dart-define=API_BASE_URL=http://<你的内网 IP>:3200`
   —— Android 模拟器是 `10.0.2.2`，iOS 模拟器是 `localhost`，**真机必须用内网 IP**。
3. 注册限流本地已放宽（`.env` 里三个 `THROTTLE_*_LIMIT=10000`）。
4. 数据不用造：21 部剧 46 集、10 个 C 端用户、4 笔已支付订单都在库里。
5. 后台侧：`cd hg_admin && pnpm dev`（8848，`/api` 代理到 3200，**没有 rewrite**）。

> 上一版讽刺的那一点**只闭环了一半**：**反馈本体接口已实现**（c02），文字正文可以提交了；
> 但**配图仍然传不了** —— 服务端 `POST /api/user/upload/sts` 早就绪，是 App 侧刻意没接
> （见 §五·2）。要闭环得先在客户端接上 STS 直传。

---

## 七、仍然存在的缺口

| # | 缺口 | 影响 | 状态 |
|---|---|---|---|
| 1 | ~~c02/c03/c05/c07 未实现~~ | —— | ✅ **已闭环**，C 端 48 条全落地 |
| 2 | ~~c05 缺 `20804–20807` 错误码~~ | —— | ✅ **已闭环**，`20801–20807` 齐备 |
| 3 | 超管凭据待实登确认 | 上下架、账号管理、recompute、改免费集数 | ⚠️ **仍未闭环**（本文不断言，见 §二·4） |
| 4 | **C 端没有 banner 接口**（`banner` 表与后台页面都有，就是没有 C 端读取口） | 首页轮播 / 开屏运营图 | ⚠️ **仍未闭环**，但 **App 已决策不用**（D6：不请求远端运营位）→ 对 App 不阻塞 |
| 5 | ~~`rankings`/`tags`/`categories`/`orders`/`coin-ledger` 字段未定义~~ | —— | ✅ **已闭环**，契约都在 `hg_server/docs/` |
| 6 | 无批量解锁接口 | 追剧式批量解锁 | ✅ **已决策（D7）不做**，批量语义交给 VIP |
| 7 | ~~内容样本仅 1 剧 1 集；C 端用户 0~~ | —— | ✅ **已闭环**（21 剧 46 集 / 10 用户） |
| 8 | ~~b05–b08 后台零页面~~ | —— | ✅ **已闭环**，8 模块 23 页面 |
| 9 | ~~`hg_app` 技术栈未选型~~ | —— | ✅ **已闭环**（D9 + B0–B4） |
| 10 | ~~注册限流 5/小时/IP~~ | —— | ✅ 本地已放宽 |
| 11 | **`/account-settings` 半成品**（头像走 run.mocky.io） | 后台自身，不影响 App | ⚠️ 仍未闭环 |
| 12 | **`/trade/plans` 只读** | 运营改不了套餐价格与启停 | ⚠️ 仍未闭环 |
| 13 | **S3 driver 无后缀白名单** | S3 部署下 `.key` 防护只剩 `complete` 校验 + hls_tool 过滤 | ⚠️ 设计上接受，需知悉 |
| 14 | **b05 阶段二补偿两条未实现**（`PUT /users/:id/coin`、`/vip`） | 客诉补偿只能改库 | ⚠️ 错误码已定义待用 |
| 15 | **`/storage`、`/storage/check` 无 e2e**（不限 S3 侧，两条都没有） | 只有单测覆盖 | ⚠️ 测试空白 |
| 16 | **App 侧反馈配图未接线**（`POST /api/user/upload/sts` 服务端就绪，客户端没接） | 用户只能用文字反馈；**用户头像上传同样未做** | ⚠️ 仍未闭环，且被两处文档误记为「已完成」 |

---

## 八、代码与文档不一致处（避免被误导）

### A. 上一版列过、**本轮复核仍然成立**的

- ⚠️ `.env:22` 的注释仍写「腾讯云 COS（**留空则进入本地降级模式，文件写 ./storage/**）」
  —— **代码没有本地降级**。（`.env.example` 已改对，只有本地 `.env` 还留着旧注释。）
- ⚠️ `schema.prisma:208` 注释举例审计 action 是 `AUDIT_APPROVE` / `AUDIT_REJECT` / `UPDATE_PRICE`，
  **实际从不出现这三个**；实际写的是 `AUDIT_REVIEW`、`FREE_EPISODES`、`DRAMA_ONLINE/OFFLINE`、
  `SORT_DRAMA`、`FINISH_DRAMA`、`REBUILD_COUNTS`、`TOGGLE_STATUS`、`UPDATE_CONFIG` 等。
- ⚠️ `admin-content.controller.ts:56` 类注释仍写「**尚未实现**（批 3）：分类 / 标签 / 运营位的 CRUD」
  —— 而那两个 controller（8 条 + 4 条）**已交付**。
- ⚠️ `MediaStatus.UPLOADING` 已定义但**无消费方**（生产代码只写 `PENDING` / `READY` / `INVALID`）。

### B. 上一版列过、**已经修好**的（别再当缺陷）

- ✅ b04 `recompute` 的注释已如实写「**它会把剧推上线**（service 里传的是 `allowPublish: true`）」。
- ✅ `SensitiveWordService` **已有 4 处消费方**（评论、昵称过滤、搜索、后台屏蔽词）。
- ✅ `common/access/can-play.ts` 的 `canPlay()` **已有 3 处消费方**（play / trade / content）。

### C. **本轮新发现**的不一致

**hg_server**

- ⚠️ `admin-system.module.ts:7` 与 `hg_server/CLAUDE.md:130` 都写 b08 是「**7 条路由**」，
  实际 **9 条**（多了 `/storage` 与 `/storage/check`）。
- ⚠️ `error-code.ts:266` 给 `21506 STORAGE_CHECK_FAILED` 写的注释是
  「连通性自检失败（`POST /storage/check`）。原始错误摘要放在 `data.reason` 里」——
  听起来该端点会抛它，但 `storage-status.service.ts` **明确不抛**（`b08-system.md` 的说法「暂无消费方」才对）。
  **代码注释与自家文档互相打架**，且该码至今无消费方。
- ⚠️ `error-code.ts` 的 `DRAMA_TAXONOMY_INVALID` 与 `admin-content.service.ts` 多处注释
  仍说「分类/标签写接口在批 3、`tag` 表当前是空的」—— taxonomy 已交付，已过期。
- ⚠️ `package.json` 的 `db:migrate`（`prisma migrate dev`）与 CLAUDE.md「本项目用不了 migrate dev」冲突。
- ⚠️ `docs/00-OVERVIEW.md` 多处落后：`modules/shared/upload/`（实际 `src/modules/upload/`）、
  `admin/` 下**漏了 `income/`**、`common/` 下**漏了 `storage/` `config/` `access/` `play/` `auth/` `comment/`**、
  「`main.ts` 中 `setGlobalPrefix`」（实际在 `bootstrap.ts`）、
  「存储用腾讯云 COS，客户端持临时凭证直传」（已双 driver）。

**hg_admin**

- ⚠️ `src/router/enums.ts:29` 注释说 `income` 是「SUPER_ADMIN + ADMIN + CREATOR」，
  实际 `INCOME_ROLES` 已把 ADMIN 移出（`locales/{zh-CN,en}.yaml` 的同一句话也没改）。
- ⚠️ `tests/unit/routes.test.ts:95` 用例名叫「顶层恰好是**七个**业务模块」，实际断言 **8 个**。
- ⚠️ `src/api/user.ts` 文件头仍写「其余业务模块（`system.ts` 等）暂时还没有 `/api` 前缀」—— 已过期。
- ⚠️ `menus.pureDashboard` 是**孤儿 i18n key**（`/system/dashboard` 路由已删、看板改挂 `/welcome`）。
- ⚠️ `docs/server-integration.md` 仍有 **5 处**过时：「菜单只剩四个业务模块」（现 8 个）、
  「其余 api 模块还没有 `/api`」（现 12 个有）、`formUpload` 指向 run.mocky.io 的
  「等 s01-upload 落地后再处理」（s01 早已落地）、§5 配方举例仍用早已实装的账号管理，
  以及 **`:15` 的 `hg_app` 那一行** ——「B0，2026-10-05……其余 C 端接口 404（待 c02–c08）」
  早已不成立（C 端 8 个模块全接上了）。

**hg_app**

- ⚠️ **`hg_app/CLAUDE.md` 把 `POST /api/user/upload/sts` 列进了「已接线」** —— 实际**未接线**
  （见 §五·2）。本文件的上一版也照抄了这个错误，**已修正**；`CLAUDE.md` 待同步。
  怀疑源头是 `hg_admin/docs/server-integration.md:15` 那条 2026-10-05 的旧记录。

---

## 附：本文的复核方法

- 三个仓的 HEAD 逐文件读取（controller 路由表、路由注册表、schema、seed、throttle、error-code）。
- `hg_server` 连**远程库**跑只读 `COUNT` / `SELECT`，**只取聚合计数与商品/配置数据**，
  **不取任何用户身份信息**（用户名、昵称、评论正文、订单号一律未查）。
- 实跑过的：`hg_server` 的 `pnpm test`（**70 文件 1572 例全绿**）、`hg_app` 的 `flutter analyze`（0 issue）。
- **未做的**：没有实登任何账号、没有跑 e2e（会写远程库）、没有连 COS 读对象。
  这些若要写进本文，需单独实测。
- 本文经过一轮**独立复核**：复核者被要求**不采信文档自述、自己重新推导每个数字**，
  且**不接受「读代码推断」当作实测**。该轮修掉 6 处硬伤 —— 迁移数 9→8、单测例数 1472→1572、
  无消费方错误码 15→16、`.env` 键数 19→18、**App 的 `upload/sts` 被误记为「已接线」**
  （这是唯一一条「声称存在但代码里不存在」），以及过时文档处的计数 4→5。
  复核**未推翻任何结构性结论**（141 路由逐行、29 表、双 driver、权限分工、§八 各条等均成立）。
