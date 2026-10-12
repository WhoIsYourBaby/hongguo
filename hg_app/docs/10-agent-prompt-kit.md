# 施工提示词工具包（配合 09 号分工方案使用）

> 用途：[09-智能体团队分工方案](09-agent-team-plan.md) 的**配套提示词**。
> 09 说「谁做什么、谁能并行」，本文说「怎么把这件事说给 agent 听」。
> 每个 prompt 都可直接复制粘贴。
> 生成日期：2026-10-05。

---

## 一、核心原则：文档是契约，提示词不是

**最重要的一条：不要在提示词里复述文档内容。**

| 做法 | 后果 |
|---|---|
| ❌ 把 `c05-play.md` 的接口规则抄进提示词 | 文档和提示词变成**两个事实来源**，改了一处另一处漂移，agent 不知道该信哪个 |
| ✅ 提示词只给**路径 + 题号 + 约束 + 验收** | 文档永远是唯一事实来源；提示词只负责「指向、划界、要证据」 |

提示词的任务是回答四个问题，而不是替文档说话：
1. **你只能动哪些文件？**（写域——防冲突）
2. **事实去哪个文件里找？**（指向契约）
3. **什么算做完了？**（验收——要可执行证据）
4. **什么绝对不能做？**（红线）

---

## 二、八个必备槽位

| # | 槽位 | 为什么必须 | 不写会怎样 |
|---|---|---|---|
| 1 | **角色与范围** | 一次只给一个模块 | agent 顺手把 c04 也写了，撞车 |
| 2 | **必读清单**（给路径 + 题号） | 让 agent 自己去读契约 | agent 凭常识猜接口形状 |
| 3 | **写域**（白名单 + 黑名单） | 并行的**唯一**保障机制 | 两个 agent 同时改 `app.module.ts` |
| 4 | **已就绪依赖** | 防止重造轮子 | 重写一个已经存在的 `canPlay()` |
| 5 | **任务**（指向题号，不复述） | 保持单一事实来源 | 文档改了提示词没改，行为不一致 |
| 6 | **验收**（命令 + 要求原始输出） | 「我认为应该能过」不是证据 | 拿不到可核验的完成信号 |
| 7 | **红线**（点名 2–3 条最易踩的） | 文档里的红线有 8 条，全抄会稀释注意力 | agent「顺手优化」破坏跨仓库契约 |
| 8 | **偏差处理 + 报告格式** | 防止**静默偏离** | 文档与代码冲突时 agent 自己改契约 |

### 槽位 8 是新手最容易漏的

agent 最大的失败模式不是「做不出来」，而是**做出来了但和你想的不一样，且不告诉你**。
所以必须显式给一条出口：

> 文档与代码冲突时：**停下来报告**，不要自行改文档、也不要自行改契约。

以及要求它在报告里回答：**「你没做的事有哪些？」**——静默遗漏比错误更危险。

---

## 三、旗舰范例：S1-3 c05-play

这是全项目最关键的模块，也是提示词该写多详细的标杆。

```
你是 hg_server 的 C 端播放链路实现者，本轮只做 c05-play 一个模块。

【必读，按顺序】
1. hg_server/docs/c05-play.md —— 接口契约，事实来源
2. hg_app/docs/09-agent-team-plan.md 的第二.2.2 节、第三节 S1、第四节 S1-3、第七节
3. src/modules/user/auth/ —— 参照它的目录组织与分层写法

【写域】只允许新建/修改：
  - src/modules/user/play/**
  - test/play.e2e-spec.ts（新增）
禁止修改：src/app.module.ts、src/common/**、prisma/schema.prisma、
  hg_server/docs/**、hg_app/**、.env
需要注册模块或修改契约 → 停下来告诉我，不要自己动。

【已就绪的依赖，直接复用，不要重写】
- src/common/access/can-play.ts —— canPlay() 纯函数，已实现且有单测，当前无消费方
- src/common/play/rewrite-playlist.ts —— 播放列表改写，b04 已在用
- src/common/play/cdn-url.ts、slice-url.ts —— 地址拼装
- src/common/storage/cos.service.ts —— 本地 CDN_BASE 为空 → 切片走 COS 预签名
- ⚠️ 错误码 **只有 `20801–20803` 已登记**；`20804–20807` **必须先做 S0-2**（见 09 第四节）。
  不要假设它们存在——未定义时 `tsc` 会直接报错
- ⚠️ 四步业务验收的 **b/c/d 依赖 S0-6**（剧 4485 追加的付费集 + 无币用户 + 会员到期用户）。
  **S0-6 未完成 → 停下来报我，不要自造生产库数据。**

【任务】实现 c05-play.md 里的 7 个接口，规则照抄文档。
以下三点最容易写错，必须逐条回到文档核对：
1. GET /play/playlist/:episodeId 与 /play/key/:episodeId 必须是 @Public() + query token
   —— 漏标 @Public 会永远返回 20003
2. 每次请求都要重跑闸门 + 双层状态校验；token.eid 必须等于路径 id
3. /play/key/:episodeId 返回 16 字节裸二进制 + application/octet-stream + no-store
另：GET /play/episodes/:id 的付费墙必须返回 code:0 + canPlay:false + paywall{}，
不是错误码。

【验收 —— 必须真实执行，贴原始输出】
1. npm run typecheck
2. npm run lint
3. npm run test
4. ⚠️ **不要执行 `npm run test:e2e`**（理由见下）。你只交付 `test/play.e2e-spec.ts` 文件本身。
5. 四步业务验收，逐条跑（**全部是服务器可观测断言，不要求真机播放**）：
   a. 匿名对**免费集**（现网 4485/7279）拿到 canPlay:true；playlist 每行切片都是**带签名的绝对 URL**，
      且 **`curl` 该地址得 HTTP 200**（用 curl 代替播放器 —— 这才是后端能自证的「可播」）
   b. 匿名对**付费集**拿到 canPlay:false + paywall.priceCoin（`code:0`，不是错误码）
   c. 把某用户 `vipExpireAt` 改成过去 → 该用户对付费集 canPlay:false，且 playlist 返回 `20801`
   d. 拿免费集的 token 去请求付费集的 playlist → `20804`
不接受「应该能通过」这类结论，每条都要贴命令与原始输出。

⚠️ **四步需要：你的模块已注册进 `src/app.module.ts` + 服务起在 `:3200`（`npm run start:dev`）。**
Lead 会在你交付后**立即注册**。若你发现还没注册 → **停下来报告并等待**，
**不要**自己改 `app.module.ts`，也**不要**伪造结论。

⚠️ **为什么不能跑 e2e（两个硬理由，别绕）**：
① e2e 用 `AppModule` 起应用（`test/content.e2e-spec.ts:7`），而**你无权改 `src/app.module.ts`**
   —— 模块由 Lead 统一注册。你现在跑**必然 404**，第 5 项根本不可执行。
② e2e 直连**远程生产 MySQL 与 COS**，且 `fileParallelism: false`。S1 是三路并行，
   同时跑会互相污染数据、互相破坏 `afterAll` 清理。
→ 若 e2e 跑不过，**不要**去改 `app.module.ts`、也**不要**伪造结论，**停下来报告**。

⚠️ b/c/d 三步依赖 **S0-6**（剧 4485 追加的付费集 + 无币用户 + 会员到期用户）。
**S0-6 未完成 → 停下来报我，不要自造生产库数据。**

【红线】（09 文档第七节全列，以下几条最容易踩）
- 播放列表与密钥是 @Public()，不能加 Authorization 头
- 不要给 drama_episode 的 Restrict 外键加级联删除
- 不要在 hg_server/ 跑 pnpm install；不要用 prisma migrate dev
- ⚠️ e2e 连的是**远程生产 MySQL 与 COS**：用例必须自带账号/数据，并在 `afterAll` 里清理干净
  （参照 `test/content.e2e-spec.ts` 的做法）。**但执行时机由 Lead 串行安排 —— 你自己不要跑。**

【偏差处理】
文档与代码冲突时：停下来，把「文档怎么说 / 代码实际怎样」列清楚报给我。
不要自行改文档，也不要自行改契约。

【交付报告格式】严格按此结构：
1. 改动文件清单（路径 + 一句话作用）
2. 验收证据（每条命令的原始输出片段）
3. 偏差与未决问题
4. 明确列出「我没做的事」（例如未注册 app.module.ts）
```

---

## 四、S1 另外两路

### S1-1 c03-content

```
你是 hg_server 的 C 端内容模块实现者，本轮只做 c03-content。

【必读】
1. hg_server/docs/c03-content.md —— 契约，事实来源
2. hg_app/docs/09-agent-team-plan.md 第二.2.2、第三.S1、第四.S1-1、第七节
3. src/modules/user/auth/ —— 目录组织与分层参照

【写域】只允许 src/modules/user/content/** 与新增的 test/user-content.e2e-spec.ts
禁止改：src/app.module.ts、src/common/**、prisma/**、docs/**、hg_app/**

【已就绪】src/common/access/can-play.ts 已实现（有单测、当前无消费方），直接复用。
c03 需要的 20601–20603 已登记；⚠️ c05 的 20804–20807 属 S0-2、**尚未登记**（本路用不到，但别以为已齐）。
【可见性口径已冻结，不许自创】whereVisible() = auditStatus=APPROVED 且 shelfStatus=ONLINE
【分页口径已冻结】页码型 {list,total,page,pageSize}，无 totalPages，越界夹取

【任务】实现 c03-content.md 的 5 个接口。三条最容易错：
1. GET /content/dramas/:id 绝不返回 videoUrl
2. 剧集列表只给 ONLINE 的集；未登录 isFavorite 为 null
3. ⚠️ totalEpisodes 可能大于实际可播集数（增量集未过审）——不要「顺手」补齐数组

【验收】跑 npm run typecheck / lint / test 并贴原始输出；
⚠️ **不要跑 `npm run test:e2e`** —— 你改不了 `src/app.module.ts`（Lead 独占），跑了必然 404；
且 e2e 直连远程生产库，必须由 Lead 串行执行。交付 `test/user-content.e2e-spec.ts` 文件即可。
另逐条验证：匿名拿 10 个分类；匿名 GET dramas 只返回已上线剧；
带 categoryId/tagId/sort 生效；4 种榜单都能返回。

【红线】见 09 文档第七节。e2e 直连远程库，自带数据 + afterAll 清理。
【偏差处理】冲突就停下报告，不要自行改文档。
【报告格式】改动文件 / 验收原始输出 / 偏差 / 我没做的事
```

### S1-2 c04-feed

```
你是 hg_server 推荐流模块实现者，本轮只做 c04-feed（1 个接口）。

【必读】
1. hg_server/docs/c04-feed.md —— 契约；打分公式在 §5.1（**按章节号引用**，别写行号：文档会增删）
2. hg_app/docs/09-agent-team-plan.md 第二.2.2、第三.S1、第四.S1-2、第七节

【写域】只允许 src/modules/user/feed/** 与 test/feed.e2e-spec.ts
禁止改：src/app.module.ts、src/common/**、prisma/**、docs/**、hg_app/**

【口径已冻结，不许自创】
- 可见性：APPROVED + ONLINE（与 c03 同一口径）
- 游标型分页：{list,nextCursor,hasMore}，游标是 base64 编码的**不透明串**（服务端口径见 `s00-common.md`）；客户端不得解析游标内容

【任务】实现 GET /api/user/feed。必须照抄 c04-feed.md §5.1 的公式与
起点权重 w1..w5 与 30 天半衰期，不要自己设计推荐算法。
四个关键点：返回「剧」不是「集」；游标在**内存候选池**上做而非数据库游标；
已看过**降权不排除**；filler **绝不进游标**。

【验收】跑 typecheck / lint / test 并贴原始输出；
⚠️ **不要跑 `npm run test:e2e`**（同 c03：你改不了 `app.module.ts`，且 e2e 须由 Lead 串行执行）；另验证：
游标连续翻页不重复；只有 1 部剧时首页 1 条且 nextCursor 为 null；
池为空返回空列表而不是造数据；hasMore 如实返回（不做循环推荐）。

【红线】见 09 文档第七节。e2e 直连远程库，自带数据 + afterAll 清理。
【偏差处理】冲突就停下报告。不要自行改打分公式。
【报告格式】改动文件 / 验收原始输出 / 偏差 / 我没做的事
```

---

## 五、App 侧 UI 施工（视觉稿是**必读**，不是可选参考）

### ⚠️ 前提：先做 theme 对齐，且必须单写者

`design/od/` 里有 **22 页视觉稿 + `brand-spec.md`**。开工前须先按
`hg_app/docs/08-design-audit.md` 第四节的 **`core/theme` 待对齐清单（7 项）** 改一次主题，
**一次改动、全站受益**。这一步占用 `lib/core/theme/**`，**同一时刻只能有一个 agent 做**。

### ⚠️ 最大的坑：`brand-spec.md` 与实测稿子**冲突**

`brand-spec.md` 是 Open Design 会话的**归纳描述**，不是实测值：

| 项目 | `brand-spec.md` 说 | 22 页实测 |
|---|---|---|
| 圆角 | 整块卡片 16px | **12px 用了 91 次**，16px 只 31 次 |
| 令牌登记 | 登记 15 个（其中 3 个从未被引用） | 稿子实际在用 **25 个** |

→ **以 `docs/08` 第四/五节的实测值为准**；有疑问**停下来上报，不自行取舍**。

### 权威边界（`design/od/README.md` 定义，**已由 D17–D20 拍板**）

| 层次 | 事实来源 | 冲突时 |
|---|---|---|
| **视觉** | `design/od/<page_id>.html` + `brand-spec.md` | 以 `docs/08` 第四/五节**实测值**为准（**D17**） |
| **功能与行为** | `docs/specs/<page_id>.yaml`（状态、错误码、接口、验收标准） | 规格为准 |
| 两者互相冲突 | —— | **停下来上报** |

**已拍板的四条**（详见 [01 的决策记录](01-app-product-and-pages.md)）：

- **D17** 实测稿子优先于 `brand-spec.md`
- **D18** 那 23 处 `0 30px 80px` 是**桌面预览的设备框投影，不进主题**；
  ⚠️ 但 `--shade`/`--scrim` **令牌保留**（另有 4 处真实浮层/文字阴影）——别顺手把 shade 删了
- **D19** 早期视觉探索稿 **5 页**（`index` / `play` / `play-list` / `play-sheet` / `user`）**作废**，不得参照
  - ✅ 已回源项目核实：源目录 28 个 html = 22 页 + 总览 + **5** 个旧页 → 原文档写的「6 个旧页」**有误，已更正为 5**
- **D20** UI **严格按 B1 → B2 → B3 → B4 串行**，不并行、不「观感优先」

### ⚠️ 下面这条提示词只用于「逐页 UI 任务」，**不要**用在 S0-5（theme 对齐）

S0-5 是**令牌层的一次性对齐**（`lib/core/theme/**` + `lib/modules/shell/**` 的底栏高度），
**没有「页」的概念** —— 不该要求它跑 `docs/08` §六 的 6 步逐页流程，也不该要求逐页 widget 测试。
S0-5 的验收口径：**7 项按实测值落地**（第 5/6 项只建刻度常量）**且给出可 grep 的证据** ——
`flutter analyze` 0 issue **不能作为判据**（一行不改也是绿的，见 09 第四节 S0-5）。

> 📌 `user_invite` **无视觉稿、不进首版（D3）**，不在本流程内 —— 所以是 **22 页视觉稿 / 23 份规格**。

### 提示词（逐页 UI 任务）

```
你是 hg_app 的 UI 实现者。本轮严格按 docs/08-design-audit.md 第六节的 6 步流程，
逐页把视觉稿落进 Flutter。

【批次纪律（D20）】
严格按 **B0 返工 → B1 → B2 → B3 → B4** 推进，**不并行、不跳批、不做「观感优先」**。
本轮只做我指定的这一页 / 这一批，不要把后续批次的内容一起写了。
（D20 原文只列 B1→B4；**B0 返工排在首位**，因为那 4 页仍是按旧契约写的 view。）

【必读】
一、功能契约（一级来源）
    hg_app/docs/specs/<page_id>.yaml —— 状态、错误码、接口、验收标准
二、视觉（必读，不是可选）
    hg_app/design/od/<page_id>.html —— 本页视觉稿（浏览器可直接打开）
    hg_app/design/od/<page_id>.artifact.json —— 稿↔规格映射
    hg_app/design/od/brand-spec.md —— 令牌归纳（⚠️ 见下方陷阱）
    hg_app/design/od/README.md —— 权威边界与 22 页清单
    hg_app/design/od/yemei-pages.html —— 22 页总览，建议先看
三、审计结论（数值以这里为准）
    hg_app/docs/08-design-audit.md 第四、五节
四、分层与选型
    hg_app/docs/05-app-tech-decisions.md（GetX + logic/view/state）
    lib/modules/auth/**、lib/modules/profile/** —— 已落地写法参照
    （⚠️ 2026-10-12：原 lib/modules/settings/** 已整页并入 profile/**，目录已删）

【⚠️ 陷阱：brand-spec.md 不可全信】
它是「归纳描述」，与实测稿子有冲突：
- 圆角：它说整块卡片 16px，实测 12px 用了 91 次（16px 只 31 次）
- 令牌：它登记 15 个，**其中 3 个（--bg/--fg/--border）稿子从未引用**；稿子实际在用 25 个
冲突时**以 docs/08 的实测值为准**；若仍无法判断 → 停下来问我，不要自行取舍。

【⚠️ 已拍板：设备框投影不进主题（D18）】
稿子里 23 处 `box-shadow:0 30px 80px var(--shade)` 全在
`@media (min-width:560px)` 的 `.app` 手机外框上，是**桌面预览装饰** → **不要**写进 Flutter。
但 `--shade` / `--scrim` 令牌本身**要保留**：另有 4 处真实 UI 用法
（content_drama_detail 浮层、content_ranking 细阴影、play_player 控件与压视频文字阴影）
与 3 处弹层遮罩。**不要因为「不照搬投影」就把 shade 整个删掉。**

【写域】只允许本页对应的模块目录 —— **目录名从 09 文档第四节的「page_id → 模块目录」对照表取，不要自创**。
禁止改：lib/core/**（含 lib/core/theme/**，属单写者）、pubspec.yaml、
  其他模块、design/od/**、docs/specs/**
需要新增路由或 Retrofit 接口 → 列清单交给我，不要自己改 lib/core/**
⚠️ 本轮**不要跑 build_runner**（会与其它 agent 的生成物冲突）

【任务：6 步流程，不要跳步】
1. 读 docs/specs/<page_id>.yaml —— 功能契约
2. 读 design/od/<page_id>.html + artifact.json + brand-spec.md，
   抽区块结构、间距刻度、圆角档位、组件形态、文案
3. 与规格冲突就停下来上报
4. 落地 state / logic / view
   ⚠️ **分两种情况，不要一律套用**：
   - **B0 已落地的 4 页**（`app_splash` / `user_login` / `user_register` / `account_settings`）：
     `logic` 已按契约写好 → **只改 `view`**，不要重写 logic。
     ⚠️ 精确说：只有 `auth/login`、`auth/register` 是 **logic + state 三件套齐全**；
     `splash/` **没有 state 层**，照旧即可，不必补。
     ⚠️ 2026-10-12：`account_settings` **已整页并入个人中心**（`/settings` 与
     `lib/modules/settings/` 都已删除）—— 改「清缓存 / 关于与版本号 / 协议 / 退出登录」
     去 `lib/modules/profile/`，别再找 `settings/`。
   - **B1–B4 的页面**（剧场/榜单/剧详情/推荐流/播放/付费/…）：
     `logic`/`state` **大多尚不存在，必须新建**。按 `docs/05` 的硬约束，
     **所有网络调用只能出现在 `*_logic.dart`，view 不发请求**。
     ⚠️ **例外：`user_profile_home`（`lib/modules/profile/`）** —— B0 已落地真实 view
     （匿名/登录两态、字段缺失如实显示「—」而非 0），它是第 4 个 Tab、**不是占位**。
     改稿时**只改 view + 新增 logic**，**不要重写已有的两态行为**。
5. 验证（见下）
6. 交付：diff + 规格 acceptance_criteria 逐条对照表

【本轮范围】后端接口尚未就绪的批次 → 用固定 mock 数据，不接真实接口。
**mock 必须全部收敛在单个文件里，文件名带 `mock`**（如 `theater_mock.dart`）——
后续批次要靠 `grep -rniE "mock" lib/modules/<本模块>/` **返回空**来判定「已切真实数据」，
散落在多处或改叫 `fixtures`/`FakeRepo`/`demoData` 都会让这个判据**假绿**。
字段形状参考 hg_app/docs/02-app-api-contract-notes.md。

⚠️ **两个例外，不适用「用 mock」**：
- **S1-5（B0 返工）的 4 页**已接真实 c01 接口（是当前唯一能真联调的链路）→ **保持真实调用，只改 view**；
- **`user_profile_home`**（`lib/modules/profile/`）已有 B0 真实 view → **只改 view + 新增 logic**，别退回 mock。

【验收】
1. flutter analyze → 必须 0 issue（当前基线就是 0）
2. flutter test → 通过
3. **为本页新增 widget 测试**，覆盖关键态：加载 / 空 / 错误 / 未登录
4. 规格 acceptance_criteria **逐条**对照表（哪条满足、哪条不满足）
5. 贴原始输出

【已知限制 —— 你必须如实说明】
你**不能自己截图验收视觉**（没有设备在跑）。所以：
- 视觉的最终确认由我来做，你只负责「结构、令牌、状态」层面与稿子对齐；
- 报告里明确写出「哪些视觉细节我无法自验」。

【偏差处理】文档与代码冲突 → 停下报告，不要自行改文档或改契约。
【报告格式】改动文件 / 验收原始输出 / acceptance_criteria 对照表 /
            偏差与未决 / 我没做的事 / 我无法自验的部分
```

---

## 六、独立验收者（不是实现者）

**验收必须由非作者执行**，否则等于自说自话。

```
你是独立验收者，不是实现者。你的产出是**判定**，不是代码。

【对象】<模块名> 的实现，位于 <写域路径>
【必读】<契约文档路径>；09 文档第四节中该任务的「验收」列；第七节红线

【你的权力】只读 + 运行命令。
禁止修改被审代码 —— 发现问题只报告，不代修。

【必须做】
1. 不要采信实现者的自述。从 git diff 开始自己读改动。
2. 逐条执行验收命令，记录原始输出。
   ⚠️ **`npm run test:e2e` 需先向 Lead 申请串行窗口**（它直连远程生产库，不可与开发并行）；
   且模块 e2e 要等 Lead 注册完 `app.module.ts` 才有意义。
3. 对每条验收标准**各造一个反例**，例如：
   - 播放接口：主动去掉 @Public 看是否真的会挂（确认测试有牙齿）
   - 越权：用 A 用户的 token 访问 B 用户的数据
   - 边界：空列表 / 只有 1 条 / 游标到底
4. 检查红线有没有被踩（改共享文件、跑 pnpm install 等）

【产出格式】
- 判定：**通过 / 不通过**（不许写「基本通过」「应该没问题」）
- 逐条验收标准的实测结果（命令 + 原始输出）
- 发现的问题（附最小复现命令）
- **你没验证到的部分**（明确说不确定，不要假装覆盖全了）
```

---

## 七、给 Lead 的总控提示词

这是你自己（或 Lead agent）用来**组织施工**的那条。

```
按 hg_app/docs/09-agent-team-plan.md 执行 S1 批次。

【执行约束】
1. 先确认 S0 全部完成：S0-1 超管凭据 · S0-2 `20804–20807` · S0-3 5 处字段契约 ·
   S0-4 联调开关 · **S0-5 `core/theme` 令牌对齐** · **S0-6 最小付费测试数据**
   （S0-5 与 S0-6 漏做的话，UI 批次与 S1-3 的完整验收都会卡住）
2. 并行开 c03-content / c04-feed / c05-play 三路，各自独立写域，
   提示词用本文第三节与第四节的对应版本
3. App 侧按 D20 **串行**：先 **S1-5**（B0 返工：启动/登录/注册/设置，只改 `view`）
   → 交付后再 **S1-4a**（B1 三页用 mock）→ 等 **S1-1 交付后** 再 **S1-4b**（B1 关掉 mock 接真实 c03 数据）。
   ⚠️ **feed（推荐流）属 B2，本批不做**
4. **S2 开工前**由你先执行 `flutter pub add video_player`（`pubspec.yaml` 里没有它，
   而 UI agent 被禁止改 `pubspec.yaml` —— 不补的话 S2-3 播放页开工即编译失败）
5. src/app.module.ts 由你独占，**每路交付后立即注册**（别等三路都完成）——
   否则该路的四步业务验收根本跑不了（必然 404），它会去改这个文件或伪造结论
6. 同一时刻只允许一个 agent 跑 hg_app 的 build_runner
7. **各路并行期间只允许跑 `npm run test`（单测）**；
   `npm run test:e2e` 由你在集成阶段**串行**执行（它直连远程生产库/COS）
8. 每路交付后，**派一个非作者的验收者**按第六节提示词复核
9. **注册路由/挂载点**：B1 三页的挂载点至今是注释（`app_routes.dart:19-22`），
   UI agent 只能交清单 → 在 **S1-4b 之前**合并清单并改 `app_routes.dart` + `app_pages.dart`

【收口验收】全部完成后你自己跑（**e2e 必须串行，不得与开发并行**）：
- cd hg_server && npm run typecheck && npm run lint && npm run test && npm run test:e2e
- cd hg_app && flutter analyze && flutter test
- 集成冒烟：匿名请求走通（**路径带完整 `/api/user` 前缀**）
  GET /api/user/content/categories → /api/user/content/dramas
  → /api/user/content/dramas/:id → **GET /api/user/feed**（S1 三路之一，别漏）
  → GET /api/user/play/playlist/:episodeId（免费集：剧 4485 / 集 7279）
  → GET /api/user/play/key/:episodeId（该集已加密，顺带验密钥下发）
  拿到可用播放地址
- ⚠️ **路由/挂载点注册**（Lead 独占）：B1 三页的挂载点至今是注释
  （`app_routes.dart:19-22`），剧场/榜单是 shell 的 `IndexedStack` 子视图
  —— 不注册的话页面进不去，而 UI 侧验收只跑 analyze/test 会**假绿**

【报告】按「已完成 / 未完成 / 阻塞 / 下一步」四段汇报，
不要报「一切正常」——要给出实际命令与输出。
```

---

## 八、三个最常见的错误

| 错误 | 症状 | 修法 |
|---|---|---|
| **把文档抄进提示词** | 文档改了提示词没改，agent 按旧规则实现 | 提示词只写路径 + 题号 |
| **不写写域** | 两个 agent 同时改 `app.module.ts`，互相覆盖 | 白名单 + 黑名单都要写 |
| **验收写成「确认无误」** | 拿不到证据，无法判断真假完成 | 必须给命令 + 要求原始输出 |

### 一条经验

**「停下来报告」比「尽力完成」更值钱。**
给 agent 一个明确的中断出口，比让它自由发挥更能保住契约一致性——
因为静默偏离的成本，远高于一次中断确认。

---

## 附：与既有文档的关系

- `09-agent-team-plan.md` —— 派工方案（谁做、谁能并行、谁验收）
- **本文** —— 派工话术（怎么把方案说成 agent 能执行的指令）
