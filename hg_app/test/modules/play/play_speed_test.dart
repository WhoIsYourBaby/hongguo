// 播放页倍速（产品口径 2026-10）—— 对应 `specs/play_player.yaml` 的 `speed_control`。
//
// 覆盖四条容易写错的口径：
//   ① 入口在**控制层右上角**，形态是 `Icon + 当前档文字`（默认 `1.0x`）；
//   ② 档位就是 `playbackSpeedOptions` 那六档，当前档有**形状**标记（对勾），不只靠颜色；
//   ③ 倍速是**纯客户端**设定 —— 不请求任何接口、**不挂登录门**（匿名可调）；
//   ④ ⚠️ 倍速**不随换集 / 卸载 / 重建 controller 丢**（引擎换地址要销毁重建，
//      这是最容易漏的一条：生产实现 `_speed` 独立于 controller，重建后重新 apply）；
//   ⑤ ⚠️ 倍速也**不随「每集事实复位」丢**（2026-10-10 修的真实 bug：`_resetPerEpisode()`
//      用 `PlaybackSnapshot.idle` 覆盖 `state.playback`，而 idle 的 speed 是 1.0 ——
//      本集播完 → 下一集凭证回来之前，右上角按钮会显示成 `1.0x`，随后又跳回 `0.75x`）。
//
// ⚠️ 与其它播放页用例一样：**绝不真起播放器**，`PlaybackEngine` 注入 `FakePlaybackEngine`。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/modules/play/play_format.dart';
import 'package:hg_app/modules/play/play_player_logic.dart';
import 'package:hg_app/modules/play/play_player_view.dart';
import 'package:hg_app/modules/play/play_speed_sheet.dart';

import '../fake_content_api.dart';
import 'fake_play_apis.dart';

void main() {
  tearDown(Get.reset);

  Future<PlayPlayerLogic> pumpPlayer(
    WidgetTester tester, {
    required FakePlayApi playApi,
    required FakePlaybackEngine engine,
    bool loggedIn = false,
  }) async {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);

    final logic = PlayPlayerLogic(
      api: playApi,
      contentApi: FakeContentApi(
        onDetail: (_) async => ok(dramaDetailFixture()),
      ),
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
        ],
      ),
    );
    await tester.pump();
    await tester.pump();
    await tester.pump();
    return logic;
  }

  String speedLabel(WidgetTester tester) => tester
      .widget<Text>(find.byKey(const Key('play-speed-label')))
      .data!;

  Future<void> openSpeedSheet(WidgetTester tester) async {
    await tester.tap(find.byKey(const Key('play-speed')));
    await tester.pumpAndSettle();
  }

  // ────────────────────────── 档位与标签（纯函数）──────────────────────────

  group('倍速档位与标签', () {
    test('六档的顺序即面板顺序，标签逐字对齐产品口径', () {
      expect(playbackSpeedOptions, <double>[0.75, 1.0, 1.25, 1.5, 2.0, 3.0]);
      expect(
        playbackSpeedOptions.map(formatPlaybackSpeed).toList(),
        <String>['0.75x', '1.0x', '1.25x', '1.5x', '2.0x', '3.0x'],
      );
    });

    test('档位 key 去掉展示用的 x（测试断点按数值取）', () {
      expect(playbackSpeedOptionKey(0.75), 'play-speed-option-0.75');
      expect(playbackSpeedOptionKey(1.0), 'play-speed-option-1.0');
      expect(playbackSpeedOptionKey(3.0), 'play-speed-option-3.0');
    });
  });

  // ────────────────────────── 入口形态 ──────────────────────────

  testWidgets('控制层右上角是 `Icon + 1.0x`（默认档）', (tester) async {
    await pumpPlayer(
      tester,
      playApi: FakePlayApi(),
      engine: FakePlaybackEngine(),
    );

    expect(find.byKey(const Key('play-speed')), findsOneWidget);
    expect(speedLabel(tester), '1.0x');
    expect(
      find.descendant(
        of: find.byKey(const Key('play-speed')),
        matching: find.byIcon(Icons.speed),
      ),
      findsOneWidget,
      reason: '入口必须是 Icon + 文字，不是纯文字',
    );
    // 与返回键同一行（顶部控制层），且在返回键右侧
    final back = tester.getCenter(find.byKey(const Key('play-back')));
    final speed = tester.getCenter(find.byKey(const Key('play-speed')));
    expect(speed.dx, greaterThan(back.dx));
    expect((speed.dy - back.dy).abs(), lessThan(2), reason: '同一水平线');
  });

  testWidgets('沉浸态：倍速按钮随控制层一起收起（再点沉浸按钮恢复）', (tester) async {
    await pumpPlayer(
      tester,
      playApi: FakePlayApi(),
      engine: FakePlaybackEngine(),
    );

    await tester.tap(find.byKey(const Key('play-immersive')));
    await tester.pump();
    expect(
      find.byKey(const Key('play-speed')),
      findsNothing,
      reason: '沉浸态只剩画面与沉浸按钮',
    );

    await tester.tap(find.byKey(const Key('play-immersive')));
    await tester.pump();
    expect(find.byKey(const Key('play-speed')), findsOneWidget);
  });

  // ────────────────────────── 面板 ──────────────────────────

  testWidgets('点击弹出倍速面板：六档齐全、当前档带对勾、无需登录', (tester) async {
    await pumpPlayer(
      tester,
      playApi: FakePlayApi(),
      engine: FakePlaybackEngine(),
      loggedIn: false,
    );

    await openSpeedSheet(tester);

    expect(find.byKey(const Key('play-speed-sheet')), findsOneWidget);
    expect(
      tester.widget<Text>(find.byKey(const Key('play-speed-current'))).data,
      '当前 1.0x',
    );
    for (final speed in playbackSpeedOptions) {
      expect(
        find.byKey(Key(playbackSpeedOptionKey(speed))),
        findsOneWidget,
        reason: '${formatPlaybackSpeed(speed)} 档必须在面板里',
      );
    }
    // 当前档 1.0x：对勾是**形状**标记（不只靠底色）
    expect(
      find.descendant(
        of: find.byKey(const Key('play-speed-option-1.0')),
        matching: find.byIcon(Icons.check),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: find.byKey(const Key('play-speed-option-1.5')),
        matching: find.byIcon(Icons.check),
      ),
      findsNothing,
    );
    // ⚠️ 倍速是纯客户端能力：匿名用户也能调，不弹登录拦截
    expect(find.byKey(const Key('play-login-dialog')), findsNothing);
  });

  testWidgets('选 1.5x：引擎收到 1.5、面板关闭、按钮文字立刻跟随', (tester) async {
    final engine = FakePlaybackEngine();
    await pumpPlayer(tester, playApi: FakePlayApi(), engine: engine);

    await openSpeedSheet(tester);
    await tester.tap(find.byKey(const Key('play-speed-option-1.5')));
    await tester.pumpAndSettle();

    expect(engine.speedCalls, <double>[1.5]);
    expect(engine.snapshot.speed, 1.5);
    expect(find.byKey(const Key('play-speed-sheet')), findsNothing);
    expect(speedLabel(tester), '1.5x');
  });

  testWidgets('再点当前档（1.0x）：幂等，面板照旧关闭', (tester) async {
    final engine = FakePlaybackEngine();
    await pumpPlayer(tester, playApi: FakePlayApi(), engine: engine);

    await openSpeedSheet(tester);
    await tester.tap(find.byKey(const Key('play-speed-option-1.0')));
    await tester.pumpAndSettle();

    expect(engine.speedCalls, <double>[1.0]);
    expect(find.byKey(const Key('play-speed-sheet')), findsNothing);
    expect(speedLabel(tester), '1.0x');
  });

  testWidgets('面板两个关闭出口：点遮罩、点「关闭」按钮', (tester) async {
    final engine = FakePlaybackEngine();
    await pumpPlayer(tester, playApi: FakePlayApi(), engine: engine);

    await openSpeedSheet(tester);
    await tester.tapAt(const Offset(200, 80)); // 面板之外（遮罩）
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('play-speed-sheet')), findsNothing);
    expect(engine.speedCalls, isEmpty, reason: '只是关面板，不该动倍速');

    await openSpeedSheet(tester);
    await tester.tap(find.byKey(const Key('play-speed-close')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('play-speed-sheet')), findsNothing);
  });

  // ────────────────────────── 换集不丢倍速（最容易漏）──────────────────────────

  testWidgets('选 2.0x 后切集（销毁重建 controller）：倍速不丢', (tester) async {
    final engine = FakePlaybackEngine();
    final api = FakePlayApi(
      onCredential: (id) async =>
          ok(credentialFixture(episodeId: id, epNo: id == 7280 ? 2 : 1)),
    );
    await pumpPlayer(tester, playApi: api, engine: engine);

    await openSpeedSheet(tester);
    await tester.tap(find.byKey(const Key('play-speed-option-2.0')));
    await tester.pumpAndSettle();
    expect(engine.snapshot.speed, 2.0);

    // 底栏集号胶囊 → 选集面板 → 第 2 集（`switchToEpisode` 会重新 load = 重建 controller）
    await tester.tap(find.byKey(const Key('play-episode-bar')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('play-picker-cell-7280')));
    await tester.pumpAndSettle();

    expect(engine.loadedUrls.length, 2, reason: '换集必须重新取凭证并 load 新地址');
    expect(
      engine.snapshot.speed,
      2.0,
      reason: '重建 controller 后必须把用户选的倍速补回去（生产实现 _speed 独立于 controller）',
    );
    expect(speedLabel(tester), '2.0x');
  });

  // ────────────── 换集窗口里不闪回 1.0x（2026-10-10 修的真实 bug）──────────────
  //
  // 复现口径：把下一集的凭证请求**挂在途**，这样「本集播完 → 下一集凭证回来」这段
  // 真实存在的网络窗口就留在测试里；窗口内如果 `state.playback` 被 `PlaybackSnapshot.idle`
  // （speed = 1.0）覆盖，按钮就会显示 `1.0x` —— 这正是用户看到的「自动切到 1.0x 又切回 0.75x」。
  testWidgets('⚠️ 自动连播窗口里倍速不闪回 1.0x（本集播完 → 下一集凭证在途）', (tester) async {
    final engine = FakePlaybackEngine();
    final nextCredentialGate = Completer<void>();
    final api = FakePlayApi(
      onCredential: (id) async {
        // 下一集的凭证挂住，直到测试放行 —— 换集窗口只在这里存在
        if (id == 7280) await nextCredentialGate.future;
        return ok(credentialFixture(episodeId: id, epNo: id == 7280 ? 2 : 1));
      },
    );
    await pumpPlayer(tester, playApi: api, engine: engine, loggedIn: true);

    await openSpeedSheet(tester);
    await tester.tap(find.byKey(const Key('play-speed-option-0.75')));
    await tester.pumpAndSettle();
    expect(speedLabel(tester), '0.75x');

    // 本集播完 → 每秒一次的 ticker 在 `_checkEnd` 里触发自动连播
    engine.emitCompleted();
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    await tester.pump();

    expect(api.credentialCalls, [7279, 7280], reason: '已进入下一集的凭证请求（挂在中途）');
    expect(
      speedLabel(tester),
      '0.75x',
      reason: '⚠️ 换集窗口里按钮不许回到 1.0x —— 「每集事实复位」不能把跨集设定一起清掉',
    );

    // 放行下一集凭证：起播后仍然是 0.75x
    nextCredentialGate.complete();
    await tester.pump();
    await tester.pump();
    await tester.pump();
    await tester.pump();
    expect(engine.loadedUrls.length, 2);
    expect(speedLabel(tester), '0.75x');
  });
}
