# b08 · AdminSystemModule（toB 系统与看板）

> 前缀 `/api/admin/system` · 目录 `src/modules/admin/system/`
> 配置与日志：**仅 `SUPER_ADMIN`**；看板：三角色（数据范围不同）

## 一、职责边界

**做**：系统配置读写、操作日志查询、数据看板、热搜词维护。

**不做**：
- ❌ 后台账号管理（属于 `b02-account`）
- ❌ 运营位 Banner 管理（放在 `b03-content`，与内容运营同属一类）

## 二、接口清单

### 系统配置

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/system/configs` | SUPER_ADMIN | 配置列表 |
| PUT | `/api/admin/system/configs/:key` | SUPER_ADMIN | 修改单项 |

### 操作日志

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/system/logs` | SUPER_ADMIN | 日志查询（**只读，无删除接口**） |

### 数据看板

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/system/stats/overview` | 全部 | 核心指标卡片 |
| GET | `/api/admin/system/stats/trend` | 全部 | 趋势曲线 |
| GET | `/api/admin/system/stats/top` | 全部 | Top 榜单 |
| POST | `/api/admin/system/stats/rebuild-counts` | **仅超管** | **重算冗余计数**（见 5.9） |

### 热搜词

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET/POST/PUT/DELETE | `/api/admin/system/hot-words[/:id]` | ADMIN+ | 热搜词维护 |

```jsonc
// GET /stats/overview
// → { "code": 0, "data": {
//     "userTotal": 12000, "userToday": 320,
//     "dramaOnline": 156, "episodeTotal": 15600,
//     "playToday": 45000, "playTotal": 890000,
//     "vipCount": 480, "vipRevenueCents": 4800000,
//     "coinRevenueCents": 2400000, "coinConsumed": 32000,
//     "unlockTotal": 4000, "commentTotal": 8900,
//     "payRate": 0.04 } }        // 付费率 = 付费用户数 / 总用户数

// GET /stats/trend?metric=play&days=30
// → { "code": 0, "data": [ { "date": "2026-09-01", "value": 1200 }, ... ] }
```

## 三、涉及数据表

| 表 | 操作 | 角色可见范围 |
|---|---|---|
| `sys_config` | 查、改 | 仅超管 |
| `admin_operation_log` | 只读 | 仅超管 |
| `search_hot_word` | CRUD | ADMIN+ |
| `user` / `drama` / `drama_episode` | 只读（统计） | — |
| `vip_order` / `coin_order` / `coin_ledger` | 只读（统计） | — |
| `episode_unlock` / `comment` / `play_history` | 只读（统计） | — |

## 四、依赖

- `b01-auth`（`AdminAuthGuard` + `@RequireRole`）
- 各业务表（只读统计，**直接用 `PrismaService`**）

---

## 五、关键实现要点

### 5.1 `sys_config` 的值都是字符串，必须做类型转换

表结构是 `key(String) / value(Text)`。读出来全是字符串，
`"2"` 和 `2`、`"true"` 和 `true` 混用会出 bug。

**建议定义一个配置项注册表**（单一事实来源）：

```ts
// common/config/config-schema.ts
export const CONFIG_SCHEMA = {
  default_free_episode_count: { type: 'int',    default: 2,    min: 0, max: 50 },
  default_episode_price_coin: { type: 'int',    default: 8,    min: 1, max: 10000 },
  coin_per_yuan:              { type: 'int',    default: 10,   min: 1, max: 1000 },
  register_enabled:           { type: 'bool',   default: true },
  comment_enabled:            { type: 'bool',   default: true },
  comment_max_length:         { type: 'int',    default: 1000, min: 10, max: 5000 },
} as const;
```

好处：
- 读取时自动转成正确类型
- 写入时校验取值范围（防止运营把免费集数设成 999）
- 有默认值，库里缺 key 也不会崩

> ⚠️ **`coin_per_yuan` 的 `max: 1000` 是业务红线，不是随手填的边界**。
> 它是充值汇率（1 元 = N 金币），已拍板为 **1 元 = 10 金币**。
> 上界给了 100 倍空间以便运营做活动，但**没有上界的话**，
> 一个误操作（多打两个 0）就能让 1 元换 10000 金币，
> 直接冲垮单集定价（默认 8 金币）的经济体系。
> 有界至少能在写入时被 `21501` 拦下。

> ⚠️ **`coerceConfig` 对非法布尔值返回默认值，而不是 `false`**。
> 「任何非 `'true'` 的字符串都是 false」的写法会让库里一个脏值
> （`TRUE` / `yes` / 误写的文案）**静默关掉一个功能** ——
> 对 `register_enabled` 这种默认为 true 的开关就是全站注册不了。
> 只认 `'true'` / `'1'` / `'false'` / `'0'`，其余一律回落默认值。

**`PUT` 时按 schema 校验**，不合法返回 `21501`。

#### ⚠️ 每个配置项都必须有消费方，否则不要放进 schema

后台表单给了运营「能改」的预期，**实际不生效比没有这个开关更糟**。
每个配置项的读取位置必须明确：

| 配置项 | 消费位置 |
|---|---|
| `default_free_episode_count` | `b03-content` 建剧时的默认值 |
| `default_episode_price_coin` | `b03-content` 建剧时的默认值 |
| `coin_per_yuan` | `c07-trade` 充值档位展示（「60 元 = 600 金币」文案） |
| `register_enabled` | **`c01-auth` 的注册接口**：为 `false` 时拒绝注册（`20008`） |
| `comment_enabled` | **`c06-interaction` 的发评论接口**：为 `false` 时拒绝（`20908`） |
| `comment_max_length` | `c06-interaction` 的评论长度校验 |
| ~~`platform_name`~~ | ❌ **已删除** —— 没有任何消费方（`c01`/`c02` 都没有「启动配置下发」接口）。按上面这条规则从 `CONFIG_SCHEMA` 移除了。将来真要做 `GET /api/user/config` 时再加回来，**不要先加配置项再等消费方** |

**后两项（`register_enabled` / `comment_enabled`）是纯风控开关**：
刷号攻击时一键关注册、出现违规潮时一键关评论。**必须在对应接口里真的读它**，
否则运营以为关掉了、实际没有。

### 5.2 改配置必须清缓存

配置项在启动时被读进内存（如 `SensitiveWordService`、限流阈值）。
修改后必须让缓存失效，否则「改了但没生效」。

用共享的 `SysConfigService` 持有缓存，`PUT` 后调用 `invalidate()`：

```ts
async get(key: string) {
  if (Date.now() - this.loadedAt > 300_000) await this.reload();  // 5 分钟兜底
  return this.cache[key];
}
```

同 `b07-interaction` 5.7 的双保险策略。

### 5.3 ⚠️ 操作日志是只读的，不提供删除接口

`admin_operation_log` 是**审计凭证**。一旦提供删除接口，
日志就失去了可信度——有权限的人可以先违规再删记录。

- 不提供 `DELETE`
- 不提供 `PUT`
- 不提供「清空历史」按钮

需要清理时，由 DBA 在数据库层面按合规流程归档到冷存储。

### 5.4 操作日志记录什么

通过 `OperationLogInterceptor` 自动记录**所有写操作**：

| 字段 | 内容 |
|---|---|
| `adminUserId` | 操作人 |
| `action` | `CREATE_CREATOR` / `AUDIT_APPROVE` / `DRAMA_OFFLINE` / `ADJUST_COIN` / ... |
| `targetType` / `targetId` | 操作对象 |
| `detail` | JSON，含变更前后的关键字段 |
| `ip` | 客户端 IP |

**必须记录的高危操作**：提权、审核、下架、改价、金币/VIP 调整、配置修改。

建议在拦截器里用 `@LogAction('AUDIT_APPROVE')` 装饰器显式标注，
而不是靠 URL 猜 —— 猜出来的 `action` 可读性差，且容易漏。

### 5.5 看板的三种数据范围

同一个接口，按角色返回不同范围：

```ts
switch (admin.role) {
  case 'SUPER_ADMIN': return this.statsGlobal();          // 全站
  case 'ADMIN':       return this.statsAuditScope();      // 审核相关维度
  case 'CREATOR':     return this.statsOwnWorks(admin.id); // 仅自己作品
}
```

**`CREATOR` 的数据必须按 `creatorId` 过滤**，绝不能返回全站数据——
这是商业机密（同行的播放量、收入）。

创作者看板的指标是：我的作品数、总播放量、总收藏、总点赞、各作品明细。
**不包含任何收入数据**（MVP 不做分账，创作者看不到钱）。

### 5.6 统计口径要写进代码注释

看板数据必须和财务/运营对得上。容易踩的坑：

| 指标 | 正确口径 |
|---|---|
| `userToday` | `created_at >= 今天 00:00` |
| `playToday` | 当天有 `play_history.updated_at` 更新的去重用户数，**不是** `playCount` 增量 |
| `vipCount` | `vip_expire_at > NOW()`，**不是** `IS NOT NULL` |
| `payRate` | 付费用户数 / 总用户数（付费 = 有 ≥1 笔 PAID 订单） |
| 收入 | 按 `paid_at` 统计（同 `b06-trade` 5.4） |

**时区统一用服务器本地时区（Asia/Shanghai）**，并在代码里显式写出来。
用 UTC 会导致「今日数据」在早上 8 点前都是错的。

### 5.7 趋势图按天聚合，不要实时扫明细

`GET /stats/trend?days=30` 需要 30 天的日粒度数据。**不要**对 30 天
的明细表跑 30 次聚合查询。

MVP 做法：一次查询按日期分组

```sql
SELECT DATE(created_at) AS d, COUNT(*) AS v
  FROM user
 WHERE created_at >= ?
 GROUP BY DATE(created_at)
```

然后在服务端补齐缺失的日期（没有数据的日期要返回 0，不能跳过，
否则前端折线图会画错）。

**M2 做法**：`daily_stats` 汇总表 + 定时任务，同 `b06-trade` 5.5。

### 5.8 看板接口要加缓存，**key 必须含角色**

看板是后台打开最频繁的页面，但数据变化慢。加 **60 秒内存缓存**。

⚠️ **缓存 key 必须同时包含 `role` 和 `adminId`** —— 因为同一个接口
按角色返回**完全不同范围**的数据（见 5.5）：

```ts
// ❌ 危险：超管先访问缓存了全站数据，ADMIN 命中同一条 → 看到全站收入
const key = `stats:overview`;

// ❌ 只带 creatorId：ADMIN 和 SUPER_ADMIN 会共用同一条
const key = `stats:overview:${adminId}`;   // 这个其实够，但语义不清晰

// ✅ 显式带上角色，意图明确且不会因将来加角色而出错
const key = `stats:overview:${admin.role}:${admin.id}`;
```

**`role` 在前、`id` 在后**：`CREATOR` 只有自己的数据，`ADMIN` 和 `SUPER_ADMIN`
可能共用某些维度 —— 但**不要为了省内存让它们共用**，数据泄露的代价远大于几 KB 内存。

### 5.9 冗余计数的重算接口

`drama.favoriteCount` / `drama_episode.likeCount` / `commentCount` 等是冗余字段。
尽管各模块都做了条件化的原子维护，**异常中断仍会造成漂移**。

本接口提供兜底：

```jsonc
// POST /stats/rebuild-counts
{ "scope": "all" }        // all | drama | episode | comment
// → { "code": 0, "data": {
//     "dramaFixed": 3, "episodeFixed": 12, "commentFixed": 0, "elapsedMs": 4200 } }
```

**实现要点**：

```ts
// 用一条 UPDATE ... JOIN 子查询批量重算，不要逐行循环
await prisma.$executeRaw`
  UPDATE drama d
  LEFT JOIN (
    SELECT drama_id, COUNT(*) AS c FROM user_favorite GROUP BY drama_id
  ) f ON f.drama_id = d.id
  SET d.favorite_count = IFNULL(f.c, 0)
  WHERE d.favorite_count <> IFNULL(f.c, 0)`;   // ← 只更新有差异的，返回影响行数即"修了多少"
```

- **`WHERE ... <>` 很关键**：只更新真正不一致的行，返回值直接就是「修了几条」，
  且避免全表写入
- 数据量大时要**分批**，否则长时间锁表 —— ⚠️ **但不能用 `LIMIT`**：
  **MySQL 的多表 `UPDATE ... JOIN` 不支持 `ORDER BY` / `LIMIT`**，
  写了直接语法报错。正确做法是按主键区间分批：

```ts
// ✅ 按 id 区间分批
let lastId = 0;
let totalFixed = 0;
for (;;) {
  const fixed = await prisma.$executeRaw`
    UPDATE drama d
    LEFT JOIN (
      SELECT drama_id, COUNT(*) AS c FROM user_favorite GROUP BY drama_id
    ) f ON f.drama_id = d.id
    SET d.favorite_count = IFNULL(f.c, 0)
    WHERE d.favorite_count <> IFNULL(f.c, 0)
      AND d.id > ${lastId}
      AND d.id <= ${lastId + BATCH_SIZE}`;
  totalFixed += fixed;
  if (fixed === 0 && /* 本批没有差异行，但可能还有数据 */ false) break;
  lastId += BATCH_SIZE;
  if (lastId > maxDramaId) break;
}
```

> 分批边界用 `id` 区间而非「影响行数为 0 就停」—— 某一批恰好无差异
> 不代表后面没有了。
- **`POST` 而非 `GET`** —— 它是有副作用的写操作
- **仅超管**，且写 `admin_operation_log`（这是能改全站数据的操作）

**定时任务**：每天凌晨跑一次，把差异数打进日志。差异持续增长说明某处
的原子维护有 bug，是重要的告警信号。

> 本接口是 `c06-interaction` 5.1 和 `b07-interaction` 5.2 引用的兜底，
> **必须实现** —— 否则那两处提到的对账方案是断的。

### 5.10 热搜词维护

`search_hot_word` 是**人工编排**的表（同 `c08-search` 5.6）。
支持：新增、启用/停用、删除、**排序（拖拽）**。

拖拽排序需要一个批量接口（同 `b03-content` 5.8 的模式）：

```
PUT /api/admin/system/hot-words/reorder
{ "ids": [5, 2, 8, 1] }     // 按目标顺序排列的 id 数组
```

服务端按数组下标重写 `sort`。`search_hot_word` 没有唯一约束，
**可以直接逐条 update**，不需要 `b03-content` 5.8 那种「先整体偏移」的技巧。

C 端只返回 `status = ENABLED` 的，按 `sort` 升序。

C 端只返回 `status = ENABLED` 的，按 `sort` 升序。

## 六、错误码（本模块占用 `21500-21599`）

| 码 | 含义 |
|---|---|
| `21501` | 配置项取值不合法 |
| `21502` | 配置项不存在 |
| `21503` | 该配置项不允许修改（系统保留项） |
| `21504` | 热搜词已存在 |

## 七、验收标准

- [ ] 修改 `default_free_episode_count` 为 `999` 返回 `21501`（超出 schema 上限）
- [ ] 修改配置后 **5 秒内**生效（验证缓存已清）
- [ ] 访问日志接口**不存在**任何删除/修改的 HTTP 方法
- [ ] 提权、审核、下架、调金币、改配置在日志中均有记录，且含操作人 IP
- [ ] 超管看板返回全站数据；`ADMIN` 返回审核维度；`CREATOR` **仅返回自己作品的数据**
- [ ] 创作者 A 的看板缓存不会串到创作者 B（并发请求两个创作者验证）
- [ ] `vipCount` 统计与 `SELECT COUNT(*) WHERE vip_expire_at > NOW()` 一致
- [ ] `trend` 接口对无数据的日期返回 `value: 0`，不是跳过
- [ ] 时区为 Asia/Shanghai，早上 8 点前查「今日新增」结果正确
- [ ] 热搜词停用后 C 端不再返回

## 八、待确认

1. **看板是否需要导出报表？** M2
2. **是否需要「数据大屏」？** M2
3. **操作日志保留多久？** 建议至少 1 年；MVP 不清理
