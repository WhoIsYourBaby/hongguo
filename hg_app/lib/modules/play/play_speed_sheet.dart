import 'package:flutter/material.dart';

import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_radius.dart';
import '../../core/theme/yemei_spacing.dart';
import 'play_format.dart';

/// 倍速面板（产品口径 2026-10；档位与标签由 `play_format.dart` 定义）。
///
/// 形态照同目录的 `PlayEpisodePickerSheet`（同为播放页的内嵌底部浮层）：
/// 遮罩 = `YemeiColors.scrim` + 点遮罩关闭，面板 = `YemeiColors.surface` +
/// `YemeiRadius.sheet`（22px 上圆角）、顶部一根 36×4 的抓手。
///
/// ## 口径
/// - 档位**只有** `playbackSpeedOptions` 这一份（0.75 / 1.0 / 1.25 / 1.5 / 2.0 / 3.0），
///   视图不另外写一份列表 —— 多一份就一定会漂；
/// - **当前档要有形状标记**（对勾 + 实底 + 描边），不只靠颜色：色盲用户与灰度截图上
///   也得能看出选的是哪一档；
/// - 倍速是**纯客户端**设定：面板里不出现任何"会员可享 / 需登录"的门槛文案。
class PlaySpeedSheet extends StatelessWidget {
  const PlaySpeedSheet({
    super.key,
    required this.current,
    required this.onSelect,
    required this.onClose,
  });

  /// 当前倍速（引擎快照里的用户设定）。
  final double current;

  final ValueChanged<double> onSelect;
  final VoidCallback onClose;

  /// 每行几档 —— 6 档分两行，与选集宫格同一手感（不滚动，一屏看全）。
  static const int _columns = 3;

  @override
  Widget build(BuildContext context) {
    return Positioned.fill(
      key: const Key('play-speed-backdrop'),
      child: GestureDetector(
        onTap: onClose,
        child: ColoredBox(
          color: YemeiColors.scrim,
          child: Align(
            alignment: Alignment.bottomCenter,
            child: GestureDetector(
              // 吞掉面板内部的点击，别让它冒泡到遮罩上把面板关掉
              onTap: () {},
              child: Container(
                key: const Key('play-speed-sheet'),
                padding: const EdgeInsets.fromLTRB(
                  YemeiSpacing.md,
                  YemeiSpacing.unit,
                  YemeiSpacing.md,
                  YemeiSpacing.compact,
                ),
                decoration: const BoxDecoration(
                  color: YemeiColors.surface,
                  borderRadius: YemeiRadius.sheet,
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Center(
                      child: Container(
                        width: 36,
                        height: 4,
                        decoration: BoxDecoration(
                          color: YemeiColors.line,
                          borderRadius: BorderRadius.circular(
                            YemeiRadius.progress,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(height: YemeiSpacing.compact),
                    _buildHeader(context),
                    const SizedBox(height: YemeiSpacing.compact),
                    _buildOptions(),
                    const SizedBox(height: YemeiSpacing.unit),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        key: const Key('play-speed-close'),
                        onPressed: onClose,
                        style: OutlinedButton.styleFrom(
                          foregroundColor: YemeiColors.text,
                          side: const BorderSide(color: YemeiColors.line),
                          minimumSize: const Size.fromHeight(44),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(
                              YemeiRadius.control,
                            ),
                          ),
                        ),
                        child: const Text('关闭'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildHeader(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: Text(
            '播放速度',
            style: Theme.of(context).textTheme.headlineSmall,
          ),
        ),
        Text(
          '当前 ${formatPlaybackSpeed(current)}',
          key: const Key('play-speed-current'),
          style: const TextStyle(color: YemeiColors.muted, fontSize: 12.5),
        ),
      ],
    );
  }

  Widget _buildOptions() {
    // 按 `playbackSpeedOptions` 的顺序铺行：每行 `_columns` 档，最后一行的空位用
    // 等宽占位撑住，保证各档宽度一致（不出现"最后一档被拉宽"的错位）。
    return Column(
      children: [
        for (var start = 0; start < playbackSpeedOptions.length; start += _columns)
          Padding(
            padding: EdgeInsets.only(
              bottom: start + _columns < playbackSpeedOptions.length
                  ? YemeiSpacing.unit
                  : 0,
            ),
            child: Row(
              children: [
                for (var i = 0; i < _columns; i++) ...[
                  if (i > 0) const SizedBox(width: YemeiSpacing.unit),
                  Expanded(
                    child: start + i < playbackSpeedOptions.length
                        ? _SpeedCell(
                            speed: playbackSpeedOptions[start + i],
                            selected:
                                playbackSpeedOptions[start + i] == current,
                            onTap: onSelect,
                          )
                        : const SizedBox.shrink(),
                  ),
                ],
              ],
            ),
          ),
      ],
    );
  }
}

/// 倍速面板里的一档。
class _SpeedCell extends StatelessWidget {
  const _SpeedCell({
    required this.speed,
    required this.selected,
    required this.onTap,
  });

  final double speed;
  final bool selected;
  final ValueChanged<double> onTap;

  @override
  Widget build(BuildContext context) {
    final label = formatPlaybackSpeed(speed);
    return Semantics(
      button: true,
      selected: selected,
      label: selected ? '$label，当前速度' : label,
      child: InkWell(
        key: Key(playbackSpeedOptionKey(speed)),
        onTap: () => onTap(speed),
        borderRadius: BorderRadius.circular(YemeiRadius.container),
        child: Container(
          height: 48,
          decoration: BoxDecoration(
            color: selected ? YemeiColors.accent : YemeiColors.quiet,
            border: Border.all(
              color: selected ? YemeiColors.accentHover : YemeiColors.line,
            ),
            borderRadius: BorderRadius.circular(YemeiRadius.container),
          ),
          alignment: Alignment.center,
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              // ⚠️ 选中标记是**形状 + 颜色**双重表达：只靠底色的话，
              //    灰度截图 / 色觉障碍下"选了哪档"就看不出来了。
              if (selected) ...[
                const Icon(Icons.check, size: 16, color: YemeiColors.text),
                const SizedBox(width: YemeiSpacing.snug),
              ],
              Text(
                label,
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
                  color: selected ? YemeiColors.text : YemeiColors.muted,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 某一档的 widget key：`play-speed-option-0.75` / `…-1.0` / `…-3.0`
/// （去掉展示用的 `x`，测试里按数值断点更稳）。
String playbackSpeedOptionKey(double speed) =>
    'play-speed-option-${formatPlaybackSpeed(speed).replaceAll('x', '')}';
