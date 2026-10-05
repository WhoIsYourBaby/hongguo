import 'package:json_annotation/json_annotation.dart';

part 'profile_models.g.dart';

/// c02-account 的模型（**后端尚未实现**，先按契约把模型钉死，避免实现时再改一遍）。
///
/// 对应 `GET /api/user/account/profile` 的响应：
/// `{id, username, nickname, avatar, isVip, vipExpireAt, coinBalance, favoriteCount, historyCount, createdAt}`
@JsonSerializable()
class UserProfile {
  const UserProfile({
    required this.id,
    required this.username,
    required this.nickname,
    this.avatar,
    this.isVip = false,
    this.vipExpireAt,
    this.coinBalance = 0,
    this.favoriteCount = 0,
    this.historyCount = 0,
    this.createdAt,
  });

  final int id;
  final String username;
  final String nickname;

  /// 本期**恒为 null**（头像不做，界面上用预设头像）
  final String? avatar;

  /// 服务端派生字段（`vipExpireAt > now`）——**不要自己算**
  final bool isVip;
  final DateTime? vipExpireAt;
  final int coinBalance;
  final int favoriteCount;
  final int historyCount;
  final DateTime? createdAt;

  DateTime? get vipExpireLocal => vipExpireAt?.toLocal();
  DateTime? get createdAtLocal => createdAt?.toLocal();

  factory UserProfile.fromJson(Map<String, dynamic> json) =>
      _$UserProfileFromJson(json);
  Map<String, dynamic> toJson() => _$UserProfileToJson(this);
}

/// `PUT /api/user/account/profile`：**本期只支持改昵称**（头像忽略或返回 20203）。
@JsonSerializable()
class UpdateProfileRequest {
  const UpdateProfileRequest({required this.nickname});

  final String nickname;

  factory UpdateProfileRequest.fromJson(Map<String, dynamic> json) =>
      _$UpdateProfileRequestFromJson(json);
  Map<String, dynamic> toJson() => _$UpdateProfileRequestToJson(this);
}
