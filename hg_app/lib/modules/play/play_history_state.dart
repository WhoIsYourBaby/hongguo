import 'package:get/get.dart';

import '../../core/network/models/play_models.dart';

/// 观看历史状态 —— 对应 `specs/play_watch_history.yaml` 的 `states`。
///
/// 关键区分（容易写错）：
/// - `error`：**一条都没加载出来**的整块错误态；
/// - `loadMoreError`：翻页失败 —— **保留已加载内容**，只在底部提示。
class PlayHistoryState {
  /// 首屏骨架（**不展示上一账号的残留数据**）。
  final loading = true.obs;

  /// 下拉刷新中（保留旧内容）。
  final refreshing = false.obs;

  /// 正在翻页（同一时刻只允许一个翻页请求）。
  final loadingMore = false.obs;

  /// 已加载的历史条目（每剧一条）。
  final items = <PlayHistoryItem>[].obs;

  /// 下一页游标 —— **服务端返回的原样回传，客户端不构造、不解析**。
  final nextCursor = RxnString();

  /// 是否还有下一页。`false` 时**不再发起翻页请求**。
  final hasMore = false.obs;

  /// 整块错误（首屏失败）。
  final error = RxnString();

  /// 翻页失败（保留已加载内容 + 底部提示）。
  final loadMoreError = RxnString();

  /// 未登录：**不请求历史接口**，先走登录。
  final guest = false.obs;

  /// 正在删除的条目（`deleting_one`：该条进入处理中）。
  final deletingDramaIds = <int>{}.obs;

  /// 正在清空（`clearing`）。
  final clearing = false.obs;

  bool get isEmpty => items.isEmpty;

  /// 是否展示「没有更多了」：列表非空 + 没有下一页 + 没有错误。
  bool get showNoMore =>
      items.isNotEmpty && !hasMore.value && loadMoreError.value == null;
}
