// B4（个人中心）widget 测试共用的假 AccountApi 与数据夹具。
//
// ⚠️ 文件名**不带 `_test`** —— 它不是用例，只被 `*_test.dart` import。
import 'package:hg_app/core/network/account_api.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/core/network/models/feedback_models.dart';
import 'package:hg_app/core/network/models/profile_models.dart';

import '../fake_content_api.dart' show ok;

/// `implements AccountApi` 的假实现：只回放预设结果，**不发任何真实请求**。
///
/// 记录 `profileCalls` 与 `nicknamesSent` —— 本页两条关键不变量靠它们度量：
/// ①「未登录 / 未可见时不请求 profile」；②「昵称提交的是 **trim 后**的值」。
class FakeAccountApi implements AccountApi {
  FakeAccountApi({this.onProfile, this.onUpdateProfile});

  /// 不预设时抛 404（框架级失败）—— 用来模拟「接口还没上线」的默认分支。
  final Future<ApiEnvelope<UserProfile>> Function()? onProfile;

  /// 入参是**已 trim** 的昵称。
  final Future<ApiEnvelope<UserProfile>> Function(String nickname)?
  onUpdateProfile;

  int profileCalls = 0;
  final List<String> nicknamesSent = <String>[];

  @override
  Future<ApiEnvelope<UserProfile>> profile() {
    profileCalls++;
    final handler = onProfile;
    if (handler == null) {
      return Future.error(
        const HttpFailure(statusCode: 404, message: '接口未实现'),
      );
    }
    return handler();
  }

  @override
  Future<ApiEnvelope<UserProfile>> updateProfile(UpdateProfileRequest body) {
    nicknamesSent.add(body.nickname);
    final handler = onUpdateProfile;
    if (handler == null) {
      return Future.error(
        const HttpFailure(statusCode: 404, message: '接口未实现'),
      );
    }
    return handler(body.nickname);
  }

  // ── c02 的另外 3 个接口：个人中心不使用 ──
  // `implements AccountApi` 要求实现全部成员，所以显式抛「本 spec 不涉及」，
  // 而不是留个空实现假装它们能用。
  @override
  Future<ApiEnvelope<OkResult>> reportDevice(DeviceReportRequest body) =>
      throw UnimplementedError('个人中心不使用设备上报');

  @override
  Future<ApiEnvelope<CreateFeedbackResult>> createFeedback(
    CreateFeedbackRequest body,
  ) => throw UnimplementedError('个人中心不使用意见反馈提交');

  @override
  Future<ApiEnvelope<PagedData<FeedbackItem>>> feedback({
    int? page,
    int? pageSize,
  }) => throw UnimplementedError('个人中心不使用意见反馈列表');
}

/// `GET /profile` 的夹具 —— 字段与契约的 10 个完全一致。
///
/// ⚠️ **`avatar` 默认就是 `null`**（契约 §5.1：本期不做头像）——夹具也照此，
/// 免得测试里出现一个「服务端不可能返回的头像 URL」。
UserProfile profileFixture({
  int id = 42,
  String username = 'zhangsan',
  String nickname = '张三',
  String? avatar,
  bool isVip = false,
  DateTime? vipExpireAt,
  int coinBalance = 0,
  int favoriteCount = 0,
  int historyCount = 0,
  DateTime? createdAt,
}) {
  return UserProfile(
    id: id,
    username: username,
    nickname: nickname,
    avatar: avatar,
    isVip: isVip,
    vipExpireAt: vipExpireAt,
    coinBalance: coinBalance,
    favoriteCount: favoriteCount,
    historyCount: historyCount,
    createdAt: createdAt ?? DateTime.utc(2026, 9, 1),
  );
}

/// 立即成功的 `profile()` handler。
Future<ApiEnvelope<UserProfile>> Function() profileOk(UserProfile profile) =>
    () async => ok(profile);
