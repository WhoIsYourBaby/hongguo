import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/constants/app_config.dart';
import '../../core/network/account_api.dart';
import '../../core/network/models/profile_models.dart';
import '../../core/router/app_routes.dart';
import '../../core/session/session_controller.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import '../drama_detail/drama_detail_route.dart' show routeRegistered;
import '../shell/shell_view.dart' show ShellLogic;
import 'profile_format.dart';
import 'profile_logic.dart';
import 'profile_routes.dart';

/// 底部 Tab「我的」—— 个人中心。对应 `specs/user_profile_home.yaml`，
/// 视觉按 `design/od/user_profile_home.html`，数据接真实 c02（`AccountApi`，S2-2 已交付）。
///
/// ## 结构（照稿子，从上到下）
/// 顶栏（`{应用名} · 我的`）→ 骨架 / 账号头（预设头像 + 昵称 + 会员标 +
/// 账号 ID / 会员到期）→ 资产条（金币 / 收藏 / 历史，三个都是**服务端派生统计**）
/// → 会员卡（状态 + 到期日 + 开通/续费）→ 未登录引导 → 网络错误态（重试）
/// → 功能列表（我的订单 / 意见反馈）→ 通用（清除缓存 / 关于与版本号 /
/// 用户协议与隐私政策）→ 退出登录（酒红描边）→ 昵称编辑弹层 → 退出二次确认。
///
/// ## ⚠️ 原「设置」页已**整页并入本页**（2026-10-12）
/// `lib/modules/settings/`（`SettingsView` / `SettingsLogic`）与 `/settings` 路由都已删除，
/// 设置页的**全部功能**搬到这里，一处不落：
/// - **账号区**（预设头像 + 昵称 + 账号 + 退出登录）→ 本页 [_IdentityCard]（昵称 / 账号 ID）
///   + [_LogoutButton] + [_ProfileViewState._confirmLogout]（二次确认同样说明「只清本机凭证」）
/// - **未登录区**（登录 / 注册 + 匿名说明）→ 本页 [_GuestPane]
/// - **通用区**（意见反馈 / 清除缓存 / 关于与版本号 / 用户协议与隐私政策）→
///   意见反馈留在 [_MenuCard]，其余三项进 [_GeneralCard]，弹层文案照搬设置页（[_showAbout] /
///   [_showLegal]），清缓存走 [ProfileLogic.clearCache]（只清可再生数据、不动凭证）
/// - 因此本页**不再有任何「设置」入口**：顶栏的设置按钮与列表里的「设置」行都已移除。
///   设置页自己的「账号」行展示的是 `username`（登录名），本页照规格 `account_header`
///   的「`username` 或账号 ID」口径继续只展示**账号 ID**，不重复一行登录名。
///
/// ## 与规格 / 稿子的四处**明确取舍**（都已上报，不自行静默处理）
/// 1. **没有返回键**：本页是 shell 的 `IndexedStack` Tab 子视图（D2），不是路由；
///    底部 Tab 栏由 shell 提供（`lib/modules/shell/`，非本任务写域）。
///    稿子里的返回键与 Tab 栏是 OD 整机预览的一部分。
/// 2. **稿子顶栏的「夜魅 · 我的」**：`夜魅` 是**设计语言名**（S1-5 勘误：原
///    `AppConfig.appName` 写的就是被泄漏的 `'夜魅剧场'`；现为 C 端品牌 `'黄瓜短剧'`）。
///    这里改用 `AppConfig.appName` 派生 → `黄瓜短剧 · 我的`，结构与稿子一致。
/// 3. **会员卡不显示 `¥0.00 / 月起`**：稿子那行是**设计占位**。真实最低价只在 c07 的
///    `/vip-plans` 里，c02 的 `/profile` 不返回价格；`specs` 的 `vip_entry.required_content`
///    只要求「当前会员状态 + 到期时间或开通文案」。**宁可少一行，也不在资料页印一个
///    编造的价格**（本页也不该为此多发一次网络请求）。
/// 4. **「我的收藏」入口** 指向 `/favorites`（`interaction` 模块的列表页，B4 由别人在做）——
///    本模块**只做入口**；该路由若尚未登记，走守卫提示而不是落到 `/notfound`。
///
/// ## ⚠️ 骨架屏是**静态**的（无 shimmer 扫光）
/// 稿子 `.sk-*` 带 `animation:sk-sweep infinite`。这里刻意不做：shell 用 `IndexedStack`
/// 承载 4 个 Tab，未选中的子页仍被 `maintainAnimation` 保留 —— 一个无限动画会让
/// `test/modules/splash_boot_test.dart`（它 pump 整个 shell）在 `pumpAndSettle()` 上永不收敛。
/// 同 B1/B2 各页的口径，属「未实现的视觉细节」，已写入交付报告。
///
/// ## ⚠️ 首屏请求等 Tab 可见才发（不是 `initState` 一发）
/// 冷启动时「我的」Tab **不可见**：若此时就请求 `/profile`，会和启动页的静默校验
/// 重复打同一接口，并让 `splash_boot_test` 的 `profileCalls == 1` 失效。
/// 见 [ProfileLogic.setVisible]。
class ProfileView extends StatefulWidget {
  const ProfileView({super.key});

  @override
  State<ProfileView> createState() => _ProfileViewState();
}

class _ProfileViewState extends State<ProfileView> {
  late final ProfileLogic _logic;

  Worker? _tabWorker;

  /// D2 已定：推荐(0) / 剧场(1) / 榜单(2) / **我的(3)**。
  static const int _profileTabIndex = 3;

  @override
  void initState() {
    super.initState();

    // Tab 子视图没有路由 Binding 可挂（shell_view 不在本任务写域）→ 在 view 内装配。
    // `AccountApi` / `SessionController` 缺失时 logic 走错误态、不抛异常（见 ProfileLogic 的类注释）。
    if (Get.isRegistered<ProfileLogic>()) {
      _logic = Get.find<ProfileLogic>();
    } else {
      final AccountApi? api = Get.isRegistered<AccountApi>()
          ? Get.find<AccountApi>()
          : null;
      final SessionController? session = Get.isRegistered<SessionController>()
          ? Get.find<SessionController>()
          : null;
      _logic = Get.put(ProfileLogic(api, session));
    }

    _bindTabVisibility();
  }

  /// 把「我的 Tab 是否被选中」告诉 logic（**只读**主壳的 `ShellLogic`，不修改 shell）。
  ///
  /// 独立 pump（widget 测试 / 单独预览）时没有 shell → 直接视为可见。
  void _bindTabVisibility() {
    final ShellLogic? shell = Get.isRegistered<ShellLogic>()
        ? Get.find<ShellLogic>()
        : null;

    if (shell == null) {
      _logic.setVisible(true);
      return;
    }

    _logic.setVisible(shell.index.value == _profileTabIndex);
    // 初始就是第 4 个 Tab（冷启动回到上次 Tab）时上面已经触发加载，无需再挂监听
    if (shell.index.value != _profileTabIndex) {
      _tabWorker = ever<int>(
        shell.index,
        (index) => _logic.setVisible(index == _profileTabIndex),
      );
    }
  }

  @override
  void dispose() {
    _tabWorker?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final session = Get.isRegistered<SessionController>()
        ? Get.find<SessionController>()
        : null;

    return SafeArea(
      // 底部 Tab 栏自带 `SafeArea`（shell 的 `_YemeiBottomBar`），这里不要再叠一层
      bottom: false,
      child: Obx(() {
        // ⚠️ 所有 Rx 都在**这个闭包里**读出来快照成普通值再往下传：
        // `Obx` 只订阅闭包内直接读到的 Rx，子 widget 内部读不算（否则会报
        // "improper use of a GetX"）。
        final loggedIn = session?.isLoggedIn ?? false;
        _logic.syncSession(loggedIn: loggedIn, userId: session?.user?.id);

        final profile = _logic.state.profile.value;
        final skeleton = loggedIn && _logic.state.showSkeleton;
        final error = loggedIn ? _logic.state.error.value : '';
        final showError = loggedIn && _logic.state.showError;
        final refreshing = _logic.state.loading.value;

        return Column(
          children: [
            const _ProfileAppBar(),
            Expanded(
              child: loggedIn
                  ? RefreshIndicator(
                      onRefresh: _logic.refreshProfile,
                      color: YemeiColors.accentHover,
                      backgroundColor: YemeiColors.raised,
                      child: _LoggedInPane(
                        profile: profile,
                        skeleton: skeleton,
                        error: error,
                        showError: showError,
                        busy: refreshing,
                        onRetry: _logic.refreshProfile,
                        onEditNickname: profile == null
                            ? null
                            : () => _openNicknameSheet(profile),
                        onVip: _openVip,
                        onOrder: _openOrders,
                        onFeedback: _openFeedback,
                        onFavorites: _openFavorites,
                        onLogout: _confirmLogout,
                        onClearCache: _clearCache,
                        onOpenAbout: _showAbout,
                        onOpenLegal: _showLegal,
                      ),
                    )
                  : _GuestPane(
                      onLogin: _openLogin,
                      onRegister: () => Get.toNamed(AppRoutes.register),
                      onFeedback: _openFeedback,
                      onClearCache: _clearCache,
                      onOpenAbout: _showAbout,
                      onOpenLegal: _showLegal,
                    ),
            ),
          ],
        );
      }),
    );
  }

  // ────────────────────────── 导航 ──────────────────────────

  /// 未登录 → 登录页。
  ///
  /// ⚠️ **不传 `redirect`**：规格写的是 `redirect = profile`，但本页是**底部 Tab**
  /// （不是路由，D2），没有 `/profile` 这样的路径可回跳。登录页在没有 redirect 时
  /// 走 `Get.offAllNamed(AppRoutes.shell)`，而「我的」正是当前 Tab（切换时已由
  /// `ShellLogic.switchTo` 记进 `lastTabIndex`，**进程内**有效）→ 回到同一个 Tab，
  /// 登录态变化又会让本页立刻拉取资料。结果与规格意图一致，且不引入不存在的路由。
  void _openLogin() => Get.toNamed(AppRoutes.login);

  void _openVip() => Get.toNamed(AppRoutes.vipPlans);

  void _openOrders() => Get.toNamed(AppRoutes.orders);

  /// 意见反馈：Lead 已登记 `AppRoutes.feedback`（2026-10-06）→ 直接走 core 常量。
  ///
  /// 仍保留登记守卫：路由表**尚未含该页**时（例如单独 pump 本页的 widget 测试）
  /// 给一句提示，而不是落到 `/notfound`。守卫是共享实现，不在这里再抄一份。
  void _openFeedback() {
    if (!routeRegistered(AppRoutes.feedback)) {
      Get.snackbar('提示', '意见反馈页路由尚未注册（等 Lead 注册后即可进入）');
      return;
    }
    Get.toNamed(AppRoutes.feedback);
  }

  /// 我的收藏：**列表页属 `interaction` 模块**，本页只做入口（不在这里重复实现列表）。
  void _openFavorites() {
    if (!routeRegistered(favoritesRoute)) {
      Get.snackbar('提示', '我的收藏页将在后续批次接入');
      return;
    }
    Get.toNamed(favoritesRoute);
  }

  // ────────────────────────── 昵称编辑 ──────────────────────────

  Future<void> _openNicknameSheet(UserProfile profile) async {
    _logic.clearNicknameError();
    await Get.bottomSheet<void>(
      _NicknameSheet(logic: _logic, initial: profile.nickname),
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
    );
  }

  // ────────────────────────── 退出登录 ──────────────────────────

  Future<void> _confirmLogout() async {
    final confirmed = await Get.dialog<bool>(
      AlertDialog(
        key: const Key('profile-logout-confirm'),
        backgroundColor: YemeiColors.raised,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.all(Radius.circular(YemeiRadius.large)),
        ),
        title: const Text('退出登录？', style: _dialogTitleStyle),
        content: const Text(
          '退出后本机将清除登录状态，收藏与观看历史仍保留在账号内。',
          style: _dialogCopyStyle,
        ),
        actions: [
          TextButton(
            key: const Key('profile-logout-cancel'),
            onPressed: () => Get.back(result: false),
            child: const Text('取消'),
          ),
          TextButton(
            key: const Key('profile-logout-ok'),
            onPressed: () => Get.back(result: true),
            child: const Text(
              '退出登录',
              style: TextStyle(color: YemeiColors.accentHover),
            ),
          ),
        ],
      ),
    );
    if (confirmed == true) await _logic.logout();
  }

  // ────────────────────────── 通用（原「设置」页并入） ──────────────────────────

  /// 「清除缓存」：只清**可再生**数据，**绝不清凭证** —— 逻辑在 [ProfileLogic.clearCache]
  /// （原 `SettingsLogic.clearCache` 原样搬过来，含「不影响登录状态」的文案）。
  Future<void> _clearCache() => _logic.clearCache();

  /// `states.about`（原设置页「关于与版本号」）：只展示应用名与版本号，**不请求后端**。
  Future<void> _showAbout() {
    return Get.dialog<void>(
      AlertDialog(
        key: const Key('profile-about-dialog'),
        backgroundColor: YemeiColors.raised,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.all(Radius.circular(YemeiRadius.large)),
        ),
        title: Column(
          children: [
            Text(
              AppConfig.appName,
              textAlign: TextAlign.center,
              style: const TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                fontSize: 24,
                letterSpacing: 24 * 0.22,
                color: YemeiColors.text,
              ),
            ),
            const SizedBox(height: YemeiSpacing.xs),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                const Text('版本 ', style: _dialogCopyStyle),
                Text(
                  AppConfig.appVersion,
                  key: const Key('profile-about-version'),
                  style: YemeiTypography.monoOf(
                    fontSize: 13,
                    color: YemeiColors.muted,
                  ),
                ),
              ],
            ),
            const SizedBox(height: YemeiSpacing.xs),
            Container(
              padding: const EdgeInsets.symmetric(
                horizontal: YemeiSpacing.xs,
                vertical: YemeiSpacing.hair,
              ),
              decoration: const BoxDecoration(
                color: YemeiColors.accentSoft,
                borderRadius: BorderRadius.all(
                  Radius.circular(YemeiRadius.badge),
                ),
              ),
              child: const Text(
                '已是最新版本',
                style: TextStyle(color: YemeiColors.text, fontSize: 11, height: 1.5),
              ),
            ),
          ],
        ),
        content: const Text(
          '版本号取自本机安装包，本页不请求服务端；本期没有配置下发接口，因此不做版本检查。',
          style: _dialogCopyStyle,
        ),
        actions: [
          TextButton(
            key: const Key('profile-about-close'),
            onPressed: Get.back,
            child: const Text('关闭'),
          ),
        ],
      ),
    );
  }

  /// 协议入口（原设置页「用户协议与隐私政策」）：本期没有独立页面，也没有对应后端接口
  /// → 用弹层承载静态声明（规格 assumptions）。
  Future<void> _showLegal() {
    return Get.dialog<void>(
      AlertDialog(
        key: const Key('profile-legal-dialog'),
        backgroundColor: YemeiColors.raised,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.all(Radius.circular(YemeiRadius.large)),
        ),
        title: const Text('用户协议与隐私政策', style: _dialogTitleStyle),
        content: const Text(
          '本期没有独立的协议页面，也没有对应的后端接口，这里只做静态声明。',
          style: _dialogCopyStyle,
        ),
        actions: [
          TextButton(
            key: const Key('profile-legal-close'),
            onPressed: Get.back,
            child: const Text('关闭'),
          ),
        ],
      ),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 顶栏
// ══════════════════════════════════════════════════════════════════════════

/// 稿子 `.appbar`：`44px | 1fr | 44px`，标题居中（衬线 + 宽字距）。
///
/// 左槽位是空的（稿子 `.appbar-slot`）—— 本页没有返回键（原因见类注释）。
/// 右槽位原本是「设置」入口：**设置页已整页并入本页（2026-10-12）**，按钮随之移除；
/// 两侧各留一个 44×44 占位，标题才仍然居中（稿子的三栏网格不变）。
class _ProfileAppBar extends StatelessWidget {
  const _ProfileAppBar();

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.compact,
        YemeiSpacing.roomy,
        YemeiSpacing.compact,
        YemeiSpacing.tight,
      ),
      child: Row(
        children: [
          const SizedBox(width: 44, height: 44),
          Expanded(
            child: Text(
              '${AppConfig.appName} · 我的',
              textAlign: TextAlign.center,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                fontSize: 19,
                letterSpacing: 19 * 0.12,
                color: YemeiColors.text,
              ),
            ),
          ),
          const SizedBox(width: 44, height: 44),
        ],
      ),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 已登录：滚动内容
// ══════════════════════════════════════════════════════════════════════════

class _LoggedInPane extends StatelessWidget {
  const _LoggedInPane({
    required this.profile,
    required this.skeleton,
    required this.error,
    required this.showError,
    required this.busy,
    required this.onRetry,
    required this.onEditNickname,
    required this.onVip,
    required this.onOrder,
    required this.onFeedback,
    required this.onFavorites,
    required this.onLogout,
    required this.onClearCache,
    required this.onOpenAbout,
    required this.onOpenLegal,
  });

  final UserProfile? profile;
  final bool skeleton;
  final String error;
  final bool showError;
  final bool busy;
  final VoidCallback onRetry;
  final VoidCallback? onEditNickname;
  final VoidCallback onVip;
  final VoidCallback onOrder;
  final VoidCallback onFeedback;
  final VoidCallback onFavorites;
  final VoidCallback onLogout;
  final VoidCallback onClearCache;
  final VoidCallback onOpenAbout;
  final VoidCallback onOpenLegal;

  @override
  Widget build(BuildContext context) {
    return ListView(
      // 始终可滚动：下拉刷新在内容不满一屏时也要能用
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.tight,
        YemeiSpacing.md,
        YemeiSpacing.lg,
      ),
      children: [
        if (skeleton) const _SkeletonSection(),
        if (showError)
          _ErrorSection(message: error, onRetry: onRetry),

        // 网络错误态下**保留入口**（规格 `error_network`）——只是没有账号数据可展示
        if (profile != null) ...[
          _IdentityCard(
            profile: profile!,
            onEdit: onEditNickname,
          ),
          const SizedBox(height: YemeiSpacing.compact),
          _AssetsCard(
            profile: profile!,
            onCoin: () => Get.toNamed(AppRoutes.wallet),
            onFavorite: onFavorites,
            onHistory: () => Get.toNamed(AppRoutes.history),
          ),
          const SizedBox(height: YemeiSpacing.compact),
          _VipCard(profile: profile!, onVip: onVip),
          const SizedBox(height: YemeiSpacing.compact),
        ],

        _MenuCard(
          loggedIn: profile != null,
          onOrder: onOrder,
          onFeedback: onFeedback,
        ),

        // 原「设置」页通用区搬过来：清缓存 / 关于与版本号 / 用户协议与隐私政策。
        // ⚠️ **错误态下也在**（规格 `error_network`：保留入口）。
        const SizedBox(height: YemeiSpacing.compact),
        _GeneralCard(
          onClearCache: onClearCache,
          onOpenAbout: onOpenAbout,
          onOpenLegal: onOpenLegal,
        ),

        if (profile != null) ...[
          const SizedBox(height: YemeiSpacing.md),
          _LogoutButton(busy: busy, onTap: onLogout),
        ],
      ],
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 账号头（预设头像 + 昵称 + 会员标 + 账号 ID / 到期日）
// ══════════════════════════════════════════════════════════════════════════

class _IdentityCard extends StatelessWidget {
  const _IdentityCard({required this.profile, required this.onEdit});

  final UserProfile profile;
  final VoidCallback? onEdit;

  @override
  Widget build(BuildContext context) {
    // ⚠️ 头像本期不做上传（契约 §5.1，`avatar` 恒为 null）→ **永远用预设头像**：
    // 首字 + 圆形底色。这里不出现任何 `Image`，从根上不可能有裂图位。
    final initial = _initialOf(profile.nickname);

    return Container(
      key: const Key('profile-identity'),
      padding: const EdgeInsets.all(YemeiSpacing.snug),
      decoration: profileCardDecoration,
      child: InkWell(
        onTap: onEdit,
        borderRadius: YemeiRadius.all(YemeiRadius.medium),
        child: Padding(
          padding: const EdgeInsets.all(YemeiSpacing.roomy),
          child: Row(
            children: [
              Container(
                key: const Key('profile-avatar'),
                width: 64,
                height: 64,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: YemeiColors.quiet,
                  shape: BoxShape.circle,
                  border: Border.all(color: YemeiColors.line),
                ),
                child: Text(
                  initial,
                  style: const TextStyle(
                    fontFamily: YemeiTypography.displayFamily,
                    fontFamilyFallback: YemeiTypography.displayFallback,
                    fontSize: 26,
                    height: 1,
                    color: YemeiColors.silver,
                  ),
                ),
              ),
              const SizedBox(width: YemeiSpacing.compact),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            profile.nickname,
                            key: const Key('profile-nickname'),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontFamily: YemeiTypography.displayFamily,
                              fontFamilyFallback: YemeiTypography.displayFallback,
                              fontSize: 19,
                              height: 1.25,
                              letterSpacing: 19 * 0.02,
                              color: YemeiColors.text,
                            ),
                          ),
                        ),
                        if (profile.isVip) ...[
                          const SizedBox(width: YemeiSpacing.xs),
                          const _VipTag(),
                        ],
                      ],
                    ),
                    const SizedBox(height: YemeiSpacing.snug),
                    _IdentitySub(
                      child: Text.rich(
                        TextSpan(
                          children: [
                            const TextSpan(text: '账号 ID '),
                            TextSpan(
                              text: '${profile.id}',
                              style: YemeiTypography.monoOf(
                                fontSize: 12,
                                color: YemeiColors.silver,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    if (profile.isVip) ...[
                      const SizedBox(height: YemeiSpacing.tight),
                      _IdentitySub(
                        key: const Key('profile-vip-sub'),
                        child: Text(
                          '会员有效期至 '
                          '${formatProfileDate(profile.vipExpireAt)}',
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              const _Chevron(),
            ],
          ),
        ),
      ),
    );
  }
}

/// 昵称首字（**按码点**取，emoji / 生僻字不会被截成半个代理对）。
String _initialOf(String nickname) {
  final trimmed = nickname.trim();
  if (trimmed.isEmpty) return '我';
  return String.fromCharCodes(trimmed.runes.take(1));
}

class _VipTag extends StatelessWidget {
  const _VipTag();

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('profile-vip-tag'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.roomy,
        vertical: 3,
      ),
      decoration: const BoxDecoration(
        color: YemeiColors.accentSoft,
        borderRadius: YemeiRadius.circle,
      ),
      child: const Text(
        '会员',
        style: TextStyle(color: YemeiColors.text, fontSize: 11, height: 1.4),
      ),
    );
  }
}

class _IdentitySub extends StatelessWidget {
  const _IdentitySub({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return DefaultTextStyle(
      style: const TextStyle(
        color: YemeiColors.muted,
        fontSize: 12,
        height: 1.45,
      ),
      child: child,
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 资产条（金币 / 收藏 / 历史）
// ══════════════════════════════════════════════════════════════════════════

/// 稿子 `.assets`：三格等宽 + 竖直分隔线；数值用 mono、标签用 muted。
///
/// ⚠️ 三个数**全部来自 `GET /profile` 的派生统计**（`coinBalance` / `favoriteCount` /
/// `historyCount`），不在本地重算 —— 收藏按剧去重、历史是「看过的剧数」，本地算会漂。
class _AssetsCard extends StatelessWidget {
  const _AssetsCard({
    required this.profile,
    required this.onCoin,
    required this.onFavorite,
    required this.onHistory,
  });

  final UserProfile profile;
  final VoidCallback onCoin;
  final VoidCallback onFavorite;
  final VoidCallback onHistory;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('profile-assets'),
      decoration: profileCardDecoration,
      child: Row(
        children: [
          Expanded(
            child: _AssetCell(
              cellKey: const Key('profile-asset-coin'),
              value: formatProfileCoin(profile.coinBalance),
              label: '金币余额',
              onTap: onCoin,
            ),
          ),
          const _AssetDivider(),
          Expanded(
            child: _AssetCell(
              cellKey: const Key('profile-asset-favorite'),
              value: formatProfileCoin(profile.favoriteCount),
              label: '收藏',
              onTap: onFavorite,
            ),
          ),
          const _AssetDivider(),
          Expanded(
            child: _AssetCell(
              cellKey: const Key('profile-asset-history'),
              value: formatProfileCoin(profile.historyCount),
              label: '历史',
              onTap: onHistory,
            ),
          ),
        ],
      ),
    );
  }
}

class _AssetCell extends StatelessWidget {
  const _AssetCell({
    required this.cellKey,
    required this.value,
    required this.label,
    required this.onTap,
  });

  final Key cellKey;
  final String value;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      key: cellKey,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(
          horizontal: YemeiSpacing.snug,
          vertical: 15,
        ),
        child: Column(
          children: [
            Text(
              value,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: YemeiTypography.monoOf(fontSize: 20),
            ),
            const SizedBox(height: YemeiSpacing.snug),
            Text(
              label,
              style: const TextStyle(
                color: YemeiColors.muted,
                fontSize: 12,
                letterSpacing: 12 * 0.04,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _AssetDivider extends StatelessWidget {
  const _AssetDivider();

  @override
  Widget build(BuildContext context) =>
      const SizedBox(height: 78, child: VerticalDivider(width: 1, color: YemeiColors.line));
}

// ══════════════════════════════════════════════════════════════════════════
// 会员卡
// ══════════════════════════════════════════════════════════════════════════

class _VipCard extends StatelessWidget {
  const _VipCard({required this.profile, required this.onVip});

  final UserProfile profile;
  final VoidCallback onVip;

  @override
  Widget build(BuildContext context) {
    // ⚠️ 会员态一律用**服务端派生的 `isVip`**：与 c05 付费闸门同源。
    // 绝不拿 `vipExpireAt` 与本地 `DateTime.now()` 比 —— 客户端时钟不准就会出现
    // 「资料页显示会员、播放时被拦」。
    final isVip = profile.isVip;

    return Container(
      key: const Key('profile-vip'),
      padding: const EdgeInsets.all(YemeiSpacing.md),
      decoration: BoxDecoration(
        color: YemeiColors.raised,
        border: Border.all(color: YemeiColors.line),
        borderRadius: YemeiRadius.all(YemeiRadius.large),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '${AppConfig.appName}会员',
                  style: const TextStyle(
                    fontFamily: YemeiTypography.displayFamily,
                    fontFamilyFallback: YemeiTypography.displayFallback,
                    fontSize: 16,
                    letterSpacing: 16 * 0.06,
                    color: YemeiColors.text,
                  ),
                ),
                const SizedBox(height: YemeiSpacing.snug),
                Text(
                  isVip
                      ? '会员有效期至 '
                            '${formatProfileDate(profile.vipExpireAt)}'
                      : '尚未开通，开通后购剧享会员折扣',
                  key: const Key('profile-vip-status'),
                  style: const TextStyle(
                    color: YemeiColors.muted,
                    fontSize: 12,
                    height: 1.55,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: YemeiSpacing.compact),
          FilledButton(
            key: const Key('profile-vip-btn'),
            onPressed: onVip,
            style: FilledButton.styleFrom(
              backgroundColor: YemeiColors.accent,
              foregroundColor: YemeiColors.text,
              minimumSize: const Size(0, 44),
              padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.md),
              shape: const RoundedRectangleBorder(
                borderRadius: YemeiRadius.card,
              ),
              textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
            ),
            child: Text(isVip ? '续费会员' : '开通会员'),
          ),
        ],
      ),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 骨架 / 错误
// ══════════════════════════════════════════════════════════════════════════

/// ⚠️ **静态骨架**：只用 `quiet/raised` 底色，**不做 shimmer 无限动画**
/// （原因见 `ProfileView` 的类注释：会让 `splash_boot_test` 的 `pumpAndSettle` 永不收敛）。
class _SkeletonSection extends StatelessWidget {
  const _SkeletonSection();

  @override
  Widget build(BuildContext context) {
    return Column(
      key: const Key('profile-skeleton'),
      children: [
        Container(
          padding: const EdgeInsets.all(YemeiSpacing.md),
          decoration: profileCardDecoration,
          child: Row(
            children: [
              const _SkeletonBox(width: 64, height: 64, radius: 32),
              const SizedBox(width: YemeiSpacing.compact),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: const [
                  _SkeletonBox(width: 132, height: 12, radius: YemeiRadius.badge),
                  SizedBox(height: YemeiSpacing.xs),
                  _SkeletonBox(width: 92, height: 12, radius: YemeiRadius.badge),
                ],
              ),
            ],
          ),
        ),
        const SizedBox(height: YemeiSpacing.compact),
        Container(
          padding: const EdgeInsets.all(YemeiSpacing.md),
          decoration: profileCardDecoration,
          child: Row(
            children: const [
              Expanded(child: _SkeletonBox(height: 38, radius: YemeiRadius.badge)),
              SizedBox(width: YemeiSpacing.compact),
              Expanded(child: _SkeletonBox(height: 38, radius: YemeiRadius.badge)),
              SizedBox(width: YemeiSpacing.compact),
              Expanded(child: _SkeletonBox(height: 38, radius: YemeiRadius.badge)),
            ],
          ),
        ),
        const SizedBox(height: YemeiSpacing.compact),
        const _SkeletonBox(height: 86, radius: YemeiRadius.large),
      ],
    );
  }
}

class _SkeletonBox extends StatelessWidget {
  const _SkeletonBox({
    this.width,
    required this.height,
    required this.radius,
  });

  final double? width;
  final double height;
  final double radius;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: width,
      height: height,
      decoration: BoxDecoration(
        color: YemeiColors.quiet,
        borderRadius: BorderRadius.circular(radius),
      ),
    );
  }
}

/// 网络 / 5xx 错误态：**保留骨架与入口** + 重试。
///
/// ⚠️ 文案用 `describeError` 的原文（服务端 message 优先），**不渲染成 guest 态**
/// （规格 `error_network`：避免用户误以为被登出）。
class _ErrorSection extends StatelessWidget {
  const _ErrorSection({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('profile-error'),
      margin: const EdgeInsets.only(bottom: YemeiSpacing.compact),
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.lg,
        YemeiSpacing.xl,
        YemeiSpacing.lg,
        YemeiSpacing.xl,
      ),
      decoration: profileCardDecoration,
      child: Column(
        children: [
          const Icon(
            Icons.error_outline,
            size: 34,
            color: YemeiColors.muted,
          ),
          const SizedBox(height: YemeiSpacing.compact),
          const Text(
            '没能加载你的资料',
            style: TextStyle(
              fontFamily: YemeiTypography.displayFamily,
              fontFamilyFallback: YemeiTypography.displayFallback,
              fontSize: 17,
              letterSpacing: 17 * 0.04,
              color: YemeiColors.text,
            ),
          ),
          const SizedBox(height: YemeiSpacing.xs),
          Text(
            message,
            key: const Key('profile-error-message'),
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: YemeiColors.muted,
              fontSize: 13,
              height: 1.65,
            ),
          ),
          const SizedBox(height: YemeiSpacing.xs),
          OutlinedButton(
            key: const Key('profile-retry'),
            onPressed: onRetry,
            style: profileOutlineButtonStyle,
            child: const Text('重试'),
          ),
        ],
      ),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 未登录
// ══════════════════════════════════════════════════════════════════════════

/// 稿子 `#guestSection`：图标 + 标题 + 一句价值说明 + 登录/注册。
///
/// ⚠️ guest 态**不发任何请求**（规格 `states.guest`）——本组件里没有网络调用。
class _GuestPane extends StatelessWidget {
  const _GuestPane({
    required this.onLogin,
    required this.onRegister,
    required this.onFeedback,
    required this.onClearCache,
    required this.onOpenAbout,
    required this.onOpenLegal,
  });

  final VoidCallback onLogin;
  final VoidCallback onRegister;
  final VoidCallback onFeedback;
  final VoidCallback onClearCache;
  final VoidCallback onOpenAbout;
  final VoidCallback onOpenLegal;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.md,
        YemeiSpacing.tight,
        YemeiSpacing.md,
        YemeiSpacing.lg,
      ),
      children: [
        Container(
          key: const Key('profile-guest'),
          padding: const EdgeInsets.fromLTRB(
            YemeiSpacing.md,
            YemeiSpacing.lg - YemeiSpacing.tight,
            YemeiSpacing.md,
            YemeiSpacing.lg - YemeiSpacing.tight,
          ),
          decoration: profileCardDecoration,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Icon(
                Icons.smart_display_outlined,
                size: 30,
                color: YemeiColors.accentHover,
              ),
              const SizedBox(height: YemeiSpacing.roomy),
              const Text(
                '登录后，追剧进度跟着你走',
                style: TextStyle(
                  fontFamily: YemeiTypography.displayFamily,
                  fontFamilyFallback: YemeiTypography.displayFallback,
                  fontSize: 17,
                  letterSpacing: 17 * 0.03,
                  height: 1.35,
                  color: YemeiColors.text,
                ),
              ),
              const SizedBox(height: YemeiSpacing.roomy),
              const Text(
                '收藏、观看历史与金币余额都记在账号里，换设备也不丢。',
                style: TextStyle(
                  color: YemeiColors.muted,
                  fontSize: 13,
                  height: 1.65,
                ),
              ),
              const SizedBox(height: YemeiSpacing.md),
              Row(
                children: [
                  Expanded(
                    child: FilledButton(
                      key: const Key('profile-login'),
                      onPressed: onLogin,
                      style: FilledButton.styleFrom(
                        backgroundColor: YemeiColors.accent,
                        foregroundColor: YemeiColors.text,
                        minimumSize: const Size.fromHeight(44),
                        shape: const RoundedRectangleBorder(
                          borderRadius: YemeiRadius.card,
                        ),
                        textStyle: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                      child: const Text('登录'),
                    ),
                  ),
                  const SizedBox(width: YemeiSpacing.roomy),
                  Expanded(
                    child: OutlinedButton(
                      key: const Key('profile-register'),
                      onPressed: onRegister,
                      style: profileOutlineButtonStyle,
                      child: const Text('注册'),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        const SizedBox(height: YemeiSpacing.compact),
        _MenuCard(
          loggedIn: false,
          onOrder: null,
          onFeedback: onFeedback,
        ),
        // 未登录同样有通用区（规格 `general_section`：visibility 始终）
        const SizedBox(height: YemeiSpacing.compact),
        _GeneralCard(
          onClearCache: onClearCache,
          onOpenAbout: onOpenAbout,
          onOpenLegal: onOpenLegal,
        ),
      ],
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 功能列表
// ══════════════════════════════════════════════════════════════════════════

class _MenuCard extends StatelessWidget {
  const _MenuCard({
    required this.loggedIn,
    required this.onOrder,
    required this.onFeedback,
  });

  final bool loggedIn;
  final VoidCallback? onOrder;
  final VoidCallback onFeedback;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('profile-menu'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.snug,
        vertical: YemeiSpacing.tight,
      ),
      decoration: profileCardDecoration,
      child: Column(
        children: [
          _MenuRow(
            rowKey: const Key('profile-menu-order'),
            icon: Icons.receipt_long_outlined,
            label: '我的订单',
            // 订单是本人数据：未登录**置灰**（规格 `menu_list`：未登录时部分置灰）
            onTap: loggedIn ? onOrder : null,
          ),
          const Divider(height: 1, thickness: 1, color: YemeiColors.line),
          _MenuRow(
            rowKey: const Key('profile-menu-feedback'),
            icon: Icons.chat_bubble_outline,
            label: '意见反馈',
            onTap: onFeedback,
          ),
        ],
      ),
    );
  }
}

/// 通用区（原「设置」页 `#generalSection` 整块搬过来）：清除缓存 / 关于与版本号 /
/// 用户协议与隐私政策。
///
/// ⚠️ 这里**不画「意见反馈」**——它已经在 [_MenuCard] 里，重复一个入口只会让两处
/// 行为漂移（原设置页里它与这三项同卡，是因为设置页没有别的列表）。
/// 卡片外观与 [_MenuCard] 一致（无标题：本页所有卡片都不带标题，照稿子）。
class _GeneralCard extends StatelessWidget {
  const _GeneralCard({
    required this.onClearCache,
    required this.onOpenAbout,
    required this.onOpenLegal,
  });

  final VoidCallback onClearCache;
  final VoidCallback onOpenAbout;
  final VoidCallback onOpenLegal;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('profile-general'),
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.snug,
        vertical: YemeiSpacing.tight,
      ),
      decoration: profileCardDecoration,
      child: Column(
        children: [
          // ⚠️ 不显示缓存占用：`LocalStore` 没有体积口径、`clearCache()` 也不返回释放量
          //（设置页原样搬过来，规格里该项本就是「可选」）。
          _MenuRow(
            rowKey: const Key('profile-general-clear-cache'),
            icon: Icons.layers_outlined,
            label: '清除缓存',
            onTap: onClearCache,
          ),
          const Divider(height: 1, thickness: 1, color: YemeiColors.line),
          _MenuRow(
            rowKey: const Key('profile-general-about'),
            icon: Icons.info_outline,
            label: '关于与版本号',
            tail: 'v${AppConfig.appVersion}',
            onTap: onOpenAbout,
          ),
          const Divider(height: 1, thickness: 1, color: YemeiColors.line),
          _MenuRow(
            rowKey: const Key('profile-general-legal'),
            icon: Icons.description_outlined,
            label: '用户协议与隐私政策',
            onTap: onOpenLegal,
          ),
        ],
      ),
    );
  }
}

class _MenuRow extends StatelessWidget {
  const _MenuRow({
    required this.rowKey,
    required this.icon,
    required this.label,
    required this.onTap,
    this.tail,
  });

  final Key rowKey;
  final IconData icon;
  final String label;
  final VoidCallback? onTap;

  /// 尾部说明（如版本号）。`null` 时不占位。
  final String? tail;

  @override
  Widget build(BuildContext context) {
    final enabled = onTap != null;
    final foreground = enabled ? YemeiColors.text : YemeiColors.muted;

    return InkWell(
      key: rowKey,
      onTap: onTap,
      borderRadius: YemeiRadius.all(YemeiRadius.medium),
      child: Padding(
        padding: const EdgeInsets.symmetric(
          horizontal: YemeiSpacing.xs,
          vertical: YemeiSpacing.compact,
        ),
        child: Row(
          children: [
            Icon(icon, size: 20, color: enabled ? YemeiColors.silver : YemeiColors.muted),
            const SizedBox(width: YemeiSpacing.compact),
            Expanded(
              child: Text(
                label,
                style: TextStyle(
                  color: foreground,
                  fontSize: 15,
                  letterSpacing: 15 * 0.01,
                ),
              ),
            ),
            if (tail != null) ...[
              Text(
                tail!,
                style: const TextStyle(color: YemeiColors.muted, fontSize: 12),
              ),
              const SizedBox(width: YemeiSpacing.xs),
            ],
            _Chevron(opacity: enabled ? 0.75 : 0.35),
          ],
        ),
      ),
    );
  }
}

class _LogoutButton extends StatelessWidget {
  const _LogoutButton({required this.onTap, required this.busy});

  final VoidCallback onTap;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: double.infinity,
      child: OutlinedButton(
        key: const Key('profile-logout'),
        onPressed: busy ? null : onTap,
        style: OutlinedButton.styleFrom(
          foregroundColor: YemeiColors.text,
          side: const BorderSide(color: YemeiColors.accent),
          minimumSize: const Size.fromHeight(44),
          shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
          textStyle: const TextStyle(fontSize: 14),
        ),
        child: const Text('退出登录'),
      ),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 昵称编辑弹层
// ══════════════════════════════════════════════════════════════════════════

/// 稿子 `#nickSheet`：标题 + 「头像用预设样式」说明 + 输入框（含 `n/20` 计数）
/// + 弹层内错误 + 取消/保存（保存中禁用）。
class _NicknameSheet extends StatefulWidget {
  const _NicknameSheet({required this.logic, required this.initial});

  final ProfileLogic logic;
  final String initial;

  @override
  State<_NicknameSheet> createState() => _NicknameSheetState();
}

class _NicknameSheetState extends State<_NicknameSheet> {
  late final TextEditingController _controller;

  @override
  void initState() {
    super.initState();
    // 预填当前昵称（规格 `nickname_editing`）
    _controller = TextEditingController(text: widget.initial);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  /// 按**码点**计数（与 logic / 服务端口径一致，emoji 不会被算成 2 个）。
  int get _length => _controller.text.trim().runes.length;

  bool get _valid =>
      _length >= 1 && _length <= ProfileLogic.nicknameMaxLength;

  Future<void> _save() async {
    final ok = await widget.logic.saveNickname(_controller.text);
    if (!mounted) return;
    if (ok) {
      Get.back<void>();
      Get.snackbar('已保存', '昵称已更新');
    }
    // 失败：错误已写进 logic.state.nicknameError，弹层内的 Obx 会渲染出来，
    // **输入不清空**（规格 `nickname_error`）
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.viewInsetsOf(context).bottom;

    return Container(
      key: const Key('profile-nickname-sheet'),
      padding: EdgeInsets.fromLTRB(
        YemeiSpacing.md + YemeiSpacing.tight,
        YemeiSpacing.roomy,
        YemeiSpacing.md + YemeiSpacing.tight,
        YemeiSpacing.md + bottomInset,
      ),
      decoration: const BoxDecoration(
        color: YemeiColors.raised,
        border: Border(top: BorderSide(color: YemeiColors.line)),
        borderRadius: YemeiRadius.sheet,
      ),
      child: Obx(() {
        final saving = widget.logic.state.savingNickname.value;
        final error = widget.logic.state.nicknameError.value;

        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 36,
                height: 4,
                decoration: BoxDecoration(
                  color: YemeiColors.line,
                  borderRadius: BorderRadius.circular(
                    YemeiRadius.progress + 7,
                  ),
                ),
              ),
            ),
            const SizedBox(height: YemeiSpacing.md),
            const Text(
              '修改昵称',
              style: TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                fontSize: 19,
                letterSpacing: 19 * 0.05,
                color: YemeiColors.text,
              ),
            ),
            const SizedBox(height: YemeiSpacing.snug),
            const Text(
              '头像使用预设样式，暂不支持上传。',
              style: TextStyle(
                color: YemeiColors.muted,
                fontSize: 12,
                height: 1.5,
              ),
            ),
            const SizedBox(height: YemeiSpacing.md),
            const Text(
              '昵称',
              style: TextStyle(color: YemeiColors.muted, fontSize: 13),
            ),
            const SizedBox(height: YemeiSpacing.snug),
            TextField(
              key: const Key('profile-nickname-input'),
              controller: _controller,
              enabled: !saving,
              autofocus: true,
              maxLines: 1,
              style: const TextStyle(color: YemeiColors.text, fontSize: 15),
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                hintText: '请输入昵称',
                hintStyle: const TextStyle(color: YemeiColors.muted),
                filled: true,
                fillColor: YemeiColors.surface,
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: YemeiSpacing.cozy,
                  vertical: YemeiSpacing.compact,
                ),
                enabledBorder: const OutlineInputBorder(
                  borderRadius: YemeiRadius.card,
                  borderSide: BorderSide(color: YemeiColors.line),
                ),
                focusedBorder: const OutlineInputBorder(
                  borderRadius: YemeiRadius.card,
                  borderSide: BorderSide(color: YemeiColors.silver),
                ),
                disabledBorder: const OutlineInputBorder(
                  borderRadius: YemeiRadius.card,
                  borderSide: BorderSide(color: YemeiColors.line),
                ),
              ),
            ),
            const SizedBox(height: YemeiSpacing.snug),
            Text(
              '$_length/${ProfileLogic.nicknameMaxLength}',
              key: const Key('profile-nickname-count'),
              textAlign: TextAlign.right,
              style: YemeiTypography.monoOf(
                fontSize: 12,
                color: YemeiColors.muted,
              ),
            ),
            if (error.isNotEmpty) ...[
              const SizedBox(height: YemeiSpacing.snug),
              Text(
                error,
                key: const Key('profile-nickname-error'),
                style: const TextStyle(
                  color: YemeiColors.accentHover,
                  fontSize: 12,
                  height: 1.5,
                ),
              ),
            ],
            const SizedBox(height: YemeiSpacing.md),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    key: const Key('profile-nickname-cancel'),
                    onPressed: saving ? null : () => Get.back<void>(),
                    style: profileOutlineButtonStyle,
                    child: const Text('取消'),
                  ),
                ),
                const SizedBox(width: YemeiSpacing.roomy),
                Expanded(
                  child: FilledButton(
                    key: const Key('profile-nickname-save'),
                    onPressed: (!_valid || saving) ? null : _save,
                    style: FilledButton.styleFrom(
                      backgroundColor: YemeiColors.accent,
                      foregroundColor: YemeiColors.text,
                      disabledBackgroundColor: YemeiColors.accentSoft,
                      disabledForegroundColor: YemeiColors.muted,
                      minimumSize: const Size.fromHeight(44),
                      shape: const RoundedRectangleBorder(
                        borderRadius: YemeiRadius.card,
                      ),
                      textStyle: const TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                    child: saving
                        ? const SizedBox(
                            key: Key('profile-nickname-saving'),
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: YemeiColors.text,
                            ),
                          )
                        : const Text('保存'),
                  ),
                ),
              ],
            ),
          ],
        );
      }),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 共用小件
// ══════════════════════════════════════════════════════════════════════════

class _Chevron extends StatelessWidget {
  const _Chevron({this.opacity = 0.75});

  final double opacity;

  @override
  Widget build(BuildContext context) {
    return Icon(
      Icons.chevron_right,
      size: 16,
      color: YemeiColors.muted.withValues(alpha: opacity),
    );
  }
}

/// 卡片皮肤（稿子 `.card`：1px `--line` + 16 圆角 + `--surface`）。
const BoxDecoration profileCardDecoration = BoxDecoration(
  color: YemeiColors.surface,
  border: Border.fromBorderSide(BorderSide(color: YemeiColors.line)),
  borderRadius: BorderRadius.all(Radius.circular(YemeiRadius.large)),
);

/// 描边按钮（稿子 `.btn`：min-height 44、12 圆角、1px `--line`）。
final ButtonStyle profileOutlineButtonStyle = OutlinedButton.styleFrom(
  foregroundColor: YemeiColors.text,
  side: const BorderSide(color: YemeiColors.line),
  minimumSize: const Size.fromHeight(44),
  shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
  textStyle: const TextStyle(fontSize: 14),
);

const TextStyle _dialogTitleStyle = TextStyle(
  fontFamily: YemeiTypography.displayFamily,
  fontFamilyFallback: YemeiTypography.displayFallback,
  fontSize: 18,
  letterSpacing: 18 * 0.04,
  color: YemeiColors.text,
);

const TextStyle _dialogCopyStyle = TextStyle(
  color: YemeiColors.muted,
  fontSize: 13,
  height: 1.65,
);
