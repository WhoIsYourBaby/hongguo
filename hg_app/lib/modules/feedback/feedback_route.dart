import 'package:get/get.dart';

/// 意见反馈页路由（`specs/account_feedback.yaml` 的 `scope.route`）。
///
/// ⚠️ `lib/core/router/app_routes.dart:54` 里的 `feedback = '/feedback'` 目前**仍是注释**
/// （路由表属 Lead 独占写域）——所以这里先落一个与未来常量**逐字一致**的字面量：
/// `'/feedback'`。Lead 注册后，调用方一行都不用改（本文件也可删掉换成 `AppRoutes` 常量）。
///
/// 进入方式：设置页 / 个人中心的「意见反馈」入口（两处当前都是「B4 批次」禁用态，
/// 由 Lead 在登记路由后启用）。
const String feedbackRoute = '/feedback';

/// 该路由是否已登记（`app_pages.dart` 的 `GetPage.name`）。
///
/// 与 `drama_detail_route.dart` 的同名守卫同一口径：**登记前**给一句提示、
/// 不落到 `/notfound`；**登记后**自动生效。
bool feedbackRouteRegistered() {
  for (final page in Get.routeTree.routes) {
    final name = page.name;
    if (name == feedbackRoute || name.startsWith('$feedbackRoute/')) return true;
  }
  return false;
}
