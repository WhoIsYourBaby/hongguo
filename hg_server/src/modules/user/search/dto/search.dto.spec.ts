import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { MAX_PAGE_SIZE } from '../../../../common/dto/pagination.dto.js';
import { SearchQueryDto } from './search.dto.js';

/**
 * `GET /search` 的入参契约。
 *
 * ⚠️ 这里**故意不测「超长关键词报错」** —— 超长/空词/纯符号的判定归
 *    `SearchService.normalizeKeyword()`（服务端处理），不是参数校验失败：
 *    DTO 里加了 `@MaxLength` 就会把它们拦成通用的 `10001`，
 *    而 App 的搜索页按 `code` 分支处理，没有 `10001` 的分支（见 `search.dto.ts` 注释）。
 */

function asDto(raw: Record<string, unknown>): SearchQueryDto {
  return plainToInstance(SearchQueryDto, raw, { enableImplicitConversion: true });
}

async function errorsOf(raw: Record<string, unknown>): Promise<string[]> {
  const errors = await validate(asDto(raw));
  return errors.map((e) => e.property);
}

describe('SearchQueryDto', () => {
  it('`q` 必传：缺失 → 校验失败（10001 / HTTP 400）', async () => {
    await expect(errorsOf({})).resolves.toContain('q');
  });

  it('空串 `q=` **不是**校验失败（归 Service 归一化处理）', async () => {
    await expect(errorsOf({ q: '' })).resolves.toEqual([]);
  });

  it('超长 `q` **不是**校验失败（归 Service 截断处理）', async () => {
    await expect(errorsOf({ q: 'a'.repeat(200) })).resolves.toEqual([]);
  });

  it('正常关键词通过，并继承分页夹取语义', () => {
    const dto = asDto({ q: '少年', page: '2', pageSize: '10' });
    expect(dto.q).toBe('少年');
    expect(dto.page).toBe(2);
    expect(dto.pageSize).toBe(10);
    expect(dto.skip).toBe(10);
    expect(dto.take).toBe(10);
  });

  it('分页默认值 / 上限与全局一致', () => {
    const dto = asDto({ q: '少年' });
    expect(dto.page).toBe(1);
    expect(dto.pageSize).toBe(20);
    expect(asDto({ q: 'x', pageSize: '9999' }).pageSize).toBe(MAX_PAGE_SIZE);
    expect(asDto({ q: 'x', page: '0' }).page).toBe(1);
  });
});
