/// 「我的收藏」路由 —— `specs/user_profile_home.yaml` 的 `navigation.进入收藏`。
///
/// ⚠️ 收藏**列表页属 `interaction` 模块**（B4 由别人在做），本模块**只做入口**，
/// 不在这里重复实现列表。
///
/// `lib/core/router/app_routes.dart:53` 的 `favorites = '/favorites'` 目前**仍是注释**
/// （路由表属 Lead 独占写域）→ 与 `drama_detail_route.dart` / `feedback_route.dart` 同口径：
/// 先落一个与未来常量**逐字一致**的字面量，登记守卫用 core 之外共享的 `routeRegistered`
/// （`../drama_detail/drama_detail_route.dart`）。Lead 注册后调用方**一行都不用改**。
library;

const String favoritesRoute = '/favorites';
