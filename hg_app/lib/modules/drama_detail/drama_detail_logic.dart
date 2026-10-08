import 'package:get/get.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/content_api.dart';
import '../../core/network/interaction_api.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/models/content_models.dart';
import '../../core/network/models/interaction_models.dart';
import '../../core/session/session_controller.dart';
import '../interaction/report_dialog_view.dart';
import 'drama_detail_route.dart';
import 'drama_detail_state.dart';

/// 剧详情逻辑 —— 对应 `specs/content_drama_detail.yaml`，接真实 c03。
///
/// ## 硬规则（照规格实现）
/// 1. **集数以 `episodes` 数组为准**：`totalEpisodes` 只作参考展示，绝不用它补宫格。
/// 2. **每集能否播放只信 `canPlay`**（不做 `isFree` 自行推导）。
/// 3. **未登录时 `isFavorite == null`** → 收藏按「未收藏默认态」渲染，
///    **绝不显示「已收藏」**；点击先走登录。
/// 3b. **收藏已接 c06**（`POST/DELETE /api/user/interaction/favorites`）：
///    切换后以**服务端返回的 `favorited`** 为准更新本页状态；登录回来后重取详情
///    （那时才拿得到登录态的三态 `isFavorite`）。
/// 4. `20601` 单独成态（`notFound`），且**不渲染任何剧数据**。
/// 5. 本页**不请求播放地址**：播放必须经 B2 的播放页 + c05 凭证接口。
///
/// ## `ContentApi?` 可空
/// 与 `TheaterLogic` 一致：视图允许在 DI 缺失时降级为错误态而不是抛异常
/// （既有 `test/modules/splash_boot_test.dart` 只注入了部分依赖）。
class DramaDetailLogic extends GetxController {
  DramaDetailLogic(
    this._api, {
    InteractionApi? interactionApi,
    bool Function()? isLoggedIn,
  }) : _interactionApi = interactionApi ?? _defaultInteractionApi(),
       _isLoggedIn = isLoggedIn ?? _defaultIsLoggedIn;

  final ContentApi? _api;

  /// 收藏（c06，**剧维度**）。已在 `lib/core/di/app_injector.dart` 全局注册 →
  /// 默认从 DI 取，**不需要改 `app_pages.dart` 的 binding**。
  final InteractionApi? _interactionApi;

  final bool Function() _isLoggedIn;

  final state = DramaDetailState();

  /// 请求序号：只允许最新一次请求写回（防迟到响应）。
  int _seq = 0;

  /// 路由参数（`/drama/:id` 的 `id`，也兼容 `dramaId` 与 `Get.arguments`）。
  int dramaId = 0;

  @override
  void onInit() {
    super.onInit();
    dramaId = _readDramaId();
    load();
  }

  /// 拉取详情（`refreshing = true` 时走下拉刷新语义：保留旧内容）。
  Future<void> load({bool refreshing = false}) async {
    final api = _api;
    if (api == null) {
      state.loading.value = false;
      state.error.value = '内容服务未就绪';
      return;
    }
    if (dramaId <= 0) {
      // 路由参数可能晚于控制器构造（binding 里 lazyPut / 先 put 后导航两种顺序都要能work）
      dramaId = _readDramaId();
    }
    if (dramaId <= 0) {
      // 参数缺失 → 与「剧不存在」同态（规格：缺失时无法加载）
      state.loading.value = false;
      state.notFound.value = true;
      return;
    }    final seq = ++_seq;
    if (refreshing) {
      state.refreshing.value = true;
    } else {
      state.loading.value = true;
      state.error.value = null;
    }
    try {
      final detail = (await api.dramaDetail(dramaId)).unwrap();
      if (seq != _seq) return; // 迟到响应：丢弃
      state.detail.value = detail;
      state.notFound.value = false;
      state.error.value = null;
      // 新详情到手 → 丢掉本地收藏**覆盖**（以服务端的三态与计数为准）。
      // ⚠️ 两个都要清：只清 `favoriteOverride` 会留下上一代的 `favoriteCountOverride`，
      //    于是 `isFavorite` 是新的、`favoriteCount` 还是旧数字（刷新后不同源）。
      state.favoriteOverride.value = null;
      state.favoriteCountOverride.value = null;
    } on BizException catch (e) {
      if (seq != _seq) return;
      if (e.code == ErrorCode.dramaUnavailable) {
        // 20601：不渲染任何剧数据
        state.notFound.value = true;
        state.notFoundMessage.value = e.message;
        state.detail.value = null;
      } else {
        state.error.value = e.message;
      }
    } catch (e) {
      if (seq != _seq) return;
      // error_network：保留骨架 + 重试；已有内容时不清空
      state.error.value = describeError(e);
    } finally {
      if (seq == _seq) {
        state.loading.value = false;
        state.refreshing.value = false;
      }
    }
  }

  /// 下拉刷新（重新拉详情，含续播位置与收藏态）。
  ///
  /// ⚠️ 刻意**不叫 `refresh()`**：`GetxController` 自己有一个 `void refresh()`
  /// （内部走 `update()` 通知），重名会把框架语义盖掉。
  Future<void> refreshDetail() => load(refreshing: true);

  /// 切换收藏（**剧维度**：本页收藏与播放器内是同一份记录，规格 `:24`）。
  ///
  /// 口径（`content_drama_detail.yaml`）：
  /// - `:25` 未登录时 `isFavorite == null` → **不得当 false 渲染成「未收藏」**；
  /// - `:124` `guest` 态：按钮显示未收藏默认态但**不显示已收藏**，点击**先走登录流程**；
  /// - `:127` `empty_episodes` 时收藏**仍可用**（本方法不依赖 `episodes`）；
  /// - `:32/:98` 支持「收藏 / 取消收藏整部剧」的切换。
  ///
  /// ⚠️ 更新 UI 用**服务端返回的 `favorited`**（写接口的返回值），不做本地取反。
  Future<void> toggleFavorite() async {
    final detail = state.detail.value;
    if (detail == null) return;

    final current = state.isFavorite; // 三态：null = 未登录/未知
    if (current == null) {
      await Get.toNamed(
        '/login',
        arguments: {
          'redirect': dramaDetailPath(dramaId),
          'intent': 'favorite:$dramaId',
        },
      );
      // 登录回来重取详情：只有在登录态下，详情里才会给出真实的 `isFavorite`
      if (_isLoggedIn()) await load(refreshing: true);
      return;
    }

    if (state.favoriteSubmitting.value) return;
    final api = _interactionApi;
    if (api == null) {
      _toast('提示', '互动服务未就绪');
      return;
    }

    state.favoriteSubmitting.value = true;
    try {
      final result = current
          ? (await api.unfavorite(dramaId)).unwrap()
          : (await api.favorite({'dramaId': dramaId})).unwrap();
      state.favoriteOverride.value = result.favorited; // 服务端说了算
      state.favoriteCountOverride.value = result.favoriteCount;
      _toast(result.favorited ? '已收藏' : '已取消收藏', state.detail.value?.title ?? '');
    } on BizException catch (e) {
      if (e.code == ErrorCode.unauthorized || e.code == ErrorCode.accountDisabled) {
        // 会话失效：交给统一登出逻辑，并回到 guest 的「未知」三态
        state.favoriteOverride.value = null;
        _toast('提示', e.message);
        return;
      }
      _toast(current ? '取消收藏失败' : '收藏失败', e.message);
    } catch (e) {
      _toast(current ? '取消收藏失败' : '收藏失败', describeError(e));
    } finally {
      state.favoriteSubmitting.value = false;
    }
  }


  /// 举报本剧（**剧维度**）—— 入口在本页**右上角**（`_FloatBar`），产品口径 2026-10：
  /// 原推荐流的「更多 → 举报本集」已移除，举报统一落在本页，且**报的是整部剧**
  /// （`ReportTargetType.drama` + `dramaId`，不是某一集 —— 本页没有"当前集"的概念）。
  ///
  /// 口径依据 `specs/interaction_report_dialog.yaml`：`:24`「举报需登录」→ 未登录**先走
  /// 登录流程**（与 [toggleFavorite] 同一套：只带 `redirect` 回本页，不弹轻提示 —— 本页
  /// 两个需要登录的动作口径保持一致）。
  ///
  /// ⚠️ `content_drama_detail.yaml` 原来把「举报剧入口」列在 `open_questions` 里
  /// （位置未定）；现已定案，规格已同步。
  Future<void> tapReport() async {
    if (state.detail.value == null) return;
    if (!_isLoggedIn()) {
      await Get.toNamed('/login', arguments: {'redirect': dramaDetailPath(dramaId)});
      return;
    }
    await showReportDialog(
      targetType: ReportTargetType.drama,
      targetId: dramaId,
      redirectPath: dramaDetailPath(dramaId),
    );
  }

  /// 轻提示 —— **提示是 UI 副作用**：没有挂载 UI（纯逻辑单测、页面已卸载）时直接跳过，
  /// 否则 GetX 的 snackbar 队列会抛**异步未捕获异常**，把业务结果一起带崩。
  void _toast(String title, String message) {
    if (Get.context == null) return;
    Get.snackbar(title, message);
  }

  static InteractionApi? _defaultInteractionApi() {
    if (Get.isRegistered<InteractionApi>()) return Get.find<InteractionApi>();
    return null;
  }

  static bool _defaultIsLoggedIn() {
    if (Get.isRegistered<SessionController>()) {
      return Get.find<SessionController>().isLoggedIn;
    }
    return false;
  }

  /// 主按钮：有续播记录 → 播该集**并携带起播位**；否则 → 播 `episodes` 的**首项**
  /// （服务端已升序）且从 0 开始。
  ///
  /// ⚠️ 这颗按钮是**「用户显式确认继续播放」的唯一入口之一**（另一个是观看历史列表）。
  /// 产品口径（2026-10）：续播必须由用户手动确认 —— 推荐流、以及本页的**剧集宫格**
  /// 都不得自动消费观看记录。
  void openPrimary() {
    if (!state.hasEpisodes) return;
    final resume = state.resumeEpisode;
    if (resume == null) {
      openEpisode(state.episodes.first);
      return;
    }
    openEpisode(resume, resume: true);
  }

  /// 某一集：进入播放页（**本页不请求播放地址，也不弹付费墙**）。
  ///
  /// `canPlay == false` 的加锁集**也先进入播放页**，由付费墙承接（规格 assumptions）。
  ///
  /// [resume] 为真才把续播位传给播放页；**默认 false = 从 0 开始**
  /// （宫格点任意一集都属于"显式选集"，包括点到的正好是续播那一集 —— 那是重看，
  /// 不是"继续看"，与播放页内 `switchToEpisode` 的口径一致）。
  Future<void> openEpisode(EpisodeItem episode, {bool resume = false}) async {
    if (!routeRegistered(playRoute)) {
      Get.snackbar('提示', '播放页（B2 批次）尚未接入');
      return;
    }
    final resumeProgressMs = state.resumeProgressMs;
    await Get.toNamed(
      '$playRoute/$dramaId/${episode.id}',
      arguments: {
        'dramaId': dramaId,
        'episodeId': episode.id,
        // ⚠️ 参数名统一用播放页规格里的 `startPositionMs`（c03 那边叫 `resumeProgressMs`，
        //    只是同一份数据的两个名字，别再把 c03 的字段名当路由参数传）。
        //    缺省**不带**这个 key —— 播放页读不到就从 0 起播。
        //    绝不无条件带上：那会让"点第 5 集"也 seek 到第 1 集的续播位。
        if (resume && resumeProgressMs != null)
          'startPositionMs': resumeProgressMs,
      },
    );
    // ⚠️ **返回后必须重拉详情** —— 规格明文要求（`content_drama_detail.yaml:164` 与
    //    `play_player.yaml:223` 都写「返回后上一页应刷新续播位置与**收藏态**」）。
    //    播放页里也能收藏（剧维度、同一份记录），不重拉就会「在播放器里收藏了，
    //    退回详情页仍显示未收藏 + 旧数字」，且续播位置也是旧的。
    //    同款写法见本文件 `toggleFavorite` 的登录返回、以及收藏列表的 `_needsReloadAfterReturn`。
    if (_isLoggedIn()) await load(refreshing: true);
  }

  int _readDramaId() {
    for (final key in const ['id', 'dramaId']) {
      final parsed = int.tryParse(Get.parameters[key] ?? '');
      if (parsed != null && parsed > 0) return parsed;
    }
    final args = Get.arguments;
    if (args is Map) {
      for (final key in const ['dramaId', 'id']) {
        final raw = args[key];
        if (raw is int && raw > 0) return raw;
        if (raw is String) {
          final parsed = int.tryParse(raw);
          if (parsed != null && parsed > 0) return parsed;
        }
      }
    }
    return 0;
  }
}
