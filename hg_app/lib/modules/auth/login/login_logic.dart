import 'dart:io' show Platform;

import 'package:get/get.dart';

import '../../../core/constants/error_code.dart';
import '../../../core/network/api_exception.dart';
import '../../../core/network/auth_api.dart';
import '../../../core/network/dio_client.dart';
import '../../../core/network/models/auth_models.dart';
import '../../../core/router/app_routes.dart';
import '../../../core/session/session_controller.dart';
import '../../../core/storage/local_store.dart';
import 'login_state.dart';

/// 登录逻辑 —— 对应 `specs/user_login.yaml`。
///
/// 契约要点（都写进了验收标准，别改）：
/// - 客户端**只校验非空**，密码强度由服务端判定（自己写正则必然漂移）；
/// - `20002` 不区分「用户不存在/密码错」，统一文案 → 保留 username、清空 password；
/// - `20004` 账号禁用要如实提示，**不写入 token**；
/// - `429/20006` 限流单独提示并临时禁用提交；
/// - 成功后按 `redirect`/`intent` 回跳（匿名浏览场景下来自任意页面的拦截跳转）。
class LoginLogic extends GetxController {
  LoginLogic(this._authApi, this._session);

  final AuthApi _authApi;
  final SessionController _session;

  final state = LoginState();

  @override
  void onClose() {
    state.clearPasswordNext.value = false;
    super.onClose();
  }

  Future<void> submit() async {
    if (!state.canSubmit) return;
    state.submitting.value = true;
    state.errorMessage.value = null;
    try {
      final session = (await _authApi.login(
        LoginRequest(
          username: state.username.value.trim(),
          password: state.password.value,
          device: DeviceInfo(
            deviceId: LocalStore.instance.deviceId,
            platform: Platform.isAndroid ? 'android' : 'ios',
            model: Platform.operatingSystemVersion,
          ),
        ),
      )).unwrap();

      await _session.saveSession(session);
      _afterLoginSuccess();
    } on BizException catch (e) {
      _handleBiz(e);
    } on HttpFailure catch (e) {
      state.errorMessage.value = e.isThrottled
          ? ErrorCode.messageFor(ErrorCode.throttled)
          : e.message;
    } catch (e) {
      state.errorMessage.value = describeError(e);
    } finally {
      state.submitting.value = false;
    }
  }

  void _handleBiz(BizException e) {
    state.errorMessage.value = e.message;
    // 账号或密码错误：保留用户名、清空密码（规格的验收标准之一）
    if (e.code == ErrorCode.badCredentials) {
      state.password.value = '';
      state.clearPasswordNext.value = true;
    }
  }

  void _afterLoginSuccess() {
    final args = Get.arguments;
    if (args is Map && args['redirect'] is String) {
      // 登录后回到来源页并续做原动作（`intent` 由来源页读取）
      Get.offAllNamed(args['redirect'] as String, arguments: args);
      return;
    }
    Get.offAllNamed(AppRoutes.shell);
  }

  /// 「先逛逛」：D4 已定匿名可看免费内容，所以登录页必须给这条出口。
  void skip() => Get.offAllNamed(AppRoutes.shell);
}
