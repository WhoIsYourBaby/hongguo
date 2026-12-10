import type { ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** 全局路由前缀，与 `main.ts` 的 `setGlobalPrefix` 保持一致 */
export const GLOBAL_PREFIX = 'api';
/** B 端路径前缀。C 端是「其余全部」 */
export const ADMIN_PATH_PREFIX = `/${GLOBAL_PREFIX}/admin`;

/**
 * 取出**路由器实际匹配用的那个 pathname**。
 *
 * ⚠️ 这是本文件最关键的一行，用错了就是越权（下方 4.1 有两条实测复现记录）。
 *
 * Express 5 的路由匹配的是 `parseUrl(req).pathname`，**不是** `req.originalUrl`。
 * 两者在正常情况下一样，但请求行可以写成 absolute-form（RFC 7230 §5.3.2）：
 *
 * ```
 * POST http://example.com/api/admin/auth/logout HTTP/1.1
 * ```
 *
 * 此时 Node 把 `req.url` 原样设为 `http://example.com/api/admin/auth/logout`。
 * 路由器用 `url.parse()` 取出 pathname `/api/admin/auth/logout` 并**正常命中
 * 后台控制器**；而 `originalUrl` 从未被改写，仍带着 scheme 和 host。
 * 拿 `originalUrl` 做端判定的守卫会认为「这不是 B 端」→ 放行 →
 * 落到 `UserAuthGuard` 用 C 端密钥验签 → C 端 token 通过。
 *
 * 所以这里取 `req.path` —— Express 把它定义为 `parseUrl(req).pathname`，
 * 与路由器**是同一份计算**，守卫和路由器因此不可能再产生分歧。
 * 它同时天然去掉了查询串。
 *
 * 兜底分支只在拿不到 `req.path` 时走（非 Express 上下文），
 * 手动剥掉 `scheme://host` 前缀，语义与 `url.parse` 对齐。
 */
function requestPath(req: Request): string {
  const path = req.path;
  if (typeof path === 'string' && path !== '') return path;

  const raw = req.originalUrl ?? req.url ?? '';
  const noQuery = raw.split('?')[0] ?? '';
  const absolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*(\/.*)?$/.exec(noQuery);
  return absolute ? (absolute[1] ?? '/') : noQuery;
}

/**
 * 请求是否属于 B 端（`/api/admin/*`）。
 *
 * ⚠️ **必须大小写不敏感** —— Express 5 的路由默认大小写不敏感，
 * `GET /api/Admin/auth/me` 会正常命中后台控制器。
 *
 * 早期版本这里做的是大小写敏感的 `startsWith('/api/admin/')`，
 * 导致 `/api/Admin/*` 被判定为「非 B 端」→ `AdminAuthGuard` 直接放行
 * → 落到 `UserAuthGuard` 用 C 端密钥验签 → **任意注册用户的有效 token
 * 都能执行后台接口**。这条路径是实测复现过的，不是理论风险。
 *
 * 修法是在比较前统一转小写。**不要**改成依赖「大小写敏感路由」——
 * 那需要改 Express 配置，且守卫的安全性不该寄托在路由配置上。
 */
export function isAdminRequest(context: ExecutionContext): boolean {
  // 非 HTTP 上下文（定时任务、消息消费等）一律放过 ——
  // 那些场景没有「端」的概念，由各自的守卫/装饰器处理
  if (context.getType<'http' | string>() !== 'http') return false;

  const req = context.switchToHttp().getRequest<Request>();
  const path = requestPath(req).toLowerCase();

  return path === ADMIN_PATH_PREFIX || path.startsWith(`${ADMIN_PATH_PREFIX}/`);
}

/** 请求是否是 HTTP 上下文 */
export function isHttpContext(context: ExecutionContext): boolean {
  return context.getType<'http' | string>() === 'http';
}

export type AuthHeaderResult =
  /** 请求头完全缺失 —— `@OptionalAuth()` 下按匿名放行 */
  | { kind: 'absent' }
  /** 有 Authorization 头但格式非法 —— **一律拒绝，不降级匿名** */
  | { kind: 'malformed' }
  | { kind: 'bearer'; token: string };

/**
 * 严格解析 Authorization 头。
 *
 * 契约（`docs/s00-common.md` 3.2）：
 * - **无** Authorization → 匿名
 * - 有但格式错误 → **20003 拒绝**，不降级为匿名
 *
 * 之所以要严格：用户带着损坏的 token 打开 App 时，若静默按匿名处理，
 * 他会看到「界面显示已登录、内容全是锁」——这正是那段契约要避免的场景。
 */
export function parseAuthHeader(header: string | undefined): AuthHeaderResult {
  if (header === undefined || header === '') return { kind: 'absent' };

  const parts = header.split(' ');
  const scheme = parts[0]?.toLowerCase();
  const token = parts[1];

  if (scheme !== 'bearer' || !token || parts.length !== 2) {
    return { kind: 'malformed' };
  }
  return { kind: 'bearer', token };
}
