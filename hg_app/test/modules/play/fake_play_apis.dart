// B2 播放页 widget 测试共用的假实现与夹具。
//
// ⚠️ 文件名**不带 `_test`** —— 它不是用例，只被 `*_test.dart` import。
// ⚠️ 播放器假实现（`FakePlaybackEngine`）刻意放在 `test/` 而不是 `lib/`：
//    测试环境没有真实解码器，真起 `VideoPlayerController` 会抛
//    `MissingPluginException`；`lib/modules/play/` 里也不允许出现任何
//    测试替身（验收要求 `grep -rniE "mock" lib/modules/play/` 为空）。
import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/models/content_models.dart';
import 'package:hg_app/core/network/models/play_models.dart';
import 'package:hg_app/core/network/play_api.dart';
import 'package:hg_app/modules/play/playback_engine.dart';

import '../fake_content_api.dart' show ok;

/// ────────────────────────── 夹具 ──────────────────────────

Paywall paywallFixture({
  int priceCoin = 38,
  int coinBalance = 0,
  VipPlanBrief? vipPlan = const VipPlanBrief(
    id: 1,
    name: '会员月卡',
    days: 30,
    priceCents: 10000,
  ),
}) => Paywall(
  dramaId: 4485,
  dramaTitle: '你好少年',
  priceCoin: priceCoin,
  coinBalance: coinBalance,
  vipPlan: vipPlan,
);

/// 播放凭证夹具（默认：可播、2 小时后过期）。
EpisodeCredential credentialFixture({
  int episodeId = 7279,
  int epNo = 1,
  int durationMs = 60000,
  bool canPlay = true,
  String? playUrl,
  DateTime? expiresAt,
  int? nextEpisodeId = 7280,
  Paywall? paywall,
}) => EpisodeCredential(
  episodeId: episodeId,
  epNo: epNo,
  durationMs: durationMs,
  playUrl: canPlay ? (playUrl ?? 'http://api.test/playlist/$episodeId?token=t') : null,
  expiresAt: canPlay
      ? (expiresAt ?? DateTime.now().add(const Duration(hours: 2)))
      : null,
  canPlay: canPlay,
  nextEpisodeId: nextEpisodeId,
  paywall: canPlay ? null : (paywall ?? paywallFixture()),
);

EpisodeItem episodeFixture({
  required int id,
  required int epNo,
  bool canPlay = true,
  bool isFree = true,
  int likeCount = 0,
  int commentCount = 0,
}) => EpisodeItem(
  id: id,
  epNo: epNo,
  isFree: isFree,
  likeCount: likeCount,
  commentCount: commentCount,
  canPlay: canPlay,
);

DramaDetail dramaDetailFixture({List<EpisodeItem>? episodes, String title = '你好少年'}) =>
    DramaDetail(
      id: 4485,
      title: title,
      freeEpisodeCount: 1,
      episodePriceCoin: 38,
      totalEpisodes: 81,
      episodes: episodes ??
          [
            episodeFixture(id: 7279, epNo: 1),
            episodeFixture(id: 7280, epNo: 2, canPlay: false, isFree: false),
          ],
    );

PlayHistoryItem historyItemFixture({
  int dramaId = 4485,
  String dramaTitle = '你好少年',
  String? cover,
  int episodeId = 7279,
  int epNo = 12,
  int progressMs = 20000,
  int durationMs = 60000,
  DateTime? updatedAt,
}) => PlayHistoryItem(
  dramaId: dramaId,
  dramaTitle: dramaTitle,
  cover: cover,
  episodeId: episodeId,
  epNo: epNo,
  progressMs: progressMs,
  durationMs: durationMs,
  updatedAt: updatedAt ?? DateTime.now().subtract(const Duration(hours: 2)),
);

/// ────────────────────────── 假 PlayApi ──────────────────────────

/// `implements PlayApi` 的假实现：只回放预设结果，不发任何真实请求。
class FakePlayApi implements PlayApi {
  FakePlayApi({
    this.onCredential,
    this.onHistory,
    this.onDeleteHistory,
    this.onClearHistory,
    this.onReportProgress,
  });

  final Future<ApiEnvelope<EpisodeCredential>> Function(int id)? onCredential;
  final Future<ApiEnvelope<CursorData<PlayHistoryItem>>> Function(
    String? cursor,
    int? limit,
  )?
  onHistory;
  final Future<ApiEnvelope<OkResult>> Function(int dramaId)? onDeleteHistory;
  final Future<ApiEnvelope<OkResult>> Function()? onClearHistory;
  final Future<ApiEnvelope<OkResult>> Function(ReportProgressRequest body)?
  onReportProgress;

  /// 调用记录（顺序即调用顺序）。
  final credentialCalls = <int>[];
  final reportCalls = <ReportProgressRequest>[];
  final historyCalls = <HistoryCall>[];
  final deleteCalls = <int>[];
  int clearCalls = 0;

  @override
  Future<ApiEnvelope<EpisodeCredential>> episodeCredential(int id) {
    credentialCalls.add(id);
    return onCredential?.call(id) ?? Future.value(ok(credentialFixture()));
  }

  @override
  Future<ApiEnvelope<OkResult>> reportProgress(ReportProgressRequest body) {
    reportCalls.add(body);
    return onReportProgress?.call(body) ??
        Future.value(ok(const OkResult(ok: true)));
  }

  @override
  Future<ApiEnvelope<CursorData<PlayHistoryItem>>> history({
    String? cursor,
    int? limit,
  }) {
    historyCalls.add(HistoryCall(cursor: cursor, limit: limit));
    return onHistory?.call(cursor, limit) ??
        Future.value(ok(const CursorData<PlayHistoryItem>(list: [], hasMore: false)));
  }

  @override
  Future<ApiEnvelope<OkResult>> deleteHistory(int dramaId) {
    deleteCalls.add(dramaId);
    return onDeleteHistory?.call(dramaId) ??
        Future.value(ok(const OkResult(ok: true)));
  }

  @override
  Future<ApiEnvelope<OkResult>> clearHistory() {
    clearCalls += 1;
    return onClearHistory?.call() ??
        Future.value(ok(const OkResult(ok: true)));
  }
}

class HistoryCall {
  const HistoryCall({this.cursor, this.limit});

  final String? cursor;
  final int? limit;
}

/// ────────────────────────── 假播放引擎 ──────────────────────────

/// `implements PlaybackEngine` 的假实现：**不创建任何真实播放器**。
///
/// 通过 [emitPosition] / [emitError] / [emitCompleted] 手动推进状态，
/// 让「5 秒上报」「结尾提示」「连播」「引擎报错恢复」这些路径都能被自动验证。
class FakePlaybackEngine extends ChangeNotifier implements PlaybackEngine {
  FakePlaybackEngine({
    this.duration = const Duration(seconds: 60),
    this.failOnLoad,
    this.permissionDeniedOnLoad = false,
  });

  final Duration duration;

  /// 非 null 时 [load] 直接进入错误态（可带"权限类"标记）。
  final String? failOnLoad;
  final bool permissionDeniedOnLoad;

  PlaybackSnapshot _snapshot = PlaybackSnapshot.idle;
  final loadedUrls = <String>[];
  final seekCalls = <Duration>[];
  int playCalls = 0;
  int pauseCalls = 0;
  int unloadCalls = 0;
  bool disposed = false;

  /// 收到过的倍速设定（顺序即调用顺序）—— 生产实现必须「记住并在重建后重新 apply」，
  /// 假实现同构（见 [_emit] 与 [setSpeed]）。
  final speedCalls = <double>[];
  double _speed = 1.0;

  @override
  PlaybackSnapshot get snapshot => _snapshot;

  @override
  Future<void> load(String url) async {
    loadedUrls.add(url);
    if (failOnLoad != null) {
      _emit(
        PlaybackSnapshot(
          errorDescription: failOnLoad,
          permissionDenied: permissionDeniedOnLoad,
        ),
      );
      return;
    }
    _emit(
      PlaybackSnapshot(
        initialized: true,
        playing: true,
        buffering: false,
        position: Duration.zero,
        duration: duration,
      ),
    );
  }

  @override
  Future<void> play() async {
    playCalls += 1;
    _emit(
      PlaybackSnapshot(
        initialized: true,
        playing: true,
        completed: false,
        position: _snapshot.position,
        duration: duration,
      ),
    );
  }

  @override
  Future<void> pause() async {
    pauseCalls += 1;
    _emit(
      PlaybackSnapshot(
        initialized: true,
        playing: false,
        position: _snapshot.position,
        duration: duration,
      ),
    );
  }

  @override
  Future<void> seekTo(Duration position) async {
    seekCalls.add(position);
    _emit(
      PlaybackSnapshot(
        initialized: true,
        playing: _snapshot.playing,
        position: position,
        duration: duration,
      ),
    );
  }

  @override
  Future<void> unload() async {
    unloadCalls += 1;
    _emit(PlaybackSnapshot.idle);
  }

  /// 倍速：与生产实现同口径 —— 非正数忽略，且**卸载 / 重新 load / 报错都不丢**。
  @override
  Future<void> setSpeed(double speed) async {
    if (!speed.isFinite || speed <= 0) return;
    _speed = speed;
    speedCalls.add(speed);
    _emit(_snapshot);
  }

  @override
  Future<void> dispose() async {
    disposed = true;
    super.dispose();
  }

  @override
  Widget buildSurface(BuildContext context) =>
      const SizedBox(key: Key('fake-surface'), width: 32, height: 32);

  // ── 测试推进用 ──

  /// 推进播放位置（触发进度上报 / 轻提示 / 连播判定）。
  void emitPosition(Duration position, {bool playing = true}) {
    _emit(
      PlaybackSnapshot(
        initialized: true,
        playing: playing,
        position: position,
        duration: duration,
      ),
    );
  }

  /// 注入一个引擎级错误。
  void emitError(String description, {bool permissionDenied = false}) {
    _emit(
      PlaybackSnapshot(
        initialized: false,
        errorDescription: description,
        permissionDenied: permissionDenied,
      ),
    );
  }

  void emitCompleted() {
    _emit(
      PlaybackSnapshot(
        initialized: true,
        playing: false,
        completed: true,
        position: duration,
        duration: duration,
      ),
    );
  }

  void _emit(PlaybackSnapshot next) {
    // ⚠️ 与生产实现同一条规则：出口统一盖上当前倍速 —— 换集 / 卸载 / 报错造的
    //    snapshot 不自带倍速，不盖的话界面上的 `Icon 1.0x` 会跳回原速。
    _snapshot = next.speed == _speed ? next : next.withSpeed(_speed);
    notifyListeners();
  }
}

/// 等一个 microtask 轮次（让 fire-and-forget 的异步请求跑完）。
Future<void> flushAsync() => Future<void>.delayed(Duration.zero);
