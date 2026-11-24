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

  /// 单集循环开关（`video_player` 的 `setLooping`）。推荐流口径：**本集播完从头再播**
  /// （见 `FeedLogic._loopCurrentEpisode`），不换集、也不换剧。
  ///
  /// ⚠️ 实现必须**记住**这个愿望：`load()` 每次都新建 controller（换剧 / 重播 / 续播都会），
  ///    新 controller 上不重新应用一次，循环就被悄悄关掉了。
  Future<void> setLooping(bool value);

  /// 跳到指定位置。循环重启用它把「停在片尾」的播放器拉回 0。
  Future<void> seekTo(Duration position);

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
///
/// ## ⚠️ 换源必须防「used after being disposed」
/// `load()` **不是瞬时的**（`initialize()` 要等平台回调，慢网下是秒级），而推荐流可以在
/// 上一代还没就绪时再发一次 `load()`：用户上滑换剧、点画面重播、切回本页续播都会。
/// 若后一代上来就把前一代 `dispose()`，前一代剩下的 `play()` 就会栽在
/// `A VideoPlayerController was used after being disposed` —— 因为 `video_player` 的
/// `play()` 在「位置 == 时长」时会再 `seekTo(0)`（时长还没探到时两者都是 0），而 `seekTo`
/// 末尾的 `_updatePosition()` 会 `notifyListeners()`，正好撞上 `ChangeNotifier` 的
/// disposed 断言。所以本类有两道闸：
///
/// 1. [_generation]：换代（新的 `load` / `dispose`）后，**上一代不再触碰任何 controller**；
/// 2. [_touches]：`play` / `pause` / `seekTo` 串行化，保证「释放旧 controller」一定发生在
///    上一代的小操作**落地之后**（否则 dispose 会打断它们 await 中的平台回调）。
class VideoPlayerFeedPlayer implements FeedPlayer {
  VideoPlayerController? _controller;
  final ValueNotifier<FeedPlayback> _playback =
      ValueNotifier<FeedPlayback>(const FeedPlayback());

  /// 当前代数：`load()` / `dispose()` 每次自增；在飞的老一代据此收手（见类注释第 1 条）。
  int _generation = 0;

  /// `play` / `pause` / `seekTo` 的串行链（见类注释第 2 条）。
  Future<void> _touches = Future<void>.value();

  /// 循环愿望（见 [setLooping]）：这里记一笔，每次换源后由 [load] 重新应用 ——
  /// 循环是 **controller 的属性**，新 controller 上默认是关的。
  bool _looping = false;

  @override
  ValueListenable<FeedPlayback> get playback => _playback;

  @override
  Future<void> load(Uri url, {Duration startAt = Duration.zero}) async {
    final generation = ++_generation;
    // ① 先等上一代的小操作落地，再释放它的 controller（见 [_touches]）。
    await _touches;
    if (generation != _generation) return;
    await _releaseController();
    if (generation != _generation) return;

    // ⚠️ `formatHint` 必须给：c05 的 `playUrl` 路径没有 `.m3u8` 后缀，Android
    //    （ExoPlayer）只按后缀猜格式，猜不到会把 m3u8 当普通媒体文件解析并报
    //    `UnrecognizedInputFormatException`。iOS 忽略此参数。
    final controller = VideoPlayerController.networkUrl(
      url,
      formatHint: VideoFormat.hls,
    );
    _controller = controller;
    controller.addListener(_sync);

    try {
      await controller.initialize();
      // ② 初始化期间可能已经被更新的 `load()` / `dispose()` 取代：这个 controller
      //    已经被释放，再碰它（`play` / `seekTo`）就是「used after being disposed」。
      if (generation != _generation) return;
      if (startAt > Duration.zero) {
        await _touch(controller, () => controller.seekTo(startAt));
        if (generation != _generation) return;
      }
      // 循环愿望要在**起播前**落地（见 [_looping]）：否则第一遍播到片尾就停住了。
      await _touch(controller, () => controller.setLooping(_looping));
      if (generation != _generation) return;
      await _touch(controller, controller.play);
    } catch (e) {
      if (generation != _generation) return; // 老一代的失败与当前这一代无关
      _playback.value = FeedPlayback(error: _describe(e));
      return;
    }
    if (generation != _generation) return;
    _sync();
  }

  @override
  Future<void> play() async {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return;
    await _touch(controller, controller.play);
    if (identical(controller, _controller)) _sync();
  }

  @override
  Future<void> pause() async {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return;
    await _touch(controller, controller.pause);
    if (identical(controller, _controller)) _sync();
  }

  @override
  Future<void> setLooping(bool value) async {
    _looping = value; // 先记住：换源后由 `load()` 重新应用（见 [_looping]）
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return;
    await _touch(controller, () => controller.setLooping(value));
  }

  @override
  Future<void> seekTo(Duration position) async {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return;
    await _touch(controller, () => controller.seekTo(position));
    // `video_player` 的 `seekTo` 自己会 `_updatePosition()`（顺带把 `isCompleted` 归位），
    // 这里再抄一拍是防「平台回调没走 notifyListeners」的老平台。
    if (identical(controller, _controller)) _sync();
  }

  @override
  Future<void> dispose() async {
    _generation++; // 在飞的 load 全部作废，不许再碰它们手里的 controller
    await _releaseController();
  }

  /// 把一个小操作排到串行链上（见 [_touches]）。
  ///
  /// 返回**这次操作自己的**结果：错误照旧抛给调用方（`load()` 要据此报错），
  /// 链上留的是一份吞掉错误的副本 —— 一次失败不该让后面的操作全部短路。
  Future<void> _enqueue(Future<void> Function() op) {
    final result = _touches.then((_) => op());
    _touches = result.then<void>((_) {}, onError: (Object _) {});
    return result;
  }

  /// 只对**当前** controller 生效的小操作：已被换代/释放的调用直接跳过。
  Future<void> _touch(
    VideoPlayerController controller,
    Future<void> Function() op,
  ) => _enqueue(() async {
    if (!identical(controller, _controller)) return;
    await op();
  });

  /// 释放当前 controller：**先摘监听、再等小操作落地、最后才 dispose**（顺序不能换）。
  Future<void> _releaseController() async {
    final controller = _controller;
    _controller = null;
    if (controller == null) return;
    controller.removeListener(_sync);
    // 在链上的小操作全部落地 —— 否则会 dispose 掉一个还在 await 平台回调的 controller。
    // ⚠️ 这里**故意不加超时兜底**：`play` / `pause` / `seekTo` 在真机上都是毫秒级返回，
    //    而「等到一半就动手」正是这个崩溃的成因 —— 宁可多等这一下。
    await _touches;
    // 顺手停表：`pause` 会取消 video_player 内部 100ms 的位置轮询定时器，
    // 免得它在 dispose 之后才把位置写回去（同一族崩溃）。
    if (controller.value.isInitialized && controller.value.isPlaying) {
      await _enqueue(controller.pause);
    }
    await controller.dispose();
    _playback.value = const FeedPlayback();
  }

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

  String _describe(Object error) {
    if (error is PlatformException) return '播放器初始化失败（${error.code}）';
    return '视频加载失败，请重试';
  }
}
