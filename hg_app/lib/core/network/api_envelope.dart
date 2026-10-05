import 'package:json_annotation/json_annotation.dart';

import '../constants/error_code.dart';
import 'api_exception.dart';

part 'api_envelope.g.dart';

/// 全站统一响应信封：`{ code, message, data }`。
///
/// ⚠️ **业务失败也是 HTTP 200**（`00-OVERVIEW.md:150`），所以「成功与否」**只能看 `code`**，
/// 不能依赖 Dio 是否抛异常。所有页面拿到的都应该是 `unwrap()` 之后的数据。
///
/// `genericArgumentFactories` 是为了让 Retrofit 能生成 `ApiEnvelope<AuthSession>` 这类泛型解析。
@JsonSerializable(genericArgumentFactories: true)
class ApiEnvelope<T> {
  const ApiEnvelope({
    required this.code,
    required this.message,
    this.data,
  });

  final int code;
  final String message;
  final T? data;

  bool get isSuccess => code == ErrorCode.success;

  factory ApiEnvelope.fromJson(
    Map<String, dynamic> json,
    T Function(Object? json) fromJsonT,
  ) => _$ApiEnvelopeFromJson(json, fromJsonT);

  Map<String, dynamic> toJson(Object? Function(T value) toJsonT) =>
      _$ApiEnvelopeToJson(this, toJsonT);

  /// 拆信封：成功返回 `data`，失败抛 [BizException]。
  ///
  /// 这是**唯一**允许把 `code != 0` 转成异常的地方 —— 页面不要各自判断 code。
  T unwrap() {
    if (isSuccess) {
      final value = data;
      if (value == null) {
        // 服务端约定空值显式给 null；需要数据的接口拿到 null 说明契约没对齐，
        // 这里抛出而不是返回 null，避免页面在下面到处写 `!`。
        throw const BizException(
          code: ErrorCode.serverError,
          message: '服务端返回了空数据',
        );
      }
      return value;
    }
    throw BizException(code: code, message: ErrorCode.messageFor(code, message));
  }

  /// 允许 `data` 为 null 的拆信封（如 logout 只关心成功与否）。
  T? unwrapOrNull() {
    if (isSuccess) return data;
    throw BizException(code: code, message: ErrorCode.messageFor(code, message));
  }
}
