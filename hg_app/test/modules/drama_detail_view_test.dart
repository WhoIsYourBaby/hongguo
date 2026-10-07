// 剧详情 widget 测试 —— 对应 `specs/content_drama_detail.yaml`。
//
// 覆盖规格 acceptance_criteria 里最容易写错的几条：
//   ① 集数 = `episodes` 数组长度（**不是** totalEpisodes）；
//   ② 锁状态只信 `canPlay`（不看 `isFree`）；
//   ③ 未登录（isFavorite == null）不显示「已收藏」，点击先走登录；
//   ④ 有续播记录 → 「继续观看 · 第 N 集」；
//   ⑤ 20601 → 只报错、不渲染任何剧数据；
//   ⑥ episodes 为空 → 隐藏主按钮、收藏仍在；
//   ⑦ 页面不出现评论区入口。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/content_api.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/modules/drama_detail/drama_detail_view.dart';

import 'fake_content_api.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  /// 走真实路由模式（`/drama/:id`），这样 `Get.parameters['id']` 有值 ——
  /// 与 Lead 注册路由后的运行路径一致。
  ///
  /// [withPlay] 为真时登记 `/play/:dramaId/:episodeId` 占位页 —— 只有要断言
  /// 「跳播放页带了什么参数」的用例才需要（`openEpisode` 开头有路由登记守卫）。
  Future<void> pumpDetail(
    WidgetTester tester,
    FakeContentApi api, {
    String path = '/drama/4485',
    bool withPlay = false,
  }) async {
    usePhoneSurface(tester);
    Get.put<ContentApi>(api);
    await tester.pumpWidget(
      GetMaterialApp(
        getPages: [
          GetPage(name: '/drama/:id', page: () => const DramaDetailView()),
          GetPage(
            name: '/login',
            page: () => const Scaffold(body: Text('登录页占位')),
          ),
          if (withPlay)
            GetPage(
              name: '/play/:dramaId/:episodeId',
              page: () => const Scaffold(body: Text('播放页占位')),
            ),
        ],
        initialRoute: path,
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('集数以 episodes 数组为准：totalEpisodes 更大也不补位', (tester) async {
    final api = FakeContentApi(
      onDetail: (_) async => ok(
        detailFixture(
          totalEpisodes: 9, // 仅作参考展示
          episodes: [
            epFixture(id: 7279, epNo: 1, isFree: true, canPlay: true),
            epFixture(id: 7280, epNo: 2),
          ],
        ),
      ),
    );
    await pumpDetail(tester, api);

    expect(find.byKey(const Key('detail-ep-1')), findsOneWidget);
    expect(find.byKey(const Key('detail-ep-2')), findsOneWidget);
    // ⚠️ 不得按 totalEpisodes(9) 补位
    expect(find.byKey(const Key('detail-ep-9')), findsNothing);
    expect(find.text('共 9 集'), findsNothing);
  });

  testWidgets('锁状态只信 canPlay：isFree 与 canPlay 冲突时以 canPlay 为准', (tester) async {
    final api = FakeContentApi(
      onDetail: (_) async => ok(
        detailFixture(
          episodes: [
            // isFree=true 但 canPlay=true（服务端判定可播）
            epFixture(id: 1, epNo: 1, isFree: true, canPlay: true),
            // isFree=false 且 canPlay=false → 必须加锁
            epFixture(id: 2, epNo: 2, isFree: false, canPlay: false),
            // isFree=false 但 canPlay=true（例如金币已解锁）→ 不得加锁
            epFixture(id: 3, epNo: 3, isFree: false, canPlay: true),
          ],
        ),
      ),
    );
    await pumpDetail(tester, api);

    Finder lockIn(int epNo) => find.descendant(
      of: find.byKey(Key('detail-ep-$epNo')),
      matching: find.byIcon(Icons.lock_outline),
    );

    expect(lockIn(1), findsNothing);
    expect(lockIn(2), findsOneWidget);
    expect(lockIn(3), findsNothing, reason: 'canPlay=true 的集不得显示锁');
  });

  testWidgets('未登录（isFavorite==null）：不显示已收藏，点击先跳登录', (tester) async {
    final api = FakeContentApi(
      onDetail: (_) async => ok(detailFixture(isFavorite: null)),
    );
    await pumpDetail(tester, api);

    expect(find.text('收藏'), findsOneWidget);
    expect(find.text('已收藏'), findsNothing);

    await tester.tap(find.byKey(const Key('detail-favorite')));
    await tester.pumpAndSettle();

    expect(find.text('登录页占位'), findsOneWidget);
    final args = Get.arguments;
    expect(args is Map, isTrue);
    if (args is Map) {
      expect(args['redirect'], '/drama/4485');
      expect(args['intent'], 'favorite:4485');
    }
  });

  testWidgets('有续播记录：主按钮显示「继续观看 · 第 N 集」', (tester) async {
    final api = FakeContentApi(
      onDetail: (_) async => ok(
        detailFixture(
          isFavorite: false,
          resumeEpisodeId: 7280,
          resumeProgressMs: 372000, // 06:12
          episodes: [
            epFixture(id: 7279, epNo: 1, isFree: true, canPlay: true),
            epFixture(id: 7280, epNo: 2),
          ],
        ),
      ),
    );
    await pumpDetail(tester, api);

    expect(find.text('继续观看 · 第 2 集'), findsOneWidget);
    expect(find.textContaining('06:12'), findsOneWidget);
    expect(find.text('开始观看'), findsNothing);
  });

  testWidgets('⚠️ 只有主按钮携带续播位；宫格点集（含续播那一集）一律从 0 起播', (tester) async {
    final api = FakeContentApi(
      onDetail: (_) async => ok(
        detailFixture(
          isFavorite: false,
          resumeEpisodeId: 7280,
          resumeProgressMs: 372000, // 06:12
          episodes: [
            epFixture(id: 7279, epNo: 1, isFree: true, canPlay: true),
            epFixture(id: 7280, epNo: 2),
          ],
        ),
      ),
    );
    await pumpDetail(tester, api, withPlay: true);

    // ① 主按钮「继续观看 · 第 2 集」= 用户显式确认续播 → 带 startPositionMs
    //    （路由参数名统一用播放页口径；c03 那份数据仍叫 resumeProgressMs）
    await tester.tap(find.byKey(const Key('detail-main-cta')));
    await tester.pumpAndSettle();
    expect(find.text('播放页占位'), findsOneWidget);
    var args = Get.arguments;
    expect(args is Map, isTrue);
    expect((args as Map)['episodeId'], 7280);
    expect(args['startPositionMs'], 372000);

    Get.back();
    await tester.pumpAndSettle();

    // ② 宫格点第 1 集 = 显式选集 → **不带**续播位（播放页读不到就从 0 起播）
    await tester.ensureVisible(find.byKey(const Key('detail-ep-1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('detail-ep-1')));
    await tester.pumpAndSettle();
    expect(find.text('播放页占位'), findsOneWidget);
    args = Get.arguments as Map;
    expect(args['episodeId'], 7279);
    expect(
      args.containsKey('startPositionMs'),
      isFalse,
      reason: '点集是重看，不是续播 —— 不能把续播位塞给播放页',
    );

    Get.back();
    await tester.pumpAndSettle();

    // ③ 点**续播那一集**（第 2 集）同样从 0 开始
    await tester.ensureVisible(find.byKey(const Key('detail-ep-2')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('detail-ep-2')));
    await tester.pumpAndSettle();
    args = Get.arguments as Map;
    expect(args['episodeId'], 7280);
    expect(args.containsKey('startPositionMs'), isFalse);
  });

  testWidgets('20601：展示不存在提示，且不渲染任何剧数据', (tester) async {
    final api = FakeContentApi(
      onDetail: (_) async =>
          throw const BizException(code: 20601, message: '剧不存在或已下架'),
    );
    await pumpDetail(tester, api);

    expect(find.byKey(const Key('detail-not-found')), findsOneWidget);
    expect(find.text('剧不存在或已下架'), findsOneWidget);
    expect(find.text('开始观看'), findsNothing);
    expect(find.byKey(const Key('detail-episode-grid')), findsNothing);
    expect(find.byKey(const Key('detail-favorite')), findsNothing);
  });

  testWidgets('episodes 为空：隐藏主按钮，收藏仍可用', (tester) async {
    final api = FakeContentApi(
      onDetail: (_) async => ok(
        detailFixture(isFavorite: false, episodes: const <EpisodeItem>[]),
      ),
    );
    await pumpDetail(tester, api);

    expect(find.byKey(const Key('detail-empty-episodes')), findsOneWidget);
    expect(find.text('暂无剧集'), findsOneWidget);
    expect(find.byKey(const Key('detail-main-cta')), findsNothing);
    expect(find.byKey(const Key('detail-favorite')), findsOneWidget);
  });

  testWidgets('页面不出现评论区入口', (tester) async {
    final api = FakeContentApi(
      onDetail: (_) async => ok(detailFixture(isFavorite: false)),
    );
    await pumpDetail(tester, api);

    expect(find.textContaining('评论'), findsNothing);
    expect(find.textContaining('Comment'), findsNothing);
  });
}
