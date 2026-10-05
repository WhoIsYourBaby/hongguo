import 'package:get/get.dart';

import '../../core/network/content_api.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/models/content_models.dart';
import 'theater_state.dart';

/// 剧场（剧库）逻辑 —— 对应 `specs/content_drama_list.yaml`，接真实 c03。
///
/// ## 硬规则（照规格实现，别"顺手简化"）
/// 1. **筛选变化必须回第 1 页，且丢弃迟到响应** —— 用单调递增的 `_seq` 做防串号：
///    任何在途请求返回时若 `seq != _seq`，直接丢弃（不得写回列表）。
/// 2. **`page` / `pageSize` 以服务端回显为准**（越界会被夹取，客户端不自己推算）。
/// 3. **翻页只追加、不替换**，且同一时刻只允许一个翻页请求。
/// 4. **翻页失败保留已加载内容**（只在底部给重试）；**首屏失败才是整页错误态**。
/// 5. 分类 / 标签接口是**公开**的，未登录也能拿到；`dramas` 是可选登录。
///
/// ## `ContentApi?` 为什么可空
/// `TheaterView` 是 shell 的 **Tab 子视图**（不是路由，没有 Binding 可挂），
/// 由 view 自装配 logic。而既有的 `test/modules/splash_boot_test.dart` 会构建 shell 的
/// **全部 4 个 Tab**，却只注入了 `DioClient` / `SessionController` / `AccountApi` ——
/// 拿不到 `ContentApi` 时必须**降级为错误态**而不是抛异常（否则会连带打挂那条既有测试）。
/// 生产环境 `AppInjector` 一定注入了真实 `ContentApi`。
class TheaterLogic extends GetxController {
  TheaterLogic(this._api);

  final ContentApi? _api;

  final state = TheaterState();

  /// 请求序号：只允许**最新一次**请求写回列表（防迟到响应）。
  int _seq = 0;

  @override
  void onInit() {
    super.onInit();
    loadInitial();
  }

  /// 首屏：分类 / 标签与第一页**并发**拉取，互不阻塞（筛选条没回来时列表也能出）。
  Future<void> loadInitial() async {
    if (_api == null) {
      state.filtersLoading.value = false;
      state.firstLoading.value = false;
      state.error.value = '内容服务未就绪';
      return;
    }
    await Future.wait([loadFilters(), _loadFirstPage()]);
  }

  /// 分类 + 标签（两个公开接口并发，各自独立失败）。
  Future<void> loadFilters() async {
    final api = _api;
    if (api == null) return;
    state.filtersLoading.value = true;
    state.filtersError.value = null;
    try {
      // 先拿到两个 Future 再分别 await：并发，且不用 `Future.wait` 丢类型。
      final categoriesFuture = api.categories();
      final tagsFuture = api.tags();
      final categories = (await categoriesFuture).unwrap();
      final tags = (await tagsFuture).unwrap();
      state.categories.assignAll(categories);
      state.tags.assignAll(tags);
    } catch (e) {
      // 筛选条降级，不阻断列表。
      state.filtersError.value = describeError(e);
    } finally {
      state.filtersLoading.value = false;
    }
  }

  /// 切换分类（`null` = 全部；再次点同一个 = 取消 → 由 view 传 null）。
  void selectCategory(int? categoryId) {
    if (state.selectedCategoryId.value == categoryId) return;
    state.selectedCategoryId.value = categoryId;
    _resetAndReload();
  }

  /// 切换标签（单选，规格 assumptions）。`null` = 全部标签。
  void selectTag(int? tagId) {
    if (state.selectedTagId.value == tagId) return;
    state.selectedTagId.value = tagId;
    _resetAndReload();
  }

  /// 切换排序（`default` / `hot` / `newest`）。
  void selectSort(String sort) {
    if (state.sort.value == sort) return;
    state.sort.value = sort;
    _resetAndReload();
  }

  /// 清除全部筛选（回到「全部 + 全部标签 + 默认排序」）。
  void clearFilters() {
    state.selectedCategoryId.value = null;
    state.selectedTagId.value = null;
    state.sort.value = DramaSort.defaultSort;
    _resetAndReload();
  }

  /// 下拉刷新：保留筛选条件，回到第 1 页；失败时保留旧列表并提示。
  ///
  /// ⚠️ 刻意**不叫 `refresh()`**：`GetxController` 自己有一个 `void refresh()`
  /// （内部走 `update()` 通知），重名会把框架语义盖掉。
  Future<void> refreshList() async {
    final jobs = <Future<void>>[_loadFirstPage(refreshing: true)];
    // 筛选条之前失败了就顺手重试一次。
    if (state.filtersError.value != null || state.categories.isEmpty) {
      jobs.add(loadFilters());
    }
    await Future.wait(jobs);
  }

  /// 整页错误态的重试（也是「暂无剧集」空态的重新加载）。
  Future<void> retry() => _loadFirstPage();

  /// 上滑加载更多。
  Future<void> loadMore() async {
    final api = _api;
    if (api == null) return;
    if (state.loadingMore.value || state.firstLoading.value) return;
    if (!state.hasMore) return; // `no_more`：不再触发翻页请求
    state.loadingMore.value = true;
    state.loadMoreError.value = null;
    final seq = _seq; // 翻页沿用当前筛选的序号：筛选一变，这次翻页的返回也要被丢弃
    try {
      final paged = (await api.dramas(
        categoryId: state.selectedCategoryId.value,
        tagId: state.selectedTagId.value,
        sort: _sortParam,
        page: state.page.value + 1,
        pageSize: state.pageSize.value,
      )).unwrap();
      if (seq != _seq) return;
      state.items.addAll(paged.list); // 追加，不替换
      state.total.value = paged.total;
      state.page.value = paged.page;
      state.pageSize.value = paged.pageSize;
    } catch (e) {
      if (seq != _seq) return;
      state.loadMoreError.value = describeError(e); // 已加载内容保留
    } finally {
      if (seq == _seq) state.loadingMore.value = false;
    }
  }

  /// 筛选变化：清空旧列表 → 回第 1 页（`filter_changed`：不残留上一筛选的数据）。
  void _resetAndReload() {
    state.items.clear();
    state.total.value = 0;
    state.loadMoreError.value = null;
    _loadFirstPage();
  }

  /// `default` 等价于**不传**（契约：sort 不传 = default）。
  String? get _sortParam =>
      state.sort.value == DramaSort.defaultSort ? null : state.sort.value;

  Future<void> _loadFirstPage({bool refreshing = false}) async {
    final api = _api;
    if (api == null) {
      state.firstLoading.value = false;
      state.refreshing.value = false;
      state.error.value = '内容服务未就绪';
      return;
    }
    final seq = ++_seq; // 递增：所有更早的在途请求就此作废
    if (refreshing) {
      state.refreshing.value = true;
    } else {
      state.firstLoading.value = true;
      state.error.value = null;
    }
    state.loadMoreError.value = null;
    try {
      final paged = (await api.dramas(
        categoryId: state.selectedCategoryId.value,
        tagId: state.selectedTagId.value,
        sort: _sortParam,
        page: 1,
        pageSize: state.pageSize.value,
      )).unwrap();
      if (seq != _seq) return; // 迟到的响应：丢弃
      state.items.assignAll(paged.list);
      state.total.value = paged.total;
      // 服务端回显优先（夹取后可能与请求值不同）。
      state.page.value = paged.page;
      state.pageSize.value = paged.pageSize;
      state.error.value = null;
    } catch (e) {
      if (seq != _seq) return;
      if (refreshing) {
        // refreshing：保留旧列表并提示（不清空）。
        _notify('刷新失败', describeError(e));
      } else {
        state.error.value = describeError(e);
        state.items.clear();
        state.total.value = 0;
      }
    } finally {
      if (seq == _seq) {
        state.firstLoading.value = false;
        state.refreshing.value = false;
      }
    }
  }

  void _notify(String title, String message) {
    if (Get.context == null) return;
    Get.snackbar(title, message);
  }
}
