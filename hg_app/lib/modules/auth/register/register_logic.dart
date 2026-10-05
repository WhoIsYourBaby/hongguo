import 'package:get/get.dart';

import '../../../core/constants/error_code.dart';
import '../../../core/network/api_exception.dart';
import '../../../core/network/auth_api.dart';
import '../../../core/network/dio_client.dart';
import '../../../core/network/models/auth_models.dart';
import '../../../core/router/app_routes.dart';
import '../../../core/session/session_controller.dart';
import 'register_state.dart';

/// 注册逻辑 —— 对应 `specs/user_register.yaml`。
///
/// 契约要点：
/// - 注册成功**即为登录态**（响应带 token），不需要再调一次登录接口；
/// - 昵称可省（服务端自动生成「用户1234」）；
/// - **邀请码填了就校验，无效直接拒绝注册**（20007）—— 不做静默忽略；
/// - `20008` 表示注册通道关闭 → 整页切到关闭态，而不是弹个错就完事。
class RegisterLogic extends GetxController {
  RegisterLogic(this._authApi, this._session);

  final AuthApi _authApi;
  final SessionController _session;

  final state = RegisterState();

  Future<void> submit() async {
    if (!state.canSubmit) return;
    state.submitting.value = true;
    state.errorMessage.value = null;
    state.fieldErrors.clear();
    try {
      final session = (await _authApi.register(
        RegisterRequest(
          username: state.username.value.trim(),
          password: state.password.value,
          nickname: state.nickname.value.trim().isEmpty
              ? null
              : state.nickname.value.trim(),
          inviteCode: state.inviteCode.value.trim().isEmpty
              ? null
              : state.inviteCode.value.trim(),
        ),
      )).unwrap();

      await _session.saveSession(session);
      Get.offAllNamed(AppRoutes.shell);
    } on BizException catch (e) {
      _handleBiz(e);
    } on HttpFailure catch (e) {
      if (e.fieldErrors != null) {
        e.fieldErrors!.forEach((key, messages) {
          if (messages.isNotEmpty) state.setFieldError(key, messages.first);
        });
      }
      if (state.fieldErrors.isEmpty) {
        state.errorMessage.value = e.isThrottled
            ? '注册过于频繁，请稍后再试'
            : e.message;
      }
    } catch (e) {
      state.errorMessage.value = describeError(e);
    } finally {
      state.submitting.value = false;
    }
  }

  void _handleBiz(BizException e) {
    switch (e.code) {
      case ErrorCode.usernameTaken:
        state.setFieldError('username', e.message);
        break;
      case ErrorCode.weakPassword:
        state.setFieldError('password', e.message);
        break;
      case ErrorCode.inviteCodeInvalid:
        state.setFieldError('inviteCode', e.message);
        break;
      case ErrorCode.nicknameViolation:
      case ErrorCode.nicknameLength:
        state.setFieldError('nickname', e.message);
        break;
      case ErrorCode.registerClosed:
        state.registerClosed.value = true;
        state.errorMessage.value = e.message;
        break;
      default:
        state.errorMessage.value = e.message;
    }
  }
}
