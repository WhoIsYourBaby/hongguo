import 'package:get/get.dart';

import '../../core/network/models/profile_models.dart';

/// 个人中心状态 —— 对应 `specs/user_profile_home.yaml`。
///
/// 只放原始状态；派生判断（是否展示骨架 / 头像首字 / 会员文案）放在 getter 里，
/// 免得同一套规则在 view 与 logic 各写一遍。
class ProfileState {
  /// 服务端返回的完整资料。
  ///
  /// ⚠️ `null` 的含义是「**还没有可展示的账号数据**」，要靠登录态区分两种情形：
  /// guest 态（规格 `states.guest`，**不发请求**）与「已登录但首屏还没回来 / 刚被登出」。
  final profile = Rxn<UserProfile>();

  /// 首屏 / 下拉刷新在途。下拉刷新时**保留旧数据**（规格 `interactions`：失败保留旧数据）。
  final loading = false.obs;

  /// 页面级错误文案（网络异常 / 5xx）。
  ///
  /// ⚠️ **这不是 guest 态** —— 规格 `error_network` 明确要求「保留页面骨架与入口 + 重试，
  /// 不得把错误渲染成 guest 态（避免误以为被登出）」。
  final error = ''.obs;

  /// 昵称保存中（规格 `nickname_editing`：保存中禁用确认按钮）。
  final savingNickname = false.obs;

  /// 昵称弹层内的服务端错误文案（`20201` / `20202` 的 `message` 原文）。
  ///
  /// ⚠️ **非空时不清空输入**（规格 `nickname_error`），且**不弹全局错误提示** ——
  /// 错误绑定在弹层里，用户能直接改。
  final nicknameError = ''.obs;

  /// 退出登录在途。
  final loggingOut = false.obs;

  bool get hasProfile => profile.value != null;

  /// 是否展示骨架：**没有任何可展示数据、且不在错误态**。
  ///
  /// ⚠️ 刻意**不**用 `loading` 判定：登录后到请求发出之间有一个微任务的时间窗，
  /// 用 `loading` 会出现「已登录但面板空白」的一帧；而 20003 之后（数据已清、
  /// 等 `SessionController` 切 guest 的间隙）同样会空白。两种情形都该显示骨架。
  ///
  /// 刷新（已有数据）时不显示骨架 —— 与规格「失败保留旧数据」同口径。
  bool get showSkeleton => !hasProfile && error.value.isEmpty;

  /// 是否展示错误态：有错误且没有旧数据可展示。
  bool get showError => error.value.isNotEmpty && !hasProfile;

  /// 头像里显示的**首字**（预设头像，本期不做上传）。
  ///
  /// `avatar` 恒为 `null`（契约 §5.1）→ 永远走预设头像，**不出现裂图位**。
  /// 昵称为空时退化成「我」，不留空白圆圈。
  String get avatarInitial {
    final nickname = profile.value?.nickname.trim() ?? '';
    if (nickname.isEmpty) return '我';
    // 取**首个字符**而不是首个 UTF-16 码元：emoji / 生僻字不会被截成半个代理对
    return String.fromCharCodes(nickname.runes.take(1));
  }

  /// 是否展示会员标识（**服务端派生的 `isVip`**，不是拿 `vipExpireAt` 自己算）。
  bool get isVip => profile.value?.isVip ?? false;
}
