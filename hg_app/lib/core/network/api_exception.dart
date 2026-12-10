import '../constants/error_code.dart';

/// 业务异常：HTTP 200 + `code != 0`。
///
/// ⚠️ 与「框架级失败」严格区分：
/// - 业务失败（本类）→ 页面按 `code` 决定 UI 位置（字段级 / 页面级 / 弹层级）
/// - 框架级失败（400 参数校验 / 429 限流 / 404 / 5xx）→ [HttpFailure]
class BizException implements Exception {
  const BizException({required this.code, required this.message});

  final int code;
  final String message;

  /// token 失效 / 账号禁用：两处都要触发**统一登出**，不允许各页自己实现。
  bool get isUnauthorized =>
      code == ErrorCode.unauthorized || code == ErrorCode.accountDisabled;

  @override
  String toString() => 'BizException($code): $message';
}

/// 框架级失败（带 HTTP 状态码）。
class HttpFailure implements Exception {
  const HttpFailure({
    required this.statusCode,
    required this.message,
    this.fieldErrors,
  });

  final int statusCode;
  final String message;

  /// 400 参数校验失败时，服务端 `data` 是**扁平字段级明细**：`{"device.pushToken": [...]}`
  final Map<String, List<String>>? fieldErrors;

  bool get isThrottled => statusCode == 429;
  bool get isServerError => statusCode >= 500;
  bool get isNotFound => statusCode == 404 || statusCode == 405;

  @override
  String toString() => 'HttpFailure($statusCode): $message';
}

/// 网络层异常（超时、断网、DNS…），与业务/框架失败区分，便于文案与重试策略。
class NetworkFailure implements Exception {
  const NetworkFailure({required this.message, this.isTimeout = false});

  final String message;
  final bool isTimeout;

  @override
  String toString() => 'NetworkFailure: $message';
}
