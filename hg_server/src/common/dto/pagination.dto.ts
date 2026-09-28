import { Transform } from 'class-transformer';
import { IsInt, IsOptional, IsString } from 'class-validator';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/** 夹到 [min, max]；非数字则返回 fallback */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(String(value), 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/**
 * 页码分页入参基类（列表型：后台表格、收藏列表）。
 *
 * ⚠️ **两个参数都是「夹取」而不是「报错」** ——
 * 客户端传 `pageSize=999` 按 100 处理、`page=0` 按 1 处理，
 * 不返回参数错误。对客户端更宽容，也避免一个笔误让整个列表打不开。
 *
 * 一开始 `page` 用的是 `@Min(1)` 校验、`pageSize` 用夹取，
 * 两个同性质的参数行为不一致 —— 已统一。
 */
export class PageQueryDto {
  @IsOptional()
  @Transform(({ value }) =>
    clampInt(value, 1, Number.MAX_SAFE_INTEGER, 1),
  )
  @IsInt()
  page: number = 1;

  @IsOptional()
  @Transform(({ value }) =>
    clampInt(value, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE),
  )
  @IsInt()
  pageSize: number = DEFAULT_PAGE_SIZE;

  get skip(): number {
    return (this.page - 1) * this.pageSize;
  }

  get take(): number {
    return this.pageSize;
  }
}

/**
 * 游标分页入参基类（信息流型：推荐流、观看历史、评论列表）。
 *
 * 游标是**不透明**的 base64 串，客户端不得构造。
 * 解析由各模块自己做（游标的内部结构因模块而异）。
 */
export class CursorQueryDto {
  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Transform(({ value }) => clampInt(value, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE))
  @IsInt()
  limit: number = DEFAULT_PAGE_SIZE;
}

export interface PageResult<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CursorResult<T> {
  list: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** 组装页码分页响应 */
export function pageResult<T>(
  list: T[],
  total: number,
  query: PageQueryDto,
): PageResult<T> {
  return { list, total, page: query.page, pageSize: query.pageSize };
}

/** 组装游标分页响应 */
export function cursorResult<T>(
  list: T[],
  nextCursor: string | null,
): CursorResult<T> {
  return { list, nextCursor, hasMore: nextCursor !== null };
}

/** 游标编解码。各模块把内部结构 JSON 化后交给它，保证对客户端不透明 */
export function encodeCursor(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursor(
  cursor: string,
): Record<string, unknown> | null {
  try {
    const json = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}
