// 冒烟测试：**不 pump 整个 App**。
//
// 为什么不 pump `HgApp`：它会在启动时初始化 SharedPreferences 与 Dio，并跳转启动页，
// 那属于集成测试的范畴（见 docs/05 的验证清单）。widget 测试只验证「主题能装配 + 基础控件能渲染」，
// 保证 `core/theme` 不被打断。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/core/theme/app_theme.dart';
import 'package:hg_app/core/theme/yemei_colors.dart';

void main() {
  testWidgets('夜魅主题可装配且主色正确', (tester) async {
    final theme = AppTheme.dark();

    expect(theme.brightness, Brightness.dark);
    expect(theme.colorScheme.primary, YemeiColors.accent);
    expect(theme.scaffoldBackgroundColor, YemeiColors.ink);
    expect(theme.textTheme.bodyMedium?.color, YemeiColors.text);

    await tester.pumpWidget(
      MaterialApp(
        theme: theme,
        home: Scaffold(
          body: ElevatedButton(onPressed: () {}, child: const Text('登录')),
        ),
      ),
    );

    expect(find.text('登录'), findsOneWidget);
    expect(find.byType(ElevatedButton), findsOneWidget);
  });
}
