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

  static const String appName = '夜魅剧场';
}
