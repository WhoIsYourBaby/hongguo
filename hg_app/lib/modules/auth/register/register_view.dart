import 'package:flutter/material.dart';
import 'package:get/get.dart';

import '../../../core/theme/yemei_colors.dart';
import 'register_logic.dart';

/// 注册页视图 —— 对应 `specs/user_register.yaml`。
///
/// 字段级错误绑到对应输入框（`20001` → 用户名、`20005` → 密码、`20007` → 邀请码）；
/// `20008`（注册通道关闭）整页切到不可注册态。
class RegisterView extends StatefulWidget {
  const RegisterView({super.key});

  @override
  State<RegisterView> createState() => _RegisterViewState();
}

class _RegisterViewState extends State<RegisterView> {
  final _usernameController = TextEditingController();
  final _nicknameController = TextEditingController();
  final _inviteController = TextEditingController();

  RegisterLogic get _logic => Get.find<RegisterLogic>();

  @override
  void dispose() {
    _usernameController.dispose();
    _nicknameController.dispose();
    _inviteController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: YemeiColors.ink,
      appBar: AppBar(title: const Text('注册')),
      body: SafeArea(
        child: Obx(() {
          final state = _logic.state;
          if (state.registerClosed.value) {
            return _ClosedNotice(message: state.errorMessage.value);
          }
          return ListView(
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
            children: [
              Text('创建账号', style: Theme.of(context).textTheme.displaySmall),
              const SizedBox(height: 8),
              Text(
                '注册即同意用户协议与隐私政策',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 24),
              TextField(
                controller: _usernameController,
                onChanged: (v) => state.username.value = v,
                decoration: InputDecoration(
                  hintText: '用户名',
                  errorText: state.fieldErrors['username'],
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                onChanged: (v) => state.password.value = v,
                obscureText: true,
                decoration: InputDecoration(
                  hintText: '密码（至少 8 位，不能全是数字）',
                  errorText: state.fieldErrors['password'],
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _nicknameController,
                onChanged: (v) => state.nickname.value = v,
                decoration: InputDecoration(
                  hintText: '昵称（可选，不填将自动生成）',
                  errorText: state.fieldErrors['nickname'],
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _inviteController,
                onChanged: (v) => state.inviteCode.value = v,
                decoration: InputDecoration(
                  hintText: '邀请码（可选，填了必须有效）',
                  errorText: state.fieldErrors['inviteCode'],
                ),
              ),
              if (state.errorMessage.value != null)
                Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: Text(
                    state.errorMessage.value!,
                    style: const TextStyle(
                      color: YemeiColors.danger,
                      fontSize: 13,
                    ),
                  ),
                ),
              const SizedBox(height: 24),
              ElevatedButton(
                onPressed: state.canSubmit ? _logic.submit : null,
                child: state.submitting.value
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('注册并进入'),
              ),
            ],
          );
        }),
      ),
    );
  }
}

class _ClosedNotice extends StatelessWidget {
  const _ClosedNotice({this.message});

  final String? message;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 32),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            const Icon(Icons.lock_outline, color: YemeiColors.muted, size: 40),
            const SizedBox(height: 16),
            Text(
              message ?? '注册通道暂时关闭',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodyMedium,
            ),
            const SizedBox(height: 20),
            OutlinedButton(
              onPressed: () => Get.back(),
              child: const Text('返回登录'),
            ),
          ],
        ),
      ),
    );
  }
}
