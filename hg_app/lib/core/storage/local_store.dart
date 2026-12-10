import 'dart:math';

import 'package:shared_preferences/shared_preferences.dart';

/// 本地存储：token、用户摘要、deviceId、当前所在 Tab（后者只在进程内）。
///
/// ⚠️ 存储纪律（对应 specs 里各页的会话语义）：
/// - **只存凭证与展示用的摘要**，界面永远以服务端返回为准（`isVip` 尤其明显：
///   客户端时钟不可信，服务端每次请求都会回查状态）；
/// - `20003`（token 失效）与「网络异常」要**区别对待**：前者清 token，后者必须保留
///   （否则一次断网就把用户踢下线）。
/// - 会**跨进程**存活的东西只有凭证与摘要；界面位置（当前 Tab）属于本次运行的状态，
///   见 [lastTabIndex]。
class LocalStore {
  LocalStore._(this._prefs) {
    // 一次性迁移（2026-10-10）：`last_tab_index` 是**旧版**落的盘（「上次所在 Tab」）——
    // 冷启动读它会把用户直接送进剧场/榜单。现在 Tab 记忆只在进程内（见 [lastTabIndex]），
    // 旧键顺手清掉，免得以后有人看到它以为还生效。
    if (_prefs.containsKey(_kLegacyLastTab)) _prefs.remove(_kLegacyLastTab);
  }

  final SharedPreferences _prefs;

  static late LocalStore instance;

  static const _kToken = 'auth_token';
  static const _kUserId = 'user_id';
  static const _kNickname = 'user_nickname';
  static const _kInviteCode = 'user_invite_code';
  static const _kDeviceId = 'device_id';

  /// 已废弃（不再读写，只在装配时清一次），见构造函数里的迁移说明。
  static const _kLegacyLastTab = 'last_tab_index';

  static Future<void> init() async {
    instance = LocalStore._(await SharedPreferences.getInstance());
  }

  // ── token ──
  String? get token => _prefs.getString(_kToken);

  Future<void> saveToken(String token) => _prefs.setString(_kToken, token);

  // ── 用户摘要（仅展示用）──
  int? get userId => _prefs.getInt(_kUserId);
  String? get nickname => _prefs.getString(_kNickname);
  String? get inviteCode => _prefs.getString(_kInviteCode);

  Future<void> saveUserBrief({
    required int id,
    required String nickname,
    String? inviteCode,
  }) async {
    await _prefs.setInt(_kUserId, id);
    await _prefs.setString(_kNickname, nickname);
    if (inviteCode != null) {
      await _prefs.setString(_kInviteCode, inviteCode);
    }
  }

  /// 退出登录：**清凭证与摘要**，不碰 deviceId 与 Tab 记忆。
  Future<void> clearSession() async {
    await _prefs.remove(_kToken);
    await _prefs.remove(_kUserId);
    await _prefs.remove(_kNickname);
    await _prefs.remove(_kInviteCode);
  }

  // ── 设备标识 ──
  /// `deviceId` 由客户端生成并持久化；服务端按 `(userId, deviceId)` 幂等 upsert。
  String get deviceId {
    final existing = _prefs.getString(_kDeviceId);
    if (existing != null && existing.isNotEmpty) return existing;
    final generated = _randomHex(32);
    _prefs.setString(_kDeviceId, generated);
    return generated;
  }

  // ── 当前所在 Tab（**进程内记忆，刻意不落盘**）──
  //
  // 产品口径（2026-10-10）：**冷启动一律落在「推荐」Tab**。原先这里读写
  // SharedPreferences（`last_tab_index`），于是用户停在「剧场」后杀掉 App 再打开，
  // 首屏直接是剧场 —— 与「推荐流即首页」的口径相反，已按反馈改掉。
  //
  // 但进程内的记忆要留着：登录 / 注册成功、设置页返回、搜索页无处可返回等
  // `Get.offAllNamed(AppRoutes.shell)` 都会**重新装配主壳**，那时应当回到用户
  // 刚才所在的 Tab，而不是把用户甩回推荐流。
  //
  // `LocalStore.init()` 每次都会新建实例（生产只在 `AppInjector` 里调一次），
  // 因此进程一重启，这个值自然回到 0 = 推荐。
  int _sessionTabIndex = 0;

  int get lastTabIndex => _sessionTabIndex;

  void saveLastTabIndex(int index) => _sessionTabIndex = index;

  /// 「清除缓存」只清可再生数据（此处暂无缓存实现），**绝不清凭证**。
  Future<void> clearCache() async {}

  static String _randomHex(int length) {
    const chars = '0123456789abcdef';
    final rand = Random.secure();
    return String.fromCharCodes(
      Iterable.generate(length, (_) => chars.codeUnitAt(rand.nextInt(16))),
    );
  }
}
