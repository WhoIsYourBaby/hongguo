import 'package:get/get.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/content_api.dart';
import '../../core/network/dio_client.dart';
import '../../core/network/models/content_models.dart';
import 'drama_detail_route.dart';
import 'drama_detail_state.dart';

/// 剧详情逻辑 —— 对应 `specs/content_drama_detail.yaml`，接真实 c03。
///
/// ## 硬规则（照规格实现）
/// 1. **集数以 `episodes` 数组为准**：`totalEpisodes` 只作参考展示，绝不用它补宫格。
/// 2. **每集能否播放只信 `canPlay`**（不做 `isFree` 自行推导）。
/// 3. **未登录时 `isFavorite == null`** → 收藏按「未收藏默认态」渲染，
///    **绝不显示「已收藏」**；点击先走登录。
/// 4. `20601` 单独成态（`notFound`），且**不渲染任何剧数据**。
/// 5. 本页**不请求播放地址**：播放必须经 B2 的播放页 + c05 凭证接口。
///
/// ## `ContentApi?` 可空
/// 与 `TheaterLogic` 一致：视图允许在 DI 缺失时降级为错误态而不是抛异常
/// （既有 `test/modules/splash_boot_test.dart` 只注入了部分依赖）。
class DramaDetailLogic extends GetxController {
  DramaDetailLogic(this._api);

  final ContentApi? _api;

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

  /// 收藏（剧维度）。
  ///
  /// ⚠️ **本期没有收藏接口**：`POST/DELETE /api/user/interaction/favorites` 属 c06，
  /// 而 `lib/core/network/` 里只有 `content_api.dart`（core 是 Lead 独占写域）——
  /// 所以这里**只做能如实做到的两件事**：
  /// - `isFavorite == null`（未登录）→ 跳登录，携带 `redirect` 回本页与 `intent`（规格
  ///   `navigation` 的未登录分支）；
  /// - 已登录 → 如实提示接口未接入，**不假装切换成功**（收藏态唯一可信来源是服务端）。
  Future<void> toggleFavorite() async {
    final detail = state.detail.value;
    if (detail == null) return;
    if (detail.isFavorite == null) {
      Get.toNamed(
        '/login',
        arguments: {
          'redirect': dramaDetailPath(dramaId),
          'intent': 'favorite:$dramaId',
        },
      );
      return;
    }
    Get.snackbar('提示', '收藏接口（c06）尚未接入，暂不能修改收藏状态');
  }

  /// 主按钮：有续播记录 → 播该集；否则 → 播 `episodes` 的**首项**（服务端已升序）。
  void openPrimary() {
    if (!state.hasEpisodes) return;
    openEpisode(state.resumeEpisode ?? state.episodes.first);
  }

  /// 某一集：进入播放页（**本页不请求播放地址，也不弹付费墙**）。
  ///
  /// `canPlay == false` 的加锁集**也先进入播放页**，由付费墙承接（规格 assumptions）。
  void openEpisode(EpisodeItem episode) {
    if (!routeRegistered(playRoute)) {
      Get.snackbar('提示', '播放页（B2 批次）尚未接入');
      return;
    }
    Get.toNamed(
      '$playRoute/$dramaId/${episode.id}',
      arguments: {
        'dramaId': dramaId,
        'episodeId': episode.id,
        'resumeProgressMs': state.resumeProgressMs,
      },
    );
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
