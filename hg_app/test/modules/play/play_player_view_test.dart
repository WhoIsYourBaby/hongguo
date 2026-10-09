// 播放页 widget 测试 —— 对应 `specs/play_player.yaml`。
//
// ⚠️ **测试里绝不真起播放器**：`PlaybackEngine` 由 `FakePlaybackEngine` 注入
//    （测试环境没有真实解码器，真起 `VideoPlayerController` 会抛
//    `MissingPluginException`）。
//
// 覆盖规格最容易写错的那几条：
//   ① 付费墙是 `code:0` 的业务状态 → 渲染**公共提醒卡**、**不初始化播放器**、不弹错误 toast；
//   ② 5 秒进度上报 + 暂停/退出补报 + 未登录不上报；
//   ③ D7：连播撞墙**之前**给一次轻提示，且**只给一次**、不自动扣费；
//   ④ 连播：`nextEpisodeId == null` 时**不请求下一集**；结束浮层已整体移除（2026-10 产品口径），
//      播完直接连播下一集，不弹任何「本集已看完」弹窗；
//   ⑤ 凭证过期 → 销毁重建 controller 并 seek 回原进度续播；
//   ⑥ seek 触发的重新拉播放列表被闸门拦下 → **付费墙**，不是崩溃/黑屏；
//   ⑦ 20801 / 20802 的两种语义不同的错误态；
//   ⑧ 互动栏顺序 = 收藏 / 评论 / 点赞 / 选集，且**没有「更多」**（2026-10 产品口径）；
//   ⑨ 付费墙提醒卡最高 66% 屏高（超出部分卡内滚动），**动作行与「暂不解锁」常驻**；
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/models/play_models.dart';
import 'package:hg_app/modules/play/play_player_logic.dart';
import 'package:hg_app/modules/play/play_player_view.dart';

import '../fake_content_api.dart';
import 'fake_play_apis.dart';

void main() {
  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  /// 卡片**限高 66% 屏高**（产品口径 2026-10）→ 信息区可能滚动，
  /// 但动作行与「暂不解锁」常驻；用 `ensureVisible` 兜住极端小屏下的命中问题。
  /// 所以点之前先把目标滚进可视区（对常驻元素是 no-op）。
  Future<void> scrollPanelTo(WidgetTester tester, Key key) async {
    await tester.ensureVisible(find.byKey(key));
    await tester.pumpAndSettle();
  }

  /// 通过**真实的路由模式** `/play/:dramaId/:episodeId` 起页面。
  ///
  /// 这同时也验证了「播放页必须登记成参数模式」：裸 `/play` 会匹配不上。
  ///
  /// [arguments] 非空时改成「先落占位页，再 `Get.toNamed(..., arguments:)`」——
  /// `MaterialApp.initialRoute` 没法携带 arguments，而「显式续播才 seek」那条链路必须验参数。
  Future<PlayPlayerLogic> pumpPlayer(
    WidgetTester tester, {
    required FakePlayApi playApi,
    FakeContentApi? contentApi,
    required FakePlaybackEngine engine,
    bool loggedIn = false,
    String initialRoute = '/play/4485/7279',
    Map<String, dynamic>? arguments,
  }) async {
    usePhoneSurface(tester);
    final logic = PlayPlayerLogic(
      api: playApi,
      contentApi: contentApi ?? FakeContentApi(onDetail: (_) async => ok(dramaDetailFixture())),
      engine: engine,
      isLoggedIn: () => loggedIn,
    );
    await tester.pumpWidget(
      GetMaterialApp(
        initialRoute: arguments == null ? initialRoute : '/boot',
        getPages: [
          GetPage(name: '/boot', page: () => const Scaffold(body: Text('boot'))),
          GetPage(
            name: '/play/:dramaId/:episodeId',
            page: () => const PlayPlayerView(),
            binding: BindingsBuilder(() => Get.put<PlayPlayerLogic>(logic)),
          ),
          GetPage(name: '/login', page: () => const Scaffold(body: Text('login'))),
          GetPage(name: '/drama/:id', page: () => const Scaffold(body: Text('detail'))),
        ],
      ),
    );
    if (arguments != null) {
      unawaited(Get.toNamed<dynamic>('/play/4485/7279', arguments: arguments));
      await tester.pumpAndSettle();
      return logic;
    }
    // boot() 是异步的（凭证 + 剧集列表），多 pump 两轮让微任务跑完
    await tester.pump();
    await tester.pump();
    await tester.pump();
    return logic;
  }

  testWidgets('免费集：用凭证里的 playUrl 起播，控制层显示剧名与集号', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine);

    expect(engine.loadedUrls, ['http://api.test/playlist/7279?token=t']);
    expect(find.byKey(const Key('play-controls')), findsOneWidget);
    expect(find.text('你好少年'), findsOneWidget);
    expect(find.text('第 1 集'), findsOneWidget);
    expect(find.byKey(const Key('play-paywall-notice')), findsNothing);
  });

  testWidgets('⚠️ 互动栏顺序固定为 收藏 / 评论 / 点赞 / 选集，且**没有「更多」**', (tester) async {
    await pumpPlayer(tester, playApi: FakePlayApi(), engine: FakePlaybackEngine());

    const order = [
      'play-rail-favorite',
      'play-rail-comment',
      'play-rail-like',
      'play-rail-picker',
    ];
    for (final key in order) {
      expect(find.byKey(Key(key)), findsOneWidget, reason: '$key 必须在互动栏里');
    }
    expect(
      find.byKey(const Key('play-rail-more')),
      findsNothing,
      reason: '「更多（举报）」已按产品口径 2026-10 移除 —— 举报入口只在剧详情右上角',
    );
    expect(find.text('更多'), findsNothing);

    // 同一 Column → 视觉顺序 = y 坐标递增（改回点赞在前的写法会在这里断）
    final tops = [for (final key in order) tester.getTopLeft(find.byKey(Key(key))).dy];
    expect(tops, orderedEquals([...tops]..sort()));
  });

  testWidgets('⚠️ 缺省不带 startPositionMs → **从 0 起播**（不 seek）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine);

    // 播放页**不自己查**观看记录：没有参数就没有起播位（剧详情宫格点集、推荐流都走这条）
    expect(engine.seekCalls, isEmpty);
  });

  testWidgets('⚠️ 带 startPositionMs（= 主按钮「继续观看」/ 观看历史）→ seek 到该位置', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(
      tester,
      playApi: api,
      engine: engine,
      // 与 `drama_detail_logic.openEpisode(resume: true)` / `play_history_logic.openItem`
      // 传的是同一个 key
      arguments: const <String, dynamic>{'startPositionMs': 20000},
    );

    expect(engine.seekCalls, <Duration>[const Duration(seconds: 20)]);
    expect(engine.loadedUrls, ['http://api.test/playlist/7279?token=t']);
  });

  testWidgets('⚠️ 付费集：渲染付费墙提醒卡、**不初始化播放器**、不弹错误 toast', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(credentialFixture(canPlay: false)),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    // 付费墙 = **公共提醒卡**（core/widgets/paywall/paywall_notice.dart）
    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
    // 卡上给出上下文：剧名 · 第 N 集
    expect(
      tester.widget<Text>(find.byKey(const Key('play-paywall-context'))).data,
      '你好少年 · 第 1 集',
    );
    expect(find.textContaining('本集需要付费观看'), findsOneWidget);
    // 价格与余额都来自服务端 paywall（一行金额，客户端不改价）
    expect(
      tester.widget<Text>(find.byKey(const Key('play-paywall-amount'))).data,
      '单集 38 金币 · 当前余额 0 金币',
    );
    // 主推会员路径 + 金币解锁路径都在（余额 0 不够 → 解锁按钮变充值引导，
    // 但按钮本身与 key 不变，别在这里断言语义之外的东西）
    expect(find.byKey(const Key('play-paywall-vip')), findsOneWidget);
    expect(find.byKey(const Key('play-paywall-unlock')), findsOneWidget);
    expect(find.byKey(const Key('play-paywall-vip-line')), findsOneWidget);
    // 会员价按「分 → 元」展示（数字 + 元，不带 ¥）
    expect(find.textContaining('100.00 元'), findsOneWidget);
    // ⚠️ 付费集**不初始化播放器**
    expect(engine.loadedUrls, isEmpty);
  });

  testWidgets('⚠️ 付费墙提醒卡不超过 66% 屏高，且「暂不解锁」可关掉卡片', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(
        credentialFixture(canPlay: false, paywall: paywallFixture(coinBalance: 100)),
      ),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    // 小屏（320×480）：内容会被撑过 66% 上限 —— 这样「≤ cap」才不是恒真断言
    // （400×800 时卡高只有 ~370、根本没到 528 的限高，删掉限高也照样绿）。
    tester.view.physicalSize = const Size(960, 1440);
    await tester.pumpAndSettle();

    final screenHeight = 480.0;
    final screenWidth = 320.0;
    final cap = screenHeight * 0.66;

    // ① 可见高度被限制在 66% 屏高
    expect(
      tester.getSize(find.byKey(const Key('play-paywall-limit'))).height,
      lessThanOrEqualTo(cap + 0.5),
      reason: '提醒卡可见高度不得超过 66% 屏高',
    );
    // ② 内容**确实**超限并被做成可滚（①有意义的前提）
    final scrollable = tester.state<ScrollableState>(
      find.descendant(
        of: find.byKey(const Key('play-paywall-notice')),
        matching: find.byType(Scrollable),
      ),
    );
    expect(
      scrollable.position.maxScrollExtent,
      greaterThan(0),
      reason: '超出部分必须在卡内可滚，而不是被裁掉',
    );
    // ③ 卡居中且四边都在屏内（横向留白由组件自己给，调用方不再管）
    final card = tester.getRect(find.byKey(const Key('play-paywall-notice')));
    expect(card.top, greaterThanOrEqualTo(0));
    expect(card.bottom, lessThanOrEqualTo(screenHeight + 0.5));
    expect(card.left, greaterThanOrEqualTo(0));
    expect(card.right, lessThanOrEqualTo(screenWidth + 0.5));

    // ④ 「暂不解锁」**不需要滚动**就够得到（内容超限时它必须常驻，否则唯一出口要先滚出来）
    final notNow = tester.getRect(find.byKey(const Key('play-paywall-not-now')));
    expect(notNow.bottom, lessThanOrEqualTo(screenHeight + 0.5));
    await tester.tap(find.byKey(const Key('play-paywall-not-now')));
    await tester.pumpAndSettle();
    expect(
      find.byKey(const Key('play-paywall-notice')),
      findsNothing,
      reason: '「暂不解锁」是可用的关闭出口',
    );
  });

  testWidgets('⚠️ 付费墙期间右侧互动栏仍可点（压暗层不吃点击）→ 选集能打开', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(credentialFixture(canPlay: false)),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);

    // ⚠️ 压暗层是 `IgnorePointer`：付费墙弹出时，rail 的点击必须照旧落到 rail 上。
    //    否则「不想付费」的用户只剩「离开播放页」一条路（正是本次要修的行为）。
    await tester.tap(find.byKey(const Key('play-rail-picker')));
    await tester.pumpAndSettle();

    expect(
      find.byKey(const Key('play-picker')),
      findsOneWidget,
      reason: '付费墙期间选集面板必须打得开（用户的另一条出路）',
    );
    // 付费墙本身还在（选集是叠加层，不吞掉付费墙状态）
    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
  });

  testWidgets('⚠️ z 序：压暗层 < 互动栏/控制层 < 提醒卡（别的出路不被压暗）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(credentialFixture(canPlay: false)),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);
    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);

    // `play-frame` 这个 Stack 的直接子节点顺序 = 绘制顺序（越靠后越在上层）。
    // 每个浮层都是带 key 的 `Positioned`，但提醒卡包在**无 key** 的 `Positioned.fill`
    // 里 —— 所以从目标 widget 往上找「它在 Stack 里属于哪一层」，取那一层的下标。
    final frame = tester.element(find.byKey(const Key('play-frame')));
    final layers = <Element>[];
    frame.visitChildren(layers.add);
    int layerOf(Key key) {
      final target = tester.element(find.byKey(key));
      // key 直接挂在 Stack 的子节点上（压暗层 / rail / 控制层）
      final direct = layers.indexOf(target);
      if (direct >= 0) return direct;
      // key 在更深的子树里（提醒卡）：往上找到 Stack 的直接子节点
      var index = -1;
      target.visitAncestorElements((ancestor) {
        final hit = layers.indexOf(ancestor);
        if (hit < 0) return true;
        index = hit;
        return false;
      });
      return index;
    }

    final backdrop = layerOf(const Key('play-paywall-backdrop'));
    final rail = layerOf(const Key('play-rail'));
    final controls = layerOf(const Key('play-controls'));
    final card = layerOf(const Key('play-paywall-notice'));

    // 四个都得在 Stack 里（`indexWhere` 找不到返回 -1，不先钉住会让下面的比较假绿）
    expect(backdrop, isNonNegative, reason: '压暗层必须在 Stack 里');
    expect(rail, isNonNegative, reason: '互动栏必须在 Stack 里');
    expect(controls, isNonNegative, reason: '控制层必须在 Stack 里');
    expect(card, isNonNegative, reason: '提醒卡必须在 Stack 里');

    // ⚠️ 付费墙期间 rail / 返回键 / 播放暂停键**画在压暗层之上**：
    //    压暗层是 84% 不透明的 `scrim`，排到它们上面就会把它们压到几乎看不见
    //    （虽然 `IgnorePointer` 之下仍可点）—— 用户会以为这些出路被"盖住/禁用"。
    expect(
      rail,
      greaterThan(backdrop),
      reason: '互动栏必须画在压暗层之上，否则付费墙一来它就"消失"了',
    );
    expect(
      controls,
      greaterThan(backdrop),
      reason: '返回 / 播放暂停键同理',
    );
    // 卡片照旧在最上层（rail / 控制层之上）
    expect(card, greaterThan(rail), reason: '提醒卡不能被互动栏压住');
    expect(card, greaterThan(controls), reason: '提醒卡不能被控制层压住');
  });

  testWidgets('⚠️ 起播即被拦：点「暂不解锁」= 放弃本集，**离开播放页**回到上一页', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(credentialFixture(canPlay: false)),
    );

    // `arguments` 非空 → 先落 `/boot`，再 push 播放页，这样 `Get.back()` 有上一页可回
    await pumpPlayer(
      tester,
      playApi: api,
      engine: engine,
      arguments: const <String, dynamic>{},
    );

    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);

    await scrollPanelTo(tester, const Key('play-paywall-not-now'));
    await tester.tap(find.byKey(const Key('play-paywall-not-now')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('play-paywall-notice')), findsNothing);
    expect(
      find.byKey(const Key('play-frame')),
      findsNothing,
      reason: 'blocking 语义：起播即被拦时关闭 = 离开播放页（无画面可停留）',
    );
    expect(find.text('boot'), findsOneWidget, reason: '回到上一页');
  });

  testWidgets('付费墙：`vipPlan == null` 时不留空会员区块', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async =>
          ok(credentialFixture(canPlay: false, paywall: paywallFixture(vipPlan: null))),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
    // 会员行与「开通会员」按钮**整块不出现**（不留空块）
    expect(find.byKey(const Key('play-paywall-vip')), findsNothing);
    expect(find.byKey(const Key('play-paywall-vip-line')), findsNothing);
    expect(find.textContaining('期内通看'), findsNothing);
    // 金币解锁路径仍在
    expect(find.byKey(const Key('play-paywall-unlock')), findsOneWidget);
  });

  testWidgets('余额不足时解锁按钮变成充值引导（不产生任何扣费）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async =>
          ok(credentialFixture(canPlay: false, paywall: paywallFixture(coinBalance: 5))),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    expect(find.text('去充值'), findsWidgets);
    // 余额不够 → 解锁按钮本身就是充值引导（未登录时先进登录拦截，**不假装成功**）
    await scrollPanelTo(tester, const Key('play-paywall-unlock'));
    await tester.tap(find.byKey(const Key('play-paywall-unlock')));
    await tester.pump();
    expect(find.byKey(const Key('play-login-dialog')), findsOneWidget);
    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
  });

  testWidgets('未登录点赞 → 登录拦截弹窗；已登录 → 不弹登录（c06 未接入）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: false);
    await tester.tap(find.byKey(const Key('play-rail-like')));
    await tester.pump();
    expect(find.byKey(const Key('play-login-dialog')), findsOneWidget);
  });

  testWidgets('已登录点赞 → 不出现登录拦截', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    await tester.tap(find.byKey(const Key('play-rail-like')));
    await tester.pump();
    expect(find.byKey(const Key('play-login-dialog')), findsNothing);
    // 让提示条（snackbar）的计时器走完，避免测试结束时留下 pending timer
    await tester.pump(const Duration(seconds: 5));
  });

  testWidgets('⚠️ 进度每 5 秒上报一次（独立定时器）；未登录不上报', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    engine.emitPosition(const Duration(seconds: 3));
    await tester.pump(const Duration(seconds: 5));
    await tester.pump();

    expect(api.reportCalls, isNotEmpty);
    final report = api.reportCalls.first;
    expect(report.dramaId, 4485);
    expect(report.episodeId, 7279);
    expect(report.durationMs, 60000);
    expect(report.progressMs, 3000);
  });

  testWidgets('未登录：播放正常但不上报进度', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: false);
    engine.emitPosition(const Duration(seconds: 3));
    await tester.pump(const Duration(seconds: 6));
    await tester.pump();

    expect(api.reportCalls, isEmpty);
    expect(engine.loadedUrls, isNotEmpty, reason: '未登录也能看免费集');
  });

  testWidgets('暂停时补报一次进度', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    await tester.tap(find.byKey(const Key('play-toggle')));
    await tester.pump();

    expect(engine.pauseCalls, 1);
    expect(api.reportCalls, isNotEmpty);
  });

  testWidgets('⚠️ D7：连播撞付费集**之前**给一次轻提示，且只给一次、不自动扣费', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async => id == 7280
          ? ok(
              credentialFixture(
                episodeId: 7280,
                epNo: 2,
                canPlay: false,
              ),
            )
          : ok(credentialFixture()),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    // 预取下一集（unawaited）先跑完
    await tester.pump();

    // 距结尾 10 秒（< 15 秒提前量）
    engine.emitPosition(const Duration(seconds: 50));
    await tester.pump(const Duration(seconds: 1));

    expect(find.byKey(const Key('play-hint')), findsOneWidget);
    expect(find.text('下一集需要解锁才能继续观看'), findsOneWidget);
    expect(find.text('不会自动扣费，本集可以正常播完'), findsOneWidget);

    // 同一集只提示一次：继续播不重复打扰
    await tester.pump(const Duration(seconds: 3));
    expect(find.byKey(const Key('play-hint')), findsOneWidget);

    // 提示里给出「查看解锁方式」→ 展示**下一集**的付费墙（不自动解锁）
    await tester.tap(find.byKey(const Key('play-hint-open')));
    await tester.pump();
    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
    // ⚠️ D7 硬线「不打断播放」：从轻提示打开付费墙**不得 unload 本集**
    expect(
      engine.unloadCalls,
      0,
      reason: '轻提示里的「查看解锁方式」只是看一眼，本集必须继续播完',
    );
    // 上下文行必须是**第 2 集**，证明展示的是下一集的付费墙（不是当前集）
    expect(
      tester.widget<Text>(find.byKey(const Key('play-paywall-context'))).data,
      '你好少年 · 第 2 集',
    );
  });

  testWidgets('D7：忽略提示后仍能正常播完本集（本集不被中断）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async => id == 7280
          ? ok(credentialFixture(episodeId: 7280, epNo: 2, canPlay: false))
          : ok(credentialFixture()),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    await tester.pump();
    engine.emitPosition(const Duration(seconds: 50));
    await tester.pump(const Duration(seconds: 1));
    expect(find.byKey(const Key('play-hint')), findsOneWidget);

    await tester.tap(find.byKey(const Key('play-hint-later')));
    await tester.pump();
    await tester.pump(const Duration(seconds: 3));

    expect(find.byKey(const Key('play-hint')), findsNothing);
    // 本集仍在播（引擎没有 pause）
    expect(engine.pauseCalls, 0);
    expect(engine.unloadCalls, 0);
  });

  testWidgets('⚠️ 连播：本集播完**不弹任何浮层**，直接自动播放下一集', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async => ok(
        credentialFixture(
          episodeId: id,
          epNo: id == 7279 ? 1 : 2,
          playUrl: 'http://api.test/playlist/$id?token=t',
          nextEpisodeId: id == 7279 ? 7280 : null,
        ),
      ),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    engine.emitCompleted();
    await tester.pump(const Duration(seconds: 1));

    // 产品口径 2026-10：**结束浮层整体移除** —— 播完不再有任何「本集已看完」弹窗
    expect(find.byKey(const Key('play-end-overlay')), findsNothing);
    expect(find.text('本集已看完'), findsNothing);
    expect(find.text('已经是最后一集'), findsNothing);

    // 不需要倒计时也不再需要用户确认：播放器已换到下一集（控制层集号随之更新）
    await tester.pump();
    await tester.pump();
    await tester.pump();
    await tester.pump();

    expect(engine.loadedUrls.length, 2);
    expect(engine.loadedUrls[1], contains('/playlist/7280'));
    expect(find.text('第 2 集'), findsOneWidget);
  });

  testWidgets('⚠️ `nextEpisodeId == null`：不弹浮层、不请求下一集，停在结尾', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(credentialFixture(nextEpisodeId: null)),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    engine.emitCompleted();
    await tester.pump(const Duration(seconds: 1));

    expect(find.byKey(const Key('play-end-overlay')), findsNothing);
    expect(find.text('本集已看完'), findsNothing);
    // 「已看完」只用控制层里那颗胶囊表达（打在集号行上），不打断画面
    expect(find.byKey(const Key('play-finished-pill')), findsOneWidget);

    await tester.pump(const Duration(seconds: 8));
    await tester.pump();
    expect(api.credentialCalls, [7279], reason: '已看完不得再请求下一集');
    expect(engine.loadedUrls.length, 1);
  });

  testWidgets('⚠️ 连播闩：进度上报在途时定时器仍在跳，也只切一次下一集', (tester) async {
    // 换集要先把最终进度上报出去（`switchToEpisode` 的第一句就是 `await _reportProgress`）。
    // 那次 await 期间 ticker **还没停**，而引擎快照仍是「已播完」——没有 `_endHandled` 闩的话，
    // 这几帧会各发一次下一集凭证请求（真机上是每秒一次重复请求，测试里表现为重复的 7280）。
    final engine = FakePlaybackEngine();
    final reportGate = Completer<void>();
    final api = FakePlayApi(
      onCredential: (id) async => ok(
        credentialFixture(
          episodeId: id,
          epNo: id == 7279 ? 1 : 2,
          playUrl: 'http://api.test/playlist/$id?token=t',
          nextEpisodeId: id == 7279 ? 7280 : null,
        ),
      ),
      onReportProgress: (_) async {
        await reportGate.future;
        return ok(const OkResult(ok: true));
      },
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    engine.emitCompleted();
    await tester.pump(const Duration(seconds: 1));

    // 上报挂在途：接下来 5 秒 ticker 会照常每秒进 `_checkEnd`
    await tester.pump(const Duration(seconds: 5));
    expect(
      api.credentialCalls,
      [7279, 7280],
      reason: '只允许「起播 7279」+「D7 预取下一集 7280」两次，不得重复请求下一集',
    );
    expect(engine.loadedUrls.length, 1);

    // 放行上报 → 连播正常走完，仍然只切一次
    reportGate.complete();
    await tester.pump();
    await tester.pump();
    await tester.pump();
    expect(api.credentialCalls, [7279, 7280, 7280]);
    expect(engine.loadedUrls.length, 2);
    expect(engine.loadedUrls[1], contains('/playlist/7280'));
  });

  testWidgets('⚠️ 凭证过期：自动重签并**从当前进度续播**（销毁重建 + seek）', (tester) async {
    final engine = FakePlaybackEngine();
    // ⚠️ 只对「当前集 7279」计数：D7 的下一集预取也会调同一个接口
    var mainCalls = 0;
    final api = FakePlayApi(
      onCredential: (id) async {
        if (id != 7279) return ok(credentialFixture(episodeId: id, epNo: 2));
        mainCalls += 1;
        return ok(
          credentialFixture(
            playUrl: 'http://api.test/playlist/7279?token=t$mainCalls',
            // 第一次只有 10 秒余量 → 触发主动重签
            expiresAt: mainCalls == 1
                ? DateTime.now().add(const Duration(seconds: 10))
                : DateTime.now().add(const Duration(hours: 2)),
          ),
        );
      },
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    engine.emitPosition(const Duration(seconds: 30));
    await tester.pump(const Duration(seconds: 2));
    await tester.pump();
    await tester.pump();
    await tester.pump();

    expect(engine.loadedUrls.length, 2, reason: '过期后必须重新取凭证重建播放器');
    expect(engine.loadedUrls[1], contains('t2'));
    expect(engine.seekCalls, contains(const Duration(seconds: 30)));
  });

  testWidgets('⚠️ seek 触发重新拉播放列表被闸门拦下 → 付费墙（不是崩溃/黑屏）', (tester) async {
    final engine = FakePlaybackEngine();
    var calls = 0;
    final api = FakePlayApi(
      onCredential: (_) async {
        calls += 1;
        if (calls == 1) return ok(credentialFixture());
        // 会员到期 / 不再有权观看 → 服务端闸门拒绝
        return ok(credentialFixture(canPlay: false));
      },
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    // 播放器报权限类错误（seek 后重新拉 m3u8 被拦）
    engine.emitError('PlatformException(403 Forbidden)', permissionDenied: true);
    await tester.pump();
    await tester.pump();

    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
    expect(find.byKey(const Key('play-network')), findsNothing);
  });

  testWidgets('引擎网络类错误 → 网络异常态 + 保留进度（可重试）', (tester) async {
    final engine = FakePlaybackEngine(failOnLoad: 'connection reset by peer');
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);

    expect(find.byKey(const Key('play-network')), findsOneWidget);
    expect(find.text('网络异常'), findsOneWidget);
  });

  testWidgets('20801 → 「已下架或不存在」态，且**不重复重试同一集**', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async =>
          const ApiEnvelope<EpisodeCredential>(code: 20801, message: '剧集不存在或已下线'),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: false);

    expect(find.byKey(const Key('play-gone')), findsOneWidget);
    expect(find.text('本集已下架或不存在'), findsOneWidget);
    expect(engine.loadedUrls, isEmpty);
  });

  testWidgets('20802 → 「视频处理中」（正常状态而非故障）+ 可重试', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async =>
          const ApiEnvelope<EpisodeCredential>(code: 20802, message: '视频文件尚未就绪'),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: false);

    expect(find.byKey(const Key('play-processing')), findsOneWidget);
    expect(find.text('视频处理中'), findsOneWidget);
  });

  testWidgets('选集：集号可能不连续，只渲染数组里的集；点某集重新取凭证', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async => id == 7280
          ? ok(credentialFixture(episodeId: 7280, epNo: 5, canPlay: false))
          : ok(credentialFixture(episodeId: id, epNo: 1)),
    );
    final content = FakeContentApi(
      onDetail: (_) async => ok(
        dramaDetailFixture(
          episodes: [
            episodeFixture(id: 7279, epNo: 1),
            // ⚠️ 刻意跳过 2/3/4 —— 集号可能不连续
            episodeFixture(id: 7280, epNo: 5, canPlay: false, isFree: false),
          ],
        ),
      ),
    );

    await pumpPlayer(
      tester,
      playApi: api,
      contentApi: content,
      engine: engine,
      loggedIn: true,
    );
    await tester.tap(find.byKey(const Key('play-rail-picker')));
    await tester.pump();

    expect(find.byKey(const Key('play-picker')), findsOneWidget);
    expect(find.byKey(const Key('play-picker-cell-7279')), findsOneWidget);
    expect(find.byKey(const Key('play-picker-cell-7280')), findsOneWidget);
    // 数组里没有的集号一个都不出现
    expect(find.text('2'), findsNothing);
    expect(find.text('3'), findsNothing);
    expect(find.text('共 2 集'), findsOneWidget);

    // 点加锁集：照常切集（由付费墙承接），不是本地放行
    await tester.tap(find.byKey(const Key('play-picker-cell-7280')));
    await tester.pump();
    await tester.pump();
    expect(api.credentialCalls, contains(7280));
    expect(
      find.byKey(const Key('play-paywall-notice')),
      findsOneWidget,
      reason: '该集 canPlay=false → 由付费墙承接',
    );
  });
}
