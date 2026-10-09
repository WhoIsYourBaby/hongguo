import 'dart:async';

import 'package:get/get.dart';

import '../../core/network/dio_client.dart';
import '../../core/network/models/play_models.dart';
import '../../core/network/play_api.dart';
import '../../core/session/session_controller.dart';
import '../shell/shell_view.dart';
import 'play_history_state.dart';
import 'play_route.dart';

/// 观看历史逻辑 —— 对应 `specs/play_watch_history.yaml`，接真实 c05。
///
/// ## 规格硬线
/// 1. **每剧一条**（唯一键 userId + dramaId），列表顺序为服务端顺序（最近观看优先）；
/// 2. **游标分页**：`nextCursor` **原样回传**，客户端不构造、不解析；为 `null` 即到底；
/// 3. **`hasMore == false` 时不再发起翻页请求**，同一时刻只允许一个翻页请求；
/// 4. 删除单条 / 清空都**幂等**（记录不存在也返回成功）；
/// 5. **需登录** —— 未登录**不请求历史接口**，先走登录（redirect 回本页）；
/// 6. 点击条目进播放页要带 `startPositionMs = progressMs`，返回后刷新进度。
class PlayHistoryLogic extends GetxController {
  PlayHistoryLogic({PlayApi? api, bool Function()? isLoggedIn})
    : _api = api,
      _isLoggedIn = isLoggedIn ?? _defaultIsLoggedIn;

  final PlayApi? _api;
  final bool Function() _isLoggedIn;

  final state = PlayHistoryState();

  /// 每页条数（服务端默认 20、上限 100，越界夹取）。
  static const int pageSize = 20;

  /// 请求序号：只允许最新一次「第一页」请求写回（防迟到响应）。
  int _seq = 0;

  /// 点击条目后回到本页要刷新 —— 由 [openItem] 负责。
  bool _needsReloadAfterReturn = false;

  @override
  void onInit() {
    super.onInit();
    if (!_isLoggedIn()) {
      // guest：不请求接口（规格 guest 态）
      state.guest.value = true;
      state.loading.value = false;
      return;
    }
    unawaited(loadFirst());
  }

  /// 加载第一页（游标重置）。
  Future<void> loadFirst({bool refreshing = false}) async {
    final api = _api;
    if (api == null) {
      state.loading.value = false;
      state.error.value = '播放服务未就绪';
      return;
    }
    if (!_isLoggedIn()) {
      state.guest.value = true;
      state.loading.value = false;
      state.items.clear();
      return;
    }
    state.guest.value = false;

    final seq = ++_seq;
    if (refreshing) {
      state.refreshing.value = true;
    } else {
      state.loading.value = true;
      state.error.value = null;
    }
    state.loadMoreError.value = null;

    try {
      final data = (await api.history(limit: pageSize)).unwrap();
      if (seq != _seq) return; // 迟到响应：丢弃
      state.items.assignAll(data.list);
      state.nextCursor.value = data.nextCursor;
      state.hasMore.value = data.hasMore;
      state.error.value = null;
    } catch (e) {
      if (seq != _seq) return;
      // error：整块错误态（一条都没加载出来才用它）
      state.error.value = describeError(e);
    } finally {
      if (seq == _seq) {
        state.loading.value = false;
        state.refreshing.value = false;
      }
    }
  }

  /// 上滑加载更多。
  ///
  /// ⚠️ 三道守卫：`hasMore == false`、已在翻页、游标为空 —— 任一命中都直接返回。
  Future<void> loadMore() async {
    final api = _api;
    final cursor = state.nextCursor.value;
    if (api == null || !state.hasMore.value || state.loadingMore.value) return;
    if (cursor == null || cursor.isEmpty) return;

    state.loadingMore.value = true;
    state.loadMoreError.value = null;
    try {
      // ⚠️ 游标**原样回传**（不解析、不构造）
      final data = (await api.history(cursor: cursor, limit: pageSize)).unwrap();
      state.items.addAll(data.list);
      state.nextCursor.value = data.nextCursor;
      state.hasMore.value = data.hasMore;
    } catch (e) {
      // 翻页失败：**保留已加载内容**，只在底部提示
      state.loadMoreError.value = describeError(e);
    } finally {
      state.loadingMore.value = false;
    }
  }

  /// 删除单条（幂等）。
  ///
  /// 规格 `deleting_one`：该条进入处理中 → 成功后从列表移除 → 失败恢复并提示。
  Future<void> deleteOne(int dramaId) async {
    final api = _api;
    if (api == null || state.deletingDramaIds.contains(dramaId)) return;
    state.deletingDramaIds.add(dramaId);
    try {
      (await api.deleteHistory(dramaId)).unwrap();
      state.items.removeWhere((item) => item.dramaId == dramaId);
    } catch (e) {
      // 恢复（本来就没移除）+ 提示
      Get.snackbar('提示', describeError(e));
    } finally {
      state.deletingDramaIds.remove(dramaId);
    }
  }

  /// 清空全部（幂等；**不可恢复**，由视图做二次确认）。
  Future<void> clearAll() async {
    final api = _api;
    if (api == null || state.clearing.value) return;
    state.clearing.value = true;
    try {
      (await api.clearHistory()).unwrap();
      state.items.clear();
      state.nextCursor.value = null;
      state.hasMore.value = false;
      state.loadMoreError.value = null;
    } catch (e) {
      // 失败：保留列表并提示
      Get.snackbar('提示', describeError(e));
    } finally {
      state.clearing.value = false;
    }
  }

  /// 点击条目：进播放页并从 `progressMs` 续播；返回后刷新进度。
  Future<void> openItem(PlayHistoryItem item) async {
    // ⚠️ 本页跳的是**带集**模式，就查带集模式的登记（前缀判定在
    //    「只登记了只给剧的首集起播模式」时会误放行 → 实际落 `/notfound`）
    if (!playPatternRegistered(playRoutePattern)) {
      Get.snackbar('提示', '播放页（B2 批次）尚未接入');
      return;
    }
    _needsReloadAfterReturn = true;
    await Get.toNamed(
      playPath(item.dramaId, item.episodeId),
      arguments: {
        'dramaId': item.dramaId,
        'episodeId': item.episodeId,
        // ⚠️ 续播位置：不是从 0 开始（规格 acceptance）
        'startPositionMs': item.progressMs,
      },
    );
    if (_needsReloadAfterReturn) {
      _needsReloadAfterReturn = false;
      await loadFirst(refreshing: true);
    }
  }

  /// 未登录 → 去登录（redirect 回本页）；回来后重新加载。
  Future<void> goLogin() async {
    await Get.toNamed(
      '/login',
      arguments: {'redirect': playHistoryRoute},
    );
    if (_isLoggedIn()) {
      state.guest.value = false;
      await loadFirst();
    }
  }

  /// 空态的「去剧场」：回到主壳并切到剧场 Tab。
  ///
  /// 剧场是主壳的 `IndexedStack` 子视图（**不是路由**，D2），所以要切换 Tab 而不是导航。
  /// 这里只**读**主壳的 `ShellLogic`（不修改 shell 模块）。
  void goTheater() {
    if (Get.isRegistered<ShellLogic>()) {
      Get.find<ShellLogic>().switchTo(1);
      Get.until((route) => route.isFirst);
      return;
    }
    Get.offAllNamed('/');
  }

  static bool _defaultIsLoggedIn() {
    if (Get.isRegistered<SessionController>()) {
      return Get.find<SessionController>().isLoggedIn;
    }
    return false;
  }
}
