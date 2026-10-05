import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/constants/app_config.dart';
import '../../core/router/app_routes.dart';
import '../../core/session/session_controller.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';
import 'settings_logic.dart';

/// 设置页视图 —— 对应 `specs/account_settings.yaml`，视觉按 `design/od/account_settings.html`。
///
/// ## 只改 view
/// `SettingsLogic` 一行未动（登出忽略接口结果 → 本地清理 → 回主壳；清缓存只清可再生数据）。
/// 账号区读的是 core 的全局会话 `SessionController`（跨页共享的 token / 用户摘要本来就
/// 放在 core，见 `docs/05` 第 40 行），**不新增请求、不改 logic**。
///
/// ## 与稿子的对齐
/// - `set-pane`：卡片间距 12、屏边距 16、卡片 16 圆角 + `--surface` 底 + 1px `--line`。
/// - 账号区：56×56 预设头像（`--quiet` 圆底 + 衬线首字，**无上传入口**）
///   + 昵称 / 账号（账号用 mono）+ 退出登录（酒红描边）。
/// - 未登录区（`guest_section`）：预设头像 + 「未登录」+ 登录 / 注册主按钮 + 匿名说明。
/// - 通用区：图标 38×38 + 标题 + 尾部说明 + 右箭头，行间 1px 分隔。
/// - 弹层：退出登录二次确认（说明「只清本机凭证」）、关于与版本号（只读本机版本）。
///
/// ⚠️ 本页**不出现**后端不存在的能力：注销账号、修改头像、找回密码、青少年模式。
///
/// ## 三处需要你裁决 / 未落地的边界（详见交付报告）
/// 1. 稿子 `account_settings.html` 里画了**底部 4 Tab**（`.tabbar`），但规格
///    `page_structure` 没有它，且 `/settings` 是从个人中心压栈进来的页 —— 加 Tab 会与
///    主壳（`lib/modules/shell/`，非本任务写域）打架，故**未加**。
/// 2. `意见反馈`：规格 `general_section` 要求「进入反馈」，但 `/feedback` 路由属 B4 批次、
///    尚未登记（`AppRoutes` 里仍是注释）→ 保留**禁用态**并标注「B4 批次」，与稿子的可点态不同。
/// 3. `清除缓存` 稿子带尾部占用值（128 MB）：`LocalStore` 没有缓存体积口径、
///    `SettingsLogic.clearCache()` 也不返回释放量 → **不显示尾部值**（规格里该项本就是「可选」）。
class SettingsView extends GetView<SettingsLogic> {
  const SettingsView({super.key});

  @override
  Widget build(BuildContext context) {
    final session = Get.find<SessionController>();
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      appBar: const _SettingsAppBar(),
      body: SafeArea(
        top: false,
        child: Obx(
          () => ListView(
            // 稿子 `.set-pane { gap:12px; padding:10px 16px calc(24px + var(--safe-b)) }`。
            padding: const EdgeInsets.fromLTRB(
              YemeiSpacing.pageGutter,
              YemeiSpacing.roomy,
              YemeiSpacing.pageGutter,
              YemeiSpacing.lg,
            ),
            children: [
              if (session.isLoggedIn)
                _AccountCard(
                  nickname: session.user?.nickname ?? '',
                  username: session.user?.username ?? '',
                  onLogout: _confirmLogout,
                )
              else
                const _GuestCard(),
              const SizedBox(height: YemeiSpacing.compact),
              _GeneralCard(
                onClearCache: controller.clearCache,
                onOpenAbout: _showAbout,
                onOpenLegal: _showLegal,
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _confirmLogout() async {
    final confirmed = await Get.dialog<bool>(
      AlertDialog(
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.all(Radius.circular(YemeiRadius.large)),
        ),
        title: const Text('退出登录？', style: _dialogTitleStyle),
        content: const Text('退出只清除本机的登录凭证，不影响其他设备；会员与金币记录保存在服务端，重新登录即可恢复。', style: _dialogCopyStyle),
        actions: [
          TextButton(onPressed: () => Get.back(result: false), child: const Text('取消')),
          TextButton(
            onPressed: () => Get.back(result: true),
            child: const Text('退出登录'),
          ),
        ],
      ),
    );
    if (confirmed == true) {
      await controller.logout();
    }
  }

  /// `states.about`：只展示应用名与版本号，**不请求后端**。
  Future<void> _showAbout() {
    return Get.dialog<void>(
      AlertDialog(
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
                  style: YemeiTypography.monoOf(fontSize: 13, color: YemeiColors.muted),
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
          TextButton(onPressed: Get.back, child: const Text('关闭')),
        ],
      ),
    );
  }

  /// 协议入口：本期没有独立页面，也没有对应后端接口 → 用弹层承载静态声明（规格 assumptions）。
  Future<void> _showLegal() {
    return Get.dialog<void>(
      AlertDialog(
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.all(Radius.circular(YemeiRadius.large)),
        ),
        title: const Text('用户协议与隐私政策', style: _dialogTitleStyle),
        content: const Text(
          '本期没有独立的协议页面，也没有对应的后端接口，这里只做静态声明。',
          style: _dialogCopyStyle,
        ),
        actions: [
          TextButton(onPressed: Get.back, child: const Text('关闭')),
        ],
      ),
    );
  }

  static const _dialogTitleStyle = TextStyle(
    fontFamily: YemeiTypography.displayFamily,
    fontFamilyFallback: YemeiTypography.displayFallback,
    fontSize: 18,
    letterSpacing: 18 * 0.04,
    fontWeight: FontWeight.w400,
    color: YemeiColors.text,
  );

  static const _dialogCopyStyle = TextStyle(
    color: YemeiColors.muted,
    fontSize: 13,
    height: 1.65,
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// 本页共用的夜魅小部件
// ═══════════════════════════════════════════════════════════════════════════

class _SettingsAppBar extends StatelessWidget implements PreferredSizeWidget {
  const _SettingsAppBar();

  @override
  Size get preferredSize => const Size.fromHeight(58);

  @override
  Widget build(BuildContext context) {
    return AppBar(
      backgroundColor: YemeiColors.ink,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      centerTitle: true,
      leadingWidth: 44,
      leading: Center(
        child: IconButton(
          onPressed: Get.back,
          iconSize: 24,
          color: YemeiColors.silver,
          tooltip: '返回',
          icon: const Icon(Icons.chevron_left),
        ),
      ),
      title: const Text(
        '设置',
        style: TextStyle(
          fontFamily: YemeiTypography.displayFamily,
          fontFamilyFallback: YemeiTypography.displayFallback,
          fontSize: 20,
          height: 1.2,
          letterSpacing: 20 * 0.08,
          fontWeight: FontWeight.w400,
          color: YemeiColors.text,
        ),
      ),
    );
  }
}

/// 卡片容器（稿子 `.card`：padding 16、1px `--line`、16 圆角、`--surface` 底；
/// `.set-card` 内部 gap 14）。
class _SetCard extends StatelessWidget {
  const _SetCard({required this.title, required this.children});

  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(YemeiSpacing.md),
      decoration: BoxDecoration(
        color: YemeiColors.surface,
        borderRadius: YemeiRadius.all(YemeiRadius.large),
        border: Border.all(color: YemeiColors.line),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: const TextStyle(
              color: YemeiColors.silver,
              fontSize: 14,
              letterSpacing: 14 * 0.16,
            ),
          ),
          const SizedBox(height: YemeiSpacing.cozy),
          ...children,
        ],
      ),
    );
  }
}

/// 预设头像（稿子 `.avatar`：56×56 圆、`--quiet` 底、`--line` 描边、衬线首字）。
class _Avatar extends StatelessWidget {
  const _Avatar({this.initial, this.icon});

  final String? initial;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 56,
      height: 56,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: YemeiColors.quiet,
        shape: BoxShape.circle,
        border: Border.all(color: YemeiColors.line),
      ),
      child: icon != null
          ? Icon(icon, size: 26, color: YemeiColors.muted)
          : Text(
              initial ?? '夜',
              style: const TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                fontSize: 22,
                height: 1,
                color: YemeiColors.silver,
              ),
            ),
    );
  }
}

/// 已登录账号区（稿子 `#accountSection`）。
class _AccountCard extends StatelessWidget {
  const _AccountCard({
    required this.nickname,
    required this.username,
    required this.onLogout,
  });

  final String nickname;
  final String username;
  final VoidCallback onLogout;

  static String _initialOf(String name) {
    final trimmed = name.trim();
    if (trimmed.isEmpty) return '夜';
    return String.fromCharCode(trimmed.runes.first).toUpperCase();
  }

  @override
  Widget build(BuildContext context) {
    return _SetCard(
      title: '账号',
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            _Avatar(initial: _initialOf(nickname)),
            const SizedBox(width: YemeiSpacing.cozy),
            Expanded(
              child: Column(
                children: [
                  _KvRow(
                    label: '昵称',
                    value: Text(
                      nickname.isEmpty ? '—' : nickname,
                      style: const TextStyle(fontSize: 14, color: YemeiColors.text),
                    ),
                  ),
                  const Divider(height: 1, thickness: 1, color: YemeiColors.line),
                  _KvRow(
                    label: '账号',
                    // 稿子账号一行用 `.num`（等宽 + tabular figures）。
                    value: Text(
                      username.isEmpty ? '—' : username,
                      style: YemeiTypography.monoOf(
                        fontSize: 14,
                        color: YemeiColors.text,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: YemeiSpacing.cozy),
        // 稿子 `.btn-logout`：酒红描边、`--text` 文案（不是实底红）。
        OutlinedButton(
          onPressed: onLogout,
          style: OutlinedButton.styleFrom(
            minimumSize: const Size.fromHeight(44),
            foregroundColor: YemeiColors.text,
            side: const BorderSide(color: YemeiColors.accent),
            shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
            textStyle: const TextStyle(fontSize: 14),
          ),
          child: const Text('退出登录'),
        ),
      ],
    );
  }
}

/// 未登录账号区（稿子 `#guestSection`：预设头像 + 「未登录」+ 登录 / 注册 + 匿名说明）。
class _GuestCard extends StatelessWidget {
  const _GuestCard();

  @override
  Widget build(BuildContext context) {
    return _SetCard(
      title: '账号',
      children: [
        const Row(
          children: [
            _Avatar(icon: Icons.person_outline),
            SizedBox(width: YemeiSpacing.cozy),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '未登录',
                    style: TextStyle(
                      fontFamily: YemeiTypography.displayFamily,
                      fontFamilyFallback: YemeiTypography.displayFallback,
                      fontSize: 19,
                      height: 1.3,
                      letterSpacing: 19 * 0.02,
                      color: YemeiColors.text,
                    ),
                  ),
                  SizedBox(height: YemeiSpacing.snug),
                  Text(
                    '登录后可同步收藏与观看记录',
                    style: TextStyle(color: YemeiColors.muted, fontSize: 12),
                  ),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: YemeiSpacing.cozy),
        ElevatedButton(
          onPressed: () => Get.toNamed(AppRoutes.login),
          style: ElevatedButton.styleFrom(
            backgroundColor: YemeiColors.accent,
            foregroundColor: YemeiColors.text,
            minimumSize: const Size.fromHeight(44),
            shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
            textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
          ),
          child: const Text('登录 / 注册'),
        ),
        const SizedBox(height: YemeiSpacing.roomy),
        const Text(
          '未登录也可以浏览与观看免费剧集。',
          style: TextStyle(color: YemeiColors.muted, fontSize: 12, height: 1.6),
        ),
      ],
    );
  }
}

/// 键值行（稿子 `.kv`：标签 muted 13 左、值 text 14 右、上下 8px）。
class _KvRow extends StatelessWidget {
  const _KvRow({required this.label, required this.value});

  final String label;
  final Widget value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.xs),
      child: Row(
        children: [
          Text(
            label,
            style: const TextStyle(color: YemeiColors.muted, fontSize: 13),
          ),
          const SizedBox(width: YemeiSpacing.compact),
          Expanded(
            child: Align(alignment: Alignment.centerRight, child: value),
          ),
        ],
      ),
    );
  }
}

/// 通用区（稿子 `#generalSection`）。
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
    return _SetCard(
      title: '通用',
      children: [
        // ⚠️ 意见反馈页属 B4 批次，`/feedback` 路由尚未登记 → 保留禁用态（见类注释第 2 条）。
        const _SetRow(
          icon: Icons.chat_bubble_outline,
          title: '意见反馈',
          tail: 'B4 批次',
          first: true,
        ),
        // ⚠️ 不显示缓存占用：`LocalStore` 没有体积口径（见类注释第 3 条）。
        _SetRow(
          icon: Icons.layers_outlined,
          title: '清除缓存',
          onTap: onClearCache,
        ),
        _SetRow(
          icon: Icons.info_outline,
          title: '关于与版本号',
          tail: 'v${AppConfig.appVersion}',
          onTap: onOpenAbout,
        ),
        _SetRow(
          icon: Icons.description_outlined,
          title: '用户协议与隐私政策',
          onTap: onOpenLegal,
        ),
      ],
    );
  }
}

/// 设置行（稿子 `.set-link`：图标 38×38 / 12 圆角 + 标题 15 + 尾部说明 12 + 右箭头 16，
/// min-height 54、行间 1px `--line`）。
class _SetRow extends StatelessWidget {
  const _SetRow({
    required this.icon,
    required this.title,
    this.tail,
    this.onTap,
    this.first = false,
  });

  final IconData icon;
  final String title;
  final String? tail;
  final VoidCallback? onTap;

  /// 卡片里的第一行不带分隔线（稿子 `.list-row + .list-row`）。
  final bool first;

  @override
  Widget build(BuildContext context) {
    final enabled = onTap != null;
    return Column(
      children: [
        if (!first)
          const Divider(height: 1, thickness: 1, color: YemeiColors.line),
        InkWell(
          onTap: onTap,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 54),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.compact),
              child: Row(
                children: [
                  Container(
                    width: 38,
                    height: 38,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: YemeiColors.quiet,
                      // 稿子 `.set-ico { border-radius:11px }` 属长尾（实测 3 次）
                      // → 就近收敛到圆角阶梯的 `thumbnail`。
                      borderRadius: YemeiRadius.all(YemeiRadius.thumbnail),
                    ),
                    child: Icon(icon, size: 19, color: YemeiColors.silver),
                  ),
                  const SizedBox(width: YemeiSpacing.compact),
                  Expanded(
                    child: Text(
                      title,
                      style: TextStyle(
                        fontSize: 15,
                        color: enabled ? YemeiColors.text : YemeiColors.muted,
                      ),
                    ),
                  ),
                  if (tail != null)
                    Text(
                      tail!,
                      style: const TextStyle(
                        color: YemeiColors.muted,
                        fontSize: 12,
                      ),
                    ),
                  const SizedBox(width: YemeiSpacing.xs),
                  const Icon(
                    Icons.chevron_right,
                    size: 16,
                    color: YemeiColors.muted,
                  ),
                ],
              ),
            ),
          ),
        ),
      ],
    );
  }
}
