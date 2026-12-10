# c01 · UserAuthModule（toC 认证）

> 前缀 `/api/user/auth` · 目录 `src/modules/user/auth/`

## 一、职责边界

**做**：账号密码注册、登录、令牌续签、登出、查询当前登录态。

**不做**：
- ❌ 短信验证码 / 第三方登录（MVP 只做账号密码）
- ❌ 密码找回（M2，MVP 由超管在后台重置）
- ❌ 用户资料修改（属于 `c02-account`）
- ❌ 权限角色（C 端只有「普通用户 / VIP」，VIP 是 `user.vipExpireAt` 字段，不是角色）

## 二、接口清单

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/api/user/auth/register` | `@Public()` | 注册 |
| POST | `/api/user/auth/login` | `@Public()` | 登录 |
| POST | `/api/user/auth/refresh` | `@Public()` | 续签令牌 |
| POST | `/api/user/auth/logout` | 需登录 | 登出 |

> 「当前用户资料」**不在本模块**，见 `c02-account` 的 `/api/user/account/profile`。
> 本模块只管**认证**（你是谁），不管**资料**（你叫什么、有多少金币）。

### 请求 / 响应

```jsonc
// POST /register
{ "username": "zhangsan", "password": "abc12345", "nickname": "张三",
  "inviteCode": "A3F9K2" }        // ← 可选，填了就记录邀请关系
// → { "code": 0, "data": {
//     "token": "...",
//     "user": { "id": 1, "nickname": "张三", "isVip": false,
//               "inviteCode": "B7X2M9" } } }   // ← 自己的邀请码，用于分享

// POST /login
{ "username": "zhangsan", "password": "abc12345" }

// POST /refresh —— 拿未过期的旧 token 换新的
{ "token": "<旧 token>" }
```

**响应体绝不能包含 `passwordHash`** —— 在 DTO 层显式挑字段，不要直接返回 Prisma 实体。

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `user` | 增（注册，含生成 `inviteCode`）、查（登录 / 按邀请码查邀请人）、改（`lastLoginAt`） |
| `coin_account` | **注册时同步创建，余额 0** |
| `user_device` | 登录时上报设备（可选，失败不阻断） |

## 四、依赖

无前置模块。但需 `common/` 提供：

- `UserAuthGuard` —— 校验 `JWT_SECRET_C` 且 `payload.type === 'user'`
- `@CurrentUser()` —— 注入当前 `User`
- `@Public()` —— 跳过鉴权
- `UserAuthModule` 导出 `UserAuthService`。**类名带 `User` 前缀**，
  与 `b01` 的 `AdminAuthModule` 成对 —— 两边是物理隔离的两张表，
  模块名也必须一眼能区分（不带前缀的 `AuthModule` 会让「这个守卫用哪套密钥」
  在 import 处无法判断）

## 五、关键实现要点

### 1. 注册必须限流 ⚠️

账号密码注册没有验证码，是**脚本刷号的重灾区**。用 `@nestjs/throttler`：

```
POST /api/user/auth/register   同 IP 每小时 5 次
POST /api/user/auth/login      同 IP 每分钟 10 次（防撞库）
```

超限返回 `20006`。这是 MVP 阶段唯一的防刷手段，不能省。

**同时要读 `sys_config.register_enabled`**：为 `false` 时直接拒绝注册（`20008`）。

这是运营的风控开关 —— 遭遇刷号攻击时一键关闭注册。
**必须在注册接口里真的读它**，否则运营以为关掉了、实际没有
（见 `b08-system` 5.1 的配置消费表）。

### 2. 注册要在一个事务里建两张表

```ts
await prisma.$transaction(async (tx) => {
  const user = await tx.user.create({ data: { username, passwordHash, nickname } });
  await tx.coinAccount.create({ data: { userId: user.id, balance: 0 } });
  return user;
});
```

否则中途失败会留下没有钱包的孤儿用户，后续下单直接崩。

### 3. 用户名冲突要转成业务错误

Prisma 抛 `P2002`（唯一约束冲突），要在 Service 层捕获转成 `20001`，
不要让原始错误冒到全局过滤器变成 500。

并发注册同一用户名时**只能靠数据库唯一索引兜底**，不能只靠「先查再插」——
中间有竞态窗口。

### 4. 令牌策略

MVP **不做 refresh token 表**（schema 里没有这张表）。用：

- **单一 access token，有效期 7 天**（`JWT_EXPIRES_IN`）
- `/refresh` 的语义是**续签**：校验旧 token 签名有效（允许已过期 7 天内的宽限）→ 签发新 token
- `/logout` 为**空实现**（无状态 JWT 无法真正失效），仅作客户端清理的信号

⚠️ **续签有绝对上限：从首次登录算起 30 天**（`MAX_SESSION_MS`）。

只有「7 天宽限」的话，一个泄露的 token 每 ≤14 天刷一次就能**永久维持** ——
新 token 自身又享有 7 天有效期 + 7 天宽限，循环没有尽头，
而 `/logout` 是空实现、也没有黑名单，受害者完全无法自救。

实现方式：payload 里的 `ses`（session start）声明承载**首次登录时间**，
续签时原样带过去，所以刷新 token 不会把上限一起「刷新」。
超限时 `/refresh` 返回 `20003`，客户端应清本地 token 并跳登录页。

⚠️ **`/refresh` 必须限流**（`THROTTLE.REFRESH`，20 次/分）——
它是 `@Public()` 且接受过期 token，不限流就是一条免费的无限续期通道。

> 代价：无法主动踢人下线。MVP 可接受；将来要做「封禁立即生效」，
> 需加 Redis 黑名单（`jti` + TTL），届时 `/logout` 才有真实语义。

### 5. 封禁校验要放在守卫里，不是登录时

`user.status === DISABLED` 时，**每次请求**都要拒（`20004`），不能只在登录时查一次——
否则封禁一个已登录用户，他还能继续用 7 天。

### 6. 密码强度

最低要求：长度 ≥ 8，且不能全是数字。不满足返回 `20005`。
服务端校验，不要只靠客户端。

### 7. 邀请码（可选）

**两类邀请码，别混淆**：

| | 存储位置 | 用途 |
|---|---|---|
| **自己的邀请码** | `user.inviteCode` | 用户分享给朋友，用于拉新 |
| **填写的邀请码** | 解析后写入 `user.invitedBy` | 记录「谁邀请了我」 |

**生成规则**：6 位，字符集剔除易混淆字符

```ts
// 去掉 0/O、1/I/L —— 用户手抄邀请码时最容易错的就是这几个
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';   // 31 个字符
const code = Array.from({ length: 6 },
  () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');
```

31^6 ≈ 8.9 亿种组合，够用。**靠 `user.inviteCode` 的唯一索引兜底冲突**，
捕获 `P2002` 后重新生成（最多重试 5 次）。

**注册时填了邀请码但无效** → 返回 `20007` 并拒绝注册，**不要静默忽略**。
用户既然填了就是想让它生效，静默丢弃会让邀请人和被邀请人都困惑。
（前端应在错误提示里引导「清空邀请码可直接注册」）

**自邀防护**：解析出的邀请人不能是注册者自己 —— 注册场景下 userId 尚未生成，
不存在这个问题，但**后续若支持「绑定邀请码」接口，必须校验
`invitedBy !== userId`**。

**邀请关系只能建立一次**：`invitedBy` 一旦写入，不允许修改。
否则会被刷（注册 → 绑定自己小号 → 反复领奖励）。

> ⚠️ **渠道号不在本期范围**。你已明确「需要邀请码，不要渠道号」。
> 将来做投放归因需要区分「用户邀请」和「广告渠道」时，再加独立的
> `channelCode` 字段（渠道码不对应具体用户，只做来源标记）。

## 六、错误码（本模块占用 `20001-20099`）

| 码 | 含义 |
|---|---|
| `20001` | 用户名已存在 |
| `20002` | 用户名或密码错误 |
| `20003` | 未登录或登录已过期 |
| `20004` | 账号已被禁用 |
| `20005` | 密码强度不足（长度 ≥ 8 且不能全是数字） |
| `20006` | 操作过于频繁，请稍后再试 |
| `20007` | 邀请码无效 |
| `20008` | 注册暂未开放 |

> `20003` 由 `UserAuthGuard` 抛出，全局复用；`20002` 登录失败时**不要区分**
> 「用户不存在」和「密码错误」，避免被枚举账号。

## 七、验收标准

- [ ] 注册成功 → 自动登录返回 token → 带 token 访问 `/api/user/account/profile` 拿到自己的信息
- [ ] 重复用户名注册返回 `20001`，不是 500
- [ ] 密码错误返回 `20002`，且「用户不存在」返回**同样**的码
- [ ] 不带 token 访问受保护接口返回 `20003`；带 **B 端 token** 访问也返回 `20003`（密钥不同）
- [ ] 被禁用的账号，登录返回 `20004`；**已登录后被禁用**，下次请求也返回 `20004`
- [ ] 注册接口连打 6 次触发限流返回 `20006`
- [ ] 注册后 `coin_account` 表有对应记录，余额 0
- [ ] 任何响应体中都搜不到 `passwordHash`
- [ ] 注册响应里返回自己的 `inviteCode`，且为 6 位、不含 `0/O/1/I/L`
- [ ] 连续注册 5 个账号，`inviteCode` **互不相同**
- [ ] 用 A 的邀请码注册 B，B 的 `invitedBy` == A 的 id
- [ ] 填了不存在的邀请码返回 `20007`，**且账号未被创建**
- [ ] 不填邀请码正常注册，`invitedBy` 为 `null`
- [ ] `inviteCode` 一旦写入后无任何接口能修改它

## 八、已定事项

| 项 | 决策 |
|---|---|
| 昵称是否必填 | 可选，不传自动生成（如「用户1234」） |
| 邀请码 | **需要**（可选填写），见 5.7 |
| 渠道号 | **不要**，本期不做 |
| 后台账号失败锁定 | **不要**（见 `b01-auth`） |
