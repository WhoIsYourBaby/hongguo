import 'package:flutter/widgets.dart';

/// App 级路由观察者：给「页面被整页路由盖住 → 暂停 / 又露出来 → 续播」提供
/// `RouteAware` 通道。
///
/// ## 为什么需要它
/// 推荐流（`FeedView`）是 shell 的 **Tab 子视图**（`IndexedStack` 直接引用，**不是路由**）：
/// 从它 push 到剧详情 / 搜索 / 登录 / 交易页时，**它不会被 dispose**，
/// 播放器会在用户已经看不到的页面背后继续出声。挂上 `RouteAware` 就能拿到
/// 「被盖住（`didPushNext`）」与「又露出来（`didPopNext`）」这两个时机。
///
/// ## ⚠️ 只认「不透明整页路由」
/// 评论面板 / 举报弹窗这类浮层是 `PopupRoute`（`opaque == false`）——它们只盖住一部分
/// 画面，用户还在看视频，此时**不该**暂停（也与短剧 App 的惯例一致，如抖*打开评论不停播）。
/// 所以这里在 `didPush` / `didPop` 上先按 `TransitionRoute.opaque` 过滤：
/// 浮层的推入与弹出**不会**产生 `didPushNext` / `didPopNext` 通知。
///
/// ## 用法
/// 1. 注册给导航器：`GetMaterialApp(navigatorObservers: [appRouteObserver])`（见 `main.dart`）。
/// 2. 页面在 `didChangeDependencies` 里 `appRouteObserver.subscribe(this, ModalRoute.of(context)!)`，
///    并在 `dispose` 里 `unsubscribe`（见 `modules/feed/feed_view.dart`）。
class AppRouteObserver extends RouteObserver<ModalRoute<dynamic>> {
  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) {
    if (_coversPrevious(route)) super.didPush(route, previousRoute);
  }

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) {
    if (_coversPrevious(route)) super.didPop(route, previousRoute);
  }

  /// 这条路由会不会**盖住**下面的页面 —— 底部弹层 / 弹窗（`opaque == false`）不算。
  static bool _coversPrevious(Route<dynamic> route) =>
      route is TransitionRoute && route.opaque;
}

/// 全局单例：`main.dart` 把它交给 `navigatorObservers`，页面自己 `subscribe` / `unsubscribe`。
///
/// ⚠️ 做成全局而不是 `Get.put`：`NavigatorObserver` 必须与 `GetMaterialApp` 用的是**同一个实例**，
/// 而 widget 测试里通常会自建一个 `GetMaterialApp`（没有 DI 装配）——测试只要把这个实例
/// 一并传进 `navigatorObservers` 就能跑到同一条链路。
final AppRouteObserver appRouteObserver = AppRouteObserver();
