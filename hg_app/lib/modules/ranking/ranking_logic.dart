import 'package:get/get.dart';

import '../../core/network/content_api.dart';
import '../../core/network/dio_client.dart';
import 'ranking_state.dart';

/// 榜单逻辑 —— 对应 `specs/content_ranking.yaml`，接真实 c03。
///
/// ## 硬规则（照规格实现）
/// 1. **四个榜单各自独立请求**：每个 Tab 有自己的 `loading` / `items` / `error` / `seq`，
///    切 Tab **绝不复用**上一个 Tab 的结果（规格 acceptance 第 1 条）。
/// 2. **客户端不重排**：完全按服务端数组顺序渲染（名次 = 下标 + 1）。
/// 3. 每个 Tab **首次进入才请求**；已加载过的 Tab 先展示缓存（下拉刷新才重新请求，
///    规格 `tab_switching` 的「已加载过的 Tab 可先展示缓存」）。
/// 4. `limit` 不传 = 服务端默认 20（不承诺分页，一次性返回）。
/// 5. 服务端有 5 分钟缓存 → 「刷新后数据没变化」**不是错误**，页面不做任何异常提示。
///
/// ## `ContentApi?` 可空的原因
/// 与 `TheaterLogic` 相同：Tab 子视图没有路由 Binding，由 view 自装配；
/// 既有的 `test/modules/splash_boot_test.dart` 会构建 shell 的全部 Tab 但没注入
/// `ContentApi` —— 拿到 null 时降级为错误态，不抛异常。
class RankingLogic extends GetxController {
  RankingLogic(this._api);

  final ContentApi? _api;

  final state = RankingState();

  /// 每个 Tab 独立一份请求序号（防迟到响应）。
  final Map<String, int> _seq = <String, int>{};

  @override
  void onInit() {
    super.onInit();
    ensureLoaded(state.type.value);
  }

  /// 切 Tab：只切选中态 + 必要时发请求（**不写别的 Tab 的数据**）。
  void switchTo(String type) {
    if (state.type.value == type) return;
    state.type.value = type;
    ensureLoaded(type);
  }

  /// 确保某个榜单有数据：首次进入才请求；已加载过则直接用缓存。
  Future<void> ensureLoaded(String type, {bool force = false}) async {
    final existing = state.tabs[type];
    if (!force && existing != null && (existing.loaded || existing.loading)) {
      return;
    }
    final api = _api;
    if (api == null) {
      state.tabs[type] = RankingTabData(
        items: existing?.items ?? const [],
        error: '内容服务未就绪',
      );
      return;
    }
    final seq = (_seq[type] ?? 0) + 1;
    _seq[type] = seq;
    state.tabs[type] = RankingTabData(
      items: existing?.items ?? const [],
      loading: true,
    );
    try {
      final items = (await api.rankings(type)).unwrap();
      if (_seq[type] != seq) return; // 迟到响应：丢弃
      state.tabs[type] = RankingTabData(items: items, loaded: true);
    } catch (e) {
      if (_seq[type] != seq) return;
      // error：保留已加载内容，提供重试
      state.tabs[type] = RankingTabData(
        items: existing?.items ?? const [],
        error: describeError(e),
      );
    }
  }

  /// 下拉刷新当前榜单（5 分钟内可能一模一样，不提示异常）。
  ///
  /// ⚠️ 刻意**不叫 `refresh()`**：`GetxController` 自己有一个 `void refresh()`
  /// （内部走 `update()` 通知），重名会把框架语义盖掉。
  Future<void> refreshCurrent() =>
      ensureLoaded(state.type.value, force: true);

  /// 错误态重试。
  Future<void> retry() => ensureLoaded(state.type.value, force: true);
}
