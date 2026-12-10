import 'package:flutter/widgets.dart';

/// 播放状态快照（不可变）。
///
/// 这是**逻辑层与视图层之间唯一的播放事实**：logic 只读它来算进度比、
/// 触发上报与连播；view 只读它来渲染进度条与控制层。
@immutable
class PlaybackSnapshot {
  const PlaybackSnapshot({
    this.initialized = false,
    this.playing = false,
    this.buffering = false,
    this.completed = false,
    this.position = Duration.zero,
    this.duration = Duration.zero,
    this.errorDescription,
    this.permissionDenied = false,
    this.speed = 1.0,
  });

  /// 尚未装载任何 playlist。
  static const PlaybackSnapshot idle = PlaybackSnapshot();

  final bool initialized;
  final bool playing;
  final bool buffering;

  /// 播放器到达结尾（`video_player` 的 `isCompleted`）。
  final bool completed;

  final Duration position;
  final Duration duration;

  /// 引擎级错误（装载失败 / 播放中报错）。为 null 表示没有错误。
  ///
  /// ⚠️ **不要把它当"付费墙"** —— 播放器只报一句文案，没有 HTTP 状态码。
  /// 「是不是被闸门拦了」必须以**重新取凭证**的结果为准（见 logic 的 `_recover`）。
  final String? errorDescription;

  /// 引擎自报的「权限类错误」迹象（文案里出现 401/403/forbidden 等）。
  ///
  /// 只是**线索**，不是判据：真正的判据永远是「重新取凭证后 `canPlay` 是什么」。
  final bool permissionDenied;

  /// 播放速度倍率（`1.0` = 原速）。
  ///
  /// ⚠️ 它是**用户设定**而不是播放器自报的瞬时值：引擎换地址要销毁重建 controller
  /// （见 [PlaybackEngine.load]），重建 / 卸载 / 报错时这个字段也**必须继续是用户选的那档**，
  /// 否则界面上 `Icon 1.0x` 会在每次切集、重签凭证后跳回原速。
  /// 倍速是**纯客户端能力**：服务端没有任何倍速接口，也不上报、不落库。
  final double speed;

  bool get hasError => errorDescription != null;

  /// 复制一份、**只换倍速**（引擎在重建 controller / 卸载 / 报错时用它把用户选的倍速带上）。
  PlaybackSnapshot withSpeed(double value) => PlaybackSnapshot(
    initialized: initialized,
    playing: playing,
    buffering: buffering,
    completed: completed,
    position: position,
    duration: duration,
    errorDescription: errorDescription,
    permissionDenied: permissionDenied,
    speed: value,
  );

  /// 播放进度比（0–1）。时长为 0 时返回 0，避免除零。
  double get ratio {
    final total = duration.inMilliseconds;
    if (total <= 0) return 0;
    return (position.inMilliseconds / total).clamp(0.0, 1.0);
  }

  @override
  String toString() =>
      'PlaybackSnapshot(init: $initialized, playing: $playing, '
      'buffering: $buffering, pos: ${position.inMilliseconds}, '
      'dur: ${duration.inMilliseconds}, err: $errorDescription)';
}

/// 播放引擎抽象 —— **视图与测试的唯一播放入口**。
///
/// ## 为什么要有这层抽象
/// 1. **可测**：widget 测试环境没有真实解码器，真起 `VideoPlayerController`
///    会直接抛 `MissingPluginException`。测试注入假实现（放在 `test/` 下），
///    页面逻辑与 UI 就能被自动验证。
/// 2. **隔离平台 API**：`video_player` 只允许出现在**播放器实现文件**里
///    （`video_playback_engine.dart`、`feed_player.dart`）；其余文件只认抽象接口。
///
/// ⚠️ **`load` 必须能"换地址"**：`VideoPlayerController` 不能改 URL，
/// 所以生产实现内部是「销毁旧 controller → 建新的」（`docs/05` §4.2 的硬约束）。
/// 调用方因此要负责「重新 load 后 seek 回原进度」。
abstract class PlaybackEngine implements Listenable {
  /// 当前播放状态。每次变化都会 `notifyListeners()`。
  PlaybackSnapshot get snapshot;

  /// 装载一个播放地址（HLS playlist 的绝对地址，**已带 query token**）。
  ///
  /// ⚠️ 这里**不注入任何请求头**（`docs/05` §4.1）：
  /// 服务端已把切片与密钥 URI 改写成带签名的绝对地址，
  /// 「播放器自己会去请求密钥，不需要注入任何 header」。
  /// 播放列表与密钥端点都是后端 `@Public()` + query token。
  Future<void> load(String url);

  Future<void> play();

  Future<void> pause();

  Future<void> seekTo(Duration position);

  /// 设置播放速度倍率（`1.0` = 原速；档位见 `play_format.dart` 的
  /// `playbackSpeedOptions`）。
  ///
  /// ⚠️ 实现**必须把倍速记住**：`VideoPlayerController` 换地址只能销毁重建
  /// （见 [load]），重建后不重新 apply 就会静默掉回 `1.0x` ——
  /// 用户选了 `2.0x`，一次自动连播或凭证重签之后速度就丢了。
  ///
  /// 非正数 / 非有限值由实现忽略（平台层对越界倍速的行为不一致，不许把它传下去）。
  Future<void> setSpeed(double speed);

  Future<void> dispose();

  /// 卸载当前播放列表（**引擎实例与监听者保留**）。
  ///
  /// 用于「本集不可播 / 进入付费墙」时不再显示上一集的残留画面。
  /// 与 [dispose] 的区别：卸载后还能继续 [load] 别的地址。
  Future<void> unload();

  /// 画面区域。生产实现返回 `VideoPlayer`；假实现返回一个占位方块。
  ///
  /// 把「怎么画」放进引擎，视图就完全不需要 import `video_player`。
  Widget buildSurface(BuildContext context);
}
