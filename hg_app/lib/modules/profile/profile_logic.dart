import 'dart:async';

import 'package:get/get.dart';

import '../../core/network/account_api.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/models/profile_models.dart';
import '../../core/session/session_controller.dart';
import '../../core/storage/local_store.dart';
import 'profile_state.dart';

/// 个人中心逻辑 —— 对应 `specs/user_profile_home.yaml`，接真实 c02（S2-2 已交付）。
///
/// ## 硬规则（照规格与契约实现，别「顺手简化」）
/// 1. **网络调用只在这里**（`docs/05` 第一条）：view 只读 state、调方法，自己不请求。
/// 2. **`isVip` 用服务端派生字段**，**绝不**拿 `vipExpireAt` 再算一遍 —— 与 c05 付费闸门
///    同源（`hg_server/src/common/access/can-play.ts` 的 `isVip`）。两边时钟/边界一旦不同，
///    就会出现「资料页显示会员、播放时被拦」。
/// 3. **资产三项（金币/收藏/历史）直接来自 `/profile` 的派生统计**，不在本地重算。
/// 4. **guest 态不发 `profile` 请求**（规格 `states.guest`）。这条同时是
///    `test/modules/splash_boot_test.dart` 的既有断言「本地无 token 时不得发任何请求」
///    能继续成立的前提。
/// 5. **本页是 shell 的 Tab 子视图（不是路由）**：请求要等「我的」Tab 真正可见才开始
///    （见 [setVisible]）。否则冷启动时本页会和启动页的静默校验**重复请求同一接口**，
///    把 `splash_boot_test` 的 `profileCalls == 1` 打穿 —— 那既是浪费，也让
///    「冷启动只校验一次」这条契约无法度量。
class ProfileLogic extends GetxController {
  ProfileLogic(this._api, this._session);

  /// `null` = DI 未就绪（独立 pump 的 widget 测试）→ 走错误态，**不抛异常**。
  final AccountApi? _api;

  /// 可为 `null`（同上）。只用于读登录态与同步摘要，不在这里做鉴权。
  final SessionController? _session;

  final state = ProfileState();

  /// 昵称长度上限（契约 `data_model.inputs.nickname`：1–20）。
  static const int nicknameMaxLength = 20;

  /// 本地登录态。**普通字段不是 Rx**：view 的 `Obx` 直接订阅 `SessionController`，
  /// 把结论通过 [syncSession] 送进来（避免在 build 阶段写 Rx 触发「build 中 markNeedsBuild」）。
  bool _loggedIn = false;

  /// 本 Tab 是否可见（shell 的「我的」Tab 被选中）。
  bool _visible = false;

  /// 已经**发起过**请求的账号 id（成功与否都算）。
  ///
  /// ⚠️ 刻意**不**区分「是否成功」：失败后若还用「没有数据 → 该加载」做判据，
  /// 每次 build（`syncSession`）都会再发一次请求 —— 实测就是**失败即无限重试**。
  /// 重试只由用户显式触发（重试按钮 / 下拉刷新 / 重新切进本 Tab）。
  int? _attemptedUserId;

  /// 请求在途去重（连点 / 刷新与可见性同时触发时只发一次）。
  bool _inFlight = false;

  bool get loggedIn => _loggedIn;

  /// 当前是否有可展示的账号数据。
  bool get hasData => state.hasProfile;

  // ══════════════════════ 可见性 / 身份 ══════════════════════

  /// 由 view 在「我的」Tab 被选中时置 `true`（独立 pump 时直接置 `true`）。
  void setVisible(bool visible) {
    if (_visible == visible) return;
    _visible = visible;
    // 每次「切进本 Tab」都允许重试一次（用户回到本页通常就是想再看一眼）——
    // 这里不会形成循环：`setVisible` 只在可见性**真的变化**时才走到这儿。
    if (visible) _maybeLoad(force: true);
  }

  /// 由 view 每次 build 调用（**必须幂等**）：同步登录态，必要时触发加载。
  ///
  /// ⚠️ `SessionController` 只暴露 `isLoggedIn` / `user` 两个 getter（底层 Rx 是私有的），
  /// 所以 view 无法 `ever()` 订阅，只能在 `Obx` 里读出来交给这里 —— 这也让「登录后回到本 Tab
  /// 自动拉资料」「退出后立刻切 guest」两件事都成立。
  ///
  /// 加载用 `scheduleMicrotask` 推到**本帧构建之后**：本方法会在 `Obx` 的构建闭包里被调用，
  /// 而 `load()` 会立刻写 `state.loading`，同步写会在 build 阶段触发 `markNeedsBuild`。
  void syncSession({required bool loggedIn, int? userId}) {
    if (_loggedIn != loggedIn) _loggedIn = loggedIn;

    if (!loggedIn) {
      // 退出 / token 失效：**立刻丢掉账号数据**（规格 `error_unauthorized`：
      // 不得再显示旧账号数据），并清掉 `loadedUserId` 让下次登录必定重新拉取
      if (state.profile.value != null) state.profile.value = null;
      if (state.error.value.isNotEmpty) state.error.value = '';
      _attemptedUserId = null;
      return;
    }

    if (_attemptedUserId != userId) _maybeLoad();
  }

  void _maybeLoad({bool force = false}) {
    if (!_visible || !_loggedIn || _inFlight) return;
    final userId = _session?.user?.id;
    if (!force && _attemptedUserId == userId) return;
    scheduleMicrotask(() => unawaited(load()));
  }

  // ══════════════════════ 拉资料 ══════════════════════

  /// 拉取 `/account/profile`。首屏与下拉刷新走同一条路径。
  ///
  /// - **未登录直接返回**（guest 不请求）
  /// - 失败时**保留旧数据**，只置 [ProfileState.error]
  Future<void> load() async {
    if (!_loggedIn) return;

    final api = _api;
    if (api == null) {
      state.error.value = '网络未就绪，请稍后重试';
      return;
    }
    if (_inFlight) return;
    _inFlight = true;
    // 先登记「已经试过这个账号」再发请求：失败时不会再被 `syncSession` 自动重发
    _attemptedUserId = _session?.user?.id;
    state.loading.value = true;

    try {
      final profile = (await api.profile()).unwrap();
      state.profile.value = profile;
      state.error.value = '';
      // 同步全局会话摘要：昵称/会员态以**服务端**为准
      _session?.updateUserFromProfile(profile);
    } on BizException catch (error) {
      if (error.isUnauthorized) {
        // 20003 / 20004：`DioClient.onUnauthorized` 已统一登出并提示
        //（`SessionController.handleUnauthorized`）—— 这里**只清页面数据、不重复弹提示**
        state.profile.value = null;
        state.error.value = '';
        // ⚠️ **不要**清 `_attemptedUserId`：清了就等于「没试过 → 该再试」，
        //    而 20003 会稳定复现 → `syncSession` 每次 build 都重发 → 死循环
        //    （实测表现为 widget 测试里 `pumpAndSettle` 超时）。
        //    身份变化（登出/换号）时 `syncSession` 自然会清掉它。
      } else {
        state.error.value = error.message;
      }
    } catch (error) {
      // 网络 / 5xx：保留旧数据，只提示错误（规格 `error_network`）
      state.error.value = describeError(error);
    } finally {
      _inFlight = false;
      state.loading.value = false;
    }
  }

  /// 下拉刷新（强制重拉，即使当前已有数据）。
  ///
  /// ⚠️ **不能叫 `refresh()`** —— `GetxController` 自己有一个 `void refresh()`，
  /// 同名会被当成 override（B3 已踩过一次）。
  Future<void> refreshProfile() async {
    if (!_loggedIn) return;
    // 显式重试：允许再发一次（把「已发起过」的登记清掉）
    _attemptedUserId = null;
    await load();
  }

  // ══════════════════════ 昵称 ══════════════════════

  /// 保存昵称。成功返回 `true`（调用方关闭弹层），失败返回 `false` 并把
  /// **服务端 message 原样**写进 [ProfileState.nicknameError]（不清空输入）。
  Future<bool> saveNickname(String raw) async {
    final nickname = raw.trim();
    final api = _api;
    if (api == null) {
      state.nicknameError.value = '网络未就绪，请稍后重试';
      return false;
    }
    if (!_loggedIn) {
      state.nicknameError.value = '请先登录';
      return false;
    }
    // 本地只拦「明显非法」，最终口径以服务端为准（20201/20202 都是服务端判的）
    if (nickname.isEmpty || nickname.runes.length > nicknameMaxLength) {
      state.nicknameError.value = '昵称长度需在 1–20 字之间';
      return false;
    }

    state.savingNickname.value = true;
    state.nicknameError.value = '';
    try {
      final profile =
          (await api.updateProfile(UpdateProfileRequest(nickname: nickname)))
              .unwrap();
      // 规格 `interactions.修改昵称`：**成功后以响应值更新页面**（不再拉一次 GET）
      state.profile.value = profile;
      _session?.updateUserFromProfile(profile);
      return true;
    } on BizException catch (error) {
      // `20201` 敏感词 / `20202` 长度：错误**绑定在弹层内**（规格 `nickname_error`）
      state.nicknameError.value = error.message;
      return false;
    } catch (error) {
      state.nicknameError.value = describeError(error);
      return false;
    } finally {
      state.savingNickname.value = false;
    }
  }

  /// 打开 / 关闭昵称弹层时清掉上一次的错误（避免旧错误跟着新弹层出现）。
  void clearNicknameError() {
    if (state.nicknameError.value.isNotEmpty) state.nicknameError.value = '';
  }

  // ══════════════════════ 通用（原「设置」页并入） ══════════════════════

  /// 「清除缓存」：只清**可再生**的本地数据，**绝不清凭证**（原 `SettingsLogic.clearCache`）。
  ///
  /// 与登出无关 —— 清完仍然登录着（规格 `clearing_cache` 的验收标准）。
  /// 文案照搬设置页，避免用户以为被登出。
  Future<void> clearCache() async {
    await LocalStore.instance.clearCache();
    Get.snackbar('已清理', '本地缓存已清除（不影响登录状态）');
  }

  // ══════════════════════ 退出登录 ══════════════════════

  /// 退出登录：调用登出接口（服务端空实现，失败也吞掉）→ 清本地凭证。
  ///
  /// 清理后由 view 的 `Obx` 感知登录态变化并切到 guest 态（[syncSession] 会丢账号数据）。
  Future<void> logout() async {
    if (state.loggingOut.value) return;
    state.loggingOut.value = true;
    try {
      await _session?.logout();
    } finally {
      state.profile.value = null;
      state.error.value = '';
      _attemptedUserId = null;
      state.loggingOut.value = false;
    }
  }
}
