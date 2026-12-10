# b09 · AdminIncomeModule（toB 创作者收入 · 只读）

> 前缀 `/api/admin/income` · 目录 `src/modules/admin/income/`
> **受众：`CREATOR`（只看自己）+ `SUPER_ADMIN`（看全站）**
> ⚠️ `ADMIN` 于 2026-10-13 被移出（「ADMIN 不看资金聚合」，`stats:revenue`）——
> 见 §二 与 `permissions.ts` 的 `STATS_REVENUE`
>
> 由来：2026-10-12 产品口径 —— 「创作者在后台只能管理剧，看不到自己的收入」。
> 产品当场拍板：**只读「概览 + 按剧明细」**、口径**只算金币解锁**，
> 不做结算单、不做提现（资金合规，见 `c07-trade.md` §一）。

## 一、职责边界

**做**：按**金币解锁**统计创作者收入 —— 全局概览 + 按剧明细，只读。

**不做**：

- ❌ **结算与提现**：没有结算单、没有周期、没有状态流转、不打款。提现涉及资金合规，本期明确不做。
- ❌ **VIP 会员收入**：VIP 是**平台级**收入，`vip_order` 没有剧/创作者维度，无法归属（见 5.2）。
- ❌ **充值实收分摊**：不按「这笔充值最终解锁了哪些剧」回溯分摊。口径是**账面折算**（见 5.3）。
- ❌ **改任何数据**：本模块**没有写方法**，也没有任何 `POST` / `PUT` / `DELETE` 路由。
- ❌ **导出**：本期不做 CSV / Excel 导出。
- ❌ **看别人的账（对 `CREATOR` 而言）**：入参里**没有** `creatorId`，也不能加（见 5.4）。

## 二、接口清单

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/income/overview` | `CREATOR` / `SUPER_ADMIN` | 收入概览（区间 + 累计） |
| GET | `/api/admin/income/dramas` | 同上 | 按剧收入明细（页码分页，按收入降序） |

> ⚠️ **类级 `@RequireRole(SUPER_ADMIN, CREATOR)`** —— `ADMIN` 访问两条路由
> 都是 `20102`（2026-10-13 裁定：ADMIN 不看资金聚合）。这是**资金边界**
> 的一部分，与 `b06 /trade/stats`、`b08` 看板的资金字段三处必须同时成立；
> 完整清单见 `common/constants/permissions.ts` 的 `STATS_REVENUE`。
>
> ⚠️ **归属隔离不在这里做**：守卫只决定「能不能进」，`CREATOR` 只看自己
> 由 Service 的 `scopeWhere` 保证（`role === CREATOR ? 自己 : 全站`）。
> 现在能进来的「非 CREATOR」只剩超管 —— 改受众时必须同时改这两处。

两条都只接受 `startDate` / `endDate`（可省略，省略 = 全量），`/dramas` 另接受 `page` / `pageSize`。

```jsonc
// GET /api/admin/income/overview?startDate=2026-10-01&endDate=2026-10-12
// → 创作者看到的是自己名下剧；超管看到的是全站
{
  "code": 0,
  "message": "success",
  "data": {
    "revenueCents": 3800,       // 区间收入（分）
    "unlockCount": 10,          // 区间解锁笔数
    "payerCount": 4,            // 区间去重解锁用户数
    "dramaCount": 3,            // 区间内产生过收入的剧数
    "totalRevenueCents": 15200, // 累计收入（分），不受区间影响
    "coinPerYuan": 10,          // 折算参数回显：1 元 = 10 金币
    "basis": "EPISODE_UNLOCK"   // 口径标识（固定值）
  }
}

// GET /api/admin/income/dramas?page=1&pageSize=20&startDate=&endDate=
{
  "code": 0,
  "message": "success",
  "data": {
    "list": [
      {
        "dramaId": 4485,
        "title": "你好少年",
        "cover": "https://.../cover.jpg",
        "creatorId": 3,
        "creatorNickname": "创作者甲",
        "shelfStatus": "ONLINE",   // 收入与它无关，只是提示；见 5.5
        "unlockCount": 8,
        "coinCost": 304,           // 金币合计（**金币数，不是钱**）
        "revenueCents": 3040,      // 折算收入（分）
        "lastUnlockAt": "2026-10-11T09:12:33.000Z"
      }
    ],
    "total": 3,
    "page": 1,
    "pageSize": 20
  }
}
```

## 三、涉及数据表

| 表 | 用途 |
|---|---|
| `episode_unlock` | **唯一数据源**：`coin_cost`（解锁时的金币花费快照）+ `created_at`（区间口径） |
| `drama` | 归属（`creator_id`）、标题 / 封面、**当前**上架状态 |
| `admin_user` | 创作者的展示名（`nickname`，不是登录名 `username`） |
| `sys_config` | `coin_per_yuan`（金币单价，写操作走 b08，本模块只读） |

## 四、依赖

- `PrismaService`（`@Global`）、`SysConfigService`（`common/config`，读 `coin_per_yuan`）
- 鉴权由全局 `AdminAuthGuard` + `RolesGuard` 承担
- 权限串：`CREATOR` → `stats:own`、`SUPER_ADMIN` → `stats:revenue`
  （`common/constants/permissions.ts`）。
  ⚠️ `stats:own` 此前没有任何消费方，本模块是它的第一个使用者；
  `stats:revenue` 于 2026-10-13 拆出来后同时被 `b06` / `b08` 使用。
- 日期区间行为复用 `common/dto/query-transforms.ts` 的 `dateRange()`
  （`endDate` 含当天那条边界与 `b06` 共用一份实现 —— 不要在业务模块里重建副本）

## 五、关键实现要点

### 5.1 收入公式（本模块的全部）

```
revenueCents = floor( SUM(episode_unlock.coin_cost) × 100 ÷ coin_per_yuan )
```

- **只统计 `unlockType = 'COIN'`**。VIP 权益放行**不写** `episode_unlock`
  （见 `schema.prisma` 的 `EpisodeUnlock` 模型注释），显式过滤是为了
  将来真有 VIP 行写进来时**不会被算成创作者收入**。
- **先合计、再折算一次**。逐条 `floor` 再累加会各扔掉一次小数，
  1000 条解锁能丢掉几十金币对应的钱，而且**概览与明细会互相对不上**
  （一个按合计、一个按逐条）—— 两个数单看都"合理"，这才是最难查的。
- **向下取整**：单位是分，宁可少算一分也不虚报。

### 5.2 为什么 VIP 收入不进创作者账

`vip_order` / `coin_order` 只有 `userId` + `planId` + `amountCents`，
**没有 `dramaId`**。VIP 是「平台通看」的权益，一个会员可能看了 20 部剧，
把 100 元按什么比例分给谁，是一个**产品与法务决策**（观看时长？解锁集数？
还是有保底分成？）。本期不做这个分摊 —— 要做得先定规则，再改本文档。

### 5.3 口径是「账面折算」，不是「实收」

`coin_per_yuan` 是**充值汇率**（seed：1 元 = 10 金币）。而充值套餐带赠送
（`coin_order.coin_amount` 是含赠送的到账金币），所以：

> 赠送越多，按统一单价折算出来的「收入」越**高于**平台实收。

**这是已知且被接受的近似** —— 它的好处是**无需回溯**：每笔解锁在发生时
就通过 `coin_cost` 快照定价，规则的改动不会让历史数字漂移。
真要对账请用 `b06` 的 `/trade/stats`（那里是订单实收）。

⚠️ **当前支付渠道只有 `MOCK`**（`enum PayChannel { MOCK }`），所以这些数字
是**模拟账**。它的用途是「把页面与口径先跑通」；接真支付后公式不变，数值才变成真钱。

### 5.4 归属隔离（本模块唯一的安全边界）

```ts
// AdminIncomeService.scopeWhere —— 所有查询的唯一构造点
{
  unlockType: 'COIN',
  ...(range ? { createdAt: range } : {}),
  ...(admin.role === AdminRole.CREATOR ? { drama: { creatorId: admin.id } } : {}),
}
```

三条纪律：

1. **隔离条件合并进 `where`，不是查出来再 `if`** —— 后者的典型事故是
   「某个接口漏写一次判断」，而查询只会越来越多。
2. **接口没有 `creatorId` 入参，也不能加**。一旦有，创作者改个 URL 就能看别人的账，
   隔离就从「结构保证」退化成「靠记得校验」。`ValidationPipe` 的 `whitelist: true`
   会把 URL 上多出来的字段直接剥掉，但**不要依赖它兜底**。
3. **「累计」那次查询也必须带隔离**（它只是不带区间，不是不带范围）。
   漏了它就是「创作者看到全站累计」，而接口照常 200。
   单测里有一条专门断这个（`admin-income.service.spec.ts` 的归属隔离组）。

### 5.5 收入不随剧下架 / 状态变化回退

`episode_unlock` 无软删、无状态：解锁永久有效。所以：

- 本模块**不按 `shelfStatus` / `auditStatus` 过滤**，只在明细里**回显当前上架状态**，
  让运营自己看出「这部剧已下架但仍有历史收入」。
- **退款本期不做**（`c07` §一，`CoinLedgerType.REFUND` 只是枚举保留）。
  真做退款时，数据源必须改成 `coin_ledger`（从流水扣减），
  那时的口径与现在**不同** —— 别照抄 5.1 的公式。

### 5.6 性能：MVP 直接聚合，不建汇总表

与 `b06` §5.5 同一判断。按剧聚合的**排序与分页在内存里做**（组数 = 产生过
收入的剧数，量级远小于解锁行数）；`groupBy` 的 `skip`/`take` 要配
`orderBy` 且排序键不能是聚合值，而这里恰好要按**收入降序**排。

次序必须**稳定**：金额相同按 `dramaId` 升序，否则翻页会漏行 / 重复
（这是 `admin-trade` 也登记过的同一类坑）。

涨到十万级解锁后要加 `daily_stats` 汇总表，但**接口形态（区间 + 分页）不变**，
换实现不影响前端。

## 六、错误码

本模块占用 **`21600-21699`**（已在 `00-OVERVIEW.md` 的错误码分段表登记）。

⚠️ **区间内刻意没有码值**：两条路由都是只读聚合，入参只有两个可选日期，
形态非法由全局管道报 `10001`；「区间内没有数据」是**空列表**而不是错误 ——
与 `b06` 的 `/stats` 保持一致。真正需要时（例如将来做结算单状态流转）再补，
**码位不预支、不回收**。

## 七、验收标准

1. **归属**：`creator123` 登录调 `/overview`，`revenueCents` 等于
   「自己名下剧的解锁金币合计 × 10」；把 URL 改成 `?creatorId=<别人的 id>` 后
   **数字不变**（字段被 `whitelist` 剥掉，且 Service 不读它）。
2. **全站**：超管调同一接口，数字 = 全部创作者之和；明细里能看到 `creatorNickname`。
   ⚠️ `ADMIN` 调同一接口 → `20102`（资金聚合仅超管）。
3. **口径**：`unlockType = 'VIP'` 的行（若人为插一条）**不进**任何数字。
4. **区间**：`endDate=2026-10-12` 时，昨天 23:59 的解锁**算在内**、明天 00:01 的不算。
5. **一致性**：`/dramas` 各剧 `revenueCents` 之和 == `/overview` 的 `revenueCents`
   （同一区间）—— 这条是「先合计再折算」的哨兵。
6. **只读**：对两条路由发 POST / PUT / DELETE → `404` + `10002`。
7. **越权**：用 C 端 token（`JWT_SECRET_C` 签发）访问 → `20003`。
8. **单测**：`npx vitest run src/modules/admin/income` 全绿
   （折算纯函数、归属隔离、口径、区间端点、稳定排序、分页、空库不空查）。

## 八、待确认

1. **分成比例**：现在等于「100% 折算值归创作者」。平台是否抽成、抽多少 ——
   产品/法务未定。定了之后只改 `coinToCents` 的前置系数 + 本文档 5.1。
2. **结算周期与可见性**：现在创作者**即时**看到全部收入，没有「T+N 结算中」的概念。
   真做结算时必须拆成「已结算 / 待结算」，并新增结算单表。
3. **`coin_per_yuan` 变更的历史一致性**：政策是「按当前单价折算历史解锁」。
   改了单价，历史数字会跟着变（因为没存折算快照）。
   若要冻结，需要在解锁时记 `revenue_cents` 快照 —— 那是一次 schema 变更。
