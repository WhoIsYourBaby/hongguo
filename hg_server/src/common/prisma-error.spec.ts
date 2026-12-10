import { describe, expect, it } from 'vitest';

import {
  isForeignKeyViolation,
  isNotFound,
  isPrismaError,
  isUniqueViolation,
  isUniqueViolationOn,
  retryOnConflict,
  uniqueConstraintOf,
} from './prisma-error.js';

/**
 * ⚠️ 这些 fixture 的**形状是从真实运行中抓取的**，不是凭印象造的。
 *
 * Prisma 7 换了 driver adapter 之后，`P2002` 的 `meta` 结构与 Prisma 6 完全不同：
 * 没有 `target` 字段，约束名藏在 `meta.driverAdapterError.cause.constraint.index`。
 * 早期代码直接读 `meta.target` 判断是哪个字段冲突，结果永远匹配不上。
 */
const P2002_PRISMA7 = {
  code: 'P2002',
  message: 'Unique constraint failed',
  meta: {
    modelName: 'User',
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        originalCode: '1062',
        originalMessage: "Duplicate entry 'AAAAAA' for key 'user_invite_code_key'",
        kind: 'UniqueConstraintViolation',
        constraint: { index: 'user_invite_code_key' },
      },
    },
  },
};

/** Prisma 6 及更早的经典查询引擎形状 —— 仍然兼容 */
const P2002_LEGACY_ARRAY = { code: 'P2002', meta: { target: ['username'] } };
const P2002_LEGACY_STRING = { code: 'P2002', meta: { target: 'user_username_key' } };

const P2025 = { code: 'P2025', message: 'Record not found' };
const P2003 = { code: 'P2003', message: 'Foreign key constraint failed' };

describe('isPrismaError', () => {
  it('识别 P 开头的码', () => {
    expect(isPrismaError(P2025)).toBe(true);
    expect(isPrismaError(P2002_PRISMA7)).toBe(true);
  });

  it('指定码时精确匹配', () => {
    expect(isPrismaError(P2025, 'P2025')).toBe(true);
    expect(isPrismaError(P2025, 'P2002')).toBe(false);
  });

  it('拒绝非 Prisma 错误', () => {
    expect(isPrismaError(new Error('boom'))).toBe(false);
    expect(isPrismaError(null)).toBe(false);
    expect(isPrismaError(undefined)).toBe(false);
    expect(isPrismaError('P2002')).toBe(false);
    expect(isPrismaError({ code: 'ENOENT' })).toBe(false);
    expect(isPrismaError({ code: 'P12' })).toBe(false); // 位数不够
  });
});

describe('uniqueConstraintOf', () => {
  it('从 Prisma 7 + driver adapter 的 meta 里取出约束名', () => {
    expect(uniqueConstraintOf(P2002_PRISMA7)).toBe('user_invite_code_key');
  });

  it('兼容经典引擎的数组与字符串两种 target', () => {
    expect(uniqueConstraintOf(P2002_LEGACY_ARRAY)).toBe('username');
    expect(uniqueConstraintOf(P2002_LEGACY_STRING)).toBe('user_username_key');
  });

  it('非 P2002 返回 null', () => {
    expect(uniqueConstraintOf(P2025)).toBeNull();
    expect(uniqueConstraintOf(new Error('x'))).toBeNull();
  });

  it('meta 缺失或形状不认识时返回 null，不抛异常', () => {
    expect(uniqueConstraintOf({ code: 'P2002' })).toBeNull();
    expect(uniqueConstraintOf({ code: 'P2002', meta: {} })).toBeNull();
    expect(
      uniqueConstraintOf({ code: 'P2002', meta: { driverAdapterError: {} } }),
    ).toBeNull();
  });
});

describe('isUniqueViolationOn', () => {
  it('按子串匹配字段名（返回的是索引名，不是字段名）', () => {
    expect(isUniqueViolationOn(P2002_PRISMA7, 'invite_code')).toBe(true);
    expect(isUniqueViolationOn(P2002_PRISMA7, 'user_invite')).toBe(true);
    expect(isUniqueViolationOn(P2002_PRISMA7, 'username')).toBe(false);
  });

  it('能区分同一张表上的不同唯一约束', () => {
    const usernameConflict = {
      code: 'P2002',
      meta: {
        driverAdapterError: {
          cause: { constraint: { index: 'user_username_key' } },
        },
      },
    };
    expect(isUniqueViolationOn(usernameConflict, 'username')).toBe(true);
    expect(isUniqueViolationOn(usernameConflict, 'invite_code')).toBe(false);
  });
});

describe('其他错误类型', () => {
  it('P2025 记录不存在', () => {
    expect(isNotFound(P2025)).toBe(true);
    expect(isNotFound(P2002_PRISMA7)).toBe(false);
  });

  it('P2003 外键约束', () => {
    expect(isForeignKeyViolation(P2003)).toBe(true);
    expect(isForeignKeyViolation(P2025)).toBe(false);
  });

  it('isUniqueViolation', () => {
    expect(isUniqueViolation(P2002_PRISMA7)).toBe(true);
    expect(isUniqueViolation(P2025)).toBe(false);
  });
});

describe('retryOnConflict', () => {
  it('首次成功不重试', async () => {
    let calls = 0;
    const result = await retryOnConflict(async () => {
      calls++;
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(calls).toBe(1);
  });

  it('唯一冲突时重试，最终成功', async () => {
    let calls = 0;
    const result = await retryOnConflict(async () => {
      calls++;
      if (calls < 3) throw P2002_PRISMA7;
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(calls).toBe(3);
  });

  it('非唯一冲突的错误立即抛出，不重试', async () => {
    let calls = 0;
    await expect(
      retryOnConflict(async () => {
        calls++;
        throw P2025;
      }),
    ).rejects.toBe(P2025);
    expect(calls).toBe(1);
  });

  it('超过重试上限后抛出最后一个错误', async () => {
    let calls = 0;
    await expect(
      retryOnConflict(async () => {
        calls++;
        throw P2002_PRISMA7;
      }, 2),
    ).rejects.toBe(P2002_PRISMA7);
    expect(calls).toBe(2);
  });
});

describe('retryOnConflict 的重试范围', () => {
  it('P2002（唯一冲突）→ 重试', async () => {
    let n = 0;
    const r = await retryOnConflict(async () => {
      n++;
      if (n < 2) throw { code: 'P2002', message: 'dup' };
      return 'ok';
    });
    expect(r).toBe('ok');
    expect(n).toBe(2);
  });

  it('⚠️ **P2034（写冲突/死锁）→ 也要重试**', async () => {
    // ⚠️ 这一支曾经缺失，后果实测过：`b03-content` 的 `reorder`
    //    在 5 并发 × 3 轮下，15 次里 **10~11 次返回 90002 + HTTP 500**。
    //    死锁是并发下的正常现象，正确做法就是重试 —— 而不是告诉用户
    //    「数据库操作异常」。
    let n = 0;
    const r = await retryOnConflict(async () => {
      n++;
      if (n < 2) throw { code: 'P2034', message: 'deadlock' };
      return 'ok';
    });
    expect(r).toBe('ok');
    expect(n).toBe(2);
  });

  it('重试耗尽后把最后一次的原样抛出（调用方自己转业务码）', async () => {
    await expect(
      retryOnConflict(async () => {
        throw { code: 'P2034', message: 'deadlock' };
      }),
    ).rejects.toMatchObject({ code: 'P2034' });
  });

  it('⚠️ 其它错误**不重试**（立刻抛，不浪费预算）', async () => {
    let n = 0;
    await expect(
      retryOnConflict(async () => {
        n++;
        throw { code: 'P2025', message: 'not found' };
      }),
    ).rejects.toMatchObject({ code: 'P2025' });
    expect(n).toBe(1);
  });
});
