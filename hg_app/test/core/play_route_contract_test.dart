// 播放页**路由契约**的回归测试。
//
// 这条线最容易出的事故都不在页面代码里，而在「三处字面量 + 两个模式」之间：
// 1. `play_route.dart` 的注册模式串、`AppRoutes.play/playFirstEpisode`、`app_pages.dart` 实际登记
//    的 `GetPage.name` —— 任意一处改名而别处没跟，就是 `/play/4485` 落 `/notfound`；
// 2. `playRouteRegistered()` 是**前缀**判定，`/play/:dramaId` 与
//    `/play/:dramaId/:episodeId` 都以 `/play/` 开头 —— 只登记其中一个时它照样返回 true，
//    四个列表入口会真的跳进 `/notfound`。跳哪条模式必须查哪条模式（`playPatternRegistered`）。
//
// 所以这里**不驱动任何页面**，只钉住这三处字面量与两种登记组合下的守卫行为。
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/router/app_pages.dart';
import 'package:hg_app/core/router/app_routes.dart';
import 'package:hg_app/modules/play/play_route.dart';

void main() {
  tearDown(Get.reset);

  test('两个模式的字面量三处一致，且都在路由表里登记', () {
    // ① 常量之间不许漂
    expect(playRoutePattern, AppRoutes.play);
    expect(playFirstEpisodePattern, AppRoutes.playFirstEpisode);
    expect(playRoutePrefix, '/play');

    // ② 路由表里两条都真的登记了（漏登记 = 列表入口跳 notfound）
    final names = AppPages.pages.map((page) => page.name).toSet();
    expect(names, contains(playRoutePattern));
    expect(names, contains(playFirstEpisodePattern));
  });

  testWidgets('⚠️ 只登记带集模式时：首集起播的守卫必须**不放行**（前缀判定会误放行）', (tester) async {
    await tester.pumpWidget(
      GetMaterialApp(
        initialRoute: '/boot',
        getPages: [
          GetPage(name: '/boot', page: () => const Scaffold(body: Text('boot'))),
          // 只登记 3 段模式，故意不登记 `/play/:dramaId`
          GetPage(
            name: playRoutePattern,
            page: () => const Scaffold(body: Text('play')),
          ),
        ],
        unknownRoute: GetPage(
          name: '/notfound',
          page: () => const Scaffold(body: Text('notfound')),
        ),
      ),
    );

    // 前缀判定：登记了 3 段模式就为 true —— 这正是陷阱
    // （探针实测：按它放行后 `Get.toNamed('/play/4485')` 会真的渲染 `/notfound`）
    expect(playRouteRegistered(playRoutePrefix), isTrue);
    // 模式判定：只认自己要跳的那条 → 四个列表入口会走「尚未注册」分支而不是跳进 notfound
    expect(playPatternRegistered(playFirstEpisodePattern), isFalse);
    expect(playPatternRegistered(playRoutePattern), isTrue);
  });

  testWidgets('⚠️ 只登记首集起播模式时：观看历史的守卫必须不放行', (tester) async {
    await tester.pumpWidget(
      GetMaterialApp(
        initialRoute: '/boot',
        getPages: [
          GetPage(name: '/boot', page: () => const Scaffold(body: Text('boot'))),
          GetPage(
            name: playFirstEpisodePattern,
            page: () => const Scaffold(body: Text('first-episode')),
          ),
        ],
      ),
    );

    expect(playPatternRegistered(playRoutePattern), isFalse);
    expect(playPatternRegistered(playFirstEpisodePattern), isTrue);
    expect(playRouteRegistered(playRoutePrefix), isTrue);
  });
}
