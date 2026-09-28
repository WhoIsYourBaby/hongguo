import { HttpException, HttpStatus } from '@nestjs/common';
import { ERROR_MESSAGE } from '../constants/error-code.js';

/**
 * 业务异常。
 *
 * HTTP 状态码恒为 200 —— 业务失败也是 200 + 非 0 code，
 * 只有未捕获异常才返回 5xx。这样客户端只需判断 `code`。
 */
export class BizException extends HttpException {
  constructor(
    public readonly code: number,
    message?: string,
    public readonly data?: unknown,
  ) {
    super(
      message ?? ERROR_MESSAGE[code] ?? '操作失败',
      HttpStatus.OK,
    );
  }
}
