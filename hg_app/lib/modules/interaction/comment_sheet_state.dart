import 'package:get/get.dart';

import '../../core/network/models/interaction_models.dart';

/// 评论面板状态 —— 对应 `specs/interaction_comment_sheet.yaml` 的 `states`。
///
/// ⚠️ 评论是**集维度**：面板换集时必须整体重置（[CommentSheetState] 由 logic
/// 在 `changeEpisode` 里清空，绝不能把上一集的评论留在列表里）。
class CommentSheetState {
  /// 首屏骨架。
  final loading = true.obs;

  /// 正在翻页（同一时刻只允许一个翻页请求）。
  final loadingMore = false.obs;

  /// 已加载评论（服务端已按 `createdAt DESC, id DESC` 排好，只含 `NORMAL`）。
  final items = <CommentItem>[].obs;

  /// 下一页游标 —— **服务端返回的原样回传，客户端不构造、不解析**。
  final nextCursor = RxnString();

  /// 是否还有下一页；`false` 时不再请求。
  final hasMore = false.obs;

  /// 整块错误（首屏失败，可重试）。
  final error = RxnString();

  /// 翻页失败（**保留已加载评论**，只在底部提示）。
  final loadMoreError = RxnString();

  /// 未登录（浏览/发布都需登录 → 规格 `guest` 态，不做静默失败）。
  final guest = false.obs;

  /// 评论功能被后台关闭（`20908`）→ 隐藏输入区并说明。
  final closed = false.obs;

  /// 该集当前不可见/不可评论（`20907`）→ 禁用输入区。
  final invisible = false.obs;

  /// 评论总数（**仅当上游给了才非 null**）。
  ///
  /// ⚠️ 发评论的响应**不含评论数**（契约明文），所以这里只能在上游给过值时
  /// 本地 +1 —— 上游没给就保持 `null`，**绝不凭空编一个数字**。
  final totalCount = RxnInt();

  /// 发送中（防重复发布）。
  final posting = false.obs;

  /// 输入区下方的错误提示（`20901`/`20906` 等；**保留输入**让用户改）。
  final composerError = RxnString();

  /// 正在点赞/取消点赞的评论 id（防连点）。
  final likingIds = <int>{}.obs;

  /// 正在删除的评论 id。
  final deletingIds = <int>{}.obs;

  bool get isEmpty => items.isEmpty;

  /// 空态：加载完 + 没有错误 + 列表空（`hasMore` 为 false 时才算「真的没有」）。
  bool get showEmpty =>
      !loading.value && error.value == null && !guest.value && items.isEmpty;

  /// 是否展示「没有更多评论」。
  bool get showNoMore =>
      items.isNotEmpty && !hasMore.value && loadMoreError.value == null;

  /// 输入区是否可用（关闭/不可见时禁用）。
  bool get composerEnabled => !closed.value && !invisible.value && !guest.value;
}
