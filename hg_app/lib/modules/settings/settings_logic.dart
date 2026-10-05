import 'package:get/get.dart';

import '../../core/router/app_routes.dart';
import '../../core/session/session_controller.dart';
import '../../core/storage/local_store.dart';

/// 设置页逻辑 —— 对应 `specs/account_settings.yaml`。
///
/// 契约要点：
/// - **服务端登出是空实现**（无黑名单、踢不了人）→ 本地清理**不能被接口失败阻塞**；
/// - 退出登录是「不可逆的本地动作」，需要二次确认；
/// - 清除缓存**只清可再生数据，绝不清凭证**。
class SettingsLogic extends GetxController {
  SettingsLogic(this._session);

  final SessionController _session;

  bool get isLoggedIn => _session.isLoggedIn;

  Future<void> logout() async {
    await _session.logout();
    // 规格里的假设：退出后回首页（保留匿名浏览），而不是强制停在登录页
    Get.offAllNamed(AppRoutes.shell);
  }

  Future<void> clearCache() async {
    await LocalStore.instance.clearCache();
    Get.snackbar('已清理', '本地缓存已清除（不影响登录状态）');
  }
}
