// 纯逻辑测试：错误码文案优先级 + 信封拆解。
//
// 这两条是**全项目最容易悄悄写错**的地方：
// 1. 业务失败也是 HTTP 200 → 只能看 code，信封拆解是唯一判定点；
// 2. 错误文案必须「服务端 message 优先」，客户端只做兜底。
import 'package:flutter_test/flutter_test.dart';
import 'package:hg_app/core/constants/error_code.dart';
import 'package:hg_app/core/network/api_envelope.dart';
import 'package:hg_app/core/network/api_exception.dart';

void main() {
  group('ErrorCode.messageFor', () {
    test('优先使用服务端 message', () {
      expect(
        ErrorCode.messageFor(ErrorCode.badCredentials, '服务端说密码错了'),
        '服务端说密码错了',
      );
    });

    test('服务端 message 为空时用兜底文案', () {
      expect(
        ErrorCode.messageFor(ErrorCode.badCredentials, '   '),
        '账号或密码错误',
      );
    });

    test('未登记的码用通用文案', () {
      expect(ErrorCode.messageFor(99999), '操作失败，请稍后重试');
    });
  });

  group('ApiEnvelope.unwrap', () {
    test('code == 0 时返回 data', () {
      const envelope = ApiEnvelope<int>(code: 0, message: 'success', data: 42);
      expect(envelope.unwrap(), 42);
      expect(envelope.isSuccess, isTrue);
    });

    test('code != 0 时抛 BizException，并带上服务端 message', () {
      const envelope = ApiEnvelope<int>(
        code: ErrorCode.coinInsufficient,
        message: '金币余额不足，请先充值',
      );
      expect(
        () => envelope.unwrap(),
        throwsA(
          isA<BizException>()
              .having((e) => e.code, 'code', ErrorCode.coinInsufficient)
              .having((e) => e.message, 'message', '金币余额不足，请先充值')
              .having((e) => e.isUnauthorized, 'isUnauthorized', isFalse),
        ),
      );
    });

    test('20003 被识别为需要统一登出', () {
      const envelope = ApiEnvelope<int>(
        code: ErrorCode.unauthorized,
        message: '',
      );
      expect(
        () => envelope.unwrap(),
        throwsA(
          isA<BizException>()
              .having((e) => e.isUnauthorized, 'isUnauthorized', isTrue)
              // 服务端没给文案时走兜底
              .having((e) => e.message, 'message', '登录状态已失效，请重新登录'),
        ),
      );
    });

    test('成功但 data 为 null 时抛错而不是返回 null（避免页面到处写 !）', () {
      const envelope = ApiEnvelope<int>(code: 0, message: 'success');
      expect(() => envelope.unwrap(), throwsA(isA<BizException>()));
      expect(envelope.unwrapOrNull(), isNull);
    });
  });
}
