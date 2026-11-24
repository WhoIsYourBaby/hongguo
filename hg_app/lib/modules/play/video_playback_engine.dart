import 'package:flutter/widgets.dart';
import 'package:video_player/video_player.dart';

import 'playback_engine.dart';

/// 生产实现：把 `video_player` 包成 [PlaybackEngine]。
///
/// ## 三条照抄就错的约束（`docs/05` §4.2）
/// 1. **不注入任何请求头** —— 服务端已把切片与密钥 URI 改写成带签名的绝对地址，
///    「播放器自己会去请求密钥，不需要注入任何 header」。
///    播放列表 / 密钥端点在后端都是 `@Public()`，鉴权全在 query token 里。
/// 2. **不能改 URL** —— `VideoPlayerController` 没有换地址的能力，所以 [load]
///    只能「销毁重建」，调用方负责把进度 seek 回去。
/// 3. **不做任何播放列表缓存** —— 不引入缓存插件、不落盘；
///    播放列表响应本身带 `no-store`，且每次拉取都会重跑服务端闸门。
///
/// ⚠️ 本文件是**唯一**允许 import `package:video_player` 的地方。
class VideoPlaybackEngine extends ChangeNotifier implements PlaybackEngine {
  VideoPlayerController? _controller;
  PlaybackSnapshot _snapshot = PlaybackSnapshot.idle;
  bool _disposed = false;

  /// 用户设定的播放倍速（`1.0` = 原速）。
  ///
  /// ⚠️ 必须**独立于 controller** 存在：换地址时 [load] 会销毁重建 controller，
  /// 新 controller 的倍速恒为 `1.0` —— 重建后用它重新 apply，用户选的速度才不会丢。
  double _speed = 1.0;

  @override
  PlaybackSnapshot get snapshot => _snapshot;

  @override
  Future<void> load(String url) async {
    // ① 旧的必须彻底销毁（不销毁会泄漏解码器；同一个 driver 上两个 controller 会抢资源）
    final old = _controller;
    _controller = null;
    if (old != null) {
      old.removeListener(_onValueChanged);
      await old.dispose();
    }

    if (_disposed) return;

    // ② 只传地址，**不传 httpHeaders**
    // ⚠️ `formatHint` 必须给：`playUrl` 是 `/play/playlist/:id?token=...`，路径没有
    //    `.m3u8` 后缀。Android（ExoPlayer）只按后缀猜格式，猜不到就把 m3u8 当普通
    //    媒体文件解析，抛 `UnrecognizedInputFormatException`。iOS 忽略此参数。
    final controller = VideoPlayerController.networkUrl(
      Uri.parse(url),
      formatHint: VideoFormat.hls,
    );
    _controller = controller;
    _emit(const PlaybackSnapshot(buffering: true));

    try {
      await controller.initialize();
    } catch (e) {
      // 装不上：把错误如实放进 snapshot（是不是"被闸门拦了"由 logic 查凭证判定）
      _emit(_errorSnapshot(e));
      return;
    }

    if (_disposed) {
      await controller.dispose();
      return;
    }

    controller.addListener(_onValueChanged);
    // ⚠️ 重建后的 controller 倍速恒为 1.0 —— 用户此前选的倍速必须在这里补回来，
    //    否则「自动连播下一集 / 凭证过期重签」都会静默掉回原速（`docs/05` §4.2）。
    if (_speed != 1.0) {
      await controller.setPlaybackSpeed(_speed);
    }
    _emitFrom(controller.value);
  }

  @override
  Future<void> play() async {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return;
    await controller.play();
  }

  @override
  Future<void> pause() async {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return;
    await controller.pause();
  }

  @override
  Future<void> seekTo(Duration position) async {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return;
    await controller.seekTo(position);
    _emitFrom(controller.value);
  }

  @override
  Future<void> setSpeed(double speed) async {
    // 非正数 / NaN / Infinity 一律忽略：平台层对越界倍速的行为不一致
    // （有的抛错、有的静默），不许把它传下去。
    if (!speed.isFinite || speed <= 0) return;
    _speed = speed;
    final controller = _controller;
    if (controller != null && controller.value.isInitialized) {
      await controller.setPlaybackSpeed(speed);
      _emitFrom(controller.value);
      return;
    }
    // controller 还没起来（加载中 / 已卸载）也要立刻反映到 snapshot：
    // 面板上的选中态与那颗 `Icon 1.0x` 按钮读的就是它。
    _emit(_snapshot);
  }

  @override
  Future<void> dispose() async {
    _disposed = true;
    final controller = _controller;
    _controller = null;
    if (controller != null) {
      controller.removeListener(_onValueChanged);
      await controller.dispose();
    }
    super.dispose();
  }

  @override
  Future<void> unload() async {
    final controller = _controller;
    _controller = null;
    if (controller != null) {
      controller.removeListener(_onValueChanged);
      await controller.dispose();
    }
    _emit(PlaybackSnapshot.idle);
  }

  @override
  Widget buildSurface(BuildContext context) {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) {
      return const SizedBox.shrink();
    }
    final size = controller.value.size;
    if (size.width <= 0 || size.height <= 0) return const SizedBox.shrink();
    // ⚠️ **必须由这里给出缩放策略**：`VideoPlayer` 内部是 `Texture`（`sizedByParent`，
    //    尺寸直接取 `constraints.biggest`）——**没有自己的宽高比**。以前它被裸放在
    //    `Center` 里，于是被拉满整屏（等价 `BoxFit.fill`），9:16 片源在长屏手机上
    //    会被横向压扁。这里补上与推荐流同口径的 `contain`：
    //    等比缩放、画面完整可见，比例不符时上下留黑边（底色是 `YemeiColors.ink`）。
    //    产品口径与偏差记录见 `modules/feed/feed_player.dart` 的 `surface()`。
    return FittedBox(
      fit: BoxFit.contain,
      child: SizedBox(
        width: size.width,
        height: size.height,
        child: VideoPlayer(controller),
      ),
    );
  }

  // ────────────────────────── 内部 ──────────────────────────

  void _onValueChanged() {
    final controller = _controller;
    if (controller == null) return;
    _emitFrom(controller.value);
  }

  void _emitFrom(VideoPlayerValue value) {
    _emit(
      PlaybackSnapshot(
        initialized: value.isInitialized,
        playing: value.isPlaying,
        buffering: value.isBuffering,
        completed: value.isCompleted,
        position: value.position,
        duration: value.duration,
        errorDescription: value.errorDescription,
        permissionDenied:
            value.errorDescription != null &&
            looksLikePermissionDenied(value.errorDescription!),
      ),
    );
  }

  PlaybackSnapshot _errorSnapshot(Object error) {
    final message = error.toString();
    return PlaybackSnapshot(
      errorDescription: message,
      permissionDenied: looksLikePermissionDenied(message),
    );
  }

  /// ⚠️ 出口**统一盖上当前倍速**：倍速是「用户设定」而不是「播放器自报的瞬时值」。
  ///    `_emitFrom` 拿的是 `value.playbackSpeed` 那一瞬的值，而 `_errorSnapshot` /
  ///    `unload()` 造的 snapshot 根本没有倍速字段 —— 不统一盖的话，
  ///    切集、报错、进付费墙时界面上的 `Icon 1.0x` 会跳回原速。
  void _emit(PlaybackSnapshot next) {
    if (_disposed) return;
    _snapshot = next.speed == _speed ? next : next.withSpeed(_speed);
    notifyListeners();
  }

  /// 文案里是否带「权限类失败」的迹象。
  ///
  /// ⚠️ 平台层只给一句文案（没有结构化状态码），所以这只能是**线索**：
  /// 真正的判据是 logic 重新取一次播放凭证后 `canPlay` 的值。
  static bool looksLikePermissionDenied(String description) {
    final text = description.toLowerCase();
    return text.contains('403') ||
        text.contains('401') ||
        text.contains('forbidden') ||
        text.contains('unauthorized') ||
        text.contains('permission');
  }
}
