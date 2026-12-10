import { describe, expect, it } from 'vitest';

import { APP_ENVS, allowsDevFallback, isProduction, readAppEnv } from './env.js';

/**
 * `NODE_ENV` 是**安全开关**，不只是环境标签。
 *
 * 它后面挂着一处降级：`JwtKeyService` 在缺失密钥时用固定字符串兜底签 token。
 *
 * 早期实现是「读不到就当 development」，于是生产上漏配 `NODE_ENV`
 * 会让这处降级**静默生效** —— 任何人都能伪造一个超管 token。
 * 所以这里的第一条断言就是：**读不到必须抛，绝不能有默认值**。
 */
describe('readAppEnv', () => {
  it('缺失或空串 → 抛错（不允许默认值）', () => {
    expect(() => readAppEnv({})).toThrow(/NODE_ENV/);
    expect(() => readAppEnv({ NODE_ENV: '' })).toThrow(/NODE_ENV/);
    expect(() => readAppEnv({ NODE_ENV: '   ' })).toThrow(/NODE_ENV/);
  });

  it('取值非法 → 抛错', () => {
    for (const value of ['prod', 'dev', 'DEVELOPMENT', 'production ', 'nope']) {
      expect(() => readAppEnv({ NODE_ENV: value }), value).toThrow(/NODE_ENV/);
    }
  });

  it('四个合法值都能读出', () => {
    for (const env of APP_ENVS) {
      expect(readAppEnv({ NODE_ENV: env })).toBe(env);
    }
  });

  it('只有 development 允许降级兜底', () => {
    expect(allowsDevFallback('development')).toBe(true);
    for (const env of ['test', 'staging', 'production'] as const) {
      expect(allowsDevFallback(env), env).toBe(false);
    }
  });

  it('只有 production 算生产', () => {
    expect(isProduction('production')).toBe(true);
    for (const env of ['development', 'test', 'staging'] as const) {
      expect(isProduction(env), env).toBe(false);
    }
  });
});
