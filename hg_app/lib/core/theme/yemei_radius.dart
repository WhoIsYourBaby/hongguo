import 'package:flutter/painting.dart';

/// 夜魅圆角阶梯 —— S0-5 / `docs/08-design-audit.md` 第四节第 6 项。
///
/// ## 阶梯怎么来的（唯一权威：08 第五节的**实测分布**，D17）
///
/// `brand-spec.md` 第四节第 4 条说"小控件 8px、缩略图 10px、整块卡片 16px、设备框 28px"，
/// 但 22 页实测分布是下面这张表 —— **冲突时以实测为准**（D17）。
/// 频次为 22 个页面里 `border-radius` 取值的出现次数：
///
/// | 档位 | 值 | 实测频次 | 语义 |
/// |---|---|---|---|
/// | [progress] | 2.0 | 47 | 进度条 / 细条 |
/// | [badge] | 6.0 | 50 | 小徽标 |
/// | [control] | 8.0 | 27 | 按钮 / 输入框 |
/// | [thumbnail] | 10.0 | 77 | 缩略图 |
/// | [container] | **12.0** | **91** | **最高频：卡片/容器主值** |
/// | [medium] | 14.0 | 43 | 中等容器（提示条、选集行） |
/// | [large] | 16.0 | 31 | 大卡片（brand-spec 说的"整块卡片"） |
/// | [pill] | 999.0 | 70 | 胶囊标签（`BorderRadius.circular(999)`） |
/// | [sheetTop] | 22.0 | 21 | 底部弹层（`22px 22px 0 0`） |
/// | [circle] | 50% | 81 | 圆形头像 / 圆形图标按钮 |
///
/// ## 明确**不**进阶梯的取值（这是结论，不是遗漏）
///
/// - `28px`（22 次）**全部**落在 `@media (min-width:560px)` 的 `.app` 手机外框上
///   （与 [D18](../../../docs/01-app-product-and-pages.md) 里那 23 处 `0 30px 80px` 投影同源）
///   → 桌面预览装饰，**Flutter 不照搬**。
/// - `18px`(23) / `9px`(21) / `11px`(3) / `3px`(2) 属长尾，不设独立档位：
///   就近收敛到 [large]/[medium]（18）、[control]/[thumbnail]（9）、
///   [thumbnail]/[container]（11）、[progress]（3）。
///
/// ## ⚠️ 收敛判据（本批次**只建常量**，`lib/modules/**` 的散值收敛移交各 UI 批次）
///
/// 主题侧唯一**已被审计点名**的 B0 偏差是底部弹层：B0 用 24，实测是 `22px 22px 0 0`
/// （08 第五节表格明确写了"B0 用的是 24"）→ 已在本批次用 [sheetTop] 对齐。
class YemeiRadius {
  const YemeiRadius._();

  /// 2.0 —— 进度条 / 细条。
  static const double progress = 2.0;

  /// 6.0 —— 小徽标。
  static const double badge = 6.0;

  /// 12.0 —— 按钮 / 输入框。
  ///
  /// ⚠️ **勘误（2026-10-05，S1-5 实施时发现）**：本档原为 `8.0`，依据是
  /// `08` 第五节圆角分布表把「8px」标注成「按钮/输入框」。该标注**是错的** ——
  /// 回查 22 页 html，8px 实际用在 `:where(a, button, [tabindex]):focus-visible`
  /// （**焦点环**）、`.fb-thumb`、`.sk-cell`、`.paywall-cover img` 等，与按钮圆角无关。
  ///
  /// 按钮与输入框的真实取值是 **12px**，逐字见：
  /// - `design/od/user_login.html:110` `.btn { … border-radius:12px }`
  /// - `design/od/user_login.html:255` `.input, .textarea { … border-radius:12px }`
  ///
  /// 即与 [container] 同值。保留 `control` 这个**语义名**（≥3 处调用点按语义取值，
  /// 将来设计若把按钮与卡片分开，只改本行）。
  static const double control = 12.0;

  /// 10.0 —— 缩略图。
  static const double thumbnail = 10.0;

  /// 12.0 —— 卡片 / 容器主值（实测最高频，91 次）。
  static const double container = 12.0;

  /// 14.0 —— 中等容器。
  static const double medium = 14.0;

  /// 16.0 —— 大卡片。
  static const double large = 16.0;

  /// 999.0 —— 胶囊（`BorderRadius.circular(999)` 等价于 StadiumBorder）。
  static const double pill = 999.0;

  /// 22.0 —— 底部弹层：`border-radius: 22px 22px 0 0`（21 次）。
  static const double sheetTop = 22.0;

  // ── 直接可用的 BorderRadius（省掉每页一次 `BorderRadius.circular(...)`）──

  /// 圆角矩形的「四角同值」构造：`YemeiRadius.all(YemeiRadius.container)`。
  static BorderRadius all(double r) => BorderRadius.circular(r);

  /// 圆形（头像 / 图标按钮，实测 50% 用了 81 次）。
  static const BorderRadius circle = BorderRadius.all(Radius.circular(pill));

  /// 底部弹层的「上圆下方」形状（替代 B0 误用的 24）。
  static const BorderRadius sheet = BorderRadius.vertical(
    top: Radius.circular(sheetTop),
  );

  /// 卡片主值的快捷方式（12px，最高频）。
  static const BorderRadius card = BorderRadius.all(
    Radius.circular(container),
  );
}
