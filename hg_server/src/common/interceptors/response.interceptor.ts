import {
  HttpStatus,
  Injectable,
  StreamableFile,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import { map, type Observable } from 'rxjs';

export interface ApiResponse<T> {
  code: number;
  message: string;
  data: T | null;
}

/** 已经包过的响应长这样，拦截器要跳过它（例如某些内部转发） */
function isAlreadyWrapped(v: unknown): boolean {
  return (
    typeof v === 'object' &&
    v !== null &&
    'code' in v &&
    'message' in v &&
    'data' in v
  );
}

/**
 * 统一响应包装。控制器**直接返回业务数据**即可：
 *
 * ```ts
 * return { id: 1, nickname: '张三' };
 * // 客户端收到 { code: 0, message: 'success', data: {...} }
 * ```
 *
 * ⚠️ `data` 为 `undefined` 时转成 `null` —— 响应里始终有这个字段，
 *    客户端不用判断它存不存在。
 */
@Injectable()
export class ResponseInterceptor<T>
  implements NestInterceptor<T, ApiResponse<T> | T>
{
  intercept(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Observable<ApiResponse<T> | T> {
    return next.handle().pipe(
      map((data) => {
        // ⚠️ 文件流不能被包装，也不该强制改状态码
        //    （`s01-upload` 的降级下载、将来的导出功能会用到）
        if (data instanceof StreamableFile) return data;

        // ⚠️ NestJS 的 POST 默认返回 **201**，但本项目的契约是「成功恒为 200」。
        //    统一成 200，客户端只需判断响应体的 `code`，不用关心 HTTP 状态码。
        //    业务失败也走 200（由 BizException 控制），只有未捕获异常才 5xx。
        if (context.getType<'http' | string>() === 'http') {
          context
            .switchToHttp()
            .getResponse<Response>()
            .status(HttpStatus.OK);
        }

        if (isAlreadyWrapped(data)) return data;
        return { code: 0, message: 'success', data: data ?? null };
      }),
    );
  }
}
