import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../../core/constants/app_config.dart';
import '../../../core/router/app_routes.dart';
import '../../../core/theme/yemei_colors.dart';
import '../../../core/theme/yemei_radius.dart';
import '../../../core/theme/yemei_spacing.dart';
import '../../../core/theme/yemei_typography.dart';
import 'login_logic.dart';

/// 登录页视图 —— 对应 `specs/user_login.yaml`，视觉按 `design/od/user_login.html`。
///
/// ## 只改 view
/// `LoginLogic` / `LoginState` 一行未动：登录仍然走真实 c01 `POST /api/user/auth/login`，
/// 提交态、`20002/20004/20005/429` 分支、`redirect` 回跳全部由 logic 负责。
///
/// ## view 侧保留的两个既有约定（别改）
/// - 用 `TextEditingController` 存值，是为了满足规格「`20002` 时保留 username、
///   **清空 password**」（`LoginState.clearPasswordNext`）。
/// - 密码永不预填。
///
/// ## 与稿子的对齐
/// - 顶栏：44×44 返回位 + 居中衬线标题（稿子 `.appbar h1` 20px/.08em）。
/// - 品牌区：衬线大字 + 一行 muted 说明（`.login-brand`）。
/// - 表单：字段标签在上（muted 13）、输入框 `--surface` 底 + 12 圆角 + 1px `--line`，
///   密码框右侧 44×44 显隐按钮；服务端 message 渲染在密码字段下方（稿子 `#formError`）。
/// - 次级入口：注册（ghost）+ 分隔线 + 「先逛逛 / 匿名浏览免费内容」双行按钮。
///
/// ⚠️ 稿子 `.input:focus { background:var(--raised) }` 的**底色变化**没做：
/// Material 的 `InputDecoration` 无法按焦点态改 `fillColor`，只落地了 `focusedBorder`
/// （`--silver`）。已写入交付报告的「无法自验 / 未实现」清单。
///
/// ⚠️ 规格 `states.error_throttled`（429 后**临时禁用提交**）未落地：`LoginState` 里
/// 没有冷却期字段，而 logic/state 属本次红线不许动 —— 当前只呈现限流文案。
class LoginView extends StatefulWidget {
  const LoginView({super.key});

  @override
  State<LoginView> createState() => _LoginViewState();
}

class _LoginViewState extends State<LoginView> {
  final _usernameController = TextEditingController();
  final _passwordController = TextEditingController();
  bool _obscure = true;

  LoginLogic get _logic => Get.find<LoginLogic>();

  @override
  void dispose() {
    _usernameController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    await _logic.submit();
    if (_logic.state.clearPasswordNext.value) {
      _passwordController.clear();
      _logic.state.clearPasswordNext.value = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      appBar: _YemeiAppBar(title: '登录', onBack: Get.back),
      body: SafeArea(
        top: false,
        // 整页一个 `Obx`：`submitting`（字段临时禁用）、`canSubmit`（按钮可用态）、
        // `errorMessage`（服务端 message 位）都由它驱动。
        child: Obx(() {
          final state = _logic.state;
          return ListView(
            // 稿子 `.login-pane { gap:26px; padding:12px 20px calc(28px + safe-b) }`：
            // 26 → `lg`、12 → `compact`、左右 20 → `pageGutter`、28 → `xl`（yemei_spacing 收敛判据）。
            padding: const EdgeInsets.fromLTRB(
              YemeiSpacing.pageGutter,
              YemeiSpacing.compact,
              YemeiSpacing.pageGutter,
              YemeiSpacing.xl,
            ),
            children: [
              const _Brand(),
              const SizedBox(height: YemeiSpacing.lg),
              // ── 表单 ──
              _FieldLabel('用户名'),
              const SizedBox(height: YemeiSpacing.snug),
              TextField(
                controller: _usernameController,
                onChanged: (v) => state.username.value = v,
                enabled: !state.submitting.value,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.username],
                style: const TextStyle(fontSize: 15, color: YemeiColors.text),
                decoration: _inputDecoration(hint: '请输入用户名'),
              ),
              const SizedBox(height: YemeiSpacing.md),
              _FieldLabel('密码'),
              const SizedBox(height: YemeiSpacing.snug),
              TextField(
                controller: _passwordController,
                onChanged: (v) => state.password.value = v,
                enabled: !state.submitting.value,
                obscureText: _obscure,
                onSubmitted: (_) => _submit(),
                autofillHints: const [AutofillHints.password],
                style: const TextStyle(fontSize: 15, color: YemeiColors.text),
                decoration: _inputDecoration(
                  hint: '请输入密码',
                  hasError: state.errorMessage.value != null,
                  suffixIcon: _IconButton44(
                    icon: _obscure
                        ? Icons.visibility_outlined
                        : Icons.visibility_off_outlined,
                    semanticLabel: _obscure ? '显示密码' : '隐藏密码',
                    active: !_obscure,
                    onTap: () => setState(() => _obscure = !_obscure),
                  ),
                ),
              ),
              // 稿子把服务端 message 渲染在密码字段内（`#formError`，12px `--text` + 酒红点）。
              // ⚠️ **必须恒为 1 个 child**（不可见时 `SizedBox.shrink()`），不要改回
              // `if (...) ...[]` 的条件展开 —— 见 `_ServerErrorSlot` 的类注释。
              _ServerErrorSlot(message: state.errorMessage.value),
              const SizedBox(height: YemeiSpacing.lg),
              _PrimaryButton(
                label: '登录',
                loadingLabel: '登录中',
                loading: state.submitting.value,
                onPressed: state.canSubmit ? _submit : null,
              ),
              // ── 次级入口 ──
              const SizedBox(height: YemeiSpacing.cozy),
              OutlinedButton(
                onPressed: () => Get.toNamed(AppRoutes.register),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size.fromHeight(44),
                  foregroundColor: YemeiColors.silver,
                  side: const BorderSide(color: Colors.transparent),
                  shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
                  textStyle: const TextStyle(fontSize: 14),
                ),
                child: const Text('还没有账号？注册新账号'),
              ),
              const Divider(height: YemeiSpacing.cozy * 2, thickness: 1),
              // D4 已定：匿名可看免费内容 —— 登录不是进门条件，必须给「先逛逛」出口。
              OutlinedButton(
                onPressed: _logic.skip,
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size.fromHeight(56),
                  foregroundColor: YemeiColors.text,
                  side: const BorderSide(color: YemeiColors.line),
                  shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
                  padding: const EdgeInsets.symmetric(vertical: YemeiSpacing.xs),
                ),
                child: const Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text('先逛逛', style: TextStyle(fontSize: 14)),
                    SizedBox(height: 3),
                    Text(
                      '匿名浏览免费内容',
                      style: TextStyle(fontSize: 11, color: YemeiColors.muted),
                    ),
                  ],
                ),
              ),
            ],
          );
        }),
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 本页共用的夜魅小部件（只放本文件，避免跨模块共享）
// ═══════════════════════════════════════════════════════════════════════════

/// 顶栏：44×44 返回位 + 居中衬线标题（稿子 kit 的 `.appbar`）。
class _YemeiAppBar extends StatelessWidget implements PreferredSizeWidget {
  const _YemeiAppBar({required this.title, this.onBack});

  final String title;
  final VoidCallback? onBack;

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
      leading: onBack == null
          ? null
          : Center(
              child: IconButton(
                onPressed: onBack,
                iconSize: 24,
                color: YemeiColors.silver,
                tooltip: '返回',
                icon: const Icon(Icons.chevron_left),
              ),
            ),
      title: Text(
        title,
        style: const TextStyle(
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

/// 品牌区（稿子 `.login-brand`：衬线大字 + 一行说明）。
class _Brand extends StatelessWidget {
  const _Brand();

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: YemeiSpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            AppConfig.appName,
            style: const TextStyle(
              fontFamily: YemeiTypography.displayFamily,
              fontFamilyFallback: YemeiTypography.displayFallback,
              fontSize: 32,
              height: 1.1,
              letterSpacing: 32 * 0.22,
              color: YemeiColors.text,
            ),
          ),
          const SizedBox(height: YemeiSpacing.roomy),
          const Text(
            '登录后继续刚才被打断的操作，收藏与观看记录跟着账号走。',
            style: TextStyle(
              color: YemeiColors.muted,
              fontSize: 13,
              height: 1.65,
            ),
          ),
        ],
      ),
    );
  }
}

/// 字段标签（稿子 `.field label`：muted 13px）。
class _FieldLabel extends StatelessWidget {
  const _FieldLabel(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return Text(
      text,
      style: const TextStyle(color: YemeiColors.muted, fontSize: 13),
    );
  }
}

/// 服务端 message 位的**占位壳**：有文案时渲染 `_ServerError`，没有时也占一个零高 child。
///
/// ## 为什么不能直接写 `if (...) ...[SizedBox, _ServerError]`
/// `ListView` 的 children **没有 key 时按 index 复用 Element**（`Widget.canUpdate` 只比
/// `runtimeType` + `key`）。条件展开成 0/2 个 child 会让后面每个 child 的 index 整体平移，
/// 于是「先逛逛」那颗 `OutlinedButton`（`styleFrom` 里**没有** textStyle → 落到 M3 默认
/// `Theme.of(context).textTheme.labelLarge`，`inherit: false`）会被**就地更新**成
/// 「还没有账号？注册新账号」那颗（`textStyle: TextStyle(fontSize: 14)`，`inherit: true`）。
/// 同一个 Element 里 `Material` 的 `AnimatedDefaultTextStyle` 随即在这两个 TextStyle 之间
/// 插值，debug 下直接断言失败（线上表现为登录页红屏 / 日志刷屏）：
///
/// ```
/// Failed to interpolate TextStyles with different inherit values.
/// The relevant error-causing widget was:
///   OutlinedButton ...login_view.dart:138:15
/// ```
///
/// 保持 child 数恒定 → 没有 index 平移 → 没有跨按钮复用，问题从根上消失。
/// 布局与「没有这一块」逐像素一致：不可见时 `SizedBox.shrink()` 高度为 0、不带间距，
/// 可见时间距仍是原来的 `snug`（12）。
/// 回归用例：`test/modules/auth/login_view_test.dart`。
class _ServerErrorSlot extends StatelessWidget {
  const _ServerErrorSlot({required this.message});

  /// `null` = 没有服务端文案（此时只占位，不渲染任何可见内容）。
  final String? message;

  @override
  Widget build(BuildContext context) {
    final String? text = message;
    if (text == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: YemeiSpacing.snug),
      child: _ServerError(text),
    );
  }
}

/// 服务端 message 位（稿子 `.field .error`：`--text` 12px，前面一个 `--accent-hover` 圆点）。
///
/// ⚠️ 文案**只来自服务端**（`LoginLogic` 写入 `errorMessage`），view 不自造错误文案。
class _ServerError extends StatelessWidget {
  const _ServerError(this.message);

  final String message;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Padding(
          padding: EdgeInsets.only(top: 1),
          child: Text(
            '·',
            style: TextStyle(color: YemeiColors.accentHover, fontSize: 12),
          ),
        ),
        const SizedBox(width: YemeiSpacing.snug),
        Expanded(
          child: Text(
            message,
            style: const TextStyle(
              color: YemeiColors.text,
              fontSize: 12,
              height: 1.55,
            ),
          ),
        ),
      ],
    );
  }
}

/// 44×44 图标按钮（稿子 `.pw-toggle`：圆角 10px、`--silver`、按下态 `--text`）。
class _IconButton44 extends StatelessWidget {
  const _IconButton44({
    required this.icon,
    required this.semanticLabel,
    required this.onTap,
    this.active = false,
  });

  final IconData icon;
  final String semanticLabel;
  final VoidCallback onTap;
  final bool active;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: semanticLabel,
      child: InkWell(
        onTap: onTap,
        borderRadius: YemeiRadius.all(YemeiRadius.thumbnail),
        child: SizedBox(
          width: 44,
          height: 44,
          child: Icon(
            icon,
            size: 20,
            color: active ? YemeiColors.text : YemeiColors.silver,
          ),
        ),
      ),
    );
  }
}

/// 主按钮（稿子 `.btn .btn-primary .btn-block`：min-height 44、14px、12 圆角 + 18px spinner）。
class _PrimaryButton extends StatelessWidget {
  const _PrimaryButton({
    required this.label,
    required this.loadingLabel,
    required this.loading,
    required this.onPressed,
  });

  final String label;
  final String loadingLabel;
  final bool loading;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return ElevatedButton(
      onPressed: onPressed,
      style: ElevatedButton.styleFrom(
        backgroundColor: YemeiColors.accent,
        foregroundColor: YemeiColors.text,
        // 稿子 `.btn-primary[disabled]` 是「accent 42% 混 ink」的暗酒底；
        // 不新造色，取已登记的「选中态浅酒底」`--accent-soft`。
        disabledBackgroundColor: YemeiColors.accentSoft,
        disabledForegroundColor: YemeiColors.muted,
        minimumSize: const Size.fromHeight(44),
        shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
        textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
      ),
      child: loading
          ? Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: YemeiColors.text,
                    backgroundColor: YemeiColors.quiet,
                  ),
                ),
                const SizedBox(width: YemeiSpacing.xs),
                Text(loadingLabel),
              ],
            )
          : Text(label),
    );
  }
}

/// 输入框样式（稿子 `.input`：min-height 48、padding 12/14、`--line` 1px、12 圆角、
/// `--surface` 底、15px；`:focus` 描边 `--silver`；`.has-error` 描边 `--accent-hover`）。
InputDecoration _inputDecoration({
  required String hint,
  Widget? suffixIcon,
  bool hasError = false,
}) {
  OutlineInputBorder border(Color color) =>
      OutlineInputBorder(borderRadius: YemeiRadius.card, borderSide: BorderSide(color: color));
  return InputDecoration(
    hintText: hint,
    hintStyle: const TextStyle(color: YemeiColors.muted, fontSize: 15),
    filled: true,
    fillColor: YemeiColors.surface,
    suffixIcon: suffixIcon,
    contentPadding: const EdgeInsets.symmetric(
      horizontal: YemeiSpacing.cozy,
      vertical: YemeiSpacing.compact,
    ),
    constraints: const BoxConstraints(minHeight: 48),
    border: border(YemeiColors.line),
    enabledBorder: border(hasError ? YemeiColors.accentHover : YemeiColors.line),
    focusedBorder: border(YemeiColors.silver),
    errorBorder: border(YemeiColors.accentHover),
    focusedErrorBorder: border(YemeiColors.accentHover),
  );
}
