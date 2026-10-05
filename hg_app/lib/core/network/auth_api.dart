import 'package:dio/dio.dart';
import 'package:retrofit/retrofit.dart';

import 'api_envelope.dart';
import 'models/auth_models.dart';

part 'auth_api.g.dart';

/// c01-auth（**后端已实现**，是当前唯一能真联调的模块）。
///
/// 路径**带 `/api` 前缀且不做 rewrite** —— 后端全局前缀就是 `/api`，C/B 端靠它分流。
/// 鉴权头由 `DioClient` 的拦截器统一注入，接口层不关心 token。
@RestApi()
abstract class AuthApi {
  factory AuthApi(Dio dio, {String baseUrl}) = _AuthApi;

  /// 登录。密码强度由服务端判定（客户端只校验非空，避免自己写一套必然漂移的正则）。
  @POST('/api/user/auth/login')
  Future<ApiEnvelope<AuthSession>> login(@Body() LoginRequest body);

  /// 注册。成功后即为登录态（响应带 token），不需要再调登录。
  @POST('/api/user/auth/register')
  Future<ApiEnvelope<AuthSession>> register(@Body() RegisterRequest body);

  /// 续签：拿**未过期或过期 7 天内**的旧 token 换新的；
  /// 但服务端有「自首次登录起 30 天」的绝对上限，超限返回 20003 → 必须清 token 跳登录。
  @POST('/api/user/auth/refresh')
  Future<ApiEnvelope<AuthSession>> refresh(@Body() RefreshRequest body);

  // 注意：**登出不在这里**。
  // 服务端 `/auth/logout` 是空实现（无黑名单、踢不了人），响应体没有被消费的价值；
  // 而 Retrofit 对 `ApiEnvelope<Map<String, dynamic>>` 会生成 `Map.fromJson(...)` 这种
  // 不存在的方法（`Map` 没有 fromJson 构造），直接把生成代码编译坏。
  // 所以登出用 Dio 直发、忽略响应，见 `SessionController.logout()`。
}
