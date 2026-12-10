import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../../core/theme/yemei_colors.dart';
import '../../../core/theme/yemei_radius.dart';
import '../../../core/theme/yemei_spacing.dart';
import '../../../core/theme/yemei_typography.dart';
import 'register_logic.dart';

/// 注册页视图 —— 对应 `specs/user_register.yaml`，视觉按 `design/od/user_register.html`。
///
/// ## 只改 view
/// `RegisterLogic` / `RegisterState` 一行未动：注册仍走真实 c01
/// `POST /api/user/auth/register`（注册即登录态），字段级错误绑定
/// （`20001`→用户名 / `20005`→密码 / `20007`→邀请码 / `20201`→昵称）与
/// `20008` 通道关闭态都由 logic 负责。
///
/// ## 与稿子的对齐
/// - 页头 `.intro`：`--accent-soft` 40% 渐隐底 + 衬线大字 + 一行 muted 引导。
/// - 表单：标签在上（可选字段带「可选」尾注）、密码带 44×44 显隐按钮与一行规则说明、
///   邀请码 mono + 大写 + 字距（预填时高亮）。
/// - 协议声明位 + 勾选；`notice` 提示条（限流 / 网络 / 整页错误）。
/// - `register_closed_notice`：关闭态（左对齐 state 块 + 「返回登录」主按钮）。
///
/// ## 两处需要你裁决的边界（已写入交付报告，未自行取舍）
/// 1. **协议勾选作为提交门**：规格 `states.initial` 只说「两个必填字段非空前禁用」，
///    而 `interactions` 的 preconditions 写了「用户协议已同意」，`open_questions` D13
///    仍把「是否强制勾选」列为**未定**。稿子把它实现成强制门 → 本 view 按
///    `interactions` + 稿子落地；如果你要「不勾也能提交」，这一处要回退。
/// 2. **`states.success` 的「我的邀请码」卡片未落地**：`RegisterLogic` 成功后直接
///    `Get.offAllNamed(shell)`，且 `RegisterState` 里没有 inviteCode 字段 —— 展示自己的
///    邀请码需要动 logic/state（本次红线）。规格 `states.success` 允许二选一
///    （「可直接展示自己的邀请码**或**引导进入首页」），当前走「引导进入首页」。
class RegisterView extends StatefulWidget {
  const RegisterView({super.key});

  @override
  State<RegisterView> createState() => _RegisterViewState();
}

class _RegisterViewState extends State<RegisterView> {
  final _usernameController = TextEditingController();
  final _passwordController = TextEditingController();
  final _nicknameController = TextEditingController();
  final _inviteController = TextEditingController();

  bool _obscure = true;
  bool _agreed = false;

  /// 来自分享链接的预填邀请码（规格 `entry_and_context.route_arguments.inviteCode`）。
  bool _inviteFromLink = false;

  RegisterLogic get _logic => Get.find<RegisterLogic>();

  @override
  void initState() {
    super.initState();
    final args = Get.arguments;
    if (args is Map) {
      final raw = args['inviteCode'];
      if (raw is String && raw.trim().isNotEmpty) {
        final code = raw.trim().toUpperCase();
        _inviteController.text = code;
        _logic.state.inviteCode.value = code;
        _inviteFromLink = true;
      }
    }
  }

  @override
  void dispose() {
    _usernameController.dispose();
    _passwordController.dispose();
    _nicknameController.dispose();
    _inviteController.dispose();
    super.dispose();
  }

  Future<void> _openTerms() async {
    final accepted = await Get.dialog<bool>(
      AlertDialog(
        title: const Text('用户协议与隐私政策'),
        content: const Text(
          '本期没有独立的协议页面，也没有对应的后端接口，这里只做静态声明：\n\n'
          '注册只采集用户名、密码、昵称与邀请码，用于登录、保存观看记录与收藏。',
        ),
        actions: [
          TextButton(onPressed: () => Get.back(result: false), child: const Text('关闭')),
          TextButton(
            onPressed: () => Get.back(result: true),
            child: const Text('我已阅读'),
          ),
        ],
      ),
    );
    if (accepted == true && mounted) {
      setState(() => _agreed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = _logic.state;
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      appBar: const _RegisterAppBar(),
      body: SafeArea(
        top: false,
        child: Obx(() {
          if (state.registerClosed.value) {
            return _ClosedNotice(message: state.errorMessage.value);
          }
          final submitting = state.submitting.value;
          return ListView(
            padding: EdgeInsets.zero,
            children: [
              const _Intro(),
              Padding(
                // 稿子 `.form-wrap { padding:2px 24px calc(28px + var(--safe-b)) }`。
                padding: const EdgeInsets.fromLTRB(
                  YemeiSpacing.lg,
                  YemeiSpacing.hair,
                  YemeiSpacing.lg,
                  YemeiSpacing.xl,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _FieldLabel('用户名'),
                    const SizedBox(height: YemeiSpacing.snug),
                    TextField(
                      controller: _usernameController,
                      onChanged: (v) => state.username.value = v,
                      enabled: !submitting,
                      maxLength: 24,
                      style: const TextStyle(fontSize: 15, color: YemeiColors.text),
                      decoration: _registerInput(
                        hint: '用于登录，注册后不可修改',
                        hasError: state.fieldErrors['username'] != null,
                      ),
                    ),
                    if (state.fieldErrors['username'] != null) ...[
                      _FieldError(state.fieldErrors['username']!),
                      const SizedBox(height: YemeiSpacing.md),
                    ] else
                      const SizedBox(height: YemeiSpacing.xs),

                    // ── 密码（遮蔽 + 显隐切换 + 一行规则说明）──
                    _FieldLabel('密码'),
                    const SizedBox(height: YemeiSpacing.snug),
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            controller: _passwordController,
                            onChanged: (v) => state.password.value = v,
                            enabled: !submitting,
                            obscureText: _obscure,
                            autofillHints: const [AutofillHints.newPassword],
                            style: const TextStyle(fontSize: 15, color: YemeiColors.text),
                            decoration: _registerInput(
                              hint: '设置登录密码',
                              hasError: state.fieldErrors['password'] != null,
                            ),
                          ),
                        ),
                        const SizedBox(width: YemeiSpacing.xs),
                        _RevealButton(
                          active: !_obscure,
                          enabled: !submitting,
                          onTap: () => setState(() => _obscure = !_obscure),
                        ),
                      ],
                    ),
                    const SizedBox(height: YemeiSpacing.snug),
                    const _FieldHint('至少 8 位，不能全是数字'),
                    if (state.fieldErrors['password'] != null) ...[
                      const SizedBox(height: YemeiSpacing.snug),
                      _FieldError(state.fieldErrors['password']!),
                    ],
                    const SizedBox(height: YemeiSpacing.md),

                    // ── 昵称（可选）──
                    const _FieldLabel('昵称', optional: true),
                    const SizedBox(height: YemeiSpacing.snug),
                    TextField(
                      controller: _nicknameController,
                      onChanged: (v) => state.nickname.value = v,
                      enabled: !submitting,
                      maxLength: 20,
                      style: const TextStyle(fontSize: 15, color: YemeiColors.text),
                      decoration: _registerInput(
                        hint: '不填也可以',
                        hasError: state.fieldErrors['nickname'] != null,
                      ),
                    ),
                    const SizedBox(height: YemeiSpacing.snug),
                    const _FieldHint('留空时由服务端生成，如「用户1234」'),
                    if (state.fieldErrors['nickname'] != null) ...[
                      const SizedBox(height: YemeiSpacing.snug),
                      _FieldError(state.fieldErrors['nickname']!),
                    ],
                    const SizedBox(height: YemeiSpacing.md),

                    // ── 邀请码（可选；来自分享链接时预填并高亮）──
                    const _FieldLabel('邀请码', optional: true),
                    const SizedBox(height: YemeiSpacing.snug),
                    TextField(
                      controller: _inviteController,
                      onChanged: (v) => state.inviteCode.value = v,
                      enabled: !submitting,
                      maxLength: 6,
                      textCapitalization: TextCapitalization.characters,
                      style: const TextStyle(
                        fontFamily: YemeiTypography.monoFamily,
                        fontFamilyFallback: YemeiTypography.monoFallback,
                        fontSize: 15,
                        letterSpacing: 15 * 0.14,
                        color: YemeiColors.text,
                      ),
                      decoration: _registerInput(
                        hint: '6 位邀请码',
                        hasError: state.fieldErrors['inviteCode'] != null,
                        prefilled: _inviteFromLink,
                      ),
                    ),
                    const SizedBox(height: YemeiSpacing.snug),
                    _FieldHint(
                      _inviteFromLink
                          ? '已从分享链接带入，提交时会校验'
                          : '朋友分享的 6 位邀请码，字符里没有 0/O/1/I/L',
                      highlighted: _inviteFromLink,
                    ),
                    if (state.fieldErrors['inviteCode'] != null) ...[
                      const SizedBox(height: YemeiSpacing.snug),
                      _FieldError(state.fieldErrors['inviteCode']!),
                    ],
                    const SizedBox(height: YemeiSpacing.md),

                    // ── 协议声明位（静态声明 + 勾选）──
                    _AgreeRow(
                      agreed: _agreed,
                      enabled: !submitting,
                      onChanged: (v) => setState(() => _agreed = v),
                      onOpenTerms: _openTerms,
                    ),

                    // ── 整页提示条（限流 / 网络异常 / 其它业务失败的服务端 message）──
                    if (state.errorMessage.value != null) ...[
                      const SizedBox(height: YemeiSpacing.md),
                      _NoticeBar(state.errorMessage.value!),
                    ],

                    const SizedBox(height: YemeiSpacing.md),
                    _SubmitButton(
                      loading: submitting,
                      // 规格 `interactions` 的 preconditions：两字段非空 + 已同意协议。
                      onPressed: (state.canSubmit && _agreed) ? _logic.submit : null,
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
// 本页共用的夜魅小部件
// ═══════════════════════════════════════════════════════════════════════════

class _RegisterAppBar extends StatelessWidget implements PreferredSizeWidget {
  const _RegisterAppBar();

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
        '注册',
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

/// 页头（稿子 `.intro`：`--accent-soft` 40% → transparent 的 180° 渐变 + 衬线标题 + 引导）。
class _Intro extends StatelessWidget {
  const _Intro();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      // 稿子 `background:linear-gradient(180deg, color-mix(in oklch, var(--accent-soft) 40%, transparent), transparent)`：
      // 与 `transparent` 混色 = 原色 + 40% alpha（预乘插值），故取 `accentSoft` 40% 透明度，不新造色。
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [
            YemeiColors.accentSoft.withValues(alpha: 0.4),
            Colors.transparent,
          ],
        ),
      ),
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.lg,
        YemeiSpacing.md,
        YemeiSpacing.lg,
        YemeiSpacing.lg,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            '先留下一个名字，\n好戏才开始',
            style: TextStyle(
              fontFamily: YemeiTypography.displayFamily,
              fontFamilyFallback: YemeiTypography.displayFallback,
              // 稿子 `.intro h2 { font-size:29px }`：`YemeiTypography` 没有 29 档
              // （最近的是 pageTitleSize 32），保持稿值，已在报告里标注。
              fontSize: 29,
              height: 1.22,
              letterSpacing: 29 * 0.02,
              color: YemeiColors.text,
            ),
          ),
          const SizedBox(height: YemeiSpacing.roomy),
          const Text(
            '注册后观看记录与收藏会一直留着，换设备也找得回来。',
            style: TextStyle(color: YemeiColors.muted, fontSize: 13, height: 1.65),
          ),
        ],
      ),
    );
  }
}

/// 字段标签（可选字段带「可选」尾注，稿子 `.optional`：silver 11px）。
class _FieldLabel extends StatelessWidget {
  const _FieldLabel(this.text, {this.optional = false});

  final String text;
  final bool optional;

  @override
  Widget build(BuildContext context) {
    if (!optional) {
      return Text(
        text,
        style: const TextStyle(color: YemeiColors.muted, fontSize: 13),
      );
    }
    return Row(
      children: [
        Text(
          text,
          style: const TextStyle(color: YemeiColors.muted, fontSize: 13),
        ),
        const SizedBox(width: YemeiSpacing.snug),
        const Text(
          '可选',
          style: TextStyle(color: YemeiColors.silver, fontSize: 11),
        ),
      ],
    );
  }
}

/// 字段说明（稿子 `.field .hint`：muted 12px）。
class _FieldHint extends StatelessWidget {
  const _FieldHint(this.text, {this.highlighted = false});

  final String text;
  final bool highlighted;

  @override
  Widget build(BuildContext context) {
    return Text(
      text,
      style: TextStyle(
        color: highlighted ? YemeiColors.silver : YemeiColors.muted,
        fontSize: 12,
        height: 1.5,
      ),
    );
  }
}

/// 字段级错误（稿子 `.field .error`：`--text` 12px + `--accent-hover` 圆点）。
///
/// ⚠️ 文案只来自服务端 message（logic 写入 `state.fieldErrors`）。
class _FieldError extends StatelessWidget {
  const _FieldError(this.message);

  final String message;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text(
          '·',
          style: TextStyle(color: YemeiColors.accentHover, fontSize: 12),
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

/// 44×44 密码显隐按钮（稿子 `.reveal` = `.icon-btn`：12 圆角、`--silver`、按下态 `--text`）。
class _RevealButton extends StatelessWidget {
  const _RevealButton({
    required this.active,
    required this.enabled,
    required this.onTap,
  });

  final bool active;
  final bool enabled;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: active ? '隐藏密码' : '显示密码',
      child: InkWell(
        onTap: enabled ? onTap : null,
        borderRadius: YemeiRadius.card,
        child: SizedBox(
          width: 44,
          height: 44,
          child: Icon(
            active ? Icons.visibility_off_outlined : Icons.visibility_outlined,
            size: 20,
            color: active ? YemeiColors.text : YemeiColors.silver,
          ),
        ),
      ),
    );
  }
}

/// 协议声明位：勾选（22×22，`--accent`）+ 声明文案 + 两个可点开的协议链。
class _AgreeRow extends StatelessWidget {
  const _AgreeRow({
    required this.agreed,
    required this.enabled,
    required this.onChanged,
    required this.onOpenTerms,
  });

  final bool agreed;
  final bool enabled;
  final ValueChanged<bool> onChanged;
  final VoidCallback onOpenTerms;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: YemeiSpacing.roomy),
          child: SizedBox(
            width: 22,
            height: 22,
            child: Checkbox(
              value: agreed,
              onChanged: enabled ? (v) => onChanged(v ?? false) : null,
              activeColor: YemeiColors.accent,
              checkColor: YemeiColors.text,
              side: const BorderSide(color: YemeiColors.line),
              materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
              visualDensity: VisualDensity.compact,
            ),
          ),
        ),
        const SizedBox(width: YemeiSpacing.roomy),
        // 稿子把勾选框与声明放在同一个 `<label>` 里：点声明任意处 = 勾选；
        // 两个协议名是可点开的链接（无独立页面 → 弹层承载，见规格 assumptions）。
        Expanded(
          child: GestureDetector(
            onTap: enabled ? () => onChanged(!agreed) : null,
            behavior: HitTestBehavior.opaque,
            child: Wrap(
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                const Text('我已阅读并同意', style: _copyStyle),
                GestureDetector(
                  onTap: enabled ? onOpenTerms : null,
                  child: const Text('《用户协议》', style: _linkStyle),
                ),
                const Text('与', style: _copyStyle),
                GestureDetector(
                  onTap: enabled ? onOpenTerms : null,
                  child: const Text('《隐私政策》', style: _linkStyle),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  static const _copyStyle = TextStyle(
    color: YemeiColors.muted,
    fontSize: 12,
    height: 1.7,
  );

  static const _linkStyle = TextStyle(
    color: YemeiColors.silver,
    fontSize: 12,
    height: 1.7,
    decoration: TextDecoration.underline,
    decorationColor: YemeiColors.accentHover,
  );
}

/// `notice` 提示条（稿子：1px `--line` + 左侧 2px `--accent-hover` + `--surface` 底）。
class _NoticeBar extends StatelessWidget {
  const _NoticeBar(this.message);

  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: YemeiSpacing.cozy,
        vertical: YemeiSpacing.compact,
      ),
      decoration: const BoxDecoration(
        color: YemeiColors.surface,
        borderRadius: YemeiRadius.card,
        border: Border(
          top: BorderSide(color: YemeiColors.line),
          right: BorderSide(color: YemeiColors.line),
          bottom: BorderSide(color: YemeiColors.line),
          left: BorderSide(color: YemeiColors.accentHover, width: 2),
        ),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 7,
            height: 7,
            margin: const EdgeInsets.only(top: YemeiSpacing.snug),
            decoration: const BoxDecoration(
              color: YemeiColors.accentHover,
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: YemeiSpacing.xs),
          Expanded(
            child: Text(
              message,
              style: const TextStyle(
                color: YemeiColors.text,
                fontSize: 13,
                height: 1.55,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 提交按钮（稿子 `.actions .btn { min-height:50px }`，加载中并入 18px spinner）。
class _SubmitButton extends StatelessWidget {
  const _SubmitButton({required this.loading, required this.onPressed});

  final bool loading;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return ElevatedButton(
      onPressed: onPressed,
      style: ElevatedButton.styleFrom(
        backgroundColor: YemeiColors.accent,
        foregroundColor: YemeiColors.text,
        disabledBackgroundColor: YemeiColors.accentSoft,
        disabledForegroundColor: YemeiColors.muted,
        minimumSize: const Size.fromHeight(50),
        shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
        textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
      ),
      child: loading
          ? const Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: YemeiColors.text,
                    backgroundColor: YemeiColors.quiet,
                  ),
                ),
                SizedBox(width: YemeiSpacing.xs),
                Text('注册中…'),
              ],
            )
          : const Text('注册'),
    );
  }
}

/// `register_closed_notice`（服务端 `20008`）：左对齐 state 块 + 「返回登录」。
class _ClosedNotice extends StatelessWidget {
  const _ClosedNotice({this.message});

  final String? message;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(
        YemeiSpacing.lg,
        YemeiSpacing.roomy,
        YemeiSpacing.lg,
        YemeiSpacing.xl,
      ),
      children: [
        const Icon(Icons.error_outline, size: 34, color: YemeiColors.muted),
        const SizedBox(height: YemeiSpacing.compact),
        const Text(
          '注册通道暂时关闭',
          style: TextStyle(
            fontSize: 17,
            letterSpacing: 17 * 0.04,
            color: YemeiColors.text,
          ),
        ),
        const SizedBox(height: YemeiSpacing.compact),
        Text(
          message ?? '当前暂未开放新账号注册，请稍后再来。',
          style: const TextStyle(color: YemeiColors.muted, fontSize: 13, height: 1.65),
        ),
        const SizedBox(height: YemeiSpacing.lg),
        ElevatedButton(
          onPressed: Get.back,
          style: ElevatedButton.styleFrom(
            backgroundColor: YemeiColors.accent,
            foregroundColor: YemeiColors.text,
            minimumSize: const Size.fromHeight(50),
            shape: const RoundedRectangleBorder(borderRadius: YemeiRadius.card),
            textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
          ),
          child: const Text('返回登录'),
        ),
      ],
    );
  }
}

/// 输入框样式（稿子 `.input`：min-height 48、padding 12/14、`--line` 1px、12 圆角、
/// `--surface` 底、15px；错误态描边 `--accent-hover`；预填态描边 `--accent` + 浅酒底）。
InputDecoration _registerInput({
  required String hint,
  bool hasError = false,
  bool prefilled = false,
}) {
  final Color borderColor = hasError
      ? YemeiColors.accentHover
      : (prefilled ? YemeiColors.accent : YemeiColors.line);
  OutlineInputBorder border(Color color) =>
      OutlineInputBorder(borderRadius: YemeiRadius.card, borderSide: BorderSide(color: color));
  return InputDecoration(
    hintText: hint,
    hintStyle: const TextStyle(color: YemeiColors.muted, fontSize: 15),
    filled: true,
    // 稿子预填态：`color-mix(in oklch, var(--accent-soft) 58%, var(--surface))`
    // → 不新造色，用已登记的 `--accent-soft`。
    fillColor: prefilled ? YemeiColors.accentSoft : YemeiColors.surface,
    counterText: '',
    contentPadding: const EdgeInsets.symmetric(
      horizontal: YemeiSpacing.cozy,
      vertical: YemeiSpacing.compact,
    ),
    constraints: const BoxConstraints(minHeight: 48),
    border: border(borderColor),
    enabledBorder: border(borderColor),
    focusedBorder: border(prefilled ? YemeiColors.accentHover : YemeiColors.silver),
    errorBorder: border(YemeiColors.accentHover),
    focusedErrorBorder: border(YemeiColors.accentHover),
  );
}
