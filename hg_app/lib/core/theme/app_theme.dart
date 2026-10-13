import 'package:flutter/material.dart';

import 'yemei_colors.dart';
import 'yemei_radius.dart';
import 'yemei_typography.dart';

/// 全局主题：**暗色为唯一形态**（夜魅是暗夜红调，没有浅色版本，也不做跟随系统）。
class AppTheme {
  const AppTheme._();

  static ThemeData dark() {
    final textTheme = YemeiTypography.textTheme();

    const colorScheme = ColorScheme.dark(
      primary: YemeiColors.accent,
      onPrimary: YemeiColors.text,
      primaryContainer: YemeiColors.accentSoft,
      onPrimaryContainer: YemeiColors.text,
      secondary: YemeiColors.silver,
      onSecondary: YemeiColors.ink,
      surface: YemeiColors.surface,
      onSurface: YemeiColors.text,
      surfaceContainerHighest: YemeiColors.raised,
      onSurfaceVariant: YemeiColors.muted,
      outline: YemeiColors.line,
      error: YemeiColors.danger,
      onError: YemeiColors.text,
    );

    return ThemeData(
      useMaterial3: true,
      brightness: Brightness.dark,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: YemeiColors.ink,
      canvasColor: YemeiColors.ink,
      dividerColor: YemeiColors.line,
      textTheme: textTheme,
      // 夜魅的正文不用纯白，避免暗底上过曝
      primaryTextTheme: textTheme,
      splashFactory: InkSparkle.splashFactory,
      appBarTheme: const AppBarTheme(
        backgroundColor: YemeiColors.ink,
        surfaceTintColor: Colors.transparent,
        foregroundColor: YemeiColors.text,
        elevation: 0,
        centerTitle: false,
        titleTextStyle: TextStyle(
          fontSize: 17,
          fontWeight: FontWeight.w600,
          color: YemeiColors.text,
        ),
      ),
      bottomNavigationBarTheme: const BottomNavigationBarThemeData(
        backgroundColor: YemeiColors.surface,
        selectedItemColor: YemeiColors.text,
        unselectedItemColor: YemeiColors.muted,
        selectedLabelStyle: TextStyle(fontSize: YemeiTypography.labelSize),
        unselectedLabelStyle: TextStyle(fontSize: YemeiTypography.labelSize),
        type: BottomNavigationBarType.fixed,
        elevation: 0,
      ),
      dividerTheme: const DividerThemeData(
        color: YemeiColors.line,
        thickness: 1,
        space: 1,
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: YemeiColors.raised,
        hintStyle: const TextStyle(color: YemeiColors.muted),
        labelStyle: const TextStyle(color: YemeiColors.muted),
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
        border: _inputBorder(YemeiColors.line),
        enabledBorder: _inputBorder(YemeiColors.line),
        focusedBorder: _inputBorder(YemeiColors.accentHover),
        errorBorder: _inputBorder(YemeiColors.danger),
        focusedErrorBorder: _inputBorder(YemeiColors.danger),
      ),
      // ⚠️ 下面三组按钮主题（+ 未配置的 `filledButtonTheme`）的 `textStyle` 要**成组看待**
      // （2026-10-13 登录页红屏复盘）：`outlinedButtonTheme` / `textButtonTheme` 这里**没有**给
      // `textStyle`，所以「没传 textStyle」的按钮会落到 M3 默认
      // `Theme.of(context).textTheme.labelLarge` —— 它来自排版 geometry 主题、**inherit: false**；
      // 而显式传 `TextStyle(...)` 的按钮是 **inherit: true**（`elevatedButtonTheme` 有 textStyle，
      // 故 ElevatedButton 恒为 true）。两枚**同 runtimeType** 的按钮若因「列表按 index 复用 Element」
      // 落到同一个 Element 上，`Material` 的 `AnimatedDefaultTextStyle` 就会在两个 inherit 不同的
      // 样式间插值，debug 下断言 `Failed to interpolate TextStyles with different inherit values`。
      // 约定：同一个 `children:` 列表里同型按钮的 `textStyle:` 要么都传、要么都不传 —— 见 `CLAUDE.md`。
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: YemeiColors.accent,
          foregroundColor: YemeiColors.text,
          disabledBackgroundColor: YemeiColors.quiet,
          disabledForegroundColor: YemeiColors.muted,
          minimumSize: const Size.fromHeight(48),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(YemeiRadius.control),
          ),
          textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: YemeiColors.text,
          side: const BorderSide(color: YemeiColors.line),
          minimumSize: const Size.fromHeight(48),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(YemeiRadius.control),
          ),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(foregroundColor: YemeiColors.accentHover),
      ),
      snackBarTheme: const SnackBarThemeData(
        backgroundColor: YemeiColors.raised,
        contentTextStyle: TextStyle(color: YemeiColors.text),
        behavior: SnackBarBehavior.floating,
      ),
      bottomSheetTheme: const BottomSheetThemeData(
        backgroundColor: YemeiColors.raised,
        surfaceTintColor: Colors.transparent,
        // S0-5（08 第四节第 3/6 项）：稿子的弹层是 `22px 22px 0 0`（21 次），B0 误用 24；
        // 遮罩用 `--scrim`（3 处真实弹层遮罩，D18 明确保留），不是设备框那 23 处投影。
        modalBarrierColor: YemeiColors.scrim,
        shape: RoundedRectangleBorder(borderRadius: YemeiRadius.sheet),
      ),
      dialogTheme: const DialogThemeData(
        backgroundColor: YemeiColors.raised,
        surfaceTintColor: Colors.transparent,
        barrierColor: YemeiColors.scrim,
        titleTextStyle: TextStyle(
          fontFamily: YemeiTypography.displayFamily,
          fontFamilyFallback: YemeiTypography.displayFallback,
          fontSize: 22,
          fontWeight: FontWeight.w400,
          color: YemeiColors.text,
        ),
        contentTextStyle: TextStyle(
          fontSize: 15,
          height: 1.6,
          color: YemeiColors.muted,
        ),
      ),
      progressIndicatorTheme: const ProgressIndicatorThemeData(
        color: YemeiColors.accent,
        linearTrackColor: YemeiColors.quiet,
      ),
    );
  }

  static OutlineInputBorder _inputBorder(Color color) => OutlineInputBorder(
    // 走 control 档位（=12，与稿子 `.input{border-radius:12px}` 一致），
    // 不要写死数字 —— 见 YemeiRadius.control 的勘误注释。
    borderRadius: BorderRadius.circular(YemeiRadius.control),
    borderSide: BorderSide(color: color),
  );
}
