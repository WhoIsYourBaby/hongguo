# b02 · AdminAccountModule（toB 账号管理）

> 前缀 `/api/admin/account` · 目录 `src/modules/admin/account/`
> **全模块仅 `SUPER_ADMIN` 可访问**

## 一、职责边界

**做**：创建 / 查询 / 编辑 / 禁用**后台账号**（管理员 + 创作者）、重置密码。

**不做**：
- ❌ 修改自己的密码（属于 `b01-auth`，需验旧密码）
- ❌ **修改任何账号的 `role`**（见 5.2，本模块不存在改角色的接口）
- ❌ C 端用户管理（属于 `b05-user`，**完全不同的表**）
- ❌ 删除账号（**本系统不存在物理删除后台账号的操作**，见 5.1）

> ⚠️ **本模块是「发号」模块** —— 它创建能进后台的账号、能重置它们的密码。
> 因此它是全系统权限最高的写面：**每个接口都必须约束「目标是谁」**，
> 不能只约束「调用者是谁」。见 5.2 / 5.3。

## 二、接口清单

### 创作者账号

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/account/creators` | 列表（分页、按状态/关键词筛选） |
| POST | `/api/admin/account/creators` | **创建创作者账号** |
| PUT | `/api/admin/account/creators/:id` | 编辑（昵称、备注） |
| PUT | `/api/admin/account/creators/:id/status` | 禁用 / 启用 |
| PUT | `/api/admin/account/creators/:id/password` | 重置密码 |
| GET | `/api/admin/account/creators/:id/stats` | 该创作者的作品统计 |

### 管理员账号

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/account/admins` | 列表（分页） |
| POST | `/api/admin/account/admins` | 创建（**只能是 `ADMIN` 角色**） |
| PUT | `/api/admin/account/admins/:id` | 编辑（昵称、备注） |
| PUT | `/api/admin/account/admins/:id/status` | 禁用 / 启用 |
| PUT | `/api/admin/account/admins/:id/password` | 重置密码 |

### 列表（两个列表同构）

```jsonc
// GET /creators?keyword=studio&status=ACTIVE&page=1&pageSize=20
// → { "code": 0, "data": {
//     "list": [{
//       "id": 5, "username": "creator001", "nickname": "某某工作室",
//       "role": "CREATOR", "status": "ACTIVE",
//       "remark": "第三方内容方",
//       "createdBy": 1, "createdAt": "2026-09-29T...", "lastLoginAt": null
//     }], "total": 12, "page": 1, "pageSize": 20 } }

// GET /admins?keyword=audit&status=ACTIVE&page=1&pageSize=20   —— 与 /creators 同构
```

| 项 | 约定 |
|---|---|
| 分页 | 继承 `PageQueryDto`（`page` / `pageSize`，默认 20、上限 100，**超限夹紧不报错**），响应用 `pageResult()` |
| `keyword` | 可选。对 `username` **或** `nickname` 做 `contains` 匹配 |
| `status` | 可选，`AccountStatus` 枚举（`ACTIVE` / `DISABLED`） |
| 排序 | `createdAt DESC`（同 `b05-user` 的先例） |
| 结果为空 | 返回空数组 + `total: 0`，**不是 404** |
| `createdBy` | 只返回**操作人 id**。列表页不显示「谁建的」——要追溯走 `admin_operation_log`（见 5.6） |

> ⚠️ **列表项 VO 必须显式挑字段**，绝不能直接返回 Prisma 实体 ——
> `admin_user` 上有 `passwordHash`。照抄 `b01-auth` 的 `toAdminVo()` 工厂函数
> （`admin-auth.service.ts`），并额外带 `status` / `remark` / `createdAt`。

### 请求 / 响应

```jsonc
// POST /creators —— 创建创作者
{ "username": "creator001", "password": "ChuShi#2026", "nickname": "某某工作室",
  "remark": "第三方内容方" }
// → { "code": 0, "data": { "id": 5, "username": "creator001",
//     "nickname": "某某工作室", "role": "CREATOR", "status": "ACTIVE" } }
//   ⚠️ 响应里**没有** password 字段，见 5.4

// POST /admins —— 创建管理员（请求体同上，无 remark 也可）
// → { "code": 0, "data": { "id": 6, "username": "auditor01", ... "role": "ADMIN" } }

// PUT /creators/:id —— 编辑。**部分更新**，只传要改的字段
{ "nickname": "新工作室名", "remark": "改了备注" }
// → { "code": 0, "data": { ...同列表项的 VO... } }

// PUT /creators/:id/status
{ "status": "DISABLED" }
// → { "code": 0, "data": { "ok": true } }

// PUT /creators/:id/password —— 重置密码，新密码由超管指定
{ "password": "ChongZhi#2026" }
// → { "code": 0, "data": { "ok": true } }      ⚠️ 同样不回显密码

// GET /creators/:id/stats
// → { "code": 0, "data": {
//     "dramaCount": 3, "onlineCount": 2, "pendingCount": 1, "rejectedCount": 0,
//     "totalEpisodes": 240, "totalPlayCount": 15230, "totalVideoSize": 3221225472 } }
```

### `GET /creators/:id/stats` 的统计口径

**逐字段定死**，否则每个人算出来的数都不一样：

| 字段 | 口径 |
|---|---|
| `dramaCount` | `count(drama where creatorId = :id)` |
| `onlineCount` | `count(drama where creatorId AND shelfStatus = ONLINE)` |
| `pendingCount` | `count(drama where creatorId AND auditStatus = PENDING)` |
| `rejectedCount` | `count(drama where creatorId AND auditStatus = REJECTED)` |
| `totalEpisodes` | `count(drama_episode join drama where drama.creatorId = :id)` |
| `totalPlayCount` | `sum(drama.playCount where creatorId = :id)` —— **剧级**，不要用集级 |
| `totalVideoSize` | `sum(drama_episode.videoSize)`，字节数 |

> ⚠️ **前四个桶不是同一维度**：`onlineCount` 看 `shelfStatus`，
> `pendingCount` / `rejectedCount` 看 `auditStatus`。所以
> `onlineCount + pendingCount + rejectedCount` **不一定等于** `dramaCount` ——
> 例如一部 `APPROVED` 但已下架的剧，三个桶都不属于它。
> 这是刻意的（创作者真正关心的是「几部在线上」），但前端不要把它们画成饼图。

> `totalVideoSize` 是 `BigInt`，`s00-common` 8.4 已全局给 `BigInt.prototype.toJSON`
> 打了补丁转成 `Number`，不会抛序列化错误。

### DTO 校验规则

按 `c01-auth` / `b01-auth` 的先例定死，否则参数错误的表现会在
`10001`（ValidationPipe）和 `500`（数据库约束报错）之间随机：

| 字段 | 规则 |
|---|---|
| `username` | 必填，`@Length(3, 32)` + `^[a-zA-Z0-9_]+$`（同 `c01`） |
| `password` | 必填，**只校验形态**（`@MaxLength(PASSWORD_MAX_LENGTH)`）；强度由 Service 校验并抛 `20306`（见 5.4） |
| `nickname` | 必填，≤ 64。**schema 是 NOT NULL**，DTO 不强制会在 DB 层报成 500 |
| `remark` | 可选，≤ 255 |
| `status` | `@IsEnum(AccountStatus)` |
| `role` | **可选**，`@IsEnum(AdminRole)`。**不在这里限制取值**，见 5.2 |

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `admin_user` | 增、查、改（`nickname` / `remark` / `status` / `passwordHash` / `passwordChangedAt`） |
| `drama` | 只读（统计作品数、播放量） |
| `drama_episode` | 只读（统计集数与总大小） |
| `admin_operation_log` | 见 5.6 的逐接口清单 |

## 四、依赖

前置：`b01-auth`（`AdminAuthGuard` + `@CurrentAdmin()`）。

```ts
@RequireRole(AdminRole.SUPER_ADMIN)   // ← 必须挂在**控制器类上**
@Controller('admin/account')
export class AdminAccountController { ... }
```

> ⚠️ **必须是类级装饰器，不能逐方法加。** `RolesGuard` 是 **fail-open** 的：
> 没有 `@RequireRole` 元数据就放行（`roles.guard.ts`）。逐方法标注意味着
> 「11 个接口每一个都记得加」—— 漏一个，`ADMIN` / `CREATOR` 就能列出管理员、
> 禁用账号、重置密码。「全模块仅超管」必须由**一个类级装饰器**结构性地保证。
> （`RolesGuard` 用 `getAllAndOverride([handler, class])`，类级元数据覆盖全方法。）
>
> ⚠️ **而且绝不要在本控制器的方法上再加 `@RequireRole`。**
> `getAllAndOverride` 的语义是**方法级优先** —— 方法上写 `@RequireRole(ADMIN)`
> 会**静默地把那个接口的门槛降到 ADMIN**，而类上那个超管装饰器看起来还在。
> 这是「加一行代码就开了个口子」的典型，代码评审时要专门盯。

本模块对应前端权限串 **`account:manage`**（`PERM.ACCOUNT_MANAGE`，
已在 `PERMISSIONS_NEVER_FOR_ADMIN` 中）。前端靠 `/auth/me` 下发的
`permissions` 决定菜单是否可见。

## 五、关键实现要点

### 1. 后台账号**只允许禁用，禁止物理删除** ⚠️

`drama.creatorId` 是指向 `admin_user.id` 的外键。删掉账号会让作品的
归属变成悬空引用，历史数据无法追溯，也无法做 M2 的分账结算。

```ts
// ❌ 永远不要
await prisma.adminUser.delete({ where: { id } });

// ✅ 只改状态
await prisma.adminUser.update({ where: { id }, data: { status: 'DISABLED' } });
```

界面上「删除」按钮应改为「禁用」，并在文案里说明「禁用后作品保持上线」。

### 2. ⚠️ `role` 的完整规则（本模块最容易被绕开的地方）

**三条规则合起来才成立，缺一条就有超管铸造路径：**

**① 不存在任何修改 `role` 的接口。** 创建之后角色不可变 ——
没有「提升为超管」，也没有「降级」。将来谁要加改角色的接口，
必须先想清楚 5.2③。

**② 写入值取自服务端常量，绝不写 `dto.role`：**

```ts
// ❌ 这行就是超管铸造机 —— 请求体里塞什么就写什么
await prisma.adminUser.create({ data: { ..., role: dto.role } });

// ✅ 角色由接口决定，不由请求决定
await prisma.adminUser.create({ data: { ..., role: AdminRole.CREATOR } });  // POST /creators
await prisma.adminUser.create({ data: { ..., role: AdminRole.ADMIN } });    // POST /admins
```

**③ DTO 不限制取值，由 Service 判定并抛 `20304`：**

```ts
// DTO：只声明类型，不做 @IsIn —— 让请求进得来，才谈得上给出明确错误
@IsOptional() @IsEnum(AdminRole)
role?: AdminRole;

// Service：请求值与接口允许的角色不一致 → 20304
// ⚠️ 用 `!= null` 而不是 `!== undefined`：JSON 里的 `"role": null`
//    会穿过 `@IsOptional()`（它同时放过 undefined 和 null），
//    用 `!== undefined` 会把 null 当成「指定了非法角色」，
//    报出 20304 —— 码对，但文案是「不允许创建超级管理员账号」，驴唇不对马嘴
if (dto.role != null && dto.role !== AdminRole.ADMIN) {
  throw new BizException(EC.SUPER_ADMIN_CREATION_FORBIDDEN);
}
```

> ⚠️ **不要在 DTO 上写 `@IsIn([AdminRole.ADMIN])`。** 那样 `SUPER_ADMIN`
> 会被 `ValidationPipe` 拦成 `10001 请求参数不合法`（HTTP 400），
> **请求根本到不了 Service** —— `20304` 永远触发不了，验收标准也跟着失效，
> 而且客户端拿不到「不允许创建超级管理员」这个具体原因。
> （早期草稿就是 `@IsIn` 写法，与 `20304` 自相矛盾，已修正。）
>
> 规则②才是真正的防线：即使有人日后把 DTO 改宽，写入的角色也不受请求影响。

**为什么这么严**：超管账号只能由**数据库层面**产生（seed 或 DBA 手工建）。
否则任何一个超管失陷，攻击者就能给自己再造一个超管，无法收口。

### 3. ⚠️ 所有写接口都要校验**目标**的角色

**只校验「调用者是不是超管」是不够的** —— 还要校验「目标是不是能碰的账号」。
本模块的所有写接口（编辑 / 禁用 / 重置密码）目标只能是
**`ADMIN` 或 `CREATOR`**：

| 目标 | 结果 |
|---|---|
| 自己 | `20301`（不能对自己执行此操作） |
| 其他 `SUPER_ADMIN` | `20307`（不允许操作超级管理员账号） |
| `ADMIN` / `CREATOR` | 正常执行 |
| 不存在 / 角色与接口不匹配 | `20303`（账号不存在） |

> 另外 `/creators/:id/*` 与 `/admins/:id/*` 必须各自校验
> **目标的 role 与命名空间一致** —— 拿创作者的 id 去调 `/admins/:id/password`
> 应返回 `20303`。否则两个命名空间会互相穿透。

**为什么必须禁止跨超管操作**（早期草稿完全没写，是个真窟窿）：

- **重置 = 铸造凭据**。超管 A 重置超管 B 的密码，就等于拿到了 B 的凭据。
  之后所有 `admin_operation_log.adminUserId` 都记在 B 名下（5.6 的可追溯性失效），
  而 B 的实际操作者是 A。**「不能创建超管」这条规矩会被 `PUT /password` 整个绕过去。**
- **互相锁死**。A 禁用 B 的同时 B 禁用 A，两个请求各自都通过（自己不禁自己），
  结果是**零个活跃超管**。而本模块全部接口都是超管门禁 ——
  系统永久锁死，只能靠 DBA 改库恢复。自己禁自己的检查拦不住这个。
- **单点独裁**。一个超管可以把同僚全部禁用，成为系统里唯一能发号的人。

### 4. `passwordChangedAt` 与密码策略（两者必须一起做）

**`passwordChangedAt` 语义**：`b01-auth` 的 `/me` 用
`passwordChangedAt === null` 派生 `mustChangePassword`，前端据此提示强制改密。
本模块是**产生初始密码和重置密码的地方**，所以：

| 场景 | 取值 | 理由 |
|---|---|---|
| 创建账号 | `null` | 超管知道这个密码，目标首次登录应被要求改掉 |
| 重置密码 | `null` | 同上 —— 重置等于回到「初始密码」状态 |

> ⚠️ **这是本模块唯一能让「超管知道的密码」失效的机制。**
> 若创建/重置后不置 `null`，超管手上的那个密码**永久有效** ——
> 一个共享凭据就这么留了下来，而且没有任何地方会提醒。
>
> 注意 `mustChangePassword` 目前只是**提示**，不强制：后台**有**改密页
> （`/account-settings?tab=password`），但登录后只弹一条 toast 让用户
> 自己去改，**不自动跳转**（2026-10-12 起，见
> `hg_admin/docs/server-integration.md`）。
> 也就是说这条防线现在依赖目标账号「自觉去改」，还没有真正闭环。

**密码强度**：创建与重置都必须过 `checkPassword()`（`password-policy.ts`），
不通过抛 `20306`。**不要在 DTO 用 `@Matches`** —— 那会被 `ValidationPipe`
拦成 `10001`，客户端拿不到「密码强度不足」这个具体提示。

```ts
const problem = checkPassword(dto.password);
if (problem) {
  throw new BizException(EC.ACCOUNT_WEAK_PASSWORD, passwordProblemMessage(problem));
}
```

> 密码**只在请求里出现**：`@LogAction` 拦截器的 `SENSITIVE_KEYS` +
> `/pass|secret|token|credential|api[-_]?key/i` 模式兜底会把它打码，
> 所以不会进 `admin_operation_log.detail`。
>
> **响应体里绝不回显密码。** 早期草稿写「密码只在本次响应里返回一次」——
> 那会把凭据写进 HTTP 响应（代理日志、浏览器历史、前端埋点），
> 而且让超管长期持有目标的密码。既然超管本来就要**自己指定**这个密码，
> 根本没有回显的必要。（密码由超管在请求体指定，不是服务端生成。）

### 5. 禁用创作者，**其作品不下架**

这是明确的产品决策。理由：创作者账号异常不应该影响已上线内容的流量，
误伤线上播放的代价远大于收益。若确实要下架，走 `b03-content` 的手动下架。

`PUT /:id/status` 是**幂等**的：重复禁用返回成功，不报错
（避免双击/重试时报出无意义的错）。

### 6. 审计日志：逐接口挂 `@LogAction()`

⚠️ `OperationLogInterceptor` **只记录标了 `@LogAction()` 的接口**，
不做自动记录（`s00-common` 6.2）。漏标**不会报任何错**，
表现为「接口能改密码，但审计日志里没有」—— 所以必须逐条对上：

| 接口 | `action` | `targetType` |
|---|---|---|
| `POST /creators` | `CREATE_CREATOR` | `admin_user` |
| `POST /admins` | `CREATE_ADMIN` | `admin_user` |
| `PUT /creators/:id` | `UPDATE_CREATOR` | `admin_user` |
| `PUT /admins/:id` | `UPDATE_ADMIN` | `admin_user` |
| `PUT /*/:id/status` | `TOGGLE_STATUS` | `admin_user` |
| `PUT /*/:id/password` | `RESET_PASSWORD` | `admin_user` |

- `targetType` **显式写 `'admin_user'`**。不写的话会从控制器路径自动推导成
  `'account'`（`deriveTargetType`），与 `b01` 的先例不一致。
- `targetId` 从路由参数 `id` 自动取。**创建接口没有 `:id`，`targetId` 落 `null`** ——
  这是预期的（拦截器只有请求体，拿不到刚创建的 id）。
  「谁建的号」靠 `admin_user.createdBy` 追溯，见下。
- 这些动作码在 `s00-common` 6.4 统一登记。

### 7. 创建时记录 `createdBy`

```ts
await prisma.adminUser.create({
  data: { ..., createdBy: currentAdmin.id },
});
```

`createdBy` 是**裸 `Int`，没有 `@relation`**，所以查不出创建人昵称。
这是刻意的：列表页不显示「谁建的」，追溯走 `admin_operation_log`。
将来若要在列表里展示创建人，加关系或二次查询都可以，但那是新需求。

### 8. 用户名唯一性

创建时捕获 Prisma `P2002` 转成 `20302`，同 `c01-auth` 的处理方式
（`isUniqueViolationOn(e, 'username')`，`prisma-error.ts` 已兼容
Prisma 7 driver-adapter 的 meta 结构）。数据库唯一约束才是仲裁者，
不要用「先查再建」——那有竞态。

### 9. ⚠️ 重置密码 ≠ 止损

无状态 JWT 无法主动失效。**重置密码不会终止目标已签发的会话** ——
旧 token 在 7 天有效期内仍然可用（`/logout` 是空实现）。

必须向超管讲清楚处置顺序：

| 场景 | 正确操作 |
|---|---|
| 账号**疑似被盗** | **先禁用** —— 守卫每次请求回查 `status`，下一个请求即失效 |
| 只是想换密码 | 重置密码（并提醒目标旧会话仍在） |

> 界面上若把「重置密码」呈现为安全处置手段，超管会误以为事件已控制住，
> 而攻击者的 token 还有 7 天。这条必须在 UI 文案里体现。
>
> 若确实需要「重置即失效」，需引入 Redis 黑名单，属 M2。

## 六、错误码（本模块占用 `20300-20399`）

| 码 | 含义 | 触发点 |
|---|---|---|
| `20301` | 不能对自己执行此操作 | 禁用/重置密码/编辑的目标是自己 |
| `20302` | 该用户名已被占用 | 创建时 `P2002`（`admin_user_username_key`） |
| `20303` | 账号不存在 | 目标 id 不存在，**或角色与接口命名空间不符** |
| `20304` | 不允许创建超级管理员账号 | 创建时 `role` 非本接口允许的角色（见 5.2③） |
| `20305` | 该账号已被禁用 | **对已禁用账号重置密码**（要先启用） |
| `20306` | 密码强度不足 | 创建 / 重置密码未过 `checkPassword()` |
| `20307` | 不允许操作超级管理员账号 | 编辑/禁用/重置的目标是其他 `SUPER_ADMIN` |

> ⚠️ **不跨区间借码。** 密码强度在 c01 是 `20005`、在 b01 是 `20106`，
> 本模块必须用自己的 `20306` —— 否则前端两个 App 的错误处理表会互相污染
> （见 `error-code.ts` 中的同款说明）。
>
> 新增 `20306` / `20307` 时**必须同步** `error-code.ts` 的 `EC` 与
> `ERROR_MESSAGE` 两份表，`error-code.spec.ts` 有断言守着它们的一致性。

## 七、验收标准

- [ ] 超管创建创作者账号成功，`createdBy` 记录正确，响应体**不含 `password` 字段**
- [ ] 用 **ADMIN 角色**的 token 访问 `/api/admin/account/creators` 返回 `20102`
- [ ] 用 **CREATOR 角色**的 token 访问任意本模块接口返回 `20102`
- [ ] `POST /admins` 带 `role: "SUPER_ADMIN"` 被拒（**`20304`**，不是 `10001`）
- [ ] `POST /creators` 带 `role: "SUPER_ADMIN"` 被拒（`20304`），且**数据库里没有产生超管**
- [ ] 超管禁用自己 / 重置自己密码 → `20301`
- [ ] 超管对**另一个超管**执行禁用 / 重置密码 / 编辑 → `20307`
- [ ] 用创作者的 id 调 `/admins/:id/password` → `20303`（命名空间不穿透）
- [ ] 创建/重置时传弱密码（如 `12345678`）→ `20306`
- [ ] 创建和重置后，目标的 `passwordChangedAt` 均为 `NULL`
- [ ] 对已禁用账号重置密码 → `20305`；重复禁用同一账号 → 成功（幂等）
- [ ] 禁用创作者后：该账号无法登录后台（`20103`）
- [ ] 禁用创作者后，**数据库断言**其名下 `drama` 行的 `shelfStatus` / `auditStatus` 未变
- [ ] 重置创作者密码后，新密码可登录，且 `admin_operation_log` 有一条 `RESET_PASSWORD`
- [ ] 六个写接口**各自**在 `admin_operation_log` 中留下记录（逐条核对 `action`）
- [ ] 数据库中断言：执行完所有接口后，`admin_user` 表**没有记录被物理删除**

> ⚠️ 「其已上线的剧仍在 App 可见可播」目前只能做**数据库层断言** ——
> `c03-content` / `c05-play` 还没实现，没有接口能验证端到端可见性。
> 等那两个模块落地后，把这条升级成真正的端到端断言。

> 清理顺序：e2e 用例自建的测试账号必须**先删 `admin_operation_log`**
> （外键 Restrict），再删 `admin_user`。

## 八、待确认

1. **创建创作者时是否要同时分配初始内容分类/标签权限？** 当前无此概念，MVP 不需要
2. **是否需要给创作者账号设置有效期？** MVP 不做，靠手动禁用
3. **要不要在列表页显示「谁创建的」？** 当前不显示（`createdBy` 无关联关系），
   追溯走操作日志。要显示的话需要加 `@relation` 或二次查询
