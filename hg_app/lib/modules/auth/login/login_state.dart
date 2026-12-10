import 'package:get/get.dart';

/// 登录页状态（GetX 的 `state` 层：只放数据与派生判断，不放请求）。
class LoginState {
  final username = ''.obs;
  final password = ''.obs;
  final submitting = false.obs;

  /// 页面级错误（服务端 message 优先）
  final errorMessage = RxnString();

  /// 密码错误时按规格要求「保留 username、清空 password」
  final clearPasswordNext = false.obs;

  bool get canSubmit =>
      username.value.trim().isNotEmpty &&
      password.value.isNotEmpty &&
      !submitting.value;
}
