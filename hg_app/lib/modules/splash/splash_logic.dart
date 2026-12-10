import 'package:get/get.dart';

import '../../core/network/account_api.dart';
import '../../core/network/api_exception.dart';
import '../../core/router/app_routes.dart';
import '../../core/session/session_controller.dart';

/// 启动页逻辑 —— 对应 `specs/app_splash.yaml`。
///
/// 三条硬规则（照规格逐条实现，别"顺手简化"）：
/// 1. **本地无 token → 不请求任何接口**，直接进主壳（匿名态）；
/// 2. 有 token → 静默校验 `GET /account/profile`；成功则刷新用户摘要；
/// 3. 校验**失败要分两类**：
///    - `20003/20004`（token 失效 / 账号禁用）→ 清 token，静默进匿名态（**不弹错、不强制跳登录**，D4）；
///    - 网络异常 / 5xx / 404（例如 c02 还没实现）→ **保留 token** 直接进主壳，
///      绝不能因为一次断网或后端缺接口就把用户踢下线。
class SplashLogic extends GetxController {
  SplashLogic(this._accountApi, this._session);

  final AccountApi _accountApi;
  final SessionController _session;

  @override
  void onReady() {
    super.onReady();
    boot();
  }

  Future<void> boot() async {
    if (!_session.isLoggedIn) {
      _goShell();
      return;
    }
    try {
      final profile = (await _accountApi.profile()).unwrap();
      _session.updateUserFromProfile(profile);
    } on BizException catch (e) {
      if (e.isUnauthorized) {
        // 令牌失效：静默清本地，按匿名继续（D4：匿名可看免费内容）
        await _session.clearSessionSilently();
      }
      // 其他业务码（例如未来接口变更）：保留 token，不打断启动
    } catch (_) {
      // 网络异常 / 404（c02 未实现）→ 保留 token 放行；
      // 这正是规格里的 network_timeout 分支：宁可稍后由具体页面报错，也不要卡在启动页。
    }
    _goShell();
  }

  void _goShell() {
    // 启动页不进栈：replaceAll 之后返回键不会回到启动页
    Get.offAllNamed(AppRoutes.shell);
  }
}
