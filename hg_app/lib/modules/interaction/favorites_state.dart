import 'package:get/get.dart';

import '../../core/network/models/content_models.dart';

/// 「我的收藏」状态 —— 对应 `specs/interaction_favorites.yaml` 的 `states`。
///
/// ⚠️ 收藏是**剧维度**：每一项都是一部剧（`DramaCard`），不存在「收藏某一集」。
///
/// 关键区分（与观看历史同款）：
/// - [error]：**一条都没加载出来**的整块错误态；
/// - [loadMoreError]：翻页失败 —— **保留已加载内容**，只在底部提示。
class FavoritesState {
  /// 首屏骨架（**不展示上一账号的残留数据** → 每次 `loadFirst` 重置列表）。
  final loading = true.obs;

  /// 下拉刷新中（保留旧内容）。
  final refreshing = false.obs;

  /// 正在翻页（同一时刻只允许一个翻页请求）。
  final loadingMore = false.obs;

  /// 已加载的收藏剧。
  final items = <DramaCard>[].obs;

  /// 收藏总数（来自响应的 `total`）—— 不是剧的 `favoriteCount`
  /// （那是**整部剧**的收藏数，见 `FavoriteState.favoriteCount`）。
  final total = 0.obs;

  /// 已加载到第几页（页码型分页）。
  final page = 1.obs;

  /// 是否还有下一页（`已加载条数 < total`）。
  final hasMore = false.obs;

  /// 整块错误（首屏失败）。
  final error = RxnString();

  /// 翻页失败（保留已加载内容 + 底部提示）。
  final loadMoreError = RxnString();

  /// 未登录：**不请求收藏接口**，先走登录（规格 `guest` 态）。
  final guest = false.obs;

  /// 正在取消收藏的行（`cancel_submitting`：该行处理中且禁止重复点击）。
  final removingIds = <int>{}.obs;

  bool get isEmpty => items.isEmpty;

  /// 是否展示「没有更多了」：列表非空 + 没有下一页 + 没有错误。
  bool get showNoMore =>
      items.isNotEmpty && !hasMore.value && loadMoreError.value == null;

  /// 空态是否成立（**注意**：骨架期不算空态，否则会闪一下空态）。
  bool get showEmpty =>
      !loading.value && error.value == null && !guest.value && items.isEmpty;
}
