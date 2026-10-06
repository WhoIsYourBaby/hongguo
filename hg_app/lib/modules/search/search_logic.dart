import 'dart:async';

import 'package:get/get.dart';

import '../../core/constants/error_code.dart';
import '../../core/network/api_exception.dart';
import '../../core/network/dio_client.dart' show describeError;
import '../../core/network/search_api.dart';
import '../../core/session/session_controller.dart';
import 'search_state.dart';

/// 限流冷却时长（秒）。
///
/// 规格 `rate_limited` 要求「**临时禁用提交**，输入内容保留，不是让用户反复点」。
/// 服务端窗口是 60 秒，但让用户干等 60s 体验很差；这里禁 30 秒并在按钮上显示剩余秒数
/// —— 用户既不会被无意义的连点打回 429，也不会觉得页面卡死。
const int kSearchCooldownSeconds = 30;

/// 搜索页逻辑 —— `specs/content_search.yaml`，接真实 c08（`SearchApi`）。
///
/// ## 硬规则（跟着服务端行为，不要「修正」它）
/// 1. **结果不重排**：服务端已按「完全匹配 > 前缀匹配 > 播放量」三档排好，
///    客户端只管原序渲染。
/// 2. **空词 / 纯符号 / 命中 BLOCK 词 → 服务端返回空列表且不写历史** ——
///    这是**正确行为**，页面按「没有结果」渲染即可，不要伪造推荐结果
///    （规格 `empty_result`：不得本地伪造推荐结果）。
/// 3. **限流是 30 次/分/IP**（HTTP 429 + `21101`）→ 不做实时联想；
///    命中后进 `rateLimited` 态 + 冷却禁用，而不是让用户反复点。
/// 4. **`/hot` 与 `/history` 不在那条限流里** —— 搜不动时它们仍可用。
/// 5. **未登录也能搜**（可选登录），但**不显示历史区块**且不写历史；
///    只给一个不阻塞的「登录查看更多」入口（规格 `guest` + `navigation`）。
///
/// ## `SearchApi?` 为什么可空
/// 与 `TheaterLogic` / `RankingLogic` 同因：本页由剧场顶栏压栈进入、没有路由 Binding，
/// 由 view 自装配；既有测试（`splash_boot_test`）会构建主壳但不会注入 `SearchApi`
/// —— 拿到 null 时降级为错误态，不抛异常。
class SearchLogic extends GetxController {
  SearchLogic(this._api, this._session);

  final SearchApi? _api;
  final SessionController? _session;

  final state = SearchState();

  /// 请求序号：防迟到响应覆盖新搜索的结果（用户快速改词时会用到）。
  int _seq = 0;

  Timer? _cooldownTimer;

  bool get isLoggedIn => _session?.isLoggedIn ?? false;

  @override
  void onInit() {
    super.onInit();
    // 热搜是公开接口，进页面就取（规格 `initial`）。
    unawaited(loadHot());
    // ⚠️ 历史**无条件走一次**：未登录时它不发任何请求（规格 `initial`：未登录不请求历史），
    //    只把 `historyLoaded` 置位 —— 视图靠这个 Rx 判断「登录态探测已完成」，
    //    否则未注入 SessionController 时 Obx 里读不到任何 observable 会直接抛错。
    unawaited(loadHistory());
  }

  @override
  void onClose() {
    _cooldownTimer?.cancel();
    super.onClose();
  }

  // ────────────────────────── 热搜 ──────────────────────────

  Future<void> loadHot() async {
    final api = _api;
    if (api == null) {
      state.hotError.value = '搜索服务未就绪';
      return;
    }
    state.hotLoading.value = true;
    state.hotError.value = '';
    try {
      final words = (await api.hot()).unwrap();
      state.hotWords.assignAll(words);
    } catch (e) {
      state.hotError.value = describeError(e);
    } finally {
      state.hotLoading.value = false;
    }
  }

  // ────────────────────────── 历史 ──────────────────────────

  /// 拉取搜索历史。**未登录直接清空并返回**（不请求 400/403）。
  Future<void> loadHistory() async {
    if (!isLoggedIn) {
      state.history.clear();
      state.historyLoaded.value = true;
      state.historyError.value = '';
      return;
    }
    final api = _api;
    if (api == null) return;
    state.historyLoading.value = true;
    state.historyError.value = '';
    try {
      final rows = (await api.history()).unwrap();
      state.history.assignAll(rows);
    } catch (e) {
      // 历史失败**不影响搜索**（它是辅助区），只在区块内给一句提示
      state.historyError.value = describeError(e);
    } finally {
      state.historyLoading.value = false;
      state.historyLoaded.value = true;
    }
  }

  /// 清空历史（规格：二次确认后调用；接口幂等）。
  Future<void> clearHistory() async {
    final api = _api;
    if (api == null) return;
    try {
      await api.clearHistory();
      state.history.clear();
      state.historyError.value = '';
    } catch (e) {
      state.historyError.value = describeError(e);
    }
  }

  // ────────────────────────── 输入 ──────────────────────────

  /// 输入变化：只改本地状态；**清空输入即回到初始态**（热搜/历史重新出现）。
  void onInputChanged(String value) {
    state.input.value = value;
    if (value.trim().isEmpty && state.phase.value != SearchPhase.searching) {
      cancelSearch();
    }
  }

  /// 清空输入（点输入框右侧的 ×）。
  void clearInput() {
    state.input.value = '';
    cancelSearch();
  }

  /// 点热词 / 历史词：**直接发起搜索**，不需要用户再点一次「搜索」。
  Future<void> searchByWord(String word) {
    state.input.value = word;
    return submit(word);
  }

  // ────────────────────────── 搜索 ──────────────────────────

  /// 提交搜索。空词是**无操作**（规格 `interactions`：空词提交视为无操作）。
  Future<void> submit(String raw) async {
    final q = raw.trim();
    if (q.isEmpty) return;
    if (state.cooldownSeconds.value > 0) return; // 冷却中：按钮已禁用，这里再兜一层
    if (state.phase.value == SearchPhase.searching) return; // 防连点

    final api = _api;
    state.query.value = q;
    state.input.value = q;
    state.stripMessage.value = '';
    state.message.value = '';

    if (api == null) {
      state.phase.value = SearchPhase.error;
      state.message.value = '搜索服务未就绪';
      return;
    }

    final seq = ++_seq;
    state.phase.value = SearchPhase.searching;
    state.items.clear();
    state.total.value = 0;
    state.hasMore.value = false;

    try {
      final data = (await api.search(q: q, page: 1, pageSize: state.pageSize)).unwrap();
      if (seq != _seq) return; // 迟到响应：丢弃
      state.items.assignAll(data.list); // ⚠️ 原序，不排序
      state.total.value = data.total;
      state.page.value = data.page;
      state.hasMore.value = data.page * data.pageSize < data.total;
      state.phase.value = SearchPhase.results;

      // 服务端在登录时会顺手记一条历史（命中 BLOCK / 空词时不会记）→ 刷新列表。
      // ⚠️ 不要本地乐观插入：屏蔽词被拦时服务端不写，本地插入会显示出一条
      //    服务端根本没有的历史（下次进页面又消失）。
      if (isLoggedIn) unawaited(loadHistory());
    } catch (e) {
      if (seq != _seq) return;
      if (_isThrottled(e)) {
        state.phase.value = SearchPhase.rateLimited;
        // 文案取契约 `21101` 的固定说法（规格 `rate_limited` 明确要求这句）
        state.message.value = ErrorCode.messageFor(
          ErrorCode.searchThrottled,
        );
        _startCooldown();
      } else if (state.items.isNotEmpty) {
        // 已有结果：保留结果 + 顶部错误条（规格 `error`：保留输入与已有结果）
        state.phase.value = SearchPhase.results;
        state.stripMessage.value = describeError(e);
      } else {
        state.phase.value = SearchPhase.error;
        state.message.value = describeError(e);
      }
    }
  }

  /// 翻页：**追加**而不是替换（规格 `loading_more`），同一时刻只允许一个请求。
  Future<void> loadMore() async {
    if (state.loadingMore.value || !state.hasMore.value) return;
    if (state.phase.value != SearchPhase.results) return;
    final api = _api;
    if (api == null) return;

    final seq = _seq;
    final next = state.page.value + 1;
    state.loadingMore.value = true;
    try {
      final data = (await api.search(
        q: state.query.value,
        page: next,
        pageSize: state.pageSize,
      )).unwrap();
      if (seq != _seq) return; // 这一页属于上一轮搜索 → 丢弃
      state.items.addAll(data.list);
      state.total.value = data.total;
      state.page.value = data.page;
      state.hasMore.value = data.page * data.pageSize < data.total;
    } catch (e) {
      if (seq != _seq) return;
      state.stripMessage.value = describeError(e);
    } finally {
      if (seq == _seq) state.loadingMore.value = false;
    }
  }

  /// 重试当前关键词（错误态 / 顶部错误条）。
  Future<void> retry() => submit(state.query.value);

  /// 取消本次搜索：回到初始态（规格 `searching`：可取消本次搜索）。
  void cancelSearch() {
    _seq++;
    state.items.clear();
    state.total.value = 0;
    state.hasMore.value = false;
    state.loadingMore.value = false;
    state.stripMessage.value = '';
    state.message.value = '';
    state.phase.value = SearchPhase.initial;
  }

  // ────────────────────────── 内部 ──────────────────────────

  /// 限流判定：429 是**框架级**失败（`HttpFailure.isThrottled`）；
  /// 若某个路径把它当业务码透出来，则看 `21101`。两条都要认，
  /// 否则「搜索过于频繁」会掉进通用错误态。
  bool _isThrottled(Object e) {
    if (e is HttpFailure && e.isThrottled) return true;
    return e is BizException && e.code == ErrorCode.searchThrottled;
  }

  void _startCooldown() {
    _cooldownTimer?.cancel();
    state.cooldownSeconds.value = kSearchCooldownSeconds;
    _cooldownTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      final left = state.cooldownSeconds.value - 1;
      state.cooldownSeconds.value = left < 0 ? 0 : left;
      if (left <= 0) {
        timer.cancel();
        _cooldownTimer = null;
      }
    });
  }
}
