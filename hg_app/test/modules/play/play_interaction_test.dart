// 播放页的 点赞（集维度）/ 收藏（剧维度）接线测试 —— 对应 `specs/play_player.yaml`。
//
// 规格硬线：
//   `:27` 「点赞是集维度、收藏是剧维度；**写接口返回的计数直接用于更新 UI**」
//   `:37` interactions 含「点赞 / 收藏」
//   `:80` data_model「点赞态 likeCount、收藏态 favoriteCount」（c05/c03 都没给 → 不编）
//
// 覆盖：
//   ① 未登录 → 走本页 `_askLogin` 门，**不发请求**；
//   ② 点赞用 `episodeId`、收藏用 `dramaId`（**维度别记混**）；
//   ③ UI 计数用**服务端返回的变更后计数**，不是本地 ±1；
//   ④ 选中态回显（`isLiked` / `isFavorite`）；已点赞/已收藏时再点是**取消**；
//   ⑤ 换集清掉上一集的点赞态（收藏是剧维度，保留）；
//   ⑥ 失败不乐观更新。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/core/network/models/interaction_models.dart';
import 'package:hg_app/modules/play/play_player_logic.dart';
import 'package:hg_app/modules/play/play_player_view.dart';

import '../fake_content_api.dart';
import '../interaction/fake_interaction_api.dart';
import 'fake_play_apis.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  /// 组装一页播放器（**不真起播放器**，引擎用假实现）。
  Future<PlayPlayerLogic> pumpPlayer(
    WidgetTester tester, {
    required FakeInteractionApi interactionApi,
    required FakePlaybackEngine engine,
    bool loggedIn = true,
    bool? isFavorite,
    FakePlayApi? playApi,
    FakeContentApi? contentApi,
  }) async {
    usePhoneSurface(tester);
    final logic = PlayPlayerLogic(
      api: playApi ?? FakePlayApi(),
      contentApi:
          contentApi ??
          FakeContentApi(
            onDetail: (_) async => ok(detailFixture(isFavorite: isFavorite)),
          ),
      interactionApi: interactionApi,
      engine: engine,
      isLoggedIn: () => loggedIn,
    );
    await tester.pumpWidget(
      GetMaterialApp(
        initialRoute: '/play/4485/7279',
        getPages: [
          GetPage(
            name: '/play/:dramaId/:episodeId',
            page: () => const PlayPlayerView(),
            binding: BindingsBuilder(() => Get.put<PlayPlayerLogic>(logic)),
          ),
          GetPage(name: '/login', page: () => const Scaffold(body: Text('login'))),
        ],
      ),
    );
    // boot() 是异步的（凭证 + 剧集列表）
    await tester.pump();
    await tester.pump();
    await tester.pump();
    return logic;
  }

  /// 只测 logic 的轻量装配（不 pump 视图）。
  PlayPlayerLogic buildLogic({
    required FakeInteractionApi interactionApi,
    bool loggedIn = true,
  }) {
    final logic = PlayPlayerLogic(
      api: FakePlayApi(),
      contentApi: FakeContentApi(onDetail: (_) async => ok(detailFixture())),
      interactionApi: interactionApi,
      engine: FakePlaybackEngine(),
      isLoggedIn: () => loggedIn,
    );
    logic.dramaId = 4485;
    logic.episodeId = 7279;
    return logic;
  }

  group('PlayPlayerLogic · 点赞（集维度）', () {
    test('未登录 → 走登录门，不发请求', () async {
      final api = FakeInteractionApi();
      final logic = buildLogic(interactionApi: api, loggedIn: false);

      await logic.tapLike();

      expect(api.likeCalls, isEmpty, reason: '未登录不该发点赞请求');
      expect(logic.state.loginDialogVisible.value, isTrue);
    });

    test('⚠️ 点赞传 episodeId，UI 用**服务端返回的计数**（不是本地 +1）', () async {
      final api = FakeInteractionApi(
        onLike: (episodeId) async =>
            ok(const LikeState(liked: true, likeCount: 8912)),
      );
      final logic = buildLogic(interactionApi: api);

      await logic.tapLike();

      expect(api.likeCalls, [7279], reason: '点赞是**集**维度');
      expect(logic.state.isLiked, isTrue);
      expect(logic.state.likeCount, 8912, reason: '用响应里的变更后计数');
    });

    test('已点赞再点 → 走取消（DELETE /likes/:episodeId）', () async {
      final api = FakeInteractionApi(
        onLike: (episodeId) async => ok(const LikeState(liked: true, likeCount: 5)),
        onUnlike: (episodeId) async => ok(const LikeState(liked: false, likeCount: 4)),
      );
      final logic = buildLogic(interactionApi: api);

      await logic.tapLike();
      await logic.tapLike();

      expect(api.likeCalls, [7279]);
      expect(api.unlikeCalls, [7279]);
      expect(logic.state.isLiked, isFalse);
      expect(logic.state.likeCount, 4);
    });

    test('连点只发一次（在途防抖）', () async {
      final api = FakeInteractionApi(
        onLike: (episodeId) async {
          await Future<void>.delayed(const Duration(milliseconds: 30));
          return ok(const LikeState(liked: true, likeCount: 1));
        },
      );
      final logic = buildLogic(interactionApi: api);

      await Future.wait([logic.tapLike(), logic.tapLike(), logic.tapLike()]);

      expect(api.likeCalls.length, 1);
      expect(logic.state.likeSubmitting.value, isFalse);
    });

    test('失败 → 不乐观更新（状态保持 null / 不变）', () async {
      final api = FakeInteractionApi(
        onLike: (episodeId) async =>
            throw BizException(code: 90002, message: '服务端开小差了'),
      );
      final logic = buildLogic(interactionApi: api);

      await logic.tapLike();

      expect(logic.state.isLiked, isNull, reason: '失败不得假装成功');
      expect(logic.state.likeCount, isNull);
    });

    test('⚠️ 换集：清掉上一集的点赞态与计数（收藏是剧维度，保留）', () async {
      final api = FakeInteractionApi(
        onLike: (episodeId) async => ok(const LikeState(liked: true, likeCount: 12)),
      );
      final logic = buildLogic(interactionApi: api);
      logic.state.favoriteOverride.value = true;
      await logic.tapLike();
      expect(logic.state.isLiked, isTrue);

      // ⚠️ 不要先手动改 episodeId —— 真实路径下 `switchToEpisode(next)` 时
      //    它还是**旧集**，重置就是靠这个差异触发的。
      await logic.switchToEpisode(7280);

      expect(logic.state.isLiked, isNull, reason: '点赞态属于上一集');
      expect(logic.state.likeCount, isNull);
      expect(logic.state.isFavorite, isTrue, reason: '收藏是剧维度，不随换集清空');
    });

    test('20003 → 当未登录处理（走登录门）', () async {
      final api = FakeInteractionApi(
        onLike: (episodeId) async =>
            throw BizException(code: 20003, message: '请先登录'),
      );
      final logic = buildLogic(interactionApi: api);

      await logic.tapLike();

      expect(logic.state.loginDialogVisible.value, isTrue);
    });
  });

  group('PlayPlayerLogic · 收藏（剧维度）', () {
    test('未登录 → 走登录门，不发请求', () async {
      final api = FakeInteractionApi();
      final logic = buildLogic(interactionApi: api, loggedIn: false);

      await logic.tapFavorite();

      expect(api.favoriteCalls, isEmpty);
      expect(api.unfavoriteCalls, isEmpty);
      expect(logic.state.loginDialogVisible.value, isTrue);
    });

    test('⚠️ 收藏传 dramaId（**剧**维度），UI 用服务端返回的 favoriteCount', () async {
      final api = FakeInteractionApi(
        onFavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: true, favoriteCount: 321)),
      );
      final logic = buildLogic(interactionApi: api);

      await logic.tapFavorite();

      expect(api.favoriteCalls, [4485], reason: '收藏是**剧**维度，不是集');
      expect(logic.state.isFavorite, isTrue);
      expect(logic.state.favoriteCount, 321);
    });

    test('⚠️ c03 详情给了 `isFavorite: true` → 点击是**取消收藏**', () async {
      final api = FakeInteractionApi(
        onUnfavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: false, favoriteCount: 320)),
      );
      final logic = PlayPlayerLogic(
        api: FakePlayApi(),
        contentApi: FakeContentApi(
          onDetail: (_) async => ok(detailFixture(isFavorite: true)),
        ),
        interactionApi: api,
        engine: FakePlaybackEngine(),
        isLoggedIn: () => true,
      );
      logic.dramaId = 4485;
      logic.episodeId = 7279;
      // 详情里的三态是唯一可信初值 → 手动喂一次（等价于 _loadEpisodes 的结果）
      logic.state.favoriteOverride.value = true;

      await logic.tapFavorite();

      expect(api.unfavoriteCalls, [4485]);
      expect(api.favoriteCalls, isEmpty);
      expect(logic.state.isFavorite, isFalse);
      expect(logic.state.favoriteCount, 320);
    });

    test('⚠️ `isFavorite == null`（未登录/未知）→ 点击按**收藏**发（幂等，不是取消）', () async {
      final api = FakeInteractionApi(
        onFavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: true, favoriteCount: 1)),
      );
      final logic = buildLogic(interactionApi: api);
      logic.state.favoriteOverride.value = null;

      await logic.tapFavorite();

      expect(api.favoriteCalls, [4485], reason: 'null 不得当 false 渲染，也不得当已收藏去取消');
      expect(api.unfavoriteCalls, isEmpty);
      expect(logic.state.isFavorite, isTrue);
    });

    test('连点只发一次', () async {
      final api = FakeInteractionApi(
        onFavorite: (dramaId) async {
          await Future<void>.delayed(const Duration(milliseconds: 30));
          return ok(const FavoriteState(favorited: true, favoriteCount: 1));
        },
      );
      final logic = buildLogic(interactionApi: api);

      await Future.wait([logic.tapFavorite(), logic.tapFavorite()]);

      expect(api.favoriteCalls.length, 1);
    });
  });

  group('PlayPlayerView · rail 回显', () {
    testWidgets('⚠️ 点赞后：图标变实心 + 显示**服务端**计数（8912 → 8912 不是本地 +1）', (tester) async {
      final api = FakeInteractionApi(
        onLike: (episodeId) async =>
            ok(const LikeState(liked: true, likeCount: 8912)),
      );
      await pumpPlayer(tester, interactionApi: api, engine: FakePlaybackEngine());

      // 初值：c03 没给点赞态 → 未选中
      expect(find.byIcon(Icons.favorite_border), findsOneWidget);
      expect(find.byIcon(Icons.favorite), findsNothing);

      await tester.tap(find.byKey(const Key('play-rail-like')));
      await tester.pumpAndSettle();

      expect(find.byIcon(Icons.favorite), findsOneWidget, reason: '选中态要回显');
      expect(find.text('8912'), findsOneWidget);
    });

    testWidgets('⚠️ 收藏初值来自 c03 三态：`true` 直接回显实心星', (tester) async {
      final api = FakeInteractionApi();
      await pumpPlayer(
        tester,
        interactionApi: api,
        engine: FakePlaybackEngine(),
        isFavorite: true,
      );

      expect(find.byIcon(Icons.star), findsOneWidget);
      expect(find.byIcon(Icons.star_border), findsNothing);
    });

    testWidgets('收藏初值 `null`（未登录/未知）→ 空心星（**不得假装已收藏**）', (tester) async {
      final api = FakeInteractionApi();
      await pumpPlayer(
        tester,
        interactionApi: api,
        engine: FakePlaybackEngine(),
        isFavorite: null,
      );

      expect(find.byIcon(Icons.star_border), findsOneWidget);
      expect(find.byIcon(Icons.star), findsNothing);
    });

    testWidgets('收藏成功后空心星变实心', (tester) async {
      final api = FakeInteractionApi(
        onFavorite: (dramaId) async =>
            ok(const FavoriteState(favorited: true, favoriteCount: 321)),
      );
      await pumpPlayer(tester, interactionApi: api, engine: FakePlaybackEngine());

      expect(find.byIcon(Icons.star_border), findsOneWidget);
      await tester.tap(find.byKey(const Key('play-rail-favorite')));
      await tester.pumpAndSettle();

      expect(find.byIcon(Icons.star), findsOneWidget);
      expect(api.favoriteCalls, [4485]);

      // 清掉 GetX snackbar 的定时器（「已收藏」toast）
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // 互通初值：**根治「点赞态没有初值来源」**
  //
  // 修复前：c03 详情与 c05 凭证都不吐 `isLiked`，于是播放页首帧永远显示「未点赞」——
  // 用户明明赞过，想取消要点两下（点一下才拿到 `liked:true` 变实心）。
  // 修复后：`isLiked` / `likeCount` 是**跟随 `currentEpisode` 的 getter**，
  // 初值来自 c03 详情的 `episodes[].isLiked`；`favoriteCount` 同理来自详情。
  // ══════════════════════════════════════════════════════════════════════════
  group('互动初值来自 c03 详情（不再首帧空白）', () {
    /// 让凭证按请求的集返回（否则换集后 `currentEpisode` 仍指向旧集）。
    PlayPlayerLogic buildWithDetail(DramaDetail detail, {bool loggedIn = true}) {
      final logic = PlayPlayerLogic(
        api: FakePlayApi(
          onCredential: (id) async => ok(
            credentialFixture(
              episodeId: id,
              epNo: id == 7280 ? 2 : 1,
              nextEpisodeId: null,
            ),
          ),
        ),
        contentApi: FakeContentApi(onDetail: (_) async => ok(detail)),
        interactionApi: FakeInteractionApi(),
        engine: FakePlaybackEngine(),
        isLoggedIn: () => loggedIn,
      );
      logic.dramaId = 4485;
      logic.episodeId = 7279;
      return logic;
    }

    /// `boot()` 里的剧集加载是 `unawaited` 的 —— 让出一轮事件循环等它落地。
    Future<void> bootAndSettle(PlayPlayerLogic logic) async {
      await logic.boot();
      await Future<void>.delayed(Duration.zero);
    }

    test('⚠️ 已点赞过的那一集 → 进页面**即回显选中**（修复前首帧是未选中）', () async {
      final logic = buildWithDetail(
        detailFixture(
          episodes: [
            epFixture(
              id: 7279,
              epNo: 1,
              isFree: true,
              canPlay: true,
              isLiked: true,
              likeCount: 1200,
            ),
          ],
        ),
      );

      await bootAndSettle(logic);

      expect(logic.state.isLiked, isTrue, reason: '初值来自 c03 详情的 episodes[].isLiked');
      expect(logic.state.likeCount, 1200, reason: '动作前用该集的 likeCount，不是编的');
    });

    test('⚠️ 未登录 → `isLiked` 是 `null`（**不是 `false`**），不假装「未点赞」', () async {
      final logic = buildWithDetail(
        detailFixture(
          episodes: [
            // 服务端匿名时给的就是 null（不是 false）
            epFixture(id: 7279, epNo: 1, isFree: true, canPlay: true, isLiked: null),
          ],
        ),
        loggedIn: false,
      );

      await bootAndSettle(logic);

      expect(logic.state.isLiked, isNull);
    });

    test('⚠️ `favoriteCount` 初值来自 c03 详情（**动作之前**就有数字）', () async {
      final logic = buildWithDetail(detailFixture(favoriteCount: 320));

      await bootAndSettle(logic);

      expect(logic.state.isFavorite, isNull, reason: '未登录时 isFavorite 是 null（不是 false）');
      expect(
        logic.state.favoriteCount,
        320,
        reason: '修复前这里是 null（只认 c06 响应）→ 收藏数永远显示不出来',
      );
    });

    test('⚠️ 换集后点赞态**跟随新那一集**（不是清成 null）', () async {
      final logic = buildWithDetail(
        detailFixture(
          episodes: [
            epFixture(
              id: 7279,
              epNo: 1,
              isFree: true,
              canPlay: true,
              isLiked: true,
              likeCount: 1200,
            ),
            epFixture(id: 7280, epNo: 2, isLiked: false, likeCount: 7),
          ],
        ),
      );
      await bootAndSettle(logic);
      expect(logic.state.isLiked, isTrue);

      await logic.switchToEpisode(7280);

      expect(logic.state.isLiked, isFalse, reason: '新那一集没赞过 → false（不是 null）');
      expect(logic.state.likeCount, 7, reason: '计数也跟着换成新那一集的');
    });
  });
}
