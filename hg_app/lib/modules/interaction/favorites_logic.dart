import 'dart:async';

import 'package:get/get.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/interaction_api.dart';
import '../../core/network/models/content_models.dart';
import '../../core/session/session_controller.dart';
import '../play/play_route.dart'
    show playFirstEpisodePath, playFirstEpisodePattern, playPatternRegistered;
import '../shell/shell_view.dart';
import 'favorites_state.dart';
import 'interaction_routes.dart';

/// 「我的收藏」逻辑 —— 对应 `specs/interaction_favorites.yaml`，接真实 c06。
///
/// ## 规格硬线
/// 1. **收藏是「剧」维度**：列表项是 `DramaCard`，取消收藏传 `dramaId`；
/// 2. **页码分页**（不是游标）：读响应的 `list/total/page/pageSize`，
///    `hasMore = 已加载条数 < total`；
/// 3. **取消收藏幂等**：记录不存在也返回成功 → 一律从列表移除；
/// 4. **已下架的剧不展示但记录保留** —— 服务端已过滤，客户端**只做移除，
///    绝不因为看不到就本地删收藏**（规格 immutable；重新上架后服务端会再给回来）；
/// 5. **需登录**：未登录**不请求接口**，先走登录（redirect 回本页）；
/// 6. 从**播放页**返回后**重拉第一页**：播放页里取消过收藏（剧维度）的剧不能不出现
///    （规格 acceptance：「不被本地缓存复活」）。
class FavoritesLogic extends GetxController {
  FavoritesLogic({InteractionApi? api, bool Function()? isLoggedIn})
    : _api = api,
      _isLoggedIn = isLoggedIn ?? _defaultIsLoggedIn;

  final InteractionApi? _api;
  final bool Function() _isLoggedIn;

  final state = FavoritesState();

  /// 每页条数（服务端默认 20、上限 100，越界夹取）。
  static const int pageSize = 20;

  /// 请求序号：只允许最新一次「第一页」请求写回（防迟到响应覆盖新数据）。
  int _seq = 0;

  /// 是否需要在从**播放页**返回后重拉（见类注释第 6 条）。
  bool _needsReloadAfterReturn = false;

  @override
  void onInit() {
    super.onInit();
    if (!_isLoggedIn()) {
      // guest：不请求接口（规格 `guest` 态）
      state.guest.value = true;
      state.loading.value = false;
      return;
    }
    unawaited(loadFirst());
  }

  /// 加载第一页（页码重置；同时用作「下拉刷新」）。
  Future<void> loadFirst({bool refreshing = false}) async {
    // ⚠️ 未登录一律不请求（规格 guest 态）—— 放在这里而不是只在 onInit：
    //    登出后重试、或从播放页返回触发的重拉都要走同一道闸。
    if (!_isLoggedIn()) {
      state.guest.value = true;
      state.loading.value = false;
      state.refreshing.value = false;
      return;
    }
    final api = _api;
    if (api == null) {
      state.loading.value = false;
      state.refreshing.value = false;
      state.error.value = '互动服务未就绪';
      return;
    }
    final seq = ++_seq;
    if (refreshing) {
      state.refreshing.value = true;
    } else {
      state.loading.value = true;
    }
    state.error.value = null;
    state.loadMoreError.value = null;
    try {
      final data = (await api.favorites(page: 1, pageSize: pageSize)).unwrap();
      if (seq != _seq) return; // 迟到响应：丢弃
      state.items.assignAll(data.list);
      state.total.value = data.total;
      state.page.value = data.page <= 0 ? 1 : data.page;
      state.hasMore.value = data.list.length < data.total;
      state.guest.value = false;
    } on BizException catch (e) {
      if (seq != _seq) return;
      if (_isAuthError(e.code)) return _toGuest();
      state.error.value = e.message;
    } on HttpFailure catch (e) {
      if (seq != _seq) return;
      state.error.value = e.isThrottled
          ? '操作太频繁，请稍后再试'
          : describeError(e);
    } catch (e) {
      if (seq != _seq) return;
      state.error.value = describeError(e);
    } finally {
      if (seq == _seq) {
        state.loading.value = false;
        state.refreshing.value = false;
      }
    }
  }

  /// 上滑翻页（同一时刻只允许一个请求；`hasMore == false` 时**不请求**）。
  Future<void> loadMore() async {
    final api = _api;
    if (api == null || !state.hasMore.value) return;
    if (state.loadingMore.value || state.loading.value || state.refreshing.value) return;

    final nextPage = state.page.value + 1;
    state.loadingMore.value = true;
    state.loadMoreError.value = null;
    try {
      final data = (await api.favorites(page: nextPage, pageSize: pageSize)).unwrap();
      final existing = state.items.map((d) => d.id).toSet();
      // 翻页也去重：服务端排序稳定，但边界上仍可能重复
      state.items.addAll(data.list.where((d) => !existing.contains(d.id)));
      state.total.value = data.total;
      state.page.value = data.page <= 0 ? nextPage : data.page;
      state.hasMore.value = state.items.length < data.total;
    } on BizException catch (e) {
      if (_isAuthError(e.code)) return _toGuest();
      state.loadMoreError.value = e.message;
    } on HttpFailure catch (e) {
      state.loadMoreError.value = e.isThrottled
          ? '操作太频繁，请稍后再试'
          : describeError(e);
    } catch (e) {
      state.loadMoreError.value = describeError(e);
    } finally {
      state.loadingMore.value = false;
    }
  }

  /// 取消收藏（行内按钮 / 左滑）。
  ///
  /// ⚠️ **不伪造计数**：删掉这一行后本页不再展示它的 `favoriteCount`；
  /// 服务端返回的是**整部剧**的收藏总数（变更后），
  /// 若将来要就地展示，直接用 `result.favoriteCount`，**不要本地 ±1**。
  Future<bool> removeFavorite(DramaCard card) async {
    final api = _api;
    if (api == null) {
      _toast('提示', '互动服务未就绪');
      return false;
    }
    if (!_isLoggedIn()) {
      await goLogin();
      return false;
    }
    // 该行处理中：禁止重复点击（规格 `cancel_submitting`）
    if (state.removingIds.contains(card.id)) return false;
    state.removingIds.add(card.id);
    try {
      await api.unfavorite(card.id); // 幂等：不存在也算成功
      state.items.removeWhere((d) => d.id == card.id);
      // 「我的收藏总数」是列表条数；不是剧的 favoriteCount
      state.total.value = state.total.value > 0 ? state.total.value - 1 : 0;
      state.hasMore.value = state.items.length < state.total.value;
      _toast('已取消收藏', '《${card.title}》已从收藏中移除');
      return true;
    } on BizException catch (e) {
      if (_isAuthError(e.code)) {
        await goLogin();
        return false;
      }
      _toast('取消收藏失败', e.message);
      return false;
    } catch (e) {
      // 失败：该项恢复（本实现从不乐观移除，所以只需提示）
      _toast('取消收藏失败', describeError(e));
      return false;
    } finally {
      state.removingIds.remove(card.id);
    }
  }

  /// 点击卡片 → **播放页首集起播**（产品口径 2026-10-09：不再经剧详情中转，也不消费观看记录）。
  ///
  /// 只传 `dramaId`（`/play/:dramaId`）—— 播哪一集由播放页取 c03 详情的**第 1 集**决定，
  /// 起播位恒为 0；本页**不查、也不传**观看记录（续播只在剧详情主按钮与观看历史上）。
  ///
  /// ⚠️ **返回后必须重拉第一页**：播放页里能**取消收藏**（剧维度、与「我的收藏」
  /// 是同一份记录），不重拉就会「在播放器里取消了收藏，退回列表还在」。
  ///
  /// ⚠️ 重拉**不看登录态**：登录可能在播放页里失效（20003 只清本地会话），
  /// 那种情况下更要重拉 —— `loadFirst` 自己会走未登录闸门并把页面切到 guest 态。
  Future<void> openPlay(int dramaId) async {
    // 本页跳的是**首集起播**模式，就查该模式的登记（前缀判定会误放行 → 落 /notfound）
    if (!playPatternRegistered(playFirstEpisodePattern)) {
      _toast('提示', '播放页尚未接入');
      return;
    }
    _needsReloadAfterReturn = true;
    await Get.toNamed(playFirstEpisodePath(dramaId), arguments: {'dramaId': dramaId});
    if (_needsReloadAfterReturn) {
      _needsReloadAfterReturn = false;
      await loadFirst(refreshing: true);
    }
  }

  /// 未登录 → 去登录（`redirect` 回本页）；回来后加载列表。
  Future<void> goLogin() async {
    await Get.toNamed('/login', arguments: {'redirect': favoritesRoute});
    if (_isLoggedIn()) {
      state.guest.value = false;
      await loadFirst();
    }
  }

  /// 空态的「去剧场逛逛」：切到主壳的剧场 Tab（剧场**不是路由**，是 `IndexedStack` 子视图）。
  void goTheater() {
    if (Get.isRegistered<ShellLogic>()) {
      Get.find<ShellLogic>().switchTo(1);
      Get.until((route) => route.isFirst);
      return;
    }
    Get.offAllNamed('/');
  }

  /// 轻提示。
  ///
  /// ⚠️ 提示是 **UI 副作用**：没有挂载 UI（纯逻辑单测、或页面已卸载）时直接跳过 ——
  ///    否则 GetX 的 snackbar 队列会抛出**异步未捕获异常**，把业务结果本身也带崩。
  void _toast(String title, String message) {
    if (Get.context == null) return;
    Get.snackbar(title, message);
  }

  void _toGuest() {
    state.guest.value = true;
    state.loading.value = false;
    state.items.clear();
  }

  static bool _isAuthError(int code) =>
      code == ErrorCode.unauthorized || code == ErrorCode.accountDisabled;

  static bool _defaultIsLoggedIn() {
    if (Get.isRegistered<SessionController>()) {
      return Get.find<SessionController>().isLoggedIn;
    }
    return false;
  }
}
