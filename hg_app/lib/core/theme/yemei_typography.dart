import 'package:flutter/material.dart';

import 'yemei_colors.dart';

/// 夜魅的排版规则：**标题用衬线、正文用系统无衬线**（提取自现有夜魅页面：
/// `--serif: Iowan Old Style,Baskerville,Georgia,serif` / `--sans: ui-sans-serif,-apple-system,...`）。
///
/// ⚠️ **中文字体的现实约束**：Flutter 的 `fontFamily` 只认「已打包字体」或「系统字体名」。
/// 上面这串衬线字体是 iOS 上可用、Android 上多数机型没有，且**中文字形不在其中**
/// （中文会回退到系统无衬线）。所以这里用 `fontFamilyFallback` 表达意图，
/// 保证两端都能出字；**正式上线前应打包一套中文衬线字体**（如 Source Han Serif）
/// 并把 `displayFamily` 指向它。在那之前，标题退化表现 = 系统无衬线的中等字重。
class YemeiTypography {
  const YemeiTypography._();

  /// 标题族（衬线）。取 iOS/Android 都较常见的衬线名，缺失时回退到 serif。
  static const displayFamily = 'Georgia';
  static const displayFallback = <String>[
    'Iowan Old Style',
    'Baskerville',
    'Georgia',
    'Times New Roman',
    'serif',
  ];

  /// 正文族（系统无衬线）：不显式指定 fontFamily，交给平台默认栈。
  static const bodyFallback = <String>[
    '.SF Pro Text',
    'Roboto',
    'sans-serif',
  ];

  /// 页面标题：夜魅现有页面用 `clamp(32px, 8vw, 46.4px)/.94` + 负字距
  static const pageTitleSize = 32.0;
  static const pageTitleTightSize = 46.0;
  static const pageTitleLetterSpacing = -1.2;

  /// 区块标题
  static const sectionTitleSize = 22.0;

  /// 正文 / 说明
  static const bodySize = 16.0;
  static const captionSize = 13.0;
  static const labelSize = 11.0;

  static TextTheme textTheme() {
    return const TextTheme(
      // 大标题：衬线 + 紧行高
      displaySmall: TextStyle(
        fontFamily: displayFamily,
        fontFamilyFallback: displayFallback,
        fontSize: pageTitleSize,
        height: 0.98,
        letterSpacing: pageTitleLetterSpacing,
        fontWeight: FontWeight.w400,
        color: YemeiColors.text,
      ),
      headlineSmall: TextStyle(
        fontFamily: displayFamily,
        fontFamilyFallback: displayFallback,
        fontSize: sectionTitleSize,
        height: 1.1,
        fontWeight: FontWeight.w400,
        color: YemeiColors.text,
      ),
      titleMedium: TextStyle(
        fontSize: 17,
        fontWeight: FontWeight.w700,
        color: YemeiColors.text,
      ),
      bodyMedium: TextStyle(
        fontSize: bodySize,
        height: 1.55,
        fontFamilyFallback: bodyFallback,
        color: YemeiColors.text,
      ),
      bodySmall: TextStyle(
        fontSize: captionSize,
        height: 1.5,
        color: YemeiColors.muted,
      ),
      labelSmall: TextStyle(
        fontSize: labelSize,
        color: YemeiColors.muted,
      ),
    );
  }
}
