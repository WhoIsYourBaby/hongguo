// B4-1 互动页 widget 测试共用的假实现与夹具。
//
// ⚠️ 文件名**不带 `_test`** —— 它不是用例，只被 `*_test.dart` import。
// ⚠️ 测试替身只能放在 `test/` 下：`lib/modules/interaction/` 里不允许出现任何
//    测试替身（验收要求 `grep -rniE "mock" lib/modules/interaction/` 为空）。
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/interaction_api.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/core/network/models/interaction_models.dart';

import '../fake_content_api.dart' show ok;

/// ────────────────────────── 夹具 ──────────────────────────

/// 一条评论（默认是**别人**发的：`userId` 与「我」不同）。
CommentItem commentFixture({
  int id = 1,
  String content = '这一集真好看',
  int? userId = 99,
  String? nickname = '苏晚',
  String? avatar,
  int likeCount = 3,
  bool isLiked = false,
  DateTime? createdAt,
}) => CommentItem(
  id: id,
  content: content,
  userId: userId,
  nickname: nickname,
  avatar: avatar,
  likeCount: likeCount,
  isLiked: isLiked,
  createdAt: createdAt ?? DateTime.now().subtract(const Duration(hours: 2)),
);

/// 页码分页夹具（收藏列表）。
PagedData<DramaCard> favoritesPage(
  List<DramaCard> list, {
  int? total,
  int page = 1,
  int pageSize = 20,
}) => PagedData<DramaCard>(
  list: list,
  total: total ?? list.length,
  page: page,
  pageSize: pageSize,
);

/// ────────────────────────── 假 API ──────────────────────────

/// 互动接口的假实现：每个方法一个回调，另有调用记录（顺序即调用顺序）。
///
/// ⚠️ 所有回调都返回 `ApiEnvelope`，所以失败路径用 `Future.error(BizException(...))`
/// 或 `Future.value(ApiEnvelope(code: 20903, ...))` 都能表达（后者会被 `unwrap()` 抛出来）。
class FakeInteractionApi implements InteractionApi {
  FakeInteractionApi({
    this.onFavorites,
    this.onFavorite,
    this.onUnfavorite,
    this.onFavoriteCheck,
    this.onLike,
    this.onUnlike,
    this.onComments,
    this.onCreateComment,
    this.onDeleteComment,
    this.onLikeComment,
    this.onUnlikeComment,
    this.onReport,
  });

  final Future<ApiEnvelope<PagedData<DramaCard>>> Function(int? page, int? pageSize)?
  onFavorites;
  final Future<ApiEnvelope<FavoriteState>> Function(int dramaId)? onFavorite;
  final Future<ApiEnvelope<FavoriteState>> Function(int dramaId)? onUnfavorite;
  final Future<ApiEnvelope<FavoriteCheck>> Function(int dramaId)? onFavoriteCheck;
  final Future<ApiEnvelope<LikeState>> Function(int episodeId)? onLike;
  final Future<ApiEnvelope<LikeState>> Function(int episodeId)? onUnlike;
  final Future<ApiEnvelope<CursorData<CommentItem>>> Function(
    int episodeId,
    String? cursor,
    int? limit,
  )?
  onComments;
  final Future<ApiEnvelope<CommentCreated>> Function(CreateCommentRequest body)?
  onCreateComment;
  final Future<ApiEnvelope<OkResult>> Function(int id)? onDeleteComment;
  final Future<ApiEnvelope<LikeState>> Function(int id)? onLikeComment;
  final Future<ApiEnvelope<LikeState>> Function(int id)? onUnlikeComment;
  final Future<ApiEnvelope<OkResult>> Function(CreateReportRequest body)? onReport;

  // ── 调用记录 ──
  final favoritesCalls = <String>[];
  final favoriteCalls = <int>[];
  final unfavoriteCalls = <int>[];
  final likeCalls = <int>[];
  final unlikeCalls = <int>[];
  final commentCalls = <String>[]; // "episodeId|cursor|limit"
  final createCommentCalls = <CreateCommentRequest>[];
  final deleteCommentCalls = <int>[];
  final likeCommentCalls = <int>[];
  final unlikeCommentCalls = <int>[];
  final reportCalls = <CreateReportRequest>[];

  @override
  Future<ApiEnvelope<PagedData<DramaCard>>> favorites({
    int? page,
    int? pageSize,
  }) {
    favoritesCalls.add('$page|$pageSize');
    return onFavorites?.call(page, pageSize) ??
        Future.value(ok(favoritesPage(const [])));
  }

  @override
  Future<ApiEnvelope<FavoriteState>> favorite(Map<String, dynamic> body) {
    final dramaId = (body['dramaId'] as num?)?.toInt() ?? 0;
    favoriteCalls.add(dramaId);
    return onFavorite?.call(dramaId) ??
        Future.value(
          ok(const FavoriteState(favorited: true, favoriteCount: 1)),
        );
  }

  @override
  Future<ApiEnvelope<FavoriteState>> unfavorite(int dramaId) {
    unfavoriteCalls.add(dramaId);
    return onUnfavorite?.call(dramaId) ??
        Future.value(
          ok(const FavoriteState(favorited: false, favoriteCount: 0)),
        );
  }

  @override
  Future<ApiEnvelope<FavoriteCheck>> favoriteCheck(int dramaId) {
    return onFavoriteCheck?.call(dramaId) ??
        Future.value(ok(const FavoriteCheck(favorited: false)));
  }

  @override
  Future<ApiEnvelope<LikeState>> like(Map<String, dynamic> body) {
    final episodeId = (body['episodeId'] as num?)?.toInt() ?? 0;
    likeCalls.add(episodeId);
    return onLike?.call(episodeId) ??
        Future.value(ok(const LikeState(liked: true, likeCount: 1)));
  }

  @override
  Future<ApiEnvelope<LikeState>> unlike(int episodeId) {
    unlikeCalls.add(episodeId);
    return onUnlike?.call(episodeId) ??
        Future.value(ok(const LikeState(liked: false, likeCount: 0)));
  }

  @override
  Future<ApiEnvelope<CursorData<CommentItem>>> comments({
    required int episodeId,
    String? cursor,
    int? limit,
  }) {
    commentCalls.add('$episodeId|$cursor|$limit');
    return onComments?.call(episodeId, cursor, limit) ??
        Future.value(
          ok(
            CursorData<CommentItem>(
              list: const [],
              nextCursor: null,
              hasMore: false,
            ),
          ),
        );
  }

  @override
  Future<ApiEnvelope<CommentCreated>> createComment(CreateCommentRequest body) {
    createCommentCalls.add(body);
    return onCreateComment?.call(body) ??
        Future.value(
          ok(CommentCreated(id: 1, content: body.content, createdAt: DateTime.now())),
        );
  }

  @override
  Future<ApiEnvelope<OkResult>> deleteComment(int id) {
    deleteCommentCalls.add(id);
    return onDeleteComment?.call(id) ?? Future.value(ok(const OkResult(ok: true)));
  }

  @override
  Future<ApiEnvelope<LikeState>> likeComment(int id) {
    likeCommentCalls.add(id);
    return onLikeComment?.call(id) ??
        Future.value(ok(const LikeState(liked: true, likeCount: 1)));
  }

  @override
  Future<ApiEnvelope<LikeState>> unlikeComment(int id) {
    unlikeCommentCalls.add(id);
    return onUnlikeComment?.call(id) ??
        Future.value(ok(const LikeState(liked: false, likeCount: 0)));
  }

  @override
  Future<ApiEnvelope<OkResult>> report(CreateReportRequest body) {
    reportCalls.add(body);
    return onReport?.call(body) ?? Future.value(ok(const OkResult(ok: true)));
  }
}
