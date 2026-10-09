import 'package:dio/dio.dart';
import 'package:retrofit/retrofit.dart';

import 'api_envelope.dart';
import 'models/play_models.dart';

part 'play_api.g.dart';

/// c05-play：App 直接调用的 JSON 接口（播放凭证 + 观看历史）。
///
/// 后端已实现并注册（S1-3，2026-10-05）。
///
/// ⚠️ **播放列表与密钥不在这里，这是有意的**：
/// - `GET /play/playlist/:episodeId` 返回**裸 m3u8**（`StreamableFile`）
/// - `GET /play/key/:episodeId` 返回 **16 字节裸二进制**
/// 两者都由**播放器自己**带着 `EpisodeCredential.playUrl` 里的 query token 去取
/// （`video_player` → ExoPlayer/AVPlayer 内部完成）。App **不解析 m3u8、不代取密钥**，
/// 所以它们不该被包成 Retrofit 方法 —— 包了反而会把它当 JSON 去解，立刻失败。
@RestApi()
abstract class PlayApi {
  factory PlayApi(Dio dio, {String baseUrl}) = _PlayApi;

  /// 取播放凭证（**付费闸门**）。`@OptionalAuth` —— 未登录也能看免费集。
  ///
  /// ⚠️ **付费墙返回 `code:0`**，不是错误码：拿到 `canPlay:false` + `paywall{}` 时
  /// 要渲染**付费墙提醒卡**（`core/widgets/paywall/paywall_notice.dart`），**绝不弹错误 toast**。
  /// ⚠️ 未登录时 `paywall.coinBalance` 为 `0`。
  ///
  /// ⚠️ **点赞态 / 收藏态不在本响应里**（`EpisodeCredential` 没有这两个字段，服务端
  /// `PlayCredentialVo` 也没有）。它们的**初值只能来自 c03 剧详情的
  /// `episodes[].isLiked` 与 `DramaDetail.favoriteCount`** —— 别来这里找。
  /// （原注释写「`isFavorite` 之类字段同理」，那个字段从来不存在。）
  @GET('/api/user/play/episodes/{id}')
  Future<ApiEnvelope<EpisodeCredential>> episodeCredential(@Path('id') int id);

  /// 上报观看进度（**需登录**）。
  ///
  /// ⚠️ 服务端对同一 `(userId, dramaId)` 有 **3 秒节流**：窗口内重复上报被静默丢弃
  /// （仍返回 `code:0`）——「每剧一条」正是靠它实现的。
  @POST('/api/user/play/history')
  Future<ApiEnvelope<OkResult>> reportProgress(
    @Body() ReportProgressRequest body,
  );

  /// 观看历史（**需登录**），**游标分页**。
  ///
  /// 每剧一条，按更新时间倒序；`nextCursor` 为 `null` 表示到底。
  @GET('/api/user/play/history')
  Future<ApiEnvelope<CursorData<PlayHistoryItem>>> history({
    @Query('cursor') String? cursor,
    @Query('limit') int? limit,
  });

  /// 删除单条（**幂等**：记录不存在也返回成功）。
  @DELETE('/api/user/play/history/{dramaId}')
  Future<ApiEnvelope<OkResult>> deleteHistory(@Path('dramaId') int dramaId);

  /// 清空当前用户全部观看历史（**幂等**）。
  @DELETE('/api/user/play/history')
  Future<ApiEnvelope<OkResult>> clearHistory();
}
