# 首版范围清单（D3 决策）

> **D3 已定（2026-10-05）**：首版包含**除「邀请好友」以外的全部页面**。
> 即：规划 25 个页面位 → 23 份规格，其中 **22 份进首版**，`user_invite` 延后。
>
> 本清单是开工与排期的唯一依据。规格细节见 [specs/](specs/00-index.md)，技术落地见
> [05-技术选型](05-app-tech-decisions.md)，后端任务见 [04-后端补齐清单](04-backend-gap-tickets.md)。

---

## 一、首版包含什么

> ⚠️ 本列（实现状态）是 c0x 交付前的快照，2026-10 起 c02–c08 均已实现、App 侧已全部接上；以 `CLAUDE.md` 与 `docs/specs/00-index.md` 为准。

| Tab / 形态 | 页面 | 规格 | 依赖后端 | 后端现状 |
|---|---|---|---|---|
| **启动** | 启动页 | [app_splash](specs/app_splash.yaml) | 无（本地静态图 + 静默校验资料） | 🟡 仅 c02 缺失 |
| **推荐 Tab** | 沉浸式推荐流 | [feed_home](specs/feed_home.yaml) | c04 + c05（预取凭证） | ❌ 未实现 |
| | 搜索（顶栏入口） | [content_search](specs/content_search.yaml) | c08 | ❌ 未实现 |
| **剧场 Tab** | 剧库（分类筛选；标签/排序 UI 已按 2026-10 产品口径移除） | [content_drama_list](specs/content_drama_list.yaml) | c03 | ❌ 未实现 |
| | 剧详情 | [content_drama_detail](specs/content_drama_detail.yaml) | c03 + c06（收藏） | ❌ 未实现 |
| **榜单 Tab** | 榜单（热播/飙升/新剧/完结） | [content_ranking](specs/content_ranking.yaml) | c03 | ❌ 未实现 |
| **我的 Tab** | 登录 / 注册 | [user_login](specs/user_login.yaml) · [user_register](specs/user_register.yaml) | c01 | ✅ 已实现 |
| | 个人中心 | [user_profile_home](specs/user_profile_home.yaml) | c02 | ❌ 未实现 |
| | 我的收藏 | [interaction_favorites](specs/interaction_favorites.yaml) | c06 | ❌ 未实现 |
| | 观看历史 | [play_watch_history](specs/play_watch_history.yaml) | c05 | ❌ 未实现 |
| | 金币钱包 | [trade_coin_wallet](specs/trade_coin_wallet.yaml) | c07 | ❌ 未实现 |
| | 我的订单 | [trade_order_list](specs/trade_order_list.yaml) | c07 | ❌ 未实现 |
| | 意见反馈 | [account_feedback](specs/account_feedback.yaml) | c02 + s01（sts ✅） | 🟡 图片上传可用，提交缺接口 |
| | 设置 | [account_settings](specs/account_settings.yaml) | c01（登出空实现） | ✅ 可用 · **2026-10-12 整页并入「我的」**（`/settings` 已删） |
| **播放（全屏覆盖）** | 播放页 | [play_player](specs/play_player.yaml) | c05 | ❌ 未实现 |
| | 选集面板 | [play_episode_picker](specs/play_episode_picker.yaml) | c03 + c05 | ❌ 未实现 |
| **付费（覆盖层）** | 付费墙 + 解锁确认 | [play_paywall_sheet](specs/play_paywall_sheet.yaml) | c05 + c07 | ❌ 未实现 |
| | 开通会员 | [trade_vip_plans](specs/trade_vip_plans.yaml) | c07 | ❌ 未实现 |
| | 金币充值 | [trade_coin_recharge](specs/trade_coin_recharge.yaml) | c07 | ❌ 未实现 |
| **互动（覆盖层）** | 评论面板 | [interaction_comment_sheet](specs/interaction_comment_sheet.yaml) | c06 | ❌ 未实现 |
| | 举报弹窗 | [interaction_report_dialog](specs/interaction_report_dialog.yaml) | c06 | ❌ 未实现 |

**合计 22 个页面/覆盖层。**

## 二、首版明确不做

| 不做的东西 | 原因 | 决策来源 |
|---|---|---|
| **邀请好友** | 后端无邀请奖励与统计接口，无激励机制时分享拉新价值有限 | **D3（本次）** |
| 批量解锁 | 批量语义交给 VIP；避免与会员自竞争、避免退款客诉 | D7 |
| C 端 banner / 运营位 | 后端不实现该接口，优先级最低 | D6 |
| 埋点上报 | 首版不做曝光/点击上报（feed 的 `reason` 仅透传） | D15 |
| 清晰度/多码率、下载离线、投屏、弹幕、倍速、分享、广告、签到任务、消息推送、搜索联想、评论二级回复、头像上传、实名/青少年模式、客服工单、退款、订单取消、金币提现转赠 | 后端契约里不存在（见 [02 第四节](02-app-api-contract-notes.md)） | 契约事实 |

---

## 三、按后端交付切四个批次（关键：不要等全部做完才联调）

| 批次 | 内容 | 前置 | 状态 |
|---|---|---|---|
| **B0 无依赖** | `core/`（network·router·storage·theme·constants·session·di）+ 4 Tab 主壳 + **启动页** + **登录** + **注册** + **设置** | 无 | ✅ **已完成（2026-10-05）**：`flutter analyze` 0 issue、`flutter test` 11/11 通过；登录/注册可真联调 c01<br>⚠️ 这 4 页仍是**按旧契约写的 view**，视觉落稿见 [09](09-agent-team-plan.md) 的 B0 返工任务 |
| **B1 内容可见** | 剧库、榜单、剧详情（+ 剧详情的收藏按钮先占位） | c03 交付 | ⬜ 等后端 |
| **B2 播放闭环** | 推荐流、播放页、选集、观看历史 | c04 + c05 交付 | ⬜ 等后端 |
| **B3 付费闭环** | 付费墙、开通会员、金币充值、金币钱包、我的订单 | c07 交付 | ⬜ 等后端 |
| **B4 账号互动** | 个人中心、意见反馈、我的收藏、评论面板、举报弹窗、搜索 | c02 + c06 + c08 交付 | ⬜ 等后端 |

> 建议：**后端按 c03 → c04 → c05 → c07 → c02 → c06 → c08 交付**，App 依序解锁 B1→B4。
> B0 已与后端完全并行完成；下一步能推进的是「等待 c03 交付」或「先用 mock 层预写 B1 页面」。

---

## 四、首版对后端的硬要求（不满足就会卡住 App）

1. **43 个 C 端接口待实现**：48 个里只有 5 个可用（c01 的 4 个 + `upload/sts`）。
   首版需要 c02/c03/c04/c05/c06/c07/c08 **全部**——首版范围一大，后端就是关键路径。
2. **c05 的错误码 `20804–20807` 必须补**（[04 的 T0-2](04-backend-gap-tickets.md)）：播放页的错误分支直接依赖它。
3. **5 处字段契约必须先补**（[04 的 T0-3](04-backend-gap-tickets.md)）：
   `categories`/`tags`/`rankings`/`orders`/`coin-ledger` 的响应结构未定义 → 对应 5 个页面无法定数据模型。
4. **后台必须同步补两块页面**（`b06-trade` / `b07-interaction`）：首版既然有支付与举报，
   线上就必须能**查订单、处理举报与评论**，否则出事只能改库。目前这两块在后台**零页面**。
5. **测试数据**：现在只有 **1 部剧 1 集**，而首版有榜单、搜索、剧场、推荐四类"发现型"页面
   → 至少需要 **15–30 部剧、每剧数集**，否则这些页面上线即空壳（见 [04 的 S6](04-backend-gap-tickets.md)）。
6. **联调开关**：注册限流 5 次/小时/IP 会挡住反复注册，本地设 `THROTTLE_REGISTER_LIMIT=10000`。

---

## 五、开工前还差的决定

| 编号 | 问题 | 状态 |
|---|---|---|
| ~~**D10**~~ | ~~目标平台~~ | ✅ **已定（2026-10-05）：只做 iOS / Android，不做 web**（播放器只需一套实现） |
| ~~**D11**~~ | ~~与后端排期~~ | ✅ **已定（2026-10-05）**：`c03 → c04 → c05 → c07 → c02 → c06 → c08`；App 依序解锁 B1→B4 |
| ~~**D12**~~ | ~~视觉规范 / 设计稿~~ | ✅ **已定（2026-10-05）**：夜魅 **22/22 页**视觉稿已固化在 [`design/od/`](../design/od/README.md)，审计见 [08](08-design-audit.md)；**使用规则**见 D17（实测优先）/ D18（设备框投影不进主题）/ D19（旧 5 页作废）/ D20（严格按 B1→B2→B3→B4） |

> 剩余待定项（**D5** 剧详情入口宽度、**D8** 字段契约——即 [04](04-backend-gap-tickets.md) 的 T0-3/S0-3）
> 可以在开工后一周内定，不阻塞 B1。**其余决策均已拍板**（见 [01](01-app-product-and-pages.md) §七）。

---

## 六、一页速览

```
首版 = 启动 + 登录注册 + 设置                ← 现在就能做（B0）
     + 推荐流 + 剧库 + 榜单 + 搜索 + 剧详情    ← 等 c03/c04（B1/B2）
     + 播放 + 选集 + 付费墙 + VIP + 充值      ← 等 c05/c07（B2/B3）
     + 钱包 + 订单 + 收藏 + 历史
     + 个人中心 + 反馈 + 评论 + 举报          ← 等 c02/c06/c08（B4）
不做 = 邀请好友（D3）、批量解锁（D7）、运营位（D6）、埋点（D15）
```
