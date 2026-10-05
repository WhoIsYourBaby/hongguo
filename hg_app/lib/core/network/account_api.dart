import 'package:dio/dio.dart';
import 'package:retrofit/retrofit.dart';

import 'api_envelope.dart';
import 'models/profile_models.dart';

part 'account_api.g.dart';

/// c02-account（**后端尚未实现** —— 当前调用会 404，App 侧必须先按契约写好）。
///
/// 启动页用它做「静默校验登录态」；404 / 网络异常时**必须保留 token 并放行**，
/// 只有 20003/20004 才清 token（见 `SplashLogic` 与 `specs/app_splash.yaml`）。
@RestApi()
abstract class AccountApi {
  factory AccountApi(Dio dio, {String baseUrl}) = _AccountApi;

  @GET('/api/user/account/profile')
  Future<ApiEnvelope<UserProfile>> profile();

  /// 本期只支持改昵称：1–20 字；命中屏蔽词 20201、长度非法 20202。
  @PUT('/api/user/account/profile')
  Future<ApiEnvelope<UserProfile>> updateProfile(@Body() UpdateProfileRequest body);
}
