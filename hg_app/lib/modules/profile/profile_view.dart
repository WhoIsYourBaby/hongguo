import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../core/router/app_routes.dart';
import '../../core/session/session_controller.dart';
import '../../core/theme/yemei_colors.dart';

/// 个人中心（我的）—— 对应 `specs/user_profile_home.yaml`。
///
/// B0 落地范围：**匿名/已登录两态 + 进入设置 + 退出登录**。
/// 资产与列表入口（金币余额、收藏数、历史数、钱包、订单、反馈）依赖
/// `c02-account` / `c06-interaction` / `c07-trade`（B4 批次），此处先以占位项呈现，
/// 并**如实标注「—」而不是显示 0** —— 契约里「未登录/未取到」与「真的是 0」是两回事。
class ProfileView extends StatelessWidget {
  const ProfileView({super.key});

  @override
  Widget build(BuildContext context) {
    final session = Get.find<SessionController>();
    return SafeArea(
      child: Obx(() {
        final user = session.user;
        final loggedIn = session.isLoggedIn && user != null;
        return ListView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 32),
          children: [
            _Header(
              loggedIn: loggedIn,
              nickname: user?.nickname ?? '未登录',
              userId: user?.id,
            ),
            const SizedBox(height: 20),
            _AssetRow(loggedIn: loggedIn),
            const SizedBox(height: 20),
            const _VipCard(),
            const SizedBox(height: 20),
            _MenuGroup(
              items: [
                _MenuItem(
                  icon: Icons.receipt_long_outlined,
                  label: '我的订单',
                  enabled: false,
                  hint: 'B3 批次',
                ),
                _MenuItem(
                  icon: Icons.chat_bubble_outline,
                  label: '意见反馈',
                  enabled: false,
                  hint: 'B4 批次',
                ),
                _MenuItem(
                  icon: Icons.settings_outlined,
                  label: '设置',
                  enabled: true,
                  onTap: () => Get.toNamed(AppRoutes.settings),
                ),
              ],
            ),
          ],
        );
      }),
    );
  }
}

class _Header extends StatelessWidget {
  const _Header({
    required this.loggedIn,
    required this.nickname,
    this.userId,
  });

  final bool loggedIn;
  final String nickname;
  final int? userId;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        // 头像本期不做上传（契约 20203），统一用预设图形
        Container(
          width: 56,
          height: 56,
          decoration: BoxDecoration(
            color: YemeiColors.raised,
            shape: BoxShape.circle,
            border: Border.all(color: YemeiColors.line),
          ),
          child: const Icon(
            Icons.person_outline,
            color: YemeiColors.silver,
            size: 28,
          ),
        ),
        const SizedBox(width: 14),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                nickname,
                style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                  fontSize: 22,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                loggedIn ? '账号 ID $userId' : '登录后可收藏、追剧与解锁',
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ],
          ),
        ),
        if (!loggedIn)
          TextButton(
            onPressed: () => Get.toNamed(AppRoutes.login),
            child: const Text('登录 / 注册'),
          ),
      ],
    );
  }
}

class _AssetRow extends StatelessWidget {
  const _AssetRow({required this.loggedIn});

  final bool loggedIn;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 16),
      decoration: BoxDecoration(
        color: YemeiColors.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: YemeiColors.line),
      ),
      child: Row(
        children: const [
          Expanded(child: _AssetCell(label: '金币', value: '—')),
          Expanded(child: _AssetCell(label: '收藏', value: '—')),
          Expanded(child: _AssetCell(label: '历史', value: '—')),
        ],
      ),
    );
  }
}

class _AssetCell extends StatelessWidget {
  const _AssetCell({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Text(
          value,
          style: Theme.of(context).textTheme.titleMedium,
        ),
        const SizedBox(height: 4),
        Text(label, style: Theme.of(context).textTheme.labelSmall),
      ],
    );
  }
}

class _VipCard extends StatelessWidget {
  const _VipCard();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: [YemeiColors.accentSoft, YemeiColors.raised],
        ),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: YemeiColors.line),
      ),
      child: Row(
        children: [
          const Icon(Icons.workspace_premium_outlined, color: YemeiColors.silver),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('开通会员', style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 4),
                Text(
                  '期内通看全站，不用一集集解锁',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
            ),
          ),
          const Text('B3 批次', style: TextStyle(color: YemeiColors.muted, fontSize: 12)),
        ],
      ),
    );
  }
}

class _MenuItem {
  const _MenuItem({
    required this.icon,
    required this.label,
    required this.enabled,
    this.hint,
    this.onTap,
  });

  final IconData icon;
  final String label;
  final bool enabled;
  final String? hint;
  final VoidCallback? onTap;
}

class _MenuGroup extends StatelessWidget {
  const _MenuGroup({required this.items});

  final List<_MenuItem> items;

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
            ListTile(
              leading: Icon(
                items[i].icon,
                color: items[i].enabled ? YemeiColors.text : YemeiColors.muted,
              ),
              title: Text(
                items[i].label,
                style: TextStyle(
                  color: items[i].enabled ? YemeiColors.text : YemeiColors.muted,
                ),
              ),
              trailing: items[i].hint != null
                  ? Text(
                      items[i].hint!,
                      style: const TextStyle(
                        fontSize: 12,
                        color: YemeiColors.muted,
                      ),
                    )
                  : const Icon(
                      Icons.chevron_right,
                      color: YemeiColors.muted,
                    ),
              enabled: items[i].enabled,
              onTap: items[i].onTap,
            ),
            if (i != items.length - 1)
              const Divider(height: 1, color: YemeiColors.line),
          ],
        ],
      ),
    );
  }
}
