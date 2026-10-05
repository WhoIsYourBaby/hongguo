import 'package:json_annotation/json_annotation.dart';

part 'auth_models.g.dart';

/// c01-auth 的请求/响应模型。字段与 `docs/02-app-api-contract-notes.md` 逐字对齐。
///
/// ⚠️ 两条契约纪律：
/// 1. 响应里**绝不能出现** `passwordHash`（后端已保证，模型里也不建这个字段）；
/// 2. 空值一律是显式 `null`，所以所有可空字段都要按 null 处理，不要用「字段缺失」兜底。

/// 设备上报（登录时可嵌套在 body 里一起报）。
/// 对应接口：`POST /api/user/account/devices`（c02，**后端尚未实现**），
/// 以及 login 的可选嵌套 `device` 字段（c01，**已实现**）。
@JsonSerializable()
class DeviceInfo {
  const DeviceInfo({
    required this.deviceId,
    required this.platform,
    this.model,
    this.pushToken,
  });

  final String deviceId;
  final String platform; // android / ios
  final String? model;
  final String? pushToken;

  factory DeviceInfo.fromJson(Map<String, dynamic> json) =>
      _$DeviceInfoFromJson(json);
  Map<String, dynamic> toJson() => _$DeviceInfoToJson(this);
}

@JsonSerializable()
class LoginRequest {
  const LoginRequest({
    required this.username,
    required this.password,
    this.device,
  });

  final String username;
  final String password;
  final DeviceInfo? device;

  factory LoginRequest.fromJson(Map<String, dynamic> json) =>
      _$LoginRequestFromJson(json);
  Map<String, dynamic> toJson() => _$LoginRequestToJson(this);
}

/// 注册：`nickname` 可省（服务端会自动生成「用户1234」）；
/// `inviteCode` **填了就校验，无效直接拒绝注册**（20007），不做静默忽略。
@JsonSerializable()
class RegisterRequest {
  const RegisterRequest({
    required this.username,
    required this.password,
    this.nickname,
    this.inviteCode,
  });

  final String username;
  final String password;
  final String? nickname;
  final String? inviteCode;

  factory RegisterRequest.fromJson(Map<String, dynamic> json) =>
      _$RegisterRequestFromJson(json);
  Map<String, dynamic> toJson() => _$RegisterRequestToJson(this);
}

@JsonSerializable()
class RefreshRequest {
  const RefreshRequest({required this.token});

  final String token;

  factory RefreshRequest.fromJson(Map<String, dynamic> json) =>
      _$RefreshRequestFromJson(json);
  Map<String, dynamic> toJson() => _$RefreshRequestToJson(this);
}

/// 登录/注册响应里的用户摘要。
/// `isVip` 是**服务端计算的派生字段**（`vipExpireAt > now`），客户端不得自行判断。
@JsonSerializable()
class UserBrief {
  const UserBrief({
    required this.id,
    required this.nickname,
    this.username,
    this.avatar,
    this.isVip = false,
    this.vipExpireAt,
    this.inviteCode,
    this.coinBalance,
  });

  final int id;
  final String nickname;
  final String? username;

  /// 本期**恒为 null**（头像不做，用预设头像）
  final String? avatar;

  final bool isVip;
  final DateTime? vipExpireAt;

  /// 自己的邀请码（6 位），用于分享
  final String? inviteCode;

  /// 金币余额（`/account/profile` 返回；登录响应里可能没有）
  final int? coinBalance;

  /// 记住：**只用于展示到期日**，不要用它做权限判断（客户端时钟可能不准）。
  DateTime? get vipExpireLocal => vipExpireAt?.toLocal();

  factory UserBrief.fromJson(Map<String, dynamic> json) =>
      _$UserBriefFromJson(json);
  Map<String, dynamic> toJson() => _$UserBriefToJson(this);
}

/// 登录/注册的完整响应：`{ token, user }`。
@JsonSerializable()
class AuthSession {
  const AuthSession({required this.token, required this.user});

  final String token;
  final UserBrief user;

  factory AuthSession.fromJson(Map<String, dynamic> json) =>
      _$AuthSessionFromJson(json);
  Map<String, dynamic> toJson() => _$AuthSessionToJson(this);
}
