import 'package:get/get.dart';

/// 剧详情路由（**临时字面量**，等 Lead 注册后即可统一）。
///
/// ⚠️ `lib/core/router/app_routes.dart` 里的 `dramaDetail = '/drama/:id'` 目前**仍是注释**
/// （路由属 Lead 独占写域），所以这里先用字面量。字符串与未来 `AppRoutes.dramaDetail` 完全
/// 一致，注册后调用方**一行都不用改**（本文件也可以删掉换成 `AppRoutes` 常量）。
///
/// 调用方式：`Get.toNamed(dramaDetailPath(4485))` → `/drama/4485`，
/// 由 GetX 按 `/drama/:id` 模式匹配，页面内 `Get.parameters['id']` 拿到 `'4485'`。
const String dramaDetailRoute = '/drama';

/// 具体路径（`Get.toNamed` 需要具体路径，模式串是注册用的）。
String dramaDetailPath(int dramaId) => '$dramaDetailRoute/$dramaId';

/// 播放页（B2 批次，尚未注册）：`/play/:dramaId/:episodeId`。
///
/// 本页**不请求播放地址**（规格硬线），只在播放页就绪时把 dramaId/episodeId 传过去。
const String playRoute = '/play';

/// 搜索页（B4 批次，尚未注册）。
const String searchRoute = '/search';

/// 路由是否已登记（`lib/core/router/app_pages.dart` 的 `GetPage.name`）。
///
/// 剧详情 / 播放页 / 搜索页都属后续批次注册，调用方统一用这个守卫：
/// **登记前**给一句提示（不落到 `/notfound`），**登记后**自动生效，view 不用再改。
///
/// 放在本文件（而不是各页各写一份）是因为它只依赖 `Get.routeTree`，
/// 且三个页面的「待注册路由」本来就由这里集中登记。
bool routeRegistered(String prefix) {
  for (final page in Get.routeTree.routes) {
    final name = page.name;
    if (name == prefix || name.startsWith('$prefix/')) return true;
  }
  return false;
}
