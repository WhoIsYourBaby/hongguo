import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { ListUsersDto } from '../../modules/admin/user/dto/admin-user.dto.js';
import { parseOptionalBoolean } from './query-transforms.js';

/**
 * `parseOptionalBoolean` / `OptionalBooleanQuery` 的语义。
 *
 * ## ⚠️ 这个文件为什么必须存在
 *
 * 查询参数上的布尔值是**全项目第一个**（`b05` 的 `?isVip=`）。它踩的坑
 * 不报错、不抛异常、typecheck 也过 —— 但会让**筛选条件整个反过来**：
 *
 * 全局管道开了 `enableImplicitConversion` + `tsconfig` 的
 * `emitDecoratorMetadata: true`，class-transformer 对 Boolean 走的是
 * `Boolean(value)`。字符串 `'false'` 是非空字符串，于是：
 *
 * | 传入 | 天真写法（只 `@IsBoolean()`）得到 | 后果 |
 * |---|---|---|
 * | `?isVip=false` | `true` | **筛「非会员」返回的却是会员** |
 * | `?isVip=0` | `true` | 同上 |
 * | `?isVip=`（前端清空筛选项的常态） | `false` | 悄悄筛成「非会员」 |
 * | `?isVip=abc` | `true` | 垃圾输入静默变成「只看会员」 |
 *
 * ## ⚠️⚠️ 这里测不到「隐式转换」那一段（必须知道）
 *
 * vitest 用 **esbuild** 转译，**不产出 `design:type` 元数据** ——
 * 隐式转换分支根本不触发，字符串会原样到达 `@Transform`。
 * 也就是说：**把 `OptionalBooleanQuery` 退回成裸 `@Transform`，
 * 本文件依然全绿**，而生产（`nest build` 走 tsc，元数据齐全）会反过来。
 *
 * 所以这个坑的验证方式只能是编译后运行（本仓库单测做不到）：
 *
 * ```bash
 * npx tsc <probe>.ts --emitDecoratorMetadata --experimentalDecorators \
 *   --target ES2023 --module commonjs && node <probe>.js
 * ```
 *
 * 实测矩阵（tsc 产物）：
 * `'false'→false`、`'0'→false`、`''→undefined`、`'true'→true`、
 * `'1'→true`、`'abc'→'abc'(被 @IsBoolean 拒)`。
 *
 * 结论：**纯函数这段由本文件守；元数据那段由 `OptionalBooleanQuery`
 * 把两个装饰器绑死来守**（调用方没有「只加一半」的机会）。
 */
describe('parseOptionalBoolean', () => {
  it('⚠️ `"false"` / `"0"` → `false`（这两条就是那个 fail-open 事故）', () => {
    expect(parseOptionalBoolean('false')).toBe(false);
    expect(parseOptionalBoolean('0')).toBe(false);
  });

  it('`"true"` / `"1"` → `true`', () => {
    expect(parseOptionalBoolean('true')).toBe(true);
    expect(parseOptionalBoolean('1')).toBe(true);
  });

  it('大小写与空白都容错', () => {
    expect(parseOptionalBoolean('FALSE')).toBe(false);
    expect(parseOptionalBoolean('  True  ')).toBe(true);
  });

  it('空串 / 纯空白 → `undefined`（= 未选择，绝不是 `false`）', () => {
    // ⚠️ 前端清空 `el-select` 时发的就是空串。当成 `false` 会静默筛成
    //    「只看非会员」——用户看到的是一份被悄悄过滤过的列表。
    expect(parseOptionalBoolean('')).toBeUndefined();
    expect(parseOptionalBoolean('   ')).toBeUndefined();
  });

  it('`undefined` / `null` → `undefined`', () => {
    expect(parseOptionalBoolean(undefined)).toBeUndefined();
    expect(parseOptionalBoolean(null)).toBeUndefined();
  });

  it('真布尔原样通过（内部调用/JSON body 直接给布尔）', () => {
    expect(parseOptionalBoolean(true)).toBe(true);
    expect(parseOptionalBoolean(false)).toBe(false);
  });

  it('⚠️ 非法值**原样返回**，交给 `@IsBoolean()` 报字段级错误（不猜、不兜底成 true）', () => {
    expect(parseOptionalBoolean('abc')).toBe('abc');
    expect(parseOptionalBoolean('yes')).toBe('yes');
    expect(parseOptionalBoolean(2)).toBe(2);
  });
});

/** 跑一遍真实的 transform + validate（与 `ValidationPipe` 同路径） */
async function probe(body: Record<string, unknown>) {
  const instance = plainToInstance(ListUsersDto, body, {
    enableImplicitConversion: true,
  });
  const errors = await validate(instance, { whitelist: true });
  return { instance, errorFields: errors.map((e) => e.property) };
}

describe('ListUsersDto.isVip（经真实 DTO）', () => {
  it('`isVip=false` → `false`（**不是** `true`）', async () => {
    const { instance, errorFields } = await probe({ isVip: 'false' });
    expect(instance.isVip).toBe(false);
    expect(errorFields).toEqual([]);
  });

  it('`isVip=true` → `true`', async () => {
    expect((await probe({ isVip: 'true' })).instance.isVip).toBe(true);
  });

  it('`isVip=`（清空筛选项）→ `undefined`，且不报错', async () => {
    const { instance, errorFields } = await probe({ isVip: '' });
    expect(instance.isVip).toBeUndefined();
    expect(errorFields).toEqual([]);
  });

  it('不传 → `undefined`', async () => {
    expect((await probe({})).instance.isVip).toBeUndefined();
  });

  it('⚠️ 非法值被拒（`10001` 的字段级明细里会有 `isVip`）', async () => {
    expect((await probe({ isVip: 'abc' })).errorFields).toContain('isVip');
  });
});

describe('ListUsersDto 的其它字段', () => {
  it('`keyword=` 空串 → `undefined`（`BlankToUndefined`）', async () => {
    const { instance, errorFields } = await probe({ keyword: '' });
    expect(instance.keyword).toBeUndefined();
    expect(errorFields).toEqual([]);
  });

  it('`status=` 空串 → `undefined`，不报 `10001`', async () => {
    const { instance } = await probe({ status: '' });
    expect(instance.status).toBeUndefined();
  });

  it('`status=DISABLED` 正常解析', async () => {
    expect((await probe({ status: 'DISABLED' })).instance.status).toBe('DISABLED');
  });

  it('非法 `status` 被拒', async () => {
    expect((await probe({ status: 'BANNED' })).errorFields).toContain('status');
  });

  it('分页字段是 `page` / `pageSize`（不是 `currentPage`）', async () => {
    const { instance } = await probe({ page: '2', pageSize: '50' });
    expect(instance.page).toBe(2);
    expect(instance.pageSize).toBe(50);
    expect(instance.skip).toBe(50);
    expect(instance.take).toBe(50);
  });
});
