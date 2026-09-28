import { SetMetadata } from '@nestjs/common';

export const LOG_ACTION_KEY = 'log:action';

export interface LogActionOptions {
  /** 动作码，写进 `admin_operation_log.action` */
  action: string;
  /** 目标类型，写进 `target_type`。如 'drama' / 'episode' / 'comment' */
  targetType?: string;
  /**
   * 从哪个路由参数取目标 id。默认 `'id'`；取不到则为 `null`。
   * 批量接口（如 `POST /audit/review`）用不到，留空即可。
   */
  targetIdParam?: string;
}

/**
 * 标记该接口需要写操作审计日志。
 *
 * ⚠️ **只有带本装饰器的接口才会被记录** —— `OperationLogInterceptor`
 * 不做「自动记录所有写操作」。自动推断出来的 action 是 URL 字符串，
 * 可读性差且无法区分同路径的不同语义。
 *
 * ⚠️ **高危操作（改价、调金币/ VIP、改配置）需要 before/after 对比的**，
 * 拦截器做不到（它只有请求体，拿不到变更前的值）——
 * 那类操作由 Service 显式写一条带完整 `detail` 的日志。
 */
export const LogAction = (
  opts: LogActionOptions,
): MethodDecorator & ClassDecorator => SetMetadata(LOG_ACTION_KEY, opts);
