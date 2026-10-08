import 'package:get/get.dart';

import '../../core/network/models/content_models.dart';

/// 剧场（剧库）页状态 —— 对应 `specs/content_drama_list.yaml`。
///
/// 分两块：**筛选条件**（分类 / 排序）与**列表数据**（分页）。
/// `page` / `pageSize` / `total` 一律以**服务端回显**为准（`page` / `pageSize` 越界会被夹取）。
///
/// ⚠️ **标签维度已整块移除**（产品口径，2026-10），**排序也没有 UI 入口了**（`.filter-bar` 整块移除）
/// —— 页面上只剩分类筛选。`sort` 状态字段按产品口径**保留**，与 `TheaterLogic.selectSort()` /
/// `_sortParam`（`dramas?sort=`，缺省即不传）一一对应；原先「当前：…」回显用的
/// `categoryLabel` / `sortLabel` 两个纯展示 getter 随那一行一起删了（当时已零读取方；
/// 真要恢复回显行，按分类名 + 排序名现算即可）。
class TheaterState {
  // ── 筛选条件（分类接口是公开的，未登录也能拿到）──
  final categories = <CategoryItem>[].obs;

  /// 分类首屏加载中（规格 `initial_loading`：分类条给占位片）。
  final filtersLoading = true.obs;

  /// 分类加载失败：筛选条降级，但列表仍可用（不清空任何已选条件）。
  ///
  /// ⚠️ `.filter-bar` 移除后页面里**不再有**「分类加载失败…（点击重试）」那一行，
  /// 但状态照旧维护：`refreshList()` 会据此顺带重试 `loadFilters()`。
  final filtersError = RxnString();

  /// null = 「全部」；取消筛选时**不带该参数**（契约：不要传空串）。
  final selectedCategoryId = RxnInt();

  /// `default` / `hot` / `newest`（`default` 即不传，见 `ContentApi.dramas` 注释）。
  final sort = DramaSort.defaultSort.obs;

  // ── 列表 ──
  final items = <DramaCard>[].obs;

  /// 服务端回显的分页信息。
  final total = 0.obs;
  final page = 1.obs;
  final pageSize = 20.obs;

  /// 首屏 / 切换筛选时的整页骨架（`initial_loading` / `filter_changed`）。
  final firstLoading = true.obs;

  /// 翻页请求进行中（同一时刻只允许一个）。
  final loadingMore = false.obs;

  /// 下拉刷新进行中（保留当前筛选条件与列表）。
  final refreshing = false.obs;

  /// 首屏 / 筛选后的整页错误（`error`：首屏失败展示整页错误态）。
  final error = RxnString();

  /// 翻页失败：**保留已加载内容**，只在底部给重试（`error` 的另一半）。
  final loadMoreError = RxnString();

  /// 是否有生效中的筛选条件（决定「清除筛选」可用态与空态文案）。
  bool get hasActiveFilter =>
      selectedCategoryId.value != null || sort.value != DramaSort.defaultSort;

  /// `no_more`：已加载条数已达服务端 total。
  ///
  /// 用 `items.length` 而不是 `page * pageSize` —— 服务端会**夹取** `page`，
  /// 夹取后两者的关系不再可靠（规格 acceptance：「以服务端回显值为准」）。
  bool get hasMore => items.length < total.value;
}
