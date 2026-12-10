import { describe, expect, it } from 'vitest';

import { generateInviteCode, isValidInviteCodeFormat } from './invite-code.js';

/** 易混淆字符：用户手抄邀请码时最容易错的就是这几个 */
const CONFUSING = ['0', 'O', '1', 'I', 'L'];

describe('generateInviteCode', () => {
  it('长度恒为 6', () => {
    for (let i = 0; i < 200; i++) {
      expect(generateInviteCode()).toHaveLength(6);
    }
  });

  it('不含易混淆字符', () => {
    for (let i = 0; i < 500; i++) {
      const code = generateInviteCode();
      for (const c of CONFUSING) {
        expect(code, `邀请码 ${code} 含有易混淆字符 ${c}`).not.toContain(c);
      }
    }
  });

  it('只含大写字母与数字', () => {
    for (let i = 0; i < 200; i++) {
      expect(generateInviteCode()).toMatch(/^[A-Z0-9]{6}$/);
    }
  });

  it('生成的码自身能通过格式校验', () => {
    for (let i = 0; i < 200; i++) {
      expect(isValidInviteCodeFormat(generateInviteCode())).toBe(true);
    }
  });

  it('有足够的随机性（1000 个里重复不超过 5 个）', () => {
    const codes = new Set<string>();
    for (let i = 0; i < 1000; i++) codes.add(generateInviteCode());
    expect(codes.size).toBeGreaterThan(995);
  });
});

describe('isValidInviteCodeFormat', () => {
  it('拒绝长度不对的', () => {
    expect(isValidInviteCodeFormat('ABC12')).toBe(false);
    expect(isValidInviteCodeFormat('ABC1234')).toBe(false);
    expect(isValidInviteCodeFormat('')).toBe(false);
  });

  it('拒绝含易混淆字符的', () => {
    expect(isValidInviteCodeFormat('ABC10O')).toBe(false);
    expect(isValidInviteCodeFormat('ABC1IL')).toBe(false);
  });

  it('拒绝小写', () => {
    expect(isValidInviteCodeFormat('abc123')).toBe(false);
  });

  it('接受合法形态', () => {
    expect(isValidInviteCodeFormat('A3F9K2')).toBe(true);
    expect(isValidInviteCodeFormat('ZZZZZZ')).toBe(true);
  });
});
