// 剧场（剧库）widget 测试 —— 对应 `specs/content_drama_list.yaml`。
//
// 覆盖规格的关键态与两条最容易写错的规则：
//   ① 切换筛选必须回第 1 页，且**迟到的响应不得覆盖新列表**；
//   ② 空态 / 首屏错误态 / 骨架。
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
      onTags: () async => ok(const [TagItem(id: 232, name: 'Tag1')]),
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

  testWidgets('筛选结果为空：整块空态 + 清除筛选入口', (tester) async {
    final api = FakeContentApi(
      onCategories: () async => ok(const [CategoryItem(id: 11, name: '都市')]),
      onTags: () async => ok(const <TagItem>[]),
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
      onTags: () async => ok(const <TagItem>[]),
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
      onTags: () async => ok(const <TagItem>[]),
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
      onTags: () async => ok(const <TagItem>[]),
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
}
