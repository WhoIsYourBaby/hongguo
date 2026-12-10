// 剧场（剧库）widget 测试 —— 对应 `specs/content_drama_list.yaml`。
//
// 覆盖规格的关键态与三条最容易写错的规则：
//   ① 切换筛选必须回第 1 页，且**迟到的响应不得覆盖新列表**；
//   ② 空态 / 首屏错误态 / 骨架；
//   ③ 本批口径（2026-10）：页面只剩**分类**一个筛选 UI（标签行与 `.filter-bar` 整块移除），
//      但 `sort` 的**接口与 logic 能力保留**（`selectSort` 仍会带 `sort` 回第 1 页）；
//      分类加载失败也不再在页面内给重试行（下拉刷新会顺带重试 `loadFilters`）。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/content_api.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/modules/theater/theater_logic.dart';
import 'package:hg_app/modules/theater/theater_view.dart';

import 'fake_content_api.dart';

void main() {
  tearDown(Get.reset);

  /// 统一把测试面设成 400×800（逻辑像素），避免默认 800×600 下栅格只剩一行。
  void usePhoneSurface(WidgetTester tester) {
    tester.view.physicalSize = const Size(1200, 2400);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
  }

  Future<void> pumpTheater(WidgetTester tester, FakeContentApi api) async {
    usePhoneSurface(tester);
    // 只注入 ContentApi，让 view 自己装配 TheaterLogic（与 App 的装配路径一致：
    // 这是 Tab 子视图，没有路由 Binding）。
    Get.put<ContentApi>(api);
    await tester.pumpWidget(
      const GetMaterialApp(home: Scaffold(body: TheaterView())),
    );
  }

  testWidgets('首屏：先出骨架，成功后渲染卡片与「没有更多了」', (tester) async {
    final pending = Completer<ApiEnvelope<PagedData<DramaCard>>>();
    final api = FakeContentApi(
      onCategories: () async => ok(const [CategoryItem(id: 11, name: '都市')]),
      onDramas: (_, _, _, _, _) => pending.future,
    );
    await pumpTheater(tester, api);
    await tester.pump();

    expect(find.byKey(const Key('theater-skeleton')), findsOneWidget);

    pending.complete(
      ok(pageOf([cardFixture(playCount: 32)], total: 1)),
    );
    await tester.pump();
    await tester.pump();

    expect(find.byKey(const Key('theater-skeleton')), findsNothing);
    expect(find.text('你好少年'), findsOneWidget);
    // total == list.length → no_more
    expect(find.text('没有更多了'), findsOneWidget);
    // 卡片按 spec 展示：免费集数 / 连载状态
    expect(find.text('前 1 集免费'), findsOneWidget);
    expect(find.text('连载中'), findsOneWidget);
  });

  testWidgets('⚠️ `.filter-bar` 整块移除：页面上只剩分类筛选；标签接口不被调用、请求不带 tagId', (tester) async {
    var tagCalls = 0;
    final api = FakeContentApi(
      onCategories: () async => ok(const [CategoryItem(id: 11, name: '都市')]),
      onTags: () async {
        tagCalls++;
        return ok(const [TagItem(id: 232, name: 'Tag1')]);
      },
      onDramas: (_, _, _, _, _) async => ok(pageOf([cardFixture()], total: 1)),
    );
    await pumpTheater(tester, api);
    await tester.pumpAndSettle();

    // ① `.filter-bar` 的四块内容都不在：标签行 / 排序切换 / 生效条件回显 / 清除筛选入口
    expect(find.text('全部标签'), findsNothing);
    expect(find.text('Tag1'), findsNothing);
    expect(find.text('排序'), findsNothing);
    expect(find.text('默认'), findsNothing);
    expect(find.text('最热'), findsNothing);
    expect(find.textContaining('当前：'), findsNothing);
    expect(find.byKey(const Key('theater-clear-filter')), findsNothing);
    // ② 没有 UI 消费标签 → 连 `/content/tags` 都不该再打
    expect(tagCalls, 0, reason: '标签接口已无调用方，别留着"反正拿到也不显示"的请求');
    // ③ 请求里不再携带 tagId
    expect(api.dramaCalls, isNotEmpty);
    expect(
      api.dramaCalls.every((call) => call.tagId == null),
      isTrue,
      reason: '标签维度已移除，任何一次 dramas 请求都不该带 tagId',
    );

    // ④ 分类筛选仍在（这是本页唯一的筛选 UI）
    expect(find.text('全部'), findsOneWidget);
    expect(find.text('都市'), findsOneWidget);
  });

  testWidgets('⚠️ 排序只是没有 UI 入口，**接口与 logic 能力仍保留**', (tester) async {
    final api = FakeContentApi(
      onCategories: () async => ok(const [CategoryItem(id: 11, name: '都市')]),
      onDramas: (_, _, _, _, _) async => ok(pageOf([cardFixture()], total: 1)),
    );
    await pumpTheater(tester, api);
    await tester.pumpAndSettle();

    // 缺省排序 = 不传 sort（契约：default 等价于不传）
    expect(api.dramaCalls.last.sort, isNull);

    // logic 层仍能切排序：换值后必须带 sort 重新请求第 1 页
    final logic = Get.find<TheaterLogic>();
    logic.selectSort(DramaSort.hot);
    await tester.pumpAndSettle();

    expect(api.dramaCalls.last.sort, DramaSort.hot, reason: '排序能力保留在接口/logic 层');
    expect(api.dramaCalls.last.page, 1, reason: '筛选变化必须回第 1 页');
  });

  testWidgets('⚠️ 分类加载失败：页面内不再有重试行，但下拉刷新会顺带重试分类', (tester) async {
    var categoryCalls = 0;
    final api = FakeContentApi(
      onCategories: () async {
        categoryCalls++;
        if (categoryCalls == 1) {
          throw const HttpFailure(statusCode: 500, message: '分类服务异常');
        }
        return ok(const [CategoryItem(id: 11, name: '都市')]);
      },
      onDramas: (_, _, _, _, _) async => ok(pageOf([cardFixture()], total: 1)),
    );
    await pumpTheater(tester, api);
    await tester.pumpAndSettle();

    // ① 分类失败不阻断列表
    expect(find.text('你好少年'), findsOneWidget);
    // ② 但也没有那块「分类加载失败：…（点击重试）」降级行（它随 `.filter-bar` 一起移除）
    expect(find.textContaining('分类加载失败'), findsNothing);
    expect(find.text('点击重试'), findsNothing);

    // ③ 失败后唯一的恢复路径：下拉刷新顺带重试 loadFilters
    final logic = Get.find<TheaterLogic>();
    await logic.refreshList();
    await tester.pumpAndSettle();

    expect(categoryCalls, greaterThan(1), reason: 'refreshList 在 filtersError != null 时要重跑 loadFilters');
    expect(find.text('都市'), findsOneWidget, reason: '重试成功后分类条可用');
  });

  testWidgets('筛选结果为空：整块空态 + 清除筛选入口', (tester) async {
    final api = FakeContentApi(
      onCategories: () async => ok(const [CategoryItem(id: 11, name: '都市')]),
      onDramas: (_, _, _, _, _) async => ok(pageOf(const <DramaCard>[])),
    );
    await pumpTheater(tester, api);
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('theater-empty')), findsOneWidget);
    expect(find.text('该条件下暂无内容'), findsOneWidget);
    expect(find.text('清除筛选'), findsWidgets);
    // 空态也要能下拉刷新（RefreshIndicator 存在）
    expect(find.byType(RefreshIndicator), findsOneWidget);
  });

  testWidgets('首屏失败：整页错误态（服务端 message）+ 重试成功', (tester) async {
    var calls = 0;
    final api = FakeContentApi(
      onCategories: () async => ok(const <CategoryItem>[]),
      onDramas: (_, _, _, _, _) async {
        calls++;
        if (calls == 1) {
          throw const HttpFailure(statusCode: 500, message: '服务异常，请稍后重试');
        }
        return ok(pageOf([cardFixture()], total: 1));
      },
    );
    await pumpTheater(tester, api);
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('theater-error')), findsOneWidget);
    expect(find.text('服务异常，请稍后重试'), findsOneWidget);

    await tester.tap(find.text('重试'));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('theater-error')), findsNothing);
    expect(find.text('你好少年'), findsOneWidget);
  });

  testWidgets('切换筛选：回第 1 页，且迟到的响应被丢弃', (tester) async {
    final slowFirst = Completer<ApiEnvelope<PagedData<DramaCard>>>();
    var calls = 0;
    final api = FakeContentApi(
      onCategories: () async => ok(const [
        CategoryItem(id: 11, name: '都市'),
        CategoryItem(id: 12, name: '古装'),
      ]),
      onDramas: (categoryId, _, _, page, _) {
        calls++;
        if (calls == 1) {
          // 第 1 次（全部）：挂起 —— 模拟「慢请求」
          return slowFirst.future;
        }
        return Future.value(
          ok(pageOf([cardFixture(id: 9001, title: '古装剧')], total: 1)),
        );
      },
    );
    await pumpTheater(tester, api);
    await tester.pump();

    // 切到「古装」：新请求立刻返回
    await tester.tap(find.text('古装'));
    await tester.pumpAndSettle();
    expect(find.text('古装剧'), findsOneWidget);
    // 新筛选必须从第 1 页开始
    expect(api.dramaCalls.last.page, 1);
    expect(api.dramaCalls.last.categoryId, 12);

    // 现在才回来第 1 次的响应（迟到）→ 必须被丢弃
    slowFirst.complete(
      ok(pageOf([cardFixture(id: 1, title: '迟到的旧数据')], total: 1)),
    );
    await tester.pumpAndSettle();

    expect(find.text('迟到的旧数据'), findsNothing);
    expect(find.text('古装剧'), findsOneWidget);
  });

  testWidgets('加载更多：优先展示没有更多（total 已满）时不再发请求', (tester) async {
    final api = FakeContentApi(
      onCategories: () async => ok(const <CategoryItem>[]),
      onDramas: (_, _, _, page, _) async =>
          ok(pageOf([cardFixture()], total: 1, page: page)),
    );
    await pumpTheater(tester, api);
    await tester.pumpAndSettle();

    final before = api.dramaCalls.length;
    // 手动触发 loadMore：total(=1) 已满 → 不应再发请求
    final logic = Get.find<TheaterLogic>();
    await logic.loadMore();
    await tester.pumpAndSettle();

    expect(api.dramaCalls.length, before);
    expect(find.text('没有更多了'), findsOneWidget);
  });

  // ────────────────────────── 导航：进入播放页（首集起播） ──────────────────────────

  testWidgets('⚠️ 点剧卡片 → 播放页**首集起播**（不再进剧详情，只传 dramaId）', (tester) async {
    usePhoneSurface(tester);
    final api = FakeContentApi(
      onDramas: (categoryId, tagId, sort, page, pageSize) async =>
          ok(pageOf([cardFixture(id: 4485, title: '你好少年')])),
    );
    Get.put<ContentApi>(api);
    await tester.pumpWidget(
      GetMaterialApp(
        home: const Scaffold(body: TheaterView()),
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

    await tester.tap(find.text('你好少年'));
    await tester.pumpAndSettle();

    // 产品口径 2026-10-09：只给剧 id → 播放页取第 1 集起播，本页不查也不传观看记录
    expect(Get.currentRoute, '/play/4485');
    expect(find.text('play-first-episode'), findsOneWidget);
    expect(find.text('drama-detail'), findsNothing, reason: '不再经剧详情中转');
  });
}
