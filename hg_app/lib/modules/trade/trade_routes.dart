import 'package:get/get.dart';

/// B3 交易模块的路由字面量（**临时**，等 Lead 在 `lib/core/router/` 统一登记后可删）。
///
/// `lib/core/router/app_routes.dart` 里 `wallet` / `orders` 仍是注释，`vip` / `recharge`
/// 连注释都还没有 —— 而 `lib/core/**` 是 Lead 独占写域。所以先在模块内自持一份：
/// 字符串与未来的 `AppRoutes.*` 完全一致，登记后**调用方一行都不用改**。
///
/// ⚠️ **付费墙不是路由**：它是播放页/推荐流内的**提醒卡**（overlay，规格
/// `play_paywall_sheet` 的 `scope.route`：「播放页 / 推荐流内的付费墙提醒卡」，
/// 由播放凭证响应驱动），所以这里没有它的常量。
const String vipPlansRoute = '/vip';

const String coinRechargeRoute = '/coins/recharge';

const String coinWalletRoute = '/wallet';

const String orderListRoute = '/orders';

/// 路由是否已登记（`lib/core/router/app_pages.dart` 的 `GetPage.name`）。
///
/// 与 B1/B2 同源、同语义：**登记前**给一句提示（不落到 `/notfound`），
/// **登记后**自动生效。刻意在本模块内自持一份 —— 跨模块 import 别的模块的路由文件
/// 会把两个 UI 批次绑在一起。
bool tradeRouteRegistered(String prefix) {
  for (final page in Get.routeTree.routes) {
    final name = page.name;
    if (name == prefix || name.startsWith('$prefix/')) return true;
  }
  return false;
}

/// 统一跳转：路由未登记时只提示、不跳 `/notfound`。
///
/// 返回是否真的发起了跳转（调用方据此决定要不要做「返回后刷新」之类的事）。
bool openTradeRoute(String route, {Object? arguments, String? label}) {
  if (!tradeRouteRegistered(route)) {
    Get.snackbar('提示', '${label ?? '该页面'}尚未注册路由，等 Lead 注册后即可进入');
    return false;
  }
  Get.toNamed(route, arguments: arguments);
  return true;
}
