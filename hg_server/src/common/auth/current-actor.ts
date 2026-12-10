import type { AdminUser, User } from '../../generated/prisma/client.js';

/**
 * 注入到 `req` 的当前用户 —— **不含 `passwordHash`**。
 *
 * ⚠️ 命名带 `Entity` 后缀是为了与**装饰器** `@CurrentUser()` / `@CurrentAdmin()`
 * 区分开 —— 同名会导致 TypeScript 的声明合并报错（一个导出、一个是 const）。
 *
 * ⚠️ 守卫用 Prisma 的 `omit` 把 `passwordHash` 排除掉，**类型系统也同步排除**。
 *
 * 早期版本守卫查的是完整实体，安全性完全依赖「每个控制器记得手写 VO 挑字段」
 * 这个口头约定 —— 而 `@CurrentUser()` 的返回类型是全字段实体，**类型系统
 * 反而在鼓励偷懒**。后续 16 个模块里只要有一个直接 `return req.currentUser`，
 * 密码哈希就外泄了。
 *
 * 需要校验密码的场景（如 `b01` 的改密）**自己去查一次**，
 * 不要图省事把它塞回来。
 */
export type CurrentUserEntity = Omit<User, 'passwordHash'>;
export type CurrentAdminEntity = Omit<AdminUser, 'passwordHash'>;
