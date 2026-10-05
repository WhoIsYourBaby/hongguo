import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';

import {
  DRAMA_SORTS,
  ListDramasDto,
  RANKING_TYPES,
  RankingQueryDto,
} from './content.dto.js';

/**
 * 入参契约（`docs/c03-content.md` §2.1 / §2.2）。
 *
 * 这里测的是**枚举取值与夹取语义**——`sort` 非法要 `10001`（HTTP 400），
 * 而 `limit` 越界只是夹取。两个参数的宽容度**故意不同**，别写反。
 */

/** 模拟 ValidationPipe：query 的字符串 → DTO，再跑校验 */
function asDto<T extends object>(cls: new () => T, raw: Record<string, unknown>) {
  return plainToInstance(cls, raw, { enableImplicitConversion: true });
}

async function errorsOf<T extends object>(
  cls: new () => T,
  raw: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(asDto(cls, raw));
  return errors.map((e) => e.property);
}

describe('ListDramasDto', () => {
  it('不传 sort → 默认 default', () => {
    expect(asDto(ListDramasDto, {}).sort).toBe('default');
  });

  it('三个合法取值都通过', async () => {
    for (const sort of DRAMA_SORTS) {
      await expect(errorsOf(ListDramasDto, { sort })).resolves.toEqual([]);
    }
  });

  it('⚠️ 非法 sort → 校验失败（10001 / HTTP 400），不是静默回落 default', async () => {
    await expect(errorsOf(ListDramasDto, { sort: 'xxx' })).resolves.toContain(
      'sort',
    );
  });

  it('⚠️ `rising` / `finished` **不是**列表的合法 sort（它们是榜单维度）', async () => {
    await expect(errorsOf(ListDramasDto, { sort: 'rising' })).resolves.toContain(
      'sort',
    );
    await expect(
      errorsOf(ListDramasDto, { sort: 'finished' }),
    ).resolves.toContain('sort');
  });

  it('categoryId / tagId 可省略（= 不筛选）', async () => {
    const dto = asDto(ListDramasDto, {});
    expect(dto.categoryId).toBeUndefined();
    expect(dto.tagId).toBeUndefined();
    await expect(errorsOf(ListDramasDto, {})).resolves.toEqual([]);
  });

  it('数字字符串被转型为 number', () => {
    const dto = asDto(ListDramasDto, { categoryId: '3', tagId: '7' });
    expect(dto.categoryId).toBe(3);
    expect(dto.tagId).toBe(7);
  });

  it('非数字 / 0 / 负数被拦（不静默当成「全部」）', async () => {
    await expect(errorsOf(ListDramasDto, { categoryId: 'abc' })).resolves.toContain(
      'categoryId',
    );
    await expect(errorsOf(ListDramasDto, { categoryId: '0' })).resolves.toContain(
      'categoryId',
    );
    await expect(errorsOf(ListDramasDto, { tagId: '-1' })).resolves.toContain(
      'tagId',
    );
  });

  it('分页继承了 PageQueryDto 的夹取语义', () => {
    const dto = asDto(ListDramasDto, { page: '0', pageSize: '9999' });
    expect(dto.page).toBe(1);
    expect(dto.pageSize).toBe(100);
    expect(dto.skip).toBe(0);
  });
});

describe('RankingQueryDto', () => {
  it('四个 type 取值都通过', async () => {
    expect(RANKING_TYPES).toEqual(['hot', 'rising', 'newest', 'finished']);
    for (const type of RANKING_TYPES) {
      await expect(errorsOf(RankingQueryDto, { type })).resolves.toEqual([]);
    }
  });

  it('⚠️ type 必填：缺失 → 校验失败（10001 / HTTP 400）', async () => {
    await expect(errorsOf(RankingQueryDto, {})).resolves.toContain('type');
  });

  it('⚠️ type 非法 → 校验失败', async () => {
    await expect(
      errorsOf(RankingQueryDto, { type: 'new' }),
    ).resolves.toContain('type');
    await expect(
      errorsOf(RankingQueryDto, { type: 'HOT' }),
    ).resolves.toContain('type');
  });

  it('limit 默认 20', () => {
    expect(asDto(RankingQueryDto, { type: 'hot' }).limit).toBe(20);
  });

  it('limit 越界是**夹取**不是报错：上限 100 / 下限 1', () => {
    expect(asDto(RankingQueryDto, { type: 'hot', limit: '999' }).limit).toBe(100);
    expect(asDto(RankingQueryDto, { type: 'hot', limit: '0' }).limit).toBe(1);
    expect(asDto(RankingQueryDto, { type: 'hot', limit: '-5' }).limit).toBe(1);
  });

  it('limit 非数字回落默认值（不报错）', async () => {
    expect(asDto(RankingQueryDto, { type: 'hot', limit: 'abc' }).limit).toBe(20);
    await expect(
      errorsOf(RankingQueryDto, { type: 'hot', limit: 'abc' }),
    ).resolves.toEqual([]);
  });
});
