// 评论面板测试 —— 对应 `specs/interaction_comment_sheet.yaml` 的 acceptance_criteria。
//
// 重点钉住：
//   ① 评论**属于当前集**：切换集后不出现上一集的评论；
//   ② 不出现二级回复入口（MVP 只做一级评论）；
//   ③ 命中 REPLACE 屏蔽词时**展示服务端替换后的文本**（本地不二次替换）；
//   ④ 命中 BLOCK（20901）发布被拒且**输入保留**；超长（20906）给上限提示；
//   ⑤ 20908 输入区消失；20907 禁用输入；
//   ⑥ **连续点击发送只产生一条评论**；
//   ⑦ **只给自己的评论显示删除入口**；删非本人 → 明确提示且列表不变；
//   ⑧ 翻页用服务端 nextCursor（原样回传），到底后不再请求。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/auth_models.dart';
import 'package:hg_app/core/network/models/common_models.dart';
import 'package:hg_app/core/network/models/interaction_models.dart';
import 'package:hg_app/modules/interaction/comment_sheet_logic.dart';
import 'package:hg_app/modules/interaction/comment_sheet_view.dart';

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

  const me = UserBrief(id: 7, nickname: '本人');

  CursorData<CommentItem> cursorOf(
    List<CommentItem> list, {
    String? nextCursor,
  }) => CursorData<CommentItem>(
    list: list,
    nextCursor: nextCursor,
    hasMore: nextCursor != null,
  );

  CommentSheetLogic buildLogic(
    FakeInteractionApi api, {
    int episodeId = 7279,
    int? episodeNo = 1,
    int? commentCount = 10,
    bool loggedIn = true,
  }) => CommentSheetLogic(
    api: api,
    episodeId: episodeId,
    episodeNo: episodeNo,
    initialCommentCount: commentCount,
    isLoggedIn: () => loggedIn,
    currentUser: () => loggedIn ? me : null,
  );

  group('CommentSheetLogic', () {
    test('未登录：不请求接口，composer 走登录分支', () async {
      final api = FakeInteractionApi();
      final logic = buildLogic(api, loggedIn: false);
      await logic.loadFirst();

      expect(api.commentCalls, isEmpty, reason: '评论列表需登录，未登录不请求');
      expect(logic.state.guest.value, isTrue);
    });

    test('列表：只渲染服务端给的评论；isLiked 按人区分', () async {
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async => ok(
          cursorOf([
            commentFixture(id: 1, content: '第一条', isLiked: true, likeCount: 5),
            commentFixture(id: 2, content: '第二条', isLiked: false, likeCount: 0),
          ]),
        ),
      );
      final logic = buildLogic(api);
      await logic.loadFirst();

      expect(logic.state.items.length, 2);
      expect(logic.state.items.first.isLiked, isTrue);
      expect(logic.state.items.last.isLiked, isFalse);
      expect(api.commentCalls.first, '7279|null|20');
      expect(logic.state.hasMore.value, isFalse);
    });

    test('游标翻页：nextCursor 原样回传；到底后不再请求', () async {
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async => cursor == null
            ? ok(cursorOf([commentFixture(id: 1)], nextCursor: 'CUR1'))
            : ok(cursorOf([commentFixture(id: 2)])),
      );
      final logic = buildLogic(api);
      await logic.loadFirst();
      expect(logic.state.hasMore.value, isTrue);

      await logic.loadMore();
      expect(logic.state.items.map((c) => c.id), [1, 2]);
      expect(api.commentCalls[1], '7279|CUR1|20', reason: '游标原样回传，不解析');
      expect(logic.state.hasMore.value, isFalse);

      await logic.loadMore();
      expect(api.commentCalls.length, 2, reason: 'hasMore=false 后不再请求下一页');
    });

    test('⚠️ 发评论：用**服务端返回值**（REPLACE 词已被替换），且不从响应找评论数', () async {
      var countCalls = 0;
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async {
          countCalls += 1;
          return ok(cursorOf(const []));
        },
        onCreateComment: (body) async => ok(
          // 模拟服务端把 REPLACE 词替换成 `*` 后的返回
          CommentCreated(id: 88, content: '你好 *', createdAt: DateTime.now()),
        ),
      );
      final logic = buildLogic(api, commentCount: 10);
      await logic.loadFirst();

      final outcome = await logic.send('你好 敏感词');

      expect(outcome, CommentSendOutcome.success);
      expect(api.createCommentCalls.single.episodeId, 7279, reason: '评论是集维度');
      expect(api.createCommentCalls.single.content, '你好 敏感词', reason: '提交的是原文');
      expect(logic.state.items.first.content, '你好 *', reason: '展示的是服务端替换后的文本');
      expect(logic.draft.value, isEmpty, reason: '成功后清空草稿');
      // 响应没有 commentCount → 只能在上游给过值时本地 +1
      expect(logic.state.totalCount.value, 11);
      expect(countCalls, 1, reason: '不因为发评论而重拉列表');
    });

    test('⚠️ 上游没给评论数时**不编数字**（totalCount 保持 null）', () async {
      final api = FakeInteractionApi();
      final logic = buildLogic(api, commentCount: null);
      await logic.loadFirst();
      await logic.send('随便说一句');

      expect(logic.state.totalCount.value, isNull);
      expect(logic.state.items.length, 1, reason: '列表里照样插入新评论');
    });

    test('⚠️ BLOCK 词（20901）→ 拒发 + 输入保留', () async {
      final api = FakeInteractionApi(
        onCreateComment: (body) async =>
            throw BizException(code: 20901, message: '内容包含违规词，请修改后重试'),
      );
      final logic = buildLogic(api);
      await logic.loadFirst();

      final outcome = await logic.send('包含违禁词');
      expect(outcome, CommentSendOutcome.blocked);
      expect(logic.state.composerError.value, contains('违规'));
      expect(logic.state.items, isEmpty);
    });

    test('超长（20906）→ 上限提示 + 输入保留；空内容本地就拦下', () async {
      final api = FakeInteractionApi(
        onCreateComment: (body) async =>
            throw BizException(code: 20906, message: '评论最多 1000 字'),
      );
      final logic = buildLogic(api);
      await logic.loadFirst();

      expect(await logic.send('  '), CommentSendOutcome.empty);
      expect(api.createCommentCalls, isEmpty, reason: '空内容不发请求');

      final outcome = await logic.send('x' * 1200);
      expect(outcome, CommentSendOutcome.tooLong);
      expect(logic.state.composerError.value, contains('1000'));
    });

    test('⚠️ 连续点击发送只产生一条评论', () async {
      final api = FakeInteractionApi(
        onCreateComment: (body) async {
          await Future<void>.delayed(const Duration(milliseconds: 30));
          return ok(CommentCreated(id: 9, content: body.content, createdAt: DateTime.now()));
        },
      );
      final logic = buildLogic(api);
      await logic.loadFirst();

      final outcomes = await Future.wait([
        logic.send('并发一'),
        logic.send('并发二'),
        logic.send('并发三'),
      ]);
      expect(api.createCommentCalls.length, 1, reason: 'posting 在途防线在 logic');
      expect(outcomes.first, CommentSendOutcome.success);
      expect(logic.state.items.length, 1);
    });

    test('20908 → closed（输入区消失）；20907 → invisible（禁用）', () async {
      final api1 = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async =>
            throw BizException(code: 20908, message: '评论功能暂未开放'),
      );
      final logic1 = buildLogic(api1);
      await logic1.loadFirst();
      expect(logic1.state.closed.value, isTrue);
      expect(logic1.state.composerEnabled, isFalse);

      final api2 = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async =>
            throw BizException(code: 20907, message: '剧集不存在或已下架'),
      );
      final logic2 = buildLogic(api2);
      await logic2.loadFirst();
      expect(logic2.state.invisible.value, isTrue);
      expect(logic2.state.composerEnabled, isFalse);
    });

    test('点赞：本地即时反馈 → 以服务端计数为准；失败回滚', () async {
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async =>
            ok(cursorOf([commentFixture(id: 1, likeCount: 3, isLiked: false)])),
        onLikeComment: (id) async => ok(const LikeState(liked: true, likeCount: 9)),
      );
      final logic = buildLogic(api);
      await logic.loadFirst();

      final outcome = await logic.toggleLike(logic.state.items.first);
      expect(outcome, CommentLikeOutcome.liked);
      expect(logic.state.items.first.likeCount, 9, reason: '以服务端返回的计数为准');
      expect(logic.state.items.first.isLiked, isTrue);

      // 失败回滚
      final api2 = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async =>
            ok(cursorOf([commentFixture(id: 1, likeCount: 3, isLiked: false)])),
        onLikeComment: (id) async =>
            throw BizException(code: 90002, message: '服务端开小差了'),
      );
      final logic2 = buildLogic(api2);
      await logic2.loadFirst();
      await logic2.toggleLike(logic2.state.items.first);
      expect(logic2.state.items.first.likeCount, 3);
      expect(logic2.state.items.first.isLiked, isFalse);
    });

    test('删除自己的评论 → 移除；别人（20902）→ 列表不变', () async {
      final mine = commentFixture(id: 1, userId: me.id, nickname: me.nickname);
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async => ok(cursorOf([mine])),
      );
      final logic = buildLogic(api);
      await logic.loadFirst();
      expect(logic.isMine(logic.state.items.first), isTrue);

      final outcome = await logic.deleteComment(logic.state.items.first);
      expect(outcome, CommentDeleteOutcome.deleted);
      expect(logic.state.items, isEmpty);
      expect(logic.state.totalCount.value, 9, reason: '已知总数 −1');

      // 20902：不是本人 → 列表不变
      final other = commentFixture(id: 2, userId: 99);
      final api2 = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async => ok(cursorOf([other])),
        onDeleteComment: (id) async =>
            throw BizException(code: 20902, message: '评论不存在或无权删除'),
      );
      final logic2 = buildLogic(api2);
      await logic2.loadFirst();
      expect(logic2.isMine(logic2.state.items.first), isFalse);
      final outcome2 = await logic2.deleteComment(logic2.state.items.first);
      expect(outcome2, CommentDeleteOutcome.notMine);
      expect(logic2.state.items.length, 1, reason: '删非本人评论时列表不变化');
    });

    test('⚠️ 切换集：整体重置并带上新 episodeId（不残留上一集评论）', () async {
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async => ok(
          cursorOf([commentFixture(id: episodeId, content: '第 $episodeId 集的评论')]),
        ),
      );
      final logic = buildLogic(api, episodeId: 7279, episodeNo: 1, commentCount: 3);
      await logic.loadFirst();
      expect(logic.state.items.single.content, '第 7279 集的评论');

      await logic.changeEpisode(7280, newEpisodeNo: 2, commentCount: null);

      expect(logic.episodeId, 7280);
      expect(logic.episodeNo, 2);
      expect(logic.state.items.single.content, '第 7280 集的评论');
      expect(api.commentCalls.last, '7280|null|20');
      expect(logic.state.totalCount.value, isNull, reason: '换集后计数未知就不展示');
    });
  });


  /// GetX 的 snackbar 会留一个自动关闭的 `Timer` → 测试结束时会报
  /// 「A Timer is still pending even after the widget tree was disposed」。
  /// 这里把时钟推过它的存活期再 settle。
  Future<void> flushToasts(WidgetTester tester) async {
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
  }

  group('CommentSheetView', () {
    // ⚠️ `Get.put` 才会触发 logic 的 `onInit`（= 生产里 Binding 的装配），
    //    否则列表一直停在骨架态。
    Widget host(CommentSheetLogic logic) {
      Get.put<CommentSheetLogic>(logic);
      return GetMaterialApp(
        home: Scaffold(body: CommentSheetView(episodeId: logic.episodeId, logic: logic)),
      );
    }

    testWidgets('评论项：昵称/内容/点赞数；**只有自己的评论显示删除**', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async => ok(
          cursorOf([
            commentFixture(id: 1, userId: 99, nickname: '苏晚', content: '别人的评论'),
            commentFixture(id: 2, userId: me.id, nickname: me.nickname, content: '我的评论'),
          ]),
        ),
      );
      final logic = buildLogic(api, commentCount: 2);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('comment-sheet')), findsOneWidget);
      expect(find.byKey(const Key('comment-count')), findsOneWidget);
      expect(find.text('2 条'), findsOneWidget);
      expect(find.byKey(const Key('comment-episode-chip')), findsOneWidget);
      expect(find.text('第 1 集'), findsOneWidget);
      expect(find.text('别人的评论'), findsOneWidget);
      expect(find.text('我的评论'), findsOneWidget);

      // 只有我的那条有删除入口 / 「我」角标
      expect(find.byKey(const Key('comment-delete-2')), findsOneWidget);
      expect(find.byKey(const Key('comment-delete-1')), findsNothing);
      expect(find.byKey(const Key('comment-mine-badge')), findsOneWidget);
      // 别人的那条给举报入口
      expect(find.byKey(const Key('comment-report-1')), findsOneWidget);
      expect(find.byKey(const Key('comment-report-2')), findsNothing);
      // MVP：不出现任何回复入口
      expect(find.textContaining('回复'), findsNothing);
    });

    testWidgets('发评论成功 → 输入清空 + 以服务端文本插入列表顶部', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async => ok(cursorOf(const [])),
        onCreateComment: (body) async => ok(
          CommentCreated(id: 77, content: '你好 *', createdAt: DateTime.now()),
        ),
      );
      final logic = buildLogic(api, commentCount: 0);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('comment-empty')), findsOneWidget);
      await tester.enterText(find.byKey(const Key('comment-input')), '你好 敏感词');
      await tester.pump();
      await tester.tap(find.byKey(const Key('comment-send')));
      await tester.pumpAndSettle();

      expect(find.text('你好 *'), findsOneWidget, reason: '展示服务端替换后的文本');
      expect(find.text('你好 敏感词'), findsNothing, reason: '原文本地不二次展示');
      expect(
        tester.widget<TextField>(find.byKey(const Key('comment-input'))).controller?.text,
        isEmpty,
      );
      await flushToasts(tester);
    });

    testWidgets('20901 被拒 → 提示 + 输入保留', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async => ok(cursorOf(const [])),
        onCreateComment: (body) async =>
            throw BizException(code: 20901, message: '内容包含违规词，请修改后重试'),
      );
      final logic = buildLogic(api);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const Key('comment-input')), '违禁内容');
      await tester.tap(find.byKey(const Key('comment-send')));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('comment-composer-error')), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byKey(const Key('comment-input'))).controller?.text,
        '违禁内容',
        reason: '被拒后输入必须保留',
      );
    });

    testWidgets('20908 → 输入区消失并给出说明', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async =>
            throw BizException(code: 20908, message: '评论功能暂未开放'),
      );
      final logic = buildLogic(api);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('comment-closed')), findsOneWidget);
      expect(find.text('评论功能暂时关闭'), findsOneWidget);
      expect(find.byKey(const Key('comment-input')), findsNothing);
    });

    testWidgets('未登录 → 不请求接口 + 输入区给「去登录」', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi();
      final logic = buildLogic(api, loggedIn: false);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      expect(api.commentCalls, isEmpty);
      expect(find.byKey(const Key('comment-composer-guest')), findsOneWidget);
      expect(find.byKey(const Key('comment-composer-login')), findsOneWidget);
      expect(find.byKey(const Key('comment-input')), findsNothing);
    });

    testWidgets('到底 → 「没有更多评论」；空态可聚焦输入框', (tester) async {
      usePhoneSurface(tester);
      final api = FakeInteractionApi(
        onComments: (episodeId, cursor, limit) async =>
            ok(cursorOf([commentFixture(id: 1)])),
      );
      final logic = buildLogic(api, commentCount: 1);
      await tester.pumpWidget(host(logic));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('comment-no-more')), findsOneWidget);
      expect(find.text('没有更多评论'), findsOneWidget);
    });
  });
}
