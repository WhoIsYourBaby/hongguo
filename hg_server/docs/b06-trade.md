# b06 · AdminTradeModule（toB 订单与套餐）

> 前缀 `/api/admin/trade` · 目录 `src/modules/admin/trade/`
> 订单查询：`ADMIN` 只读；**套餐配置（写）：仅 `SUPER_ADMIN`**；套餐**读**：`ADMIN+`（见 §二 的裁定说明）
> ⚠️ **收入聚合 `/stats`：仅 `SUPER_ADMIN`**（2026-10-13 裁定「ADMIN 不看资金聚合」，见 §二）

## 一、职责边界

**做**：订单查询与对账、VIP 套餐与金币档位的配置。

**不做**：
- ❌ 退款（MVP 不做，`CoinLedgerType.REFUND` 枚举保留备用）
- ❌ 代用户下单（用户端的事）
- ❌ 修改历史订单（订单是**只读凭证**，任何情况下都不改）

## 二、接口清单

### 订单

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/trade/vip-orders` | ADMIN+ | VIP 订单列表 |
| GET | `/api/admin/trade/coin-orders` | ADMIN+ | 金币订单列表 |
| GET | `/api/admin/trade/orders/:orderNo` | ADMIN+ | 订单详情 |
| GET | `/api/admin/trade/stats` | **SUPER_ADMIN** | 收入概览（**资金聚合**） |

> ⚠️ **`/stats` 是「资金聚合」，2026-10-13 起仅超管**（权限串 `stats:revenue`）。
> 实现方式是**方法级** `@RequireRole(SUPER_ADMIN)` 覆盖类级的
> `SUPER_ADMIN + ADMIN`（`RolesGuard` 用 `getAllAndOverride([handler, class])`）
> —— 类级不能去掉，否则订单三条会连 ADMIN 一起挡掉。
>
> **边界是「挡聚合、不挡明细」**：三条订单接口仍对 ADMIN 开放，客诉要按
> 订单号逐单核（看得到单笔金额）。残余风险：ADMIN 理论上能翻页自行加总
> —— 要彻底封死就得连 `order:read` 一起收回，那会让 ADMIN 无法处理订单
> 客诉，本期不取。同一裁定还落在 `b09 /income/*` 与 `b08` 看板的资金字段上
> （`permissions.ts` 的 `STATS_REVENUE` 有完整消费方清单）。

### 套餐配置

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/trade/vip-plans` | ADMIN+ | 套餐列表 |
| POST | `/api/admin/trade/vip-plans` | **SUPER_ADMIN** | 新增套餐 |
| PUT | `/api/admin/trade/vip-plans/:id` | **SUPER_ADMIN** | 编辑套餐 |
| PUT | `/api/admin/trade/vip-plans/:id/status` | **SUPER_ADMIN** | 启用 / 停用 |
| GET/POST/PUT | `/api/admin/trade/coin-plans[/:id]` | 读 ADMIN+ / 写 **SUPER_ADMIN** | 金币档位 |

> ⚠️ **本节的权限是「读给 ADMIN+、写仅超管」**（Lead 裁定 2026-10，消歧）：
> 模块头写的「套餐配置：仅 `SUPER_ADMIN`」指的是**配置（写）**。
> 依据：① 本表逐行标注 `GET … ADMIN+` 是最细粒度的契约；② `00-OVERVIEW.md` 的权限矩阵
> 把「订单查看」（ADMIN ✅）与「套餐 / 定价配置」（ADMIN ❌）**分成两行**——「配置」= 写；
> ③ 后台交易页面向运营 / 财务（ADMIN），套餐列表只读必须可见。
>
> **管理端套餐列表不带 `status` 时返回全部（含 `DISABLED`）** —— 否则停用过的套餐
> 无法在后台重新启用。「只返回启用项」是 **C 端**口径（`GET /api/user/trade/vip-plans`）。

```jsonc
// GET /vip-orders?status=PAID&payChannel=MOCK&startDate=&endDate=&page=1
// → { "code": 0, "data": { "list": [{
//     "orderNo": "V20260928153012A1B2", "userId": 1, "userNickname": "张三",
//     "planName": "会员月卡", "amountCents": 10000, "days": 30,
//     "status": "PAID", "payChannel": "MOCK",
//     "paidAt": "...", "startAt": "...", "endAt": "..." }], "total": 42 } }

// GET /stats?startDate=&endDate=
// → { "code": 0, "data": {
//     "vipRevenueCents": 200000, "vipOrderCount": 20,
//     "coinRevenueCents": 180000, "coinOrderCount": 30,
//     "coinConsumed": 4200, "unlockCount": 525,
//     "arpu": 6333 } }   // 单位：分
```

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `vip_order` / `coin_order` | 只读 |
| `vip_plan` / `coin_plan` | CRUD（**不物理删除**） |
| `user` | 只读（下单人昵称） |
| `coin_ledger` | 只读（统计消耗） |
| `episode_unlock` | 只读（统计解锁数） |
| `admin_operation_log` | 套餐配置的写操作记日志 |

## 四、依赖

- `b01-auth`（`AdminAuthGuard` + `@RequireRole`）

---

## 五、关键实现要点

### 5.1 ⚠️ 套餐只能停用，不能删除

`vip_order.planId` 是指向 `vip_plan.id` 的外键。删除套餐会让历史订单
失去引用，无法追溯「用户当时买的是什么」。

```ts
// ❌ 永远不要
await prisma.vipPlan.delete({ where: { id } });

// ✅ 停用
await prisma.vipPlan.update({ where: { id }, data: { status: 'DISABLED' } });
```

停用后：C 端 `GET /vip-plans` 不再返回它，但**已购用户的权益不受影响**。

### 5.2 改价只影响新订单

`vip_order` 里存了 `amountCents` 和 `days` 的**快照**（见 `c07-trade` 5.6），
所以改套餐价格后：

- ✅ 新订单按新价
- ✅ 老订单显示的还是当时的价（对账正确）

**但要提醒运营**：改了价之后，如果用户端缓存了套餐列表（比如 App 启动时拉一次），
可能会出现「界面显示旧价、下单是新价」的客诉。建议：

- C 端套餐接口带**短缓存**（60 秒）
- 下单时服务端**重新读一次套餐价格**，并在响应里返回实际金额，
  让前端在下单后能展示「实际支付 ¥X」

### 5.3 订单列表的筛选维度

| 维度 | 说明 |
|---|---|
| `status` | `CREATED` / `PAID` / `CANCELLED` |
| `payChannel` | MVP 全是 `MOCK` |
| `orderNo` | 精确查询（客诉时最常用） |
| `userKeyword` | 按用户名/昵称搜 |
| **`startDate` / `endDate`** | 按 `createdAt` 区间。**`endDate` 只给日期（`2026-09-30`）时按「含当天」补到当日 23:59:59.999** —— 否则「筛 9/30 查出 0 单」会让对账极难自查 |

**mock 期间务必支持按 `payChannel` 筛选** —— 接真支付后，
需要能一键排除掉所有 mock 订单来核对真实收入。

### 5.4 对账口径

`GET /stats` 的统计必须明确口径，否则和财务对不上：

```
vipRevenueCents  = SUM(amount_cents) WHERE status='PAID' AND paid_at BETWEEN ...
coinRevenueCents = SUM(amount_cents) WHERE status='PAID' AND paid_at BETWEEN ...
coinConsumed     = SUM(-change) FROM coin_ledger WHERE type='UNLOCK' AND created_at BETWEEN ...
```

**统计一律以 `paidAt` 为准，不是 `createdAt`**。用户可能今天下单明天付款
（MVP mock 下两者相同，接真支付后会有差异）。

`coinConsumed` 要从 **`coin_ledger`** 统计，不要从 `episode_unlock` 统计——
`episode_unlock` 只记金币解锁，但 `coin_ledger` 才是一切金币变动的唯一真相。

`arpu` 的口径在 §二 的示例里**算不出来**（`380000 / 50 = 7600`，示例写 `6333`）——
那组数字是示意值，不是可复算的口径。**唯一定义（2026-10 裁定）**：

```
arpu = (vipRevenueCents + coinRevenueCents) / 区间内「去重付费用户数」
       分母 = 两张订单表 PAID 单的 userId 并集大小；分母为 0 → arpu = 0
```

即「区间总收入 ÷ 区间**去重**付费用户数」，向下取整，单位仍是**分**。前端除以 100 展示。

### 5.5 收入统计不要实时聚合大表

MVP 数据量小，直接 `SUM` 没问题。数据涨起来后（订单十万级）
每次打开看板都全表扫描会拖垮数据库。

**M2 方案**：加 `daily_stats` 汇总表，每天凌晨跑定时任务汇总前一天的数据，
看板查汇总表。MVP 阶段先不做，但**接口形态（按日期区间查）保持不变**，
将来换实现不影响前端。

### 5.6 金额一律用「分」

数据库存 `Int`（分），接口传 `Int`（分），**前端负责除以 100 展示**。

**绝不在服务端做浮点运算**。`10000` 分是精确的，`100.00` 元在
浮点数里是 `99.99999999999999`。

## 六、错误码（本模块占用 `21300-21399`）

| 码 | 含义 |
|---|---|
| `21301` | 套餐不存在 |
| `21302` | 该套餐已有订单，无法删除（请改为停用）。**⚠️ 保留定义、当前不可达**：接口清单里**没有**套餐 DELETE 路由（只能停用，见 5.1），`DELETE /vip-plans/:id` 是 404 + `10002`。码位不回收，留给「将来若真的开删除」 |
| `21303` | 订单不存在 |
| `21304` | 套餐价格不能为负 |
| `21305` | 套餐天数必须大于 0 |

## 七、验收标准

- [ ] 订单列表可按 `status` / `payChannel` / 日期区间 / 订单号筛选
- [ ] 订单详情展示下单时的**快照**价格与天数（改套餐后不变）
- [ ] **套餐没有删除路由**：`DELETE /vip-plans/:id` → 404 + `10002`（`21302` 因此不可达，见 §六）
- [ ] 停用套餐后，C 端 `GET /vip-plans` 不再返回它，老订单不受影响；**管理端列表不带 `status` 时仍能看到它并能重新启用**
- [ ] 改套餐价格后，新订单用新价，老订单仍显示旧价
- [ ] `/stats` 的 `vipRevenueCents` 与手工 `SUM` 结果一致
- [ ] `/stats` 按 `paidAt` 统计，而非 `createdAt`
- [ ] 用 `ADMIN` 角色新增套餐返回 `20102`；查询订单返回 200；**读两张套餐列表放行（ADMIN+）**
- [ ] 用 `ADMIN` 角色访问 `/stats` 返回 `20102`（资金聚合仅超管）；超管返回 200
- [ ] 所有金额字段均为整数（分），无浮点数

## 八、待确认

1. **是否需要导出 Excel？** 客诉/对账时很实用，M2 再加
2. **是否需要「手动补单」？**（用户付款成功但订单未发货）MVP mock 下不会发生，接真支付后需要
