import { ValidateIf } from 'class-validator';

/**
 * 「**可选，但不能显式传 `null`**」—— 部分更新 DTO 里 NOT NULL 列的正确装饰器。
 *
 * ⚠️ **它不是 `@IsOptional()` 的同义词，也不能互相替换。**
 * class-validator 的 `@IsOptional()` 语义是「值为 `null` **或** `undefined`
 * 时跳过全部校验」，而「部分更新」想要的是「**只**跳过 `undefined`」：
 *
 * | 请求体 | `@IsOptional()` | 本装饰器 |
 * |---|---|---|
 * | 不传该字段（`undefined`） | 跳过 → 保持原值 ✓ | 跳过 → 保持原值 ✓ |
 * | `{ "title": null }` | **跳过** → `null` 一路进到 Prisma ✗ | `@IsString()` 失败 → `10001` + 字段级明细 ✓ |
 * | `{ "title": "新名" }` | 校验 ✓ | 校验 ✓ |
 *
 * ---
 *
 * ## 为什么 `null` 必须被拒，而不是被静默忽略
 *
 * **表单清空后按 `null` 序列化是最常见的客户端行为**（`JSON.stringify`
 * 一个 `{title: null}` 的表单状态）。而 NOT NULL 列收到 `null` 时：
 *
 * - Prisma 抛 `PrismaClientValidationError` —— 它**没有 `code`**，
 *   不是 `PrismaKnownError`，`isPrismaError` 返回 false
 * - 全局过滤器认不出它，兜底成 **`90001`「系统异常」+ HTTP 500**
 *
 * 客户端拿到的是「系统坏了」，而正确答案是「这个字段不能为空」。
 *
 * 换成在 Service 里 `!= null` 静默忽略也不行：客户端以为清空了、
 * 实际没变，是更难查的**静默失败**。
 *
 * ## 什么时候**不要**用它
 *
 * 可空列（`schema.prisma` 里带 `?` 的）不要用 —— 那些字段的 `null`
 * 是有意义的（清空描述、清空图标、清空跳转），应当放行并在 Service 里
 * 当作「清空」处理。
 *
 * 判断依据只有一条：**去 `schema.prisma` 看那一列有没有 `?`**。
 */
export const IsOptionalButNotNull = (): PropertyDecorator =>
  ValidateIf((_object, value: unknown) => value !== undefined);
