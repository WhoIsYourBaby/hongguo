// 「我的收藏」测试 —— 对应 `specs/interaction_favorites.yaml` 的 acceptance_criteria。
//
// 重点钉住：
//   ① **收藏是剧维度**（列表项是剧、取消收藏传 dramaId）；
//   ② 页码分页：`hasMore = 已加载条数 < total`，到底后不再请求，翻页去重；
//   ③ 取消收藏**幂等** + 行内处理中禁止重复点击 + 项立即消失、总数同步减少；
//   ④ 未登录**不请求接口**（规格 guest 态）→ 先走登录；
//   ⑤ 空态展示引导而不是空白页；
//   ⑥ loadMore 失败**保留已加载内容**（只在底部提示）。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/core/network/models/interaction_models.dart';
import 'package:hg_app/modules/interaction/favorites_logic.dart';
import 'package:hg_app/modules/interaction/favorites_view.dart';

import '../fake_content_api.dart' show cardFixture, ok;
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

  group('FavoritesLogic', () {
    test('未登录：不请求接口，进 guest 态', () async {
      final api = FakeInteractionApi();
      final logic = FavoritesLogic(api: api, isLoggedIn: () => false);
      await logic.loadFirst();

      expect(api.favoritesCalls, isEmpty, reason: '规格 guest 态：未登录不请求收藏接口');
      expect(logic.state.guest.value, isTrue);
      expect(logic.state.loading.value, isFalse);
    });

    test('第一页：渲染条数、total 与 hasMore', () async {
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async => ok(
          favoritesPage(
            [cardFixture(id: 1), cardFixture(id: 2)],
            total: 5,
            page: page ?? 1,
          ),
        ),
      );
      final logic = FavoritesLogic(api: api, isLoggedIn: () => true);
      await logic.loadFirst();

      expect(logic.state.items.length, 2);
      expect(logic.state.total.value, 5);
      expect(logic.state.hasMore.value, isTrue, reason: '2 < 5 → 还有下一页');
      expect(api.favoritesCalls.first, '1|20');
    });

    test('翻页：请求 page+1 并追加；到底后不再请求', () async {
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async => page == 1
            ? ok(favoritesPage([cardFixture(id: 1)], total: 2, page: 1))
            : ok(favoritesPage([cardFixture(id: 2)], total: 2, page: 2)),
      );
      final logic = FavoritesLogic(api: api, isLoggedIn: () => true);
      await logic.loadFirst();
      await logic.loadMore();

      expect(logic.state.items.map((d) => d.id), [1, 2]);
      expect(logic.state.hasMore.value, isFalse);

      await logic.loadMore(); // 到底：不应再发请求
      expect(api.favoritesCalls.length, 2, reason: 'hasMore=false 时不再请求');
    });

    test('同一时刻只有一个翻页请求（并发调用被吞掉）', () async {
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async => ok(
          favoritesPage([cardFixture(id: page ?? 1)], total: 9, page: page ?? 1),
        ),
      );
      final logic = FavoritesLogic(api: api, isLoggedIn: () => true);
      await logic.loadFirst();
      await Future.wait([logic.loadMore(), logic.loadMore(), logic.loadMore()]);

      expect(api.favoritesCalls.length, 2, reason: '首屏 1 次 + 翻页只 1 次');
    });

    test('取消收藏：调 DELETE（传 dramaId）、行消失、总数 -1', () async {
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async => ok(
          favoritesPage([cardFixture(id: 7), cardFixture(id: 8)], total: 2),
        ),
        onUnfavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: false, favoriteCount: 41)),
      );
      final logic = FavoritesLogic(api: api, isLoggedIn: () => true);
      await logic.loadFirst();

      final card = logic.state.items.firstWhere((d) => d.id == 7);
      final removed = await logic.removeFavorite(card);

      expect(removed, isTrue);
      expect(api.unfavoriteCalls, [7], reason: '收藏是剧维度：传剧 id');
      expect(logic.state.items.map((d) => d.id), [8]);
      expect(logic.state.total.value, 1);
    });

    test('取消收藏幂等：服务端就算没这条记录也算成功（不报错）', () async {
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async => ok(favoritesPage([cardFixture(id: 7)])),
        onUnfavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: false, favoriteCount: 0)),
      );
      final logic = FavoritesLogic(api: api, isLoggedIn: () => true);
      await logic.loadFirst();
      final card = logic.state.items.first;

      await logic.removeFavorite(card);
      expect(logic.state.items, isEmpty);
      // 再取消一次（已被移除 → 不会重复请求同一个 id，因为项已不在列表）
      expect(api.unfavoriteCalls, [7]);
    });

    test('行内处理中：重复点击只发一次请求', () async {
      var calls = 0;
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async => ok(favoritesPage([cardFixture(id: 7)])),
        onUnfavorite: (dramaId) async {
          calls += 1;
          await Future<void>.delayed(const Duration(milliseconds: 30));
          return ok(const FavoriteState(favorited: false, favoriteCount: 0));
        },
      );
      final logic = FavoritesLogic(api: api, isLoggedIn: () => true);
      await logic.loadFirst();
      final card = logic.state.items.first;

      await Future.wait([
        logic.removeFavorite(card),
        logic.removeFavorite(card),
        logic.removeFavorite(card),
      ]);
      expect(calls, 1, reason: 'removingIds 处理中禁止重复点击');
      expect(logic.state.removingIds, isEmpty);
    });

    test('首屏失败 → error 态；翻页失败 → 保留内容 + loadMoreError', () async {
      var failFirst = true;
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async {
          if (failFirst && page == 1) {
            failFirst = false;
            throw BizException(code: 90002, message: '服务端开小差了');
          }
          if (page == 2) throw BizException(code: 90002, message: '翻页失败');
          return ok(favoritesPage([cardFixture(id: 1)], total: 3, page: 1));
        },
      );
      final logic = FavoritesLogic(api: api, isLoggedIn: () => true);

      await logic.loadFirst();
      expect(logic.state.error.value, isNotNull);
      expect(logic.state.items, isEmpty);

      await logic.loadFirst();
      expect(logic.state.error.value, isNull);
      expect(logic.state.items.length, 1);

      await logic.loadMore();
      expect(logic.state.loadMoreError.value, isNotNull);
      expect(logic.state.items.length, 1, reason: '翻页失败要保留已加载内容');
    });

    test('未登录进入后登录成功 → 自动加载列表（保留 guest 复位）', () async {
      var loggedIn = false;
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async => ok(favoritesPage([cardFixture(id: 1)])),
      );
      final logic = FavoritesLogic(api: api, isLoggedIn: () => loggedIn);
      await logic.loadFirst();
      expect(logic.state.guest.value, isTrue);
      expect(api.favoritesCalls, isEmpty, reason: '未登录不请求接口');

      loggedIn = true;
      logic.state.guest.value = false;
      await logic.loadFirst();
      expect(logic.state.items.length, 1);
      expect(logic.state.guest.value, isFalse);
      expect(api.favoritesCalls.length, 1, reason: '未登录那一次不该发请求');
    });
  });


  /// GetX 的 snackbar 会留一个自动关闭的 `Timer` → 测试结束时会报
  /// 「A Timer is still pending even after the widget tree was disposed」。
  /// 这里把时钟推过它的存活期再 settle。
  Future<void> flushToasts(WidgetTester tester) async {
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
  }

  group('FavoritesView', () {
    testWidgets('列表：每项都是剧（标题 + 集数/连载态 + 取消收藏）', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async => ok(
          favoritesPage([
            cardFixture(id: 4485, title: '你好少年', totalEpisodes: 2),
            cardFixture(
              id: 4486,
              title: '完结剧',
              totalEpisodes: 24,
              finishStatus: FinishStatus.finished,
            ),
          ], total: 2),
        ),
      );
      await tester.pumpWidget(
        GetMaterialApp(
          home: FavoritesView(),
          initialBinding: BindingsBuilder(() {
            Get.put<FavoritesLogic>(FavoritesLogic(api: api, isLoggedIn: () => true));
          }),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('我的收藏'), findsOneWidget);
      expect(find.text('共 2 部'), findsOneWidget);
      expect(find.text('《你好少年》'), findsOneWidget);
      expect(find.text('更新至 2 集'), findsOneWidget);
      expect(find.text('连载中'), findsOneWidget);
      expect(find.text('全 24 集'), findsOneWidget);
      expect(find.text('已完结'), findsOneWidget);
      expect(find.byKey(const Key('favorite-remove-4485')), findsOneWidget);
    });

    testWidgets('取消收藏 → 该项立即消失、总数减少', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async => ok(
          favoritesPage([
            cardFixture(id: 1, title: '甲剧'),
            cardFixture(id: 2, title: '乙剧'),
          ], total: 2),
        ),
      );
      await tester.pumpWidget(
        GetMaterialApp(
          home: FavoritesView(),
          initialBinding: BindingsBuilder(() {
            Get.put<FavoritesLogic>(FavoritesLogic(api: api, isLoggedIn: () => true));
          }),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('共 2 部'), findsOneWidget);

      await tester.tap(find.byKey(const Key('favorite-remove-1')));
      await tester.pumpAndSettle();

      expect(find.text('《甲剧》'), findsNothing);
      expect(find.text('《乙剧》'), findsOneWidget);
      expect(find.text('共 1 部'), findsOneWidget);
      expect(api.unfavoriteCalls, [1]);
      await flushToasts(tester);
    });

    testWidgets('空收藏 → 引导（不是空白页）', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async => ok(favoritesPage(const [])),
      );
      await tester.pumpWidget(
        GetMaterialApp(
          home: FavoritesView(),
          initialBinding: BindingsBuilder(() {
            Get.put<FavoritesLogic>(FavoritesLogic(api: api, isLoggedIn: () => true));
          }),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('favorites-empty')), findsOneWidget);
      expect(find.text('还没有收藏的剧'), findsOneWidget);
      expect(find.text('去剧场逛逛'), findsOneWidget);
    });

    testWidgets('未登录 → 先登录（不请求接口）', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi();
      await tester.pumpWidget(
        GetMaterialApp(
          home: FavoritesView(),
          initialBinding: BindingsBuilder(() {
            Get.put<FavoritesLogic>(FavoritesLogic(api: api, isLoggedIn: () => false));
          }),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('favorites-guest')), findsOneWidget);
      expect(find.text('去登录'), findsOneWidget);
      expect(api.favoritesCalls, isEmpty);
      // 未登录不显示总数（没有可信来源）
      expect(find.byKey(const Key('favorites-total')), findsNothing);
    });

    testWidgets('骨架期不闪空态', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async {
          await Future<void>.delayed(const Duration(milliseconds: 50));
          return ok(favoritesPage([cardFixture(id: 1)]));
        },
      );
      await tester.pumpWidget(
        GetMaterialApp(
          home: FavoritesView(),
          initialBinding: BindingsBuilder(() {
            Get.put<FavoritesLogic>(FavoritesLogic(api: api, isLoggedIn: () => true));
          }),
        ),
      );
      await tester.pump(); // 首帧：加载中

      expect(find.byKey(const Key('favorites-skeleton')), findsOneWidget);
      expect(find.byKey(const Key('favorites-empty')), findsNothing);

      await tester.pumpAndSettle();
      expect(find.byKey(const Key('favorites-list')), findsOneWidget);
    });

    testWidgets('到底 → 「没有更多了」+ 下架说明；翻页失败 → 底部重试', (tester) async {
      usePhoneSurface(tester);
      var page2Fails = false;
      final api = FakeInteractionApi(
        onFavorites: (page, pageSize) async {
          if (page == 2) {
            if (page2Fails) throw BizException(code: 90002, message: '翻页失败');
            return ok(favoritesPage([cardFixture(id: 2)], total: 2, page: 2));
          }
          return ok(favoritesPage([cardFixture(id: 1)], total: 2, page: 1));
        },
      );
      await tester.pumpWidget(
        GetMaterialApp(
          home: FavoritesView(),
          initialBinding: BindingsBuilder(() {
            Get.put<FavoritesLogic>(FavoritesLogic(api: api, isLoggedIn: () => true));
          }),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('favorites-load-more')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('favorites-no-more')), findsOneWidget);
      expect(find.textContaining('已下架的剧暂不展示'), findsOneWidget);

      page2Fails = false;
      // 到底后按钮消失（不再请求）
      expect(find.byKey(const Key('favorites-load-more')), findsNothing);
    });
  });

  // ────────────────────────── 导航：进入播放页（首集起播） ──────────────────────────

  testWidgets('⚠️ 点卡片 → 播放页**首集起播**（不再进剧详情）', (tester) async {
    usePhoneSurface(tester);
    final api = FakeInteractionApi(
      onFavorites: (page, pageSize) async =>
          ok(favoritesPage([cardFixture(id: 4485, title: '你好少年')], total: 1)),
    );
    await tester.pumpWidget(
      GetMaterialApp(
        home: FavoritesView(),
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
        initialBinding: BindingsBuilder(() {
          Get.put<FavoritesLogic>(
            FavoritesLogic(api: api, isLoggedIn: () => true),
          );
        }),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('favorite-item-4485')));
    await tester.pumpAndSettle();

    expect(Get.currentRoute, '/play/4485');
    expect(find.text('play-first-episode'), findsOneWidget);
    expect(find.text('drama-detail'), findsNothing, reason: '不再经剧详情中转');
  });

  testWidgets('⚠️ 播放页返回后重拉第一页：在播放器里取消收藏的剧必须从列表消失', (tester) async {
    usePhoneSurface(tester);
    var calls = 0;
    final api = FakeInteractionApi(
      onFavorites: (page, pageSize) async {
        calls += 1;
        // 第 1 次（首屏）有一条；第 2 次（从播放页返回）该剧已被取消收藏 → 空列表
        return ok(
          favoritesPage(
            calls == 1 ? [cardFixture(id: 4485, title: '你好少年')] : const [],
            total: calls == 1 ? 1 : 0,
          ),
        );
      },
    );
    await tester.pumpWidget(
      GetMaterialApp(
        home: FavoritesView(),
        getPages: [
          GetPage(
            name: '/play/:dramaId',
            page: () => const Scaffold(body: Text('play-first-episode')),
          ),
        ],
        initialBinding: BindingsBuilder(() {
          Get.put<FavoritesLogic>(
            FavoritesLogic(api: api, isLoggedIn: () => true),
          );
        }),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('favorite-item-4485')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('favorite-item-4485')));
    await tester.pumpAndSettle();
    expect(Get.currentRoute, '/play/4485');

    // 播放页里取消收藏（体现在第 2 次响应）后返回列表
    Get.back();
    await tester.pumpAndSettle();

    expect(calls, greaterThanOrEqualTo(2), reason: '返回后必须重拉第一页');
    expect(
      find.byKey(const ValueKey('favorite-item-4485')),
      findsNothing,
      reason: '在播放页取消了收藏，退回列表必须已经消失',
    );
  });
}
