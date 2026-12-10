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
{ "username": "superadmin", "password": "<password>" }
// → { "code": 0, "data": {
//     "token": "...",
//     "admin": { "id": 2, "username": "superadmin", "nickname": "超级管理员",
//                "avatar": null, "role": "SUPER_ADMIN" } } }

// GET /me
// → { "code": 0, "data": {
//     "id": 2, "username": "superadmin", "nickname": "超级管理员",
//     "avatar": null,          // ← 可空，前端需处理 null
//     "role": "SUPER_ADMIN",
//     "permissions": ["audit:review", "content:write", "account:create", ...],
//     "mustChangePassword": true } }
```

⚠️ **`menus`（前端动态路由）暂不返回** —— 菜单树与 `vue-pure-admin`
的路由表一一对应，要等后台路由定下来才能生成；现在硬编码一份只会是错的。
**`permissions` 是权威值**，前端先据此自行组织菜单。
后端路由表确定后再补 `menus`，届时本行随之删除。

⚠️ **`permissions` 下发前必须展开通配符**：`SUPER_ADMIN` 的内部值是 `['*']`，
原样返回会让前端 `permissions.includes('audit:review')` 全部为 false，
超管登录后**看不到任何菜单**。

### 权限矩阵（单一事实来源）

```ts
// common/constants/permissions.ts
const ROLE_PERMISSIONS: Record<AdminRole, readonly string[]> = {
  SUPER_ADMIN: ['*'],                       // 通配，下发给前端前显式展开

  ADMIN: [
    'audit:review',        // 审核剧/集
    'content:read',        // 内容**只读**
    'category:write',      // ┐
    'tag:write',           // │ 纯运营配置，不涉及内容生产
    'banner:write',        // │
    'hotword:write',       // ┘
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

#### ADMIN 的权限边界 ⚠️

**`ADMIN` 没有 `content:write`、没有 `content:offline`**：

- 前者会让「自己传、自己审」成为可能，审核制度形同虚设
- 后者是**超管专属** —— 下架是对外可见的重大动作

**分类 / 标签 / 运营位 / 热搜词给了 ADMIN**：这些是纯运营配置，
不产生内容、不进审核链路，放进 ADMIN 不破坏职责分离。
（早期草稿只给了 `content:read` + `interaction:manage`，与实现不一致，已修正。）

这条线由 `permissions.spec.ts` 的 `PERMISSIONS_NEVER_FOR_ADMIN` 断言守着 ——
它列出 ADMIN **绝对不能拥有**的 8 个权限：内容生产（3）、上架下架、
定价配置、账号管理、用户管理、系统管理。

**各模块接口的 `@RequireRole` 必须与这张表逐一对应** ——
这张表是给前端渲染菜单用的，真正的拦截在守卫里。两者不一致
会导致「菜单看得见、点进去 403」或更糟的「菜单看不见、接口能调」。

**权限矩阵写死在代码里，不入库**。三个固定角色没必要做成可视化配置，
将来真需要再加 `permission` / `role_permission` 两张表，不影响现有结构。

> ⚠️ **下发给前端前必须展开通配符**。`SUPER_ADMIN` 的 `['*']` 若原样返回，
> 前端的 `permissions.includes('audit:review')` 会全部为 false ——
> 超管登录后**看不到任何菜单**。`permissionsOf()` 负责展开。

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
- `OperationLogInterceptor` —— 记录**标注了 `@LogAction()` 的**写操作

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

超管由 `scripts/bootstrap-super-admin.ts` 创建，初始密码来自
`BOOTSTRAP_SUPER_ADMIN_PASSWORD` / CLI，**仓库里不保存任何默认口令**。
`GET /me` **已实现**：
`passwordChangedAt` 为空（即从未改过密）时返回 `mustChangePassword: true`，
后台前端据此**弹一条 toast 提示**用户自己去「账号设置 → 修改密码」改
（2026-10-12 起不再自动跳转改密页；见 `admin-auth.service.ts` 的 `me()`，
字段来自迁移 `20260928191551_admin_password_changed_at`）。

> ⚠️ 这是**纯前端提示** —— 服务端不拦任何接口，只是报一个 boolean，
> 客户端忽略该 flag 不受任何阻止。更严格的做法是服务端拦截 + 密码有效期，属 M2。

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
| `20106` | 密码强度不足（后台改密用） |
| `20107` | 改密时账号已不存在（被并发删除） |

> ⚠️ **后两个为什么不在 c01 / b02 的区间里借码**：`00-OVERVIEW`
> 规定「每个模块独占 100 个码值」。后台前端拿到 C 端的 `20005`
> 时无法判断这是注册的提示还是改密的提示，两个 App 的错误处理表会互相污染，
> 且 C 端一次文案调整会波及后台。

## 七、验收标准

- [ ] 超管登录成功，`/me` 返回**完整权限列表**（`menus` 见第二节的暂缓说明）
- [ ] 用 **C 端 token** 访问 `/api/admin/auth/me` 返回 `20003`（密钥不同，验签失败）
- [ ] 用普通管理员的 token 访问超管专属接口返回 `20102`
- [ ] 把某超管降级为 ADMIN 后，**用他的旧 token** 访问超管接口立即返回 `20102`（验证第 5.2 条）
- [ ] 禁用某后台账号后，其已登录的会话立即失效（`20103`）
- [ ] 改密码后**新密码可登录、旧密码不可登录**
- [ ] ⚠️ 改密码后**旧 token 仍然有效**（无状态 JWT，见下方说明）—— 这是已知限制，
      不是 bug。界面上必须向超管明示
- [ ] `sys_config` / `admin_user` 的所有写操作在 `admin_operation_log` 有记录

## 八、已定事项

| 项 | 决策 |
|---|---|
| 登录失败锁定 | **不做**。只做 IP 限流，不做账号锁定（避免被恶意撞库锁死正常账号） |
| 多端同时登录 | **允许**。无状态 JWT 天然允许，不额外限制 |
| 初始超管密码 | 由 `bootstrap-super-admin.ts` / `restore-super-admin.ts` 注入，首登提示修改（见 5.5） |
| **改密/重置后旧 token** | **仍然有效**，直到自然过期（7 天）。无状态 JWT + 无黑名单的必然结果。⚠️ **不要**在界面上暗示「改密码即踢下线」—— 超管会误以为被盗号后改密就安全了。要真正踢人需要 Redis 黑名单（M2） |
