import 'package:dio/dio.dart';

import '../constants/app_config.dart';
import '../constants/error_code.dart';
import 'api_exception.dart';

/// Dio 单例 + 拦截器。
///
/// 拦截器的顺序与职责（不要随意调整）：
/// 1. **Authorization 注入**：只给 `/api/user/*` 加头；调用方显式传了就不覆盖。
/// 2. **错误归一化**：把 DioException 统一转成 [HttpFailure] / [NetworkFailure]，
///    页面只需要 catch 我们自己的异常类型。
///
/// 关于「业务失败」：**不在这里判 `code`** —— 信封拆解在 [ApiEnvelope.unwrap]，
/// 因为 Retrofit 已经把 body 反序列化成 `ApiEnvelope`，这里看不到泛型 `data`。
class DioClient {
  DioClient._(this.dio);

  final Dio dio;

  /// token 提供者（由 `SessionController` 注入，避免网络层依赖 GetX 的 store）
  String? Function()? tokenProvider;

  /// 统一登出回调（收到 20003 / 20004 时触发）
  void Function()? onUnauthorized;

  /// 错误提示回调（限流、5xx 等框架级失败交出去展示）
  void Function(String message)? onError;

  static DioClient create() {
    final dio = Dio(
      BaseOptions(
        baseUrl: AppConfig.apiBaseUrl,
        connectTimeout: AppConfig.connectTimeout,
        receiveTimeout: AppConfig.receiveTimeout,
        // 不让 Dio 因 4xx/5xx 抛出自定义异常类型，统一在我们自己的拦截器里处理
        responseType: ResponseType.json,
        headers: {'Accept': 'application/json'},
      ),
    );

    final client = DioClient._(dio);
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          final isUserApi = options.path.startsWith('/api/user');
          final hasExplicitAuth =
              options.headers.containsKey('Authorization');
          final token = client.tokenProvider?.call();
          if (isUserApi && !hasExplicitAuth && token != null && token.isNotEmpty) {
            options.headers['Authorization'] = 'Bearer $token';
          }
          handler.next(options);
        },
        onError: (error, handler) {
          final normalized = client._normalize(error);
          if (normalized is HttpFailure) {
            if (normalized.isThrottled || normalized.isServerError) {
              client.onError?.call(normalized.message);
            }
          }
          handler.reject(
            DioException(
              requestOptions: error.requestOptions,
              error: normalized,
              type: error.type,
              response: error.response,
            ),
          );
        },
      ),
    );
    return client;
  }

  Exception _normalize(DioException error) {
    switch (error.type) {
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
      case DioExceptionType.transformTimeout:
        return const NetworkFailure(message: '网络超时，请重试', isTimeout: true);
      case DioExceptionType.connectionError:
        return const NetworkFailure(message: '网络不可用，请检查网络后重试');
      case DioExceptionType.badResponse:
        final response = error.response;
        final status = response?.statusCode ?? 0;
        final body = response?.data;
        var message = '请求失败，请稍后重试';
        Map<String, List<String>>? fieldErrors;
        if (body is Map) {
          final serverMessage = body['message'];
          if (serverMessage is String && serverMessage.trim().isNotEmpty) {
            message = serverMessage;
          }
          // 400 参数校验：data 是扁平字段级明细 {"device.pushToken": ["..."]}
          final data = body['data'];
          if (data is Map) {
            fieldErrors = <String, List<String>>{};
            data.forEach((key, value) {
              if (value is List) {
                fieldErrors![key.toString()] =
                    value.map((e) => e.toString()).toList();
              }
            });
          }
          final code = body['code'];
          if (code == ErrorCode.unauthorized || code == ErrorCode.accountDisabled) {
            onUnauthorized?.call();
          }
        }
        if (status == 429) message = '操作过于频繁，请稍后再试';
        if (status >= 500) message = '服务开小差了，请稍后重试';
        return HttpFailure(
          statusCode: status,
          message: message,
          fieldErrors: fieldErrors,
        );
      case DioExceptionType.cancel:
        return const NetworkFailure(message: '请求已取消');
      case DioExceptionType.badCertificate:
      case DioExceptionType.unknown:
        return const NetworkFailure(message: '网络异常，请重试');
    }
  }
}

/// 业务层统一入口：把任意异常转成「可直接展示的中文文案」。
String describeError(Object error) {
  if (error is BizException) return error.message;
  if (error is HttpFailure) return error.message;
  if (error is NetworkFailure) return error.message;
  // Retrofit 包装后我们归一化的异常藏在 DioException.error 里
  if (error is DioException && error.error is Exception) {
    return describeError(error.error as Exception);
  }
  return '操作失败，请稍后重试';
}
