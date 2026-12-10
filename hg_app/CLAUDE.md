# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 常用命令

均在 `hg_app/` 目录下执行。本机为 Flutter 3.38.10 stable / Dart 3.10.9，
与 `.metadata` 的 revision 一致，满足 `pubspec.yaml` 的 `sdk: ^3.10.9`。

```bash
flutter pub get                        # 拉依赖，克隆后第一步
dart run build_runner build            # ⚠️ 改了 @JsonSerializable / @RestApi 之后必须重跑（生成 *.g.dart）
                                       #    注：本机 build_runner 已移除 --delete-conflicting-outputs 选项
flutter run                            # 跑在当前选中设备（模拟器/真机）
flutter run -d chrome                  # ⚠️ 已废弃：D10 决定只做 iOS/Android（web 播不了加密 HLS）
flutter run --dart-define=API_BASE_URL=http://192.168.1.10:3200   # 指定后端地址（默认见下）
flutter run --dart-define=PAGE_TAG=false   # 关掉「页面角落显示类名」的角标（debug 默认开，见下）
flutter run -d <device-id>             # 指定设备，flutter devices 可列 id

flutter analyze                        # 静态检查（当前 0 issue）
flutter test                           # 全部测试
flutter test test/widget_test.dart     # 单文件
flutter test --plain-name '用例名'      # 单条

flutter build apk --release            # Android APK；bundle 用 flutter build appbundle
flutter build ios --release            # iOS（需 Xcode；真机安装还要签名）
```

**代码生成（2026-10-05 起引入）**：Retrofit + json_serializable 需要 `build_runner`。
生成的 `*.g.dart` **提交入库**（避免每人本地重生成产生 diff 噪音），`.dart_tool/` 已 gitignore。
⚠️ 版本必须成对锁：`retrofit 4.10 + retrofit_generator 10.x`（9.x 依赖 analyzer ^6.5，而 Dart 3.10
已移除 SDK 的 `_macros`，**在 Dart 3.10 下版本无解**）；`json_annotation` 锁在 4.9.x 这条线
（4.11+ 会把 json_serializable 推到 source_gen ^4.x，与 generator 的约束区间互斥）。改动前先看 `pubspec.yaml` 里的注释。

## 架构

**现状（2026-10-06）**：**B0 / B1 / B2 / B3 / B4 五批已落地** —— 技术选型与分层已定，可联调链路已就位：

- 选型（D9）：**GetX**（路由 + 状态，页面按 `logic / view / state` 组合）+ **Dio + Retrofit** + **`video_player`**；
  目标平台 **只做 iOS / Android**（D10）。落地约定见 `docs/05-app-tech-decisions.md`。
  ⚠️ **落地状态要分清**：GetX / Dio / Retrofit / json_annotation / shared_preferences /
  **`video_player`（2.11.1，B2 前置时加入）** 均**已在 `pubspec.yaml`**。
  加 `video_player` 已实测**不会**扰动上面那对锁定（它只依赖
  `video_player_platform_interface` / `flutter`，不涉及 analyzer / source_gen）。
- `lib/core/`：`theme`（夜魅令牌 → `ThemeData`）、`network`（信封拆解 / 拦截器 / Retrofit 接口）、
  `router`、`storage`、`session`（全局登录态与 20003 统一登出）、`di`（依赖装配）、`widgets`、
  `debug`（**页面角标** `PageTagFrame`：debug 运行时在页面角落显示该页类名 + 路由，用于
  「看到界面 → 定位代码」；`flutter test` 与 release 下恒关，不影响布局）。
  接入点只有两处：`core/router/app_pages.dart` 的每个 `GetPage`（**新增路由要照抄那层包装**）、
  `modules/shell/shell_view.dart` 的 4 个 Tab 子视图（**它们不是路由**，不包就看不到各自类名）。
  回归用例 `test/core/page_tag_test.dart` 会检查漏包。
- `lib/modules/`：主壳 4 Tab（**推荐 / 剧场 / 榜单 / 我的**，D2 已定）+ **启动页 / 登录 / 注册 /
  个人中心 / 意见反馈 / 我的收藏 / 评论面板 / 举报弹窗 / 搜索** —— 全部已接真实接口，**无占位页**。
  ⚠️ 2026-10-12：**原「设置」页整页并入个人中心**（退出登录 / 未登录引导 / 清除缓存 /
  关于与版本号 / 用户协议与隐私政策都搬到 `modules/profile/`），`/settings` 路由与
  `lib/modules/settings/` 已删除 —— 别再新增设置页，也别再引用这两个文件。
  批次归属见 `design/od/README.md` 的批次表（B0–B4）。
- **业务规则的事实来源是 `docs/specs/`**：23 份页面设计规格（含状态与验收标准），
  改页面前先读对应规格；开工会话的记录在 `docs/01`–`docs/07`。
- ⚠️ 本机 `flutter`/`dart` 需要写 `~/flutter/bin/cache`（工作区外），在受限沙箱下需授权才能运行。
- ⚠️ **按钮 `textStyle` 的「inherit 一致性」约定（2026-10-13 定，起因是一次真实崩溃）**：
  同一个 `children:` 列表里**同为一种 runtimeType** 的按钮（`OutlinedButton` / `TextButton` /
  `FilledButton` / `ElevatedButton`），`textStyle:` 要么**都传**、要么**都不传**，别一半一半
  （经由公共 wrapper 的，以 wrapper 里那份为准）。原因：`AppTheme` 的 `outlinedButtonTheme` /
  `textButtonTheme`（+ 未配置的 `filledButtonTheme`）**都没有 textStyle**，没传的会落到 M3 默认
  `Theme.of(context).textTheme.labelLarge` —— 它来自排版 geometry 主题、**`inherit: false`**；
  传了 `TextStyle(...)` 的则是 `inherit: true`（`elevatedButtonTheme` 有 textStyle，故 ElevatedButton 恒为 true）。
  两者一旦落到**同一个 Element** 上（列表无 key 时按 index 复用 Element，条件展开导致的 index 平移
  会让同型按钮就地互换），`Material` 内部的 `AnimatedDefaultTextStyle` 就会在两个 inherit 不同的
  样式间插值 → debug 断言 `Failed to interpolate TextStyles with different inherit values`（红屏 + 刷日志；
  release 剥掉 assert 只剩约 200ms 字形跳变，属于「开发期必现、发布后静默」）。
  如果该位置的 child 数量/顺序确实会变，用「恒 1 个 child 的占位壳」而不是 `if (...) ...[...]` ——
  范式见 `lib/modules/auth/login/login_view.dart` 的 `_ServerErrorSlot`，
  回归用例 `test/modules/auth/login_view_test.dart`（本条即 2026-10-13 登录页红屏的复盘结论）。
- ⚠️ **举报入口的位置（2026-10 产品口径，已同步到 specs：`docs/specs/feed_home.yaml`、
  `play_player.yaml`、`content_drama_detail.yaml`）**：推荐流右侧互动栏**只有收藏 / 评论 / 点赞**，
  播放页互动栏**只有收藏 / 评论 / 点赞**（2026-10：原「选集」也整颗移除，选集入口收敛到底栏集号胶囊
  「第 N 集 / 共 M 集」，见 `docs/specs/play_player.yaml` 的 `episode_bar`；两页的「更多（举报）」都已移除）；
  举报入口有**两处**：**评论行**（`ReportTargetType.comment`，仅他人评论）+
  **剧详情右上角**（`ReportTargetType.drama`，剧维度）。
  `EPISODE` 目标类型仍合法但客户端已无入口 —— 别再往推荐流/播放页加举报按钮。
  （2026-10 已接线：播放页点赞 / 收藏、剧详情收藏与举报都走 c06 真实接口；原 `task-34` 条目已闭环）
- ⚠️ **剧场 / 榜单 / 搜索结果 / 我的收藏的剧卡片 → 播放页「首集起播」（产品口径 2026-10-09，
  已同步到 specs）**：四处**不再经剧详情中转**，走只给剧的路由 `/play/:dramaId`；播放页取
  c03 详情的 `episodes[]` **第 1 集**、起播位**恒为 0** —— 这四处**不消费观看记录**
  （`resumeEpisodeId` / `resumeProgressMs` 一律忽略，caller 传 `startPositionMs` 也不认；
  无可播集 / 20601 → 整页兜底态且**不请求凭证**）。
  ⚠️ **续播只留两个显式入口**：剧详情主按钮「继续观看」与观看历史，它们走显式带集的
  `/play/:dramaId/:episodeId` 并带 `startPositionMs`，**行为不变** —— 别再让列表页去查历史或补 `episodeId`。
  ⚠️ **推荐流不进播放路由**：它在页内用 c04 的 `firstEpisodeId` 直播，唯一路由出口是剧详情
  （信息区的集数文案按钮：「第 N 集 / 共 M 集」，2026-10 前文案是「剧集详情」；+ 分享链接落地）。

**项目定位**：`hongguo` workspace 的 App 端，同目录下还有
`hg_server`（NestJS 后端）、`hg_admin`（Vue3 管理端）、`hls_tool`（Flutter 桌面切片工具）。
后端按 C/B 端物理隔离：`/api/user/*` 是 C 端（App 侧将来对接的是这组），
`/api/admin/*` 是管理端，见 `../hg_server/docs/00-OVERVIEW.md`。

**后端地址走编译期注入**：`--dart-define=API_BASE_URL=...`；未注入时按平台回退
（Android 模拟器 `10.0.2.2:3200`、iOS 模拟器 `localhost:3200`，见 `lib/core/constants/app_config.dart`）。
前缀 `/api` 原样保留（**没有 rewrite**）。**C 端 8 个模块已全部在服务端注册、App 侧全部接上**：
c01-auth（注册/登录/续签/登出）、
c02-account（资料/设备/反馈）、c03-content（分类/标签/剧列表/详情/榜单）、
c04-feed（推荐流）、c05-play（凭证/播放列表/密钥/观看历史）、
c06-interaction（收藏/点赞/评论/举报）、c07-trade（金币/会员/订单）、c08-search（搜索/热搜/历史）。

> ⚠️ **`POST /api/user/upload/sts` 是唯一的例外：它没有接线**（2026-10-14 核实）。
> 本文曾把它列进上面这行「App 侧全部接上」，是**错的** —— 来源是
> `hg_admin/docs/server-integration.md` 一条 2026-10-05 的旧记录，别再照抄。
> 现状：反馈页的配图入口是**刻意留的空壳**（`feedback_logic.dart` 的 `addImage()`
> 只弹一句「上传链路尚未接入」，`uploadedImages` 恒为空，界面不假装成功），
> **用户头像上传同样未做**。三步前端校验（数量 ≤3 / 单张 ≤5MB / jpg·png·webp）
> 已在 `validatePickedImage` 备好待接。详见 `docs/03-workspace-status-and-gaps.md` §五·2。
（2026-10-06 更正：本文原写「c02/c06/c07/c08 尚未实现，调用会 404」—— 已过时，四个模块都已实现并注册。）

**目标平台：只做 android / ios（D10，2026-10-05 定）**。`.metadata` 里虽然有 web 平台目录，
但**web 已排除**：Chrome 不原生支持 HLS，加密播放需要另一套实现。因此
`flutter run -d chrome` 与根目录 `.vscode/launch.json` 里的 Chrome 配置**都不再适用**。
没有 macos / windows / linux 平台目录。

**仍是模板占位、上线前必须替换的**：

- ~~包名/Bundle ID 是占位值：Android `com.example.hg_app`，iOS `com.example.hgApp`~~
  ✅ **已替换（2026-10-12）**：两端统一为 **`com.huangguaapp.ai`**
  —— Android `app/build.gradle.kts` 的 `namespace` + `applicationId`、
  `android/app/src/main/kotlin/com/huangguaapp/ai/MainActivity.kt`（**文件路径必须跟包名一致**）、
  iOS `Runner.xcodeproj/project.pbxproj` 的 `PRODUCT_BUNDLE_IDENTIFIER`
  （Runner 3 份 config + RunnerTests 3 份，测试包后缀 `.RunnerTests`）。
  ⚠️ **改包名等于换一个 App**：`applicationId` 变了，旧包不会被覆盖升级，会与旧版并存；
  已上传应用市场/后台登记过的包名**不可再改**（Android 以此为主键）。
- ~~应用显示名还是 `hg_app` / `Hg App`~~ ✅ **已替换（2026-10-12）**：显示名统一为 `黄瓜短剧`
  —— `AndroidManifest.xml` 的 `android:label`、`ios/Runner/Info.plist` 的
  `CFBundleDisplayName` + `CFBundleName`、`web/manifest.json` 与 `web/index.html`（web 虽已排除，
  仍顺手对齐，避免留着第二个名字）。
  ✅ **端内品牌名已同步（2026-10-12，产品确认「黄瓜短剧」即 C 端品牌）**：
  `lib/core/constants/app_config.dart` 的 `appName`、`docs/specs/*.yaml` 的 `product`（23 份）、
  后端 `hg_server/prisma/seed.ts` 的 `platform_name` 全部改为 `黄瓜短剧`
  —— **launcher 显示名 / 端内品牌名 / 包名三者已一致**。
  ⚠️ 但 **`红果` / `hongguo` / `hg_*` 仍指工作区与仓库**（根 `CLAUDE.md`、`hg_server` 仓库文档与
  `schema.prisma` 文件头、`hg_admin` 注释、OD 的「红果UI」项目名）：那是项目代号，
  **不是 C 端品牌，别顺手改**。
- Android release 构建**用 debug 签名**（`android/app/build.gradle.kts` 里
  `signingConfig = signingConfigs.getByName("debug")` + TODO），正式出包前要配签名。

**语言版本注意**：`pubspec.yaml` 的 `sdk: ^3.10.9` 对应本机 Dart 3.10.9，是**真实下限**
（不是模板惯性）：依赖解析与生成的代码都按这个版本选型，例如
`retrofit_generator 9.x` 在 Dart 3.10 下**无法解析**（它的 `analyzer ^6.5` 需要已被移除的 SDK `_macros`）。
