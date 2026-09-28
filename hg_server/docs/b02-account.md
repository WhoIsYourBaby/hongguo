# b02 · AdminAccountModule（toB 账号管理）

> 前缀 `/api/admin/account` · 目录 `src/modules/admin/account/`
> **全模块仅 `SUPER_ADMIN` 可访问**

## 一、职责边界

**做**：创建 / 查询 / 编辑 / 禁用后台账号（管理员 + 创作者）、重置密码。

**不做**：
- ❌ 修改自己的密码（属于 `b01-auth`）
- ❌ C 端用户管理（属于 `b05-user`）
- ❌ 删除账号（**本系统不存在物理删除后台账号的操作**，见 5.1）

## 二、接口清单

### 创作者账号

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/account/creators` | 列表（分页、按状态/关键词筛选） |
| POST | `/api/admin/account/creators` | **创建创作者账号** |
| PUT | `/api/admin/account/creators/:id` | 编辑（昵称、备注） |
| PUT | `/api/admin/account/creators/:id/status` | 禁用 / 启用 |
| PUT | `/api/admin/account/creators/:id/password` | 重置密码 |
| GET | `/api/admin/account/creators/:id/stats` | 该创作者的作品数与上传量 |

### 管理员账号

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/account/admins` | 列表 |
| POST | `/api/admin/account/admins` | 创建（仅可创建 `ADMIN` 角色） |
| PUT | `/api/admin/account/admins/:id/status` | 禁用 / 启用 |
| PUT | `/api/admin/account/admins/:id/password` | 重置密码 |

### 请求 / 响应

```jsonc
// POST /creators —— 创建创作者
{ "username": "creator001", "password": "初始密码", "nickname": "某某工作室", "remark": "第三方内容方" }
// → { "code": 0, "data": { "id": 5, "username": "creator001", "nickname": "某某工作室" } }

// PUT /creators/:id/status
{ "status": "DISABLED" }

// GET /creators/:id/stats
// → { "code": 0, "data": {
//     "dramaCount": 3, "onlineCount": 2, "pendingCount": 1, "rejectedCount": 0,
//     "totalEpisodes": 240, "totalPlayCount": 15230 } }
```

创建成功后，**密码只在本次响应里返回一次**（或干脆不回显，由超管自己记），
服务端永不存储明文。

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `admin_user` | 增、查、改（`nickname` / `remark` / `status` / `passwordHash`） |
| `drama` | 只读（统计作品数） |
| `drama_episode` | 只读（统计集数） |
| `admin_operation_log` | 全部写操作记日志 |

## 四、依赖

前置：`b01-auth`（需要 `AdminAuthGuard` + `@RequireRole(SUPER_ADMIN)`）。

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

### 2. 禁用创作者，**其作品不下架**

这是明确的产品决策。理由：创作者账号异常不应该影响已上线内容的流量，
误伤线上播放的代价远大于收益。若确实要下架，走 `b03-content` 的手动下架。

### 3. 不能通过本模块创建 `SUPER_ADMIN`

```ts
// POST /admins 的 role 字段在 DTO 层就锁死
@IsIn([AdminRole.ADMIN])
role: AdminRole = AdminRole.ADMIN;
```

超管账号只能由**数据库层面**产生（seed 或 DBA 手工建）。
否则任何一个超管失陷，攻击者就能给自己再造一个超管，无法收口。

### 4. 权限校验要防「越权改自己」

- 超管**不能禁用自己**（`20301`）
- 超管**不能重置自己的密码**走这个接口（应走 `b01-auth` 的改密接口，需验旧密码）

### 5. 创建时记录 `createdBy`

```ts
await prisma.adminUser.create({
  data: { ..., createdBy: currentAdmin.id },
});
```

配合 `admin_operation_log`，做到「谁建的号」可追溯。

### 6. 重置密码后应提示，但不强制下线

无状态 JWT 无法主动失效。重置密码后旧 token 在有效期内**仍然可用**。
必须在界面上明确提示超管这一点，避免误以为「改了密码就安全了」。

> 若确实需要「重置即失效」，需引入 Redis 黑名单，属 M2。

### 7. 用户名唯一性

创建时捕获 Prisma `P2002` 转成业务错误 `20302`，同 `c01-auth` 的处理方式。

## 六、错误码（本模块占用 `20300-20399`）

| 码 | 含义 |
|---|---|
| `20301` | 不能对自己执行此操作 |
| `20302` | 该用户名已被占用 |
| `20303` | 账号不存在 |
| `20304` | 不允许创建超级管理员账号 |
| `20305` | 该账号已被禁用 |

## 七、验收标准

- [ ] 超管创建创作者账号成功，`createdBy` 记录正确
- [ ] 用 **ADMIN 角色**的 token 访问 `/api/admin/account/creators` 返回 `20102`
- [ ] 尝试创建 `role: SUPER_ADMIN` 的账号被拒（`20304`）
- [ ] 超管尝试禁用自己返回 `20301`
- [ ] 禁用创作者后：该账号无法登录后台；**其已上线的剧仍在 App 可见可播**
- [ ] 重置创作者密码后，新密码可登录，`admin_operation_log` 有记录
- [ ] 数据库中断言：执行完所有接口后，`admin_user` 表**没有记录被物理删除**

## 八、待确认

1. **创建创作者时是否要同时分配初始内容分类/标签权限？** 当前无此概念，MVP 不需要
2. **是否需要给创作者账号设置有效期？** MVP 不做，靠手动禁用
