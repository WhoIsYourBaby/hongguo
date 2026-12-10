# 页面设计规格 · 索引

> 本目录按 `page-design-spec` 技能的 schema 产出页面设计规格。
> **规格只约束功能、信息、状态、交互与导航**；视觉表现由外部设计系统决定（见 `scope.design_system`）。
> ✅ **视觉设计系统已定（2026-10-05，D12）**：夜魅 22/22 页视觉稿固化在
> [`../../design/od/`](../../design/od/README.md)，使用规则见 D17–D20。
> 但**规格仍然只写功能**，不写颜色/字体/间距/圆角 —— 视觉以 `design/od/` 为准，两者职责不同。
>
> **首版范围（D3 已定）**：23 份规格中 **22 份进首版**，`user_invite` 延后
> → 正式清单与交付批次见 [06-首版范围清单](../06-v1-scope.md)；
> 技术落地（GetX 分层 / Dio 拦截器 / 播放器约束）见 [05-技术选型](../05-app-tech-decisions.md)；
> 视觉稿的逐页 brief（夜魅 × Open Design）见 [07](../07-yemei-od-briefs.md)。

## 约定

| 项 | 约定 |
|---|---|
| 表单 | 必须含 `document / scope / redesign_principle / user_goal / entry_and_context / data_model / page_structure / states / interactions / navigation / acceptance_criteria / assumptions / open_questions` |
| 文件名 | `<page_id>.yaml` |
| 事实来源 | 只写 `hg_server/docs/` 已定义的契约；文档没写的进 `assumptions` 或 `open_questions`，不编造 |
| 状态覆盖 | 至少 初始 / 加载 / 成功 / 空 / 错误；页面确实没有某状态时在 `states` 里显式说明 |
| 视觉 | 不得出现颜色、字体、间距、圆角、阴影、图标等旧视觉约束 |

## 已产出（23）—— 规划页面位 25 个，**全覆盖**

### 核心链路（11）

| page_id | 页面 | 对应页面地图 | 状态数 | 验收条数 | 备注 |
|---|---|---|---|---|---|
| [feed_home](feed_home.yaml) | 推荐流（沉浸式首页） | B1 | 16 | 15 | **D1 已定：全屏沉浸**；预取「当前 + 后 2 条」；`hasMore:false` **不做循环推荐**；D15 不做埋点 |
| [app_splash](app_splash.yaml) | 启动页 | A1 | 7 | 8 | **D6 已定：本地静态图**，不请求 banner；无 token 不发请求；`20003` 静默转匿名（D4） |
| [user_login](user_login.yaml) | 登录 | A2 | 7 | 8 | 无刷新 token；`20002` 不区分用户不存在/密码错 |
| [user_register](user_register.yaml) | 注册 | A3 | 7 | 7 | 邀请码填错**拒绝注册**（20007）；注册即登录态 |
| [user_profile_home](user_profile_home.yaml) | 个人中心 | E1 | 10 | 10 | 匿名可进；头像用预设；`isVip` 只信服务端；**原设置页已整页并入（2026-10-12）** |
| [content_drama_detail](content_drama_detail.yaml) | 剧详情 | B5 | 7 | 12 | **无评论区**；选集用 `episodes` 数组；`totalEpisodes` 仅供参考 |
| [play_episode_picker](play_episode_picker.yaml) | 选集面板 | C2 | 6 | 6 | 集号可能不连续；锁标记只信 `canPlay` |
| [play_player](play_player.yaml) | 播放页 | C1 | 14 | 19 | 播放列表不可缓存；凭证过期自动重签；已看完判定在客户端；**D7 配套：撞墙前不给任何轻提示（2026-10 移除）**；**首集起播（只给 dramaId，不消费观看记录）+ 整页兜底态** |
| [play_paywall_sheet](play_paywall_sheet.yaml) | 付费墙提醒卡（播放页/推荐流**公共组件**） | C3 + C4 | 11 | 12 | 付费墙是 `code:0` 的业务状态；**D7 已定：主推会员、不做批量解锁**；**一次点击即解锁（无二次确认）**；**卡内无关闭出口** |
| [trade_vip_plans](trade_vip_plans.yaml) | 开通会员 | C5 + C7 | 10 | 8 | mock 支付仍走完整状态机；续费是**叠加** |
| [trade_coin_recharge](trade_coin_recharge.yaml) | 金币充值 | C6 + C7 | 9 | 8 | 到账含赠送；失败重试**复用同一订单号** |

### 浏览与资产（5）

| page_id | 页面 | 对应页面地图 | 状态数 | 验收条数 | 备注 |
|---|---|---|---|---|---|
| [content_drama_list](content_drama_list.yaml) | 剧场（剧库） | B2 | 9 | 9 | 筛选变化必须回第 1 页且**丢弃迟到响应**；卡片点击只传 `dramaId`（首集起播） |
| [content_ranking](content_ranking.yaml) | 榜单 | B3 | 6 | 6 | 四个 Tab **各自独立请求**；客户端不重排；5 分钟缓存是正常的 |
| [content_search](content_search.yaml) | 搜索 | B4 | 9 | 9 | 无联想补全；空词/屏蔽词不记历史；限流 `21101` 单独处理 |
| [interaction_favorites](interaction_favorites.yaml) | 我的收藏 | E2 | 9 | 8 | 剧维度；下架剧不展示但**不得本地删记录**；卡片点击只传 `dramaId`（首集起播） |
| [play_watch_history](play_watch_history.yaml) | 观看历史 | E3 | 10 | 9 | 每剧一条；游标不透明；点击条目要带 `startPositionMs` |

**合计：216 个页面状态 · 208 条验收标准 · 88 个待确认项（其中首版 22 份规格）。**

> 计数口径：`states:` / `acceptance_criteria:` / `open_questions:` 下的**列表项个数**。
> 改规格时记得同步这两处数字（本轮核对发现此前已漂：`feed_home`、`app_splash`、`content_drama_detail` 等 5 行）。

### 互动与账号收尾（7）

| page_id | 页面 | 对应页面地图 | 状态数 | 验收条数 | 备注 |
|---|---|---|---|---|---|
| [interaction_comment_sheet](interaction_comment_sheet.yaml) | 评论面板 | I1 | 16 | 10 | **只做一级评论**；REPLACE 词由服务端替换；20908 关闭态 |
| [interaction_report_dialog](interaction_report_dialog.yaml) | 举报弹窗 | I2 | 8 | 7 | 三类目标；重复举报 20903 **视为已受理**而非报错 |
| [account_feedback](account_feedback.yaml) | 意见反馈 | A5 | 12 | 9 | ≤3 图/≤5MB；`sts` 直传 COS；**上传中禁止提交** |
| [account_settings](account_settings.yaml) | 设置（**已并入个人中心**） | A4 | 5 | 6 | ⚠️ 2026-10-12 **整页并入 `user_profile_home`**（`/settings` 已删，本文件只留作功能条目来源）；登出**只清本地**；清缓存不得清凭证；不出现注销/头像/找回密码 |
| [user_invite](user_invite.yaml) | 邀请好友 | E6 | 7 | 6 | **D3：不进首版**（延后）；只展示邀请码，无战绩与奖励接口 |
| [trade_coin_wallet](trade_coin_wallet.yaml) | 金币钱包 | E4 | 8 | 8 | 流水四种类型；未知类型展示原文；不出现提现/转赠 |
| [trade_order_list](trade_order_list.yaml) | 我的订单 | E5 | 12 | 8 | 仅 CREATED 可继续支付；金额分转元；不出现退款/取消订单 |

### 覆盖到的四条链路

1. **观看链路**：**沉浸式首页（一屏一剧、进入即播、上滑换剧）** → 剧详情 → 选集 → 播放 → 剧内连播/已看完
2. **付费链路**：撞付费墙 → 金币解锁 / 开通会员 / 余额不足充值 → 回来续播
3. **发现与资产链路**：剧场/榜单/搜索 **点击剧卡片 → 播放页（首集起播）**；收藏与历史 → 继续观看。
   ⚠️ 产品口径 2026-10-09：这四处（含我的收藏）**不再经剧详情中转**，只给 dramaId，
   由播放页取 c03 详情的**第 1 集**起播、起播位 0 —— 这四处**不消费观看记录**
   （`play_player.yaml` 的 `first_episode`）；续播只留剧详情主按钮与观看历史两个显式入口。
   剧详情页现状入口 = 推荐流信息区的集数文案按钮（「第 N 集 / 共 M 集」，2026-10 文案收敛前
   是「剧集详情」）（+ 分享链接落地）
4. **账号与互动链路**：登录注册 → 个人中心 → 评论/举报/反馈/邀请/钱包/订单 → 通用项
   （清缓存/关于与版本号/用户协议，2026-10-12 由原「设置」页整页并入个人中心）

### 规格里已固化的横切规则（各页一致）

| 规则 | 说明 |
|---|---|
| 错误文案 | 一律优先用服务端 `message`；客户端只把错误码映射到 UI 位置 |
| `20003` / `20004` | 全局横切：清本地凭证 → 切未登录态 → 跳登录；不允许各页自行实现 |
| 付费墙 | 是 `code:0` 的业务状态，**绝不弹错误 toast** |
| 空值 | 一律按显式 `null` 处理，不写「字段缺失」分支 |
| 金额 | 服务端一律「分」，展示层统一除以 100 |
| 幂等 | 收藏/点赞/取消/删除/支付重试都复用同一动作，不引入客户端幂等 key |

### 校验方式

每份规格都用 `js-yaml` 做过结构校验：顶层 13 个字段齐全、`states` 必须含 `id/trigger/required_behavior`、
`interactions` 必须含 `trigger/behavior/feedback`、`page_structure` 必须含 5 个字段、`navigation` 必须含
`action/destination`，且不得出现颜色/字体/间距/圆角等旧视觉约束（当前 9/9 通过）。

## 待产出：无

规划里的 **25 个页面位已全部覆盖**（23 份规格，含 2 处刻意合并：付费墙+解锁确认合成一份；
支付结果并入 VIP 与充值两条流程）。

**已取消，不再产出**：`play_batch_unlock` —— **D7 已定（2026-10-05）：不做批量解锁**，
批量语义由 VIP 承担（付费墙主推会员）。⚠️ 2026-10：撞墙前的「下一集需要解锁才能继续观看」轻提示
与付费卡内的「暂不解锁，返回播放」出口均已移除。

> 技术落地（目录分层、拦截器、播放器约束与风险）见 [05-技术选型与落地约定](../05-app-tech-decisions.md)。

## 已知会影响规格落地的契约缺口（后端补齐后需回改规格）

| 缺口 | 影响哪些规格 |
|---|---|
| `rankings` / `categories` 响应字段与 `sort` 取值未定义 | 榜单、剧场（`sort` 仍保留在接口层，只是无 UI 入口） |
| `tags` 响应字段未定义 | 剧详情（`dramas/:id` 的 `tags[]` 仍渲染标签胶囊）；剧场页仅不再传 `tagId`、不再调 `/content/tags` |
| `orders` / `coin-ledger` 响应字段与分页参数未定义 | 我的订单、金币钱包 |
| `search/history` 响应字段未定义 | 搜索 |
| `account/feedback` 响应字段未逐字段定义 | 意见反馈 |
| 评论列表项完整字段（是否含头像/`isLiked`）未逐字段定义 | 评论面板 |
| c05 缺 `20804–20807` 错误码 | 播放页的错误文案分支 |
