import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';

import { MAX_FEED_SEED } from '../feed-shuffle.js';
import { FeedQueryDto } from './feed.dto.js';

/**
 * `seed` 入参的夹取口径（`c04-feed.md` §5.10）。
 *
 * 沿用本仓库对分页入参的惯例 —— **夹取而不是报错**（`pagination.dto.ts` 的 `clampInt`）：
 * 一个笔误不该让整个信息流打不开。因此这里断言的是「夹到哪」而不是「抛不抛」。
 */
function seedOf(plain: Record<string, unknown>): number | undefined {
  return plainToInstance(FeedQueryDto, plain).seed;
}

describe('FeedQueryDto.seed —— 夹取而不是报错', () => {
  it('缺省 / 空串 → undefined（= 不打散，兼容锚点）', () => {
    expect(seedOf({ limit: 20 })).toBeUndefined();
    expect(seedOf({ limit: 20, seed: '' })).toBeUndefined();
    expect(seedOf({ limit: 20, seed: null })).toBeUndefined();
  });

  it('合法 uint32 原样保留（query 参数本质是字符串）', () => {
    expect(seedOf({ seed: 0 })).toBe(0);
    expect(seedOf({ seed: 123456789 })).toBe(123456789);
    expect(seedOf({ seed: String(MAX_FEED_SEED) })).toBe(MAX_FEED_SEED);
  });

  it('越界 / 非法 → 夹到 [0, uint32]，不抛参数错误', () => {
    expect(seedOf({ seed: '-5' })).toBe(0);
    expect(seedOf({ seed: String(MAX_FEED_SEED + 1) })).toBe(MAX_FEED_SEED);
    expect(seedOf({ seed: 'abc' })).toBe(0);
    expect(seedOf({ seed: '1.9' })).toBe(1);
  });
});
