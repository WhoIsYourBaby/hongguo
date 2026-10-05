import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/constants/app_config.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import '../../core/theme/yemei_typography.dart';

/// 启动页视图 —— 对应 `specs/app_splash.yaml`，视觉按 `design/od/app_splash.html`。
///
/// ## 只改 view
/// `SplashLogic`（`onReady → boot()`，本地无 token 不请求接口 / 静默校验 / 静默清 token）
/// 一行未动 —— 这是当前唯一真联调的链路之一。
///
/// ## 与稿子的对齐
/// - `brand_area`：稿子主态是「本地品牌图满屏铺 + 底部压暗 veil」；`no_assets_fallback`
///   是「纯色 `--ink` 底 + 衬线应用名 + 76×2 酒红短线」。
///   ⚠️ 本仓库 `pubspec.yaml` **没有声明任何 assets**（也没有 `assets/` 目录），
///   即稿子引用的 `assets/splash-art.jpg` 不存在 → 规格 `data_model` 允许「本地静态品牌图
///   **或纯色背景**」，因此这里落地的是**降级态**（也是规格 `no_assets_fallback` 要求的
///   「不出现破图、不白屏」）。补静态图需要改 `pubspec.yaml`，属我的写域之外。
/// - `status_indicator`：规格要求「仅在静默校验耗时超过阈值时」出现。view 侧用一个
///   定时器近似（阈值取值与理由见 [_SplashViewState._statusDelay]）；匿名冷启动时 logic 会
///   立即离开本页，定时器随 `dispose` 取消，所以不会误闪。
/// - ⚠️ 稿子里的那行 toast（「已恢复登录态，进入推荐流」）**刻意不实现**：
///   它是静态 HTML 无法真跳转时的替代表达；真机去向由 `SplashLogic.boot()` 的路由承担。
class SplashView extends StatefulWidget {
  const SplashView({super.key});

  @override
  State<SplashView> createState() => _SplashViewState();
}

class _SplashViewState extends State<SplashView> {
  /// 稿子 `:root` 的品牌名竖排字距：`.splash-mark { letter-spacing:.16em }`。
  static const double _markFontSize = 42;
  static const double _markLetterSpacing = _markFontSize * 0.16;

  /// 加载指示的等待阈值。
  ///
  /// ⚠️ **刻意不用稿子的 400ms**（稿子 `STATUS_THRESHOLD_MS = 400`）：
  /// - 规格只写「仅在静默校验耗时超过阈值时」，**没有固定这个数值**，实现侧自定；
  /// - GetX 的默认路由转场是 **300ms**（`root_controller.dart:18`），而 Flutter 的
  ///   `pushAndRemoveUntil` 要**等新路由动画结束才 dispose 被移除的页**。400ms 的阈值
  ///   会落在转场尾巴里 → 加载指示在启动页正要消失时闪一下，且会让
  ///   `test/modules/splash_boot_test.dart` 的 `pumpAndSettle` 撞上
  ///   「无限循环的 CircularProgressIndicator 永不 settle」。
  /// - 取 800ms（> 转场 300ms 且留足余量）：既要保证真机上「等得久才给反馈」，
  ///   也要保证转场期间定时器一定已经被 `dispose` 取消。
  ///   ✅ **已由 Lead 复核保留**（task-9 裁定第 4 条：规格未固定该数值，800ms 是有依据的
  ///   工程选择；最终验收会留意 `splash_boot_test`）。
  static const Duration _statusDelay = Duration(milliseconds: 800);

  Timer? _statusTimer;
  bool _showStatus = false;

  @override
  void initState() {
    super.initState();
    _statusTimer = Timer(_statusDelay, () {
      if (!mounted) return;
      setState(() => _showStatus = true);
    });
  }

  @override
  void dispose() {
    _statusTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: Stack(
        children: [
          const Positioned.fill(child: _BrandArea()),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: SafeArea(
              top: false,
              child: Padding(
                // 稿子：`bottom: calc(48px + var(--safe-b))`、左右 24px。
                padding: const EdgeInsets.only(
                  left: YemeiSpacing.lg,
                  right: YemeiSpacing.lg,
                  bottom: YemeiSpacing.xxl,
                ),
                child: _StatusIndicator(visible: _showStatus),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// `brand_area` + `no_assets_fallback`：纯色底（`--ink`）+ 衬线应用名 + 酒红短线。
class _BrandArea extends StatelessWidget {
  const _BrandArea();

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        // 稿子 `.splash-fallback { gap:20px; padding:0 32px }`：
        // 20 → 间距刻度 `lg`（yemei_spacing.dart 的收敛判据），左右 32 = `xl`。
        padding: const EdgeInsets.symmetric(horizontal: YemeiSpacing.xl),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              AppConfig.appName,
              textAlign: TextAlign.center,
              style: const TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                fontSize: _SplashViewState._markFontSize,
                letterSpacing: _SplashViewState._markLetterSpacing,
                color: YemeiColors.text,
              ),
            ),
            const SizedBox(height: YemeiSpacing.lg),
            Container(
              width: 76,
              height: 2,
              decoration: const BoxDecoration(
                color: YemeiColors.accentHover,
                // 常量上下文里不能用 `YemeiRadius.all()`（方法），用等价构造。
                borderRadius: BorderRadius.all(
                  Radius.circular(YemeiRadius.progress),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// `status_indicator`：轻量加载指示（稿子 `.spinner` + 一行 `--muted` 文案）。
///
/// ⚠️ **刻意不做透明度过渡**（稿子注释：动效被冻结时也必须一眼可见）。
class _StatusIndicator extends StatelessWidget {
  const _StatusIndicator({required this.visible});

  final bool visible;

  @override
  Widget build(BuildContext context) {
    if (!visible) return const SizedBox.shrink();
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        const SizedBox(
          width: 18,
          height: 18,
          child: CircularProgressIndicator(
            strokeWidth: 2,
            color: YemeiColors.accentHover,
            backgroundColor: YemeiColors.quiet,
          ),
        ),
        const SizedBox(height: YemeiSpacing.compact),
        Text(
          '正在恢复登录态…',
          textAlign: TextAlign.center,
          style: const TextStyle(
            color: YemeiColors.muted,
            fontSize: 13,
            height: 1.5,
            letterSpacing: 13 * 0.12,
          ),
        ),
      ],
    );
  }
}
