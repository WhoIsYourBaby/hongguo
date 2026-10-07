// 页面角标（`core/debug/page_tag.dart`）的回归测试。
//
// 角标本身是个「看不见的调试工具」，最容易出的两类问题都无法靠肉眼在 CI 上发现：
// 1. **接入点漏了** —— 新增路由忘了包 `PageTagFrame`，或者 4 个 Tab 子视图被换回裸 Widget；
// 2. **开关语义反了** —— 一旦在 `flutter test` 下默认打开，全仓近 300 处 `find.text`
//    断言会集体变红（每个页面被塞进一个含类名的 Text）。
// 这两条 + 「开启后不改变页面布局」就是本文件的全部断言。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/debug/page_tag.dart';
import 'package:hg_app/core/network/dio_client.dart';
import 'package:hg_app/core/router/app_pages.dart';
import 'package:hg_app/core/router/app_routes.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 固定尺寸的假页面：用来证明 `PageTagFrame` 的 `StackFit.passthrough`
/// **没有**把被包页面的尺寸改掉（换成 `expand` 时本用例会红）。
class _FixedSizePage extends StatelessWidget {
  const _FixedSizePage();

  @override
  Widget build(BuildContext context) => const SizedBox(width: 50, height: 30);
}

void main() {
  tearDown(() {
    debugPageTagOverride = null;
    Get.reset();
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('路由表里每个 GetPage 都包了 PageTagFrame（新增路由漏包会红）', () {
    for (final page in AppPages.pages) {
      final Widget built = page.page();
      expect(
        built,
        isA<PageTagFrame>(),
        reason: '${page.name} 没有包 PageTagFrame —— 角标会缺这一页',
      );
      expect(
        (built as PageTagFrame).child.runtimeType.toString(),
        endsWith('View'),
        reason: '${page.name} 角标包住的应当是该页的 View',
      );
    }
  });

  testWidgets('flutter test 下默认关：不渲染类名，布局与没包这一层完全一致', (tester) async {
    expect(
      kPageTagEnabled,
      isFalse,
      reason: '默认关是为了不污染既有 widget 测试的 find.text 断言',
    );

    await tester.pumpWidget(
      const GetMaterialApp(
        home: Center(child: PageTagFrame(child: _FixedSizePage())),
      ),
    );

    expect(find.byType(PageTagFrame), findsOneWidget);
    expect(
      find.textContaining('_FixedSizePage'),
      findsNothing,
      reason: '关掉时不得有任何角标文本',
    );
    expect(tester.getSize(find.byType(_FixedSizePage)), const Size(50, 30));
  });

  testWidgets('开启时：角落显示页面类名，且不改被包页面的尺寸', (tester) async {
    debugPageTagOverride = true;

    await tester.pumpWidget(
      const GetMaterialApp(
        home: Center(child: PageTagFrame(child: _FixedSizePage())),
      ),
    );

    expect(find.textContaining('_FixedSizePage'), findsOneWidget);
    expect(
      tester.getSize(find.byType(_FixedSizePage)),
      const Size(50, 30),
      reason: 'passthrough 才不改布局；若改成 StackFit.expand 这里会变成整屏',
    );
  });

  testWidgets('主壳：4 个 Tab 子视图各自包了角标（它们不是路由，路由层看不到）', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    await LocalStore.init();
    // ⚠️ 刻意**不注册** DioClient 与各业务 Api：4 个 Tab 都走「依赖缺失 → 错误态」分支，
    //    不会发任何真实请求（与 `splash_boot_test.dart` 同样的取舍）。
    Get.put<SessionController>(
      SessionController(DioClient.create()),
      permanent: true,
    );

    await tester.pumpWidget(
      GetMaterialApp(initialRoute: AppRoutes.shell, getPages: AppPages.pages),
    );
    await tester.pumpAndSettle(
      const Duration(milliseconds: 100),
      EnginePhase.sendSemanticsUpdate,
      const Duration(seconds: 10),
    );

    // 主壳路由自身 1 个 + 4 个 Tab 子视图 = 5
    // ⚠️ 必须 `skipOffstage: false`：`IndexedStack` 只把选中的那个 Tab 放在台上，
    // 其余 3 个是 offstage，默认查找会漏掉它们。
    expect(
      find.byType(PageTagFrame, skipOffstage: false),
      findsNWidgets(5),
      reason: 'Tab 子视图没有路由，必须在 shell_view 里各自包一层',
    );
  });
}
