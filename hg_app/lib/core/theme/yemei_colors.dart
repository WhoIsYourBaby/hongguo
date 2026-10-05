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
}
