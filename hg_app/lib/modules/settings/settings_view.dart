import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/constants/app_config.dart';
import '../../core/theme/yemei_colors.dart';
import 'settings_logic.dart';

/// 设置页视图 —— 对应 `specs/account_settings.yaml`。
///
/// ⚠️ 本页**不出现**后端不存在的能力：注销账号、修改头像、找回密码、青少年模式。
class SettingsView extends GetView<SettingsLogic> {
  const SettingsView({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      appBar: AppBar(title: const Text('设置')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
          children: [
            _Group(
              items: [
                ListTile(
                  leading: const Icon(Icons.chat_bubble_outline),
                  title: const Text('意见反馈'),
                  trailing: const Text(
                    'B4 批次',
                    style: TextStyle(fontSize: 12, color: YemeiColors.muted),
                  ),
                  enabled: false,
                ),
                ListTile(
                  leading: const Icon(Icons.cleaning_services_outlined),
                  title: const Text('清除缓存'),
                  onTap: controller.clearCache,
                ),
                ListTile(
                  leading: const Icon(Icons.info_outline),
                  title: const Text('关于我们'),
                  trailing: const Text(
                    'v${AppConfig.appVersion}',
                    style: TextStyle(color: YemeiColors.muted),
                  ),
                  onTap: () => Get.dialog(
                    AlertDialog(
                      title: const Text('关于'),
                      content: Text(
                        '${AppConfig.appName} v${AppConfig.appVersion}\n'
                        '红果短剧 C 端 App',
                      ),
                      actions: [
                        TextButton(
                          onPressed: Get.back,
                          child: const Text('知道了'),
                        ),
                      ],
                    ),
                  ),
                ),
                ListTile(
                  leading: const Icon(Icons.description_outlined),
                  title: const Text('用户协议与隐私政策'),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => Get.snackbar('提示', '协议内容待接入'),
                ),
              ],
            ),
            const SizedBox(height: 20),
            if (controller.isLoggedIn)
              OutlinedButton(
                onPressed: () => _confirmLogout(context),
                style: OutlinedButton.styleFrom(
                  foregroundColor: YemeiColors.danger,
                  side: const BorderSide(color: YemeiColors.danger),
                ),
                child: const Text('退出登录'),
              ),
          ],
        ),
      ),
    );
  }

  Future<void> _confirmLogout(BuildContext context) async {
    final confirmed = await Get.dialog<bool>(
      AlertDialog(
        title: const Text('退出登录'),
        content: const Text('退出后仍可匿名浏览与观看免费剧集，收藏与观看记录会保留在账号里。'),
        actions: [
          TextButton(onPressed: () => Get.back(result: false), child: const Text('取消')),
          TextButton(
            onPressed: () => Get.back(result: true),
            child: const Text('退出'),
          ),
        ],
      ),
    );
    if (confirmed == true) {
      await controller.logout();
    }
  }
}

class _Group extends StatelessWidget {
  const _Group({required this.items});

  final List<Widget> items;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: YemeiColors.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: YemeiColors.line),
      ),
      child: Column(
        children: [
          for (var i = 0; i < items.length; i++) ...[
            items[i],
            if (i != items.length - 1)
              const Divider(height: 1, color: YemeiColors.line),
          ],
        ],
      ),
    );
  }
}
