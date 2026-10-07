import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show PlatformException;
import 'package:video_player/video_player.dart';

/// 播放器当前状态（一拍快照）。
///
/// 只保留本页真正要用的字段 —— `video_player` 的 `VideoPlayerValue` 有二十多个字段，
/// 直接往外暴露会让 logic 与插件耦合，widget 测试里也没法构造。
@immutable
class FeedPlayback {
  const FeedPlayback({
    this.position = Duration.zero,
    this.duration = Duration.zero,
    this.isInitialized = false,
    this.isPlaying = false,
    this.isBuffering = false,
    this.isCompleted = false,
    this.error,
  });

  final Duration position;
  final Duration duration;
  final bool isInitialized;
  final bool isPlaying;
  final bool isBuffering;
  final bool isCompleted;

  /// 播放器级错误（加载失败等）。**业务错误**（`20801`/`20802`/付费墙）不走这里 ——
  /// 那些是 c05 凭证接口的返回值，由 logic 处理。
  final String? error;

  /// 0–1 播放进度（`duration` 未知时为 0）。
  double get progress {
    if (duration.inMilliseconds <= 0) return 0;
    return (position.inMilliseconds / duration.inMilliseconds).clamp(0.0, 1.0);
  }
}

/// 播放器抽象 —— **把 `video_player` 关在这一层后面**。
///
/// 为什么必须抽：验收要求「为推荐流新增 widget 测试」，而 widget 测试里
/// `VideoPlayerController.initialize()` 没有平台实现（MissingPluginException）。
/// 有了这层，测试注入假播放器即可覆盖「起播 / 暂停 / 连播 / 切后台」等全部路径。
abstract class FeedPlayer {
  /// 播放状态流（`ValueListenable` 便于 view 用 `ValueListenableBuilder` 局部刷新）。
  ValueListenable<FeedPlayback> get playback;

  /// 加载并起播。`startAt` = 起播位置，**默认 0**。
  ///
  /// ⚠️ 推荐流**不消费观看记录**，唯一调用方 `FeedLogic._startPlayback` 一律不传
  /// （实测值恒为 `Duration.zero`）。保留这个可选参数有两个理由：真实实现要能表达
  /// 「从中间起播」的能力，且 widget 测试注入的假播放器据此断言「起播位置必须是 0」。
  Future<void> load(Uri url, {Duration startAt = Duration.zero});

  Future<void> play();

  Future<void> pause();

  Future<void> dispose();

  /// 画面层（真实实现返回 `VideoPlayer`；假实现返回占位块）。
  Widget surface();
}

/// 造播放器。测试注入假工厂。
abstract class FeedPlayerFactory {
  FeedPlayer create();
}

/// 生产实现：`video_player`。
class VideoPlayerFeedPlayerFactory implements FeedPlayerFactory {
  const VideoPlayerFeedPlayerFactory();

  @override
  FeedPlayer create() => VideoPlayerFeedPlayer();
}

/// `video_player` 的真实封装。
///
/// ⚠️ **播放列表与密钥不由本类请求** —— `playUrl` 里已带 query token，
///    `video_player`（ExoPlayer / AVPlayer）自己去取 m3u8 与 `.key`。
///    App **绝不能**给这些请求加 `Authorization` 头（它们是 `@Public()`，鉴权全在 query；
///    加头反而会触发 CORS 预检失败，见 `docs/s05` 与 `play_api.dart` 的类注释）。
class VideoPlayerFeedPlayer implements FeedPlayer {
  VideoPlayerController? _controller;
  final ValueNotifier<FeedPlayback> _playback =
      ValueNotifier<FeedPlayback>(const FeedPlayback());

  @override
  ValueListenable<FeedPlayback> get playback => _playback;

  @override
  Future<void> load(Uri url, {Duration startAt = Duration.zero}) async {
    await _releaseController();

    final controller = VideoPlayerController.networkUrl(url);
    _controller = controller;
    controller.addListener(_sync);

    try {
      await controller.initialize();
      if (startAt > Duration.zero) {
        await controller.seekTo(startAt);
      }
      await controller.play();
    } catch (e) {
      _playback.value = FeedPlayback(error: _describe(e));
    }
    _sync();
  }

  @override
  Future<void> play() async {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return;
    await controller.play();
    _sync();
  }

  @override
  Future<void> pause() async {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return;
    await controller.pause();
    _sync();
  }

  @override
  Future<void> dispose() => _releaseController();

  @override
  Widget surface() {
    final controller = _controller;
    final value = controller?.value;
    if (controller == null || value == null || !value.isInitialized) {
      return const SizedBox.shrink();
    }
    final size = value.size;
    if (size.width <= 0 || size.height <= 0) return const SizedBox.shrink();
    // 竖屏沉浸式：**等比缩放，画面完整可见**（`object-fit: contain` 的等价物）——
    // 不裁切、不拉伸。比例与页面不一致时上下留黑边，stage 底色就是 `YemeiColors.ink`，
    // 黑边与背景同色，不额外画框。
    //
    // ⚠️ 产品口径：**完整显示优先于铺满**。9:16 片源在长屏手机上按 `cover` 铺满会
    //    左右各裁约 6%，贴边的字幕/关键信息会被切掉。这是相对视觉稿
    //    `design/od/feed_home.html` 的 `.media { object-fit:cover }` 的**已知偏差**，
    //    取舍清单记在 `feed_view.dart` 的类注释里。改回铺满前先确认口径。
    return FittedBox(
      fit: BoxFit.contain,
      child: SizedBox(
        width: size.width,
        height: size.height,
        child: VideoPlayer(controller),
      ),
    );
  }

  void _sync() {
    final value = _controller?.value;
    if (value == null) return;
    // `isCompleted` 在部分平台不置位，用「位置到达末尾」兜底。
    final reachedEnd =
        value.duration > Duration.zero && value.position >= value.duration;
    _playback.value = FeedPlayback(
      position: value.position,
      duration: value.duration,
      isInitialized: value.isInitialized,
      isPlaying: value.isPlaying,
      isBuffering: value.isBuffering,
      isCompleted: value.isCompleted || reachedEnd,
    );
  }

  Future<void> _releaseController() async {
    final controller = _controller;
    _controller = null;
    if (controller == null) return;
    controller.removeListener(_sync);
    await controller.dispose();
    _playback.value = const FeedPlayback();
  }

  String _describe(Object error) {
    if (error is PlatformException) return '播放器初始化失败（${error.code}）';
    return '视频加载失败，请重试';
  }
}
