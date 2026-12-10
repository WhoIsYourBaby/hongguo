// 主壳 Tab 口径（产品 2026-10-10）：**冷启动一律落在「推荐」**。
//
// 回归背景：`lastTabIndex` 原先读写 `SharedPreferences`，用户停在「剧场」Tab 后杀掉
// App 再打开，首屏直接是剧场（反馈：期望选中「推荐」）。现在它只在**进程内**记忆 ——
// 冷启动恒为 0 = 推荐，但同一次运行内 `offAllNamed(shell)` 重新装配主壳仍回到刚才的 Tab。
import 'package:flutter_test/flutter_test.dart';
import 'package:get/get.dart';
import 'package:hg_app/core/storage/local_store.dart';
import 'package:hg_app/modules/shell/shell_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  tearDown(() {
    Get.reset();
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('冷启动落「推荐」：磁盘上残留的 last_tab_index 不再生效', () async {
    // 旧版本会把「上次所在 Tab = 剧场」写进磁盘，这里模拟老设备上残留的键值。
    SharedPreferences.setMockInitialValues(<String, Object>{
      'last_tab_index': 1,
    });
    await LocalStore.init();

    final shell = Get.put(ShellLogic());

    expect(shell.index.value, 0, reason: '启动一律落在第 0 个 Tab（推荐流）');

    final prefs = await SharedPreferences.getInstance();
    expect(
      prefs.getInt('last_tab_index'),
      isNull,
      reason: '旧版落的盘应在 `LocalStore.init()` 里被清掉',
    );
  });

  test('运行内回壳：重新装配主壳回到刚才所在的 Tab', () async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    await LocalStore.init();

    Get.put(ShellLogic()).switchTo(2); // 榜单
    Get.reset(); // 模拟 `offAllNamed(shell)`：主壳销毁后重新装配

    final rebuilt = Get.put(ShellLogic());

    expect(rebuilt.index.value, 2, reason: '同一次运行内应回到刚才的 Tab（登录/设置页返回等）');
  });

  test('切 Tab 不写磁盘：界面位置不进 SharedPreferences', () async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    await LocalStore.init();

    Get.put(ShellLogic()).switchTo(1);

    final prefs = await SharedPreferences.getInstance();
    expect(
      prefs.getInt('last_tab_index'),
      isNull,
      reason: 'Tab 记忆只在进程内，落盘会让「上次停在剧场」跨进程复活',
    );
  });
}
