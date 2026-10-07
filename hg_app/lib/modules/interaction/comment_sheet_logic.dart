import 'dart:async';

import 'package:get/get.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/interaction_api.dart';
import '../../core/network/models/auth_models.dart';
import '../../core/network/models/interaction_models.dart';
import '../../core/session/session_controller.dart';
import 'comment_sheet_state.dart';

/// 发评论的结果（视图按它决定提示文案与是否清空输入）。
enum CommentSendOutcome {
  success,

  /// 内容为空（本地就拦下，不请求）。
  empty,

  /// 命中 BLOCK 级敏感词（`20901`）→ **保留输入**。
  blocked,

  /// 超长（`20906`）→ **保留输入**。
  tooLong,

  /// 评论功能被后台关闭（`20908`）→ 隐藏输入区。
  closed,

  /// 该集不可见/不可评论（`20907`）→ 禁用输入区。
  invisible,

  /// 未登录 → 走登录流程。
  needLogin,

  /// 在途（连点）→ 忽略。
  busy,

  failed,
}

/// 点赞评论的结果。
enum CommentLikeOutcome { liked, unliked, needLogin, failed }

/// 删除评论的结果。
enum CommentDeleteOutcome { deleted, notMine, needLogin, failed }

/// 评论面板逻辑 —— 对应 `specs/interaction_comment_sheet.yaml`，接真实 c06。
///
/// ## 规格硬线
/// 1. **集维度**：面板跟随 `episodeId`，[changeEpisode] 必须**整体重置**列表；
/// 2. **游标分页**：`nextCursor` 原样回传；`hasMore == false` 时不再请求；
/// 3. **MVP 只做一级评论**：不发 `parentId`、不渲染回复入口；
/// 4. ⚠️ **发评论的响应只有 `{id,content,createdAt}`**（**不含评论数**）——
///    所以绝不去响应里找 `commentCount`；计数只在上游给过值时本地 +1；
/// 5. ⚠️ **命中 REPLACE 词时服务端已把词替换成 `*`** → 列表里插入的是
///    **服务端返回的 `content`**，不是用户输入的原文（本地绝不二次替换）；
/// 6. **只给自己的评论显示删除入口**（用 `CommentItem.userId` 与当前用户 id 比对）；
/// 7. 点赞：本地即时反馈 + 接口返回后**以服务端计数为准** + 失败回滚；
/// 8. 需登录：未登录**不请求**（浏览也不行，接口需登录）→ 提示先登录。
class CommentSheetLogic extends GetxController {
  CommentSheetLogic({
    InteractionApi? api,
    required this.episodeId,
    this.episodeNo,
    int? initialCommentCount,
    bool Function()? isLoggedIn,
    UserBrief? Function()? currentUser,
    this.onCommentPosted,
  }) : _api = api,
       _isLoggedIn = isLoggedIn ?? _defaultIsLoggedIn,
       _currentUser = currentUser ?? _defaultCurrentUser {
    state.totalCount.value = initialCommentCount;
  }

  /// 发评论**成功**时回调一次。
  ///
  /// 用途：面板内的 `totalCount` 会自己 +1，但**面板外**（播放页 rail 上的评论数）
  /// 读的是剧集详情里的 `commentCount` —— 只有调用方知道该不该重拉，所以给它一个信号。
  final void Function()? onCommentPosted;

  final InteractionApi? _api;
  final bool Function() _isLoggedIn;
  final UserBrief? Function() _currentUser;

  /// 当前集（评论是集维度）。
  int episodeId;

  /// 当前集号（面板头部「第 N 集」用；上游给了才展示）。
  int? episodeNo;

  final CommentSheetState state = CommentSheetState();

  /// 一页多少条（服务端默认 20、上限由服务端夹取）。
  static const int pageSize = 20;

  /// 请求序号：只允许最新一次「第一页」请求写回（防迟到响应把新集数据冲掉）。
  int _seq = 0;

  /// 保留的输入内容 —— `20901`/`20906` 失败时**不清空**，让用户改。
  final draft = '' .obs;

  @override
  void onInit() {
    super.onInit();
    if (!_isLoggedIn()) {
      state.guest.value = true;
      state.loading.value = false;
      return;
    }
    unawaited(loadFirst());
  }

  /// 当前登录用户 id（判「是否我的评论」）。
  int? get currentUserId => _currentUser()?.id;

  /// 这条评论是不是我发的 —— 只有我的才显示删除入口。
  bool isMine(CommentItem item) {
    final me = currentUserId;
    return me != null && item.userId != null && item.userId == me;
  }

  /// 加载第一页（游标重置）。
  Future<void> loadFirst() async {
    final api = _api;
    final seq = ++_seq;
    if (!_isLoggedIn()) {
      state.guest.value = true;
      state.loading.value = false;
      return;
    }
    if (api == null) {
      state.loading.value = false;
      state.error.value = '互动服务未就绪';
      return;
    }
    state.loading.value = true;
    state.error.value = null;
    state.loadMoreError.value = null;
    try {
      final data = (await api.comments(episodeId: episodeId, limit: pageSize)).unwrap();
      if (seq != _seq) return;
      state.items.assignAll(data.list);
      state.nextCursor.value = data.nextCursor;
      state.hasMore.value = data.hasMore;
      state.guest.value = false;
      state.closed.value = false;
      state.invisible.value = false;
    } on BizException catch (e) {
      if (seq != _seq) return;
      if (_handleBlockingCode(e)) return;
    } on HttpFailure catch (e) {
      if (seq != _seq) return;
      state.error.value = e.isThrottled ? ErrorCode.messageFor(ErrorCode.throttled) : e.message;
    } catch (e) {
      if (seq != _seq) return;
      state.error.value = describeError(e);
    } finally {
      if (seq == _seq) state.loading.value = false;
    }
  }

  /// 上滑加载更多（带 `nextCursor`；`hasMore == false` 时**直接返回**）。
  Future<void> loadMore() async {
    final api = _api;
    final cursor = state.nextCursor.value;
    if (api == null || !state.hasMore.value || cursor == null) return;
    if (state.loadingMore.value || state.loading.value) return;

    state.loadingMore.value = true;
    state.loadMoreError.value = null;
    try {
      final data = (await api.comments(
        episodeId: episodeId,
        cursor: cursor, // 原样回传，不解析
        limit: pageSize,
      )).unwrap();
      final existing = state.items.map((c) => c.id).toSet();
      state.items.addAll(data.list.where((c) => !existing.contains(c.id)));
      state.nextCursor.value = data.nextCursor;
      state.hasMore.value = data.hasMore;
    } on BizException catch (e) {
      if (_handleBlockingCode(e)) return;
      state.loadMoreError.value = e.message;
    } on HttpFailure catch (e) {
      state.loadMoreError.value = e.isThrottled
          ? ErrorCode.messageFor(ErrorCode.throttled)
          : e.message;
    } catch (e) {
      state.loadMoreError.value = describeError(e);
    } finally {
      state.loadingMore.value = false;
    }
  }

  /// 切换集（播放器换集）：**整体重置**，不留上一集的评论。
  Future<void> changeEpisode(int newEpisodeId, {int? newEpisodeNo, int? commentCount}) async {
    if (newEpisodeId == episodeId) return;
    episodeId = newEpisodeId;
    episodeNo = newEpisodeNo;
    state.items.clear();
    state.nextCursor.value = null;
    state.hasMore.value = false;
    state.error.value = null;
    state.loadMoreError.value = null;
    state.closed.value = false;
    state.invisible.value = false;
    state.composerError.value = null;
    state.totalCount.value = commentCount;
    await loadFirst();
  }

  /// 发送评论。
  Future<CommentSendOutcome> send(String raw) async {
    if (state.posting.value) return CommentSendOutcome.busy; // 连点防线在 logic
    final content = raw.trim();
    if (content.isEmpty) return CommentSendOutcome.empty;
    if (state.closed.value) return CommentSendOutcome.closed;
    if (state.invisible.value) return CommentSendOutcome.invisible;
    if (!_isLoggedIn()) return CommentSendOutcome.needLogin;

    final api = _api;
    if (api == null) {
      state.composerError.value = '互动服务未就绪';
      return CommentSendOutcome.failed;
    }
    state.posting.value = true;
    state.composerError.value = null;
    try {
      final created = (await api.createComment(
        CreateCommentRequest(episodeId: episodeId, content: content),
      )).unwrap();
      final me = _currentUser();
      // ⚠️ 用**服务端返回的 content**（REPLACE 词已被替换成 `*`），不用本地原文。
      // ⚠️ 响应**没有** commentCount → 只在总数已知时本地 +1，否则保持未知。
      state.items.insert(
        0,
        CommentItem(
          id: created.id,
          content: created.content,
          userId: me?.id,
          nickname: me?.nickname,
          avatar: me?.avatar,
          likeCount: 0,
          isLiked: false,
          createdAt: created.createdAt ?? DateTime.now(),
        ),
      );
      final total = state.totalCount.value;
      if (total != null) state.totalCount.value = total + 1;
      // 面板内的计数已经 +1；再通知调用方一次，好让**面板外**的评论数也跟上
      // （播放页 rail 上读的是剧集详情里的 `commentCount`）。
      onCommentPosted?.call();
      draft.value = '';
      return CommentSendOutcome.success;
    } on BizException catch (e) {
      switch (e.code) {
        case ErrorCode.commentBlocked:
          state.composerError.value = e.message;
          return CommentSendOutcome.blocked;
        case ErrorCode.commentTooLong:
          state.composerError.value = e.message;
          return CommentSendOutcome.tooLong;
        case ErrorCode.commentClosed:
          state.closed.value = true;
          state.composerError.value = e.message;
          return CommentSendOutcome.closed;
        case ErrorCode.contentInvisible:
          state.invisible.value = true;
          state.composerError.value = e.message;
          return CommentSendOutcome.invisible;
        case ErrorCode.unauthorized:
        case ErrorCode.accountDisabled:
          state.guest.value = true;
          return CommentSendOutcome.needLogin;
        default:
          state.composerError.value = e.message;
          return CommentSendOutcome.failed;
      }
    } on HttpFailure catch (e) {
      state.composerError.value = e.isThrottled
          ? ErrorCode.messageFor(ErrorCode.throttled)
          : e.message;
      return CommentSendOutcome.failed;
    } catch (e) {
      state.composerError.value = describeError(e);
      return CommentSendOutcome.failed;
    } finally {
      state.posting.value = false;
    }
  }

  /// 点赞 / 取消点赞（本地即时反馈 → 服务端计数为准 → 失败回滚）。
  Future<CommentLikeOutcome> toggleLike(CommentItem item) async {
    final api = _api;
    if (api == null) return CommentLikeOutcome.failed;
    if (!_isLoggedIn()) return CommentLikeOutcome.needLogin;
    if (state.likingIds.contains(item.id)) return CommentLikeOutcome.failed;

    final index = state.items.indexWhere((c) => c.id == item.id);
    if (index < 0) return CommentLikeOutcome.failed;
    final before = state.items[index];
    final willLike = !before.isLiked;

    state.likingIds.add(item.id);
    // 本地即时反馈（乐观）
    state.items[index] = _copyWith(
      before,
      isLiked: willLike,
      likeCount: (before.likeCount + (willLike ? 1 : -1)).clamp(0, 1 << 31),
    );
    try {
      final result = willLike
          ? (await api.likeComment(before.id)).unwrap()
          : (await api.unlikeComment(before.id)).unwrap();
      final at = state.items.indexWhere((c) => c.id == before.id);
      if (at >= 0) {
        // ⚠️ 以服务端计数为准（本地那次只是即时反馈）
        state.items[at] = _copyWith(
          state.items[at],
          isLiked: result.liked,
          likeCount: result.likeCount,
        );
      }
      return result.liked ? CommentLikeOutcome.liked : CommentLikeOutcome.unliked;
    } on BizException catch (e) {
      _rollback(before);
      if (e.code == ErrorCode.unauthorized || e.code == ErrorCode.accountDisabled) {
        return CommentLikeOutcome.needLogin;
      }
      _toast('操作失败', e.message);
      return CommentLikeOutcome.failed;
    } catch (e) {
      _rollback(before);
      _toast('操作失败', describeError(e));
      return CommentLikeOutcome.failed;
    } finally {
      state.likingIds.remove(item.id);
    }
  }

  /// 删除自己的评论（软删、幂等）。
  Future<CommentDeleteOutcome> deleteComment(CommentItem item) async {
    final api = _api;
    if (api == null) return CommentDeleteOutcome.failed;
    if (!_isLoggedIn()) return CommentDeleteOutcome.needLogin;
    if (state.deletingIds.contains(item.id)) return CommentDeleteOutcome.failed;

    state.deletingIds.add(item.id);
    try {
      await api.deleteComment(item.id);
      state.items.removeWhere((c) => c.id == item.id);
      final total = state.totalCount.value;
      if (total != null && total > 0) state.totalCount.value = total - 1;
      return CommentDeleteOutcome.deleted;
    } on BizException catch (e) {
      if (e.code == ErrorCode.unauthorized || e.code == ErrorCode.accountDisabled) {
        return CommentDeleteOutcome.needLogin;
      }
      // 20902：不是本人或已不存在 —— 列表**保持不变**（规格 acceptance）
      if (e.code == ErrorCode.commentNotOwned) return CommentDeleteOutcome.notMine;
      _toast('删除失败', e.message);
      return CommentDeleteOutcome.failed;
    } catch (e) {
      _toast('删除失败', describeError(e));
      return CommentDeleteOutcome.failed;
    } finally {
      state.deletingIds.remove(item.id);
    }
  }

  /// 未登录 → 去登录（`redirect` 回播放页）；回来后加载。
  Future<void> goLogin(String redirectPath) async {
    await Get.toNamed('/login', arguments: {'redirect': redirectPath});
    if (_isLoggedIn()) {
      state.guest.value = false;
      await loadFirst();
    }
  }

  /// `20907`/`20908` 这类「整块不可用」的码：切换状态并**不再重试**。
  bool _handleBlockingCode(BizException e) {
    switch (e.code) {
      case ErrorCode.contentInvisible:
        state.invisible.value = true;
        return true;
      case ErrorCode.commentClosed:
        state.closed.value = true;
        return true;
      case ErrorCode.unauthorized:
      case ErrorCode.accountDisabled:
        state.guest.value = true;
        return true;
      default:
        state.error.value = e.message;
        return true;
    }
  }

  /// 轻提示。
  ///
  /// ⚠️ 提示是 **UI 副作用**：没有挂载 UI（纯逻辑单测、或页面已卸载）时直接跳过 ——
  ///    否则 GetX 的 snackbar 队列会抛出**异步未捕获异常**，把业务结果本身也带崩。
  void _toast(String title, String message) {
    if (Get.context == null) return;
    Get.snackbar(title, message);
  }

  void _rollback(CommentItem before) {
    final at = state.items.indexWhere((c) => c.id == before.id);
    if (at >= 0) state.items[at] = before;
  }

  static CommentItem _copyWith(
    CommentItem item, {
    bool? isLiked,
    int? likeCount,
  }) => CommentItem(
    id: item.id,
    content: item.content,
    userId: item.userId,
    nickname: item.nickname,
    avatar: item.avatar,
    likeCount: likeCount ?? item.likeCount,
    isLiked: isLiked ?? item.isLiked,
    createdAt: item.createdAt,
  );

  static bool _defaultIsLoggedIn() {
    if (Get.isRegistered<SessionController>()) {
      return Get.find<SessionController>().isLoggedIn;
    }
    return false;
  }

  static UserBrief? _defaultCurrentUser() {
    if (Get.isRegistered<SessionController>()) {
      return Get.find<SessionController>().user;
    }
    return null;
  }
}
