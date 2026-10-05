import 'package:flutter/material.dart';

/// 夜魅设计令牌 —— 逐字提取自 Open Design「红果UI」项目的现有页面（:root 的 15 个变量）。
///
/// ⚠️ 这些是**视觉探索阶段**的取值：夜魅目前只作为视觉基线（D12 已定向：
/// 夜魅做视觉探索、IA 以 `hg_app/docs/specs/` 的契约为准）。
/// 若 Open Design 之后导出 design-md 包（DESIGN.md + tokens.json），以那份为准回改本文件。
class YemeiColors {
  const YemeiColors._();

  /// 页面底色（大面积背景）
  static const ink = Color(0xFF0B0A0E);

  /// 容器面（列表/导航栏等次级面）
  static const surface = Color(0xFF151217);

  /// 抬升面（弹层、卡片）
  static const raised = Color(0xFF201B22);

  /// 更低对比的分隔块（进度条底、占位）
  static const quiet = Color(0xFF29232B);

  /// 主文字
  static const text = Color(0xFFF5F0ED);

  /// 次要文字
  static const muted = Color(0xFFB8AEB3);

  /// 描边
  static const line = Color(0xFF4B414B);

  /// 主色（暗夜红）
  static const accent = Color(0xFFA82D4A);

  /// 主色 hover / pressed
  static const accentHover = Color(0xFFC53B5C);

  /// 主色浅底（选中态底色）
  static const accentSoft = Color(0xFF3A1924);

  /// 银灰点缀（描边、图标细线、标签描边）
  static const silver = Color(0xFFD7CBD0);

  /// 成功态
  static const success = Color(0xFF7DBB9B);

  // ── 以下为从夜魅页面里读到、但没进 :root 的语义色（按页面实现归纳）──
  /// 付费/加锁标记（与主色同族，单独命名以便区分语义）
  static const locked = Color(0xFFA82D4A);

  /// 危险/驳回（沿用主色族，避免引入页面上不存在的颜色）
  static const danger = Color(0xFFC53B5C);

  // ═══════════════════════════════════════════════════════════════════════
  // S0-5 对齐新增（`docs/08-design-audit.md` 第四节第 3 项 / D18）
  //
  // 稿子的 `:root` 只有这两个是「带 alpha 的混色令牌」，Flutter 没有 oklch、
  // 也没有 `color-mix()`，因此**按 sRGB 折算成等价常量**（折算过程写在各自注释里）。
  //
  // ⚠️ 用途边界（D18，务必守住）：
  //   稿子里 `var(--shade)` 出现 27 次，其中 **23 次是 `0 30px 80px var(--shade)`，
  //   全部落在 `@media (min-width:560px)` 的 `.app` 手机外框上 —— 那是桌面预览的
  //   设备框投影，Flutter 不照搬**。令牌本身保留，供下面 4 处**真实** UI 用法
  //   （均已复核，将来由对应 UI 批次消费，本批次只建令牌不搬用法）：
  //     · `content_drama_detail` → `box-shadow: 0 18px 34px var(--shade)`（剧详情浮层）
  //     · `content_ranking`      → `box-shadow: 0 1px 6px var(--shade)`（榜单条）
  //     · `play_player`          → `box-shadow: 0 14px 34px var(--shade)`（播放控件）
  //     · `play_player`          → `text-shadow: 0 1px 4px var(--shade)`（压视频文字）
  //   `--scrim` 3 次全部是真实弹层遮罩（剧库 / 榜单 / 推荐流），照收。
  // ═══════════════════════════════════════════════════════════════════════

  /// 稿子 `--shade: color-mix(in oklch, black 62%, transparent)` 的 sRGB 折算。
  ///
  /// `color-mix()` 按**预乘 alpha** 插值：`transparent`（即 `oklch(0 0 0 / 0)`）
  /// 不贡献任何色相/明度，结果就是 `black` 本身、alpha = 62%。
  /// → sRGB `rgba(0, 0, 0, 0.62)`；`0.62 × 255 = 158.1 → 158 = 0x9E`。
  ///
  /// 用于浮层投影 / 压视频文字阴影（见上方 4 处），**不含设备框预览投影**。
  static const shade = Color(0x9E000000); // rgba(0, 0, 0, .62)

  /// 稿子 `--scrim: color-mix(in oklch, var(--ink) 84%, transparent)` 的 sRGB 折算。
  ///
  /// 同上是预乘插值：色相/明度取 `--ink` = `#0B0A0E`，alpha = 84%。
  /// → sRGB `rgba(11, 10, 14, 0.84)`；`0.84 × 255 = 214.2 → 214 = 0xD6`。
  ///
  /// 用于弹层遮罩（`BottomSheetThemeData.modalBarrierColor`，见 `app_theme.dart`）。
  static const scrim = Color(0xD60B0A0E); // rgba(11, 10, 14, .84)
}
