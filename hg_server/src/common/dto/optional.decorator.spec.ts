import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { IsOptional, IsString } from 'class-validator';

import { IsOptionalButNotNull } from './optional.decorator.js';
import {
  CreateDramaDto,
  UpdateDramaDto,
} from '../../modules/admin/content/dto/content.dto.js';
import {
  CreateCategoryDto,
  CreateTagDto,
  UpdateCategoryDto,
  UpdateTagDto,
} from '../../modules/admin/content/dto/taxonomy.dto.js';
import {
  CreateBannerDto,
  UpdateBannerDto,
} from '../../modules/admin/content/dto/banner.dto.js';
import {
  CreateAccountDto,
  UpdateAccountDto,
} from '../../modules/admin/account/dto/admin-account.dto.js';

/**
 * `IsOptionalButNotNull` 的语义，以及它在各 DTO 上的**实际应用**。
 *
 * ⚠️ **第二组用例是回归守卫，不是装饰器的自测。**
 *
 * `@IsOptional()` 与 `@IsOptionalButNotNull()` 只差一个词，抄错不会编译失败、
 * 也不会让任何一条既有用例变红 —— 直到线上有人清空表单（客户端把空字段
 * 序列化成 `null`）时，NOT NULL 列收到 `null` → Prisma 抛
 * `PrismaClientValidationError`（**它没有 `code`**）→ 全局过滤器兜底成
 * `90001` + **HTTP 500**。
 *
 * 所以这里逐个字段钉住：**凡是 `schema.prisma` 里 NOT NULL 的列，
 * 它的 DTO 字段就必须拒绝 `null`**。加到 DTO 里的新字段如果忘了用对装饰器，
 * 补一条到这里即可被发现。
 */

class ProbeDto {
  @IsOptionalButNotNull()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  note?: string;
}

/**
 * 跑一遍真实的 transform + validate（与 `ValidationPipe` 同一条路径）。
 *
 * ⚠️ **必须把实例也返回出去。** `whitelist: true` 会把 DTO 上不存在的属性
 * **整个剥掉**，于是「某字段被改名/删掉」时 `errorsOf(cls, {[field]: null})`
 * 会返回 `[]` —— 在 `nullable`（期望放行）那一侧，`not.toContain(field)`
 * 就成了**恒真**，守卫无声失效。返回实例才能先确认字段真的在。
 */
async function probeOf(
  cls: new () => object,
  body: Record<string, unknown>,
): Promise<{ instance: object; fields: string[] }> {
  const instance = plainToInstance(cls, body);
  const errors = await validate(instance, { whitelist: true });
  return { instance, fields: errors.map((e) => e.property) };
}

/** 只要错误字段列表时的简写 */
async function errorsOf(
  cls: new () => object,
  body: Record<string, unknown>,
): Promise<string[]> {
  return (await probeOf(cls, body)).fields;
}

describe('IsOptionalButNotNull', () => {
  it('不传该字段 → 跳过（部分更新的常态）', async () => {
    expect(await errorsOf(ProbeDto, {})).toEqual([]);
  });

  it('显式传 `undefined` → 跳过', async () => {
    // JSON 里没有 undefined，但内部调用（Service 之间）会有
    expect(await errorsOf(ProbeDto, { name: undefined })).toEqual([]);
  });

  it('⚠️ **显式传 `null` → 报错**（`@IsOptional()` 会放行，这是两者的分界）', async () => {
    expect(await errorsOf(ProbeDto, { name: null })).toEqual(['name']);
  });

  it('传了合法值 → 通过', async () => {
    expect(await errorsOf(ProbeDto, { name: 'x' })).toEqual([]);
  });

  it('空字符串仍会走到 `@IsString`（长度由各 DTO 的 `@Length` 判）', async () => {
    expect(await errorsOf(ProbeDto, { name: '' })).toEqual([]);
  });

  it('对照组：可空字段上的 `@IsOptional()` **放行** `null`', async () => {
    // 可空列的 `null` 是有意义的（清空描述 / 图标 / 跳转），必须放行
    expect(await errorsOf(ProbeDto, { note: null })).toEqual([]);
  });
});

describe('⚠️ 各 DTO 的 NOT NULL 列都拒绝 `null`（回归守卫）', () => {
  /** `[DTO 类, 字段名, 该列在 schema 里是否可空]` */
  const cases: Array<[new () => object, string, boolean]> = [
    // ── b03 批 3：taxonomy ──
    // ⚠️ `Create*` 与 `Update*` 的字段同名，是最容易「只改了一边」的位置，
    //    所以两边都要列全，不能只列 `Update*`
    [CreateCategoryDto, 'name', false],
    [CreateCategoryDto, 'sort', false],
    [CreateCategoryDto, 'status', false],
    [UpdateCategoryDto, 'name', false],
    [UpdateCategoryDto, 'sort', false],
    [UpdateCategoryDto, 'status', false],
    [UpdateCategoryDto, 'icon', true],
    [CreateTagDto, 'name', false],
    [CreateTagDto, 'sort', false],
    [CreateTagDto, 'status', false],
    [UpdateTagDto, 'name', false],
    [UpdateTagDto, 'sort', false],
    [UpdateTagDto, 'status', false],
    // ── b03 批 3：banner ──
    [CreateBannerDto, 'title', false],
    [CreateBannerDto, 'image', false],
    [CreateBannerDto, 'position', false],
    [CreateBannerDto, 'linkType', false],
    [CreateBannerDto, 'sort', false],
    [CreateBannerDto, 'status', false],
    [CreateBannerDto, 'linkValue', true],
    [CreateBannerDto, 'startAt', true],
    [CreateBannerDto, 'endAt', true],
    [UpdateBannerDto, 'title', false],
    [UpdateBannerDto, 'image', false],
    [UpdateBannerDto, 'position', false],
    [UpdateBannerDto, 'linkType', false],
    [UpdateBannerDto, 'sort', false],
    [UpdateBannerDto, 'status', false],
    [UpdateBannerDto, 'linkValue', true],
    [UpdateBannerDto, 'startAt', true],
    [UpdateBannerDto, 'endAt', true],
    // ── b03 既有：drama（`UpdateDramaDto` 的 null 会直接写进 NOT NULL 列）──
    [UpdateDramaDto, 'title', false],
    [UpdateDramaDto, 'cover', false],
    [UpdateDramaDto, 'episodePriceCoin', false],
    [UpdateDramaDto, 'vipDiscount', false],
    [UpdateDramaDto, 'freeEpisodeCount', false],
    [UpdateDramaDto, 'description', true],
    [UpdateDramaDto, 'categoryId', true],
    [CreateDramaDto, 'title', false],
    [CreateDramaDto, 'cover', false],
    [CreateDramaDto, 'description', true],
    [CreateDramaDto, 'categoryId', true],
    [CreateDramaDto, 'episodePriceCoin', false],
    [CreateDramaDto, 'vipDiscount', false],
    [CreateDramaDto, 'freeEpisodeCount', false],
    // ── b02-account ──
    // ⚠️ `CREATE` 的 `nickname` 是必填（无 `@IsOptional`），只有 `Update` 这一处
    //    会漏 —— 全项目扫下来「`dto.X !== undefined ? { X: dto.X }` 且 X 是
    //    NOT NULL 列」的写法也只此一处（`s01-upload` 用 `?? ''`、
    //    `c01-auth` 用 `dto.nickname?.trim() || default`，都已自保）
    [UpdateAccountDto, 'nickname', false],
    [UpdateAccountDto, 'remark', true],
    [CreateAccountDto, 'nickname', false],
    [CreateAccountDto, 'remark', true],
  ];

  it.each(cases)(
    '%s.%s（%s）',
    async (cls, field, nullable) => {
      const { instance, fields } = await probeOf(cls, { [field]: null });

      // ⚠️ **先确认字段真的存在**。`whitelist: true` 会剥掉 DTO 上不存在的
      //    属性，字段一旦被改名/删掉，下面 `nullable` 那一侧的
      //    `not.toContain` 就变成恒真 —— 这条守卫会**无声失效**，
      //    而它守的恰恰是「可空列不能被误改成拒绝 null」。
      expect(
        Object.hasOwn(instance, field),
        `${field} 不在 ${cls.name} 上（被改名或删掉了？）`,
      ).toBe(true);

      if (nullable) {
        // 可空列：`null` 必须放行 —— 它是「清空」的表达方式
        expect(fields, `${field} 是可空列，不该拒绝 null`).not.toContain(field);
      } else {
        expect(fields, `${field} 是 NOT NULL 列，必须拒绝 null`).toContain(field);
      }
    },
  );
});
