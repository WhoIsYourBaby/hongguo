# b01 · AdminAuthModule（toB 认证）

> 前缀 `/api/admin/auth` · 目录 `src/modules/admin/auth/`

## 一、职责边界

**做**：后台登录、查询当前登录账号及其权限、修改自己的密码。

**不做**：
- ❌ 后台账号的创建/禁用（属于 `b02-account`，仅超管）
- ❌ 任何 C 端账号相关逻辑（两套表完全隔离）
- ❌ 前端菜单/路由配置（由 `b08-system` 按角色下发）

## 二、接口清单

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/api/admin/auth/login` | `@Public()` | 后台登录 |
| POST | `/api/admin/auth/logout` | 需登录 | 登出 |
| GET | `/api/admin/auth/me` | 需登录 | 当前账号 + 权限 |
| PUT | `/api/admin/auth/password` | 需登录 | 修改自己的密码 |

### 请求 / 响应

```jsonc
// POST /login
{ "username": "admin", "password": "admin123456" }
// → { "code": 0, "data": {
//     "token": "...",
//     "admin": { "id": 1, "username": "admin", "nickname": "超级管理员", "role": "SUPER_ADMIN" } } }

// GET /me
// → { "code": 0, "data": {
//     "id": 1, "username": "admin", "nickname": "超级管理员",
//     "role": "SUPER_ADMIN",
//     "permissions": ["audit:review", "content:write", "account:create", ...],
//     "menus": [ { "path": "/drama", "name": "短剧管理", "children": [...] } ] } }
```

`menus` 直接喂给 `vue-pure-admin` 的动态路由，避免前端再写一份权限判断。

### 权限矩阵（单一事实来源）

```ts
// common/constants/permissions.ts
const ROLE_PERMISSIONS: Record<AdminRole, string[]> = {
  SUPER_ADMIN: ['*'],                       // 通配，代码里显式展开

  // ⚠️ ADMIN 有审核权，所以绝不能有任何内容写权限 —— 否则「自己传自己审」
  ADMIN: [
    'audit:review',        // 审核剧/集
    'content:read',        // 内容**只读**
    'interaction:manage',  // 评论与举报处置
    'order:read',          // 订单**只读**
    'stats:review',        // 审核维度看板
  ],

  CREATOR: [
    'drama:write:own',     // 建剧 / 改剧（仅自己的）
    'episode:write:own',   // 加集 / 传片（仅自己的）
    'drama:submit',        // 提交 / 撤回审核
    'stats:own',           // 仅自己作品的数据
  ],
};
```

**`ADMIN` 没有 `content:offline`** —— 上架/下架是**超管专属**。
（早期草稿误给过 ADMIN 这个权限，与总览权限矩阵冲突，已修正。）

**各模块接口的 `@RequireRole` 必须与这张表逐一对应** ——
这张表是给前端渲染菜单用的，真正的拦截在守卫里。两者不一致
会导致「菜单看得见、点进去 403」或更糟的「菜单看不见、接口能调」。

**权限矩阵写死在代码里，不入库**。三个固定角色没必要做成可视化配置，
将来真需要再加 `permission` / `role_permission` 两张表，不影响现有结构。

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `admin_user` | 查（登录）、改（`lastLoginAt`、`passwordHash`） |
| `admin_operation_log` | 改密码时记一条 |

## 四、依赖

需 `common/` 提供：

- `AdminAuthGuard` —— 校验 `JWT_SECRET_B` 且 `payload.type === 'admin'`
- `RolesGuard` + `@RequireRole()` —— 角色校验
- `@CurrentAdmin()` —— 注入当前 `AdminUser`
- `OperationLogInterceptor` —— 自动记录写操作

## 五、关键实现要点

### 1. 登录入口必须与 C 端严格分离

后台登录**只查 `admin_user` 表**，C 端登录**只查 `user` 表**。两边的 Service
不共用任何查询代码。这是分表方案的核心收益，不要在实现时图省事抽公共类。

### 2. token 里带 role，但**不能只信 token 里的 role**

```ts
// ❌ 危险：超管被降级为普通管理员后，旧 token 里仍是 SUPER_ADMIN，7 天内依然全权限
if (payload.role === 'SUPER_ADMIN') { ... }
```

正确做法：`RolesGuard` 每次请求**回查 `admin_user.role`** 再判断。
角色变更不频繁，这一次查询可以用 Redis 缓存（TTL 60s），MVP 阶段直接查库也够。

### 3. 同样要校验 `status`

被禁用的后台账号，**每次请求**都要拒（`20103`），不能只在登录时查。

### 4. 修改密码要验旧密码

超管重置他人密码走 `b02-account`；这里只处理「改自己的」，
必须校验 `oldPassword`，且新密码不能与旧密码相同。

### 5. 初始超管密码必须强制修改

seed 建的是 `admin / admin123456`。建议：`GET /me` 当
`username === 'admin' && password 未改过` 时返回 `mustChangePassword: true`，
前端强制跳转改密页。可以在 `admin_user.remark` 里做个标记，或加个字段。

> 这是 MVP 的务实做法；更严格的做法是首登强制改密 + 密码有效期，属 M2。

### 6. 登录失败不要泄露账号是否存在

`20101` 同时覆盖「账号不存在」和「密码错误」。

## 六、错误码（本模块占用 `20100-20199`）

| 码 | 含义 |
|---|---|
| `20101` | 账号或密码错误 |
| `20102` | 无权限执行此操作 |
| `20103` | 账号已被禁用 |
| `20104` | 原密码不正确 |
| `20105` | 新密码不能与原密码相同 |

## 七、验收标准

- [ ] 超管登录成功，`/me` 返回完整权限列表和菜单树
- [ ] 用 **C 端 token** 访问 `/api/admin/auth/me` 返回 `20003`（密钥不同，验签失败）
- [ ] 用普通管理员的 token 访问超管专属接口返回 `20102`
- [ ] 把某超管降级为 ADMIN 后，**用他的旧 token** 访问超管接口立即返回 `20102`（验证第 5.2 条）
- [ ] 禁用某后台账号后，其已登录的会话立即失效（`20103`）
- [ ] 改密码后旧密码失效，新密码可登录
- [ ] `sys_config` / `admin_user` 的所有写操作在 `admin_operation_log` 有记录

## 八、已定事项

| 项 | 决策 |
|---|---|
| 登录失败锁定 | **不做**。只做 IP 限流，不做账号锁定（避免被恶意撞库锁死正常账号） |
| 多端同时登录 | **允许**。无状态 JWT 天然允许，不额外限制 |
| 初始超管密码 | `admin / admin123456`，首登提示修改（见 5.5） |
