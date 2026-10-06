import 'package:get/get.dart';

/// 播放模块的路由字面量（**临时**，等 Lead 在 `lib/core/router/` 统一登记后可删）。
///
/// ⚠️ **播放页必须是「参数模式」** `/play/:dramaId/:episodeId`：
/// B1 的剧详情页跳转时用的是**具体路径** `Get.toNamed('/play/4485/7279')`
/// （见 `modules/drama_detail/drama_detail_logic.dart` 的 `openEpisode`）。
/// 若只登记裸 `/play`，GetX 匹配不上、会落到 `/notfound`。
/// 字符串与未来 `AppRoutes.play` 完全一致，登记后调用方一行都不用改。
const String playRoutePrefix = '/play';

/// 注册用的模式串（`GetPage.name`）。
const String playRoutePattern = '/play/:dramaId/:episodeId';

/// 观看历史路由（规格 `play_watch_history.yaml`：`/history`，从个人中心进入）。
const String playHistoryRoute = '/history';

/// 交易模块（B3）的页面路由 —— 播放页的付费墙要跳过去。
///
/// ⚠️ 刻意**在本模块自持一份字面量**（与 `trade/trade_routes.dart` 同值）：
/// 跨模块 import 别的模块的路由文件会把两个 UI 批次绑在一起（B1 的教训）。
/// Lead 在 `lib/core/router/` 统一登记后，两边都可以换成 `AppRoutes.*`。
const String playVipPlansRoutePath = '/vip';
const String playCoinRechargeRoutePath = '/coins/recharge';

/// 具体播放路径（`Get.toNamed` 需要具体路径，模式串只用于注册）。
String playPath(int dramaId, int episodeId) => '$playRoutePrefix/$dramaId/$episodeId';

/// 路由是否已登记（`lib/core/router/app_pages.dart` 的 `GetPage.name`）。
///
/// 与 B1 的 `routeRegistered` 同源、同语义：**登记前**给一句提示（不落到 `/notfound`），
/// **登记后**自动生效，调用方不用改。刻意在本模块内自持一份 ——
/// 跨模块 import 另一个模块的路由文件会把两个 UI 批次绑在一起。
bool playRouteRegistered(String prefix) {
  for (final page in Get.routeTree.routes) {
    final name = page.name;
    if (name == prefix || name.startsWith('$prefix/')) return true;
  }
  return false;
}
