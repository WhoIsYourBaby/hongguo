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

      // 覆盖值被清掉 → 回落到**详情**（不是残留上一集的 true / 12）。
      // ⚠️ 夹具里 `epFixture` 的 `isLiked` 默认 `null`、`likeCount` 默认 `0`，
      //    所以这里断言的是「**已回落到详情**」，而不是「变成 null」——
      //    「换集后跟着新那一集的详情值」另有一条更明确的用例（`buildWithDetail`）。
      expect(logic.state.isLiked, isNull, reason: '上一集的点赞态不能带过来');
      expect(logic.state.likeCount, 0, reason: '回落到详情的计数，不是上一集的 12');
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

  // ══════════════════════════════════════════════════════════════════════════
  // 视图层断言 —— 上面那些逻辑断言「改坏了也不会红」的招牌行为，在这里锁死
  // ══════════════════════════════════════════════════════════════════════════
  group('rail 的点赞/收藏/评论（widget）', () {
    testWidgets('⚠️ c03 详情说「已点赞」→ **首帧就是实心心形 + 该集计数**（本批的核心修复）', (
      tester,
    ) async {
      await pumpPlayer(
        tester,
        interactionApi: FakeInteractionApi(),
        engine: FakePlaybackEngine(),
        contentApi: FakeContentApi(
          onDetail: (_) async => ok(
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
          ),
        ),
      );
      await tester.pumpAndSettle();

      // ⚠️ 这两条是本次修复的**用户可见**结果 —— 只喂 `isLiked: null` 的逻辑用例锁不住它。
      expect(find.byIcon(Icons.favorite), findsOneWidget, reason: '不再是首帧空心');
      expect(find.byIcon(Icons.favorite_border), findsNothing);
      expect(find.text('1200'), findsOneWidget, reason: '动作前用详情里该集的计数');
    });

    testWidgets('⚠️ 详情拿不到（未知）→ rail **不显示数字**，也不假装「0 赞」', (tester) async {
      await pumpPlayer(
        tester,
        interactionApi: FakeInteractionApi(),
        engine: FakePlaybackEngine(),
        // 详情失败 → `episodes` 为空 → `currentEpisode` 为 null → 计数「未知」
        contentApi: FakeContentApi(
          onDetail: (_) async => throw BizException(code: 90002, message: '炸'),
        ),
      );
      await tester.pumpAndSettle();

      // ⚠️ 注意区分：**已知的 0**（详情里 `likeCount: 0`）是要显示的；
      //    这里测的是**未知**（拿不到详情），此时不显示数字、不显示「0」。
      //    用 `descendant` 限定到 rail 的点赞按钮上，避免误判页面里其它 `0`
      //    （剧集角标、评论数等）。
      expect(
        find.descendant(
          of: find.byKey(const Key('play-rail-like')),
          matching: find.text('0'),
        ),
        findsNothing,
        reason: '未知就是未知，不要渲染成 0',
      );
      expect(find.byIcon(Icons.favorite_border), findsOneWidget);
    });

    testWidgets('⚠️ 收藏数动作前就来自详情（c03 的 favoriteCount），不是等 c06', (tester) async {
      await pumpPlayer(
        tester,
        interactionApi: FakeInteractionApi(),
        engine: FakePlaybackEngine(),
        contentApi: FakeContentApi(
          onDetail: (_) async => ok(detailFixture(favoriteCount: 34000)),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('3.4万'), findsOneWidget, reason: '本页稿的折万口径（play_format）');
    });

    testWidgets('⚠️ 评论按钮把该集的 `epNo` 与 `commentCount` **传进面板**（头部要显示条数）', (
      tester,
    ) async {
      await pumpPlayer(
        tester,
        interactionApi: FakeInteractionApi(
          onComments: (episodeId, cursor, limit) async =>
              ok(const CursorData<CommentItem>(list: [], hasMore: false)),
        ),
        engine: FakePlaybackEngine(),
        contentApi: FakeContentApi(
          onDetail: (_) async => ok(
            detailFixture(
              episodes: [
                epFixture(
                  id: 7279,
                  epNo: 1,
                  isFree: true,
                  canPlay: true,
                  commentCount: 8,
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      // ⚠️ 2026-10 起「第 N 集」在播放页**只有底栏胶囊那一处**，但面板头部也会渲染一份，
      //    所以先数一遍基线、再断言面板打开后**多了一块** —— 直接 `findsOneWidget` 会误判。
      final chipBefore = find.text('第 1 集').evaluate().length;

      await tester.tap(find.byKey(const Key('play-rail-comment')));
      await tester.pumpAndSettle();

      // 面板头部据上游给的值渲染「共 N 条」与「第 N 集」——
      // 传 `null` 时这两块都不会出现（我上一版就是错的）。
      expect(find.text('8 条'), findsOneWidget, reason: 'commentCount 必须传进面板');
      expect(
        find.text('第 1 集').evaluate().length,
        chipBefore + 1,
        reason: 'epNo 必须传进面板（面板头部的 chip）',
      );
    });
  });

  group('竞态与登录返回', () {
    test('⚠️ 迟到响应不污染下一集：在 A 集点赞后立刻切到 B，A 的响应要丢弃', () async {
      final api = FakeInteractionApi(
        onLike: (episodeId) async {
          // 模拟慢网：响应在换集之后才落地
          await Future<void>.delayed(const Duration(milliseconds: 40));
          return ok(const LikeState(liked: true, likeCount: 8912));
        },
      );
      final logic = PlayPlayerLogic(
        api: FakePlayApi(
          onCredential: (id) async => ok(credentialFixture(episodeId: id, epNo: id == 7280 ? 2 : 1)),
        ),
        contentApi: FakeContentApi(
          onDetail: (_) async => ok(
            detailFixture(
              episodes: [
                epFixture(id: 7279, epNo: 1, isFree: true, canPlay: true, likeCount: 12),
                epFixture(id: 7280, epNo: 2, likeCount: 3),
              ],
            ),
          ),
        ),
        interactionApi: api,
        engine: FakePlaybackEngine(),
        isLoggedIn: () => true,
      );
      logic.dramaId = 4485;
      logic.episodeId = 7279;
      await logic.boot();
      await Future<void>.delayed(Duration.zero);

      // 点赞 A（不 await），紧接着切到 B
      final pending = logic.tapLike();
      await logic.switchToEpisode(7280);
      await pending;
      await Future<void>.delayed(Duration.zero);

      expect(logic.state.isLiked, isNot(true), reason: 'A 的「已点赞」不能带到 B');
      expect(logic.state.likeCount, isNot(8912), reason: 'B 不能显示 A 的计数');
      expect(logic.state.likeCount, 3, reason: '应回落到 B 详情的计数');
    });

    testWidgets('⚠️ 登录回来要重拉详情（匿名详情里 isLiked/isFavorite 都是 null）', (tester) async {
      var loggedIn = false; // 登录动作会把这里翻成 true
      var detailCalls = 0;
      usePhoneSurface(tester);
      final logic = PlayPlayerLogic(
        api: FakePlayApi(),
        contentApi: FakeContentApi(
          onDetail: (_) async {
            detailCalls++;
            return ok(
              detailFixture(
                episodes: [
                  epFixture(id: 7279, epNo: 1, isFree: true, canPlay: true),
                ],
              ),
            );
          },
        ),
        interactionApi: FakeInteractionApi(),
        engine: FakePlaybackEngine(),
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
            GetPage(
              name: '/login',
              page: () => const Scaffold(body: Text('login')),
            ),
          ],
        ),
      );
      await tester.pumpAndSettle();
      final afterBoot = detailCalls;
      expect(afterBoot, greaterThan(0), reason: '进页面就该拉过一次详情');

      // `goLogin` 会 `await Get.toNamed('/login')` —— 在路由被 pop 之前不返回，
      // 所以这里不 await，先让它把登录页推上去。
      final pending = logic.goLogin();
      await tester.pumpAndSettle();
      loggedIn = true; // 用户登录成功
      Get.back(); // 从登录页返回
      await tester.pumpAndSettle();
      await pending;
      await tester.pumpAndSettle();

      // 登录态变了 → 匿名时拿到的 `isLiked`/`isFavorite` 全是 null，必须重新取，
      // 否则用户登录后看到的仍是「未点赞 / 未收藏」（正是本批要根治的症状）。
      expect(
        detailCalls,
        greaterThan(afterBoot),
        reason: '登录回来必须重拉详情',
      );
    });
  });
}
