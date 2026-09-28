/**
 * 密码策略。**c01 与 b01 共用** —— 早期两端各写一份，
 * cost 或规则只改一边就会让 C 端与 B 端的强度要求分叉。
 */

/** bcrypt cost。10 是安全性与登录耗时的平衡点 */
export const BCRYPT_ROUNDS = 10;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 64;

/**
 * ⚠️ **bcrypt 只取前 72 字节**，超出部分被静默忽略。
 *
 * 而 `PASSWORD_MAX_LENGTH = 64` 是按**字符**计的：64 个汉字 = 192 字节，
 * 于是「前 72 字节相同、之后不同」的两个密码会被判为等价 ——
 * 用户改了密码的后半段却仍能用旧密码登录。
 *
 * 所以要在进入 bcrypt 之前按**字节**再卡一道。
 */
export const BCRYPT_MAX_BYTES = 72;

export type PasswordProblem = 'too_short' | 'all_digits' | 'too_long_bytes';

/**
 * 校验密码强度。返回 `null` 表示通过。
 *
 * 调用方负责把失败映射成业务错误码（C 端 `20005`），
 * **不要放在 DTO 的 `@Matches` 里** —— 那会被 `ValidationPipe` 拦成
 * 通用的 `10001 请求参数不合法`，客户端拿不到「密码强度不足」的具体提示。
 */
export function checkPassword(password: string): PasswordProblem | null {
  if (password.length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (/^\d+$/.test(password)) return 'all_digits';
  if (Buffer.byteLength(password, 'utf8') > BCRYPT_MAX_BYTES) return 'too_long_bytes';
  return null;
}

const PROBLEM_MESSAGE: Record<PasswordProblem, string> = {
  too_short: `密码至少 ${PASSWORD_MIN_LENGTH} 位`,
  all_digits: '密码不能全是数字',
  too_long_bytes: '密码过长（含多字节字符时请缩短）',
};

export function passwordProblemMessage(p: PasswordProblem): string {
  return PROBLEM_MESSAGE[p];
}
