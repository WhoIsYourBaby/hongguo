# 后端 + App 双线开工：智能体团队分工方案

> 用途：把「hg_server 补齐 C 端接口 + hg_app 接上真实数据」这件事，切成**可并行派工、可独立验收**的批次。
> 事实来源（**分区引用**，不要整篇照单全收）：
> - **hg_app 现状** → [`hg_app/CLAUDE.md`](../CLAUDE.md) §架构（B0 已落地，2026-10-05）
> - **hg_server / hg_admin / hls_tool 现状** → [03-现状与缺口](03-workspace-status-and-gaps.md) 第二/三/四节
> - **后端待办与验收标准** → [04-后端补齐清单](04-backend-gap-tickets.md)
> - **App 批次定义（权威）** → [06-首版范围](06-v1-scope.md) §三
> - **视觉权威边界** → [`design/od/README.md`](../design/od/README.md) + [08](08-design-audit.md)
> - **接口契约** → `hg_server/docs/`
>
> ⚠️ **`03` 的「五、hg_app 现状」已过期**（写于 B0 落地前 11 秒），**不要采信** —— 它已被就地标注。
> 其余部分仍可用：**「一、四方速览」表已随 B0 更新**，且其中的「远程环境实测」是本方案**唯一的远程库快照**
> （剧 4485 / 集 7279 / 分类 10 等样本 ID 都取自这里）。
> 生成日期：2026-10-05。

---

## 一、结论：这个场景适用，但适用的是「后端的并行」

| 判断维度 | 本场景实际情况 | 是否适合团队 |
|---|---|---|
| 工作量能否切成独立单元 | c02–c08 共 **7 个模块全是零代码**，每个是新目录 | ✅ 适合 |
| 写域是否天然不重叠 | `src/modules/user/` 下**仅有 `auth`**，其余模块目录不存在 | ✅ 适合 |
| 依赖是否清晰 | 缺口清单已写明每条依赖与验收标准 | ✅ 适合 |
| 是否存在强串行点 | 见第二节：**§2.2 七个单写者资源 + §2.3 两个硬串行点**（代码生成、e2e） | ⚠️ 需要 Lead 收口 |
| App 侧能否同时开工 | 可以，但**先按 spec + mock 做 UI**，接口就绪后再切真实数据 | ✅ 适合 |

**一句话**：团队不是在「同一条时间线上加速写代码」，而是把 **c03 / c04 / c05 三条后端线真正同时铺开**，
把共享文件（`app.module.ts`、`error-code.ts`）与最终集成验收收归 Lead。

---

## 二、并行度分析

### 2.1 天然可并行（写域无交集）

| 批次 | 模块 | 新建写域 | 并行度 |
|---|---|---|---|
| S1 | c03-content | `src/modules/user/content/**` | 3 路 |
| S1 | c04-feed | `src/modules/user/feed/**` | 同上 |
| S1 | c05-play | `src/modules/user/play/**` | 同上 |
| S1 | App **B1**（剧场 / 榜单 / 剧详情） | `hg_app/lib/modules/{theater,ranking,drama_detail}/**` | 1 路，与后端并行<br>⚠️ **推荐流（feed）属 B2，本批不做** |
| S2 | c07-trade / c02-account | `src/modules/user/trade/**`、`.../account/**` | 2 路 |
| S3 | c06-interaction / c08-search | `src/modules/user/interaction/**`、`.../search/**` | 2 路 |

### 2.2 必须串行 / 单写者（Lead 独占或严格排队）

| 共享资源 | 为什么不能多人同时改 | 处置 |
|---|---|---|
| `src/app.module.ts` | 每个新模块都要在此注册，多写者必冲突 | **Lead 独占**；**每路交付后立即注册**（别攒到三路都完成）—— 否则该路跑任何 HTTP 断言都必然 404，会把它逼向「改这个文件」或「伪造结论」 |
| `src/common/constants/error-code.ts` | T0-2 补码 + c05/c06/c07 都要引用 | S0 一次性补齐，之后**冻结**；后续新增走 Lead |
| `prisma/schema.prisma` + 远程 MySQL | 29 张表已就位，预期**零迁移**；远程库无 `CREATE` 权限 | 全程**禁止**并发迁移；需要改表时单写者 |
| `hg_server/docs/*.md` | 文档即契约，队友实现时依赖它 | S0-3 补完后**冻结**；实现中发现偏差走 Lead 改文档 |
| `.env` | 联调开关一改全局生效 | Lead 独占 |
| `hg_app/lib/core/network/**`（含 `*.g.dart`） | Retrofit 接口 + 生成物，Retrofit 一改需整体重跑 `build_runner` | **串行**：同一时刻只允许一个 agent 改网络层 |
| `hg_app/lib/core/theme/**` **+ `hg_app/lib/modules/shell/**`** | 视觉稿令牌对齐（`docs/08` 第四节 7 项）是全站共享基础；底栏高度 `56` 在 `shell/shell_view.dart:118`，**不在 theme** | **S0-5 单写者独占**，做完才允许 UI 逐页开工 |
| `hg_app/lib/core/router/app_routes.dart` | 所有新页面都要注册路由，多写者必冲突 | **Lead 独占**：UI agent 只提交「需要注册的路由清单」，不自己改 |
| `hg_app/pubspec.yaml` + `pubspec.lock` | 依赖版本**成对锁**（`retrofit 4.10` + `retrofit_generator 10.x`、`json_annotation 4.9.x`），改错要整体返工 | **Lead 独占**；唯一计划内的改动是 S2 前 `flutter pub add video_player`（见 §四 S2 行） |

### 2.3 两个硬串行点

**① 代码生成**：`hg_app` 用 Retrofit + json_serializable，改 `@RestApi` / `@JsonSerializable` 后
必须 `dart run build_runner build`。**两个队友并发跑会互相覆盖 `.g.dart`。**
规则：**同一时刻只有一个 agent 能跑 build_runner**；跑完立刻提交生成物。

**② e2e 测试**：`hg_server` 的 e2e 是**进程内起 Nest 应用、直连远程生产 MySQL 与 COS**
（`vitest.config.e2e.ts` 的 `fileParallelism: false` 正是为此，注释写着「e2e 共享同一个数据库连接，串行跑避免互相干扰」）。

规则：
- **并行开发期间，各路只跑单测 `npm run test`**（不碰远程库）；
- **`npm run test:e2e` 由 Lead 在集成阶段串行执行**；
- 任何情况下**不得两路同时跑 e2e**——否则会互相污染远程生产库数据，且 `afterAll` 清理会互相破坏。

---

## 三、批次计划

**批次定义以 [06-首版范围](06-v1-scope.md) §三 为准**（与 [`design/od/README.md`](../design/od/README.md)
的 B0–B4 逐页清单一致）。后端顺序 = **D11**（已定）、设计输入 = **D12**（已定，使用规则见 D17–D20）。

> ⚠️ **字母会撞车，务必看清**：[`docs/specs/00-index.md`](specs/00-index.md) 有一列叫「**对应页面地图**」，
> 用的是 `A1…A5 / B1…B5 / C1…C7 / E1…E6 / I1 / I2` 的**页面位编号** —— **与交付批次同字母、不同义**。
> 例：`B1` 在页面地图里指**推荐流**，在交付批次里指**剧场/榜单/剧详情**（`content_drama_detail` 在页面地图里是 **B5**）。
> **派工、排期、验收一律用交付批次（06 §三），不要用 00-index 的页面位编号。**

排期遵循 `04-backend-gap-tickets.md` 的建议顺序（**它本来就含 c04**）；
⚠️ 真正漏掉 c04 的是 [`03`](03-workspace-status-and-gaps.md) 的 §七第 1 行（写成 `c03 → c05 → …`）——
本方案已补入 c04-feed（首版首页直接依赖它，必须与 c05 同时或更早交付）。

| 批次 | 内容 | 执行方式 | 阻塞谁 |
|---|---|---|---|
| **S0** | 清障：超管凭据 / 错误码 / 5 处字段契约 / 联调开关 / **最小付费测试数据（S0-6）**；**外加 S0-5 `core/theme` 令牌对齐** | Lead 串行（S0-5 与后端清障写域不重叠，可与清障并行） | 阻塞 S1 的 c03/c04/c05、S2 的 c07、S3 的 c06/c08、**全部 UI 批次**、S6 造数据 |
| **S1** | c03-content、c04-feed、c05-play + App 路线：**先 S1-5（B0 返工）→ 后 S1-4a（B1 mock）→ S1-4b（B1 接真，依赖 S1-1）** | **3 路后端 + 1 路 App 并行**；App 内部串行（D20） | 解锁 App 首屏与播放 |
| **S2** | c07-trade、c02-account + App **B2**（推荐流/播放页/选集/历史，4 页） | 3 路并行 | 付费闭环、个人资料、播放体验 |
| **S3** | c06-interaction、c08-search + App **B3**（付费墙/会员/充值/钱包/订单，5 页） | 3 路并行 | 收藏/评论/搜索、付费 UI |
| **S4** | App **B4**（个人中心/反馈/收藏/评论/举报/搜索，6 页）+ `GET /api/user/config`（待产品拍板） | 2 路并行（B4 与 config 解耦） | App 数据可运营 |
| **S5** | 后台 b06 订单页 / b07 评论举报处置页 | 2 路并行 | App 数据可运营 |
| ~~S6~~ | ~~测试数据（15–30 部剧 + 2–3 个 C 端用户）~~ | Lead 串行 ✅ **已完成（2026-10-09）** | App 体验验证（详见 §四 S6 卡） |

> ⚠️ **Lead 必须执行的一步：注册路由 + 挂载点**。B1 三页的可达性至今无人负责 ——
> `lib/core/router/app_routes.dart:19-22` 的 `dramaDetail`/`theater`/`ranking` 曾是注释（**已于 `ab264ac` 完成登记**）；
> 剧场/榜单其实是 shell 的 `IndexedStack` 子视图（`shell_view.dart:50-52`），剧详情目录尚不存在。
> 而 §2.2 规定路由是 **Lead 独占**、UI agent 只能交清单 →
> **跳过这一步，S1-4a 交付后页面根本进不去，验收却会绿（它只跑 analyze/test）。**
> 动作：合并 UI agent 的路由/挂载清单 → 改 `app_routes.dart` + `app_pages.dart`，
> 并将其列为 **S1-4b 的验收前置**（**不要**放在 S1-4a 之前 —— `drama_detail` 类那时还不存在，会编译失败）。

### S1 是本方案的核心批次

**为什么是三路**：c03（内容列表/详情/榜单）与 c05（播放链路）**共享 `canPlay()` 纯函数但各自传依赖**
（`common/access/can-play.ts` 已实现，当前无消费方，直接复用）；c04（推荐流）只依赖 c03 的
**可见性口径**（`APPROVED + ONLINE`），是口径依赖而非代码依赖——**口径在 S0 冻结即可并行**。

**必须在 S1 之前冻结的口径**（否则三路各写各的）：

- 可见性：`whereVisible()` = `auditStatus = APPROVED` **且** `shelfStatus = ONLINE`
- 分页：页码型 `{list,total,page,pageSize}`（**无 totalPages**，越界夹取）；游标型 `{list,nextCursor,hasMore}`
- 错误码：c03 `20601–20603`、c04 `20701`、c06 `20901–20908`、c07 `21001–21009`、c08 `21101–21102` **已登记**；
  **唯 c05 不齐**（只有 `20801–20803`，缺 `20804–20807`）→ 属 **S0-2 待补**，补完才算冻结
- 响应信封：`{code,message,data}`，**业务失败也是 HTTP 200**

---

## 四、任务卡片（可直接建档）

每张卡片含**写域**，写域重叠即为冲突信号。**写域路径当前不存在 = 要新建**（见下方对照表）。

> **`page_id` → 模块目录 权威对照**（UI 任务写域一律从此表取，**不要自创目录名**）：
>
> | page_id | 模块目录 | 状态 |
> |---|---|---|
> | `app_splash` | `lib/modules/splash/` | 已存在 · 待按稿改 view |
> | `user_login` / `user_register` | `lib/modules/auth/{login,register}/` | 已存在 · 待按稿改 view |
> | `account_settings` | `lib/modules/settings/` | 已存在 · 待按稿改 view |
> | `content_drama_list` | `lib/modules/theater/` | 已存在（`TabPlaceholder` 占位） |
> | `content_ranking` | `lib/modules/ranking/` | 已存在（占位） |
> | `feed_home` | `lib/modules/feed/` | 已存在（占位） |
> | `user_profile_home` | `lib/modules/profile/` | 已存在 |
> | `content_drama_detail` | `lib/modules/drama_detail/` | **新建** |
> | `play_player` · `play_episode_picker` · `play_watch_history` | `lib/modules/play/` | **新建** |
> | `play_paywall_sheet` | `lib/modules/play/` | **新建** |
> | `trade_vip_plans` · `trade_coin_recharge` · `trade_coin_wallet` · `trade_order_list` | `lib/modules/trade/` | **新建** |
> | `interaction_favorites` · `interaction_comment_sheet` · `interaction_report_dialog` | `lib/modules/interaction/` | **新建** |
> | `account_feedback` | `lib/modules/feedback/` | **新建** |
> | `content_search` | `lib/modules/search/` | **新建** |
> | `user_invite` | —— | **不进首版（D3）**，无视觉稿，不做 |

| ID | 任务 | 写域 | 依赖 | 验收 |
|---|---|---|---|---|
| ~~S0-1~~ | ~~恢复超管凭据~~ | `hg_server/scripts/restore-super-admin.ts`（已建，**默认 dry-run**）<br>✅ 已写生产库单行 | — | ✅ **已完成（2026-10-05）**：① dry-run 预览 `id=2 / SUPER_ADMIN / ACTIVE / passwordChangedAt=2026-10-02`；② `--apply` 影响行数 = **1**；③ 复查 `password_changed_at = NULL`；④ 新密码登录得 `code:0` + token，`role=SUPER_ADMIN`；⑤ 超管独占的 `PUT /api/admin/content/dramas/4485/shelf`（`ONLINE`，幂等）返回 `code:0` |
| ~~S0-2~~ | ~~补 c05 的 `20804–20807`~~ | `src/common/constants/error-code.ts` | — | ✅ **已完成**：4 个码 EC↔ERROR_MESSAGE 成对、与 `c05-play.md` §0.1 逐字一致；`typecheck` + **761/761 测试**通过（Lead 独立复核） |
| ~~S0-3~~ | ~~补 5 处字段级契约（覆盖 6 个接口）~~ | `hg_server/docs/{c03-content,c07-trade,c08-search}.md` | — | ✅ **已完成并冻结**：`rankings`/`tags`/`categories`/`orders`/`coin-ledger`/`search/history` 的请求+响应示例齐全，逐字段标注 ←schema 出处；`tag` 无 `icon` 列等反陷阱已显式写明（Lead 独立复核 schema 声明属实）。**契约已冻结，S1/S2/S3 照它实现** |
| ~~S0-3b~~ | ~~补 `/dramas` 的 `sort` 取值枚举~~ | `hg_server/docs/c03-content.md` | S0-3 | ✅ **已完成**（S0-3 遗留缺口，阻塞 S1-1）：`sort` 可选、默认 `default`、非法→`10001`；三档 `default` / `hot` / `newest`，与 §5.5 榜单口径同源；与 `categoryId`/`tagId`/分页**正交可组合** |
| ~~S0-4~~ | ~~联调开关~~ | `.env`（`THROTTLE_REGISTER_LIMIT=10000`） | — | ✅ **已完成（2026-10-09）**：`.env` 补 `THROTTLE_REGISTER_LIMIT=10000`，并顺带补了造数据时同样会撞的 `THROTTLE_LOGIN_LIMIT` / `THROTTLE_ADMIN_LOGIN_LIMIT=10000`（默认 10/分钟，批量造数据时直接 `20006`）。⚠️ 这三个值在**模块加载时读一次**，改完必须重启服务 |
| ~~S0-5~~ | ~~**`core/theme` 令牌对齐**（`docs/08` 第四节 7 项）~~ | `lib/core/theme/**` **+ `lib/modules/shell/**`**<br>（第 4 项底栏高度 `56` 在 `shell/shell_view.dart:118`，**不在 theme**） | — | ✅ **已完成**（Lead 逐项 grep 复核）：① `mono`+`tabularFigures` ② 中文 fallback 三字体 ③ `shade`/`scrim` 折算 sRGB，且**主题内 `BoxShadow` 0 处**（D18 达成）④ 底栏 `56→64` ⑤⑥ 间距 12 档 + 圆角 9 档常量（散值收敛移交 UI 批次）⑦ **复核后维持 `bodyMedium=text`**（改 `muted` 会塌掉三层文本色）|
| S0-6 | **最小付费测试数据**（脚本 = c01 注册 + 直连 UPDATE/INSERT） | `hg_server/scripts/**`（与 S0-1 同目录，**需新建**）<br>⚠️ **写生产远程库**<br>✅ **已授权（2026-10-05）：先 SELECT 预览 → 用户确认 → 再执行**；付费集数据**已拍板复用 7279 的切片**（内容与第 1 集相同，仅测试数据） | — | **必须落在剧 4485**（全库唯一有真实切片的剧）：<br>① 追加付费集：`epNo=2`、`isFree=false`、`mediaStatus=READY`、`durationMs>0`（**留 0 会撞 `POST /play/history` 的 `10001`**）、`auditStatus=APPROVED`、`shelfStatus=ONLINE`、`videoUrl` 与 `hlsKey` **复制自 7279**（同目录 → 切片真实可播；内容与第 1 集相同，仅测试数据）<br>② 剧 4485：`totalEpisodes=2`；⚠️ **`freeEpisodeCount` 必须保持 `1`**（live 值；schema 默认是 **2** 不是 0）—— **改成 2 会被 `syncFreeFlags` 把新集同步成免费集**（判据是 `epNo <= freeCount`），导致 S1-3 全部**假绿**<br>③ C 端用户 **3 个**，全部**走 c01 注册接口**（保证 `coin_account` 行与可登录口令）：**A=无币**、**B=`vipExpireAt` 改为过去**、**C=持解锁**<br>④ `episode_unlock` **一行**，挂 **C**：`userId`/`dramaId`/`episodeId` **三者必填**（`dramaId` 无默认，漏写即 INSERT 报错）、`unlockType` **必填无默认**、`coinCost=38`（默认 0 会记成零成本）；`@@unique([userId,episodeId])` 冲突即说明已造过<br>⚠️ **解锁记录绝不能挂在 A 或 B 上** —— 挂 A 反证第 b 步、挂 B 反证第 c 步<br>⚠️ `drama_episode` 默认值**全部落在「不可播」**（`mediaStatus=PENDING`、`videoUrl=null`、`durationMs=0`、`auditStatus=PENDING`、`shelfStatus=OFFLINE`、`isFree=false`）—— **逐个显式写**，漏一个就会以 `20801/20802` 假绿<br>⚠️ 数据**只用于播放闸门类断言**，不能证明上下架/审核流程（与 [04](04-backend-gap-tickets.md) 的告诫一致） |
| S1-1 | c03-content 5 接口 | `src/modules/user/content/**`（新建） | **S0-3**（`categories`/`tags`/`rankings` 字段契约）+ `whereVisible()` 口径（§三已冻结，无独立任务） | 匿名拿 10 个分类；`GET dramas` 只返回已上线剧；`dramas/:id` **绝不返回 `videoUrl`**；榜单 4 种可返回 |
| S1-2 | c04-feed 1 接口 | `src/modules/user/feed/**`（新建） | —（可见性口径见 §三；**c04 不需要 S0-3 的字段契约**） | 游标连续翻页不重复；只有 1 部剧时首页 1 条且 `nextCursor:null`；池空返回空列表不造数据 |
| S1-3 | c05-play 7 接口 | `src/modules/user/play/**`（新建） | S0-2、**S0-6** | 见下方四步验收 |
| S1-4a | App UI 落稿 · **B1**（剧场/榜单/剧详情，3 页）**用 mock** | `lib/modules/{theater,ranking,drama_detail}/**` | S0-5 | 见 **10 号文档第五节**（视觉稿必读 + 6 步流程 + `acceptance_criteria` 逐条对照表） |
| S1-4b | **B1 接通真实 c03 数据**（关掉 mock） | `lib/modules/{theater,ranking,drama_detail}/**` | **S1-1**、S1-4a、**Lead 已注册路由**（见 §三 S1 行） | ⚠️ 三份规格的 `acceptance_criteria` **全是 mock 也能满足的**，没有一条能区分真假数据 → 必须用可执行判据：<br>① `grep -rniE "mock" lib/modules/{theater,ranking,drama_detail}/` **返回空**（⇒ S1-4a 的 mock 必须收敛在单独文件，便于删除与判定）<br>② 对起着的 `:3200` 发真实请求得 `code:0`，页面显示现网那 1 部剧<br>③ `flutter analyze` 0 issue<br>⚠️ 原表把它含糊写成「先 mock 后切真实」，**没有任何任务认领** —— 故拆成两行 |
| S2-3 | App UI · **B2**（推荐流/播放页/选集/观看历史，4 页） | `lib/modules/{feed,play}/**` | S0-5、S1-4b（D20 串行）；**S2 开工前 Lead 先 `flutter pub add video_player`** | **两阶段，缺一不算完**：<br>① **mock 落稿**（流程见 10 号文档第五节）<br>② **接通真实 S1-2（c04）+ S1-3（c05）**：`grep -rniE "mock" lib/modules/{feed,play}/` **返回空**；对 `:3200` 真实请求得 `code:0`；`flutter analyze` 0 issue<br>⚠️ 只做①会「全绿交付一个假界面」——这正是 B1 当初被拆成 4a/4b 的原因 |
| S3-3 | App UI · **B3**（付费墙/会员/充值/钱包/订单，5 页） | `lib/modules/{play,trade}/**` | S0-5、S2-3（D20 串行） | **两阶段**：① mock 落稿；② **接通真实 S2-1（c07）**：`grep -rniE "mock" lib/modules/{play,trade}/` **除契约标识符外返回空**；对 `:3200` 真实请求得 `code:0`；`flutter analyze` 0 issue<br>⚠️ **判据里的路径要写本批的 `{play,trade}`**，不要照抄 S2-3 的 `{feed,play}`（否则 `trade/` 的 4 页根本没被判据覆盖）<br>⚠️⚠️ **「返回空」这条对 B3 要放宽**（2026-10-06 实施时发现判据本身有缺陷）：c07 的支付端点**就叫** `/orders/:orderNo/mock-pay`，所以 `TradeApi.mockPay`（方法名）与 `PayChannel.mock`（枚举名，schema 里支付渠道只有这一个取值）**必须出现**，否则根本发不出支付请求。<br>判据的**意图是「没有假数据 / 没有本地桩」**，故 B3 的正确判据是：<br>`grep -rniE "mock" lib/modules/{play,trade}/ \| grep -viE "mockPay\|PayChannel\\.mock"` **返回空** —— 即除这两个契约标识符外的命中必须为 0。<br>（B1/B2 的判据不受影响：那两批的接口名里没有 `mock` 字样。） |
| S4-3 | App UI · **B4**（个人中心/反馈/收藏/评论/举报/搜索，6 页） | `lib/modules/{profile,feedback,interaction,search}/**` | S0-5、S3-3（D20 串行） | **两阶段**：① mock 落稿；② **接通真实 S2-2（c02）+ S3-1（c06）+ S3-2（c08）**：`grep -rniE "mock" lib/modules/{profile,feedback,interaction,search}/` **返回空**；对 `:3200` 真实请求得 `code:0`；`flutter analyze` 0 issue<br>⚠️ 同上：**路径必须写本批的四个目录**，照抄 S2-3 的 `{feed,play}` 会完全落空 |
| S1-5 | App UI 逐页落稿 · **B0 返工**（启动/登录/注册/设置，4 页） | `lib/modules/{splash,auth,settings}/**` | S0-5 | ⚠️ 这 4 页已有实现（B0），任务是**按视觉稿改 `view`**，`logic` 保持不动（见 10 号文档第五节的两种情况） |
| S2-1 | c07-trade 9 接口 | `src/modules/user/trade/**`（新建） | S1-1 | `mock-pay` 连点两次只发货一次；余额不足余额不变报 `21001`；VIP 续费两次到期时间正确累加 |
| S2-2 | c02-account 5 接口 | `src/modules/user/account/**`（新建） | — | `isVip` 是服务端派生（`vipExpireAt > now`）；反馈图 URL 前缀校验 `feedback/{userId}/` |
| S3-1 | c06-interaction 12 接口 | `src/modules/user/interaction/**`（新建） | S0-2 | 收藏=剧/点赞=集/评论=集；写接口返回变更后计数；举报重复走唯一索引→`20903`；**评论列表也要做三层可见性** |
| S3-2 | c08-search 4 接口 | `src/modules/user/search/**`（新建） | S0-3 | `LIKE` 匹配 title/description；排序＝完全匹配 > 前缀 > 播放量；空词/命中 BLOCK 词返回空且**不记历史**；限流 `21101` |
| ~~S5-1~~ | ~~后台 b06 订单页~~ | `hg_admin/src/views/trade/**`（已建） | S2-1 | ✅ **已完成（2026-10-09）**：后端 `admin/trade` **11 条路由**（订单 4 条只读 + 套餐 7 条：读 ADMIN+ / 写仅超管）+ 后台「交易管理」**4 页**（订单查询 / 详情 / 收入概览 / 套餐只读）。验收已过：`GET /vip-orders?status=PAID` 非空（PAID 单经 c07 `mock-pay` 造）、`orderNo` 精确与 `userKeyword` 命中、`/orders/:orderNo` 命中、分页字段是 `page`、**ADMIN 读两张套餐列表放行**（Lead 裁定：接口表逐行标注优先）。单测 60 例、e2e 30 例通过。 |
| ~~S5-2~~ | ~~后台 b07 评论举报处置页~~ | `hg_admin/src/views/interaction/**`（已建） | S3-1 | ✅ **已完成（2026-10-09）**：后端 `admin/interaction` **8 条路由**（评论 3 / 举报 2 / 屏蔽词 3）+ 后台「评论与举报」**3 页**。b07 §七 的 10 条验收由 e2e 覆盖（含「一条评论被 5 人举报 → 其余同态」「`handlerId`/`handleRemark`/`handledAt` 非空」「队列按等待时长升序」「新增词 60 秒内生效」）。⚠️ 权限断言按修正后的措辞：**ADMIN 对 `EPISODE` 可选 `OFFLINE_EPISODE`/`REJECT`；对 `DRAMA` 只能 `REJECT`**（`OFFLINE_DRAMA` 仅超管，越权时 `RolesGuard` 先抛 `20102`）。单测 38 例、e2e 21 例通过。
⚠️ 合约澄清（本次定稿）：`21402` **只表示「举报不存在」**；「已处理」按 §5.5 走**幂等成功**。 |
| ~~S6~~ | ~~测试数据（15–30 部剧 + 2–3 个 C 端用户）~~ | `hg_server/scripts/seed-s6-catalog.ts`（**新建**）<br>⚠️ **写生产远程库**<br>✅ **已授权（2026-10-09）：先 dry-run 预览 → `--apply`** | S0-1（**上架仅超管** —— S6 曾经的最后一公里）、S0-4（限流开关） | ✅ **已完成（2026-10-09）**：<br>① **20 部剧**（覆盖全部 10 个分类、1–3 集）**全部走后台真实流程** —— 封面上传（STS 直传）→ 建剧 → 建集 → 传切片（`episode/init` 临时凭证 → `episode/complete`）→ 提交审核 → 审核通过 → **上架（超管）**；**0 失败**，C 端可见剧 **1 → 21**。<br>② 切片由 ffmpeg 现生成、自检 MPEG-TS 同步字节（`0x47`）、全剧集复用（同 S0-6 先例）；**未加密**（m3u8 无 `EXT-X-KEY`）→ `hlsKey=null`。<br>③ 可播性已验（S1-3 口径）：`/play/episodes/:id` → `canPlay=true`、`durationMs=12000`；`playUrl` 清单的切片被改写成**带签名的绝对 COS URL**，`curl` 首片 **HTTP 200**；付费集 `canPlay=false` + `paywall.priceCoin` 正确；剧场 `total=21`、分类筛选、榜单 `hot`/`newest`、搜索、推荐流（`firstEpisodeId`）都已消费到新数据。<br>④ **顺带在真实链路验证两条新规则**：`DELETE /dramas/:id` → **`20424`**（R1）、`DELETE /episodes/:id`（已过审）→ **`20413`**（R2）。<br>⑤ C 端账号：S0-6 的 3 个 `paid_test_*` + 手工注册的 `ligun1234` + S5 的 6 个 `s5_*`（5 个举报人 + 1 个下单/发评论）——**超出「2–3 个」是因为 S5-2 要求「一条评论被 5 人举报」**。<br>⚠️ **已知瑕疵**：本机 ffmpeg 无 `drawtext`，封面是**纯色 3:4 占位图**（不带文字）——用管理端「内容管理 → 封面」重传即可（同一套 STS 直传）。<br>⚠️ 剧**不能删**（R1），要收回去只能**下架** |

### App UI 批次：严格串行（D20，不做并行）

UI 侧**不并行**，顺序为
**B0 返工（S1-5）→ B1（S1-4a → S1-4b）→ B2（S2-3）→ B3（S3-3）→ B4（S4-3）**（[D20](01-app-product-and-pages.md)）。
原因是写域真的重叠：B2 与 B3 都要动 `lib/modules/play/**`（播放页 vs 付费墙），
且 `core/theme`（S0-5）必须先完成。

> ⚠️ **D20 原文只写了 B1→B2→B3→B4，没提 B0 返工** —— 但 [`06:55`](06-v1-scope.md) 明确
> 「B0 这 4 页仍是按旧契约写的 view，视觉落稿见 09 的 B0 返工任务」。
> 所以串行链**首位是 B0 返工**，否则这 4 页永远停在旧 view。

**⚠️ `video_player` 依赖无人负责，必须先补**：`pubspec.yaml` 里**没有** `video_player`，
而 UI agent 被禁止改 `pubspec.yaml`（§2.2 + 10 号文档）→ **S2-3（B2 播放页）开工即编译失败**。
→ 由 **Lead 在 S2 开始前**执行 `flutter pub add video_player` 并提交 `pubspec.lock`
（一次性的共享文件操作，见 §2.2）。

**S0-5 第 5/6 项的移交**（间距刻度、圆角阶梯）：
`docs/08` 第 5 项原文是「建立间距刻度（基准 8），**把现在散落的 20/24/28 收敛到刻度上**」，
但散值分布在 `lib/modules/**` 的各 view 里，S0-5 的写域装不下 → **S0-5 只建常量，收敛移交**：

| 项 | 移交对象 | 判据 |
|---|---|---|
| 第 5 项 间距收敛 | **每个 UI 批次**（B0 返工 + B1–B4 各页） | 该页 view 不再出现刻度外间距值（`grep` 抽查） |
| 第 6 项 圆角阶梯 | 同上 | 该页圆角取值落在阶梯内 |

⚠️ 规格的 `acceptance_criteria` **不含间距/圆角**，这条只能靠 `docs/08` §四 + 视觉稿人工比对，
**不要指望 spec 覆盖**。

**视觉输入的权威边界**（[`design/od/README.md`](../design/od/README.md) 定义，D17–D20 定死）：

| 层次 | 事实来源 | 冲突时 |
|---|---|---|
| **视觉**（布局/令牌/圆角/字号/组件形态） | `design/od/<page_id>.html` + `brand-spec.md` | 以 [08](08-design-audit.md) 第四/五节**实测值**为准（D17） |
| **功能与行为**（状态/错误码/接口/验收） | `docs/specs/<page_id>.yaml` | 规格为准 |
| 两者互相冲突 | —— | **停下来上报，不自行取舍** |

- 那 23 处 `box-shadow:0 30px 80px` 是**桌面预览的设备框投影**，不进 Flutter 主题（D18）
- 旧稿（`index`/`play`/`play-list`/`play-sheet`/`user`）**作废**，不得作为参照（D19）
  - ✅ **已核实为 5 个**（回源项目实测 `28 = 22 页 + 总览 + 5`，**不存在第 6 个**）；原「6 个」说法有误，已更正

### S1-3（c05）四步验收 —— 全项目最关键

⚠️ **四步全部是「服务器可观测」断言。** S1-3 的写域只有 `src/modules/user/play/**`，
**没有 App、没有播放器**（`video_player` 依赖尚未加），所以「真机播起来 / 播完」**不是它的验收项**——
那属于 **S2-3**。要求它「真播」只会逼出自述式假绿。

1. 匿名对**免费集**（现网 4485/7279）拿到 `canPlay:true`；`GET /play/playlist/:episodeId` 返回的
   每一行切片地址都是**带签名的绝对 URL**（`CDN_BASE` 为空 → COS 预签名），且 **`curl` 该地址得 HTTP 200**
   —— 用 curl 代替播放器，这才是后端能自证的「可播」
2. 匿名对**付费集**拿到 `code:0` + `canPlay:false` + `paywall.priceCoin`（付费墙是业务状态，**不是错误码**）
3. 把某用户 `vipExpireAt` 改成过去 → 该用户对同一付费集 `canPlay:false`，且 playlist 返回 `20801`
   （可执行口径见 `c05-play.md:1078`；「当前集能看完」是客户端语义，见 `c05-play.md:1008-1042`）
4. 拿免费集的 token 去请求付费集的 playlist → `20804`

> **前置：S0-6**。未完成 → 停下来报告，**不要自造生产库数据**。
> 该数据只能证明**播放闸门**，不能证明上下架/审核流程。

---

## 五、T0-1 专项：超管凭据失效（业务视角）

> **2026-11-02 已解决**：直接更新生产库 `admin_user`（id=2）的 `password_hash`，
> 当前口令由 `bootstrap-super-admin` / `restore-super-admin` 在部署时注入
> （**不再写进仓库或文档**），`password_changed_at = NULL`
> （首登仍会提示改密）。以下保留为历史复盘。

### 5.1 这不是 bug，是三个正确行为的叠加结果

| # | 环节 | 事实 | 是否合理 |
|---|---|---|---|
| 1 | seed 建初始超管 | 初始密码由 `scripts/bootstrap-super-admin.ts` 注入（仓库不保存），`passwordChangedAt = NULL` | ✅ 合理 |
| 2 | 首登强制改密 | `admin-auth.service.ts` 用 `mustChangePassword: passwordChangedAt === null` 判定「用的是初始密码，必须先改」 | ✅ **这是安全设计**：代码里的初始密码不能长期有效 |
| 3 | 有人完成了首登改密 | 库里 `passwordChangedAt = 2026-10-02`，正是那次强制改密的落痕 → **初始密码从此作废** | ✅ 合理 |
| 4 | seed 救不回来 | seed 对已存在的超管**刻意不更新任何字段**（源码注释：「保护用户已改过的密码」），日志明说「已存在，保持原样」 | ✅ 合理，不是缺陷 |
| 5 | 改后的密码无人记录 | 凭据丢失 | ❌ **这就是待办** |

**注意第 4 点的重要推论**：重跑 `pnpm seed` **不会**恢复密码。想靠 seed 恢复是死路。
而删除该行再 seed 也不可行——`drama.creatorId`、`admin_operation_log.adminUserId` 等外键是
**RESTRICT，全库无 CASCADE**，且这是**生产远程库**（腾讯云 `124.222.125.31:3306/hongguo`）。

### 5.2 为什么这个账号丢了很要命：超管独占的能力

`@RequireRole(SUPER_ADMIN)` 且**不含 `ADMIN`** 的接口：

| 接口 | 业务含义 | 影响 |
|---|---|---|
| `PUT /api/admin/content/dramas/:id/shelf` | **剧的上下架** | **最致命**：剧能不能被 C 端用户看见 |
| `PUT /api/admin/content/dramas/:id/free-episodes` | **改免费试看集数** | 付费墙的转化设计调不了 |
| `POST /api/admin/audit/recompute` | **计数重算** | 播放/点赞数错乱无法修复 |
| `GET/POST/PUT /api/admin/account/*`（类级） | **管理员账号管理** | 无法创建新管理员、无法重置他人密码 |

**对照**：`admin123`（ADMIN 角色）凭据**可用**，能登录、能审核。
于是形成一个尴尬的中间态——**内容能过审，但上不了线**。
唯一那部剧现在能播，是靠历史遗留的 `APPROVED + ONLINE` 状态，不是靠现在能走通的流程。

### 5.3 对 App 开发的实际阻塞

1. **S6 造测试数据的最后一公里断了**。缺口清单要求造 15–30 部剧。走后台流程造剧，
   最后一步「上架」没人能做；绕过审核状态机直接灌库，则数据不能作为验收依据。
2. **联调样本有归零风险**。若误将那唯一 1 部剧下架，**没人能再上架**，App 播放链路样本瞬间消失。
3. **合规下线做不到**。版权到期/违规内容需要下架时，无凭据可用。

### 5.4 修复方案

| 方案 | 做法 | 评价 |
|---|---|---|
| **A（推荐）** | 写一次性脚本：`update admin_user set password_hash = <bcrypt(新密码)>, password_changed_at = NULL where username = 'superadmin'` | 可重复执行、留痕在仓库、`password_changed_at` 回 NULL 保持「首登强制改密」语义 |
| B | 直接改库后跑 seed | ❌ 无效——seed 不更新已存在账号 |
| C | 删行后 seed 重建 | ❌ 危险——外键 RESTRICT + 生产库，且会丢失操作日志关联 |
| D | 用 `creator123` 代替 | ❌ CREATOR 角色，权限不足 |

⚠️ 方案 A 会**写生产远程库**，执行前需明确授权；建议先在脚本里 `SELECT` 确认行、
只更新这一行、并打印影响行数。

> ⚠️ **[`04-backend-gap-tickets.md`](04-backend-gap-tickets.md) 的 T0-1「做法」两种都已实测不可行**，不要照它走：
> ① `PUT /api/admin/auth/password` **要求 `oldPassword`**（`admin-auth.dto.ts` 必填），只能改**当前登录者自己**的密码
> —— 而 `ligun123` 恰恰登不进去，构成死循环；
> ② 「直接改库重置 `password_changed_at=NULL` 后重新 seed」**无效** ——
> seed 对已存在的超管「刻意不更新任何字段：保护用户已改过的密码」（`prisma/seed.ts:77-80`）。
>
> **唯一可行的是方案 A。**（`04` 的 T0-1 已同步改为方案 A。另有
> `PUT /api/admin/account/admins/:id/password` 也不要求 `oldPassword`，但它同样受
> 类级 `@RequireRole(SUPER_ADMIN)` 约束 —— **仍需要超管会话**，所以不构成可行路径。）

### 5.5 顺带发现：`test123` 密码同样未知

`test123`（CREATOR）的密码不在 seed、常见字典不匹配。影响小于超管（CREATOR 能力可由
`creator123` 代偿），但**同样无法登录**，造数据排期时需一并确认由谁负责。

---

## 六、Write 阶段与 Verify 阶段的权责

| 角色 | 负责 | 不负责 |
|---|---|---|
| 队友（写） | 单一模块的实现 + 该模块的单测 | 不碰 `app.module.ts`、不改共享契约 |
| 队友（验） | **按验收标准复核他人产出**，独立跑测试 | 不改被审代码 |
| **Lead** | 收口共享文件、解决冲突、跑集成验收、**最终判定** | 不替队友做模块内实现 |

### 集成验收命令（Lead 执行）

```bash
# hg_server —— 注意：不要在 hg_server/ 跑 pnpm install（会污染 npm lockfile）
cd hg_server
npm run typecheck
npm run lint
npm run test                        # vitest 单测（并行开发期间，各路只允许跑这个）
npm run test:e2e                    # ⚠️ 端到端：直连远程生产库/COS，必须由 Lead 串行执行
npm run start:dev                   # :3200，联调前必须起服务

# hg_app
cd hg_app
flutter analyze                     # 当前基线 0 issue
flutter test
dart run build_runner build         # ⚠️ 改过 @JsonSerializable/@RestApi 才需要，且需串行
```

**集成验收的硬门槛**：S1 完成后，用**匿名请求**按序打通（**路径一律带完整的 `/api/user` 前缀**）：

> **前置**：Lead 已完成 **路由/挂载点注册**（见 §三 S1 行下的警告）——
> 否则 UI 侧验收不可执行。另：**c03（S1-1）在关键路径上**（S1-4b 依赖它），优先派工。

```
GET /api/user/content/categories
 → GET /api/user/content/dramas
 → GET /api/user/content/dramas/:id
 → GET /api/user/feed                      （S1 三路之一，别漏）
 → GET /api/user/play/playlist/:episodeId      （免费集：现网剧 4485 / 集 7279）
 → GET /api/user/play/key/:episodeId           （该集已加密，顺带验证密钥下发）
```

拿到**可用播放地址**。（**真机/模拟器上「播起来」属 S2-3** —— S1 时点还没有 `video_player` 依赖，见 §四 S2-3。）

> ⚠️ **e2e 绝不可并发**：`vitest.config.e2e.ts` 里 `fileParallelism: false` 的注释就是
> 「e2e 共享同一个数据库连接，串行跑避免互相干扰」。两路同时跑会互相污染远程生产库，
> 且各自的 `afterAll` 清理会破坏对方的用例数据。

---

## 七、红线（沿用 `04-backend-gap-tickets.md` 附录）

- ❌ 不要给 `drama_episode` 的 `Restrict` 外键加级联删除（用户数据是安全网）
- ❌ 不要用 `prisma migrate dev`（远程库无影子库权限）
- ❌ 不要在 `hg_server/` 跑 `pnpm install`
- ❌ 不要为测试改 `sys_config.register_enabled` 之外的线上配置
- ❌ 不要「顺手」把 `totalEpisodes` 补齐成实际可播集数（增量集未过审时二者本就不同）
- ❌ 不要「顺手优化」keyinfo 的 `{KEY_URI}` 字面量占位符（hls_tool 与服务端的跨仓库契约）
- ❌ 播放列表与密钥接口是 `@Public()`，**不能加 `Authorization` 头**（凭证走 query token）
- ❌ 不要自创推荐打分公式（照抄 `c04-feed.md` §5.1 的 `w1..w5` 与 30 天半衰期）

---

## 八、执行前置清单

> 2026-10-09 复核：下面带 ✅ 的项已关闭；其余是**每轮联调都要重做**的一次性动作。

- [x] 后端服务起在 `:3200`（2026-10-09 联调期间已在跑）
- [x] `.env` 设 `THROTTLE_REGISTER_LIMIT=10000`（**S0-4 已完成**，另补 `THROTTLE_LOGIN_LIMIT` / `THROTTLE_ADMIN_LOGIN_LIMIT=10000` —— 默认 10/分钟会把批量造数据卡在 `20006`；⚠️ 改完**必须重启**，阈值在模块加载时读一次）
- [x] **S0-1** 超管凭据恢复（⚠️ 需写生产库授权）
- [x] **S0-2** `20804–20807` 补齐
- [x] **S0-3** 5 处字段契约补齐
- [x] **S0-5** `core/theme` 令牌对齐 —— **阻塞全部 UI 批次**
- [x] **S0-6** 最小付费测试数据 —— **阻塞 S1-3 的完整验收**
- [x] C 端用户 0 → 先自助注册 2–3 个（seed 不造 C 端账号）：现有 10 个（`paid_test_a/b/c`、`ligun1234`、S5 的 `s5_author` + `s5_reporter_1..5`）
- [x] **S6** 造 15–30 部剧（20 部，走后台真实流程；见 §四 S6 卡）
- [x] App 侧 `flutter pub get`
- [ ] 确认本机 `flutter`/`dart` 可写 `~/flutter/bin/cache`（工作区外，沙箱下需授权）

---

## 附：与既有文档的关系

- `03-workspace-status-and-gaps.md` —— **地面实况的「老照片」**：
  第二/三/四节（hg_server / hg_admin / hls_tool）**仍准确**；
  ⚠️ 但「一、四方速览」表与「五、hg_app 现状」写于 **B0 落地前 11 秒**，**已过期**，不要采信
- `04-backend-gap-tickets.md` —— **待办本体**（每个缺口怎么做、验收标准）；
  ⚠️ 其 **T0-1「做法」两种均已实测不可行**（见本文 §5.4）
- `06-v1-scope.md` §三 —— **App 批次定义（权威）**
- [`design/od/README.md`](../design/od/README.md) + [08](08-design-audit.md) —— **视觉权威边界与实测值**
- `specs/00-index.md` —— 规格索引；⚠️ 其「对应页面地图」列的字母**与交付批次同字母不同义**
- **本文** —— **怎么派工**（谁和谁能并行、谁必须排队、谁最终验收）

三者不重复：03 说「现状」、04 说「做什么」、09 说「怎么协同」。
