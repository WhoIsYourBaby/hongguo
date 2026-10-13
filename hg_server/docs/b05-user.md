# b05 · AdminUserModule（toB · C 端用户管理）

> 前缀 `/api/admin/user` · 目录 `src/modules/admin/user/`
> **全模块仅 `SUPER_ADMIN` 可访问**

> ## 实现状态（2026-10-13）
>
> **阶段一已交付 7 条路由**（`src/modules/admin/user/`，已在 `app.module.ts` 注册）：
> 列表 / 详情 / 封禁解封 / **重置密码** / 订单 / 解锁记录 / 金币流水。
>
> **阶段二未实现 2 条**：`PUT /users/:id/vip`、`PUT /users/:id/coin`（补偿）。
> 它们的 `21201` / `21203` / `21204` / `21205` 四个错误码**已定义但暂无消费方** ——
> 这不是漏实现，是刻意延后（补偿是最容易被内部人滥用的写面，见 §5.2–5.4）。
>
> 本次把 §二 原先**没有定义**的响应形状全部补齐（列表 / 详情 / 订单 / 解锁 / 流水），
> 以及封禁的请求体形状 —— 前端此前无法开工就是因为这几处空白。
>
> **2026-10-13 追加**：§一 原写「❌ 修改用户密码（C 端用户没有验证手段，MVP 不支持）」，
> 现按产品要求**开放「超管为 C 端用户重置密码」**（§5.11，`PUT /users/:id/password`）。
> 范围严格限定为：**仅超管**、新密码由超管指定、目标必须是未封禁用户。
> 「找回密码」「用户自助改密」「查看密码」仍然不做 —— 库里只有 bcrypt 哈希。

## 一、职责边界

**做**：C 端用户的查询、封禁/解封、**重置密码（超管指定新密码）**、手动调整 VIP 与金币（客诉补偿用）。

**不做**：
- ❌ 后台账号管理（属于 `b02-account`，**两者是完全不同的表**）
- ❌ 查看用户密码（数据库里只有 bcrypt 哈希，无法还原）
- ❌ C 端**自助**找回 / 修改密码（没有手机号或邮箱等验证手段；忘记密码只能由超管按 §5.11 重置）
- ❌ 删除用户（封禁不动任何关联数据，见 §七）

## 二、接口清单

| 方法 | 路径 | 说明 | 状态 |
|---|---|---|---|
| GET | `/api/admin/user/users` | 用户列表（关键词/状态/VIP 筛选） | ✅ 已交付 |
| GET | `/api/admin/user/users/:id` | 用户详情（聚合计数） | ✅ 已交付 |
| PUT | `/api/admin/user/users/:id/status` | 封禁 / 解封 | ✅ 已交付 |
| PUT | `/api/admin/user/users/:id/password` | **重置密码**（超管指定新密码） | ✅ 已交付 |
| GET | `/api/admin/user/users/:id/orders` | 该用户的订单（**VIP + 金币合并**） | ✅ 已交付 |
| GET | `/api/admin/user/users/:id/unlocks` | 该用户的解锁记录 | ✅ 已交付 |
| GET | `/api/admin/user/users/:id/ledger` | 该用户的金币流水 | ✅ 已交付 |
| PUT | `/api/admin/user/users/:id/vip` | **手动调整 VIP**（补偿） | ⏳ 阶段 2 |
| PUT | `/api/admin/user/users/:id/coin` | **手动调整金币**（补偿） | ⏳ 阶段 2 |

```jsonc
// ── GET /users?keyword=zhang&status=ACTIVE&isVip=true&page=1&pageSize=20 ──
// 三个筛选都可选。`isVip` 是**真布尔**（`true` / `false`），空串按「未选择」处理。
// → { "code": 0, "data": { "list": [{
//     "id": 1, "username": "zhangsan", "nickname": "张三",
//     "isVip": true, "vipExpireAt": "2026-10-28T...",
//     "coinBalance": 600, "status": "ACTIVE",
//     "createdAt": "...", "lastLoginAt": null }],
//     "total": 137, "page": 1, "pageSize": 20 } }
//   ⚠️ 分页字段是 `page`，不是 `currentPage`

// ── GET /users/1 ── 列表字段 + 以下附加
// { ...同上,
//   "avatar": null, "inviteCode": "S46HUT", "invitedBy": null,
//   "totalRecharged": 1000, "totalConsumed": 400,
//   "orderCount": 3, "favoriteCount": 7, "historyCount": 5, "unlockCount": 3 }
//   ⚠️ orderCount = vip_order + coin_order 之和
//   ⚠️ balance ≠ totalRecharged - totalConsumed（补偿/退款会打破它，别当对账等式）

// ── PUT /users/1/status ──（封禁 / 解封）
{ "status": "DISABLED" }        // 或 "ACTIVE"
// → { "code": 0, "data": { "ok": true } }
//   ⚠️ 幂等：重复封禁 / 重复解封都返回成功，不翻转

// ── PUT /users/1/password ──（重置密码，新密码由超管指定）
{ "password": "hg-2026-pwd" }
// → { "code": 0, "data": { "ok": true } }
//   ⚠️ **不回显密码**：保存后系统和日志里都不会再有它（审计日志里是 `***`），
//      操作者必须自己记下并转告用户
//   ⚠️ **不是止损**：旧 token 仍然有效（见 §5.11），账号疑似被盗请改用封禁
//   ⚠️ 目标已封禁 → 21207；强度不足 → 21206（message 是具体原因）
//   ⚠️ 这是**幂等**的：同一个密码再重置一次仍然成功

// ── GET /users/1/orders?page=1&pageSize=20 ── 两张订单表**合并分页**
// → { "code": 0, "data": { "list": [{
//     "orderNo": "V2026...", "orderType": "VIP" | "COIN",
//     "planId": 1, "planName": "月卡",
//     "amountCents": 1900, "status": "PAID", "payChannel": "MOCK",
//     "paidAt": "...", "createdAt": "...",
//     "days": 30, "startAt": "...", "endAt": "...",   // VIP 专属
//     "coinAmount": null }],                           // COIN 专属
//   "total": 5, "page": 1, "pageSize": 20 } }
//   ⚠️ 类型专属字段不适用的显式 `null`（`s00-common` §8.1）
//   ⚠️ total = 两张表 count 之和（全量，不是本页条数）

// ── GET /users/1/unlocks?page=1&pageSize=20 ──
// { "id": 158, "dramaId": 6699, "dramaTitle": "迷雾追凶",
//   "episodeId": 11701, "epNo": 3,
//   "unlockType": "COIN" | "VIP", "coinCost": 68, "createdAt": "..." }
//   ⚠️ VIP 观看**不写** episode_unlock，所以会员用户这里为空是正常的

// ── GET /users/1/ledger?page=1&pageSize=20 ──
// { "id": 209, "change": -68, "balanceAfter": 464,
//   "type": "UNLOCK" | "RECHARGE" | "REFUND" | "ADMIN_ADJUST",
//   "refType": "episode", "refId": 11701, "remark": null, "createdAt": "..." }
//   ⚠️ `type` 未知取值**原样透出**，服务端不做中文映射

// ── 不存在的用户 ──
// 上面**任何**一条 `:id` 路由（含 3 个只读子资源）都返回 `21202`，
// 而不是空列表 —— 否则界面显示「该用户暂无订单」，用户以为查到了，
// 实际是 id 打错了。

// ── PUT /users/1/coin   「补偿 100 金币」（阶段 2）──
{ "change": 100, "remark": "客诉补偿：播放异常" }

// ── PUT /users/1/vip    「补偿 7 天会员」（阶段 2）──
{ "days": 7, "remark": "客诉补偿" }
```

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `user` | 查、改（`status` / `vipExpireAt` / **`passwordHash`**） |
| `coin_account` | 查、改（补偿时） |
| `coin_ledger` | **增（必写）** |
| `vip_order` / `coin_order` | 只读 |
| `episode_unlock` | 只读 |
| `admin_operation_log` | 全部写操作记日志 |

## 四、依赖

- `b01-auth`（`AdminAuthGuard` + `@RequireRole(SUPER_ADMIN)`）

---

## 五、关键实现要点

### 5.1 封禁必须立即生效

`c01-auth` 的 `UserAuthGuard` 每次请求都校验 `user.status`，
所以封禁后该用户的**下一个请求**就会被拒（`20004`）。

**但要注意**：本模块封禁时，**不需要**也无法「踢下线」——
无状态 JWT 没有会话表。只要守卫在每次请求时回查数据库，效果就等价于立即生效。

> ⚠️ 如果为性能把 `user` 缓存进 Redis，**封禁时必须主动清除该缓存**，
> 否则会出现「封了但还能用」的严重问题。MVP 建议不缓存用户对象。

### 5.2 手动调整金币必须写流水，且走事务

管理员补偿金币**不是**直接改 `coin_account.balance`：

```ts
await prisma.$transaction(async (tx) => {
  const account = await tx.coinAccount.update({
    where: { userId },
    data: { balance: { increment: change } },    // change 可正可负
  });
  if (account.balance < 0) throw new BizException(21201);  // 扣成负数要拦

  await tx.coinLedger.create({
    data: {
      userId, change, balanceAfter: account.balance,
      type: 'ADMIN_ADJUST',
      refType: 'admin', refId: admin.id,
      remark,                                     // ← 必填，会展示给用户看
    },
  });
});
```

**`remark` 必填**。这条流水用户在自己的「金币明细」页能看到，
不写理由会让用户困惑「为什么多了 100 金币」。

> 扣减金币（`change < 0`）风险较高，建议在 Service 层加一道校验：
> `account.balance + change >= 0`，并用条件更新（同 `c07-trade` 5.4）。

### 5.3 VIP 补偿同样是「叠加」，且必须原子

```ts
// ❌ 读-算-写：补偿与用户自助续费并发时会丢天数
const base = user.vipExpireAt && user.vipExpireAt > now ? user.vipExpireAt : now;
await prisma.user.update({ where: { id: userId }, data: { vipExpireAt: addDays(base, days) } });
```

**必须用 SQL 原子叠加**（同 `c07-trade` 5.3）：

```ts
await prisma.$executeRaw`
  UPDATE user
     SET vip_expire_at = IF(
           vip_expire_at IS NOT NULL AND vip_expire_at > NOW(),
           DATE_ADD(vip_expire_at, INTERVAL ${days} DAY),
           DATE_ADD(NOW(), INTERVAL ${days} DAY)
         )
   WHERE id = ${userId}`;
```

**场景**：管理员正在给用户补偿 7 天，用户同时自己在买月卡 ——
两条读-算-写交错，其中一次的天数会凭空消失。

`days` 允许为负（撤销误发的会员），但要校验**结果不为负值**：

```sql
-- 扣减场景加一道保护
... WHERE id = ? AND DATE_ADD(vip_expire_at, INTERVAL ? DAY) > NOW()
-- affectedRows = 0 → 说明会把到期时间扣成过去，返回 21205
```

### 5.4 补偿操作要留审计

`admin_operation_log` 记录 `action: 'ADJUST_COIN' | 'ADJUST_VIP'`，
`detail` 里存 `{ change, days, remark }`。

**这是最容易被内部人滥用的功能**（给自己人刷金币/会员），
审计日志是唯一的追溯手段。建议在界面上也明确展示「此操作会被记录」。

### 5.5 列表查询要用索引友好的条件

`user` 表只有 `username` 和 `inviteCode` 两个唯一索引。按 `status` / `vipExpireAt`
筛选会全表扫描。MVP 数据量下可接受，但要注意：

- `keyword` 搜索限定在 `username` / `nickname`，且**前缀匹配优先**
- 列表默认按 `id DESC` 排序（走主键）
- `pageSize` 上限 100

数据量到十万级后，需要给 `(status, createdAt)` 加索引。

### 5.6 「是否 VIP」是计算字段，不是查询字段

```ts
// 不要 WHERE vip_expire_at IS NOT NULL 来筛 VIP
// 正确：WHERE vip_expire_at > NOW()
```

`isVip` 在响应里由服务端计算（`vipExpireAt > now`），
数据库里**没有** `isVip` 字段。

### 5.7 用户详情要聚合展示

详情页聚合了多张表的数据（余额、收藏数、历史数、订单数、解锁数）。
**直接用 `PrismaService` 查**，不要注入 `TradeService` / `InteractionService`
—— 跨模块只读聚合走数据层，避免依赖枢纽（同 `c02-account` 4 的约束）。

**已按此实现**：`getUserDetail` 一次 `findUnique` + 四个 `count` 并发，
不 import 任何其它业务模块的 Service。

### 5.8 封禁的请求体形状与幂等（实现时敲定）

原文档只写了「封禁 / 解封」，没规定请求体。**已定为与 `b02-account` 的
`UpdateStatusDto` 完全一致的 `{ status }`**：

```jsonc
PUT /users/1/status   { "status": "DISABLED" }   // 或 "ACTIVE"
```

理由：① **幂等** —— 无 body 的 toggle 会让重试翻转状态；`{ status }` 天然幂等，
重复封禁返回成功且不翻转；② **可审计** —— 日志 `detail.body` 里直接有目标状态。

`action` 沿用 `b02` 的 `TOGGLE_STATUS`，靠 `targetType: 'user'` 与后台账号区分。

### 5.9 订单接口的两表合并分页（实现时敲定）

`b05` 只写了「该用户的订单」，没说是 VIP 单还是金币单 —— **已定为两者合并**，
返回体带 `orderType` 判别字段（形状与 `b06` 的 `TradeOrderDetailVo` 对齐）。

⚠️ **不能「各查一页再拼」**：两张表各有自己的次序，拼接后全局次序是乱的，
翻到第 2 页会重复或漏行。正确做法利用了页码分页的性质：

> 全局第 `skip+1 … skip+take` 条，**必然落在各表单表前 `skip+take` 条之内**。

所以每张表各取前 `skip + take` 条，合并排序后再切 `[skip, skip+take)` ——
结果与「拉全量再切」逐条一致，内存只占 `O(skip + take)`，且不需要 raw SQL。

排序必须是**全序**：`createdAt DESC` → `orderNo DESC` → `orderType DESC`。
只按时间排的话，同一毫秒的两条次序不定，翻页会重复。

### 5.10 ⚠️ `isVip` 查询参数不能用 `@IsBoolean()` 裸接（踩过的坑）

全局管道开了 `enableImplicitConversion`，class-transformer 对 Boolean 走的是
**JS 的 `Boolean(value)`** —— 字符串 `'false'` 是非空字符串，于是：

| 传入 | 裸 `@IsBoolean()` 得到 | 后果 |
|---|---|---|
| `?isVip=false` | `true` | **筛选条件整个反过来** |
| `?isVip=0` | `true` | 同上 |
| `?isVip=`（前端清空筛选） | `false` | 悄悄筛成「只看非会员」 |
| `?isVip=abc` | `true` | 垃圾输入静默变成「只看会员」 |

而且 **`@Transform` 救不了**：隐式转换发生在自定义 transform **之前**。

**修法**：用 `common/dto/query-transforms.ts` 的 `OptionalBooleanQuery()`
（内部先 `@Type(() => String)` 让隐式转换不生效，再 `@Transform` 解析），
配合 `@IsBoolean()` 拒绝非法值。**两个装饰器绑在一个函数里**，
调用方没有「只加一半」的机会。

⚠️ 这个 bug **vitest 抓不到**（esbuild 不产出 `design:type` 元数据，
隐式转换不触发），只在 `nest build` 路径出现 —— 详见该函数的注释。

### 5.11 重置密码（实现时敲定）

C 端用户**没有**手机号 / 邮箱等验证手段，所以「忘记密码」只能由超管兜底：
超管指定一个新密码并转告用户。**没有**用户自助找回，也**没有**查看密码
（库里只有 bcrypt 哈希）。

```jsonc
PUT /users/1/password   { "password": "hg-2026-pwd" }
```

四条硬约束，每条都对应一类会静默出错的情况：

1. **写进去的必须是 bcrypt 哈希**，用 `common/constants/password-policy.ts`
   的 `BCRYPT_ROUNDS`，与 C 端注册、B 端建号共用同一份 cost。
2. **强度校验不在 DTO 里做**。写进 `@Matches()` 会被 `ValidationPipe` 拦成
   通用的 `10001 请求参数不合法`，操作者看不到「密码至少 8 位」。
   由 Service 调 `checkPassword()`，失败抛 `21206` + `passwordProblemMessage()`。
   ⚠️ **校验必须在哈希与写入之前** —— 弱密码不该产生任何写请求。
3. **`status` 条件写进 `UPDATE ... WHERE`，不要先读再判。**
   先 `findUnique` 再判 `DISABLED`、然后写，是两次独立往返：中间若并发执行了
   `PUT /:id/status {DISABLED}`，两个请求会**都成功** —— 用户最终是 DISABLED，
   但密码已经被改掉了（`b02` 的 `resetPassword` 实测 5/5 复现过同一课）。
   正确写法：

   ```ts
   const result = await prisma.user.updateMany({
     where: { id, status: 'ACTIVE' },   // ← 判断与写入是同一条语句
     data: { passwordHash },
   });
   if (result.count === 0) {
     const still = await prisma.user.findUnique({ where: { id }, select: { id: true } });
     if (!still) throw new BizException(21202);   // 被并发删除
     throw new BizException(21207);               // 被并发封禁（或本来就没解封）
   }
   ```

4. ⚠️ **重置密码 ≠ 止损，界面必须讲清楚。**
   无状态 JWT 无法主动失效 —— 重置**不会**终止该用户已签发的 token：
   C 端 access token 有效期 7 天，且能续签到**首次登录起 30 天**
   （`c01-auth` 的 `ses` 上限）。账号疑似被盗的正确操作是**封禁**：
   `UserAuthGuard` 每次请求回查 `status`，下一个请求即 `20004`。
   把重置渲染成安全处置手段，会让超管以为事件已控制住，而攻击者的 token
   还能用很久（同 `b02` §9）。

**已封禁的用户不允许重置**（`21207`）：封禁状态下就算改了密码也登不进来
（守卫先拦 `status`），但操作者会以为「已经帮用户处理好了」。
前端应当**提前置灰**按钮并提示「请先解封」（同 b02 对 `20305` 的处理）。

**审计**：`@LogAction({ action: 'RESET_PASSWORD', targetType: 'user' })`
（action 沿用 `b02`）。请求体里的 `password` 由 `OperationLogInterceptor`
按字段名脱敏成 `***`（`SENSITIVE_KEYS` 与 `/pass/i` 兜底模式都命中），
**明文不会进 `admin_operation_log`**。

⚠️ `user` 表**没有** `passwordChangedAt` 列（`b02` 的 `admin_user` 有），
所以「重置后强制改密」在 C 端没有载体 —— 不要往 `data` 里塞不存在的列名，
Prisma 会直接抛未知字段导致 500。

## 六、错误码（本模块占用 `21200-21299`）

| 码 | 含义 | 消费方 |
|---|---|---|
| `21201` | 调整后余额不能为负数 | ⏳ 阶段 2（补偿金币） |
| `21202` | 用户不存在 | ✅ 全部 `:id` 路由（含 3 个只读子资源 + 重置密码） |
| `21203` | 调整理由不能为空 | ⏳ 阶段 2 |
| `21204` | 调整数值不能为 0 | ⏳ 阶段 2 |
| `21205` | 调整后 VIP 到期时间不能为负数 | ⏳ 阶段 2 |
| `21206` | 密码强度不足 | ✅ 重置密码（`message` 是具体原因，如「密码不能全是数字」） |
| `21207` | 该用户已被封禁，请先解封再重置密码 | ✅ 重置密码 |

## 七、验收标准

**阶段一（已交付，逐条实测）**

> 重置密码那几条的**机器化版本**是 `test/admin-user.e2e-spec.ts`
> （真服务 + 真 MySQL：ADMIN→`20102`、旧密码失效/新密码可登录、
> `21206/21207/21202`、响应不回显密码、审计脱敏）。其余条目由
> `src/modules/admin/user/*.spec.ts` 的单测覆盖。

- [x] 封禁用户后，该用户**下一个请求**即被拒（`20004`），无需等待 token 过期
- [x] 封禁用户后，其订单、解锁记录、金币**全部保留**（不清理）
- [x] 解封后用户可正常登录，数据完好
- [x] 重复封禁 / 重复解封**幂等**（不翻转、不报错）
- [x] 封禁/解封在 `admin_operation_log` 有记录，含操作人 id 与目标 id
- [x] 用 `ADMIN`（非超管）角色访问本模块任意接口返回 `20102`
- [x] 不存在的用户访问任意 `:id` 路由返回 `21202`（**不是空列表**）
- [x] `isVip=true` 只返回未过期会员；`isVip=false` 含「从未开通」与「已过期」
- [x] `keyword` 与 `isVip` **同时生效**（各有一个 `OR`，必须由 `AND` 汇合）
- [x] 订单合并分页跨页无重复、无遗漏，`total` 为两表之和
- [x] 列表响应不含 `passwordHash`
- [x] 重置密码写进去的是 bcrypt 哈希（不是明文），且能用新密码 `compare` 通过
- [x] 重置密码的 `where` 带 `status: ACTIVE`；对已封禁用户返回 `21207` 且**一个字节都没写**
- [x] 弱密码（太短 / 全数字 / 超 72 字节）返回 `21206`，且**根本不发写请求**
- [x] 重置密码只改 `passwordHash` 一个字段（`user` 表没有 `passwordChangedAt`）
- [x] 重置密码在 `admin_operation_log` 有记录，且 `password` 已脱敏为 `***`
- [x] 重置密码**不会**让该用户已签发的 token 失效（旧 token 到期前仍可用）—— 界面已说明

**阶段二（补偿，未交付）**

- [ ] 补偿 100 金币后，`coin_account.balance` +100，`coin_ledger` 新增一条 `ADMIN_ADJUST`
- [ ] 补偿时 `remark` 为空返回 `21203`
- [ ] 用户在自己的「金币明细」页能看到这条补偿记录及理由
- [ ] 给剩余 10 天会员的用户补偿 7 天，到期时间变为 **17 天后**
- [ ] 尝试把余额扣成负数返回 `21201`，且**余额未变**（事务回滚）

## 八、待确认

1. **是否需要给用户发站内信/推送通知补偿结果？** MVP 不做，靠用户自己看流水
2. **是否需要「批量封禁」？**（如清理批量注册的号）MVP 只做单个
3. **重置密码后是否要通知用户？** 当前只能由超管线下转告。发短信/推送需要
   手机号或推送凭证，属产品决策（`b06` 也没有通知通道）

## 九、与前端的分工（`hg_admin`）

规格见 [`hg_admin/docs/specs/account_users.yaml`](../../hg_admin/docs/specs/account_users.yaml)
（页面 `/#/account/users`）。前端接入点三处：

- 路由：`/account/users`，**`meta.roles: ["SUPER_ADMIN"]` 必须写在叶子上**
- 能力项：`src/utils/capability.ts` 新增 `userManage: { perms: ["user:manage"] }`
- i18n：`menus.pureUsers`（漏加会显示原始 key 且不报错）

**重置密码（2026-10-13 追加）**：`PUT /users/:id/password`
（`src/api/admin-user.ts` 的 `resetUserPassword`）。前端要做三件事：

1. 操作列加「重置密码」，**行 `status !== 'ACTIVE'` 时置灰** + 提示「请先解封」
   （省一次注定失败的往返，也让规则可见）
2. 弹窗必须写明「重置**不会**让该用户已登录的会话失效，旧 token 到期前仍可用；
   疑似被盗请改用封禁」—— 与 b02 的重置弹窗同一口径
3. `21206` 落到密码字段上（不是弹一条通用 toast），`21202` / `21207` 走 toast

⚠️ 前端的弹窗会**预填一个合规的默认密码**（`hg_admin/src/utils/password.ts`，
12 位、含字母与数字、剔除 `0/O/1/l/I` 等口头转告必错的字符），操作者可以直接用、
也可以改成自己的。**这不改变「密码由超管指定、服务端不生成不回显」的契约**：
生成发生在浏览器里，值就在输入框里可见可改，保存后系统里再也看不到它；
服务端依旧只做「校验强度 + 存哈希」，不生成、不下发、不记录。

⚠️ 前端分页器读 **`data.page`**，不是 `currentPage`。

