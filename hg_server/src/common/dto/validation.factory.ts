import { BadRequestException } from '@nestjs/common';
import type { ValidationError } from 'class-validator';

/** 字段名 → 该字段的全部错误文案 */
export type FieldErrors = Record<string, string[]>;

/**
 * 把 class-validator 的嵌套 `ValidationError` 树拍平成 `{ 字段: [文案] }`。
 *
 * ⚠️ 必须**递归**：DTO 里嵌套对象（如 `c01` 登录的 `device`）的错误
 * 挂在下级的 `children` 上，只看第一层会漏掉，表现为「提交了非法嵌套字段
 * 却只收到一句无字段信息的『请求参数不合法』」。
 *
 * 嵌套字段用 `.` 连接（`device.pushToken`），与前端表单的
 * `name` 路径习惯一致，可直接定位到输入框。
 */
function flatten(
  errors: readonly ValidationError[],
  prefix = '',
): FieldErrors {
  const out: FieldErrors = {};

  for (const err of errors) {
    const path = prefix ? `${prefix}.${err.property}` : err.property;

    // constraints 的 value 就是 @IsString({ message }) 里的文案
    const messages = err.constraints ? Object.values(err.constraints) : [];
    if (messages.length > 0) {
      out[path] = [...(out[path] ?? []), ...messages];
    }

    if (err.children && err.children.length > 0) {
      for (const [childPath, childMessages] of Object.entries(
        flatten(err.children, path),
      )) {
        out[childPath] = [...(out[childPath] ?? []), ...childMessages];
      }
    }
  }

  return out;
}

/**
 * `ValidationPipe` 的 `exceptionFactory`。
 *
 * 契约（`docs/s00-common.md` 5.3）：参数校验失败的 `data` 要带**字段级**明细。
 * Nest 默认给的是 `{ message: string[], error, statusCode }` —— 一串没有
 * 字段名的文案，客户端无法把错误定位到具体输入框，只能整体弹一个 toast。
 *
 * 这里改成：
 *
 * ```jsonc
 * { "code": 10001, "message": "请求参数不合法",
 *   "data": { "username": ["用户名长度需在 3–32 字符之间"],
 *             "device.pushToken": ["pushToken must be a string"] } }
 * ```
 *
 * 由 `AllExceptionsFilter` 取出 `fields` 放进 `data`。
 */
export function validationExceptionFactory(
  errors: readonly ValidationError[],
): BadRequestException {
  return new BadRequestException({
    message: '请求参数不合法',
    fields: flatten(errors),
  });
}

/**
 * 全局 `ValidationPipe` 的选项 —— **`app.module.ts` 与需要「真过管道」的用例共用这一份**。
 *
 * 抽出来的理由：`whitelist: true` 会**静默剥离没有校验装饰器的字段**，
 * 于是「某个入参能不能活着走到 Service」是一条**只由管道决定**的契约；
 * 只用 `plainToInstance` 的 DTO 单测**不过管道**，证不了它。
 * 用例若自己再抄一份选项，就会与 `app.module.ts` 漂移 —— 那测的就不是线上的管道了。
 *
 * ⚠️ 改这个对象等于改**全站**的参数校验行为（别顺手打开 `forbidNonWhitelisted`）。
 */
export const VALIDATION_PIPE_OPTIONS = {
  whitelist: true, // 剥离未声明的字段
  forbidNonWhitelisted: false, // 不报错，静默剥离（对客户端更宽容）
  transform: true, // query 的 "1" → 1
  transformOptions: { enableImplicitConversion: true },
  // 默认实现给的是没有字段名的一串文案，客户端只能整体弹 toast。
  // 契约要求 data 带字段级明细，见 s00-common 5.3
  exceptionFactory: validationExceptionFactory,
} as const;
