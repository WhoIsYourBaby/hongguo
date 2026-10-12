import 'dart:io' show Platform;

/// 运行时配置。
///
/// 后端地址**不落盘、不进代码**，只走编译期注入：
/// ```
/// flutter run --dart-define=API_BASE_URL=http://192.168.x.x:3200
/// ```
/// 未注入时按平台给默认值 —— ⚠️ Android 模拟器访问宿主机必须用 `10.0.2.2`，
/// iOS 模拟器才用 `localhost`（这是 App 联调最常见的第一个坑）。
///
/// 对应 `hg_server` 默认端口 3200、全局前缀 `/api`（前缀原样保留，**不做 rewrite**）。
class AppConfig {
  const AppConfig._();

  /// 编译期注入的基址；为空时回退到平台默认。
  static const String _injectedBaseUrl = String.fromEnvironment('API_BASE_URL');

  static String get apiBaseUrl {
    if (_injectedBaseUrl.isNotEmpty) return _injectedBaseUrl;
    // D10 已定：只做 iOS / Android，因此可以安全使用 dart:io。
    return Platform.isAndroid ? 'http://10.0.2.2:3200' : 'http://localhost:3200';
  }

  /// 接口前缀。**不要加 rewrite**：后端路由就挂在 `/api` 下，C/B 端靠它分流。
  static const String apiPrefix = '/api';

  static const Duration connectTimeout = Duration(seconds: 15);
  static const Duration receiveTimeout = Duration(seconds: 20);

  /// 关于页的版本号（正式接入 `package_info_plus` 前先写在常量里，避免为一行文案引依赖）。
  static const String appVersion = '1.0.0';

  /// 产品名（**C 端品牌**）。
  ///
  /// **App 内所有出现该名字的地方都只读这一个常量**（启动页 / 登录 / 注册 / 我的 /
  /// 会员入口 / 关于页），后端同源字段是 `sys_config.platform_name`。
  ///
  /// 沿革（两次纠错，别再走回头路）：
  /// - 原值 `'夜魅剧场'` 是**设计语言名泄漏进了产品名** —— 「夜魅」是视觉体系的名字
  ///   （`YemeiColors` / 夜魅令牌），不是产品品牌；2026-10-05 勘误为 `'红果短剧'`，
  ///   但那其实是**工作区/仓库名**（`hongguo`），当时被误当成了产品名。
  /// - **2026-10-12 产品定名：C 端品牌 = `'黄瓜短剧'`**。同步改了 `docs/specs/*.yaml`
  ///   的 `product`（23 份）与后端种子 `prisma/seed.ts` 的 `platform_name`；launcher
  ///   显示名与包名也随之为「黄瓜短剧」/ `com.huangguaapp.ai`。
  ///   ⚠️ **`红果` / `hongguo` / `hg_*` 仍然指工作区与仓库**（根 `CLAUDE.md`、服务端
  ///   仓库文档、`hg_admin` 注释、OD 的「红果UI」项目名）—— **那不是 C 端品牌**，别顺手改。
  static const String appName = '黄瓜短剧';
}
