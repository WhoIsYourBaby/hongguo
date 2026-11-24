// `VideoPlaybackEngine` 的单元测试 —— 只盯**倍速在换地址（销毁重建 controller）后是否还在**。
//
// ⚠️ 这里必须用**真** `VideoPlayerController` + 假 `VideoPlayerPlatform`：
//    要验的正是 video_player 的真实语义 ——
//    ① `VideoPlayerController` 换地址只能销毁重建，新 controller 的 `playbackSpeed` 恒为 1.0；
//    ② 而 `setPlaybackSpeed()` 在**暂停时不会发平台调用**（`_applyPlaybackSpeed` 里
//       `if (!value.isPlaying) return;`），平台调用是在 `play()` 里补发的。
//    假播放器（widget 测试用的 `FakePlaybackEngine`）根本碰不到这两条。
//
// ⚠️ 背景：2026-10-10 用户报「0.75x 在本集播完 / 下一集起播时闪回 1.0x」。
//    那一侧的根因在 logic 的每集复位（见 `play_speed_test.dart` 的回归用例），
//    本文件钉住**引擎侧**的另一半：重建后必须把用户的档重新 apply，卸载 / 报错也不许丢。
import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/modules/play/video_playback_engine.dart';
// ⚠️ 传递依赖（video_player 自带的平台接口）：本文件只为了在测试里**替换平台实现**而引它，
//    不为生产代码引 —— 故显式 ignore `depend_on_referenced_packages`。
// ignore: depend_on_referenced_packages
import 'package:video_player_platform_interface/video_player_platform_interface.dart';

/// 假平台：`initialized` 事件由测试手动发（真 controller 会 await 它）。
class _FakeVideoPlayerPlatform extends VideoPlayerPlatform {
  final createdUris = <String>[];

  /// 平台收到的 `formatHint` —— 生产 `playUrl` 没有 `.m3u8` 后缀，
  /// 不显式传 hls 时 Android 会把播放列表当普通媒体文件解析。
  final createdFormats = <VideoFormat?>[];
  final disposedPlayerIds = <int>[];
  final playCalls = <int>[];
  final pauseCalls = <int>[];

  /// 落到平台上的倍速调用：`(playerId, speed)` —— 是本文件的核心断点。
  final speedCalls = <(int, double)>[];

  final _events = <int, StreamController<VideoEvent>>{};
  int _nextId = 1;

  void emitInitialized(int playerId) {
    _events[playerId]!.add(
      VideoEvent(
        eventType: VideoEventType.initialized,
        duration: const Duration(seconds: 60),
        size: const Size(1080, 1920),
      ),
    );
  }

  @override
  Future<void> init() async {}

  @override
  Future<int?> createWithOptions(VideoCreationOptions options) async {
    createdUris.add(options.dataSource.uri ?? '');
    createdFormats.add(options.dataSource.formatHint);
    final id = _nextId++;
    _events[id] = StreamController<VideoEvent>.broadcast();
    return id;
  }

  @override
  Stream<VideoEvent> videoEventsFor(int playerId) => _events[playerId]!.stream;

  @override
  Future<void> dispose(int playerId) async {
    disposedPlayerIds.add(playerId);
    await _events.remove(playerId)?.close();
  }

  @override
  Future<void> play(int playerId) async => playCalls.add(playerId);

  @override
  Future<void> pause(int playerId) async => pauseCalls.add(playerId);

  @override
  Future<void> setPlaybackSpeed(int playerId, double speed) async =>
      speedCalls.add((playerId, speed));

  @override
  Future<void> seekTo(int playerId, Duration position) async {}

  @override
  Future<Duration> getPosition(int playerId) async => Duration.zero;

  @override
  Future<void> setLooping(int playerId, bool looping) async {}

  @override
  Future<void> setVolume(int playerId, double volume) async {}

  @override
  Future<void> setMixWithOthers(bool mixWithOthers) async {}

  @override
  Future<void> setPreventsDisplaySleepDuringVideoPlayback(
    int playerId,
    bool preventsDisplaySleepDuringVideoPlayback,
  ) async {}

  @override
  Widget buildView(int playerId) => const SizedBox.shrink();
}

/// 让在飞的微任务跑完（`load` / `initialize` / `play` 全是异步的）。
Future<void> _settle() async {
  for (var i = 0; i < 8; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late _FakeVideoPlayerPlatform platform;
  late VideoPlaybackEngine engine;

  setUp(() {
    platform = _FakeVideoPlayerPlatform();
    VideoPlayerPlatform.instance = platform;
    engine = VideoPlaybackEngine();
  });

  tearDown(() async => engine.dispose());

  /// 装载一个地址并把它的 controller 推到「初始化完成」（真 controller 会 await 这个事件）。
  Future<void> loadAndInitialize(String url, int playerId) async {
    final loading = engine.load(url);
    await _settle();
    platform.emitInitialized(playerId);
    await loading;
  }

  test('⚠️ 生产 playUrl 没有 .m3u8 后缀：必须显式告诉平台这是 HLS', () async {
    // 与 c05 的 playUrl 同形：路径末段是集 id，没有扩展名。
    await loadAndInitialize(
      'https://www.avbaby.ai/api/user/play/playlist/1?token=t',
      1,
    );
    expect(
      platform.createdFormats.single,
      VideoFormat.hls,
      reason:
          'Android（ExoPlayer）只按 URI 后缀猜格式；猜不到会把 m3u8 当普通媒体文件解析，'
          '抛 UnrecognizedInputFormatException（生产环境实测）',
    );
  });

  test('⚠️ 换地址销毁重建后：新一集**从起播第一刻**就是用户选的倍速（平台不会先收到 1.0x）', () async {
    // 第一集：起播 → 播放中改成 0.75x（播放中设定会立刻发平台调用）
    await loadAndInitialize('https://media.test/ep1/index.m3u8', 1);
    await engine.play();
    await engine.setSpeed(0.75);
    expect(platform.speedCalls.last, (1, 0.75));
    expect(engine.snapshot.speed, 0.75);

    // 切下一集 = 换地址 ⇒ 引擎内部销毁 1 号、建 2 号（新 controller 的 playbackSpeed 归 1.0）
    platform.speedCalls.clear();
    await loadAndInitialize('https://media.test/ep2/index.m3u8', 2);
    await engine.play();

    expect(platform.createdUris, hasLength(2));
    expect(platform.disposedPlayerIds, <int>[1]);
    expect(
      platform.speedCalls,
      <(int, double)>[(2, 0.75)],
      reason:
          '重建后必须把用户的档重新 apply —— 且必须在 `play()` 之前落到 Dart 值上：'
          'video_player 的 `_applyPlayPause` 会在每次 play 时补发 `value.playbackSpeed`，'
          '所以只要重建时忘了重新 apply，**新一集会以 1.0x 起播**（用户看到的「自动切回原速」）',
    );
    expect(engine.snapshot.speed, 0.75);
  });

  test('卸载 / 重建 / 报错时 snapshot 的倍速都不掉（按钮不会闪回 1.0x）', () async {
    await engine.setSpeed(1.25); // controller 还没起来也得记住
    expect(engine.snapshot.speed, 1.25);

    await engine.unload();
    expect(engine.snapshot.speed, 1.25, reason: '进付费墙卸载后，按钮仍显示用户选的档');

    await loadAndInitialize('https://media.test/ep3/index.m3u8', 1);
    await engine.play();
    expect(platform.speedCalls.last, (1, 1.25));
    expect(engine.snapshot.speed, 1.25);
  });

  test('非正数 / NaN 一律忽略：不写进引擎，也不发平台调用', () async {
    await loadAndInitialize('https://media.test/ep1/index.m3u8', 1);
    await engine.play();
    // `play()` 自己会把当前档（默认 1.0）补发给平台 —— 这是 video_player 的口径，不是我们的调用
    expect(platform.speedCalls, <(int, double)>[(1, 1.0)]);

    await engine.setSpeed(0);
    await engine.setSpeed(-1.5);
    await engine.setSpeed(double.nan);
    await engine.setSpeed(double.infinity);

    expect(engine.snapshot.speed, 1.0);
    expect(platform.speedCalls, <(int, double)>[(1, 1.0)], reason: '越界值不许传给平台');
  });
}
