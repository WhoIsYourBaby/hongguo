# App 端接口契约要点（据 hg_server/docs 逐字整理）

> 用途：App 开发时**不用翻 1 万行后端文档**，这份是 C 端契约的浓缩版。所有结论都出自
> `../hg_server/docs/`，括号里是出处。**文档没写的，明确写「文档未定义」**，不要推测。
>
> 状态：C 端共 **48 个接口**全部有文档，但**只有 c01-auth 的 4 个 + `POST /api/user/upload/sts` 有代码**；
> c02–c08 的 `src/` 里一行都没有。

---

## 一、全局约定（每页都适用）

| 项 | 约定 | 出处 |
|---|---|---|
| 响应信封 | `{code,message,data}`；**业务失败也是 HTTP 200** | `00-OVERVIEW.md:150`、`s00-common.md:398` |
| 判定方式 | 只看 `code == 0`；框架级失败才走 HTTP 错误码 | `s00-common.md:398-410` |
| 框架级状态码 | 400 参数校验 `10001` / 429 限流 / 404·405 `10002` / 500 `90001` | `00-OVERVIEW.md:150-159` |
| 鉴权头 | `Authorization: Bearer <token>`（C 端密钥，与后台不通用） | `00-OVERVIEW.md:79` |
| **token 无效不降级** | 带了无效/过期/格式错的 token，**即使接口是可选登录也返回 `20003`**，绝不按匿名放行 → App 必须统一拦 `20003` | `s00-common.md:129-148,278-293` |
| 禁用账号 | `20004`，由守卫**每次请求回查**，不是登录时才查 | `c01-auth.md:130-133` |
| 令牌寿命 | access token **7 天**；`/refresh` 可续「已过期 7 天内」的 token；**从首次登录起 30 天绝对上限**，超限 `20003` 必须清 token 跳登录 | `c01-auth.md:106-128` |
| 登出 | `/logout` 是**空实现**（无黑名单），App 侧清本地 token 即可 | `c01-auth.md:126-128` |
| 分页（页码型） | 请求 `page`/`pageSize`，响应 `{list,total,page,pageSize}`；**`pageSize` 默认 20、上限 100**，越界截断不报错 | `00-OVERVIEW.md:198-212`、`s00-common.md:618-621` |
| 分页（游标型） | 请求 `cursor`/`limit`，响应 `{list,nextCursor,hasMore}`；`cursor` 是 **base64 不透明串，客户端不得构造**；`nextCursor:null` 表示到底 | `s00-common.md:614-623` |
| 哪些用游标 | **feed / 观看历史 / 评论**；剧列表、搜索、收藏、订单、流水用页码 | `00-OVERVIEW.md:205`、`s00-common.md` |
| 空值 | 一律显式 `null`，**不省略字段** —— App 不要写「字段缺失」分支 | `s00-common.md:587-603` |
| 类型 | ID=number；**金额=分（整数，展示要 /100）**；金币=整数；枚举=大写字符串（`ONLINE`）；时间=ISO 8601 UTC（App 转本地） | `s00-common.md:587-603` |
| 列表字段名 | 顶层恒为 `list`（不是 `items`/`records`） | `c05-play.md:907-910` |
| 限流 | 注册 5/小时/IP（`20006`）、登录 10/分、refresh 20/分、搜索 30/分（`21101`）→ App 按 429 退避 + 友好提示 | `s00-common.md:853-863` |

---

## 二、48 个接口总表

鉴权：**P**=公开 · **O**=可选登录（匿名可用） · **L**=需登录。
c06/c07 接口表**没有鉴权列**，按 s00 默认口径（未标 P/O 即需登录）填；其匿名可用性**文档未定义**。

| # | 模块 | 方法 | 路径（前缀 `/api/user`） | 鉴权 | 用途 |
|---|---|---|---|---|---|
| 1 | c01 | POST | /auth/register | P | 注册（同 IP 5 次/小时） |
| 2 | c01 | POST | /auth/login | P | 登录（同 IP 10 次/分） |
| 3 | c01 | POST | /auth/refresh | P | 续签（20 次/分，30 天硬上限） |
| 4 | c01 | POST | /auth/logout | L | 登出（空实现） |
| 5 | c02 | GET | /account/profile | L | 资料（isVip/金币/收藏数/历史数） |
| 6 | c02 | PUT | /account/profile | L | 改昵称（**头像本期不做**） |
| 7 | c02 | POST | /account/devices | L | 设备上报（幂等 upsert） |
| 8 | c02 | POST | /account/feedback | L | 提交反馈（≤3 图、≤5MB/图） |
| 9 | c02 | GET | /account/feedback | L | 我的反馈记录 |
| 10 | c03 | GET | /content/categories | P | 分类列表 |
| 11 | c03 | GET | /content/tags | P | 标签列表 |
| 12 | c03 | GET | /content/dramas | O | 剧列表（分类/标签/排序，页码） |
| 13 | c03 | GET | /content/dramas/:id | O | 剧详情（剧集数组 + 每集 `canPlay`） |
| 14 | c03 | GET | /content/rankings | P | 榜单（热播/飙升/新剧/完结） |
| 15 | c04 | GET | /feed | O | 推荐流（**游标**，返回「剧」） |
| 16 | c05 | GET | /play/episodes/:id | O | **播放凭证 + 付费闸门** |
| 17 | c05 | GET | /play/playlist/:episodeId | P | 改写后的 m3u8（**query token**） |
| 18 | c05 | GET | /play/key/:episodeId | P | 16 字节 AES-128 裸密钥（query token） |
| 19 | c05 | POST | /play/history | L | 上报进度（服务端 3 秒节流） |
| 20 | c05 | GET | /play/history | L | 观看历史（游标，每剧一条） |
| 21 | c05 | DELETE | /play/history/:dramaId | L | 删除单条（幂等） |
| 22 | c05 | DELETE | /play/history | L | 清空 |
| 23 | c06 | POST | /interaction/favorites | 需登录 | 收藏**剧** → `{favorited,favoriteCount}` |
| 24 | c06 | DELETE | /interaction/favorites/:dramaId | 需登录 | 取消收藏 |
| 25 | c06 | GET | /interaction/favorites | 需登录 | 我的收藏（**页码**，含完整剧卡片） |
| 26 | c06 | GET | /interaction/favorites/:dramaId | 需登录 | 是否已收藏 |
| 27 | c06 | POST | /interaction/likes | 需登录 | 点赞**集** → `{liked,likeCount}` |
| 28 | c06 | DELETE | /interaction/likes/:episodeId | 需登录 | 取消点赞 |
| 29 | c06 | GET | /interaction/comments | 需登录 | 评论列表（`?episodeId=&cursor=` 游标） |
| 30 | c06 | POST | /interaction/comments | 需登录 | 发评论 `{episodeId,content,parentId?}` |
| 31 | c06 | DELETE | /interaction/comments/:id | 需登录 | 删自己的评论（软删、幂等） |
| 32 | c06 | POST | /interaction/comments/:id/like | 需登录 | 点赞评论 |
| 33 | c06 | DELETE | /interaction/comments/:id/like | 需登录 | 取消点赞评论 |
| 34 | c06 | POST | /interaction/reports | 需登录 | 举报 `{targetType,targetId,reason,description?}` |
| 35 | c07 | GET | /trade/vip-plans | 需登录 | VIP 套餐（`ENABLED`） |
| 36 | c07 | GET | /trade/coin-plans | 需登录 | 金币档位 |
| 37 | c07 | POST | /trade/vip-orders | 需登录 | 建 VIP 订单 → `CREATED` |
| 38 | c07 | POST | /trade/coin-orders | 需登录 | 建金币订单 |
| 39 | c07 | POST | /trade/orders/:orderNo/mock-pay | 需登录 | **【mock】支付成功**（幂等、同事务发货） |
| 40 | c07 | GET | /trade/orders | 需登录 | 我的订单（**字段结构文档未定义**） |
| 41 | c07 | GET | /trade/coin-account | 需登录 | 金币余额 |
| 42 | c07 | GET | /trade/coin-ledger | 需登录 | 金币流水（**字段结构文档未定义**） |
| 43 | c07 | POST | /trade/unlock | 需登录 | **金币解锁单集**（价格以服务端为准） |
| 44 | c08 | GET | /search | O | 搜剧（30 次/分） |
| 45 | c08 | GET | /search/hot | P | 热搜词（运营配置） |
| 46 | c08 | GET | /search/history | L | 搜索历史（≤20 条） |
| 47 | c08 | DELETE | /search/history | L | 清空历史 |
| 48 | s01 | POST | /upload/sts | L | 反馈图直传 COS 凭证（`scene=feedback_image`） |

---

## 三、逐模块要点（只留 App 会撞到的）

### c01-auth
- 注册 `{username,password,nickname?,inviteCode?}` → `{token, user:{id,nickname,isVip,inviteCode}}`；
  **昵称可省**（自动「用户1234」）；**邀请码填了无效就拒绝注册**（`20007`），不静默忽略。
- 登录失败**不区分**「用户不存在/密码错」，统一 `20002`。
- 密码规则：**长度 ≥ 8 且不能全数字**（`20005`）。
- 错误码：`20001` 用户名已存在 · `20002` 账号或密码错误 · `20003` 未登录/token 失效 · `20004` 账号被禁用 ·
  `20005` 密码强度 · `20006` 限流 · `20007` 邀请码无效 · `20008` 注册通道关闭（`c01-auth.md:178-187`）。
- ⚠️ App 要处理 `20008`（后台可关注册）。

### c02-account
- `GET /profile` → `{id,username,nickname,avatar,isVip,vipExpireAt,coinBalance,favoriteCount,historyCount,createdAt}`。
  **`isVip` 是服务端算的派生字段，App 不要自己拿 `vipExpireAt` 判断**（时钟可能不准）。
- **头像本期不做**：`GET` 里 `avatar` 恒 `null`，客户端用**预设头像**；`PUT` 传 avatar 被忽略或 `20203`。
- 改昵称：1–20 字，命中屏蔽词 `20201`。
- 设备上报**失败不能阻断登录**（App 侧吞掉异常即可）。
- 反馈图**开放**：**最多 3 张、单张 ≤5MB**，先 `POST /upload/sts` 拿凭证直传，URL 必须在 `feedback/{userId}/` 前缀下。
- 错误码：`20201` 昵称违规 · `20202` 昵称长度 · `20203` 头像不支持 · `20204` 反馈内容 · `20205` 反馈图超限。

### c03-content
- **绝不返回播放地址**（`videoUrl` 只在 c05 出现）。
- 剧列表项：`{id,title,cover,description,categoryName,totalEpisodes,freeEpisodeCount,playCount,favoriteCount,likeCount,finishStatus}`。
- 剧详情额外：`{categoryId,tags[],episodePriceCoin,isFavorite,creatorName,resumeEpisodeId,resumeProgressMs,episodes[]}`；
  剧集项：`{id,epNo,title,durationMs,isFree,likeCount,commentCount,canPlay}`。
- **未登录时 `isFavorite` 返回 `null`**。
- **选集渲染用 `episodes` 数组长度，不要用 `totalEpisodes`**（未过审新集不在数组里）。
- 榜单 4 种：热播=`playCount` desc · 新剧=`publishedAt` desc · 完结=`FINISHED`+`playCount` desc ·
  飙升=**近似公式**「历史日均播放」（不是近 7 天增量，口径已声明）；有 **5 分钟缓存**。
- 错误码：`20601` 剧不存在或未上线（**故意不区分**，防探测）· `20602`/`20603`。
- ⚠️ **契约缺口**：`rankings`、`tags`、`categories` 的**请求参数与响应字段结构文档未定义**；
  榜单是否分品类、列表默认排序也待确认（`c03-content.md:218-221`）。

### c04-feed
- `GET /feed?cursor=&limit=&seed=` → `{list:[{id,title,cover,categoryName,totalEpisodes,freeEpisodeCount,finishStatus,description,firstEpisodeId,resumeEpisodeId,resumeProgressMs,reason,favoriteCount,likeCount,commentCount,isFavorite,isLiked}],nextCursor,hasMore}`。
- `seed`（可选，uint32）是 **2026-10-10 加的会话种子**：同一个 App 会话内复用同一个值（含翻页），
  下拉刷新换新值 → 服务端在分数分层内换序，**每次启动看到的推荐流不同**（`hg_server/docs/c04-feed.md` §5.10）。
  ⚠️ 服务端**只有首页看它**，翻页以游标内嵌的种子为准；不传 = 服务端不打散（老行为）。
- **返回「剧」不是「集」**；客户端**一集播完即本集循环**（2026-10 二次口径：推荐流既不剧内连播、也不自动换剧，
  换剧只由手动上滑触发），剧内连播只在播放页链路使用 `nextEpisodeId`。
- ⚠️ **起播集是 `firstEpisodeId`**（缺失才降级 c03 详情）；`resumeEpisodeId`/`resumeProgressMs` 是服务端的续播位，
  **推荐流不消费**（2026-10 产品口径，续播只由剧详情「继续观看」/观看历史触发）—— 见 `docs/specs/feed_home.yaml` 的 `states.ready_playing`。
- **不含播放地址**：文档建议对「当前可视 + 后 2 条」并发预取 `c05` 凭证（不是 20 条）。
- 已看过的剧**降权不排除**（`progress/duration > 0.9` 强降权）；未登录走无个性化排序。
- `hasMore:false` 时 App 显示「没有更多了」——**文档明确不做循环推荐**。
- `reason` 是给 App 做**曝光埋点**用的（首版是否上报待定）。
- 错误码：`20701` 游标格式非法。

### c05-play（最重要）
- 凭证响应（可播）：`{episodeId,epNo,durationMs,playUrl,expiresAt,canPlay:true,nextEpisodeId,paywall:null}`；
  **不可播**：`{...,playUrl:null,expiresAt:null,canPlay:false,paywall:{dramaId,dramaTitle,priceCoin,coinBalance,vipPlan:{id,name,days,priceCents}}}`。
  ⚠️ 响应**不含 `isFree`**——App 判断能不能播**只看 `canPlay`**。
  ⚠️ **付费墙是 `code:0` 的正常状态**，绝不能弹错误 toast。
- `nextEpisodeId` = 该剧中 `epNo` 更大且**已上线已过审**的最近一集；最后一集 `null` → App 显示「已看完」；
  它**不代表能播**（下一集可能仍要付费，照常过闸门）。
- 闸门顺序：`isFree` → VIP（实时比 `vipExpireAt`）→ `EpisodeUnlock` 存在 → 付费墙。
  **VIP 观看不写解锁记录**，VIP 到期后这些集**立刻恢复需付费**；金币解锁**永久有效**。
- 播放链路：`playUrl` 指向**本服务的 playlist 接口**（不是 CDN 直链）；
  服务端读 COS 的 m3u8 → 把切片行改写成带签名的绝对地址 → 下发；**服务端不碰视频流**。
- **播放器侧硬约束**：
  - m3u8 与密钥请求**不带 `Authorization`**，凭证只能在 query（App 不能强制给播放器塞鉴权头）；
  - 密钥是 **16 字节裸二进制 + `application/octet-stream`**，不是 base64/JSON；
  - m3u8 里的密钥 URI 已由服务端替换好，**播放器会自动请求，App 不要预取**；
  - **playlist 带 `no-store`，不要缓存**；每次重新拉 playlist 都会**重跑闸门**（会员到期后拖进度条被拦是正确的）；
  - token/凭证 **2 小时**有效；切片 URL 签发后 2 小时内不再校验 → 「当前集能看完、下一集重过闸门」；
  - 未加密的集请求密钥 → `20806`。
- 进度上报：`{dramaId,episodeId,progressMs,durationMs}`；**服务端同 `(userId,dramaId)` 3 秒内静默丢弃**（返回成功但不落库）；
  校验 `episodeId` 属于该 `dramaId`、`0 ≤ progressMs ≤ durationMs`、`durationMs > 0`，否则 `10001`；
  **上报刻意不校验可播性**。「是否看完」由**客户端**按 `>0.9` 判定。
- 观看历史：**每剧一条**（`UNIQUE(userId,dramaId)`），游标分页，顶层 `list`；删单条/清空都幂等。
- 错误码：`20801` 集不存在或已下架 · `20802` 视频未就绪（**App 显示「视频处理中」而非报错**）· `20803`（文档建议删除，目前无使用点）·
  `20804` 播放 token 无效 · `20805` 密钥 token 无效 · `20806` 未加密却请求密钥 · `20807` 播放列表改写不完整。
  ⚠️ **`20804–20807` 还没写进 `error-code.ts`**（后端待补，见 `c05-play.md:8-31`）。

### c06-interaction
- 维度：**收藏=剧 / 点赞=集 / 评论=集（各集独立）/ 点赞评论=评论**；「收藏某集」产品上不存在。
- 写接口**返回变更后的最新计数**，App 直接用它更新 UI，不用再拉列表。
- 评论列表：游标分页、只返回 `status=NORMAL`、软删除不物理删；**MVP 只做一级评论**
  （`parentId` 字段保留但**前端不展示回复入口**）。
- 敏感词：`REPLACE` 替换成 `*` 正常发布；`BLOCK` 拒绝 `20901`；评论开关 `comment_enabled=false` → `20908`；
  长度上限读 `sys_config.comment_max_length`（超限 `20906`）。
- 防重复：举报重复 → `20903`（服务端靠唯一索引，App 不用自己防）；**不能举报自己** `20904`;
  点赞/评论/评论列表三处都要过**双层可见性**（集级 + 剧级）否则 `20907`。
- 收藏列表：**页码分页**、返回完整剧卡片；**剧下架后收藏记录仍在、列表不展示，重新上架恢复**（App 别本地删）。
- 错误码：`20901` 内容违规 · `20902` 评论不存在或非本人 · `20903` 重复举报 · `20904` 举报自己 · `20905` 举报目标不存在 ·
  `20906` 评论超长 · `20907` 内容不可见 · `20908` 评论功能关闭。

### c07-trade
- mock 支付**走完整状态机** `CREATED → PAID → 发货`，同事务、幂等（连点只生效一次）。
- VIP 续费是**在现有到期时间上叠加**天数；金币解锁**永久**；金币**永不过期、不可提现、不可转赠**。
- `POST /trade/unlock {episodeId}` → `{unlocked:true,coinCost,balance}`；
  **价格以服务端 `drama.episodePriceCoin` 为准，App 绝不传价格**。
  已免费 `21003` / VIP `21004` / 已解锁 → 幂等或 `21002`；余额不足 `21001`；
  集不可播 `21005`；订单非本人 `21006`。
- 金额字段是**分**（`priceCents`/`amountCents`），App 展示要 /100；`days` 是快照。
- 错误码：`21001`–`21009`。⚠️ **`GET /orders`、`/coin-ledger` 的分页与字段结构文档未定义**。

### c08-search
- 搜索只匹配 `title`/`description`（**不搜演员/创作者**）、只搜已上线已过审；排序 =
  标题完全匹配 > 标题前缀 > 播放量。
- 关键词为空/命中 BLOCK 敏感词 → 返回空结果且**不记历史**；历史去重、**服务端上限 20 条**。
- 热搜词是**运营手工配置**，不是统计结果。
- 限流 30/分，超限 `21101`（注意：搜索限流是 `21101`，注册/登录是 `20006`）。
- 错误码：`21101` 搜索频繁 · `21102`。

---

## 四、明确**不存在**的能力（App 不要照有来设计）

已逐字读完 c01–c08 + 总纲，以下**全文 0 处**：

| 能力 | 结论 |
|---|---|
| 清晰度 / 多码率 / 分辨率 | ❌ 不存在，每集只有一路 m3u8 |
| 下载 / 离线缓存 / 预下载 | ❌ 不存在；且切片是短时效签名 URL |
| 投屏 / 弹幕 / 倍速 / 分享（除邀请码） | ❌ 不存在 |
| 广告 / 签到 / 任务 / 看广告得金币 | ❌ 不存在 |
| **C 端 banner / 运营位接口** | ❌ **不存在**（banner 只有后台维护口 `b03-content.md:247`）→ **决策 D6（2026-10-05）：本期不做，后端也不实现，优先级最低**；首页不做轮播、启动页用本地静态图 |
| App 启动配置 / 功能开关下发 | ❌ 不存在（`sys_config` 只在写接口内被消费） |
| 消息通知 / 推送下发 | ❌ 只有 `pushToken` 上报，无下发接口 |
| 评论二级回复（展示层） | ❌ MVP 不做（字段保留） |
| 头像上传 | ❌ 本期不做，用预设头像 |
| 试看前 30 秒 | ❌ 未定且 MVP 建议不做（需服务端加字段） |
| 退款 / 订单超时关闭 / 充值优惠档 / 金币提现转赠 | ❌ 不做（`bonusCoin` 字段预留） |
| 搜索联想补全、分类频道、feed「不感兴趣」 | ❌ M2/M1 之后 |
| 实名 / 青少年模式 / 客服工单 | ❌ 文档未定义 |

---

## 五、契约缺口清单（做 App 前要么补后端、要么产品砍掉）

1. ~~**C 端无 banner 接口** → 首页轮播 / 启动页运营图做不了。~~ **已决策关闭（D6，2026-10-05）**：
   C 端不做运营位，后端不实现该接口，banner 优先级降到最低；启动页用本地静态图，首页不做轮播。
2. **`rankings`/`tags`/`categories` 响应字段未定义** → App 无法定模型，需后端补契约。
3. **`GET /trade/orders`、`/trade/coin-ledger` 字段与分页未定义** → 钱包页/订单页先按最小字段估。
4. **c05 的 `20804–20807` 未加入 `error-code.ts`** → 后端补齐前，这几类失败会落到通用码。
5. **c02–c08 全部未实现** → App 联调前必须补后端；`c01-auth` + `upload/sts` 现在就能联。
6. ~~无「批量解锁」接口~~ **已决策关闭（D7，2026-10-05）**：不做批量接口，把"批量语义"交给 VIP
   （付费墙主推会员）；`POST /trade/unlock` 保持单集语义。
   ⚠️ 2026-10 追加：「连播到付费集前轻提示」已随产品口径整块移除 —— 客户端不再预取 `nextEpisodeId`，
   撞墙前无任何提示，下一集是付费集时由连播切过去后的付费墙承接。
