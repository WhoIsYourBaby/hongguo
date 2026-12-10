import { randomInt } from 'node:crypto';

/**
 * 邀请码字符集 —— **剔除易混淆字符** `0/O`、`1/I/L`。
 *
 * 用户手抄邀请码时最容易错的就是这几个。31 个字符 6 位 ≈ 8.9 亿种组合。
 */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 6;

/** 生成一个邀请码。用 `crypto.randomInt` 而非 `Math.random`，避免被预测 */
export function generateInviteCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += ALPHABET[randomInt(0, ALPHABET.length)];
  }
  return code;
}

/** 校验格式（用户在注册页手输的，先做形态校验再查库） */
export function isValidInviteCodeFormat(code: string): boolean {
  if (code.length !== CODE_LENGTH) return false;
  return [...code].every((c) => ALPHABET.includes(c));
}
