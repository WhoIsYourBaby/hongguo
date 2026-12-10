import 'package:get/get.dart';

import '../network/dio_client.dart';
import '../network/models/auth_models.dart';
import '../network/models/profile_models.dart';
import '../router/app_routes.dart';
import '../storage/local_store.dart';

/// 全局会话：token + 用户摘要 + 统一登出。
///
/// 对应契约里的横切规则（各页规格都引用了它）：
/// - `20003` token 失效 / `20004` 账号禁用 → **统一登出**，不允许各页自己实现；
/// - **D4 已定：匿名可看免费内容** → 被登出后**不强制跳登录**，
///   只有当前页在 [requiresLoginRoutes] 里才跳；其余页面切到 `guest` 态继续可用。
class SessionController extends GetxController {
  SessionController(this._dioClient);

  final DioClient _dioClient;

  final Rxn<UserBrief> _user = Rxn<UserBrief>();
  final RxString _token = ''.obs;

  UserBrief? get user => _user.value;
  String get token => _token.value;
  bool get isLoggedIn => _token.value.isNotEmpty;

  /// 需要登录才能停留的路由：token 失效/被踢时，**只有当前页在这个集合里**才跳登录，
  /// 其余页面切到「未登录」态继续可用（游客能看的内容不该被登出打断）。
  ///
  /// ⚠️ 加进来的前提是**该页不做游客态**（或游客态无意义）。
  /// B4 先加 `/feedback`（规格 `prerequisites: 已登录`）。
  /// 收藏/订单/钱包等页将来按各自规格决定是否加入。
  static const Set<String> requiresLoginRoutes = <String>{AppRoutes.feedback};

  Future<void> loadFromStorage() async {
    final saved = LocalStore.instance.token;
    if (saved != null && saved.isNotEmpty) {
      _token.value = saved;
    }
    final id = LocalStore.instance.userId;
    final nickname = LocalStore.instance.nickname;
    if (id != null && nickname != null) {
      _user.value = UserBrief(
        id: id,
        nickname: nickname,
        inviteCode: LocalStore.instance.inviteCode,
      );
    }
  }

  Future<void> saveSession(AuthSession session) async {
    _token.value = session.token;
    _user.value = session.user;
    await LocalStore.instance.saveToken(session.token);
    await LocalStore.instance.saveUserBrief(
      id: session.user.id,
      nickname: session.user.nickname,
      inviteCode: session.user.inviteCode,
    );
  }

  /// 用服务端返回的用户信息覆盖本地摘要（如拉过 `/account/profile` 之后）。
  void updateUser(UserBrief user) => _user.value = user;

  /// 用 `/account/profile` 的完整资料刷新摘要（启动页静默校验后调用）。
  void updateUserFromProfile(UserProfile profile) {
    _user.value = UserBrief(
      id: profile.id,
      nickname: profile.nickname,
      username: profile.username,
      avatar: profile.avatar,
      isVip: profile.isVip,
      vipExpireAt: profile.vipExpireAt,
      inviteCode: _user.value?.inviteCode,
      coinBalance: profile.coinBalance,
    );
  }

  /// 静默清理（启动页用）：不清空提示、不跳转 —— 规格要求 token 失效时「静默转匿名」。
  Future<void> clearSessionSilently() => _clearLocal();

  /// 主动退出登录：登出接口是空实现（无黑名单），**失败也必须完成本地清理**。
  ///
  /// 这里用 Dio 直发而不是 Retrofit：响应无需解析（见 `AuthApi` 里的说明）。
  Future<void> logout() async {
    if (isLoggedIn) {
      try {
        await _dioClient.dio.post<dynamic>('/api/user/auth/logout');
      } catch (_) {
        // 刻意吞掉：服务端无状态，退出不应该被网络问题拦住
      }
    }
    await _clearLocal();
  }

  /// 被服务端拒绝（20003 / 20004）时的统一处理，由 `DioClient.onUnauthorized` 调用。
  void handleUnauthorized() {
    if (!isLoggedIn) return;
    _clearLocal();
    final context = Get.context;
    if (context == null) return;
    Get.snackbar('提示', '登录状态已失效，请重新登录');
    if (requiresLoginRoutes.contains(Get.currentRoute)) {
      Get.offAllNamed('/login');
    }
  }

  Future<void> _clearLocal() async {
    _token.value = '';
    _user.value = null;
    await LocalStore.instance.clearSession();
  }
}
