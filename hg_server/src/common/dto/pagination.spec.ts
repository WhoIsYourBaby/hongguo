import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';

import {
  CursorQueryDto,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  PageQueryDto,
  cursorResult,
  decodeCursor,
  encodeCursor,
  pageResult,
} from './pagination.dto.js';

/** 模拟 ValidationPipe 的 transform：把 query 的字符串转成 DTO */
function asPage(raw: Record<string, unknown>): PageQueryDto {
  return plainToInstance(PageQueryDto, raw, {
    enableImplicitConversion: true,
  });
}

describe('PageQueryDto', () => {
  it('缺省时用默认值', () => {
    const q = asPage({});
    expect(q.page).toBe(1);
    expect(q.pageSize).toBe(DEFAULT_PAGE_SIZE);
  });

  it('超出上限是**截断**而不是报错', () => {
    const q = asPage({ pageSize: '9999' });
    expect(q.pageSize).toBe(MAX_PAGE_SIZE);
  });

  it('非数字回落默认值', () => {
    const q = asPage({ pageSize: 'abc', page: 'xyz' });
    expect(q.pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(q.page).toBe(1);
  });

  it('小于 1 被夹到 1', () => {
    expect(asPage({ page: '0' }).page).toBe(1);
    expect(asPage({ page: '-5' }).page).toBe(1);
    expect(asPage({ pageSize: '0' }).pageSize).toBe(1);
  });

  it('skip / take 正确', () => {
    const q = asPage({ page: '3', pageSize: '20' });
    expect(q.skip).toBe(40);
    expect(q.take).toBe(20);
  });

  it('字符串数字被正确转型（ValidationPipe 开了 transform）', () => {
    const q = asPage({ page: '2', pageSize: '15' });
    expect(q.page).toBe(2);
    expect(q.pageSize).toBe(15);
  });
});

describe('CursorQueryDto', () => {
  it('缺省 limit', () => {
    const q = plainToInstance(CursorQueryDto, {});
    expect(q.limit).toBe(DEFAULT_PAGE_SIZE);
    expect(q.cursor).toBeUndefined();
  });

  it('limit 同样截断', () => {
    expect(plainToInstance(CursorQueryDto, { limit: '5000' }).limit).toBe(
      MAX_PAGE_SIZE,
    );
  });
});

describe('游标编解码', () => {
  it('往返一致', () => {
    const payload = { id: 40, ts: 1696000000 };
    const encoded = encodeCursor(payload);
    expect(decodeCursor(encoded)).toEqual(payload);
  });

  it('编码结果对客户端不透明（不是明文 JSON）', () => {
    const encoded = encodeCursor({ id: 1 });
    expect(encoded).not.toContain('{');
    expect(encoded).not.toContain('id');
  });

  it('非法游标返回 null，不抛异常', () => {
    expect(decodeCursor('!!!not-base64!!!')).toBeNull();
    expect(decodeCursor('')).toBeNull();
  });

  it('合法 base64 但不是 JSON 对象 → null', () => {
    expect(decodeCursor(Buffer.from('123').toString('base64url'))).toBeNull();
    expect(decodeCursor(Buffer.from('[1,2]').toString('base64url'))).toBeNull();
    expect(decodeCursor(Buffer.from('"str"').toString('base64url'))).toBeNull();
  });
});

describe('响应组装', () => {
  it('pageResult 回显入参', () => {
    const q = asPage({ page: '2', pageSize: '10' });
    expect(pageResult([1, 2], 100, q)).toEqual({
      list: [1, 2],
      total: 100,
      page: 2,
      pageSize: 10,
    });
  });

  it('cursorResult 的 hasMore 由游标唯一决定', () => {
    expect(cursorResult([1], 'abc')).toEqual({
      list: [1],
      nextCursor: 'abc',
      hasMore: true,
    });
    expect(cursorResult([1], null)).toEqual({
      list: [1],
      nextCursor: null,
      hasMore: false,
    });
  });
});
