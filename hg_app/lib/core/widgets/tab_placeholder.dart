import 'package:flutter/material.dart';

/// 未实现 Tab 的统一占位。
///
/// ⚠️ 刻意**不塞假数据**：契约要求「内容为空时如实空态」（`specs/feed_home.yaml`），
/// 用假数据撑起来的界面会掩盖真实的契约缺口。占位里直接写明依赖哪一批后端接口，
/// 让联调时一眼看出卡在哪。
class TabPlaceholder extends StatelessWidget {
  const TabPlaceholder({
    super.key,
    required this.title,
    required this.subtitle,
    required this.dependency,
  });

  final String title;
  final String subtitle;

  /// 依赖说明，例如「等待后端 c03-content 交付（B1 批次）」
  final String dependency;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 32),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Text(title, style: Theme.of(context).textTheme.displaySmall),
              const SizedBox(height: 12),
              Text(subtitle, style: Theme.of(context).textTheme.bodyMedium),
              const SizedBox(height: 8),
              Text(
                dependency,
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
