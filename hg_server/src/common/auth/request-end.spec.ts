import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  ADMIN_PATH_PREFIX,
  isAdminRequest,
  isHttpContext,
  parseAuthHeader,
} from './request-end.js';

/**
 * 造一个最小的 `ExecutionContext`。
 *
 * `type` 决定 `getType()`，`url` 会被塞进 `originalUrl`。
 * 两个守卫靠这两个值分发，所以这里必须能独立控制。
 */
function ctx(
  url: string | undefined,
  type: string = 'http',
  path?: string,
): ExecutionContext {
  const request = { originalUrl: url, url, path };
  return {
    getType: () => type,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/**
 * 这组断言守的是一条**实测复现过的越权路径**：
 *
 * Express 5 的路由默认大小写不敏感，`/api/Admin/auth/logout` 会正常
 * 命中后台控制器；而早期的 `isAdminRequest` 是大小写敏感的
 * `startsWith('/api/admin/')`，于是该请求被判为「非 B 端」，
 * `AdminAuthGuard` 放行、落到 `UserAuthGuard` 用 **C 端密钥**验签 ——
 * 任意注册用户的 token 就能打后台接口。
 *
 * 所以这里把大小写、编码、查询串等各种写法全部钉死。
 */
describe('isAdminRequest 端判定', () => {
  it('识别标准 B 端路径', () => {
    expect(isAdminRequest(ctx('/api/admin/auth/me'))).toBe(true);
    expect(isAdminRequest(ctx('/api/admin'))).toBe(true);
    expect(isAdminRequest(ctx('/api/admin/'))).toBe(true);
  });

  it('识别 C 端与无关路径为「非 B 端」', () => {
    expect(isAdminRequest(ctx('/api/user/auth/login'))).toBe(false);
    expect(isAdminRequest(ctx('/api/user'))).toBe(false);
    expect(isAdminRequest(ctx('/'))).toBe(false);
    expect(isAdminRequest(ctx('/api'))).toBe(false);
  });

  it('大小写任意组合都算 B 端 —— 越权修复的核心断言', () => {
    for (const url of [
      '/api/Admin/auth/me',
      '/API/ADMIN/auth/me',
      '/Api/Admin/Auth/Me',
      '/api/aDmIn/auth/me',
    ]) {
      expect(isAdminRequest(ctx(url)), `${url} 应判为 B 端`).toBe(true);
    }
  });

  it('前缀相似但不是 B 端的路径不能误判', () => {
    // 这些若判成 B 端，会走 B 端密钥验签 —— 攻击者可用 C 端 token 试探
    for (const url of [
      '/api/administrator/x',
      '/api/adminx',
      '/api/admin-panel',
      '/xapi/admin/y',
      '/api/user/admin/y',
    ]) {
      expect(isAdminRequest(ctx(url)), `${url} 不应判为 B 端`).toBe(false);
    }
  });

  it('带查询串时只看路径部分', () => {
    expect(isAdminRequest(ctx('/api/admin/audit?page=1&q=admin'))).toBe(true);
    // 查询串里出现 admin 不能让 C 端路径变成 B 端
    expect(isAdminRequest(ctx('/api/user/search?next=/api/admin/x'))).toBe(false);
    expect(isAdminRequest(ctx('/api/user/search?x=1#/api/admin'))).toBe(false);
  });

  it('非 HTTP 上下文一律不是 B 端', () => {
    expect(isAdminRequest(ctx('/api/admin/auth/me', 'rpc'))).toBe(false);
    expect(isAdminRequest(ctx('/api/admin/auth/me', 'ws'))).toBe(false);
    expect(isHttpContext(ctx('/api/admin', 'rpc'))).toBe(false);
    expect(isHttpContext(ctx('/anything'))).toBe(true);
  });

  it('url 缺失时按非 B 端处理，不抛异常', () => {
    expect(isAdminRequest(ctx(undefined))).toBe(false);
  });

  it('ADMIN_PATH_PREFIX 与全局前缀一致', () => {
    expect(ADMIN_PATH_PREFIX).toBe('/api/admin');
  });
});

/**
 * 解析结果必须能区分「没带头」和「头格式错」。
 *
 * 契约（`docs/s00-common.md` 3.2）：前者按匿名放行，后者**必须 20003 拒绝**。
 * 两者混为一谈时，用户的 token 一旦损坏就会被静默当成匿名，
 * 表现为「界面显示已登录、内容全是锁」。
 */
describe('parseAuthHeader', () => {
  it('缺失或空串 → absent', () => {
    expect(parseAuthHeader(undefined)).toEqual({ kind: 'absent' });
    expect(parseAuthHeader('')).toEqual({ kind: 'absent' });
  });

  it('正确的 Bearer → bearer', () => {
    expect(parseAuthHeader('Bearer abc.def.ghi')).toEqual({
      kind: 'bearer',
      token: 'abc.def.ghi',
    });
    // scheme 大小写不敏感是 RFC 7235 的要求
    expect(parseAuthHeader('bearer abc')).toEqual({
      kind: 'bearer',
      token: 'abc',
    });
    expect(parseAuthHeader('BEARER abc')).toEqual({
      kind: 'bearer',
      token: 'abc',
    });
  });

  it('格式错误 → malformed（调用方必须拒绝，不能降级匿名）', () => {
    for (const header of [
      'abc.def.ghi', // 没有 scheme
      'Basic abc', // 换了 scheme
      'Bearer', // 只有 scheme
      'Bearer ', // scheme + 空 token
      'Bearer a b', // 多了一段
      'Token abc',
      '  Bearer abc', // 前导空格
    ]) {
      expect(parseAuthHeader(header), `'${header}' 应为 malformed`).toEqual({
        kind: 'malformed',
      });
    }
  });
});



/**
 * ⚠️ **守卫必须用路由器实际匹配的那个 pathname 做端判定。**
 *
 * Express 用 `parseUrl(req).pathname` 匹配路由，而 `originalUrl` 从不被改写。
 * 请求行可以写成 absolute-form（RFC 7230 §5.3.2）：
 *
 * ```
 * POST http://example.com/api/admin/auth/logout HTTP/1.1
 * ```
 *
 * 此时 `req.url`/`originalUrl` 带着 scheme 和 host，但路由器取出的 pathname
 * 是 `/api/admin/auth/logout`，**会正常命中后台控制器**。早期实现拿
 * `originalUrl` 判定，于是认为「不是 B 端」→ 放行 → 落到 C 端密钥验签
 * → 任意注册用户的 token 通过。
 *
 * 这条路径是**实测复现过的**：`--request-target 'http://example.com/api/admin/auth/logout'`
 * + 普通用户 token 返回 `{"code":0}`。
 */
describe('isAdminRequest 与 Express 路由判定对齐', () => {
  it('absolute-form 请求目标仍判为 B 端', () => {
    for (const [raw, path] of [
      ['http://example.com/api/admin/auth/logout', '/api/admin/auth/logout'],
      ['https://evil.test/API/ADMIN/auth/me', '/API/ADMIN/auth/me'],
      ['http://example.com:8080/api/admin/x', '/api/admin/x'],
    ]) {
      expect(isAdminRequest(ctx(raw, 'http', path)), raw).toBe(true);
    }
  })

  it('absolute-form 指向 C 端接口时仍判为非 B 端', () => {
    expect(
      isAdminRequest(ctx('http://example.com/api/user/auth/login', 'http', '/api/user/auth/login')),
    ).toBe(false);
  })

  it('拿不到 req.path 时，兜底逻辑手动剥掉 scheme://host', () => {
    // 模拟非 Express 或 path 未定义的环境
    expect(isAdminRequest(ctx('http://example.com/api/admin/x'))).toBe(true);
    expect(isAdminRequest(ctx('http://example.com/api/user/x'))).toBe(false);
  });

  it('兜底逻辑对「看起来像 scheme」的普通路径不误伤', () => {
    // `//api/admin/x` 是 protocol-relative，Express 不认它，守卫也必须判非 B 端
    expect(isAdminRequest(ctx('//example.com/api/admin/x'))).toBe(false);
    expect(isAdminRequest(ctx('/api/admin/x'))).toBe(true);
  });

  it('req.path 优先于 originalUrl（两者不一致时以路由器为准）', () => {
    // originalUrl 看着像 B 端，但路由器实际匹配的是 C 端路径
    expect(isAdminRequest(ctx('/api/admin/x', 'http', '/api/user/x'))).toBe(false);
  });
});
