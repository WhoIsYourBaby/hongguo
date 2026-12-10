import 'package:get/get.dart';

/// 注册页状态。
class RegisterState {
  final username = ''.obs;
  final password = ''.obs;
  final nickname = ''.obs;
  final inviteCode = ''.obs;
  final submitting = false.obs;

  /// 整页错误（服务端 message 优先）
  final errorMessage = RxnString();

  /// 字段级错误：key 为字段名（username / password / inviteCode / nickname）
  final fieldErrors = <String, String>{}.obs;

  /// 注册通道关闭（服务端 20008）：整页切换到不可注册态
  final registerClosed = false.obs;

  bool get canSubmit =>
      username.value.trim().isNotEmpty &&
      password.value.isNotEmpty &&
      !submitting.value &&
      !registerClosed.value;

  void setFieldError(String field, String? message) {
    if (message == null || message.isEmpty) {
      fieldErrors.remove(field);
    } else {
      fieldErrors[field] = message;
    }
  }
}
