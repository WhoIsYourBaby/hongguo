# 设计稿审计与开发前准备（第 08 篇）

> 背景：Open Design 已交付**全部 22 页夜魅视觉稿**（用户已授权复制进仓库，见
> [`../design/od/`](../design/od/README.md)）。
> 本文是**开工前的审计报告**：稿子覆盖度、与后端契约的一致性、令牌与数值实测，
> 以及"逐页开发 UI"要做的准备。
>
> **状态（写于 2026-10-05 的审计轮）：当时逐页 UI 开发尚未开始** —— 本轮只做固化与审计。
> 注：同日的 `f888266` 已落地 **B0 骨架**（`lib/core` + 4 Tab 主壳 + 启动/登录/注册/设置），
> 那是审计之外的骨架批次；与本文「**逐页视觉落稿**尚未开始」并不矛盾。

---

## 一、结论摘要

| 检查项 | 结果 |
|---|---|
| 页面覆盖度 | **22 / 22 页齐全**（另有 1 个总览页 `yemei-pages.html`） |
| 命名规范 | 文件名 **= `page_id` = 规格文件名**，`artifact.json` 回填了 `brief` / `spec` / `pageName` |
| 固化完整性 | 52 个文件、1,294,423 字节，**sha256 与源目录逐字节一致**（记录在 `design/od/MANIFEST.json`） |
| 契约一致性（画了后端不存在的能力？） | **0 处真命中**（4 处疑似全部为误报，逐条见第三节） |
| 令牌登记完整性 | ❌ **不足**：稿子实际用 25 个变量，`brand-spec.md` 只登记 15 个（其中 3 个完全没用） |
| 数值一致性 | ❌ `brand-spec.md` 的"圆角分档"与实测分布**冲突**（见第五节） |

**结论：可以进入逐页开发，但建议先做一次 `core/theme` 对齐**（一次改动、全站受益），
且对齐要以**实测值**为准，而不是 `brand-spec.md` 的归纳描述。

---

## 二、覆盖度与可追溯性

- 22 页 HTML 全部存在，命名与 `docs/specs/*.yaml` 一一对应；
- 每页 `artifact.json` 的 `metadata` 形如：
  ```json
  { "pageId": "feed_home", "pageName": "沉浸式推荐流",
    "brief": "docs/07-yemei-od-briefs.md#8",
    "spec": "docs/specs/feed_home.yaml",
    "designSystem": "夜魅（docs/07-yemei-od-briefs.md 1.1）",
    "generatedBy": "OpenDesign 会话产出（夜魅逐页视觉稿）" }
  ```
  → **稿 ↔ 规格的映射是稿子自带的可追溯链**，不需要我手工维护。
- 稿子里还带**契约注释与状态机**（例如 `feed_home.html` 的注释直接引用规格状态名，
  `trade_coin_wallet.html` 写明"契约硬线：金币永不过期…本页不出现任何提现/转账/赠与入口"），
  说明产出过程读过 `docs/07` 与 `docs/specs/`。

---

## 三、契约一致性审计（是否是"画得出来、做不出来"的稿子）

对 22 页全文扫描了后端契约里**不存在**的能力关键词：任务 / 签到 / 分享 / 下载 / 离线 /
清晰度 / 多码率 / 倍速 / 弹幕 / 投屏 / 关注 / 投币 / 礼物 / 青少年 / 注销 / 提现 / 转赠 /
退款 / 取消订单 / 消息通知 / 客服。

**4 处疑似命中，逐一核对后全部为误报**（原文引用）：

| 页面 | 疑似词 | 实际原文 | 判定 |
|---|---|---|---|
| `app_splash` | 离线 | `/* 模拟静默校验…离线 → network_timeout */` | ✅ 照规格写的分支 |
| `user_register` | 分享 | `/* 邀请码：来自分享链接时高亮（spec: initial 状态…）*/` | ✅ 契约允许的邀请码 |
| `trade_coin_wallet` | 提现 | `<!-- 契约硬线：…本页不出现任何提现 / 转账 / 赠与入口 -->` | ✅ **主动遵守契约** |
| `trade_coin_wallet` | 退款 | `var TYPE_TEXT = { …, REFUND: "退款", … }` | ✅ schema 里确有该枚举 |
| `user_profile_home` | 客服 | `var BLOCKED_WORDS = ["官方","客服","管理员"]` | ✅ 昵称屏蔽词示例 |

**没有发现"稿子画了、后端给不了"的界面元素。** 这是可以放心开工的最重要前提。

---

## 四、令牌审计：稿子 25 个变量 vs `brand-spec.md` 15 个

稿子实际使用的变量（按使用次数）：

| 变量 | 次数 | 值 | 在 brand-spec 里？ | 对 Flutter 的影响 |
|---|---|---|---|---|
| `--hairline` | **150** | `1px solid var(--line)` | ❌ | 已等价（我们用 BorderSide） |
| `--od-gap` | 110 | `8px` | ❌ | 间距刻度基准（我们目前 8/12/16/20 混用） |
| `--safe-b` | 87 | `env(safe-area-inset-bottom)` | ❌ | Flutter 用 `SafeArea` 覆盖 ✅ |
| `--serif` | 58 | `"Iowan Old Style",Baskerville,Georgia,"Songti SC","Noto Serif SC",serif` | ⚠️ 只在正文里描述、未登记变量名 | **必须补中文字体名**，否则中文标题丢失衬线意图 |
| `--mono` | 54 | `ui-monospace,"SF Mono",Menlo,monospace` | ❌ | **需补**：数字用等宽 + tabular figures |
| `--safe-t` | 35 | `env(safe-area-inset-top)` | ❌ | 同上 |
| `--shade` | 26 | `color-mix(in oklch, black 62%, transparent)` | ❌ | **需补**（Flutter 无 oklch 混色，要折算 sRGB） |
| `--sans` | 25 | `ui-sans-serif,-apple-system,"Segoe UI","PingFang SC",sans-serif` | ⚠️ 同上 | 补中文字体名 |
| `--od-cols` | 22 | （OD 外部注入） | ❌ | 忽略（OD 布局原语） |
| `--tabbar-h` | 4 | `64px` | ❌ | **底栏高度：B0 用的是 56，应改 64** |
| `--pull` / `--p` | 4 / 2 | （极少，OD 内部） | ❌ | 忽略 |
| `--scrim` | 3 | `color-mix(in oklch, var(--ink) 84%, transparent)` | ❌ | **需补**（弹层遮罩） |
| 12 个主令牌 | — | ink/surface/raised/quiet/text/muted/line/accent/accent-hover/accent-soft/silver/success | ✅ 已登记 | 与 B0 的 `YemeiColors` **一致** ✅ |

**`brand-spec.md` 登记但稿子从未使用**：`--bg`、`--fg`、`--border`（它们是 `--ink`/`--text`/`--line` 的别名）。
→ 结论：**以稿子实际变量为准**，别名不入 Flutter 主题。

### `core/theme` 待对齐清单（一次改完，全站受益）

| # | 动作 | 依据 |
|---|---|---|
| 1 | 新增 `mono` 数字样式（等宽族 + `FontFeature.tabularFigures()`），用于榜单名次、集数、播放量、金额 | `--mono` 54 次 |
| 2 | `YemeiTypography` 的 fallback 补中文名：`"Songti SC"`、`"Noto Serif SC"`、`"PingFang SC"` | `--serif` / `--sans` |
| 3 | 新增 `shade` 与 `scrim`（按 `color-mix(in oklch, …)` **折算 sRGB**）⚠️ 用于真实浮层/遮罩，**不含那 23 处设备框预览投影**（[D18](01-app-product-and-pages.md)） | `--shade` 26 次、`--scrim` 3 次 |
| 4 | 底栏高度 56 → **64**（⚠️ **落点在 `lib/modules/shell/shell_view.dart:118`，不在 `theme`**；`app_theme.dart` 里没有高度字段。另注：`--tabbar-h` 仅见于 `feed_home.html`，是**单页抽样**，落地时以整体观感复核） | `--tabbar-h: 64px` |
| 5 | 建立**间距刻度**（基准 8），把现在散落的 20/24/28 收敛到刻度上 | `--od-gap: 8px` |
| 6 | 建立**圆角阶梯**（按第五节实测分布） | 实测 |
| 7 | 正文颜色层级复核：brand-spec 说"正文一律 `--muted` 起步"，B0 的 `bodyMedium` 用的是 `text`<br>→ ✅ **已复核：维持 B0 的 `text`，不改**。实测 22 页的 `color:` 声明显示设计是**三层**：`--text` **517** 次（标题/强调/数字）· `--silver` **274** 次（**正文段落**，如 `content_drama_detail.html:380` 的 `.synopsis`）· `--muted` **425** 次（元信息/提示/字段标签/禁用）。若把 `bodyMedium` 改成 `muted`，正文层级将**没有任何 `--text` 入口**，塌掉三层结构。brand-spec 该句是归纳描述，按 **D17** 以实测为准 | 实测（本表来源已由 brand-spec 改为实测） |

---

## 五、数值审计：`brand-spec.md` 与实测稿子**不一致**

`brand-spec.md` 第四节第 4 条写的是"圆角按语义分档：小控件 8px、缩略图 10px、整块卡片 16px、设备框 28px"，
但 22 页实测的圆角分布是：

| 圆角 | 出现次数 | 说明 |
|---|---|---|
| **12px** | **91** | 最高频（卡片/容器主值） |
| 50% | 81 | 圆形头像与图标按钮 |
| 10px | 77 | 缩略图 |
| 999px | 70 | 胶囊标签 |
| 6px | 50 | 小徽标 |
| 2px | 47 | 进度条等 |
| 14px | 43 | 中等容器 |
| 16px | 31 | 大卡片（规格说的"整块卡片"） |
| 8px | 27 | ⚠️ **勘误**：原标注「按钮/输入框」是错的 —— 实为 `:where(a,button,[tabindex]):focus-visible`（**焦点环**）、`.fb-thumb`、`.sk-cell`、`.paywall-cover img`。**按钮与输入框实为 12px**（`user_login.html:110` `.btn`、`:255` `.input,.textarea`） |
| 18px | 23 | —— |
| 28px | 22 | 设备框 |
| `22px 22px 0 0` | 21 | **底部弹层**（B0 用的是 24） |

另：**渐变 79 处**、**阴影 23 次 `0 30px 80px var(--shade)`**（22 页各一次 + 总览页 1 次，疑为设备框投影）
+ 2 处 inset 描边阴影。而 `brand-spec.md` 说"只用 1px 分隔，不用重阴影"。

> `--shade` 与那 22 次大阴影需要确认用途：若它们是**桌面预览时给手机框的投影**，
> Flutter 里不该照搬；若是**弹层投影**，则应进主题。

**待确认的 3 件事 —— ✅ 已全部拍板（2026-10-05）**：

1. ✅ **以实测稿子为准**（[D17](01-app-product-and-pages.md)）：`brand-spec.md` 降为描述性参考；
   冲突时一律以本文第四/五节的实测值为准。
2. ✅ **那 22 次 `0 30px 80px` 是设备框预览投影，Flutter 不照搬**（[D18](01-app-product-and-pages.md)）。
   复核确认：23 处（22 页 + 总览页）**全部**落在 `@media (min-width:560px)` 的 `.app` 手机外框上，
   是桌面预览装饰 → **不进主题**。
   ⚠️ 但 `--shade` **令牌本身要保留** —— 另有 4 处真实 UI 用法：`content_drama_detail` 的
   `0 18px 34px`（浮层）、`content_ranking` 的 `0 1px 6px`、`play_player` 的 `0 14px 34px`
   （控件）与 `text-shadow:0 1px 4px`（压视频文字）。`--scrim`（3 处弹层遮罩）同样保留。
   → 即：**第四节的第 3 项照做**（折算 sRGB），只是那 23 处设备框投影不进主题。
3. ✅ **早期视觉探索稿确认作废**（[D19](01-app-product-and-pages.md)）：
   **5 个**旧页 —— `index` / `play` / `play-list` / `play-sheet` / `user` —— 已按决策不复制进仓库，
   并明确**不得作为参照**。
   > ✅ **「6 个」已更正为 5（2026-10-05 复核）**：回源项目实测
   > `28 个 html = 22 页 + yemei-pages.html + 5 个旧页`，源目录中不存在第 6 个旧 html。

---

## 六、逐页开发流程（等你发话后按此执行）

每页 6 步，可重复、可验收：

1. 读 `docs/specs/<page_id>.yaml` —— **功能契约一级来源**（状态、错误码、接口、验收标准）；
2. 读 `design/od/<page_id>.html` + `brand-spec.md` + 该页 `artifact.json`：抽区块结构、间距刻度、
   圆角档位、组件形态、文案；
3. **与规格冲突就停下来上报**，不自行取舍；
4. 落地 `state / logic / view` —— ⚠️ **分两种情况，不要一律套用**：
   - **B0 已落地的 4 页**（启动 / 登录 / 注册 / 设置）：`logic` 已按契约写好 → **只改 `view`**，不要重写 logic。
     ⚠️ 精确说：只有 `auth/login`、`auth/register` 是 **logic + state 三件套齐全**；
     `splash/`、`settings/` **没有 state 层**（只有 `SplashLogic` / `SettingsLogic`），照旧即可，不必补 state。
   - **B1–B4 的页面**（剧场/榜单/剧详情/推荐流/播放/付费/…）：**B0–B4 五批已落地，`logic`/`state` 已存在**（改动前先读 `docs/specs/` 对应页）；
     且按 [`05`](05-app-tech-decisions.md) 的硬约束，**网络调用只能出现在 `*_logic.dart`，view 不发请求**。
5. 验证：`flutter analyze`（0 issue）+ `flutter test` + **为该页新增 widget 测试**（覆盖加载 / 空 / 错误 / 未登录等关键态）；
6. 交付：该页 diff + **规格 `acceptance_criteria` 逐条对照表** + 可选截图，你确认后进下一页。

**顺序：✅ 已定（2026-10-05，[D20](01-app-product-and-pages.md)）——严格按批次 B1 → B2 → B3 → B4**，
不做「观感优先」。批次清单见 [`../design/od/README.md`](../design/od/README.md)。

> ⚠️ 这个顺序与后端强耦合：B1↔`c03`、B2↔`c04`/`c05`、B3↔`c07`、B4↔`c02`/`c06`/`c08`。
> 前端不能抢跑——到了某一批而后端模块没就绪，就只能停在 mock 上。

### 我做不到的部分（提前说明）

我**不能自己截图验收视觉**（没有设备在跑）。视觉最终确认需要：
① 你跑 `flutter run` 看；或 ② 允许我用 **web 目标仅作开发期预览**（D10 排除的是"上线支持 web"；
用它预览布局不影响结论，但**播放页在 web 上播不了**，只能看结构）。
