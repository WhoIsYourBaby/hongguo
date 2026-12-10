// `VideoPlayerFeedPlayer` 的单元测试 —— 只盯**换源时的 dispose 竞态**。
//
// ⚠️ 这里必须用**真** `VideoPlayerController` + 假 `VideoPlayerPlatform`：
//    要复现的崩溃发生在 video_player 内部
//    （`play()` → `seekTo()` → `_updatePosition()` → `notifyListeners()` 撞 disposed 断言），
//    只有真 controller 才会走到那条路径；假播放器（widget 测试用的那个）根本碰不到。
//    假平台是本文件自己的实现，**不碰平台通道、不发网络请求**。
import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/modules/feed/feed_player.dart';
// ⚠️ 传递依赖（video_player 自己带的平台接口）：本文件只为了在测试里**替换平台实现**而引它，
//    不为生产代码引 —— 故显式 ignore `depend_on_referenced_packages`。
// ignore: depend_on_referenced_packages
import 'package:video_player_platform_interface/video_player_platform_interface.dart';

/// 假平台：初始化事件由测试手动发；**第一次 `seekTo` 会挂住**，由测试放行。
///
/// 「第一次 seek 挂住」正是要复现的窗口：`video_player` 的 `play()` 在
/// 「位置 == 时长」时会再 `seekTo(0)`（探不到时长时两者都是 0），此时若有第二次
/// `load()` 把 controller dispose 掉，`seekTo` 回来写 `_updatePosition()` 就会炸。
class _FakeVideoPlayerPlatform extends VideoPlayerPlatform {
  final createdUris = <String>[];

  /// 平台收到的 `formatHint` —— 生产 `playUrl` 没有 `.m3u8` 后缀，
  /// 不显式传 hls 时 Android 会把播放列表当普通媒体文件解析。
  final createdFormats = <VideoFormat?>[];
  final disposedPlayerIds = <int>[];

  /// `setLooping` 落到了哪个 player 上 —— 单集循环必须**每次换源后重新应用**
  /// （循环是 controller 的属性，新 controller 上默认是关的）。
  final loopingCalls = <(int, bool)>[];

  final _events = <int, StreamController<VideoEvent>>{};
  int _nextId = 1;

  /// 第一次 `seekTo` 的「闸门」；放行后**永久放行**（后续 seek 直接返回）。
  Completer<void>? _seekGate;
  bool _seekReleased = false;

  bool get seekBlocked => _seekGate != null;

  void releaseSeek() {
    _seekReleased = true;
    final gate = _seekGate;
    _seekGate = null;
    gate?.complete();
  }

  /// 让某个播放器「初始化完成」。
  ///
  /// ⚠️ `duration` 故意给 **0**：这样 `value.position(0) == value.duration(0)`，
  /// `play()` 就会走 `seekTo(0)` —— 正是崩溃那条路。
  void emitInitialized(int playerId) {
    _events[playerId]!.add(
      VideoEvent(
        eventType: VideoEventType.initialized,
        duration: Duration.zero,
        size: const Size(1080, 1920),
      ),
    );
  }

  @override
  Future<void> init() async {}

  @override
  Future<int?> createWithOptions(VideoCreationOptions options) async {
    createdUris.add(options.dataSource.uri ?? options.dataSource.asset ?? '');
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
  Future<void> seekTo(int playerId, Duration position) {
    if (_seekReleased) return Future<void>.value();
    final gate = Completer<void>();
    _seekGate = gate;
    return gate.future;
  }

  @override
  Future<Duration> getPosition(int playerId) async => Duration.zero;

  @override
  Future<void> play(int playerId) async {}

  @override
  Future<void> pause(int playerId) async {}

  @override
  Future<void> setLooping(int playerId, bool looping) async {
    loopingCalls.add((playerId, looping));
  }

  @override
  Future<void> setVolume(int playerId, double volume) async {}

  @override
  Future<void> setPlaybackSpeed(int playerId, double speed) async {}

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

/// 让在飞的微任务跑完（`load` / `initialize` 全是异步的）。
Future<void> _settle() async {
  for (var i = 0; i < 8; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late _FakeVideoPlayerPlatform platform;
  late VideoPlayerFeedPlayer player;

  setUp(() {
    platform = _FakeVideoPlayerPlatform();
    VideoPlayerPlatform.instance = platform;
    player = VideoPlayerFeedPlayer();
  });

  tearDown(() async {
    platform.releaseSeek(); // 测试中途失败时也别把 dispose 卡住
    await player.dispose();
  });

  test(
    '⚠️ 生产 playUrl 没有 .m3u8 后缀：必须显式告诉平台这是 HLS',
    () async {
      // 与 c05 的 playUrl 同形：路径末段是集 id，没有扩展名。
      final loading = player.load(
        Uri.parse('https://www.avbaby.ai/api/user/play/playlist/1?token=t'),
      );
      await _settle();
      expect(
        platform.createdFormats.single,
        VideoFormat.hls,
        reason:
            'Android（ExoPlayer）只按 URI 后缀猜格式；猜不到会把 m3u8 当普通媒体文件解析，'
            '抛 UnrecognizedInputFormatException（生产环境实测）',
      );
      platform.releaseSeek();
      platform.emitInitialized(1);
      await loading;
    },
    timeout: const Timeout(Duration(seconds: 10)),
  );

  test(
    '⚠️ 上一代还在 await 平台回调时换源：不 dispose 它，也不抛 used after disposed',
    () async {
      // ① 第一次 load：卡在「initialize 完成 → play() → seekTo(0)」这一步
      final first = player.load(Uri.parse('https://media.test/ep1/index.m3u8'));
      await _settle();
      expect(platform.createdUris, hasLength(1));
      platform.emitInitialized(1);
      await _settle();
      expect(platform.seekBlocked, isTrue, reason: '第一次 play() 应正卡在平台 seekTo 上');

      // ② 上一代还没落地就换源（用户上滑换剧 / 点画面重播 / 切回本页续播都会这样）
      final second = player.load(Uri.parse('https://media.test/ep2/index.m3u8'));
      await _settle();

      // ⚠️ 回归守卫：修复前这里会立刻 dispose 掉 1 号播放器，等 seekTo 回来写已 dispose 的
      //    对象 → `A VideoPlayerController was used after being disposed`。
      expect(
        platform.disposedPlayerIds,
        isEmpty,
        reason: '上一代的小操作没落地前，不得先释放它的 controller',
      );

      // ③ 放行旧 seekTo → 老一代收手、新的一代接着初始化
      platform.releaseSeek();
      await _settle();
      expect(platform.createdUris, hasLength(2), reason: '第二次 load 应已建好新播放器');
      expect(platform.disposedPlayerIds, [1], reason: '老一代落地后才轮到释放它');

      platform.emitInitialized(2);
      await second;
      await first;

      // 最终对外状态属于**新**的那一条，且没有任何错误
      expect(player.playback.value.error, isNull);
      expect(player.playback.value.isInitialized, isTrue);
      expect(player.playback.value.isPlaying, isTrue);
      expect(platform.createdUris.last, contains('ep2'));
    },
    timeout: const Timeout(Duration(seconds: 10)),
  );

  test(
    'dispose 之后在飞的 load 不能再碰旧 controller',
    () async {
      final loading = player.load(Uri.parse('https://media.test/ep1/index.m3u8'));
      await _settle();
      platform.emitInitialized(1);
      await _settle();
      expect(platform.seekBlocked, isTrue);

      // 页面关掉（logic onClose）→ 播放器 dispose，而旧 seekTo 还在飞
      final disposing = player.dispose();
      platform.releaseSeek();
      await disposing;
      await loading;

      expect(player.playback.value.isInitialized, isFalse);
      expect(player.playback.value.error, isNull);
    },
    timeout: const Timeout(Duration(seconds: 10)),
  );

  test(
    '⚠️ 单集循环：愿望被记住，并在**每一次换源**后重新落到新 controller 上',
    () async {
      platform.releaseSeek(); // 本用例不盯 seek 竞态，直接放行以免 play() 卡住

      // 还没有 controller：只记住愿望，不碰平台
      await player.setLooping(true);
      expect(platform.loopingCalls, isEmpty);

      final first = player.load(Uri.parse('https://media.test/ep1/index.m3u8'));
      await _settle();
      platform.emitInitialized(1);
      await first;
      // ⚠️ 只断**最后一次**：`video_player` 自己在 initialized 事件里会按默认值
      //    （false）先打一次 `setLooping`，那一条不算数。
      expect(
        platform.loopingCalls.last,
        (1, true),
        reason: '循环必须在起播前落到 controller 上，否则第一遍播到片尾就停住',
      );

      // 换源（用户上滑换剧 / 点画面重播都会）→ 新 controller 上必须**重新**应用
      final second = player.load(Uri.parse('https://media.test/ep2/index.m3u8'));
      await _settle();
      platform.emitInitialized(2);
      await second;
      expect(
        platform.loopingCalls.last,
        (2, true),
        reason: '循环是 controller 的属性，新 controller 上不重设就等于被悄悄关掉',
      );
    },
    timeout: const Timeout(Duration(seconds: 10)),
  );
}
