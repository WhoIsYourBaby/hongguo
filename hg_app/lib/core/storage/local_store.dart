import 'dart:math';

import 'package:shared_preferences/shared_preferences.dart';

/// 本地存储：token、用户摘要、deviceId、上次所在 Tab。
///
/// ⚠️ 存储纪律（对应 specs 里各页的会话语义）：
/// - **只存凭证与展示用的摘要**，界面永远以服务端返回为准（`isVip` 尤其明显：
///   客户端时钟不可信，服务端每次请求都会回查状态）；
/// - `20003`（token 失效）与「网络异常」要**区别对待**：前者清 token，后者必须保留
///   （否则一次断网就把用户踢下线）。
class LocalStore {
  LocalStore._(this._prefs);

  final SharedPreferences _prefs;

  static late LocalStore instance;

  static const _kToken = 'auth_token';
  static const _kUserId = 'user_id';
  static const _kNickname = 'user_nickname';
  static const _kInviteCode = 'user_invite_code';
  static const _kDeviceId = 'device_id';
  static const _kLastTab = 'last_tab_index';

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

  // ── 上次所在 Tab ──
  int get lastTabIndex => _prefs.getInt(_kLastTab) ?? 0;
  Future<void> saveLastTabIndex(int index) => _prefs.setInt(_kLastTab, index);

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
