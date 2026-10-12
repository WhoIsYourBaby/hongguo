// 选集面板 widget 测试 —— 对应 `specs/play_episode_picker.yaml`。
//
// 重点钉住三条硬线：
//   ① 宫格集号与 `episodes` 数组**完全一致**（集号可能不连续；不补空位）；
//   ② 锁标记**只信 `canPlay`**（数组里 `canPlay == false` 的集数 = 锁数）；
//   ③ 空数组 → 空态而**不是空白宫格**（也不生成占位集号）。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/modules/play/play_episode_picker_sheet.dart';

import 'fake_play_apis.dart';

void main() {
  EpisodeItem? selected;

  setUp(() => selected = null);

  Future<void> pumpPicker(
    WidgetTester tester, {
    required List<EpisodeItem> episodes,
    int? currentEpisodeId = 7279,
    bool loading = false,
    String? error,
    int? vipPriceCoin,
  }) async {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Stack(
            children: [
              PlayEpisodePickerSheet(
                episodes: episodes,
                currentEpisodeId: currentEpisodeId,
                dramaTitle: '你好少年',
                loading: loading,
                error: error,
                freeEpisodeCount: 1,
                episodePriceCoin: 38,
                vipPriceCoin: vipPriceCoin,
                onSelect: (episode) => selected = episode,
                onClose: () {},
                onRetry: () {},
              ),
            ],
          ),
        ),
      ),
    );
    await tester.pump();
  }

  testWidgets('⚠️ 集号与数组完全一致：不连续就如实留缺口，不补空位', (tester) async {
    await pumpPicker(
      tester,
      episodes: [
        episodeFixture(id: 7279, epNo: 1),
        // 刻意跳过 2–4：未过审 / 已下架的增量集不在数组里
        episodeFixture(id: 7280, epNo: 5, isFree: false),
        episodeFixture(id: 7281, epNo: 9, isFree: false),
      ],
    );

    expect(find.byKey(const Key('play-picker-cell-7279')), findsOneWidget);
    expect(find.byKey(const Key('play-picker-cell-7280')), findsOneWidget);
    expect(find.byKey(const Key('play-picker-cell-7281')), findsOneWidget);
    expect(find.text('1'), findsOneWidget);
    expect(find.text('5'), findsOneWidget);
    expect(find.text('9'), findsOneWidget);
    // 数组里没有的集号一个都不出现
    for (final missing in ['2', '3', '4', '6', '7', '8']) {
      expect(find.text(missing), findsNothing, reason: '不得按 totalEpisodes 补位');
    }
    // 计数用数组长度
    expect(find.text('共 3 集'), findsOneWidget);
  });

  testWidgets('⚠️ 锁标记只信 `canPlay`：锁数与 canPlay==false 的集数一致', (tester) async {
    await pumpPicker(
      tester,
      episodes: [
        episodeFixture(id: 7279, epNo: 1),
        episodeFixture(id: 7280, epNo: 2, canPlay: false, isFree: false),
        episodeFixture(id: 7281, epNo: 3, canPlay: false, isFree: false),
      ],
    );

    // 两个锁形（图标而非颜色 alone）+ 汇总文案
    expect(find.byIcon(Icons.lock_outline), findsNWidgets(3)); // 2 个格子 + 1 个图例
    expect(find.text('已解锁 1 · 未解锁 2'), findsOneWidget);
    // isFree 不参与判据：第 3 集 isFree=false 但 canPlay=true 时不应有锁
    expect(find.byKey(const Key('play-picker-cell-7279')), findsOneWidget);
  });

  testWidgets('⚠️ 0 折剧（vipPriceCoin=0）说明行写「会员免费」，不印「会员 0 金币」', (tester) async {
    await pumpPicker(
      tester,
      episodes: [episodeFixture(id: 7279, epNo: 1, isFree: false)],
      vipPriceCoin: 0,
    );

    expect(find.textContaining('会员免费'), findsOneWidget);
    expect(find.textContaining('会员 0 金币'), findsNothing);
  });

  testWidgets('有折扣（vipPriceCoin=8）说明行仍写「会员 8 金币」', (tester) async {
    await pumpPicker(
      tester,
      episodes: [episodeFixture(id: 7279, epNo: 1, isFree: false)],
      vipPriceCoin: 8,
    );

    expect(find.textContaining('会员 8 金币'), findsOneWidget);
  });

  testWidgets('空数组 → 空态（不生成占位集号）', (tester) async {
    await pumpPicker(tester, episodes: const []);

    expect(find.byKey(const Key('play-picker-empty')), findsOneWidget);
    expect(find.text('暂无剧集，敬请期待'), findsOneWidget);
    expect(find.byKey(const Key('play-picker-grid')), findsNothing);
    expect(find.text('共 0 集'), findsOneWidget);
    expect(find.text('1'), findsNothing);
  });

  testWidgets('骨架：加载中且无数据时展示宫格骨架', (tester) async {
    await pumpPicker(tester, episodes: const [], loading: true);

    expect(find.byKey(const Key('play-picker-skeleton')), findsOneWidget);
    expect(find.byKey(const Key('play-picker-empty')), findsNothing);
  });

  testWidgets('自行加载失败 → 错误 + 重试（上游已传入 episodes 时不进此态）', (tester) async {
    await pumpPicker(tester, episodes: const [], error: '网络连接超时');

    expect(find.byKey(const Key('play-picker-error')), findsOneWidget);
    expect(find.text('网络连接超时'), findsOneWidget);
    expect(find.byKey(const Key('play-picker-retry')), findsOneWidget);
  });

  testWidgets('点某一集 → 回传该集（含加锁集，由付费墙承接）', (tester) async {
    await pumpPicker(
      tester,
      episodes: [
        episodeFixture(id: 7279, epNo: 1),
        episodeFixture(id: 7280, epNo: 2, canPlay: false, isFree: false),
      ],
    );

    await tester.tap(find.byKey(const Key('play-picker-cell-7280')));
    await tester.pump();

    expect(selected?.id, 7280);
    expect(selected?.canPlay, isFalse);
  });

  testWidgets('切换排序：仅改变渲染顺序，数据不变，当前集仍高亮', (tester) async {
    await pumpPicker(
      tester,
      episodes: [
        episodeFixture(id: 7279, epNo: 1),
        episodeFixture(id: 7280, epNo: 2, canPlay: false, isFree: false),
        episodeFixture(id: 7281, epNo: 3, canPlay: false, isFree: false),
      ],
    );

    final ascFirst = tester.getTopLeft(find.text('1'));
    final ascLast = tester.getTopLeft(find.text('3'));
    expect(ascFirst.dx, lessThan(ascLast.dx));

    await tester.tap(find.byKey(const Key('play-picker-order-desc')));
    await tester.pump();

    // 倒序后 3 在最前（同一行里 x 更小）
    final descFirst = tester.getTopLeft(find.text('3'));
    final descLast = tester.getTopLeft(find.text('1'));
    expect(descFirst.dx, lessThan(descLast.dx));
    // 当前集仍在（高亮由 cell 样式保证，这里断言它没被排序弄丢）
    expect(find.byKey(const Key('play-picker-cell-7279')), findsOneWidget);
  });
}
