import 'package:flutter/material.dart';

import 'yemei_colors.dart';
// `FontFeature` 经 `package:flutter/painting.dart` → `src/painting/basic_types.dart`
// 从 `dart:ui` 再导出，`material.dart` 已可见，无需额外 import。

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
  ///
  /// S0-5（08 第四节第 2 项）：按稿子 `--serif` 原样补上中文字体名
  /// `"Songti SC"` / `"Noto Serif SC"` —— 否则中文标题会直接掉出衬线意图。
  static const displayFamily = 'Georgia';
  static const displayFallback = <String>[
    'Iowan Old Style',
    'Baskerville',
    'Georgia',
    'Songti SC',
    'Noto Serif SC',
    'Times New Roman',
    'serif',
  ];

  /// 正文族（系统无衬线）：不显式指定 fontFamily，交给平台默认栈。
  ///
  /// S0-5（08 第四节第 2 项）：按稿子 `--sans` 补 `"PingFang SC"`
  /// （稿子栈：`ui-sans-serif, -apple-system, "Segoe UI", "PingFang SC", sans-serif`）。
  static const bodyFallback = <String>[
    '.SF Pro Text',
    'PingFang SC',
    'Roboto',
    'sans-serif',
  ];

  /// 数字族（等宽）。稿子 `--mono: ui-monospace,"SF Mono",Menlo,monospace`（54 次）。
  ///
  /// 与标题族同策略：`fontFamily` 挑一个常见系统名，`fontFamilyFallback` 兜底，
  /// 末位保留 CSS 的通用族名（Android 的 `monospace` 会落到 Roboto Mono）。
  static const monoFamily = 'Menlo';
  static const monoFallback = <String>[
    'SF Mono',
    'Menlo',
    'Roboto Mono',
    'monospace',
  ];

  /// 等宽数字必须开 **tabular figures**（稿子 22 页统一写了
  /// `.num { font-family:var(--mono); font-variant-numeric:tabular-nums; }`）：
  /// 榜单名次 / 集数 / 播放量 / 金额上下对齐、跳动时不抖。
  static const monoFeatures = <FontFeature>[FontFeature.tabularFigures()];

  /// 数字基线字号（稿子里 `.num` 多为 11–15px，取 13 与 `captionSize` 对齐）。
  static const monoSize = captionSize;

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

  /// 等宽数字的基线样式（S0-5 / 08 第四节第 1 项）。
  ///
  /// 用于**榜单名次、集数、播放量、金额**等需要上下对齐的数字。
  /// 默认色取 `text`（稿子里 `.money` / `.rank-badge` 加粗数字都用 `--text`），
  /// 需要弱化时用 [monoOf] 传 `YemeiColors.muted`。
  static const TextStyle mono = TextStyle(
    fontFamily: monoFamily,
    fontFamilyFallback: monoFallback,
    fontFeatures: monoFeatures,
    fontSize: monoSize,
    height: 1.2,
    fontWeight: FontWeight.w500,
    color: YemeiColors.text,
  );

  /// 按字号/颜色派生的等宽数字样式 —— 名次用大号、集数/播放量用小号。
  ///
  /// 始终带上 `fontFeatures: monoFeatures`（tabular figures），不要绕过本方法
  /// 手写 `TextStyle`，否则等宽数字的对齐保证就丢了。
  static TextStyle monoOf({
    double fontSize = monoSize,
    Color color = YemeiColors.text,
    FontWeight fontWeight = FontWeight.w500,
    double? letterSpacing,
  }) {
    return TextStyle(
      fontFamily: monoFamily,
      fontFamilyFallback: monoFallback,
      fontFeatures: monoFeatures,
      fontSize: fontSize,
      height: 1.2,
      fontWeight: fontWeight,
      letterSpacing: letterSpacing,
      color: color,
    );
  }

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
      // S0-5（08 第四节第 7 项）**已复核并维持 B0 原值**：`bodyMedium = text`。
      //
      // 主题是**两级**映射：bodyMedium=text（主）、bodySmall/labelSmall=muted（次）。
      // 实测复核（22 页的 `color:` 声明）显示设计其实是**三层**文本色：
      //   · `var(--text)`   **517** 次 → 标题 / 强调 / 数字（`.state h2`、`.row-title`、`.money`…）
      //   · `var(--silver)` **274** 次 → **正文段落**（例：`content_drama_detail.html:380`
      //     的 `.synopsis { color:var(--silver); font-size:14px }` 剧简介；另有 hover 态）
      //   · `var(--muted)`  **425** 次 → 元信息 / 提示（`.hint` 单项就 22 处）/ 字段标签 / 禁用
      // `silver` 是已登记的核心令牌，并经 `ColorScheme.secondary` 暴露给全站
      // （`app_theme.dart:19`），由各 UI 批次按页面稿子挑用。
      //
      // ⚠️ 不要把 `bodyMedium` 改成 `muted`：`--text` 用了 517 次，改掉之后正文层级
      //    就**没有任何 `--text` 入口**（只剩标题级的 displaySmall/titleMedium），
      //    会塌掉设计的三层结构。`brand-spec.md` §4.5 的"正文一律 `--muted` 起步"
      //    是**归纳描述**，与实测冲突 —— 按 D17 以实测为准。
      //    （`test/widget_test.dart:18` 断言的正是 `text`，与本结论一致，不要改测试。）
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
