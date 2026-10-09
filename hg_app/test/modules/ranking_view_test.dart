// 榜单 widget 测试 —— 对应 `specs/content_ranking.yaml`。
//
// 三条最关键的规则：
//   ① 四个 Tab **各自独立请求**、切换不复用上一个榜的数据；
//   ② 名次按**数组下标**派生，客户端**不重排**；
//   ③ 某个榜单为空只影响该 Tab。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/content_api.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/modules/ranking/ranking_view.dart';

import 'fake_content_api.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  Future<void> pumpRanking(WidgetTester tester, FakeContentApi api) async {
    usePhoneSurface(tester);
    Get.put<ContentApi>(api);
    await tester.pumpWidget(
      const GetMaterialApp(home: Scaffold(body: RankingView())),
    );
  }

  testWidgets('四个榜单各自独立请求：切换 Tab 不复用上一个榜的结果', (tester) async {
    final api = FakeContentApi(
      onRankings: (type, _) async => switch (type) {
        'hot' => ok([cardFixture(id: 1, title: '热播剧A')]),
        'rising' => ok([cardFixture(id: 2, title: '飙升剧B')]),
        'newest' => ok([cardFixture(id: 3, title: '新剧C')]),
        _ => ok(const <DramaCard>[]),
      },
    );
    await pumpRanking(tester, api);
    await tester.pumpAndSettle();

    expect(find.text('热播剧A'), findsOneWidget);
    expect(api.rankingCalls, ['hot']);

    await tester.tap(find.byKey(const Key('ranking-tab-rising')));
    await tester.pumpAndSettle();
    expect(find.text('飙升剧B'), findsOneWidget);
    expect(find.text('热播剧A'), findsNothing, reason: '不得复用上一个榜单的内容');
    expect(api.rankingCalls, ['hot', 'rising']);

    // 已加载过的 Tab：先展示缓存，不重复请求（首次进入才请求）
    await tester.tap(find.byKey(const Key('ranking-tab-hot')));
    await tester.pumpAndSettle();
    expect(find.text('热播剧A'), findsOneWidget);
    expect(api.rankingCalls, ['hot', 'rising']);
  });

  testWidgets('名次按数组下标派生，且 1–3 名有区分（客户端不重排）', (tester) async {
    final api = FakeContentApi(
      onRankings: (_, _) async => ok([
        cardFixture(id: 1, title: '第一'),
        cardFixture(id: 2, title: '第二'),
        cardFixture(id: 3, title: '第三'),
        cardFixture(id: 4, title: '第四'),
      ]),
    );
    await pumpRanking(tester, api);
    await tester.pumpAndSettle();

    for (final rank in ['1', '2', '3', '4']) {
      expect(find.text(rank), findsOneWidget, reason: '名次角标 $rank');
    }
    // 顺序与服务端返回完全一致（不重排）
    final y1 = tester.getTopLeft(find.text('第一')).dy;
    final y2 = tester.getTopLeft(find.text('第二')).dy;
    final y4 = tester.getTopLeft(find.text('第四')).dy;
    expect(y1 < y2 && y2 < y4, isTrue);
  });

  testWidgets('某个榜单为空只影响该 Tab（完结榜）', (tester) async {
    final api = FakeContentApi(
      onRankings: (type, _) async => type == 'finished'
          ? ok(const <DramaCard>[])
          : ok([cardFixture(id: 1, title: '热播剧A')]),
    );
    await pumpRanking(tester, api);
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('ranking-tab-finished')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('ranking-empty')), findsOneWidget);
    expect(find.text('该榜单暂无数据'), findsOneWidget);

    // 切回热播：数据还在（空态不影响别的 Tab）
    await tester.tap(find.byKey(const Key('ranking-tab-hot')));
    await tester.pumpAndSettle();
    expect(find.text('热播剧A'), findsOneWidget);
    expect(find.byKey(const Key('ranking-empty')), findsNothing);
  });

  testWidgets('榜单加载失败：错误态（服务端 message）+ 重试成功', (tester) async {
    var calls = 0;
    final api = FakeContentApi(
      onRankings: (_, _) async {
        calls++;
        if (calls == 1) {
          throw const HttpFailure(statusCode: 500, message: '服务异常，请稍后重试');
        }
        return ok([cardFixture(id: 1, title: '热播剧A')]);
      },
    );
    await pumpRanking(tester, api);
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('ranking-error')), findsOneWidget);
    expect(find.text('服务异常，请稍后重试'), findsOneWidget);

    await tester.tap(find.text('重试'));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('ranking-error')), findsNothing);
    expect(find.text('热播剧A'), findsOneWidget);
  });

  // ────────────────────────── 导航：进入播放页（首集起播） ──────────────────────────

  testWidgets('⚠️ 点榜单行 → 播放页**首集起播**（不再进剧详情，只传 dramaId）', (tester) async {
    usePhoneSurface(tester);
    final api = FakeContentApi(
      onRankings: (type, limit) async => ok([cardFixture(id: 4485, title: '热播剧A')]),
    );
    Get.put<ContentApi>(api);
    await tester.pumpWidget(
      GetMaterialApp(
        home: const Scaffold(body: RankingView()),
        getPages: [
          GetPage(
            name: '/play/:dramaId',
            page: () => const Scaffold(body: Text('play-first-episode')),
          ),
          GetPage(
            name: '/drama/:id',
            page: () => const Scaffold(body: Text('drama-detail')),
          ),
        ],
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('热播剧A'));
    await tester.pumpAndSettle();

    expect(Get.currentRoute, '/play/4485');
    expect(find.text('play-first-episode'), findsOneWidget);
    expect(find.text('drama-detail'), findsNothing, reason: '不再经剧详情中转');
  });
}
