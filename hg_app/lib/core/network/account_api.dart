import 'package:dio/dio.dart';
import 'package:retrofit/retrofit.dart';

import 'api_envelope.dart';
// `OkResult` 由 `feedback_models.dart` re-export（协议元素定义在 common_models）
import 'models/content_models.dart' show PagedData;
import 'models/feedback_models.dart';
import 'models/profile_models.dart';

part 'account_api.g.dart';

/// c02-account：个人资料 / 设备上报 / 意见反馈（**5 个接口，全部需登录**）。
///
/// 后端已实现并注册（S2-2，2026-10-06）。
///
/// 启动页用它做「静默校验登录态」：404 / 网络异常时**必须保留 token 并放行**，
/// 只有 `20003`/`20004` 才清 token（见 `SplashLogic` 与 `specs/app_splash.yaml`）。
@RestApi()
abstract class AccountApi {
  factory AccountApi(Dio dio, {String baseUrl}) = _AccountApi;

  /// 完整个人资料。
  ///
  /// ⚠️ **`isVip` 是服务端派生的**（`vipExpireAt > now`，与 c05 付费闸门**同源**）——
  /// **不要自己拿 `vipExpireAt` 再算一遍**，两边时钟/边界一旦不同就会
  /// 「资料页显示会员、播放时被拦」。
  ///
  /// ⚠️ `avatar` 本期**恒为 `null`**（头像不做，契约 §5.1）；界面用预设头像。
  /// ⚠️ `coinBalance` / `favoriteCount` / `historyCount` 是服务端**派生统计**
  /// （收藏是剧维度、历史是「看过的剧数」），不要用本地缓存去改它们。
  @GET('/api/user/account/profile')
  Future<ApiEnvelope<UserProfile>> profile();

  /// 修改昵称（**本期只支持改昵称**）。
  ///
  /// ⚠️ 长度 1–20 由**服务端**判：命中屏蔽词 → `20201`、长度非法 → `20202`
  /// （不是通用的 `10001`，所以别把这两个错当参数错误吞掉）。
  /// ⚠️ 请求体里出现 `avatar` → `20203`（在 DTO 里显式声明，否则会被
  /// `whitelist: true` 静默剥掉，变成一个「永远不生效也不报错」的功能）。
  /// 返回**变更后的完整资料**。
  @PUT('/api/user/account/profile')
  Future<ApiEnvelope<UserProfile>> updateProfile(@Body() UpdateProfileRequest body);

  /// 设备上报（**幂等**：`@@unique([userId, deviceId])`）。
  ///
  /// ⚠️ `deviceId` 必须是**首次生成后持久化的稳定标识**；
  /// 每次冷启动换新值等于每次插一行新设备。
  @POST('/api/user/account/devices')
  Future<ApiEnvelope<OkResult>> reportDevice(
    @Body() DeviceReportRequest body,
  );

  /// 提交意见反馈。
  ///
  /// ⚠️ 服务端会判：内容空 → `20204`；**同一用户 60 秒冷静期** → `20205`；
  /// 图片不在**自己的** `feedback/{userId}/` 目录下、或超过 3 张 → `20206`。
  /// ⚠️ 图片 URL 一律来自 s01 的 STS 直传结果，**不要自己拼**。
  /// ⚠️ 响应**只回 `{id, createdAt}`**（不是完整 FeedbackVo）——
  /// 提交成功后要展示 `status` 之类的字段就得重新 `GET /feedback`。
  @POST('/api/user/account/feedback')
  Future<ApiEnvelope<CreateFeedbackResult>> createFeedback(
    @Body() CreateFeedbackRequest body,
  );

  /// 我的反馈记录（**页码分页**，`{list,total,page,pageSize}`，无 `totalPages`）。
  ///
  /// 排序由服务端保证（`createdAt DESC` + `id DESC` 兜底），**客户端不重排**。
  @GET('/api/user/account/feedback')
  Future<ApiEnvelope<PagedData<FeedbackItem>>> feedback({
    @Query('page') int? page,
    @Query('pageSize') int? pageSize,
  });
}
