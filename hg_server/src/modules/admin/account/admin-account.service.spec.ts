import { describe, expect, it, vi } from 'vitest';

import { AdminAccountService } from './admin-account.service.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';

/**
 * Service 层单测。
 *
 * ⚠️ **这里测的两件事，端到端都测不到**：
 *
 * 1. **写入的角色取自服务端常量**（`docs/b02-account.md` 5.2②）。
 *    走 API 时，`20304` 那道检查会先把任何不匹配的 `role` 拦下，
 *    所以「`role: dto.role` 会不会出事」在 e2e 里**永远触发不到** ——
 *    真要出事的场景是**客户端压根不传 `role`**，那时 `dto.role` 是
 *    `undefined`，写进数据库会直接报错。只有 mock 掉 prisma、
 *    检查传给 `create` 的实参才验证得了。
 *
 * 2. **`loadTarget` 的检查顺序**（同文档 5.3）。顺序错了表现为
 *    「超管被归成『角色不符』」，端到端只会看到一个 `20303`，
 *    看起来「也是报错」，不会红。
 */

/** 真实的 P2002 形状 —— 从 `prisma-error.spec.ts` 抓的 Prisma 7 driver-adapter 结构 */
const P2002_USERNAME = {
  code: 'P2002',
  message: 'Unique constraint failed',
  meta: {
    modelName: 'AdminUser',
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        originalCode: '1062',
        originalMessage: "Duplicate entry 'x' for key 'admin_user_username_key'",
        kind: 'UniqueConstraintViolation',
        constraint: { index: 'admin_user_username_key' },
      },
    },
  },
};

const P2025 = { code: 'P2025', message: 'Record not found' };

interface FakeRow {
  id: number;
  username: string;
  nickname: string;
  role: string;
  status: string;
  remark: string | null;
  createdBy: number | null;
  createdAt: Date;
  lastLoginAt: Date | null;
  passwordHash?: string;
}

function makeService(
  opts: {
    target?: FakeRow | null;
    createError?: unknown;
    /** `updateMany` 影响的行数。0 = 条件不满足（被并发禁用/删除） */
    updateManyCount?: number;
    updateManyError?: unknown;
  } = {},
) {
  const create = vi.fn(
    async ({ data }: { data: Record<string, unknown> }): Promise<FakeRow> => {
      if (opts.createError) throw opts.createError;
      return {
        id: 99,
        username: String(data['username']),
        nickname: String(data['nickname']),
        role: String(data['role']),
        status: 'ACTIVE',
        remark: (data['remark'] as string | null) ?? null,
        createdBy: (data['createdBy'] as number | null) ?? null,
        createdAt: new Date(),
        lastLoginAt: null,
      };
    },
  );

  const findUnique = vi.fn(async () => opts.target ?? null);
  // 参数要显式标注，否则 `mock.calls[0][0]` 是空元组类型，取不到 `.data`
  const update = vi.fn(
    async (_args: { where: unknown; data: Record<string, unknown> }) =>
      opts.target,
  );

  /**
   * `updateMany` 是 resetPassword 用的 —— 它把「目标必须是 ACTIVE」
   * 写进 WHERE，让判断与写入变成一条原子语句（见服务里的说明）。
   */
  const updateMany = vi.fn(
    async (_args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      if (opts.updateManyError) throw opts.updateManyError;
      return { count: opts.updateManyCount ?? 1 };
    },
  );

  const prisma = { adminUser: { create, findUnique, update, updateMany } };

  return {
    service: new AdminAccountService(prisma as never),
    create,
    update,
    updateMany,
  };
}

const VALID = { username: 'creator001', password: 'GoodPass123', nickname: '工作室' };

async function expectBiz(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(BizException);
  await promise.catch((e: BizException) => expect(e.code).toBe(code));
}

function row(over: Partial<FakeRow> = {}): FakeRow {
  return {
    id: 5,
    username: 'target',
    nickname: '目标',
    role: 'CREATOR',
    status: 'ACTIVE',
    remark: null,
    createdBy: 1,
    createdAt: new Date(),
    lastLoginAt: null,
    ...over,
  };
}

// ══════════════════════════ 角色锁定 ══════════════════════════

describe('创建：角色由服务端决定（5.2②）', () => {
  /**
   * ⚠️ **这条是规则②的核心断言。**
   *
   * 客户端不传 `role` 时，若实现写成 `role: dto.role`，写进库的就是
   * `undefined` —— 那是个只在「省略字段」这个最常见路径上才暴露的错误。
   */
  it('未传 role 时，写入的仍是本接口的角色常量', async () => {
    const { service, create } = makeService();

    await service.createCreator({ ...VALID }, 1);
    expect(create.mock.calls[0]![0].data.role).toBe('CREATOR');

    await service.createAdmin({ ...VALID }, 1);
    expect(create.mock.calls[1]![0].data.role).toBe('ADMIN');
  });

  it('传了匹配的 role 时，写入值依然来自常量而不是 dto', async () => {
    const { service, create } = makeService();
    await service.createCreator({ ...VALID, role: 'CREATOR' }, 1);
    expect(create.mock.calls[0]![0].data.role).toBe('CREATOR');
  });

  it('role 与接口不符 → 20304，且不产生任何写入', async () => {
    for (const [role, method] of [
      ['ADMIN', 'createCreator'],
      ['SUPER_ADMIN', 'createCreator'],
      ['CREATOR', 'createAdmin'],
      ['SUPER_ADMIN', 'createAdmin'],
    ] as const) {
      const { service, create } = makeService();
      await expectBiz(
        service[method]({ ...VALID, role } as never, 1),
        EC.SUPER_ADMIN_CREATION_FORBIDDEN,
      );
      expect(create, `${method} + ${role} 不该写库`).not.toHaveBeenCalled();
    }
  });

  it('创建时 passwordChangedAt 置 null、createdBy 记录调用者', async () => {
    const { service, create } = makeService();
    await service.createCreator({ ...VALID }, 42);

    const data = create.mock.calls[0]![0].data;
    // ⚠️ 置 null 才能让 b01 的 /me 返回 mustChangePassword: true，
    //    这是唯一能让「超管知道的密码」失效的机制
    expect(data.passwordChangedAt).toBeNull();
    expect(data.createdBy).toBe(42);
    // 存的是哈希，不是明文
    expect(String(data.passwordHash)).not.toBe(VALID.password);
  });

  it('弱密码 → 20306，且不写库', async () => {
    const { service, create } = makeService();
    await expectBiz(
      service.createCreator({ ...VALID, password: '12345678' }, 1),
      EC.ACCOUNT_WEAK_PASSWORD,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('用户名冲突（P2002）→ 20302', async () => {
    const { service } = makeService({ createError: P2002_USERNAME });
    await expectBiz(service.createCreator({ ...VALID }, 1), EC.ADMIN_USERNAME_TAKEN);
  });

  it('非 P2002 的数据库错误原样抛出，不伪装成业务码', async () => {
    const { service } = makeService({ createError: new Error('连接断了') });
    await expect(service.createCreator({ ...VALID }, 1)).rejects.toThrow('连接断了');
  });
});

// ══════════════════════════ 目标校验顺序 ══════════════════════════

describe('loadTarget：检查顺序（5.3）', () => {
  it('目标不存在 → 20303', async () => {
    const { service } = makeService({ target: null });
    await expectBiz(service.updateCreator(5, { nickname: 'x' }, 1), EC.ADMIN_NOT_FOUND);
  });

  /**
   * ⚠️ **自己必须判在超管之前** —— 超管操作自己应该得到
   * 「不能对自己执行此操作」，而不是「不允许操作超级管理员账号」。
   */
  it('目标是自己 → 20301（即便自己是超管）', async () => {
    const { service } = makeService({ target: row({ id: 1, role: 'SUPER_ADMIN' }) });
    await expectBiz(service.updateAdmin(1, { nickname: 'x' }, 1), EC.CANNOT_OPERATE_SELF);
  });

  /**
   * ⚠️ **超管必须判在命名空间之前**。
   *
   * 顺序反了的话，超管会被归成「角色与接口不符」→ `20303`，
   * 前端就永远区分不出「不存在」和「你不能动这个超管」。
   */
  it('目标是另一个超管 → 20307（不是 20303）', async () => {
    const { service } = makeService({ target: row({ id: 9, role: 'SUPER_ADMIN' }) });

    await expectBiz(service.updateAdmin(9, { nickname: 'x' }, 1), EC.SUPER_ADMIN_OPERATION_FORBIDDEN);
    await expectBiz(
      service.updateAdminStatus(9, { status: 'DISABLED' }, 1),
      EC.SUPER_ADMIN_OPERATION_FORBIDDEN,
    );
    await expectBiz(
      service.resetAdminPassword(9, { password: 'GoodPass123' }, 1),
      EC.SUPER_ADMIN_OPERATION_FORBIDDEN,
    );
  });

  it('角色与命名空间不符 → 20303', async () => {
    // 目标是 ADMIN，却走 /creators 的路径
    const { service } = makeService({ target: row({ id: 9, role: 'ADMIN' }) });
    await expectBiz(service.updateCreator(9, { nickname: 'x' }, 1), EC.ADMIN_NOT_FOUND);
  });

  it('正常目标放行', async () => {
    const { service } = makeService({ target: row({ id: 9, role: 'CREATOR' }) });
    const vo = await service.updateCreator(9, { nickname: '新名' }, 1);
    expect(vo.nickname).toBe('目标');
  });
});

// ══════════════════════════ 状态与密码 ══════════════════════════

describe('状态与密码', () => {
  /**
   * ⚠️ **这条守的是一个实测复现过的竞态**（安全 review 5/5 复现）。
   *
   * 早先是「先读 target 判 status、再写」，两次独立往返。并发执行
   * `PUT /:id/status {DISABLED}` 时两个请求**都会成功** ——
   * 账号最终是 DISABLED，但密码已经被重置了。
   *
   * 修法是把 `status: ACTIVE` 放进 `updateMany` 的 `where`。
   * 所以这里断言的是 **where 里带了这个条件**，而不只是返回码。
   */
  it('重置密码时把「必须是 ACTIVE」写进 WHERE（防并发禁用绕过）', async () => {
    const { service, updateMany } = makeService({ target: row({ id: 9 }) });
    await service.resetCreatorPassword(9, { password: 'GoodPass123' }, 1);

    const where = updateMany.mock.calls[0]![0].where;
    expect(where['id']).toBe(9);
    expect(where['status']).toBe('ACTIVE');
    // 不再用 update —— 那条路径是非原子的
    expect(updateMany.mock.calls[0]![0].data['passwordChangedAt']).toBeNull();
    expect(
      String(updateMany.mock.calls[0]![0].data['passwordHash']),
    ).not.toBe('GoodPass123');
  });

  it('对已禁用账号重置密码 → 20305（影响 0 行且账号还在）', async () => {
    const { service } = makeService({
      target: row({ id: 9, status: 'DISABLED' }),
      updateManyCount: 0,
    });
    await expectBiz(
      service.resetCreatorPassword(9, { password: 'GoodPass123' }, 1),
      EC.ADMIN_ACCOUNT_DISABLED,
    );
  });

  it('写入瞬间账号被并发删除 → 20303（影响 0 行且账号没了）', async () => {
    const { service } = makeService({ target: null, updateManyCount: 0 });
    await expectBiz(
      service.resetCreatorPassword(9, { password: 'GoodPass123' }, 1),
      EC.ADMIN_NOT_FOUND,
    );
  });

  it('并发删除时 Prisma 抛 P2025 → 20303，不是 500', async () => {
    const { service } = makeService({
      target: row({ id: 9 }),
      updateManyError: P2025,
    });
    await expectBiz(
      service.resetCreatorPassword(9, { password: 'GoodPass123' }, 1),
      EC.ADMIN_NOT_FOUND,
    );
  });

  it('状态相同时是空操作（幂等），不写库', async () => {
    const { service, update } = makeService({
      target: row({ id: 9, status: 'DISABLED' }),
    });
    await expect(service.updateCreatorStatus(9, { status: 'DISABLED' }, 1)).resolves.toEqual({
      ok: true,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('两个字段都没传时是空操作', async () => {
    const { service, update } = makeService({ target: row({ id: 9 }) });
    await service.updateCreator(9, {}, 1);
    expect(update).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ 并发删除（TOCTOU）：`loadTarget` 与写之间目标被删掉时，
   *    Prisma 抛 `P2025`。不映射的话会变成 `500 / 90002` ——
   *    写操作确实失败了，但给客户端的错误码是错的。
   */
  it('写入时目标已被并发删除（P2025）→ 20303，不是 500', async () => {
    const { service, update } = makeService({ target: row({ id: 9 }) });
    update.mockRejectedValue(P2025);

    await expectBiz(service.updateCreator(9, { nickname: 'x' }, 1), EC.ADMIN_NOT_FOUND);
  });

  it('切换状态时并发删除（P2025）→ 20303', async () => {
    const { service, update } = makeService({ target: row({ id: 9 }) });
    update.mockRejectedValue(P2025);

    await expectBiz(
      service.updateCreatorStatus(9, { status: 'DISABLED' }, 1),
      EC.ADMIN_NOT_FOUND,
    );
  });
});
