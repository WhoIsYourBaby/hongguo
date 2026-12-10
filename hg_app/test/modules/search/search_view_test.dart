// 搜索页 widget 测试 —— 对应 `specs/content_search.yaml`（B4-2）。
//
// 覆盖的是**服务端行为与客户端直觉不同**的那几处（也是本页最容易写错的地方）：
//   ① 空词提交**不产生请求**；点热词/历史词**直接搜索**，不需要再点一次按钮；
//   ② 服务端顺序**原样渲染**（完全匹配 > 前缀 > 播放量），客户端不得重排；
//   ③ 空结果 / 被屏蔽词拦下 → 都是**空列表**（正确行为，不是错误态），且不伪造推荐；
//   ④ 限流（HTTP 429 / `21101`）→ 提示 + **短暂禁用提交**，输入保留；
//   ⑤ 未登录：可搜索、**隐藏历史区块**、只留一个可主动点的「登录查看更多」；
//   ⑥ 翻页是**追加**不是替换；清空历史要二次确认。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/dio_client.dart';
import 'package:hg_app/core/network/models/auth_models.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/core/network/models/search_models.dart';
import 'package:hg_app/core/network/search_api.dart';
import 'package:hg_app/core/session/session_controller.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:hg_app/modules/search/search_logic.dart';
import 'package:hg_app/modules/search/search_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fake_search_api.dart';

void main() {
  setUp(() {
    // 登录态走真实 `SessionController` + mock 存储（同 feedback 页测试的做法）
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  tearDown(Get.reset);

  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  /// 已登录的 `SessionController`（真实实现 + 假 token，与 App 同路径）。
  Future<SessionController> loggedInSession() async {
    await LocalStore.init();
    final session = SessionController(DioClient.create());
    await session.saveSession(
      const AuthSession(
        token: 'unit-test-token',
        user: UserBrief(id: 1, nickname: '测试用户'),
      ),
    );
    return session;
  }

  Future<void> pumpSearch(
    WidgetTester tester,
    FakeSearchApi api, {
    SessionController? session,
  }) async {
    usePhoneSurface(tester);
    Get.put<SearchApi>(api);
    if (session != null) Get.put<SessionController>(session);
    await tester.pumpWidget(const GetMaterialApp(home: SearchView()));
    await tester.pump();
  }

  Future<void> typeAndSubmit(WidgetTester tester, String keyword) async {
    await tester.enterText(find.byKey(const Key('search-input')), keyword);
    await tester.pump();
    await tester.tap(find.byKey(const Key('search-submit')));
    await tester.pump();
    await tester.pump();
  }

  // ────────────────────────── 初始态：热搜 + 未登录 ──────────────────────────

  testWidgets('初始态：渲染热搜（公开接口）；未登录**不请求历史**、不展示历史区块、只留登录入口', (tester) async {
    final api = FakeSearchApi(
      onHot: () async => ok(const [
        HotWord(word: '都市逆袭', sort: 0),
        HotWord(word: '甜宠', sort: 1),
      ]),
    );
    await pumpSearch(tester, api);
    await tester.pumpAndSettle();

    expect(find.text('热搜'), findsOneWidget);
    expect(find.byKey(const Key('hot-chip-都市逆袭')), findsOneWidget);
    expect(find.byKey(const Key('hot-chip-甜宠')), findsOneWidget);
    expect(api.hotCalls, 1, reason: '热搜是公开接口，进页面就该取');

    // 规格 `initial`：未登录**不请求历史**；`guest`：隐藏历史区块、不提示必须登录
    expect(api.historyCalls, 0, reason: '未登录不该请求 /history');
    expect(find.byKey(const Key('search-history-block')), findsNothing);
    // 但留一个用户**主动点**的入口（规格 `navigation`：不在本页阻塞）
    expect(find.byKey(const Key('search-history-login')), findsOneWidget);
  });

  testWidgets('点热词**直接搜索**（不需要用户再点一次「搜索」）', (tester) async {
    final api = FakeSearchApi(
      onHot: () async => ok(const [HotWord(word: '甜宠', sort: 0)]),
      onSearch: (q, page, pageSize) async =>
          ok(pageOf([cardFixture(id: 7, title: '甜宠剧')])),
    );
    await pumpSearch(tester, api);
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('hot-chip-甜宠')));
    await tester.pump();
    await tester.pump();

    expect(api.searchCalls.length, 1);
    expect(api.searchCalls.single.q, '甜宠');
    expect(api.searchCalls.single.page, 1, reason: '第一次搜索总是第 1 页');
    expect(find.text('甜宠剧'), findsOneWidget);
    // 已提交搜索 → 热搜区隐藏（规格 `hot_words.visibility`：未提交搜索时）
    expect(find.byKey(const Key('search-hot-block')), findsNothing);
  });

  // ────────────────────────── 空词 / 纯符号 ──────────────────────────

  testWidgets('⚠️ 空词提交**不产生请求**（按钮禁用 + logic 兜底）', (tester) async {
    final api = FakeSearchApi();
    await pumpSearch(tester, api);
    await tester.pumpAndSettle();

    // 只输入空格：按钮应保持禁用
    await tester.enterText(find.byKey(const Key('search-input')), '   ');
    await tester.pump();
    final button = tester.widget<TextButton>(
      find.byKey(const Key('search-submit')),
    );
    expect(button.onPressed, isNull, reason: '空词时「搜索」必须禁用');

    await tester.enterText(find.byKey(const Key('search-input')), '');
    await tester.pump();
    await tester.tap(find.byKey(const Key('search-submit')), warnIfMissed: false);
    await tester.pump();

    expect(api.searchCalls, isEmpty, reason: '空词提交不得产生网络请求');
  });

  // ────────────────────────── 结果与排序 ──────────────────────────

  testWidgets('⚠️ 结果**按服务端顺序原样渲染**（客户端不重排）', (tester) async {
    final api = FakeSearchApi(
      onSearch: (q, page, pageSize) async => ok(
        pageOf([
          cardFixture(id: 1, title: '完全匹配', playCount: 1),
          cardFixture(id: 2, title: '前缀匹配剧', playCount: 5000),
          cardFixture(id: 3, title: '仅包含匹配', playCount: 99999),
        ]),
      ),
    );
    await pumpSearch(tester, api);
    await tester.pumpAndSettle();
    await typeAndSubmit(tester, '匹配');

    // 断言渲染出的**垂直顺序**与数组顺序一致（不做任何本地排序）
    final first = tester.getTopLeft(find.byKey(const Key('search-result-1')));
    final second = tester.getTopLeft(find.byKey(const Key('search-result-2')));
    final third = tester.getTopLeft(find.byKey(const Key('search-result-3')));
    expect(first.dy, lessThan(second.dy));
    expect(second.dy, lessThan(third.dy));
    expect(find.text('共 3 个结果'), findsOneWidget);
  });

  testWidgets('翻页是**追加**不是替换：第 2 页带 page=2，结果累加且顺序不变', (tester) async {
    final api = FakeSearchApi(
      // ⚠️ 夹具要按**真实 pageSize=20** 构造：hasMore 的判据是
      //    `page × pageSize < total`，所以 total 必须大于 20 才会有下一页。
      onSearch: (q, page, pageSize) async => (page ?? 1) == 1
          ? ok(
              pageOf(
                [cardFixture(id: 1, title: '第一'), cardFixture(id: 2, title: '第二')],
                total: 21,
                page: 1,
              ),
            )
          : ok(
              pageOf([cardFixture(id: 3, title: '第三')], total: 21, page: 2),
            ),
    );
    await pumpSearch(tester, api);
    await tester.pumpAndSettle();
    await typeAndSubmit(tester, '剧');

    expect(find.text('第一'), findsOneWidget);
    expect(find.text('第三'), findsNothing);
    expect(find.byKey(const Key('search-list-end')), findsNothing);

    await tester.tap(find.byKey(const Key('search-load-more')));
    await tester.pump();
    await tester.pump();

    expect(api.searchCalls.map((c) => c.page).toList(), [1, 2]);
    expect(find.text('第一'), findsOneWidget, reason: '追加不能把第 1 页替换掉');
    expect(find.text('第三'), findsOneWidget);
    // 已加载 page × pageSize ≥ total → 展示「已显示全部结果」
    expect(find.byKey(const Key('search-list-end')), findsOneWidget);
  });

  // ────────────────────────── 空结果 / 错误 / 限流 ──────────────────────────

  testWidgets('⚠️ 空结果（total 0）走**得体空态**，且不伪造推荐、不算错误', (tester) async {
    final api = FakeSearchApi(
      onSearch: (q, page, pageSize) async => ok(pageOf(const <DramaCard>[])),
    );
    await pumpSearch(tester, api);
    await tester.pumpAndSettle();
    await typeAndSubmit(tester, '%%%'); // 纯符号：服务端会返回空且不记历史

    expect(find.byKey(const Key('search-empty')), findsOneWidget);
    expect(find.text('没有找到相关内容'), findsOneWidget);
    expect(find.byKey(const Key('search-go-theater')), findsOneWidget);
    expect(find.byKey(const Key('search-error')), findsNothing);
    expect(find.byKey(const Key('search-rate-limited')), findsNothing);
  });

  testWidgets('⚠️ 限流（HTTP 429）→ 限流态 + **提交禁用、输入保留**（不是让用户反复点）', (tester) async {
    final api = FakeSearchApi(
      onSearch: (q, page, pageSize) async =>
          throw const HttpFailure(statusCode: 429, message: '操作过于频繁，请稍后再试'),
    );
    await pumpSearch(tester, api);
    await tester.pumpAndSettle();
    await typeAndSubmit(tester, '少年');

    // ⚠️ 限流态会起一个 1s 周期的冷却计时器 → 这里只能 `pump`，不能 `pumpAndSettle`
    expect(find.byKey(const Key('search-rate-limited')), findsOneWidget);
    // 文案取契约 21101 的固定说法（规格 `rate_limited.required_behavior`）
    expect(find.text('搜索过于频繁，请稍后再试'), findsOneWidget);
    expect(find.byKey(const Key('search-rate-limited-countdown')), findsOneWidget);

    final button = tester.widget<TextButton>(
      find.byKey(const Key('search-submit')),
    );
    expect(button.onPressed, isNull, reason: '冷却期内必须禁用提交');
    expect(
      tester
          .widget<TextField>(find.byKey(const Key('search-input')))
          .controller
          ?.text,
      '少年',
      reason: '失败要保留用户输入',
    );

    // 冷却结束 → 恢复可提交（同时把冷却计时器走完，避免测试结束时的 pending timer 断言）
    await tester.pump(const Duration(seconds: kSearchCooldownSeconds + 1));
    final after = tester.widget<TextButton>(
      find.byKey(const Key('search-submit')),
    );
    expect(after.onPressed, isNotNull, reason: '冷却结束后应恢复可提交');
  });

  testWidgets('网络异常 → 错误态；点「重试」用**同一个关键词**重发并成功', (tester) async {
    var attempt = 0;
    final api = FakeSearchApi(
      onSearch: (q, page, pageSize) async {
        attempt++;
        if (attempt == 1) {
          throw const NetworkFailure(message: '网络不可用，请检查网络后重试');
        }
        return ok(pageOf([cardFixture(id: 9, title: '重试成功剧')]));
      },
    );
    await pumpSearch(tester, api);
    await tester.pumpAndSettle();
    await typeAndSubmit(tester, '少年');

    expect(find.byKey(const Key('search-error')), findsOneWidget);
    expect(find.text('网络不可用，请检查网络后重试'), findsOneWidget);

    await tester.tap(find.byKey(const Key('search-retry')));
    await tester.pump();
    await tester.pump();

    expect(api.searchCalls.length, 2);
    expect(api.searchCalls.last.q, '少年', reason: '重试用同一关键词');
    expect(find.text('重试成功剧'), findsOneWidget);
  });

  // ────────────────────────── 历史（需登录） ──────────────────────────

  testWidgets('已登录：历史区块渲染 + 点历史词直接搜索 + 搜完刷新历史（服务端记账）', (tester) async {
    var historyRows = <SearchHistoryItem>[
      const SearchHistoryItem(id: 2, keyword: '逆袭'),
      const SearchHistoryItem(id: 1, keyword: '都市'),
    ];
    final api = FakeSearchApi(
      onHot: () async => ok(const <HotWord>[]),
      onHistory: () async => ok(historyRows),
      onSearch: (q, page, pageSize) async {
        historyRows = <SearchHistoryItem>[
          SearchHistoryItem(id: 3, keyword: q),
          ...historyRows,
        ];
        return ok(pageOf([cardFixture(id: 5, title: '搜索结果剧')]));
      },
    );
    await pumpSearch(tester, api, session: await loggedInSession());
    await tester.pumpAndSettle();

    expect(api.historyCalls, 1, reason: '已登录才请求历史');
    expect(find.byKey(const Key('search-history-block')), findsOneWidget);
    expect(find.byKey(const Key('history-chip-逆袭')), findsOneWidget);

    // 点历史词 → 直接搜索
    await tester.tap(find.byKey(const Key('history-chip-逆袭')));
    await tester.pump();
    await tester.pump();
    expect(api.searchCalls.single.q, '逆袭');
    expect(find.text('搜索结果剧'), findsOneWidget);
    // 搜完刷新历史（服务端写入后由客户端拉取，**不做本地乐观插入**）
    expect(api.historyCalls, greaterThan(1));
  });

  testWidgets('清空历史：**二次确认**后才调用接口；成功后历史区块消失（幂等由接口保证）', (tester) async {
    final api = FakeSearchApi(
      onHot: () async => ok(const <HotWord>[]),
      onHistory: () async =>
          ok(const [SearchHistoryItem(id: 1, keyword: '逆袭')]),
    );
    await pumpSearch(tester, api, session: await loggedInSession());
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('search-clear-history')));
    await tester.pumpAndSettle();
    expect(find.text('清空搜索历史？'), findsOneWidget);

    // 先点「取消」→ 不得调用接口
    await tester.tap(find.byKey(const Key('search-clear-cancel')));
    await tester.pumpAndSettle();
    expect(api.clearCalls, 0, reason: '取消后不得调用清空接口');
    expect(find.byKey(const Key('search-history-block')), findsOneWidget);

    // 再确认
    await tester.tap(find.byKey(const Key('search-clear-history')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('search-clear-confirm')));
    await tester.pumpAndSettle();

    expect(api.clearCalls, 1);
    expect(find.byKey(const Key('search-history-block')), findsNothing);
  });

  // ────────────────────────── 导航：进入播放页（首集起播） ──────────────────────────

  testWidgets('⚠️ 点结果行 → 播放页**首集起播**（不再进剧详情）', (tester) async {
    usePhoneSurface(tester);
    final api = FakeSearchApi(
      onSearch: (q, page, pageSize) async =>
          ok(pageOf([cardFixture(id: 4485, title: '你好少年')])),
    );
    Get.put<SearchApi>(api);
    await tester.pumpWidget(
      GetMaterialApp(
        home: const SearchView(),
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
      ),
    );
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('search-input')), '你好');
    await tester.pump();
    await tester.tap(find.byKey(const Key('search-submit')));
    await tester.pump();
    await tester.pump();

    await tester.tap(find.byKey(const Key('search-result-4485')));
    await tester.pumpAndSettle();

    expect(Get.currentRoute, '/play/4485');
    expect(find.text('play-first-episode'), findsOneWidget);
    expect(find.text('drama-detail'), findsNothing, reason: '不再经剧详情中转');
  });
}
