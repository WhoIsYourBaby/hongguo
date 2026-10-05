import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/constants/app_config.dart';
import '../../core/theme/yemei_colors.dart';
import '../../core/theme/yemei_typography.dart';
import 'splash_logic.dart';

/// 启动页视图 —— 对应 `specs/app_splash.yaml`。
///
/// **本地静态视觉**：D6 已定 C 端不做运营位，所以这里不请求任何 banner/配置，
/// 也不做开屏广告与倒计时跳过。当前用「纯色底 + 品牌名」实现，等夜魅视觉稿定稿后
/// 换成打包进 assets 的静态图即可（视图结构不变）。
class SplashView extends GetView<SplashLogic> {
  const SplashView({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      body: Center(
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Text(
              AppConfig.appName,
              style: const TextStyle(
                fontFamily: YemeiTypography.displayFamily,
                fontFamilyFallback: YemeiTypography.displayFallback,
                fontSize: 34,
                letterSpacing: 6,
                color: YemeiColors.text,
              ),
            ),
            const SizedBox(height: 10),
            const Text(
              '红果短剧',
              style: TextStyle(
                fontSize: 13,
                letterSpacing: 4,
                color: YemeiColors.muted,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
