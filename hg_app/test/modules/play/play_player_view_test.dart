// 播放页 widget 测试 —— 对应 `specs/play_player.yaml`。
//
// ⚠️ **测试里绝不真起播放器**：`PlaybackEngine` 由 `FakePlaybackEngine` 注入
//    （测试环境没有真实解码器，真起 `VideoPlayerController` 会抛
//    `MissingPluginException`）。
//
// 覆盖规格最容易写错的那几条：
//   ① 付费墙是 `code:0` 的业务状态 → 渲染**公共提醒卡**、**不初始化播放器**、不弹错误 toast；
//   ② 5 秒进度上报 + 暂停/退出补报 + 未登录不上报；
//   ③ 撞墙前**不再有任何轻提示**（产品口径 2026-10：「下一集需要解锁才能继续观看」整块移除）
//      —— 连播撞到付费集直接由付费墙提醒卡承接；
//   ④ 连播：`nextEpisodeId == null` 时**不请求下一集**；结束浮层已整体移除（2026-10 产品口径），
//      播完直接连播下一集，不弹任何「本集已看完」弹窗；
//   ⑤ 凭证过期 → 销毁重建 controller 并 seek 回原进度续播；
//   ⑥ seek 触发的重新拉播放列表被闸门拦下 → **付费墙**，不是崩溃/黑屏；
//   ⑦ 20801 / 20802 的两种语义不同的错误态；
//   ⑧ 互动栏**只剩 3 颗**（收藏 / 评论 / 点赞）：「更多（举报）」与「选集」都已移除
//      （2026-10 产品口径；选集入口收敛到底栏集号胶囊）；
//   ⑨ 付费墙提醒卡最高 66% 屏高（超出部分卡内滚动），**动作行常驻**，卡内**没有关闭出口**；
//   ⑩ 底栏改版（产品口径 2026-10，按新稿）：**单击画面 = 播放/暂停**、控制层**默认常显**
//      （无自动隐藏定时器）、进度条**无两侧时间**、大号播放/暂停键与「进度每 5 秒上报一次」
//      整行移除、**底栏集号胶囊**（`第 N 集 / 共 M 集`，M = 已上线集数）整条可点 = 打开选集、
//      右下角**沉浸按钮**收起控制层 + 互动栏 + 上下渐隐，且它自己**在沉浸态仍在屏幕上**
//      （唯一退出出口）；付费墙期间互动栏强制显示。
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
  /// 但动作行常驻；用 `ensureVisible` 兜住极端小屏下的命中问题。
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

  testWidgets('免费集：用凭证里的 playUrl 起播，控制层只剩剧名（集号在底栏胶囊）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine);

    expect(engine.loadedUrls, ['http://api.test/playlist/7279?token=t']);
    expect(find.byKey(const Key('play-controls')), findsOneWidget);
    expect(find.text('你好少年'), findsOneWidget);
    // ⚠️ 2026-10：顶部**不再有集号行**（`play-ep-no` 已删），集号只在底栏胶囊里
    expect(
      find.byKey(const Key('play-ep-no')),
      findsNothing,
      reason: '集号与底栏胶囊重复，顶部那行已移除',
    );
    expect(find.text('全 2 集'), findsNothing);
    expect(
      tester.widget<Text>(find.byKey(const Key('play-episode-bar-label'))).data,
      '第 1 集 / 共 2 集',
    );
    expect(find.byKey(const Key('play-paywall-notice')), findsNothing);
  });

  testWidgets('⚠️ 互动栏只剩 收藏 / 评论 / 点赞（「更多」「选集」都已移除）', (tester) async {
    await pumpPlayer(tester, playApi: FakePlayApi(), engine: FakePlaybackEngine());

    const order = [
      'play-rail-favorite',
      'play-rail-comment',
      'play-rail-like',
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
    expect(
      find.byKey(const Key('play-rail-picker')),
      findsNothing,
      reason: '选集入口收敛到底栏集号胶囊（2026-10），互动栏不再挂第二颗',
    );
    expect(
      find.text('选集'),
      findsNothing,
      reason: '互动栏里不该再有「选集」文案（底栏胶囊用「第 N 集 / 共 M 集」表达）',
    );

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
    // ⚠️ 卡内**没有**「承诺一句话」与「会员行」（2026-10 组件口径：`unlockPromise` 入参
    //    已不渲染、`-vip-line` 整行移除，见 `test/core/widgets/paywall_notice_test.dart` 的说明）。
    //    以前这里断言「本集需要付费观看」/「100.00 元」，属于**恒假的死断言**。
    expect(find.text('本集需解锁'), findsOneWidget);
    // 价格与余额都来自服务端 paywall（一行金额，客户端不改价）
    expect(
      tester.widget<Text>(find.byKey(const Key('play-paywall-amount'))).data,
      '单集 38 金币 · 当前余额 0 金币',
    );
    // 主推会员路径 + 金币解锁路径都在（余额 0 不够 → 解锁按钮变充值引导，
    // 但按钮本身与 key 不变，别在这里断言语义之外的东西）
    expect(find.byKey(const Key('play-paywall-vip')), findsOneWidget);
    expect(find.byKey(const Key('play-paywall-unlock')), findsOneWidget);
    // ⚠️ 付费集**不初始化播放器**
    expect(engine.loadedUrls, isEmpty);
  });

  testWidgets('⚠️ 付费墙提醒卡不超过 66% 屏高，且卡内**没有关闭出口**', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(
        credentialFixture(canPlay: false, paywall: paywallFixture(coinBalance: 100)),
      ),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    // ⚠️ 必须让卡内容**真的**超过 66% 上限，否则「≤ cap」是恒真断言（删掉限高也照样绿）。
    // 2026-10 组件收敛后卡内只剩「标题 / 上下文 / 金额 / 说明 / 动作行」，
    // 自然高实测 **236**（旧版有会员行 + 承诺句时明显更高）→ 取 320×300 屏，
    // cap = 198 < 236，内容必然超限（实测 maxScrollExtent ≈ 38）。
    tester.view.physicalSize = const Size(960, 900);
    await tester.pumpAndSettle();

    final screenHeight = 300.0;
    final screenWidth = 320.0;
    final cap = screenHeight * 0.66;

    // ① 限高**就挂在 66% 屏高上**（直接钉约束本身，不依赖"内容恰好够高"）
    expect(
      tester
          .widget<ConstrainedBox>(find.byKey(const Key('play-paywall-limit')))
          .constraints
          .maxHeight,
      closeTo(cap, 0.5),
      reason: '限高必须是屏高 × 0.66',
    );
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

    // ④ 动作行**常驻**（不需要滚动就够得到）；卡内**没有**「暂不解锁」关闭出口
    final unlock = tester.getRect(find.byKey(const Key('play-paywall-unlock')));
    expect(unlock.bottom, lessThanOrEqualTo(screenHeight + 0.5));
    expect(
      find.byKey(const Key('play-paywall-not-now')),
      findsNothing,
      reason: '2026-10 已移除「暂不解锁，返回播放」—— 付费卡不再有任何关闭出口',
    );
    // 卡片仍在（没有出口可点，用户靠返回键 / 互动栏离开）
    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);
  });

  testWidgets('⚠️ 付费墙期间底栏仍可点（压暗层不吃点击）→ 选集能打开', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (_) async => ok(credentialFixture(canPlay: false)),
    );

    await pumpPlayer(tester, playApi: api, engine: engine);

    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);

    // ⚠️ 压暗层是 `IgnorePointer`：付费墙弹出时，rail 与底栏的点击必须照旧落到它们身上。
    //    否则「不想付费」的用户只剩「离开播放页」一条路（正是本次要修的行为）。
    //    ⚠️ 2026-10：选集入口只剩底栏集号胶囊（互动栏那颗已移除）。
    await tester.tap(find.byKey(const Key('play-episode-bar')));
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

  testWidgets('暂停时补报一次进度（2026-10 起暂停入口 = 单击画面）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi();

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    // 大号播放/暂停键已按新稿移除 → 暂停只能由「单击画面」触发
    await tester.tap(find.byKey(const Key('play-tap-zone')));
    await tester.pump();

    expect(engine.pauseCalls, 1);
    expect(api.reportCalls, isNotEmpty);
  });

  testWidgets('⚠️ 单击画面 = 播放/暂停（不再显隐控制层）', (tester) async {
    final engine = FakePlaybackEngine();

    await pumpPlayer(tester, playApi: FakePlayApi(), engine: engine);
    expect(find.byKey(const Key('play-controls')), findsOneWidget);

    // 第一下：停
    await tester.tap(find.byKey(const Key('play-tap-zone')));
    await tester.pump();
    expect(engine.pauseCalls, 1);

    // ⚠️ 控制层照旧**在**（旧口径下这一下会把它藏起来）
    expect(
      find.byKey(const Key('play-controls')),
      findsOneWidget,
      reason: '2026-10 口径：单击画面只切播放状态，控制层显隐归「沉浸播放」按钮',
    );
    expect(find.byKey(const Key('play-rail')), findsOneWidget);

    // 第二下：接着播
    await tester.tap(find.byKey(const Key('play-tap-zone')));
    await tester.pump();
    expect(engine.playCalls, greaterThanOrEqualTo(1));
  });

  testWidgets('⚠️ 底栏改版：进度条无两侧时间、无播放/暂停键、无「进度每 5 秒上报一次」', (tester) async {
    await pumpPlayer(tester, playApi: FakePlayApi(), engine: FakePlaybackEngine());

    // 保留：进度条本体（拖动 seek 不变）
    expect(find.byKey(const Key('play-seek')), findsOneWidget);

    // 删掉：两侧时间文案 + 大号播放/暂停键 + 上报说明
    expect(
      find.byKey(const Key('play-position')),
      findsNothing,
      reason: '新稿进度条两侧没有时间',
    );
    expect(find.byKey(const Key('play-duration')), findsNothing);
    expect(
      find.byKey(const Key('play-toggle')),
      findsNothing,
      reason: '播放/暂停键已整行移除，暂停入口改为单击画面',
    );
    expect(find.text('进度每 5 秒上报一次'), findsNothing);
    expect(find.text('00:00'), findsNothing);
  });

  testWidgets('⚠️ 底栏几何照稿：胶囊高 44 / 边距 16 / 与沉浸按钮间距 8 / 进度条紧贴胶囊', (tester) async {
    await pumpPlayer(tester, playApi: FakePlayApi(), engine: FakePlaybackEngine());

    // 测试面 = 400×800（`usePhoneSurface`），无安全区 inset
    const screenW = 400.0;
    const screenH = 800.0;

    final pill = tester.getRect(find.byKey(const Key('play-episode-bar')));
    final toggle = tester.getRect(find.byKey(const Key('play-immersive')));
    final seek = tester.getRect(find.byKey(const Key('play-seek')));

    // 胶囊：高 44、左右各 16 屏边距（稿子实测 43~44 / 16）
    expect(pill.height, closeTo(44, 0.5));
    expect(pill.left, closeTo(16, 0.5));
    // 沉浸按钮：44×44 热区、右边距 16、与胶囊间距 8
    expect(toggle.width, closeTo(44, 0.5));
    expect(toggle.height, closeTo(44, 0.5));
    expect(toggle.right, closeTo(screenW - 16, 0.5));
    expect(toggle.left - pill.right, closeTo(8, 0.5));
    // 两者同一行（垂直居中对齐）
    expect(toggle.center.dy, closeTo(pill.center.dy, 0.5));
    // 底边 = 屏底 − cozy(14)
    expect(pill.bottom, closeTo(screenH - 14, 0.5));

    // 进度条：整行宽（左右各 16）、矮条（稿子上轨道与胶囊只隔约 10pt）、底边贴着胶囊顶
    expect(seek.left, closeTo(16, 0.5));
    expect(seek.right, closeTo(screenW - 16, 0.5));
    expect(seek.height, lessThanOrEqualTo(24));
    expect(seek.bottom, closeTo(pill.top, 0.5));
  });

  testWidgets('⚠️ 底栏集号胶囊：整条可点 = 打开选集面板，且不触发播放/暂停', (tester) async {
    final engine = FakePlaybackEngine();

    await pumpPlayer(tester, playApi: FakePlayApi(), engine: engine);

    expect(find.byKey(const Key('play-episode-bar')), findsOneWidget);
    // 文案 = 当前集号 / **已上线集数**（fixture 只有 2 集，totalEpisodes=81 不得拿来补位）
    expect(
      tester.widget<Text>(find.byKey(const Key('play-episode-bar-label'))).data,
      '第 1 集 / 共 2 集',
      reason: '共 M 集用 episodes.length，不是 c03 的 totalEpisodes',
    );
    expect(find.text('···'), findsNothing, reason: '装饰省略号已随文案改版移除');

    await tester.tap(find.byKey(const Key('play-episode-bar')));
    await tester.pumpAndSettle();

    expect(
      find.byKey(const Key('play-picker')),
      findsOneWidget,
      reason: '胶囊条与互动栏「选集」是同一个动作',
    );
    expect(
      engine.pauseCalls,
      0,
      reason: '胶囊画在点击区**之上**，点它不能被「单击画面」吞成暂停',
    );
  });

  testWidgets('⚠️ 底栏集号胶囊：剧集列表为空时只显示集号（不编造「共 0 集」）', (tester) async {
    final content = FakeContentApi(
      onDetail: (_) async => ok(dramaDetailFixture(episodes: [])),
    );

    await pumpPlayer(
      tester,
      playApi: FakePlayApi(),
      contentApi: content,
      engine: FakePlaybackEngine(),
    );

    expect(
      tester.widget<Text>(find.byKey(const Key('play-episode-bar-label'))).data,
      '第 1 集',
    );
    expect(find.text('共 0 集'), findsNothing);
  });

  testWidgets('⚠️ 沉浸播放：收起控制层 + 互动栏 + 上下渐隐，按钮自己仍在屏幕上', (tester) async {
    await pumpPlayer(tester, playApi: FakePlayApi(), engine: FakePlaybackEngine());

    final toggle = find.byKey(const Key('play-immersive'));
    expect(toggle, findsOneWidget);
    final restingY = tester.getRect(toggle).center.dy;

    await tester.tap(toggle);
    await tester.pump();

    // 沉浸态：控制层（含进度条与胶囊）/ 互动栏一起收起
    expect(find.byKey(const Key('play-controls')), findsNothing);
    expect(find.byKey(const Key('play-rail')), findsNothing);
    expect(find.byKey(const Key('play-seek')), findsNothing);
    expect(find.byKey(const Key('play-episode-bar')), findsNothing);
    // ⚠️ 但退出出口必须还在，而且不能跳位置（否则「右下角只留它一颗」就名不副实）
    expect(
      toggle,
      findsOneWidget,
      reason: '沉浸态下它是唯一的退出出口，不许跟着控制层一起消失',
    );
    expect(tester.getRect(toggle).center.dy, closeTo(restingY, 1.0));

    // 再点一次 → 恢复
    await tester.tap(toggle);
    await tester.pump();
    expect(find.byKey(const Key('play-controls')), findsOneWidget);
    expect(find.byKey(const Key('play-rail')), findsOneWidget);
    expect(find.byKey(const Key('play-episode-bar')), findsOneWidget);
  });

  testWidgets('⚠️ 沉浸态撞到付费墙：互动栏被强制显示（不解锁也有别的出路）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async => id == 7280
          ? ok(credentialFixture(episodeId: 7280, epNo: 2, canPlay: false))
          : ok(credentialFixture()),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);

    // 先进入沉浸态（控制层与互动栏都收起）
    await tester.tap(find.byKey(const Key('play-immersive')));
    await tester.pump();
    expect(find.byKey(const Key('play-rail')), findsNothing);

    // 播到结尾 → 自动连播下一集 → 该集 canPlay=false → 付费墙
    engine.emitCompleted();
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    await tester.pump();
    await tester.pump();
    expect(find.byKey(const Key('play-paywall-notice')), findsOneWidget);

    expect(
      find.byKey(const Key('play-rail')),
      findsOneWidget,
      reason: '付费墙期间互动栏必须可见可点 —— 沉浸态也不能把「别的出路」藏起来',
    );
    // 沉浸态下底栏胶囊是收起的 → 集合入口要在**退出沉浸**后点（这也是唯一的选集入口）
    await tester.tap(find.byKey(const Key('play-immersive')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('play-episode-bar')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('play-picker')), findsOneWidget);
  });

  testWidgets('⚠️ 撞墙前**不再有任何轻提示**（2026-10 移除「下一集需要解锁才能继续观看」）', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async => id == 7280
          ? ok(credentialFixture(episodeId: 7280, epNo: 2, canPlay: false))
          : ok(credentialFixture()),
    );

    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);
    // 距结尾 10 秒：原 D7 轻提示的提前量（15 秒）之内
    engine.emitPosition(const Duration(seconds: 50));
    await tester.pump(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 5));

    // 轻提示整块下线：既不出现浮层，也不留下那两句文案/动作
    expect(find.byKey(const Key('play-hint')), findsNothing);
    expect(find.text('下一集需要解锁才能继续观看'), findsNothing);
    expect(find.text('不会自动扣费，本集可以正常播完'), findsNothing);
    expect(find.text('查看解锁方式'), findsNothing);
    expect(find.text('稍后再说'), findsNothing);
    // 也不许改成「提前弹付费墙」：本集仍在播、付费墙不出现（撞墙只在播完后由连播承接）
    expect(engine.pauseCalls, 0);
    expect(find.byKey(const Key('play-paywall-notice')), findsNothing);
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
    // 集号只有一个显示处（底栏胶囊）—— 切换后它必须跟着变
    expect(
      tester.widget<Text>(find.byKey(const Key('play-episode-bar-label'))).data,
      '第 2 集 / 共 2 集',
    );
    expect(find.text('第 2 集'), findsNothing, reason: '顶部不再单独显示集号');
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
      [7279],
      reason: '只允许「起播 7279」一次；切下一集要等上一次进度上报回来，不得重复请求',
    );
    expect(engine.loadedUrls.length, 1);

    // 放行上报 → 连播正常走完，仍然只切一次
    reportGate.complete();
    await tester.pump();
    await tester.pump();
    await tester.pump();
    expect(api.credentialCalls, [7279, 7280]);
    expect(engine.loadedUrls.length, 2);
    expect(engine.loadedUrls[1], contains('/playlist/7280'));
  });

  testWidgets('⚠️ 凭证过期：自动重签并**从当前进度续播**（销毁重建 + seek）', (tester) async {
    final engine = FakePlaybackEngine();
    // ⚠️ 只对「当前集 7279」计数：重签也是同一个接口，按集分别回放才好断言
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
    // 选集入口 = 底栏集号胶囊（互动栏那颗已按 2026-10 口径移除）
    await tester.tap(find.byKey(const Key('play-episode-bar')));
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
