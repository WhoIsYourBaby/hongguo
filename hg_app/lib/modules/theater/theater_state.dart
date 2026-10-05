import 'package:get/get.dart';

import '../../core/network/models/content_models.dart';

/// 剧场（剧库）页状态 —— 对应 `specs/content_drama_list.yaml`。
///
/// 分两块：**筛选条件**（分类 / 标签 / 排序）与**列表数据**（分页）。
/// `page` / `pageSize` / `total` 一律以**服务端回显**为准（`page` / `pageSize` 越界会被夹取）。
class TheaterState {
  // ── 筛选条件（分类 / 标签接口是公开的，未登录也能拿到）──
  final categories = <CategoryItem>[].obs;
  final tags = <TagItem>[].obs;

  /// 分类 / 标签首屏加载中（规格 `initial_loading`：筛选条禁用 + 骨架）。
  final filtersLoading = true.obs;

  /// 分类 / 标签加载失败：筛选条降级，但列表仍可用（不清空任何已选条件）。
  final filtersError = RxnString();

  /// null = 「全部」/「全部标签」；取消筛选时**不带该参数**（契约：不要传空串）。
  final selectedCategoryId = RxnInt();
  final selectedTagId = RxnInt();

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
      selectedCategoryId.value != null ||
      selectedTagId.value != null ||
      sort.value != DramaSort.defaultSort;

  /// `no_more`：已加载条数已达服务端 total。
  ///
  /// 用 `items.length` 而不是 `page * pageSize` —— 服务端会**夹取** `page`，
  /// 夹取后两者的关系不再可靠（规格 acceptance：「以服务端回显值为准」）。
  bool get hasMore => items.length < total.value;

  /// 分类 / 标签名（回显用；找不到时退回「全部」）。
  String get categoryLabel => selectedCategoryId.value == null
      ? '全部剧集'
      : categories
            .firstWhere(
              (c) => c.id == selectedCategoryId.value,
              orElse: () => const CategoryItem(id: 0, name: '全部剧集'),
            )
            .name;

  String get tagLabel => selectedTagId.value == null
      ? '全部标签'
      : tags
            .firstWhere(
              (t) => t.id == selectedTagId.value,
              orElse: () => const TagItem(id: 0, name: '全部标签'),
            )
            .name;

  String get sortLabel {
    switch (sort.value) {
      case DramaSort.hot:
        return '最热';
      case DramaSort.newest:
        return '最新';
      default:
        return '默认';
    }
  }
}
