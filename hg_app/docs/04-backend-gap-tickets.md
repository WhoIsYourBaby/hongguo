# 后端补齐清单（为 App 解锁）

> 用途：App 端 90% 的接口还没实现，这份清单把「后端要补什么」切成可直接派工的条目，
> 每条都带**文档依据、涉及表、验收标准**。设计与事实来源：[02-接口契约要点](02-app-api-contract-notes.md)、
> [03-现状与缺口](03-workspace-status-and-gaps.md)。
>
> 排期建议顺序：**S0 清障 → S1 c03 → S1 c04 → S1 c05 → S2 c07 → S2 c02 → S3 c06 → S3 c08 → S4 可选**。
> （首版范围已定：除「邀请好友」外全部页面进首版，见 [06-首版范围清单](06-v1-scope.md)。）

---

## S0 清障（App 联调的前置，半天量级）

### T0-1 重置超管密码 ✅ 最高优先
> **2026-11-02 已解决**：生产库 `admin_user`（id=2）的 `password_hash` 已直接更新，
> 当前口令由部署时的 `bootstrap-super-admin` / `restore-super-admin` 注入
> （**不再写进仓库或文档**），`password_changed_at = NULL`。
> 以下保留为历史记录。
- **问题**：`ligun123` 的 seed 密码已失效（`passwordChangedAt=2026-10-02`），
  **上下架、账号管理、recompute、改免费集数目前无可用凭据**（实测 bcrypt 比对失败）。
- **做法**：⚠️ **原文给的两种方法实测都不可行，已更正** ——
  ① `PUT /api/admin/auth/password` **要求 `oldPassword`**（`admin-auth.dto.ts` 必填），只能改
  **当前登录者自己**的密码，而 `ligun123` 恰恰登不进去 → 死循环；
  ② 「直接改库重置 `password_changed_at=NULL` 后重新 seed」**无效** —— seed 对已存在的超管
  「刻意不更新任何字段：保护用户已改过的密码」（`prisma/seed.ts:77-80`）。
  → **唯一可行**：写一次性脚本直接更新 `admin_user` 的 `password_hash`（bcrypt）并置
  `password_changed_at=NULL`（保持「首登强制改密」语义）。完整分析见 [09 §5.4](09-agent-team-plan.md)。
  > 另有 `PUT /api/admin/account/admins/:id/password`（`ResetPasswordDto` 只要 `password`、无 `oldPassword`），
  > 但它受**类级 `@RequireRole(SUPER_ADMIN)`** 约束 —— **仍需要超管会话**，所以不构成可行路径。
- **验收**：用新密码能登录并调用 `PUT /api/admin/content/dramas/:id/shelf`。

### T0-2 补 c05 的 4 个错误码
- **问题**：`error-code.ts` 只有 `20801–20803`，而 `c05-play` 文档引用了 `20804–20807`。
- **做法**：按 `c05-play.md:8-31` 成对补 `EC` + `ERROR_MESSAGE`（`20804` 播放 token 无效、
  `20805` 密钥 token 无效、`20806` 未加密却请求密钥、`20807` 播放列表改写不完整）。
- **验收**：`error-code.spec.ts` 的 EC↔ERROR_MESSAGE 同步性断言通过。

### T0-3 补 5 处字段级契约（App 无法定数据模型）
文档只有一句话描述，缺请求参数与响应字段：
| 接口 | 缺口 |
|---|---|
| `GET /api/user/content/rankings` | 榜单类型参数名、返回字段、是否分类维度 |
| `GET /api/user/content/tags`、`/categories` | 返回字段（`id`/`name`/`icon`/`sort`？） |
| `GET /api/user/trade/orders` | 分页参数、订单字段（订单号/类型/金额/状态/时间） |
| `GET /api/user/trade/coin-ledger` | 分页参数、流水字段（`change`/`balanceAfter`/`type`/`refType`/`time`） |
| `GET /api/user/search/history` | 返回结构（词 + 时间？） |
- **验收**：`hg_server/docs/` 里对应模块的「接口清单」补出请求/响应示例，App 侧照抄建模型。

### T0-4 联调开关（不需要改代码）
- **注册限流 5 次/小时/IP** 是联调第一阻碍 → 本地 `.env` 设 `THROTTLE_REGISTER_LIMIT=10000`。
- 服务当前未运行，需 `npm run start:dev`（`:3200`）。**不要**跑 `pnpm install`（会污染 npm 的 lockfile）。

---

## S1 c03-content（5 个接口 · App 首屏的必要条件）

| 接口 | 关键规则（出处） | 验收 |
|---|---|---|
| `GET /content/categories` · `/tags` | 公开；只返回 `ENABLED` | 未登录可拿到 10 个分类 |
| `GET /content/dramas` | `@OptionalAuth`；`whereVisible()` = `APPROVED + ONLINE`；页码分页；只返回已上线剧 | 匿名请求返回那 1 部剧；带 `categoryId`/`tagId`/`sort` 生效 |
| `GET /content/dramas/:id` | **绝不返回 `videoUrl`**；每集 `canPlay` 走共享纯函数；**剧集列表只给 `ONLINE` 的集**；未登录 `isFavorite=null` | 匿名拿详情，`episodes` 数组里那 1 集 `canPlay=true` |
| `GET /content/rankings` | 4 种榜（热播/飙升/新剧/完结）；飙升是「历史日均」近似（`c03-content.md:144-170`） | 4 个榜都能返回且排序符合口径 |
- **涉及表**：`drama` `drama_episode` `category` `tag` `drama_tag` `episode_unlock` `user_favorite`
- **依赖**：`common/access/can-play.ts` **已实现**（当前无消费方，直接复用）。
- ⚠️ **`totalEpisodes` 可能大于实际可播集数**（增量集未过审），App 用数组长度渲染 —— 后端不要"顺手"补齐数组。

## S1 c04-feed（1 个接口 · 首页的数据源）

> ⚠️ 修正：此前排期写的是「c03 → c05 → …」，**漏掉了 c04**。首版首页（沉浸式推荐流）直接依赖它，
> 必须在 c05 之前或同时交付。

| 接口 | 关键规则（出处） | 验收 |
|---|---|---|
| `GET /api/user/feed` | `@OptionalAuth`；**返回「剧」不是「集」**；游标分页在**内存候选池**上做（不是数据库游标）；`nextCursor:null` 到底；池耗尽时如实返回 `hasMore:false`（**不做循环推荐**）；已看过**降权不排除**；首屏可掺 filler 但 **filler 绝不进游标**；含 `reason`（首版客户端不使用）<br>⚠️ **2026-10-11 追加**（不在 S1-2 原始范围内）：可选入参 `seed`（会话种子，uint32）—— 同一个 App 会话内复用、下拉刷新换新值，服务端在分数分层内换序使**每次启动推荐流不同**；缺省 = 不打散（老行为），翻页以游标内嵌的种子为准。见 `c04-feed.md` §5.10 | 匿名请求拿到剧目列表；游标能连续翻页且不重复；内容只有 1 部剧时第一页返回 1 条、`nextCursor` 为 null；池为空时返回空列表而不是造数据<br>⚠️ **追加验收**：不传 `seed` 时序列与加参数前逐项一致；不同 `seed` 首屏不同且仍来自原 Top 20；已看完的剧不会成为首屏第 1 条 |
- **涉及表**：`drama` `play_history`（已看去重/降权）
- **依赖**：c03 的可见性口径（`APPROVED + ONLINE`）；候选池需要 5 分钟刷新 + **启动时先构建一次**（否则冷启动全表扫描）。
- ⚠️ **打分权重与公式**写在 `c04-feed.md` §5.1（`w1..w5` 起点权重、30 天半衰期），实现时照抄，不要自创。

## S1 c05-play（7 个接口 · 全项目最关键）

| 接口 | 关键规则 |
|---|---|
| `GET /play/episodes/:id` | `@OptionalAuth`；**付费墙返回 `code:0`** + `canPlay:false` + `paywall{}`；空值显式 `null`；**不含 `isFree`** |
| `GET /play/playlist/:episodeId` | **`@Public()` + query token**（漏标永远 `20003`）；每次请求**重跑闸门 + 双层状态校验**；`token.eid` 必须等于路径 id |
| `GET /play/key/:episodeId` | 同上；**16 字节裸二进制** + `application/octet-stream` + `no-store` |
| `POST/GET/DELETE /play/history` | 需登录；**每剧一条 upsert**；同 `(userId,dramaId)` 3 秒内静默丢弃；游标分页且顶层字段 `list` |
- **涉及表**：`drama` `drama_episode` `episode_unlock` `play_history`，读 COS 走 `common/storage/cos.service.ts`
- **依赖**：`common/play/rewrite-playlist.ts` 纯函数**已实现**（b04 在用），c05 复用、各传各的依赖。
- **验收**：
  1. 匿名对免费集拿到 `canPlay:true` + 可用 `playUrl`，播放器能播（本地 `CDN_BASE` 为空 → 切片走 COS 预签名）；
  2. 付费集匿名/无币用户拿到 `canPlay:false` + `paywall.priceCoin`；
  3. **会员到期后**：当前集还能播完，切下一集被拦（`c05-play.md:1008-1037`）；
  4. 拿免费集的 token 去请求付费集的 playlist → `20804`。
- ⚠️ 现网唯一那集 `isFree=true` 且 `hlsKey` 非空（加密），**正好能一次验证「免费 + 加密 + 密钥下发」全链路**。

## S2 c07-trade（9 个接口 · 付费闭环）

- **状态机与事务**：`CREATED → PAID → 发货` 必须同事务且幂等；金币订单事务内三件事（推进状态 + 加余额 + 写流水）。
- **VIP 续费叠加**：`base = max(vipExpireAt, now)`，**并发续费要用 SQL 原子叠加或 `FOR UPDATE`**。
- **金币扣费**：`WHERE balance >= price` 条件更新，**绝不能先查再扣**；`episode_unlock` 唯一约束兜并发。
- **解锁三重前置**：免费集 `21003` / VIP `21004` / 已解锁幂等 → 集与剧都要可播 `21005` → **价格只取服务端**。
- **验收**：`mock-pay` 连点两次只发货一次；余额不足时余额不变且报 `21001`；VIP 续费两次后到期时间正确累加。
- **涉及表**：`vip_plan` `vip_order` `coin_plan` `coin_order` `coin_account` `coin_ledger` `episode_unlock` `user`

## S2 c02-account（5 个接口）

- profile 的 `isVip` 是**服务端计算的派生字段**（`vipExpireAt > now`），App 不自己算。
- **头像本期不做**：`avatar` 恒 `null`，`PUT` 传 avatar 忽略或 `20203`。
- 反馈图：≤3 张、≤5MB，校验 URL 前缀必须是 `feedback/{userId}/`（防外链）。
- ⚠️ 现状：`POST /api/user/upload/sts` **已实现**，但 `feedback` 表**没有任何写入点** —— 图片传上去了却提交不了反馈。

## S3 c06-interaction（12 个接口）

- 维度：**收藏=剧 / 点赞=集 / 评论=集**；写接口返回**变更后的计数**。
- 计数冗余字段**与增删同事务**；删评论走共享状态转移（`NORMAL→DELETED` 减 1、`HIDDEN→DELETED` 不减）。
- 举报靠唯一索引捕获 P2002 → `20903`，**不要先查再插**；不能举报自己 `20904`。
- **三层可见性**：点赞、发评论、**评论列表**都要校验集级 + 剧级。
- 评论 MVP **只做一级**（`parentId` 保留但 App 不展示回复入口）。

## S3 c08-search（4 个接口）

- `LIKE` 匹配 `title`/`description`，只搜已上线过审剧；排序=完全匹配 > 前缀匹配 > 播放量。
- 空词/命中 BLOCK 敏感词 → 返回空且**不记历史**；历史每用户 ≤20 条去重。
- 限流 30/分（`21101`）。

---

## S4 需要产品先拍板的可选缺口

| # | 缺口 | 决策点 | 影响 |
|---|---|---|---|
| ~~T4-1~~ | ~~**C 端 banner/运营位下发接口**~~ | **已决策关闭（D6，2026-10-05）**：C 端不做运营位，后端不实现，优先级降到最低 | 保留 `banner` 表与后台维护页不动，**不新增 C 端接口** |
| ~~T4-2~~ | ~~**批量解锁**~~ | **已决策关闭（D7，2026-10-05）**：不做批量接口，批量语义交给 VIP | 后端保持单集 `unlock`；前端侧改为「付费墙主推会员」（2026-10：「连播到付费集前轻提示」已整块移除） |
| T4-3 | **`GET /api/user/config`**（启动配置/开关下发） | 需要 or 不需要 | `sys_config` 已有 `register_enabled`/`comment_enabled`，但 C 端无读取口 |

## S5 后台侧（App 数据的运营能力，`b05–b08` 零页面）

- **b06-trade 订单页**：App 一旦能支付，后台必须能查订单（否则对不上账）。
- **b07-interaction 评论/举报处置页**：举报进来无人处理 = 审核制度失效。
- b05 C 端用户管理（封禁/查询）、b08 系统配置与看板。
- ⚠️ 另有后台收尾项：账户设置页的安全日志仍吃 mock、头像上传打第三方 mocky.io、`/welcome` 是模板看板。

---

## S6 测试数据（App 体验验证的前提）

现状：**1 部剧（38 金币/免费 1 集）+ 1 集切片，C 端用户 0**。要验证列表/榜单/搜索/付费，至少需要：

| 数据 | 数量 | 说明 |
|---|---|---|
| 剧 | 15–30 部 | 覆盖 10 个分类、`ONGOING`/`FINISHED` 混合、`sort` 有差异（喂榜单与推荐打分） |
| 每剧集数 | 3–20 集 | 至少 1 部 50+ 集（验证选集与批量解锁体验） |
| 付费集 | 每剧留 1–2 集免费 | 验证付费墙 |
| 切片 | 复用现有 1 集即可 | 其余集可只建记录不传切片（**但那样不能过审上线**，需接受"部分可播"） |
| C 端用户 | 2–3 个 | 验证收藏/历史/解锁差异化 |

> 造数据有两条路：① 走后台 + `hls_tool`（真实但慢，每集要切片上传）；② **写灌库脚本**
> （快，但绕过审核状态机，要手工把 `auditStatus=APPROVED` / `shelfStatus=ONLINE` / `publishedAt` 写对）。
> 建议 ②，并明确标注「仅测试数据、不可作为验收依据」。

---

## 附：不建议现在做的事

- ❌ 不要为了「跑通」给 `drama_episode` 的 `Restrict` 外键加级联删除（用户数据是安全网）。
- ❌ 不要用 `prisma migrate dev`（远程库无影子库权限）。
- ❌ 不要在 `hg_server/` 跑 `pnpm install`。
- ❌ 不要为了测试改 `sys_config.register_enabled` 之外的线上配置。
