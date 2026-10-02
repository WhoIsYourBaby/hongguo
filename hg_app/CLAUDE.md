# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 常用命令

均在 `hg_app/` 目录下执行。本机为 Flutter 3.38.10 stable / Dart 3.10.9，
与 `.metadata` 的 revision 一致，满足 `pubspec.yaml` 的 `sdk: ^3.10.9`。

```bash
flutter pub get                        # 拉依赖，克隆后第一步
flutter run                            # 跑在当前选中设备（模拟器/真机）
flutter run -d chrome                  # Web 跑法；workspace 根 ../.vscode/launch.json 里的 F5 配置用的就是它
flutter run -d <device-id>             # 指定设备，flutter devices 可列 id

flutter analyze                        # 静态检查（analysis_options.yaml 只 include flutter_lints 默认集，无增删）
flutter test                           # 全部测试
flutter test test/widget_test.dart     # 单文件
flutter test --plain-name '用例名'      # 单条

flutter build apk --release            # Android APK；bundle 用 flutter build appbundle
flutter build ios --release            # iOS（需 Xcode；真机安装还要签名）
flutter build web --release            # Web，产物在 build/web
```

**没有任何代码生成**：无 `build_runner` / `json_serializable` / `l10n.yaml` / ARB 文件 /
`flutter_localizations`，`pubspec.yaml` 里也没开 `flutter: generate`。
所以没有"改完要先跑生成"的步骤；将来引入这些依赖时才需要
`dart run build_runner build` 或 `flutter gen-l10n`。

## 架构

**现状：这就是 `flutter create` 的原始模板，尚无业务代码。**
`lib/` 只有 `main.dart`（计数器 demo），`test/` 只有配套的 smoke test；
只有一个 `init` commit、无 remote。状态管理、路由、网络层、本地化、assets
声明**一概不存在，也尚未选型** —— 在此之上做新功能时是在铺第一块砖，
不要假设存在某种既有约定。改动 `main.dart` 记得同步 `test/widget_test.dart`
（它直接 `pumpWidget(const MyApp())`）。

**项目定位**：`hongguo` workspace 的 App 端，同目录下还有
`hg_server`（NestJS 后端）、`hg_admin`（Vue3 管理端）、`hls_tool`（Flutter 桌面切片工具）。
后端按 C/B 端物理隔离：`/api/user/*` 是 C 端（App 侧将来对接的是这组），
`/api/admin/*` 是管理端，见 `../hg_server/docs/00-OVERVIEW.md`。

**后端地址目前无处配置**：App 侧没有 `http`/`dio` 之类依赖，没有任何
baseUrl / host 常量，`AndroidManifest.xml` 连 `INTERNET` 权限都还没加。
对接后端时，地址配置方案（编译期 `--dart-define` 还是别的）需要从零定，
可参考 hg_server 默认端口 3200（`../hg_server/src/main.ts`）。

**目标平台：android / ios / web**（`.metadata` 的 migration platforms 与三个目录一致），
没有 macos / windows / linux 平台目录。

**仍是模板占位、上线前必须替换的**：

- 包名/Bundle ID 是占位值：Android `com.example.hg_app`，iOS `com.example.hgApp`。
- 应用显示名还是 `hg_app` / `Hg App`（`AndroidManifest.xml` 的 `android:label`、
  `ios/Runner/Info.plist` 的 `CFBundleDisplayName`、`web/manifest.json`）。
- Android release 构建**用 debug 签名**（`android/app/build.gradle.kts` 里
  `signingConfig = signingConfigs.getByName("debug")` + TODO），正式出包前要配签名。

**语言版本注意**：`main.dart` 用了 Dart 3.10 的 dot shorthand 语法
（`.fromSeed(...)`、`mainAxisAlignment: .center`），旧 SDK 会编译不过 ——
`^3.10.9` 这个下限是真实约束，不是模板惯性。
