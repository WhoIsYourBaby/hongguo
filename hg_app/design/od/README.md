# 夜魅视觉稿（Open Design 产出）

> 这是 **Open Design「红果UI」项目产出的逐页视觉稿**，2026-10-05 由用户授权从
> `~/Library/Application Support/Open Design/namespaces/release-stable/data/projects/46985d78-…/`
> **逐字节复制**进本仓库（校验见 `MANIFEST.json`），目的是：可 diff、可回溯、可 code review、离线可读。
>
> ⚠️ **权威边界（重要）**
> - **视觉**以本目录的 HTML 稿 + `brand-spec.md` 为准；
> - **功能与行为**仍以 [`docs/specs/*.yaml`](../../docs/specs/00-index.md) 为准（状态、错误码、接口、验收标准）；
> - 两者冲突时**停下来上报**，不自行取舍。

## 一、怎么看

直接双击任意 `.html` 用浏览器打开即可（自我包含，无需构建）。建议入口：
**[`yemei-pages.html`](yemei-pages.html)** —— 22 页总览（夜魅 × Open Design · 逐页视觉稿）。

## 二、22 页清单（文件名 = `page_id` = 规格文件名）

| # | page_id | 页面 | 对应规格 | 开发批次 |
|---|---|---|---|---|
| 1 | `app_splash` | 启动页 | `specs/app_splash.yaml` | **B0 ✅ 已有实现（待按稿改 view）** |
| 2 | `user_login` | 登录 | `specs/user_login.yaml` | **B0 ✅ 同上** |
| 3 | `user_register` | 注册 | `specs/user_register.yaml` | **B0 ✅ 同上** |
| 4 | `account_settings` | 设置 | `specs/account_settings.yaml` | **2026-10-12 整页并入个人中心（`/settings` 已删）—— 视觉稿仅存档** |
| 5 | `content_drama_list` | 剧场（剧库） | `specs/content_drama_list.yaml` | B1 |
| 6 | `content_ranking` | 榜单 | `specs/content_ranking.yaml` | B1 |
| 7 | `content_drama_detail` | 剧详情 | `specs/content_drama_detail.yaml` | B1 |
| 8 | `content_search` | 搜索 | `specs/content_search.yaml` | B4 |
| 9 | `feed_home` | 沉浸式推荐流 | `specs/feed_home.yaml` | B2 |
| 10 | `play_player` | 播放页 | `specs/play_player.yaml` | B2 |
| 11 | `play_episode_picker` | 选集面板 | `specs/play_episode_picker.yaml` | B2 |
| 12 | `play_watch_history` | 观看历史 | `specs/play_watch_history.yaml` | B2 |
| 13 | `play_paywall_sheet` | 付费墙 + 解锁确认 | `specs/play_paywall_sheet.yaml` | B3 |
| 14 | `trade_vip_plans` | 开通会员 | `specs/trade_vip_plans.yaml` | B3 |
| 15 | `trade_coin_recharge` | 金币充值 | `specs/trade_coin_recharge.yaml` | B3 |
| 16 | `trade_coin_wallet` | 金币钱包 | `specs/trade_coin_wallet.yaml` | B3 |
| 17 | `trade_order_list` | 我的订单 | `specs/trade_order_list.yaml` | B3 |
| 18 | `user_profile_home` | 个人中心 | `specs/user_profile_home.yaml` | B4 |
| 19 | `account_feedback` | 意见反馈 | `specs/account_feedback.yaml` | B4 |
| 20 | `interaction_favorites` | 我的收藏 | `specs/interaction_favorites.yaml` | B4 |
| 21 | `interaction_comment_sheet` | 评论面板 | `specs/interaction_comment_sheet.yaml` | B4 |
| 22 | `interaction_report_dialog` | 举报 | `specs/interaction_report_dialog.yaml` | B4 |

每页还有同名 `<page_id>.artifact.json`，其 `metadata` 里回填了 `brief`（`docs/07` 的小节）、
`spec`（规格文件）、`designSystem`、`pageName` —— **可直接当作"稿 ↔ 规格"的映射表**。

## 三、`brand-spec.md` 是什么

Open Design 会话归纳出的**夜魅视觉令牌规格**：6 核心 + 6 扩展令牌（含 OKLch 等值）、字体栈、
5 条视觉规则（层次/对比度/圆角分档等）。

⚠️ **它是"归纳描述"，与实际稿子存在偏差** —— 例如它说卡片圆角 16px，而 22 页实测 12px 用了 91 次
（16px 只 31 次）；它登记的 15 个变量里有 3 个（`--bg/--fg/--border`）稿子从未使用，
而稿子实际在用的 13 个变量（`--mono`、`--serif`、`--shade`、`--scrim`、`--hairline`…）没登记。
**完整差异见 [`docs/08-design-audit.md`](../../docs/08-design-audit.md)**，theme 对齐以那份审计结论为准。

## 四、没复制进来的东西（避免误用）

**源项目目录下**（不是本目录）还有 **5 个旧页**：`index.html`（夜魅·短剧首页）、`play.html`、`play-list.html`、
`play-sheet.html`、`user.html` —— 它们是**第一次视觉探索**，IA 是"5 Tab（含任务/书架）+ 分享"，
**与已定决策冲突**（D2 是 4 Tab；任务/分享后端没有接口）。

> ✅ **已拍板作废（[D19](../../docs/01-app-product-and-pages.md)，2026-10-05）**：
> 这批旧稿**确认作废**，不得作为参照，也不要再去 Open Design 项目里取用。
>
> ✅ **「6 个旧页」已更正为 5（2026-10-05 复核）**：回源项目实测
> `28 个 html = 22 页 + yemei-pages.html + 5 个旧页`；源目录中**不存在第 6 个旧 html**。
> 原「6 个旧页」的说法有误。

## 五、对稿子的本地改动（与源项目不再逐字节一致）

下面七处是**本仓库内的行为/文案修正**，不是 Open Design 的原始产出（其中两处在同一个文件）。
`MANIFEST.json` 的 `bytes` / `sha256_16` 已按改动后的文件**同步重算**（52 条全部可校验）；
除这**六份文件**外，其余文件仍与源项目逐字节一致。

| 文件 | 改动 | 依据 |
|---|---|---|
| `play_player.html` | 移除「剧集结束浮层」（`#endOverlay` 及其 CSS / JS）：本集播完**不弹任何浮层**，`nextEpisodeId` 非 null 时直接连播下一集，为 null 时停在结尾（仅控制层「已看完」胶囊） | [`specs/play_player.yaml`](../../docs/specs/play_player.yaml) 的 `page_structure.episode_end` / `states.ended`（产品口径 2026-10） |
| `play_player.html` | 互动栏按规格收敛：删掉第 5 颗「更多（举报）」按钮，并把顺序改成**收藏 → 评论 → 点赞 → 选集**；连带的「更多」面板与举报弹窗（标记 / CSS / JS）一并移除 | 同上规格的 `page_structure.side_actions`（产品口径 2026-10） |
| `yemei-pages.html` | 总览页里 `play_player` 的一句话说明同步去掉「剧集结束浮层」 | 同 `episode_end` |
| `content_drama_list.html` | 卡片点击的 toast 与 `aria-label` 由「进入剧详情」改为**进入播放页（首集起播）**（仅文案，无视觉改动） | [`specs/content_drama_list.yaml`](../../docs/specs/content_drama_list.yaml) 的 `navigation` / `interactions`（产品口径 2026-10-09） |
| `content_ranking.html` | 榜单行点击的 toast 同上 | [`specs/content_ranking.yaml`](../../docs/specs/content_ranking.yaml) 的 `navigation` / `interactions`（同口径） |
| `content_search.html` | 结果项点击的 toast 与导航注释同上；桩函数 `openDrama` 改名 `openPlay` | [`specs/content_search.yaml`](../../docs/specs/content_search.yaml) 的 `navigation` / `interactions`（同口径） |
| `interaction_favorites.html` | 卡片点击的 toast / 注释 / `aria-label` 同上；桩函数 `openDrama` 改名 `openPlay` | [`specs/interaction_favorites.yaml`](../../docs/specs/interaction_favorites.yaml) 的 `navigation` / `assumptions`（同口径） |

⚠️ 冲突裁决口径不变：**视觉以本目录的 HTML 稿为准，功能与行为以 [`docs/specs/*.yaml`](../../docs/specs/00-index.md) 为准**；
两者再冲突时**停下来上报**，不自行取舍。后续再改稿子，请照上表同样同步 `MANIFEST.json`。
