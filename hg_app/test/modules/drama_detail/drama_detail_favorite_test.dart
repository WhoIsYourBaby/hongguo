// 剧详情页「收藏」接线测试 —— 对应 `specs/content_drama_detail.yaml`。
//
// 规格硬线：
//   `:24` 收藏是**剧维度**（本页与播放器同一份记录）
//   `:25` **未登录时 `isFavorite` 为 null，不得当作 false 渲染成「未收藏」**
//   `:32/:98` interactions / required_actions：切换收藏状态
//   `:121` `isFavorite == true` 时收藏态为已选中
//   `:124` guest：显示未收藏默认态但**不显示已收藏**；点击**先走登录流程**
//   `:127` `empty_episodes` 时收藏**仍可用**
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/core/network/models/interaction_models.dart';
import 'package:hg_app/modules/drama_detail/drama_detail_logic.dart';
import 'package:hg_app/modules/drama_detail/drama_detail_view.dart';

import '../interaction/fake_interaction_api.dart';
import '../fake_content_api.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  /// 纯 logic 装配（不 pump 视图）：先喂详情，再点收藏。
  Future<DramaDetailLogic> buildLoadedLogic(
    FakeInteractionApi interaction, {
    bool? isFavorite,
    bool loggedIn = true,
    List<dynamic>? episodes,
  }) async {
    final logic = DramaDetailLogic(
      FakeContentApi(
        onDetail: (_) async => ok(
          detailFixture(
            isFavorite: isFavorite,
            episodes: episodes?.cast(),
          ),
        ),
      ),
      interactionApi: interaction,
      isLoggedIn: () => loggedIn,
    );
    logic.dramaId = 4485;
    await logic.load();
    return logic;
  }

  /// 走真实路由（`/drama/:id`）+ 真实装配路径（logic 由 binding 建，从 DI 取 API）。
  Future<void> pumpDetail(
    WidgetTester tester, {
    required FakeContentApi content,
    required FakeInteractionApi interaction,
    bool loggedIn = true,
  }) async {
    usePhoneSurface(tester);
    Get.put<FakeContentApi>(content);
    final logic = DramaDetailLogic(
      content,
      interactionApi: interaction,
      isLoggedIn: () => loggedIn,
    );
    await tester.pumpWidget(
      GetMaterialApp(
        getPages: [
          GetPage(
            name: '/drama/:id',
            page: () => const DramaDetailView(),
            binding: BindingsBuilder(() => Get.put<DramaDetailLogic>(logic)),
          ),
          GetPage(name: '/login', page: () => const Scaffold(body: Text('登录页占位'))),
        ],
        initialRoute: '/drama/4485',
      ),
    );
    await tester.pumpAndSettle();
  }

  group('DramaDetailLogic · 收藏', () {
    test('⚠️ `isFavorite == true` → 点击是**取消收藏**（传 dramaId，剧维度）', () async {
      final api = FakeInteractionApi(
        onUnfavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: false, favoriteCount: 320)),
      );
      final logic = await buildLoadedLogic(api, isFavorite: true);

      expect(logic.state.isFavorite, isTrue, reason: '初值来自 c03 详情的三态');
      await logic.toggleFavorite();

      expect(api.unfavoriteCalls, [4485], reason: '收藏是剧维度，传剧 id');
      expect(api.favoriteCalls, isEmpty);
      expect(logic.state.isFavorite, isFalse, reason: '用服务端返回的 favorited 更新');
      expect(logic.state.favoriteCountOverride.value, 320);
    });

    test('⚠️ `isFavorite == false` → 点击是**收藏**；用服务端返回的 favorited 更新', () async {
      final api = FakeInteractionApi(
        onFavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: true, favoriteCount: 321)),
      );
      final logic = await buildLoadedLogic(api, isFavorite: false);

      await logic.toggleFavorite();

      expect(api.favoriteCalls, [4485]);
      expect(logic.state.isFavorite, isTrue);
      expect(logic.state.favoriteCountOverride.value, 321);
    });

    test('⚠️ `isFavorite == null`（未登录/未知）→ **不发请求**，状态保持 null', () async {
      final api = FakeInteractionApi();
      final logic = await buildLoadedLogic(api, isFavorite: null, loggedIn: false);

      // 纯 logic 环境没有路由可跳 → 只断言「不发请求、状态不被当作 false」
      expect(logic.state.isFavorite, isNull);
      expect(api.favoriteCalls, isEmpty);
      expect(api.unfavoriteCalls, isEmpty);
    });

    test('⚠️ `empty_episodes` 时收藏**仍可用**（规格 `:127`）', () async {
      final api = FakeInteractionApi(
        onFavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: true, favoriteCount: 1)),
      );
      final logic = await buildLoadedLogic(api, isFavorite: false, episodes: const []);

      expect(logic.state.hasEpisodes, isFalse, reason: '无剧集');
      await logic.toggleFavorite();

      expect(api.favoriteCalls, [4485], reason: '没有剧集也照样能收藏整部剧');
      expect(logic.state.isFavorite, isTrue);
    });

    test('连点只发一次（在途防抖）', () async {
      final api = FakeInteractionApi(
        onFavorite: (dramaId) async {
          await Future<void>.delayed(const Duration(milliseconds: 30));
          return ok(const FavoriteState(favorited: true, favoriteCount: 1));
        },
      );
      final logic = await buildLoadedLogic(api, isFavorite: false);

      await Future.wait([
        logic.toggleFavorite(),
        logic.toggleFavorite(),
        logic.toggleFavorite(),
      ]);

      expect(api.favoriteCalls.length, 1);
      expect(logic.state.favoriteSubmitting.value, isFalse);
    });

    test('失败 → 状态不变（不本地取反）', () async {
      final api = FakeInteractionApi(
        onFavorite: (dramaId) async =>
            throw BizException(code: 90002, message: '服务端开小差了'),
      );
      final logic = await buildLoadedLogic(api, isFavorite: false);

      await logic.toggleFavorite();

      expect(logic.state.isFavorite, isFalse, reason: '失败不得假装已收藏');
      expect(logic.state.favoriteCountOverride.value, isNull);
    });

    test('⚠️ 重新加载详情 → 丢掉本地覆盖（回到以服务端三态为准）', () async {
      final api = FakeInteractionApi(
        onFavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: true, favoriteCount: 9)),
      );
      final logic = await buildLoadedLogic(api, isFavorite: false);
      await logic.toggleFavorite();
      expect(logic.state.isFavorite, isTrue);
      expect(logic.state.favoriteCountOverride.value, 9);

      await logic.load(refreshing: true);

      expect(logic.state.favoriteOverride.value, isNull);
      // ⚠️ **计数也要一起清** —— 只清 bool 会留下上一代的值，
      //    于是 `isFavorite` 是新的、`favoriteCount` 还是旧数字（刷新后不同源）。
      expect(logic.state.favoriteCountOverride.value, isNull);
      expect(logic.state.isFavorite, isFalse, reason: '回到详情给的三态');
      expect(logic.state.favoriteCount, 320, reason: '回到详情给的计数（夹具默认 320）');
    });

    testWidgets('⚠️ 从播放页返回后重拉详情（规格：返回后刷新续播位置与**收藏态**）', (tester) async {
      var detailCalls = 0;
      usePhoneSurface(tester);
      final logic = DramaDetailLogic(
        FakeContentApi(
          onDetail: (_) async {
            detailCalls++;
            return ok(detailFixture(isFavorite: false));
          },
        ),
        interactionApi: FakeInteractionApi(),
        isLoggedIn: () => true,
      );
      // ⚠️ 必须**登记 `/play` 路由**：`openEpisode` 开头有 `routeRegistered(playRoute)`
      //    守卫，未登记时只弹提示、**不会跳转也不会重拉**（守卫本身是对的，见 B2 兜底约定）。
      await tester.pumpWidget(
        GetMaterialApp(
          getPages: [
            GetPage(
              name: '/drama/:id',
              page: () => const DramaDetailView(),
              binding: BindingsBuilder(() => Get.put<DramaDetailLogic>(logic)),
            ),
            GetPage(
              name: '/play/:dramaId/:episodeId',
              page: () => const Scaffold(body: Text('播放页占位')),
            ),
          ],
          initialRoute: '/drama/4485',
        ),
      );
      await tester.pumpAndSettle();
      final afterLoad = detailCalls;
      expect(afterLoad, greaterThan(0), reason: '进页面就该拉过一次详情');

      // 播放页里也能收藏（剧维度、同一份记录）—— 不重拉就会「收藏了，退回详情仍显示未收藏」。
      final pending = logic.openEpisode(const EpisodeItem(id: 7279, epNo: 1));
      await tester.pumpAndSettle();
      expect(find.text('播放页占位'), findsOneWidget, reason: '先确认真跳过去了');

      Get.back(); // 从播放页返回
      await tester.pumpAndSettle();
      await pending;

      expect(
        detailCalls,
        greaterThan(afterLoad),
        reason: '返回后必须重拉，否则收藏态与续播位置都是旧的',
      );
    });
  });

  group('DramaDetailView · 收藏按钮', () {
    testWidgets('⚠️ `isFavorite == true` → 显示**已选中**（实心心形）', (tester) async {
      final interaction = FakeInteractionApi();
      await pumpDetail(
        tester,
        content: FakeContentApi(onDetail: (_) async => ok(detailFixture(isFavorite: true))),
        interaction: interaction,
      );

      expect(find.byKey(const Key('detail-favorite')), findsOneWidget);
      expect(find.byIcon(Icons.favorite), findsOneWidget);
      expect(find.byIcon(Icons.favorite_border), findsNothing);
    });

    testWidgets('⚠️ `isFavorite == null`（未登录）→ **不显示已收藏**（空心）', (tester) async {
      final interaction = FakeInteractionApi();
      await pumpDetail(
        tester,
        content: FakeContentApi(onDetail: (_) async => ok(detailFixture(isFavorite: null))),
        interaction: interaction,
        loggedIn: false,
      );

      expect(find.byIcon(Icons.favorite_border), findsOneWidget);
      expect(find.byIcon(Icons.favorite), findsNothing, reason: 'null 不得渲染成已收藏');
    });

    testWidgets('点击切换：未收藏 → 收藏成功 → 变实心（用服务端返回）', (tester) async {
      final interaction = FakeInteractionApi(
        onFavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: true, favoriteCount: 321)),
      );
      await pumpDetail(
        tester,
        content: FakeContentApi(onDetail: (_) async => ok(detailFixture(isFavorite: false))),
        interaction: interaction,
      );

      expect(find.byIcon(Icons.favorite_border), findsOneWidget);
      await tester.tap(find.byKey(const Key('detail-favorite')));
      await tester.pumpAndSettle();

      expect(find.byIcon(Icons.favorite), findsOneWidget);
      expect(interaction.favoriteCalls, [4485]);

      // 清掉 toast 的定时器
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
    });

    testWidgets('⚠️ 未登录点收藏 → 跳登录页，且**不发请求**', (tester) async {
      final interaction = FakeInteractionApi();
      await pumpDetail(
        tester,
        content: FakeContentApi(onDetail: (_) async => ok(detailFixture(isFavorite: null))),
        interaction: interaction,
        loggedIn: false,
      );

      await tester.tap(find.byKey(const Key('detail-favorite')));
      await tester.pumpAndSettle();

      expect(find.text('登录页占位'), findsOneWidget, reason: '规格 :124「点击收藏时先走登录流程」');
      expect(interaction.favoriteCalls, isEmpty);
      expect(interaction.unfavoriteCalls, isEmpty);
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // 收藏数（稿子 `.fav-count`）—— 根治「剧详情收藏数字显示不出来」
  //
  // 修复前：App 的 `DramaDetail` 模型**没声明** `favoriteCount`（服务端 `DramaDetailVo`
  // 一直在返回它）→ 字段在反序列化时被丢掉，数字永远渲染不出来。
  // ══════════════════════════════════════════════════════════════════════════
  group('收藏数（`.fav-count`）', () {
    testWidgets('⚠️ 动作**之前**就显示服务端给的收藏数（来自 c03 详情，不是 c06）', (tester) async {
      final interaction = FakeInteractionApi();
      await pumpDetail(
        tester,
        content: FakeContentApi(
          onDetail: (_) async => ok(detailFixture(favoriteCount: 320)),
        ),
        interaction: interaction,
      );

      expect(find.byKey(const Key('detail-favorite-count')), findsOneWidget);
      expect(find.text('320'), findsOneWidget);
    });

    testWidgets('⚠️ 收藏动作**之后**用 c06 响应里的变更后计数覆盖', (tester) async {
      final interaction = FakeInteractionApi(
        onFavorite: (_) async =>
            ok(const FavoriteState(favorited: true, favoriteCount: 321)),
      );
      await pumpDetail(
        tester,
        content: FakeContentApi(
          // ⚠️ 必须给**已知**的 `false`：`null` 表示「未登录/未知」，
          //    `toggleFavorite` 会先走登录（规格 `:124`），压根不会发接口。
          onDetail: (_) async =>
              ok(detailFixture(isFavorite: false, favoriteCount: 320)),
        ),
        interaction: interaction,
      );
      expect(find.text('320'), findsOneWidget);

      await tester.tap(find.byKey(const Key('detail-favorite')));
      await tester.pumpAndSettle();

      expect(interaction.favoriteCalls, [4485], reason: '先确认动作真的发出去了');
      expect(find.text('321'), findsOneWidget, reason: '服务端说了算，不本地 +1');

      // 清掉 GetX snackbar 的定时器
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
    });

    testWidgets('⚠️ 大数按**本页稿**的格式折「万」（`content_drama_detail.html:698`）', (tester) async {
      final interaction = FakeInteractionApi();
      await pumpDetail(
        tester,
        content: FakeContentApi(
          onDetail: (_) async => ok(detailFixture(favoriteCount: 34000)),
        ),
        interaction: interaction,
      );

      // ⚠️ 本页稿是 `toFixed(1)` → `3.4万`；ranking 稿是 `round` → `3万`、play 稿只有「万」。
      //    三份**故意不同**（各自逐字对齐自己的 OD 稿），所以这里断言的是**本页**口径。
      expect(find.text('3.4万'), findsOneWidget);
    });

    testWidgets('详情拉取失败 → **不显示数字**，也不显示「0」', (tester) async {
      final interaction = FakeInteractionApi();
      await pumpDetail(
        tester,
        content: FakeContentApi(
          onDetail: (_) async => throw BizException(code: 90002, message: '炸'),
        ),
        interaction: interaction,
      );

      expect(
        find.byKey(const Key('detail-favorite-count')),
        findsNothing,
        reason: '拿不到计数就不显示 —— 绝不能 `?? 0` 变成「0 人收藏」',
      );
    });
  });
}
