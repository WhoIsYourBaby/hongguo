# c07 · TradeModule（toC 交易与钱包）

> 前缀 `/api/user/trade` · 目录 `src/modules/user/trade/`
> **MVP 用 mock 支付，但订单状态机必须是真的**

## 一、职责边界

**做**：VIP 套餐/金币档位展示、下单、mock 支付、发货、金币账户与流水、单集解锁。

**不做**：
- ❌ 真实支付渠道（微信/支付宝）—— MVP 用 mock，接口形态为将来预留
- ❌ 退款（MVP 不做，`CoinLedgerType.REFUND` 枚举保留备用）
- ❌ 订单管理后台（属于 `b06-trade`）
- ❌ 播放判定（属于 `c05-play`，本模块只负责**扣费解锁**）

## 二、接口清单

### 商品

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/user/trade/vip-plans` | VIP 套餐列表 |
| GET | `/api/user/trade/coin-plans` | 金币充值档位 |

### 订单

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/user/trade/vip-orders` | 创建 VIP 订单 `{ planId }` |
| POST | `/api/user/trade/coin-orders` | 创建金币订单 `{ planId }` |
| POST | `/api/user/trade/orders/:orderNo/mock-pay` | **【mock】支付成功** |
| GET | `/api/user/trade/orders` | 我的订单列表 `?type=VIP\|COIN&page=1&pageSize=20` |

### 钱包

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/user/trade/coin-account` | 金币余额（返回单个对象，无参数） |
| GET | `/api/user/trade/coin-ledger` | 金币流水 `?type=&page=1&pageSize=20` |
| POST | `/api/user/trade/unlock` | **用金币解锁单集** `{ episodeId }` |

```jsonc
// POST /vip-orders      → { "code": 0, "data": { "orderNo": "V20260928153012A1B2", "amountCents": 10000, "days": 30, "status": "CREATED" } }
// POST /coin-orders     → { "code": 0, "data": { "orderNo": "C20260928153012A1B2", "amountCents": 6000, "coinAmount": 600, "status": "CREATED" } }
// POST /orders/:no/mock-pay → { "code": 0, "data": { "status": "PAID", "vipExpireAt": "2026-10-28T..." } }
// POST /unlock          → { "code": 0, "data": { "unlocked": true, "coinCost": 8, "balance": 592 } }
```

> ⚠️ **勘误（2026-10-06，S2-1 实施时补齐）**：上面两条「创建订单」的示例原先**漏了 `days` / `coinAmount`**。
> 这两个字段是 App 规格明确需要的（`hg_app/docs/specs/trade_vip_plans.yaml:66` 要 `days`、
> `trade_coin_recharge.yaml` 要金币数量），且都是 schema 上的**快照列**（下单时从套餐抄进订单），
> 不是新造字段。创建订单是**契约超集**：客户端拿得到就不必再回查套餐。
> `mock-pay` 仍**严格只回** `{status, vipExpireAt}` —— 充值后 App 按
> `trade_coin_recharge.yaml:67` 再调 `GET /coin-account` 刷余额，**响应里不塞余额**（职责更干净）。

### 2.1 订单列表 / 金币流水（S0-3 字段级契约）

> 字段的唯一事实来源是 `prisma/schema.prisma`。订单是**一张逻辑列表里混两类表**
> （`vip_order` / `coin_order`），所以每条带一个派生的 `orderType` 判别字段；
> 该类型不适用的字段**显式给 `null`，不省略**（s00-common 8.1）。

```jsonc
// GET /orders?type=VIP&page=1&pageSize=20
//   type     可选，`VIP` | `COIN`；缺省 = 两类都返回（混排，统一按 `createdAt` DESC）
//   page     可选，默认 1，越界**夹取**（不是报错）
//   pageSize 可选，默认 20、上限 100，超出夹取
// → { "code": 0, "data": { "list": [
//     { "orderNo": "V20260928153012A1B2", "orderType": "VIP",
//       "planId": 1, "planName": "会员月卡",
//       "amountCents": 10000, "status": "PAID", "payChannel": "MOCK",
//       "paidAt": "2026-09-28T07:31:02.000Z", "createdAt": "2026-09-28T07:30:12.000Z",
//       "days": 30,
//       "startAt": "2026-09-28T07:31:02.000Z", "endAt": "2026-10-28T07:31:02.000Z",
//       "coinAmount": null },
//     { "orderNo": "C20260928160001C3D4", "orderType": "COIN",
//       "planId": 2, "planName": "600 金币",
//       "amountCents": 6000, "status": "CREATED", "payChannel": "MOCK",
//       "paidAt": null, "createdAt": "2026-09-28T08:00:01.000Z",
//       "days": null, "startAt": null, "endAt": null,
//       "coinAmount": 600 } ],
//   "total": 42, "page": 1, "pageSize": 20 } }
// 排序：`createdAt DESC`（服务端保证，客户端不重排）
// 金额 `amountCents` 单位是**分**，App 展示需 /100

// GET /coin-ledger?type=UNLOCK&page=1&pageSize=20
//   type     可选，取值**逐字来自 `CoinLedgerType`**：
//            RECHARGE | UNLOCK | REFUND | ADMIN_ADJUST（REFUND 枚举保留、MVP 不产生）
//   page / pageSize 同 `GET /orders`（默认 1 / 20，夹取，上限 100）
// → { "code": 0, "data": { "list": [
//     { "id": 88, "change": -8, "balanceAfter": 592, "type": "UNLOCK",
//       "refType": "episode", "refId": 12, "remark": null,
//       "createdAt": "2026-10-05T08:30:00.000Z" } ],
//   "total": 30, "page": 1, "pageSize": 20 } }
// 排序：`createdAt DESC`；`change` 正数入账、负数出账；`balanceAfter` 是该笔之后的余额快照
// 不返回 `userId`（永远是本人；`userId` 不进响应，避免客户端误用）
```

字段 ↔ `schema.prisma` 对照（订单，`vip_order` / `coin_order` 同名同义列）：

| 响应字段 | schema 出处 |
|---|---|
| `orderNo` | `vip_order.order_no` / `coin_order.order_no` |
| `orderType` | **派生字段**（无对应列）：行来自 `vip_order` → `"VIP"`，来自 `coin_order` → `"COIN"`（拼写与 `UnlockType` 的 `VIP`/`COIN` 一致） |
| `planId` | `vip_order.plan_id` / `coin_order.plan_id` |
| `planName` | `vip_plan.name` / `coin_plan.name`（join；同后台 `b06-trade` 的 `planName`） |
| `amountCents` | `vip_order.amount_cents` / `coin_order.amount_cents`（单位：分） |
| `status` | `vip_order.status` / `coin_order.status`（`OrderStatus`：`CREATED`/`PAID`/`CANCELLED`） |
| `payChannel` | `vip_order.pay_channel` / `coin_order.pay_channel`（`PayChannel`：MVP 只有 `MOCK`） |
| `paidAt` | `vip_order.paid_at` / `coin_order.paid_at`（未支付为 `null`） |
| `createdAt` | `vip_order.created_at` / `coin_order.created_at` |
| `days` | `vip_order.days`（下单时快照）；**金币订单恒为 `null`** |
| `startAt` / `endAt` | `vip_order.start_at` / `vip_order.end_at`（发货后回写）；**金币订单恒为 `null`** |
| `coinAmount` | `coin_order.coin_amount`（含赠送的到账金币）；**VIP 订单恒为 `null`** |

字段 ↔ `schema.prisma` 对照（流水，`coin_ledger`）：

| 响应字段 | schema 出处 |
|---|---|
| `id` | `coin_ledger.id` |
| `change` | `coin_ledger.change`（正数入账 / 负数出账） |
| `balanceAfter` | `coin_ledger.balance_after` |
| `type` | `coin_ledger.type`（`CoinLedgerType` 四个值逐字） |
| `refType` | `coin_ledger.ref_type`（`VarChar(32)`，**schema 无枚举约束**；文档中确证的取值只有 `UNLOCK` → `"episode"`，见 5.4） |
| `refId` | `coin_ledger.ref_id`（配合 `refType` 定位业务对象；`UNLOCK` 时是 `episodeId`） |
| `remark` | `coin_ledger.remark` |
| `createdAt` | `coin_ledger.created_at` |

```jsonc
// GET /coin-account        ← 需登录，无请求参数（返回单个对象，不是数组）
// → { "code": 0, "data": { "balance": 592, "totalRecharged": 600, "totalConsumed": 8 } }
// 字段 ← coin_account.balance / total_recharged / total_consumed
// 账户行在 c01-auth 注册时创建，本接口只读；`userId` / `updatedAt` 不进响应
```

> 范围说明：`04-backend-gap-tickets.md` 的 T0-3 只列了 `coin-ledger`，
> 但钱包页同时需要 `coin-account` —— 这里一并补齐，字段全部来自 `coin_account`，无凭空字段。

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `vip_plan` / `coin_plan` | 只读 |
| `vip_order` / `coin_order` | 增、改 |
| `coin_account` | **改**（充值发货 / 解锁扣费）。⚠️ 账户行在 `c01-auth` 注册时已创建，本模块**绝不 `create`**（会撞主键 `P2002`） |
| `coin_ledger` | 增（只增不改） |
| `episode_unlock` | 增 |
| `user` | 改（`vipExpireAt`） |
| `drama` / `drama_episode` | 只读（取价格） |

## 四、依赖

- `c01-auth`（`UserAuthGuard`）
- `common/access/can-play.ts`（解锁前判断「是否已经能播」）

---

## 五、关键实现要点

### 5.1 ⚠️ mock 支付 ≠ 跳过订单状态机

**这是本模块最重要的一条。** 错误做法：

```ts
// ❌ 点一下直接给 VIP —— 接真支付时这一整块要重写
@Post('buy-vip')
async buyVip(@CurrentUser() user) {
  await prisma.user.update({ data: { vipExpireAt: addDays(30) } });
  return { ok: true };
}
```

正确做法：**完整走订单状态机** `CREATED → PAID → 发货`，
mock 只是把「调起微信支付」换成「一个直接返回成功的接口」。

```
创建订单              POST /vip-orders          → CREATED
  ↓
【mock】触发支付       POST /orders/:no/mock-pay
  ↓                    （真支付时这里换成：前端调起 SDK，用户付款）
发货                  fulfillVipOrder(order)   → PAID + 延长 VIP
```

**关键设计**：把「发货」抽成一个**独立方法**，mock 接口和未来的真实支付回调
**调用同一个方法**。接真支付时，只需要：

1. 新增 `POST /api/user/trade/pay-callback/wechat`（验签后调 `fulfillVipOrder`）
2. 把 `POST /orders/:no/mock-pay` 下线

**其余代码一行不用改。**

```ts
// 发货：mock 和真实回调共用
private async fulfillVipOrder(orderNo: string, payChannel: PayChannel) { ... }
```

### 5.2 发货必须幂等，**且与状态推进在同一事务**

支付回调会被重复投递（微信/支付宝都会重试）。同一个 `orderNo` 只能发货一次。

#### ⚠️ 先看一个会丢单的写法

```ts
// ❌ 错误：状态推进独立提交，发货是另一个操作
const result = await prisma.vipOrder.updateMany({
  where: { orderNo, status: 'CREATED' },
  data: { status: 'PAID', paidAt: new Date(), payChannel },
});
if (result.count === 0) return this.findOrder(orderNo);
await this.extendVip(order.userId, order.days);   // ← 这里抛异常会怎样？
```

`extendVip` 失败时：订单已经是 `PAID` 了，但 VIP **没延长**。
回调重试时 `count === 0` 直接 return —— **这一单永远不会补发**。
用户付了钱，权益没到账，且系统里查不出异常。这是典型的丢单。

「先推进状态再发货」防住了**重复发货**，但没防住**推进成功、发货失败**。

#### ✅ 正确写法：状态推进 + 发货放同一个事务

```ts
private async fulfillVipOrder(orderNo: string, payChannel: PayChannel) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.vipOrder.findUniqueOrThrow({ where: { orderNo } });

    // 1) 条件推进状态：只有 CREATED 才能推进
    const advanced = await tx.vipOrder.updateMany({
      where: { orderNo, status: 'CREATED' },
      data: { status: 'PAID', paidAt: new Date(), payChannel },
    });
    if (advanced.count === 0) {
      return tx.vipOrder.findUniqueOrThrow({ where: { orderNo } });  // 已处理，幂等返回
    }

    // 2) 发货：延长 VIP —— 必须用 5.3 的原子 SQL
    //    ⚠️ 不能「读 vipExpireAt → 应用层加天数 → 写回」：
    //       两台设备并发支付时两个事务会读到同一个旧值，后写覆盖先写，丢天数
    //    ⚠️⚠️ 时间函数必须用 `UTC_TIMESTAMP()`，**不是 `NOW()`** —— 见 5.3 的时区陷阱说明
    await tx.$executeRaw`
      UPDATE user
         SET vip_expire_at = IF(
               vip_expire_at IS NOT NULL AND vip_expire_at > UTC_TIMESTAMP(),
               DATE_ADD(vip_expire_at, INTERVAL ${order.days} DAY),
               DATE_ADD(UTC_TIMESTAMP(), INTERVAL ${order.days} DAY)
             )
       WHERE id = ${order.userId}`;

    // 3) 回读实际生效区间写入订单（供对账用，允许毫秒级偏差）
    const user = await tx.user.findUniqueOrThrow({ where: { id: order.userId } });
    const endAt = user.vipExpireAt!;
    const startAt = new Date(endAt.getTime() - order.days * 86_400_000);

    await tx.vipOrder.update({ where: { orderNo }, data: { startAt, endAt } });

    return { ...order, status: 'PAID', startAt, endAt };
  });
}
```

> **为什么 `startAt` 用减法回推而不是精确记录**：原子 SQL 只返回影响行数，
> 拿不到「延长前的值」。`startAt` 仅用于对账展示，差值不超过一天不影响任何判定。
> 真正决定权益的是 `user.vipExpireAt`，它由 SQL 精确维护。

**两个要点缺一不可**：

1. **状态推进用条件更新**（`where: { status: 'CREATED' }` + 检查 `count`）→ 防重复发货
2. **推进与发货在同一事务** → 发货失败则状态回滚，回调重试时能重新走完整流程

> **金币订单必须用同样的模式**，且必须写清楚：
> 事务内完成 ①推进订单状态 ②增加 `coin_account.balance` ③写 `coin_ledger`（`type: RECHARGE`）。
> 三者必须原子 —— 只加钱不写流水会导致对账时对不上，只写流水不加钱是更严重的 bug。

**mock 支付与真实支付共用这个方法**（见 5.1），所以这个事务的严谨性直接决定了
将来接真支付时会不会丢单。

### 5.3 VIP 续费是**叠加**，不是重置

```ts
// ✅ 未过期的会员续费，从现有到期时间往后加
const base = user.vipExpireAt && user.vipExpireAt > now ? user.vipExpireAt : now;
const newExpireAt = addDays(base, order.days);
```

写成 `addDays(now, days)` 会让老会员续费时**白白损失剩余天数**，是典型客诉来源。

订单表要记录本次生效区间（`startAt` / `endAt`），便于对账和排查。

#### ⚠️ 并发续费必须防丢天数

上面的写法是**读 → 算 → 写**。两台设备同时支付两笔月卡订单：

```
请求 A 读到 vipExpireAt = 10-01
请求 B 读到 vipExpireAt = 10-01        ← 同一个值
请求 A 写回 10-31
请求 B 写回 10-31                      ← 覆盖了 A，30 天凭空消失
```

**两个解法，任选其一**：

**方案 1：SQL 原子叠加（推荐，无需显式锁）**

> ⚠️⚠️ **时区陷阱（2026-10-06 S2-1 实测踩到并修正）**：下面用的是 **`UTC_TIMESTAMP()`**，
> **不要写 `NOW()`**。本库 `@@session.time_zone = SYSTEM`（**+08:00**），`NOW()` 返回的是
> **本地墙上时间**；而 `user.vip_expire_at` 列按 **UTC 墙上时间**存取（Prisma 全链路如此）。
> 用 `NOW()` 写进去的值会比真实时刻**快 8 小时** —— 实测「现在 + 30 天」变成 **+30 天 8 小时**。
> 任何复用本 SQL 的地方（如 b05 的 VIP 补偿）都要同样改成 `UTC_TIMESTAMP()`。

```ts
await tx.$executeRaw`
  UPDATE user
     SET vip_expire_at = IF(
           vip_expire_at IS NOT NULL AND vip_expire_at > UTC_TIMESTAMP(),
           DATE_ADD(vip_expire_at, INTERVAL ${days} DAY),
           DATE_ADD(UTC_TIMESTAMP(), INTERVAL ${days} DAY)
         )
   WHERE id = ${userId}`;
```

**方案 2：事务内锁行**

```ts
const [user] = await tx.$queryRaw`
  SELECT * FROM user WHERE id = ${userId} FOR UPDATE`;
const base = user.vipExpireAt && user.vipExpireAt > now ? user.vipExpireAt : now;
await tx.user.update({ where: { id: userId }, data: { vipExpireAt: addDays(base, days) } });
```

**`b05-user` 的管理员 VIP 补偿必须用同一套原子写法** —— 补偿与用户自助续费
可能同时发生，同样会丢天数。

### 5.4 ⚠️ 金币扣费必须在一个事务里，且用条件更新防负余额

```ts
await prisma.$transaction(async (tx) => {
  // 1) 条件扣款：余额不足时 affectedRows = 0，天然防并发超扣
  const deducted = await tx.$executeRaw`
    UPDATE coin_account
       SET balance = balance - ${price}, total_consumed = total_consumed + ${price}
     WHERE user_id = ${userId} AND balance >= ${price}`;
  if (deducted === 0) throw new BizException(21001);   // 余额不足

  // 2) 写流水（含扣款后余额）
  const account = await tx.coinAccount.findUnique({ where: { userId } });
  await tx.coinLedger.create({
    data: { userId, change: -price, balanceAfter: account!.balance,
            type: 'UNLOCK', refType: 'episode', refId: episodeId },
  });

  // 3) 写解锁记录
  await tx.episodeUnlock.create({
    data: { userId, dramaId, episodeId, unlockType: 'COIN', coinCost: price },
  });
});
```

三个要点：

- **不能先 `findUnique` 查余额再判断**——并发下两个请求都读到 600，
  都认为够扣，结果余额变成 584 而实际扣了两次。必须用 SQL 层的条件更新。
- **`episode_unlock` 的 `UNIQUE(userId, episodeId)` 是最后一道兜底**。
  并发重复解锁时，第二条会抛 `P2002`，整个事务回滚，钱不会白扣。
  要捕获 `P2002` 转成 `21002`（已解锁）。
- **流水必须记 `balanceAfter`**，便于事后对账发现漂移。

### 5.5 解锁前必须做三重前置校验

```ts
// 1) 已经能播的，不要扣钱
//    判定顺序：已解锁过 → 免费集 → 会员且在 VIP 免费窗口内 → 会员且折后价为 0
if (canPlay(user, episode, unlockedIds, pricing)) {
  if (existingUnlock) return { unlocked: true, coinCost: 0, balance };  // 已解锁过，幂等返回
  if (episode.isFree) throw new BizException(21003);                    // 免费集无需购买
  // 走到这里只剩「会员福利」两种情况：
  //   ① 有效会员且 epNo <= vipFreeEpisodeCount（VIP 免费窗口）
  //   ② 会员 + 折后价为 0（含折后不足 1 金币）
  // 两者都**不扣费、不写 episode_unlock**，统一回 21004
  throw new BizException(21004);
}

// 2) 剧集 + 剧都必须可播（双层，同 c05-play 5.4）
//    剧集：shelfStatus='ONLINE' && auditStatus='APPROVED' && mediaStatus='READY'
//    剧  ：shelfStatus='ONLINE' && auditStatus='APPROVED'
//    任一不满足 → 21005
//    ⚠️ 只校验剧集级会导致「用户为已下架的剧付费」——资损 + 客诉

// 3) 价格以服务端为准：非会员 = 原价，会员 = 折后价（向下取整）
const price = coinPriceForUser(pricing, isVip(user));
//                                ↑ pricing = { episodePriceCoin, vipDiscount, vipFreeEpisodeCount }
```

> ⚠️ **顺序不能颠倒**（`existingUnlock` 必须在最前）：会员按折后价**买过**的集，
> `canPlay` 同样为 `true`；若把「会员免费」判在前面，这笔已扣费的解锁会被
> 误报成 `21004`「您是会员，可直接观看」，用户会以为没扣费。
>
> ⚠️ **`21004` 的新语义（2026-10 剧级会员折扣）**：只有
> **会员有效 且 折后价 = 0** 才走它。折后价 > 0 的会员与普通用户一样正常扣费
> （按 `floor(episodePriceCoin × vipDiscount / 10)`），并写
> `episode_unlock`（`unlockType = 'COIN'`、`coinCost` = 折后价快照）。
>
> ⚠️ **2026-10-28 三档定价后 `21004` 覆盖面扩大**：**有效会员且
> `epNo <= vipFreeEpisodeCount`（VIP 免费窗口）** 的解锁请求也走它 ——
> 窗口内不该产生任何 `episode_unlock` / `coin_ledger` 记录（VIP 到期就失效，
> 落记录等于白送）。解锁前置查询必须 select 出 `episode.epNo` 与
> `drama.vipFreeEpisodeCount`，否则 `canPlay` 会把窗口判成「不在窗口内」并扣费。
> 窗口用**集号**判定，与 `isFree`（由 `freeEpisodeCount` 派生）是两件事：
> 免费集走 `21003`，窗口内的会员集走 `21004`。

**绝不能接受客户端传入的价格**——那是把收银台交给用户。

### 5.6 下单时价格必须快照

```ts
await prisma.vipOrder.create({
  data: { orderNo, userId, planId, amountCents: plan.priceCents, days: plan.days },
  //                                 ↑ 快照，不是引用
});
```

套餐改价后，历史订单的金额和天数不能跟着变。同理 `coin_order.coinAmount`
和 `episode_unlock.coinCost` 都是快照。

### 5.7 订单号生成

```ts
// V + yyyyMMddHHmmss + 4位随机
const orderNo = `V${dayjs().format('YYYYMMDDHHmmss')}${randomInt(1000, 9999)}`;
```

`orderNo` 有唯一索引，冲突时重试即可。**不要用自增 id 当订单号**——
会暴露业务量，且容易被遍历。

### 5.8 订单只能由本人操作

```ts
const order = await prisma.vipOrder.findFirst({
  where: { orderNo, userId },        // ← userId 合并进条件
});
if (!order) throw new BizException(21006);
```

否则用户可以拿别人的订单号去支付/查询。

### 5.9 金币永不过期、不可提现、不可转赠

MVP 明确不做这三件事。这避免了资金合规问题。

`coin_ledger` 的四种类型中，**本模块**会产生两种：

| 类型 | 产生方 | 说明 |
|---|---|---|
| `RECHARGE` | **`c07-trade`** | 充值到账（发货事务内写入） |
| `UNLOCK` | **`c07-trade`** | 解锁扣费 |
| `ADMIN_ADJUST` | `b05-user` | **管理员补偿**（客诉处理），见 `b05-user` 5.2 |
| `REFUND` | — | 枚举保留，MVP 不产生 |

> ⚠️ 不要把 `ADMIN_ADJUST` 漏掉 —— 管理员补偿**必须**写流水，
> 否则用户的「金币明细」页会出现「余额莫名增加」的记录缺失，
> 且对账时无法解释余额差异。

## 六、错误码（本模块占用 `21000-21099`）

| 码 | 含义 |
|---|---|
| `21001` | 金币余额不足 |
| `21002` | 该剧集已解锁，请勿重复购买 |
| `21003` | 免费剧集无需解锁 |
| `21004` | 您是会员，可直接观看 |
| `21005` | 剧集不存在或已下架 |
| `21006` | 订单不存在或无权访问 |
| `21007` | 订单状态不允许此操作 |
| `21008` | 套餐不存在或已下架 |
| `21009` | 订单金额异常 |

> ⚠️ **`21004` 的适用范围（2026-10 剧级会员折扣 + 2026-10-28 三档定价）**：
> 文案字面仍是「您是会员，可直接观看」（与 `ERROR_MESSAGE[EC.UNLOCK_BY_VIP]`
> **逐字一致**），但它只在两种情况下抛出：
> ① **会员有效 且 `epNo <= vipFreeEpisodeCount`**（VIP 免费窗口）；
> ② **会员有效 且 折后价 = 0**（含折后不足 1 金币）。
> 折后价 > 0 且不在窗口内的会员走正常扣费链路（见 5.5），不再报这个码。

## 七、验收标准

- [ ] 创建订单后状态为 `CREATED`，`coin_account` **未变化**、`user.vipExpireAt` **未变化**
- [ ] 调 `mock-pay` 后状态变 `PAID`，VIP 到期时间正确延长
- [ ] **对同一订单连调 3 次 `mock-pay`，VIP 只延长一次**（幂等）
- [ ] 并发 10 次调同一订单的 `mock-pay`，VIP 只延长一次
- [ ] 老会员（剩余 10 天）续费 30 天，新到期时间是 **40 天后**，不是 30 天后
- [ ] 余额 600 时连点 3 次解锁同一集，只扣 **8** 金币，`coin_ledger` 只有 1 条
- [ ] 并发 10 次解锁同一集，只扣一次钱（`P2002` 生效）
- [ ] 余额 5 时解锁 8 金币的集，返回 `21001`，余额**不变**
- [ ] 解锁免费集返回 `21003`，不扣钱
- [ ] `vipDiscount = 0` 的剧，VIP 解锁付费集返回 `21004`，不扣钱、不写解锁记录
- [ ] `vipDiscount = 9`、定价 38 的剧，VIP 解锁 → 扣 **34**（34.2 截断），
      `episode_unlock.coinCost = 34`、`unlockType = 'COIN'`
- [ ] **折后价算出 0（如 8 × 1 折 = 0.8）的剧，VIP 解锁同样返回 `21004`，零写库**
- [ ] **三档定价 · VIP 免费窗口内**：`vipFreeEpisodeCount=4, vipDiscount=10,
      episodePriceCoin=88` 的剧，VIP 解锁 **epNo 3/4** → `21004`，
      `coin_account` 不变、`episode_unlock` 与 `coin_ledger` **零新增**
- [ ] **三档定价 · 窗口外**：同一部剧 VIP 解锁 **epNo 5** → 按折后价正常扣费
      （10 折 = 88）并写 `COIN` 解锁记录
- [ ] **窗口只对有效 VIP 生效**：非会员解锁窗口内的 epNo 3 → 按原价 88 正常扣费
- [ ] VIP 到期后解锁原窗口内的集 → 按折后价正常扣费（窗口实时失效，无历史白送）
- [ ] 解锁后 `c05-play` 的该集 `canPlay` 立即为 `true`
- [ ] 用别人的 `orderNo` 调 `mock-pay` 返回 `21006`
- [ ] 篡改请求体里的价格为 0，实际扣费仍按服务端的 `episodePriceCoin`
- [ ] `coin_ledger` 每条的 `balanceAfter` 与 `coin_account.balance` 对得上
- [ ] **在 `extendVip` 里人为抛异常 → 订单状态回滚为 `CREATED`、VIP 未变；再次调用 `mock-pay` 能正常完成发货**（S2 的核心断言）
- [ ] **金币订单同样：人为让 `coin_ledger` 写入失败 → 余额和订单状态都回滚**
- [ ] **并发 2 笔续费订单（同一用户）→ 最终 VIP 到期时间是 `原到期 + 60 天`，不是 `+ 30 天`**（防丢天数）
- [ ] 剧被下架后，用金币解锁该剧的集返回 `21005`，**余额不变**
- [ ] 充值 60 元后：订单 `PAID`、余额 +600、`coin_ledger` 新增一条 `RECHARGE`，三者一致

## 八、待确认

1. **是否需要「金币充值优惠档」？** `coin_plan.bonusCoin` 字段已预留，MVP 只有一档且 `bonusCoin=0`
2. **订单是否需要超时关闭？** mock 支付即时成功，暂无必要；接真支付后需加（如 30 分钟未支付自动关闭）
3. ~~**`RECHARGE` / `ADMIN_ADJUST` 流水的 `refType`/`refId` 该写什么？**~~
   ✅ **已定（2026-10-06，Lead 裁定）** —— 采用本条原先的建议值，`refType` 是 `VarChar(32)`、
   `refId` 是 **`Int?`**，所以 `refId` 用**主键 id**（不是 `orderNo` 字符串）：

   | 流水类型 | `refType` | `refId` |
   |---|---|---|
   | `UNLOCK` | `"episode"` | `episode.id` |
   | `RECHARGE` | `"coin_order"` | `coin_order.id` |
   | `ADMIN_ADJUST` | `"admin_operation_log"` | 操作日志 id（本期未实现，先把约定定死） |

   理由：① 这三个值本就是本条建议的，不是新造；② 不写 `null` 时 App 才能做
   「点金币流水跳到关联订单 / 关联剧集」的解析；③ **`refId` 是 Int，必须用主键 `id`** ——
   用 `orderNo`（字符串）会类型不匹配。
4. **是否需要按 `status` 筛选订单？** S0-3 只定义了 `type`（`VIP`/`COIN`）+ 分页；App 订单页不需要状态筛选。
