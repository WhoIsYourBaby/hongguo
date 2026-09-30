/**
 * Prisma 错误识别工具。
 *
 * 不用 `instanceof PrismaClientKnownRequestError` —— 那要求所有调用方
 * 从生成物里 import 具体的错误类，且跨包版本容易失效。
 * 用 code 的形态判断更稳（Prisma 的 code 恒为 `P` + 数字）。
 */
export interface PrismaKnownError {
  code: string;
  meta?: Record<string, unknown>;
  message: string;
}

export function isPrismaError(e: unknown, code?: string): e is PrismaKnownError {
  if (typeof e !== 'object' || e === null) return false;
  const c = (e as { code?: unknown }).code;
  if (typeof c !== 'string' || !/^P\d{4}$/.test(c)) return false;
  return code === undefined || c === code;
}

/** 唯一约束冲突。各模块应显式捕获它并转成业务错误码，不要让它冒到全局过滤器 */
export function isUniqueViolation(e: unknown): e is PrismaKnownError {
  return isPrismaError(e, 'P2002');
}

/**
 * 取出唯一冲突涉及的**约束名**。取不到返回 `null`。
 *
 * ⚠️ **Prisma 7 + driver adapter 的 `meta` 形状与旧版不同**，必须两种都兼容：
 *
 * ```jsonc
 * // Prisma 7 + driver adapter（本项目）
 * { "modelName": "User",
 *   "driverAdapterError": { "cause": {
 *     "constraint": { "index": "user_username_key" } } } }
 *
 * // Prisma 6 及更早（经典查询引擎）
 * { "target": ["username"] }
 * ```
 *
 * 返回的是**索引名**（如 `user_username_key`）而非字段名 ——
 * 判断时用 `includes('username')` 这类子串匹配，别用全等。
 *
 * 实测见 `prisma-error.spec.ts` 的注释。
 */
export function uniqueConstraintOf(e: unknown): string | null {
  if (!isPrismaError(e, 'P2002')) return null;

  const meta = e.meta;
  if (!meta) return null;

  // ① Prisma 7 + driver adapter
  const adapter = meta['driverAdapterError'] as
    | { cause?: { constraint?: { index?: unknown } } }
    | undefined;
  const index = adapter?.cause?.constraint?.index;
  if (typeof index === 'string' && index.length > 0) return index;

  // ② 经典引擎
  const target = meta['target'];
  if (typeof target === 'string') return target;
  if (Array.isArray(target)) return target.map(String).join(',');

  return null;
}

/** 唯一冲突是否由某个字段引起。`field` 用子串匹配，如 `'username'` */
export function isUniqueViolationOn(e: unknown, field: string): boolean {
  return uniqueConstraintOf(e)?.includes(field) ?? false;
}

/** 记录不存在（更新/删除时 where 没匹配到） */
export function isNotFound(e: unknown): e is PrismaKnownError {
  return isPrismaError(e, 'P2025');
}

/** 外键约束失败。多出现在删除时被子表挡住 */
export function isForeignKeyViolation(e: unknown): e is PrismaKnownError {
  return isPrismaError(e, 'P2003');
}

/** 事务因写冲突/死锁被回滚。**重试是安全的** —— 事务已整体回滚，没有半成品 */
export function isWriteConflict(e: unknown): e is PrismaKnownError {
  return isPrismaError(e, 'P2034');
}

/**
 * 从事务里安全地重试。
 *
 * ⚠️ **Prisma 交互式事务内某条语句抛错后，该事务已被标记为失败** ——
 * 不能在同一个 `tx` 回调里 catch 后重试，必须**重开整个事务**。
 * 本函数就是干这个的。
 *
 * 重试两类错误：
 *
 * | 码 | 含义 | 典型场景 |
 * |---|---|---|
 * | `P2002` | 唯一约束冲突 | `b03-content` 5.14 分配 `epNo` 撞 `UNIQUE(dramaId, epNo)` |
 * | **`P2034`** | **写冲突 / 死锁** | `b03-content` 5.8 的 `reorder`：两个不同排列的并发事务在写回循环里以**相反顺序**加行锁 |
 *
 * ⚠️ **`P2034` 这一支不能省。** 实测（`b03-content` 批 2）：同一剧 8 集、
 * 5 个并发 `reorder` × 3 轮 = 15 次里 **10~11 次返回 `90002` + HTTP 500**。
 * 数据是自洽的（事务整体回滚），但用户侧成功率只有约 1/3，
 * 而报错文案是「数据库操作异常」—— 运营看到这个只会当成系统故障。
 * 死锁是**并发下的正常现象**，正确做法就是重试，不是报错。
 */
export async function retryOnConflict<T>(
  fn: () => Promise<T>,
  attempts = 3,
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!isUniqueViolation(e) && !isWriteConflict(e)) throw e;
      lastError = e;
    }
  }
  throw lastError;
}
