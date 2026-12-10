import 'package:get/get.dart';

/// 互动模块（B4-1）的路由字面量与「是否已登记」探测。
///
/// ## 需要 Lead 在 `lib/core/router/` 登记的东西
///
/// | 页面 | 路由 | 说明 |
/// |---|---|---|
/// | 我的收藏（[favoritesRoute]） | `/favorites` | **页码型页面**，从个人中心「收藏」压栈进入；`AppRoutes` 里已留有注释行的占位 |
/// | 评论面板 | —— | **不需要路由**：它是浮层，用 [showCommentSheet] 弹（`showModalBottomSheet`）；**推荐流与播放页**都调它（播放页互动栏 / 推荐流互动栏） |
/// | 举报弹窗 | —— | **不需要路由**：它是浮层，用 [showReportDialog] 弹（`showDialog`）；可从评论行 / 剧详情唤起（⚠️ 播放页的「更多 → 举报本集」已按 2026-10 产品口径移除） |
///
/// ⚠️ 在 Lead 登记之前，[favoritesRouteRegistered] 返回 `false`，
/// 个人中心等入口应先提示而不是跳到 `/notfound`（与 B1/B2 的 `routeRegistered` 同源同语义）。
///
/// ⚠️ 刻意**在本模块自持一份字面量**（不 import 别的模块 / 不 import `AppRoutes`）：
/// 登记后可以把这些常量换成 `AppRoutes.*`，调用方一行都不用改。
const String favoritesRoute = '/favorites';

/// 某个路由是否已登记（`lib/core/router/app_pages.dart` 的 `GetPage.name`）。
///
/// 支持参数模式：`/drama` 与 `/drama/:id` 视为同一前缀。
bool routeRegistered(String prefix) {
  for (final page in Get.routeTree.routes) {
    final name = page.name;
    if (name == prefix || name.startsWith('$prefix/')) return true;
  }
  return false;
}

/// 「我的收藏」是否已登记。
bool favoritesRouteRegistered() => routeRegistered(favoritesRoute);
