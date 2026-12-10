import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:get/get.dart';

import '../router/app_routes.dart';

/// 页面角标：在页面角落显示它的**真实类名**，用于「看到界面 → 立刻定位代码」。
///
/// 接入方式极简 —— **只在这两处包一层，不需要改任何页面自己的代码**：
/// 1. `core/router/app_pages.dart`：每个 `GetPage` 的 builder 外面包一层 → 覆盖全部路由页；
/// 2. `modules/shell/shell_view.dart`：`IndexedStack` 的 4 个 Tab 子视图各包一层 → 覆盖
///    推荐 / 剧场 / 榜单 / 我的。⚠️ 这 4 个是 **Tab 子视图、没有自己的路由**，
///    只挂路由钩子的话它们会全部显示成 `MainShellView`，等于白做。
///
/// 类名取 `child.runtimeType`，**不写死字符串**：页面改名 / 拆文件时角标自动跟随，
/// 不存在「类名改了标签没改」的漂移。
///
/// ## 开关（`kPageTagEnabled`）
/// 判定顺序即优先级：
/// 1. `!kDebugMode` → 恒关。release / profile 里 `kDebugMode` 是编译期常量，
///    `PageTagFrame.build` 第一行就 `return child`：不渲染角标、不加布局、不改性能。
/// 2. `--dart-define=PAGE_TAG=true|false` → 显式指定优先。
///    与仓库既有的 `--dart-define=API_BASE_URL` 是同一种注入方式。
/// 3. 都没给：debug 默认**开**，但 `flutter test` 下默认**关**
///    （靠 `FLUTTER_TEST` 环境变量判断，`flutter test` 会把它设成 `true`）。
///    理由：全仓有近 300 处 `find.text` 断言，角标会往每个页面塞一个含类名的 `Text`，
///    默认打开会把既有 widget 测试搅红。要在测试里验角标本身，用 [debugPageTagOverride]。
///
/// ## 排查用法
/// - `flutter run`（debug）即生效，不需要任何参数；
/// - 临时想关：`flutter run --dart-define=PAGE_TAG=false`；
/// - 想「点一下复制类名/路由」：接壳时传 `interactive: true`（默认 `false`，完全不吃点击）。
final bool _kPageTagEnabled = _computePageTagEnabled();

/// 仅供测试覆写开关；`null` 表示按上面的规则判定（生产代码不要碰它）。
@visibleForTesting
bool? debugPageTagOverride;

/// 页面角标是否生效。开 / 关的两条路径都有测试（`test/core/page_tag_test.dart`）。
bool get kPageTagEnabled => debugPageTagOverride ?? _kPageTagEnabled;

bool _computePageTagEnabled() {
  if (!kDebugMode) return false;
  if (const bool.hasEnvironment('PAGE_TAG')) {
    return const bool.fromEnvironment('PAGE_TAG');
  }
  // D10 已定：只做 iOS / Android，因此可以安全使用 dart:io。
  // `flutter test` 会给测试进程设 FLUTTER_TEST=true（见 flutter_test 的
  // TestWidgetsFlutterBinding.ensureInitialized 判定逻辑）。
  return Platform.environment['FLUTTER_TEST'] != 'true';
}

/// 把任意「页面」Widget 包一层，在它的角落显示该页面的类名（+ 路由名 / 路由参数）。
///
/// ```dart
/// // 路由页（app_pages.dart）
/// GetPage(name: AppRoutes.login, page: () => const PageTagFrame(child: LoginView()), ...)
///
/// // Tab 子视图（shell_view.dart 的 IndexedStack）
/// children: const [PageTagFrame(child: FeedView()), ...]
/// ```
class PageTagFrame extends StatelessWidget {
  const PageTagFrame({
    super.key,
    required this.child,
    this.alignment = Alignment.bottomLeft,
    this.interactive = false,
  });

  /// 被标记的页面 Widget —— 角标显示的就是它的 `runtimeType`。
  final Widget child;

  /// 角标所在角。默认**左下**：这套页面里左上/右上普遍被返回键、搜索、分享按钮占据，
  /// 底部两侧相对空。个别页面（如推荐流底部有信息区）可自行覆盖。
  final Alignment alignment;

  /// `true` 时点角标把标签文案写进剪贴板并 `debugPrint`；默认 `false`（`IgnorePointer`，
  /// 角标不抢任何手势）。⚠️ 打开后角标所占的小块区域会吃掉点击。
  final bool interactive;

  /// 角标与状态栏 / 屏幕边缘的间距。
  static const double _inset = 8;

  @override
  Widget build(BuildContext context) {
    // 关掉时**原样返回**：不引入任何额外的 Stack / Positioned / MediaQuery 依赖，
    // 布局与「没有这个外壳」时逐像素一致。
    if (!kPageTagEnabled) return child;

    final MediaQueryData media = MediaQuery.of(context);
    final bool atTop = alignment.y < 0;
    final bool atLeft = alignment.x < 0;

    return Stack(
      // passthrough：被包住的页面拿到的约束与没包这一层时**完全一致**，不改页面布局。
      // 这是关键 —— 推荐流 / 播放页都是整屏布局，用 expand 或 loose 都可能挤压到它们。
      fit: StackFit.passthrough,
      children: [
        child,
        Positioned(
          top: atTop ? media.padding.top + _inset : null,
          bottom: atTop ? null : media.padding.bottom + _inset,
          left: atLeft ? media.padding.left + _inset : null,
          right: atLeft ? null : media.padding.right + _inset,
          child: _PageTagLabel(text: _label(context), interactive: interactive),
        ),
      ],
    );
  }

  /// 标签文案：类名 + 路由名（+ 路由参数）。
  ///
  /// 路由名走 `ModalRoute.of(context)` 而不是 `Get.currentRoute`：前者是**本页所在路由**，
  /// 后者是全局「最后一次导航」，Tab 子视图下会串页。
  /// ⚠️ GetX 登记的是**模式串**（`/drama/:id`），真正的 id 在 `Get.parameters` 里；
  /// 但 `Get.parameters` 是全局的、Tab 子视图下会残留上次导航的参数，所以只在
  /// 非主壳路由（`/`）上展示，避免把上一页的 id 贴到 Tab 上。
  String _label(BuildContext context) {
    final String className = child.runtimeType.toString();
    final String? route = ModalRoute.of(context)?.settings.name;
    if (route == null || route.isEmpty) return className;

    final StringBuffer buffer = StringBuffer('$className  $route');
    if (route != AppRoutes.shell) {
      final Map<String, String?> params = Get.parameters;
      if (params.isNotEmpty) {
        buffer.write(
          '  ${params.entries.map((e) => '${e.key}=${e.value}').join('&')}',
        );
      }
    }
    return buffer.toString();
  }
}

class _PageTagLabel extends StatelessWidget {
  const _PageTagLabel({required this.text, required this.interactive});

  final String text;
  final bool interactive;

  @override
  Widget build(BuildContext context) {
    // 刻意**不接入夜魅令牌**：角标是调试工具，不是产品视觉的一部分；
    // 用固定色号保证在任意页面底色上都可读，也不受主题调整影响。
    final Widget chip = Container(
      constraints: const BoxConstraints(maxWidth: 280),
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: const Color(0xB3000000),
        borderRadius: BorderRadius.circular(4),
      ),
      child: Text(
        text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(
          fontSize: 10,
          height: 1.3,
          fontWeight: FontWeight.w500,
          color: Color(0xFF8FE3FF),
        ),
      ),
    );

    if (!interactive) return IgnorePointer(child: chip);
    return GestureDetector(
      onTap: () {
        Clipboard.setData(ClipboardData(text: text));
        debugPrint('[PAGE_TAG] $text');
      },
      child: chip,
    );
  }
}
