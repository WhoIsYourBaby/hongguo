// 观看历史 widget 测试 —— 对应 `specs/play_watch_history.yaml`。
//
// 重点钉住：
//   ① **每剧一条** + 条目展示「看到第 N 集」与进度；
//   ② 游标分页：**`nextCursor` 原样回传**（客户端不构造、不解析）；
//      `hasMore == false` 时不再请求；
//   ③ 未登录**不请求历史接口**，先走登录；
//   ④ 删除单条 / 清空都幂等，清空要二次确认；
//   ⑤ 点击条目进播放页要带 `startPositionMs = progressMs`，返回后刷新。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/models/play_models.dart';
import 'package:hg_app/modules/play/play_history_logic.dart';
import 'package:hg_app/modules/play/play_history_view.dart';

import '../fake_content_api.dart' show ok;
import 'fake_play_apis.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  ApiEnvelope<CursorData<PlayHistoryItem>> pageOf(
    List<PlayHistoryItem> list, {
    String? nextCursor,
  }) => ok(
    CursorData<PlayHistoryItem>(
      list: list,
      nextCursor: nextCursor,
      hasMore: nextCursor != null,
    ),
  );

  Future<PlayHistoryLogic> pumpHistory(
    WidgetTester tester, {
    required FakePlayApi api,
    bool loggedIn = true,
    void Function(Object? args)? captureArgs,
  }) async {
    usePhoneSurface(tester);
    final logic = PlayHistoryLogic(api: api, isLoggedIn: () => loggedIn);
    await tester.pumpWidget(
      GetMaterialApp(
        initialRoute: '/history',
        getPages: [
          GetPage(name: '/history', page: () => const PlayHistoryView()),
          GetPage(
            name: '/play/:dramaId/:episodeId',
            page: () {
              captureArgs?.call(Get.arguments);
              return const Scaffold(body: Text('player-page'));
            },
          ),
          GetPage(name: '/login', page: () => const Scaffold(body: Text('login-page'))),
        ],
        initialBinding: BindingsBuilder(() => Get.put<PlayHistoryLogic>(logic)),
      ),
    );
    await tester.pump();
    await tester.pump();
    return logic;
  }

  testWidgets('首屏：骨架 → 列表；每剧一条，展示「看到第 N 集」与进度', (tester) async {
    final api = FakePlayApi(
      onHistory: (_, _) async => pageOf([
        historyItemFixture(
          dramaId: 4485,
          epNo: 12,
          progressMs: 20000,
          durationMs: 60000,
        ),
      ]),
    );

    await pumpHistory(tester, api: api);

    expect(find.byKey(const Key('play-history-skeleton')), findsNothing);
    expect(find.byKey(const Key('play-history-item-4485')), findsOneWidget);
    expect(find.text('你好少年'), findsOneWidget);
    expect(find.text('看到第 12 集'), findsOneWidget);
    expect(find.text('已看 33%'), findsOneWidget);
    // 没有更多（hasMore false）
    expect(find.byKey(const Key('play-history-no-more')), findsOneWidget);
  });

  testWidgets('空列表 → 空态 + 去剧场入口（隐藏清空）', (tester) async {
    final api = FakePlayApi(onHistory: (_, _) async => pageOf([]));

    await pumpHistory(tester, api: api);

    expect(find.byKey(const Key('play-history-empty')), findsOneWidget);
    expect(find.text('还没有观看记录'), findsOneWidget);
    expect(find.byKey(const Key('play-history-clear')), findsNothing);
  });

  testWidgets('⚠️ 未登录：**不请求历史接口**，显示未登录态 + 去登录', (tester) async {
    final api = FakePlayApi();

    await pumpHistory(tester, api: api, loggedIn: false);

    expect(api.historyCalls, isEmpty, reason: '未登录不请求历史接口');
    expect(find.byKey(const Key('play-history-guest')), findsOneWidget);
    expect(find.text('登录后查看观看历史'), findsOneWidget);
  });

  testWidgets('⚠️ 翻页：nextCursor **原样回传**（不构造、不解析）', (tester) async {
    const cursor = 'eyJ1cGRhdGVkQXQiOiIyMDI2LTA5LTI5VDEwOjAwOjAwLjAwMFoiLCJpZCI6NDJ9';
    final api = FakePlayApi(
      onHistory: (cursorArg, _) async {
        if (cursorArg == null) {
          return pageOf([historyItemFixture(dramaId: 4485)], nextCursor: cursor);
        }
        return pageOf([historyItemFixture(dramaId: 4486, dramaTitle: '另一部剧')]);
      },
    );

    await pumpHistory(tester, api: api);
    expect(find.byKey(const Key('play-history-more')), findsOneWidget);

    await tester.tap(find.byKey(const Key('play-history-more')));
    await tester.pump();
    await tester.pump();

    expect(api.historyCalls.length, 2);
    // 第二次请求原样带回服务端给的游标
    expect(api.historyCalls[1].cursor, cursor);
    expect(find.byKey(const Key('play-history-item-4486')), findsOneWidget);
    // 到底了 → 没有更多
    expect(find.byKey(const Key('play-history-no-more')), findsOneWidget);
  });

  testWidgets('⚠️ hasMore == false 时不再发起翻页请求', (tester) async {
    final api = FakePlayApi(
      onHistory: (_, _) async => pageOf([historyItemFixture()]),
    );

    await pumpHistory(tester, api: api);
    final callsAfterFirst = api.historyCalls.length;

    // 连续下拉/触底都不该再请求
    await tester.drag(find.byKey(const Key('play-history-list')), const Offset(0, -600));
    await tester.pump();
    await tester.pump();

    expect(api.historyCalls.length, callsAfterFirst);
  });

  testWidgets('删除单条：条目消失；重复删除不报错（幂等）', (tester) async {
    final api = FakePlayApi(
      onHistory: (_, _) async => pageOf([historyItemFixture(dramaId: 4485)]),
    );

    final logic = await pumpHistory(tester, api: api);
    await tester.tap(find.byKey(const Key('play-history-delete-4485')));
    await tester.pump();
    await tester.pump();

    expect(api.deleteCalls, [4485]);
    expect(find.byKey(const Key('play-history-item-4485')), findsNothing);

    // 幂等：对同一条再删一次仍成功（服务端不存在也返回成功），不抛异常
    await logic.deleteOne(4485);
    expect(api.deleteCalls, [4485, 4485]);
  });

  testWidgets('清空：二次确认后列表变空态', (tester) async {
    final api = FakePlayApi(
      onHistory: (_, _) async => pageOf([historyItemFixture(dramaId: 4485)]),
    );

    await pumpHistory(tester, api: api);
    await tester.tap(find.byKey(const Key('play-history-clear')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('play-history-clear-dialog')), findsOneWidget);
    expect(find.textContaining('无法恢复'), findsOneWidget);

    await tester.tap(find.byKey(const Key('play-history-clear-confirm')));
    await tester.pumpAndSettle();

    expect(api.clearCalls, 1);
    expect(find.byKey(const Key('play-history-empty')), findsOneWidget);
  });

  testWidgets('清空确认可以取消（不调用接口）', (tester) async {
    final api = FakePlayApi(
      onHistory: (_, _) async => pageOf([historyItemFixture(dramaId: 4485)]),
    );

    await pumpHistory(tester, api: api);
    await tester.tap(find.byKey(const Key('play-history-clear')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('play-history-clear-cancel')));
    await tester.pumpAndSettle();

    expect(api.clearCalls, 0);
    expect(find.byKey(const Key('play-history-item-4485')), findsOneWidget);
  });

  testWidgets('首屏失败 → 整块错误态 + 重试', (tester) async {
    var calls = 0;
    final api = FakePlayApi(
      onHistory: (_, _) async {
        calls += 1;
        if (calls == 1) {
          return const ApiEnvelope<CursorData<PlayHistoryItem>>(
            code: 90001,
            message: '服务端开小差了',
          );
        }
        return pageOf([historyItemFixture(dramaId: 4485)]);
      },
    );

    await pumpHistory(tester, api: api);

    expect(find.byKey(const Key('play-history-error')), findsOneWidget);
    expect(find.text('历史没加载出来'), findsOneWidget);

    await tester.tap(find.byKey(const Key('play-history-state-action')));
    await tester.pump();
    await tester.pump();
    expect(find.byKey(const Key('play-history-item-4485')), findsOneWidget);
  });

  testWidgets('⚠️ 点条目进播放页：带 dramaId / episodeId / startPositionMs', (tester) async {
    Object? captured;
    final api = FakePlayApi(
      onHistory: (_, _) async => pageOf([
        historyItemFixture(
          dramaId: 4485,
          episodeId: 7279,
          progressMs: 20000,
        ),
      ]),
    );

    await pumpHistory(tester, api: api, captureArgs: (args) => captured = args);
    await tester.tap(find.byKey(const Key('play-history-item-4485')));
    await tester.pumpAndSettle();

    expect(find.text('player-page'), findsOneWidget);
    expect(captured, isA<Map>());
    final args = captured! as Map;
    expect(args['dramaId'], 4485);
    expect(args['episodeId'], 7279);
    // 续播位置不是 0
    expect(args['startPositionMs'], 20000);

    // 返回后刷新该条进度（规格 navigation.return_value）
    final callsBeforeBack = api.historyCalls.length;
    Get.back();
    await tester.pumpAndSettle();
    expect(api.historyCalls.length, greaterThan(callsBeforeBack));
  });
}
