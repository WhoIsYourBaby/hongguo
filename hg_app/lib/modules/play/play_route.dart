import 'package:get/get.dart';

/// 播放模块的路由字面量。
///
/// ⚠️ **播放页必须是「参数模式」** `/play/:dramaId/:episodeId`：
/// 剧详情页跳转时用的是**具体路径** `Get.toNamed('/play/4485/7279')`
/// （见 `modules/drama_detail/drama_detail_logic.dart` 的 `openEpisode`）。
/// 若只登记裸 `/play`，GetX 匹配不上、会落到 `/notfound`。
///
/// ⚠️ 另有**只给剧**模式 `/play/:dramaId`（[playFirstEpisodePattern]）—— 两个模式都已在
/// `lib/core/router/app_pages.dart` 登记（`AppRoutes.play` / `AppRoutes.playFirstEpisode`），
/// 分别对应「显式选集」与「剧场/榜单/搜索/收藏四入口的首集起播」。
/// 字符串必须与 `AppRoutes.play` / `AppRoutes.playFirstEpisode` 逐字一致，
/// 回归用例 `test/core/play_route_contract_test.dart` 会守住这条。
const String playRoutePrefix = '/play';

/// 注册用的模式串（`GetPage.name`）。
const String playRoutePattern = '/play/:dramaId/:episodeId';

/// 注册用的模式串（**首集起播**，`GetPage.name`）：只给剧 id。
///
/// ⚠️ 与 [playRoutePattern] 是**同一个 `PlayPlayerView`** 的两个模式，两个都必须在
/// `app_pages.dart` 登记 —— 否则 `/play/4485` 会落到 `/notfound`。
const String playFirstEpisodePattern = '/play/:dramaId';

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

/// **首集起播**的具体路径：`/play/4485` —— 剧场 / 榜单 / 搜索结果 / 我的收藏四入口用。
///
/// 这四处**只给剧、不消费观看记录**（产品口径 2026-10-09）：播哪一集由播放页取 c03 详情的
/// **第 1 集**决定，起播位恒为 0。调用方**只传 `dramaId`**，
/// **不传 `episodeId` / `startPositionMs`**（续播只留剧详情主按钮与观看历史两个显式入口）。
String playFirstEpisodePath(int dramaId) => '$playRoutePrefix/$dramaId';

/// 路由是否已登记（`lib/core/router/app_pages.dart` 的 `GetPage.name`）。
///
/// 与 B1 的 `routeRegistered` 同源、同语义：**登记前**给一句提示（不落到 `/notfound`），
/// **登记后**自动生效，调用方不用改。刻意在本模块内自持一份 ——
/// 跨模块 import 另一个模块的路由文件会把两个 UI 批次绑在一起。
///
/// ⚠️ 这是**前缀**判定，只适合「前缀下有哪条模式都无所谓」的场景。
/// 跳播放页时**必须**用 [playPatternRegistered]：`/play/:dramaId` 与
/// `/play/:dramaId/:episodeId` 都以 `/play/` 开头，前缀判定在「只登记了带集模式」
/// 时也会返回 true —— 守卫放行、用户直接落 `/notfound`。
bool playRouteRegistered(String prefix) {
  for (final page in Get.routeTree.routes) {
    final name = page.name;
    if (name == prefix || name.startsWith('$prefix/')) return true;
  }
  return false;
}

/// **注册模式串**是否已登记（精确匹配 `GetPage.name`）。
///
/// 跳哪条模式就查哪条模式 —— 见 [playRouteRegistered] 的警告。
bool playPatternRegistered(String pattern) {
  for (final page in Get.routeTree.routes) {
    if (page.name == pattern) return true;
  }
  return false;
}
