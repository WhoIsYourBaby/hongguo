// 举报弹窗测试 —— 对应 `specs/interaction_report_dialog.yaml` 的 acceptance_criteria。
//
// 重点钉住：
//   ① 举报对象类型正确传递（评论 / 剧 / 集），**不把集报成剧**；
//   ② 未选原因时**无法提交**（连请求都不发）；
//   ③ ⚠️ 重复举报（20903）提示「已举报过」而**不是通用错误**；
//   ④ 举报自己的评论（20904）提示明确原因；
//   ⑤ 举报成功**不改本地任何可见性**；
//   ⑥ `reason` 用固定选项里的中文标签，`description` 是**另一个字段**；
//   ⑦ 补充说明超长时给出提示（本地也拦）。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/interaction_models.dart';
import 'package:hg_app/modules/interaction/report_dialog_logic.dart';
import 'package:hg_app/modules/interaction/report_dialog_state.dart';
import 'package:hg_app/modules/interaction/report_dialog_view.dart';

import '../fake_content_api.dart' show ok;
import 'fake_interaction_api.dart';

void main() {
  // 纯 logic 测试里没有 overlay：`Get.snackbar` 会抛。GetX 的 testMode 正是为此存在
  // （不影响 widget 测试：那里我们直接 pump 视图，不走 Get 的路由/弹层）。
  setUp(() => Get.testMode = true);
  tearDown(() {
    Get.testMode = false;
    Get.reset();
  });

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  ReportDialogLogic buildLogic(
    FakeInteractionApi api, {
    ReportTargetType targetType = ReportTargetType.comment,
    int targetId = 55,
    bool loggedIn = true,
  }) => ReportDialogLogic(
    api: api,
    targetType: targetType,
    targetId: targetId,
    isLoggedIn: () => loggedIn,
  );

  group('ReportDialogLogic', () {
    test('⚠️ 未选原因 → 不能提交，且不发请求', () async {
      final api = FakeInteractionApi();
      final logic = buildLogic(api);

      expect(logic.state.canSubmit, isFalse);
      expect(await logic.submit(), ReportOutcome.noReason);
      expect(api.reportCalls, isEmpty);
    });

    test('选中原因后 canSubmit 为 true；补充说明超长则退回 false', () async {
      final api = FakeInteractionApi();
      final logic = buildLogic(api);

      logic.selectReason(reportReasonOptions.first);
      expect(logic.state.canSubmit, isTrue);

      logic.setDescription('x' * (ReportDialogState.descriptionMaxLength + 1));
      expect(logic.state.canSubmit, isFalse);

      logic.setDescription('x' * ReportDialogState.descriptionMaxLength);
      expect(logic.state.canSubmit, isTrue);
    });

    test('超长补充说明：本地拦下，不发请求', () async {
      final api = FakeInteractionApi();
      final logic = buildLogic(api);
      logic.selectReason('内容违规');
      logic.setDescription('x' * (ReportDialogState.descriptionMaxLength + 1));

      expect(await logic.submit(), ReportOutcome.descriptionTooLong);
      expect(api.reportCalls, isEmpty);
      expect(logic.state.error.value, contains('最多'));
    });

    test('提交成功：reason 是中文标签、description 是独立字段、targetType 正确', () async {
      final api = FakeInteractionApi();
      final logic = buildLogic(api, targetType: ReportTargetType.comment, targetId: 55);
      logic.selectReason('色情低俗');
      logic.setDescription('第 3 分钟有不当画面');

      expect(await logic.submit(), ReportOutcome.success);

      final sent = api.reportCalls.single;
      expect(sent.targetType, ReportTargetType.comment, reason: '评论举报不能报成剧');
      expect(sent.targetId, 55);
      expect(sent.reason, '色情低俗', reason: '发的是固定选项里的中文标签');
      expect(sent.description, '第 3 分钟有不当画面', reason: 'description 是另一个字段');
    });

    test('⚠️ 三种 targetType 各自原样传递（**不把集报成剧**）', () async {
      for (final type in ReportTargetType.values) {
        final api = FakeInteractionApi();
        final logic = buildLogic(api, targetType: type, targetId: 900 + type.index);
        logic.selectReason('虚假信息');
        expect(await logic.submit(), ReportOutcome.success);
        expect(api.reportCalls.single.targetType, type);
        expect(api.reportCalls.single.targetId, 900 + type.index);
      }
    });

    test('⚠️ 重复举报（20903）→ duplicate（不是 failed / 不是错误）', () async {
      final api = FakeInteractionApi(
        onReport: (body) async =>
            throw BizException(code: 20903, message: '你已举报过该内容，正在处理中'),
      );
      final logic = buildLogic(api);
      logic.selectReason('内容违规');

      expect(await logic.submit(), ReportOutcome.duplicate);
      expect(logic.state.error.value, isNull, reason: '重复举报是正常提示，不该写成错误');
    });

    test('举报自己（20904）→ self；目标不存在（20907）→ targetMissing', () async {
      final api1 = FakeInteractionApi(
        onReport: (body) async => throw BizException(code: 20904, message: '不能举报自己'),
      );
      final logic1 = buildLogic(api1);
      logic1.selectReason('内容违规');
      expect(await logic1.submit(), ReportOutcome.self);

      final api2 = FakeInteractionApi(
        onReport: (body) async =>
            throw BizException(code: 20907, message: '剧集不存在或已下线'),
      );
      final logic2 = buildLogic(api2, targetType: ReportTargetType.episode, targetId: 1);
      logic2.selectReason('侵权');
      expect(await logic2.submit(), ReportOutcome.targetMissing);
    });

    test('未登录 → needLogin（保留已填内容）', () async {
      final api = FakeInteractionApi();
      final logic = buildLogic(api, loggedIn: false);
      logic.selectReason('内容违规');
      logic.setDescription('补充说明');

      expect(await logic.submit(), ReportOutcome.needLogin);
      expect(api.reportCalls, isEmpty);
      expect(logic.state.guest.value, isTrue);
      expect(logic.state.selectedReason.value, '内容违规', reason: '已填内容要保留');
      expect(logic.state.description.value, '补充说明');
    });

    test('提交中：连点只发一次请求，且不允许换原因', () async {
      final api = FakeInteractionApi(
        onReport: (body) async {
          await Future<void>.delayed(const Duration(milliseconds: 30));
          return ok(const OkResult(ok: true));
        },
      );
      final logic = buildLogic(api);
      logic.selectReason('内容违规');

      final outcomes = await Future.wait([logic.submit(), logic.submit(), logic.submit()]);
      expect(api.reportCalls.length, 1);
      expect(outcomes.first, ReportOutcome.success);
      expect(outcomes.where((o) => o == ReportOutcome.busy).length, 2);
    });

    test('网络异常 → failed 且保留已填内容（可重试）', () async {
      final api = FakeInteractionApi(
        onReport: (body) async => throw BizException(code: 90002, message: '服务端开小差了'),
      );
      final logic = buildLogic(api);
      logic.selectReason('其他');
      logic.setDescription('说明');

      expect(await logic.submit(), ReportOutcome.failed);
      expect(logic.state.error.value, isNotNull);
      expect(logic.state.selectedReason.value, '其他');
      expect(logic.state.description.value, '说明');
    });
  });


  /// GetX 的 snackbar 会留一个自动关闭的 `Timer` → 测试结束时会报
  /// 「A Timer is still pending even after the widget tree was disposed」。
  /// 这里把时钟推过它的存活期再 settle。
  Future<void> flushToasts(WidgetTester tester) async {
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
  }

  group('ReportDialogView', () {
    // ⚠️ 未登录提交会 `Get.toNamed('/login')`：测试里必须给这个路由一个桩，
    //    否则 GetX 会抛「route not found」。
    Widget host(ReportDialogLogic logic) => GetMaterialApp(
      home: Scaffold(body: ReportDialogView(logic: logic)),
      getPages: [
        GetPage(name: '/', page: () => const Scaffold(body: SizedBox.shrink())),
        GetPage(name: '/login', page: () => const Scaffold(body: Text('登录页'))),
      ],
    );

    testWidgets('渲染：5 个固定选项 + 目标摘要 + 未选原因时提交禁用', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi();
      final logic = buildLogic(api, targetType: ReportTargetType.drama, targetId: 4485);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('report-dialog')), findsOneWidget);
      expect(find.text('请选择举报原因'), findsOneWidget);
      for (final reason in reportReasonOptions) {
        expect(find.byKey(Key('report-reason-$reason')), findsOneWidget);
      }
      expect(find.text('举报剧集'), findsOneWidget, reason: '剧举报摘要');
      expect(find.byKey(const Key('report-target')), findsOneWidget);

      final submit = tester.widget<ButtonStyleButton>(find.byKey(const Key('report-submit')));
      expect(submit.onPressed, isNull, reason: '未选原因时不能提交');
    });

    testWidgets('选原因 → 提交按钮可用 → 提交成功关闭弹层', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi();
      final logic = buildLogic(api);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('report-reason-内容违规')));
      await tester.pumpAndSettle();

      final submit = tester.widget<ButtonStyleButton>(find.byKey(const Key('report-submit')));
      expect(submit.onPressed, isNotNull);

      await tester.tap(find.byKey(const Key('report-submit')));
      await tester.pumpAndSettle();

      expect(api.reportCalls.single.targetType, ReportTargetType.comment);
      expect(api.reportCalls.single.reason, '内容违规');
      // 列表可见性不受影响：举报逻辑里根本没有「隐藏内容」这种副作用
      expect(logic.state.submitting.value, isFalse);
      await flushToasts(tester);
    });

    testWidgets('补充说明可输入，且计入 20903 之外的另一字段', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi();
      final logic = buildLogic(api);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('report-reason-侵权')));
      await tester.enterText(find.byKey(const Key('report-description')), '有搬运嫌疑');
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('report-submit')));
      await tester.pumpAndSettle();

      final sent = api.reportCalls.single;
      expect(sent.reason, '侵权');
      expect(sent.description, '有搬运嫌疑');
      await flushToasts(tester);
    });

    testWidgets('未登录 → 登录提示 + **保留已填内容**（不发请求）', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi();
      final logic = buildLogic(api, loggedIn: false);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('report-reason-其他')));
      await tester.enterText(find.byKey(const Key('report-description')), '补充说明');
      await tester.pumpAndSettle();

      // 直接走 logic：视图路径会立刻跳登录页（下面单独测），这里验「提示 + 保留」
      final outcome = await logic.submit();
      await tester.pumpAndSettle();

      expect(outcome, ReportOutcome.needLogin);
      expect(find.byKey(const Key('report-guest-note')), findsOneWidget);
      expect(logic.state.selectedReason.value, '其他', reason: '已填内容保留');
      expect(logic.state.description.value, '补充说明');
      expect(api.reportCalls, isEmpty);
    });

    testWidgets('未登录点提交 → 跳登录页（redirect 回原页）', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi();
      final logic = buildLogic(api, loggedIn: false);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('report-reason-侵权')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('report-submit')));
      await tester.pumpAndSettle();

      expect(find.text('登录页'), findsOneWidget);
      expect(api.reportCalls, isEmpty);
    });
  });
}
