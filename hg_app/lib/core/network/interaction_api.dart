import 'package:dio/dio.dart';
import 'package:retrofit/retrofit.dart';

import 'api_envelope.dart';
import 'models/common_models.dart' show CursorData, OkResult;
import 'models/content_models.dart' show DramaCard, PagedData;
import 'models/interaction_models.dart';

part 'interaction_api.g.dart';

/// c06-interaction：收藏 / 点赞 / 评论 / 举报（**12 个接口，全部需登录**）。
///
/// 后端已实现并注册（S3-1，2026-10-06）。
///
/// ⚠️ **三维度别记混**（`schema.prisma` 文件头点名的约定）：
/// - **收藏是「剧」维度** → [favorite] 传 `dramaId`
/// - **点赞与评论是「集」维度** → [like] / [createComment] 传 `episodeId`
///
/// ⚠️ **写接口返回变更后的最新计数**，客户端直接用它更新 UI，不要再拉一次列表。
/// ⚠️ 唯一例外：**发评论只回 `{id,content,createdAt}`，不含评论数**
/// （见 [createComment] 的说明）—— 别照抄收藏/点赞的写法。
@RestApi()
abstract class InteractionApi {
  factory InteractionApi(Dio dio, {String baseUrl}) = _InteractionApi;

  // ───────────────────────── 收藏（剧维度）─────────────────────────

  /// 收藏一部剧。返回 `{favorited, favoriteCount}`（**变更后**）。
  ///
  /// ⚠️ 重复收藏是**幂等**的：连点不会把计数加两次，响应始终是当前状态。
  @POST('/api/user/interaction/favorites')
  Future<ApiEnvelope<FavoriteState>> favorite(@Body() Map<String, dynamic> body);

  /// 取消收藏。返回 `{favorited, favoriteCount}`（**变更后**）。
  ///
  /// ⚠️ 幂等：没收藏过也不会报错，计数**不会减成负数**。
  @DELETE('/api/user/interaction/favorites/{dramaId}')
  Future<ApiEnvelope<FavoriteState>> unfavorite(@Path('dramaId') int dramaId);

  /// 我的收藏（**页码分页**）。
  ///
  /// ⚠️ 元素字段与 **c03 的 `DramaCard` 完全一致**（服务端刻意对齐，
  /// `interaction_favorites.yaml:48` 也写了「结构同剧卡片」），
  /// 所以 App 能直接复用剧卡片组件 —— 这里就是复用 `DramaCard` 模型。
  /// `cover` 同样是**带签名的绝对 URL**。
  @GET('/api/user/interaction/favorites')
  Future<ApiEnvelope<PagedData<DramaCard>>> favorites({
    @Query('page') int? page,
    @Query('pageSize') int? pageSize,
  });

  /// 某部剧是否已收藏（只问状态，不返回计数）。
  ///
  /// ⚠️ 剧详情页那个**三态** `isFavorite` 来自 **c03 详情**（未登录是 `null`），
  /// 不要用这个接口去补 —— 它**需登录**，匿名调会 20003。
  @GET('/api/user/interaction/favorites/{dramaId}')
  Future<ApiEnvelope<FavoriteCheck>> favoriteCheck(@Path('dramaId') int dramaId);

  // ───────────────────────── 点赞（集维度）─────────────────────────

  /// 点赞一集。返回 `{liked, likeCount}`（**变更后**）。幂等。
  @POST('/api/user/interaction/likes')
  Future<ApiEnvelope<LikeState>> like(@Body() Map<String, dynamic> body);

  /// 取消点赞。返回 `{liked, likeCount}`（**变更后**）。幂等。
  @DELETE('/api/user/interaction/likes/{episodeId}')
  Future<ApiEnvelope<LikeState>> unlike(@Path('episodeId') int episodeId);

  // ───────────────────────── 评论（集维度）─────────────────────────

  /// 评论列表（**游标分页**，`{list,nextCursor,hasMore}`）。
  ///
  /// ⚠️ **三层可见性**：服务端会依次校验「评论 → 集 → 剧」，
  /// 任一不可见就不返回（被隐藏/删除的评论、下架剧的评论都拿不到，
  /// 且下架内容整体返回 `20907` 而不是空列表）。
  /// ⚠️ 游标是**不透明串**，原样回传，不要解析。
  @GET('/api/user/interaction/comments')
  Future<ApiEnvelope<CursorData<CommentItem>>> comments({
    @Query('episodeId') required int episodeId,
    @Query('cursor') String? cursor,
    @Query('limit') int? limit,
  });

  /// 发表评论。
  ///
  /// ⚠️ 响应**只回 `{id, content, createdAt}`** —— **不含新的评论数**
  /// （契约明文）。所以发成功后页面上的评论数要么本地 +1、要么重拉列表；
  /// **不要从响应里找 `commentCount`**（它不存在）。
  /// ⚠️ 服务端过滤：空 → `20905`；超长 → `20906`（上限 = `min(配置, 1000)`）；
  /// 命中 BLOCK 词 → `20901` 且**不落库**；命中 REPLACE 词 → 内容里的词被替换成 `*` 后正常发布
  /// （所以**服务端返回的 `content` 可能与你提交的不一样**，界面要用返回值）。
  /// ⚠️ `parentId` 本期**不落库**（MVP 只做一级评论），所以本 API **没有**这个参数。
  @POST('/api/user/interaction/comments')
  Future<ApiEnvelope<CommentCreated>> createComment(
    @Body() CreateCommentRequest body,
  );

  /// 删除自己的评论（**只能删自己的**，别人的 → `20902`）。返回 `{ok:true}`。
  @DELETE('/api/user/interaction/comments/{id}')
  Future<ApiEnvelope<OkResult>> deleteComment(@Path('id') int id);

  /// 点赞评论。返回 `{liked, likeCount}`（**变更后**）。幂等。
  @POST('/api/user/interaction/comments/{id}/like')
  Future<ApiEnvelope<LikeState>> likeComment(@Path('id') int id);

  /// 取消点赞评论。返回 `{liked, likeCount}`（**变更后**）。幂等。
  @DELETE('/api/user/interaction/comments/{id}/like')
  Future<ApiEnvelope<LikeState>> unlikeComment(@Path('id') int id);

  // ───────────────────────── 举报 ─────────────────────────

  /// 举报（`targetType` + `targetId` + `reason`）。
  ///
  /// ⚠️ **重复举报同一目标 → `20903`**（服务端靠 `@@unique([reporterId,targetType,targetId])`），
  /// 所以界面要把 `20903` 当成「你已经举报过了」的**正常提示**，不是错误弹窗。
  /// ⚠️ 举报不存在的目标 → `20907`（评论不存在是 `20902`）。
  /// ⚠️ `reason` 是**自由文本**（见 [CreateReportRequest.reason]），
  /// 取值用 [reportReasonOptions]。
  @POST('/api/user/interaction/reports')
  Future<ApiEnvelope<OkResult>> report(@Body() CreateReportRequest body);
}
