import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../../core/router/app_routes.dart';
import '../../../core/theme/yemei_colors.dart';
import 'login_logic.dart';

/// 登录页视图 —— 对应 `specs/user_login.yaml`。
///
/// ⚠️ 这里用 `TextEditingController` 而不是纯 Obx 绑值，是为了满足规格里的
/// 「`20002` 时保留 username、**清空 password**」——`20002` 不区分用户不存在与密码错，
/// 清空密码能减少用户重复提交同一个错误密码。
/// 刻意不预填密码（会被打进产物）。
class LoginView extends StatefulWidget {
  const LoginView({super.key});

  @override
  State<LoginView> createState() => _LoginViewState();
}

class _LoginViewState extends State<LoginView> {
  final _usernameController = TextEditingController();
  final _passwordController = TextEditingController();
  bool _obscure = true;

  LoginLogic get _logic => Get.find<LoginLogic>();

  @override
  void dispose() {
    _usernameController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    await _logic.submit();
    if (_logic.state.clearPasswordNext.value) {
      _passwordController.clear();
      _logic.state.clearPasswordNext.value = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      appBar: AppBar(title: const Text('登录')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
          children: [
            Text('欢迎回来', style: Theme.of(context).textTheme.displaySmall),
            const SizedBox(height: 8),
            Text(
              '登录后可收藏、追剧与解锁剧集',
              style: Theme.of(context).textTheme.bodySmall,
            ),
            const SizedBox(height: 28),
            TextField(
              controller: _usernameController,
              onChanged: (v) => _logic.state.username.value = v,
              textInputAction: TextInputAction.next,
              decoration: const InputDecoration(hintText: '用户名'),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _passwordController,
              onChanged: (v) => _logic.state.password.value = v,
              obscureText: _obscure,
              onSubmitted: (_) => _submit(),
              decoration: InputDecoration(
                hintText: '密码',
                suffixIcon: IconButton(
                  icon: Icon(
                    _obscure ? Icons.visibility_off : Icons.visibility,
                    color: YemeiColors.muted,
                  ),
                  onPressed: () => setState(() => _obscure = !_obscure),
                ),
              ),
            ),
            Obx(() {
              final msg = _logic.state.errorMessage.value;
              if (msg == null) return const SizedBox(height: 16);
              return Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(
                  msg,
                  style: const TextStyle(
                    color: YemeiColors.danger,
                    fontSize: 13,
                  ),
                ),
              );
            }),
            const SizedBox(height: 24),
            Obx(
              () => ElevatedButton(
                onPressed: _logic.state.canSubmit ? _submit : null,
                child: _logic.state.submitting.value
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('登录'),
              ),
            ),
            const SizedBox(height: 8),
            TextButton(
              onPressed: () => Get.toNamed(AppRoutes.register),
              child: const Text('还没有账号？去注册'),
            ),
            // D4 已定：匿名可看免费内容 —— 登录不是进门条件，必须给「先逛逛」出口
            TextButton(
              onPressed: _logic.skip,
              child: const Text(
                '先逛逛',
                style: TextStyle(color: YemeiColors.muted),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
