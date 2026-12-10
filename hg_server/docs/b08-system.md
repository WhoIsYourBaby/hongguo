# b08 · AdminSystemModule（toB 系统与看板）

> 前缀 `/api/admin/system` · 目录 `src/modules/admin/system/`
> 配置与日志：**仅 `SUPER_ADMIN`**；看板：三角色（数据范围不同）

## 〇、实现状态（2026-10-13 交付）

**已实现**（9 条路由，`admin-system.controller.ts`）：

| 功能块 | 路由数 | 状态 |
|---|---|---|
| 系统配置 | 2 | ✅ |
| 操作日志（只读） | 1 | ✅ |
| 数据看板（概览 / 趋势 / Top） | 3 | ✅ |
| 冗余计数重算 | 1 | ✅ |
| 对象存储（配置状态 / 连通性自检） | 2 | ✅ 2026-10-13 新增，见 `### 对象存储` |
| **热搜词维护** | 0 | ❌ **MVP 不做**（产品 2026-10-13 裁定） |

三条落地时的说明：

1. **热搜词维护移出 MVP** —— `search_hot_word` 的数据只由 `pnpm seed`
   播种（`prisma/seed.ts` 的 `seedHotWords`，5 个示例词），C 端
   `c08-search` 的 `/api/user/search/hot` 照常只读 `ENABLED` + `sort` 升序。
   错误码 `21504`（`HOT_WORD_EXISTS`）与权限串 `hotword:write` **保留定义但暂无消费方**。
2. **看板的 `ADMIN` 范围 = `AUDIT`（内容 / 审核 / 互动 / 播放，不含用户与资金）**。
   2026-10-13 产品裁定「**ADMIN 不看资金聚合**」后，这条边界已在**三处同时成立**：
   `b06 /trade/stats`（改逐方法仅超管）、`b09 /income/*`（类级踢掉 ADMIN）、
   `b08` 本模块（资金字段为 `null`、收入趋势 / 收入榜 `20102`）。
   权限串的单一事实来源是 `permissions.ts` 的 `STATS_REVENUE`；
   「谁能看钱」的跨模块一致性有单测钉住（`admin-system.service.spec.ts` 最后一组用例）。
3. **定时重算未做**：`@nestjs/schedule` 的 `ScheduleModule` 尚未在
   `app.module.ts` 注册（`s00-common` 第十节），所以 5.9 提到的
   「每天凌晨跑一次并把差异打进日志」留到 M2；当前只有超管手动触发。

**测试**：

| 层 | 文件 | 覆盖 |
|---|---|---|
| 单测（`pnpm test`，不连库） | `src/modules/admin/system/*.spec.ts` | 68 条：三角色范围隔离、缓存 key 含角色（创作者之间不串）、趋势补 0、重算 SQL 的形状（只写差异行 / 按主键区间分批 / 不碰 `updated_at`）、控制器逐方法角色元数据（含 `/storage` 两条）、模块装配 |
| e2e（**连真实远程 MySQL**） | `test/system.e2e-spec.ts` | 12 条：5 条趋势原生 SQL 与 3 条重算 `UPDATE ... JOIN` **真的能跑**、日期桶是 Asia/Shanghai、真实守卫链拦住 `ADMIN`、日志接口无 DELETE/PUT、被拒的配置修改一行都没写、重算幂等 |

> 对象存储的**解析与自检**逻辑不在本模块：`storage-profile.ts`（12 条）与
> `storage-status.service.ts`（10 条）的单测在 `src/common/storage/` 下。
> 本模块只负责两条路由与角色标注。

> e2e 不在 `pnpm test` 里。单跑：
> `npx vitest run --config ./vitest.config.e2e.ts test/system.e2e-spec.ts`
> ⚠️ 它是本模块**唯一**会写库的测试路径（重算接口，幂等；审计表会留 1 行
> `REBUILD_COUNTS`），其余用例全部只读 —— 见该文件抬头。

## 一、职责边界

**做**：系统配置读写、操作日志查询、数据看板、冗余计数重算。

**不做**：
- ❌ 后台账号管理（属于 `b02-account`）
- ❌ 运营位 Banner 管理（放在 `b03-content`，与内容运营同属一类）
- ❌ **热搜词维护**（MVP 不做；数据由 seed 播种，见 §5.10）

## 二、接口清单

### 系统配置

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/system/configs` | SUPER_ADMIN | 配置列表（`CONFIG_SCHEMA` 全项 + 库里未登记项） |
| PUT | `/api/admin/system/configs/:key` | SUPER_ADMIN | 修改单项（按 schema 校验 → 落库 → **立即失效缓存**） |

```jsonc
// GET /configs
// → { "code": 0, "data": [
//     { "key": "coin_per_yuan", "value": 10, "rawValue": "10", "type": "int",
//       "default": 10, "min": 1, "max": 1000,
//       "description": "充值汇率：1 元 = N 金币",
//       "source": "DB", "updatedAt": "2026-10-13T08:00:00.000Z" },
//     { "key": "comment_max_length", "value": 1000, "rawValue": null, "type": "int",
//       "default": 1000, "min": 10, "max": 5000,
//       "description": "评论最大长度",
//       "source": "DEFAULT", "updatedAt": null }, ... ] }

// PUT /configs/register_enabled    body: { "value": false }    ← 布尔项收真正的 false
// → { "code": 0, "data": { "key": "register_enabled", "value": false,
//     "previousValue": true, "changed": true,
//     "updatedAt": "2026-10-13T08:00:00.000Z" } }
```

- `value` 是**按 schema 转型后**的值（`int` → `number`、`bool` → `boolean`）；
  `rawValue` 是库里的原字符串（`sys_config.value` 是 Text）
- `source`：
  - `DB` —— 库里有行，当前生效的就是它
  - `DEFAULT` —— 库里缺 key，当前按 schema 默认值生效（**不是错误**，5.1）
  - `UNMANAGED` —— 库里有行但**不在 `CONFIG_SCHEMA` 里**（运维手改 / 历史遗留）：
    列出来让漂移可见，但改它会返回 `21502`
- `bool` 项接受真正的 `true` / `false`（前端复选框提交的就是布尔），
  也接受 `'true'` / `'1'` / `'false'` / `'0'`
- **值没变也写一条审计**（`changed: false`）—— 凭证不能有「点了却没记录」的缝
- 越界 / 非法 → `21501`（HTTP 200 + 业务码）；未登记的 key → `21502`

### 操作日志

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/system/logs` | SUPER_ADMIN | 日志查询（**只读，无删除 / 修改接口**） |

筛选：`adminUserId` / `action` / `targetType` / `targetId` / `startDate` / `endDate`
+ 分页（`page` / `pageSize`，契约见 `s00-common` 8.2）。
排序固定 `createdAt DESC, id DESC`（同一毫秒的两条也要有稳定次序，否则翻页会漏行）。

```jsonc
// GET /logs?action=UPDATE_CONFIG&page=1&pageSize=20
// → { "code": 0, "data": { "list": [
//     { "id": 9, "adminUserId": 1, "adminUsername": "super", "adminNickname": "超管",
//       "action": "UPDATE_CONFIG", "targetType": "sys_config", "targetId": null,
//       "detail": { "key": "register_enabled", "before": "true", "after": "false",
//                   "changed": true },
//       "ip": "10.0.0.9", "createdAt": "2026-10-13T08:00:00.000Z" } ],
//     "total": 137, "page": 1, "pageSize": 20 } }
```

### 数据看板

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/system/stats/overview` | 全部（范围不同） | 核心指标卡片 |
| GET | `/api/admin/system/stats/trend` | 全部（范围不同） | 趋势曲线 |
| GET | `/api/admin/system/stats/top` | 全部（范围不同） | Top 榜单 |
| POST | `/api/admin/system/stats/rebuild-counts` | **仅超管** | **重算冗余计数**（见 5.9） |

**三角色的数据范围见 5.5 的表**；接口形态一致，**无权看的字段是 `null`（不是 0）**，
`scope` 字段把当前范围显式告诉前端。

```jsonc
// GET /stats/overview
// → { "code": 0, "data": {
//     "scope": "GLOBAL",              // GLOBAL | AUDIT | OWN
//     // ── 内容（GLOBAL / AUDIT）──
//     "dramaOnline": 156, "episodeTotal": 15600, "commentTotal": 8900,
//     // ── 播放（GLOBAL / AUDIT 全站；OWN 只算自己作品）──
//     "playToday": 45000, "playTotal": 890000,
//     // ── 审核（GLOBAL / AUDIT）──
//     "pendingDramaAudit": 7, "pendingEpisodeAudit": 12,
//     "auditToday": 15, "pendingReports": 3,
//     // ── 用户与财务（**仅 GLOBAL**，其余角色为 null）──
//     "userTotal": 12000, "userToday": 320, "vipCount": 480,
//     "vipRevenueCents": 4800000, "coinRevenueCents": 2400000,
//     "coinConsumed": 32000, "unlockTotal": 4000,
//     "payRate": 0.04,                // 付费用户数 / 总用户数，保留 4 位小数
//     // ── 创作者（**仅 OWN**，其余角色为 null）──
//     "myDramaCount": null, "myFavoriteTotal": null, "myLikeTotal": null } }
```

`trend` 的 `metric`（缺省 `play`）与可见范围：

| metric | 含义 | 口径 | `GLOBAL` | `AUDIT` | `OWN` |
|---|---|---|---|---|---|
| `play` | 每日**去重观看用户数** | `play_history.updated_at` 的上海日 | ✅ | ✅ | ✅ 仅自己作品 |
| `user` | 每日新增用户 | `user.created_at` | ✅ | ❌ | ❌ |
| `revenue` | 每日收入（**分**） | `vip_order` + `coin_order` 的 `paid_at` | ✅ | ❌ | ❌ |
| `unlock` | 每日金币解锁笔数 | `episode_unlock.created_at` | ✅ | ❌ | ❌ |
| `comment` | 每日新增评论数 | `comment.created_at`（含被隐藏/删除） | ✅ | ✅ | ❌ |

- `days` 默认 30、上限 90（**夹取**不报错）；含今天
- **无数据的日期返回 `value: 0`，不跳过**（5.7，前端折线图按数组下标画点）
- 超出上表的组合返回 **`20102`**（权限问题，不是 `10001`）
- ⚠️ `play` 是**近似口径**（历史表每用户每剧一行、`updated_at` 随观看前移，
  不是逐次播放事件流），与概览的 `playToday` 同口径；M2 上 `daily_stats` 后修正

```jsonc
// GET /stats/trend?metric=play&days=3
// → { "code": 0, "data": [ { "date": "2026-10-11", "value": 0 },
//                          { "date": "2026-10-12", "value": 1200 },
//                          { "date": "2026-10-13", "value": 45000 } ] }
```

`top` 的 `metric`（缺省 `play`）、`limit`（默认 10、上限 50）与可见范围：

| metric | 排序依据 | `unit` | `GLOBAL` | `AUDIT` | `OWN` |
|---|---|---|---|---|---|
| `play` | `drama.play_count` | `count` | ✅ | ✅ | ✅ 仅自己作品 |
| `favorite` | `drama.favorite_count` | `count` | ✅ | ✅ | ✅ 仅自己作品 |
| `revenue` | 按剧汇总 `episode_unlock.coin_cost` → **分** | `cent` | ✅ | ❌ | ❌ |

```jsonc
// GET /stats/top?metric=play&limit=10
// → { "code": 0, "data": { "metric": "play", "limit": 10, "unit": "count",
//     "list": [ { "rank": 1, "dramaId": 11, "title": "剧名", "cover": "https://…",
//                 "creatorId": 3, "creatorNickname": "创作者甲", "value": 90000 }, ... ] } }
```

- 排序稳定：同值时按 `dramaId` 升序（否则两次请求同分的剧会换位）
- 榜单**不按 `shelfStatus` 过滤**（历史成绩也是成绩），行里也没有上下架状态 ——
  要看状态去 `b03-content`
- 收入榜折算与 `b09` 用**同一份** `coinToCents`（`common/config/coin-to-cents.ts`）

### 对象存储

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/system/storage` | SUPER_ADMIN | 当前生效的对象存储配置（**不回显密钥**：只给 ID 末 4 位指纹与「已配置」布尔） |
| POST | `/api/admin/system/storage/check` | SUPER_ADMIN | 连通性自检：`put → head → get → delete` 探针对象；失败返回 `ok:false` + 逐步骤原因 |

页面是后台 `/#/system/cos`（**只读诊断页**，不提供保存 / 切换 / 编辑）—— 它只回答两个问题：
当前环境生效的是哪朵云、这朵云现在通不通。换云 = 改环境变量 + 重启（见 `s00` 第十一节与根目录 runbook）。

**页面支持展示的驱动**（与 `storage-profile.ts` 的 `IMPLEMENTED_DRIVERS` 一致，三个都已接入数据面）：

| `STORAGE_DRIVER` | 页面标签 | 数据面 | 浏览器直传 | 访问端点 / 寻址 |
|---|---|---|---|---|
| `tencent-cos`（不设时的默认值） | 腾讯云 COS | COS SDK（`cos-nodejs-sdk-v5`） | STS 临时凭证 | COS 官方域名；无「访问端点」行（`endpoint` 为 `null`） |
| `aws-s3` | AWS S3 | `@aws-sdk/client-s3` | 预签名 POST | AWS 官方域名；配了 `AWS_S3_ENDPOINT`（MinIO / R2）时 path-style |
| `aliyun-oss` | 阿里云 OSS（国际站） | 同上，走**OSS 的 S3 兼容协议** | 预签名 POST（与 `aws-s3` 同一条路） | 端点由 region **派生**：`https://s3.oss-{region}.aliyuncs.com`；**只支持 virtual-hosted** |

> ⚠️ **「访问端点」行**：非 COS 部署上，页面把服务端返回的 `endpoint` 展示为「访问端点」，
> **不是可编辑项**。`aws-s3` 显示 `AWS_S3_ENDPOINT`（没配时为空，走 AWS 官方端点）；
> `aliyun-oss` 恒显示派生值 `https://s3.oss-{region}.aliyuncs.com` —— 它**没有对应的
> 环境变量**（不开放自定义端点，也不提供 `-internal` / 加速端点：预签名与直传必须走公网）。
> 页面显示的端点与客户端实际签名用的端点**同一份来源**：端点由 region 派生
> （`aliyunOssEndpoint`），对象 host 再由 `resolveS3Target` 在它前面拼上桶名
> （`{bucket}.{端点 host}`）；直传 POST 与 GET 预签名共用这份推导。
> 对象 URL 形态为 `https://{bucket}.s3.oss-{region}.aliyuncs.com/{key}`，
> **path-style（`.../bucket/key`）会被 OSS 拒绝**。

> ⚠️ **CDN（TypeD）暂不适用于 `aliyun-oss`**：`CDN_BASE` / `CDN_AUTH_KEY` 实现的是
> **腾讯云 CDN TypeD** 鉴权（`sign=md5(key+uri+ts)`），与阿里云 CDN 的 URL 鉴权不通用。
> 本期 `aliyun-oss` 部署**不配 CDN**，切片 / 封面走当前 driver 的预签名 URL；
> 阿里云 CDN 鉴权适配另立决策。`aws-s3` 侧对应的是 CloudFront 签名 URL / 签名 Cookie。

### 热搜词 —— ⚠️ MVP 不做

原设计（`GET/POST/PUT/DELETE /hot-words`、`reorder`）已移出 MVP，**没有对应路由**。
`search_hot_word` 由 `pnpm seed` 播种（5 个示例词），C 端只读。见 §5.10。

## 三、涉及数据表

| 表 | 操作 | 角色可见范围 |
|---|---|---|
| `sys_config` | 查、改 | 仅超管 |
| `admin_operation_log` | 只读 | 仅超管 |
| `user` / `drama` / `drama_episode` | 只读（统计） | — |
| `vip_order` / `coin_order` / `coin_ledger` | 只读（统计） | — |
| `episode_unlock` / `comment` / `play_history` | 只读（统计） | — |
| `report` / `drama_audit_log` | 只读（审核维度卡片） | — |
| `user_favorite` / `user_like` / `comment_like` | 只读（**重算计数的比对源**） | — |
| ~~`search_hot_word`~~ | **不碰** —— MVP 不做维护，数据由 `pnpm seed` 播种 | — |

## 四、依赖

- `b01-auth`（`AdminAuthGuard` + `@RequireRole`）
- `SysConfigService`（`@Global` 的 `CommonModule`，读缓存 + 写后 `invalidate()`）
- 各业务表（只读统计，**直接用 `PrismaService`**）
- `common/config/coin-to-cents.ts`（收入榜折算，与 `b09` 同一份实现）
- 本模块**不 import 任何业务模块**（统计不该把内容 / 交易 / 互动串成一个枢纽）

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
  default_vip_discount:       { type: 'int',    default: 0,    min: 0, max: 10 },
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

> ⚠️ **写路径的校验不能比读路径宽**。`validateConfigValue` 的 int 分支必须是
> 「**整串**都是数字」：早期实现只判 `Number.parseInt` 的结果，
> 而 `parseInt('12abc')` 是 `12` —— 于是这个值被判合法、原样写进库，
> 而读路径的 `coerceConfig` 只认整串数字、**静默回落到默认值**：
> 运营看到保存成功、刷新后却变回默认值。两侧同口径由 `config-schema.spec.ts` 守着。

#### ⚠️ 每个配置项都必须有消费方，否则不要放进 schema

后台表单给了运营「能改」的预期，**实际不生效比没有这个开关更糟**。
每个配置项的读取位置必须明确：

| 配置项 | 消费位置 |
|---|---|
| `default_free_episode_count` | `b03-content` 建剧时的默认值（`admin-content.service.ts`） |
| `default_episode_price_coin` | `b03-content` 建剧时的默认值（同上） |
| `default_vip_discount` | `b03-content` 建剧时的默认值（同上，**会员折扣**，0 = 会员免费） |
| `coin_per_yuan` | `c07-trade` 充值档位展示（「60 元 = 600 金币」文案）+ `b09-income` / `b08` 收入榜折算 |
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

同一个接口，按角色返回不同范围（`SCOPE_BY_ROLE` 是唯一判定点）：

```ts
switch (admin.role) {
  case 'SUPER_ADMIN': return this.statsGlobal();          // 全站
  case 'ADMIN':       return this.statsAuditScope();      // 审核相关维度
  case 'CREATOR':     return this.statsOwnWorks(admin.id); // 仅自己作品
}
```

落到字段上（`scope` 字段会显式告诉前端当前是哪一档）：

| 字段组 | `GLOBAL`（超管） | `AUDIT`（ADMIN） | `OWN`（CREATOR） |
|---|---|---|---|
| 内容：`dramaOnline` / `episodeTotal` / `commentTotal` | ✅ 全站 | ✅ 全站 | ❌ `null` |
| 播放：`playToday` / `playTotal` | ✅ 全站 | ✅ 全站 | ✅ **仅自己作品** |
| 审核：`pendingDramaAudit` / `pendingEpisodeAudit` / `auditToday` / `pendingReports` | ✅ | ✅ | ❌ `null` |
| 用户与财务：`userTotal` / `userToday` / `vipCount` / `vipRevenueCents` / `coinRevenueCents` / `coinConsumed` / `unlockTotal` / `payRate` | ✅ | ❌ `null` | ❌ `null` |
| 创作者：`myDramaCount` / `myFavoriteTotal` / `myLikeTotal` | ❌ `null` | ❌ `null` | ✅ |

**三条硬约束**：

1. **`CREATOR` 的数据按 `creatorId` 合并进 `where`**，不是查出来再 `if` 过滤 ——
   后者的典型事故是「某个接口漏写一次判断」，而接口只会越来越多。
   同样口径见 `b03-content` / `b09-income` 的 `scopeWhere`。
   这是商业机密（同行的播放量、收入）。
2. **`null` = 「该角色无权看」，不是 0**（`s00-common` 8.1 的空值约定）。
   返回 0 会被读成「收入是 0」，而事实是「看不到」。
3. **`ADMIN` 是全站内容 + 审核维度，不含用户与资金** —— 2026-10-13 裁定
   「ADMIN 不看资金聚合」，边界三处同时成立（`b06` / `b09` / 本模块），
   权限串 `PERM.STATS_REVENUE`（仅超管）。详见 §〇 第 2 条。
   ⚠️ 本模块的 `scope === 'GLOBAL'` 就是「有 `stats:revenue`」的同义词 ——
   `admin-system.service.spec.ts` 末尾那组用例把两者焊在一起，改一处漏另一处会红。

创作者看板的指标是：我的作品数、总播放量、总收藏、总点赞、各作品明细。
**不包含任何收入数据**（MVP 不做分账，创作者看不到钱）。

> ⚠️ **收入类指标对 `ADMIN` 与 `CREATOR` 都返回 `20102`**（`revenue` 榜 / 收入趋势），
> 而不是返回 0 或 `null` —— 这是权限问题，前端据此隐藏入口而不是展示空图。
> `ADMIN` 看板的资金**字段**则是 `null`（同一份响应里字段级收敛，见上表）。

### 5.6 统计口径要写进代码注释

看板数据必须和财务/运营对得上。容易踩的坑：

| 指标 | 正确口径 |
|---|---|
| `userToday` | `created_at >= 今天 00:00` |
| `playToday` | 当天有 `play_history.updated_at` 更新的去重用户数，**不是** `playCount` 增量 |
| `vipCount` | `vip_expire_at > NOW()`，**不是** `IS NOT NULL` |
| `payRate` | 付费用户数 / 总用户数（付费 = 有 ≥1 笔 PAID 订单，VIP 与金币两表**并集去重**） |
| `commentTotal` | **可见（`NORMAL`）**评论数，与 `commentCount` 冗余列同口径 |
| 收入 | 按 `paid_at` 统计（同 `b06-trade` 5.4） |

**时区统一用 Asia/Shanghai**。⚠️ 实现上**不依赖进程 TZ**（`TZ` 配错不会有任何报错，
只会让「今日」在早上 8 点前整体算到前一天）：`stats-time.ts` 把 `+08:00` 写死，
SQL 侧用 `DATE_ADD(col, INTERVAL 8 HOUR)` 平移后取日期，两侧同源。
边界与「早上 8 点前」由 `stats-time.spec.ts` 钉住。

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

> ⚠️ **`play` 趋势是近似口径**：`play_history` 是「每用户每剧一行、
> `updated_at` 随观看前移」，所以数的是「当天有观看行为的**去重用户数**」，
> 与概览的 `playToday` 同口径 —— **不是逐次播放事件**（表里没有事件流）。
> 实现用 `COUNT(DISTINCT user_id)` + `DATE_ADD(updated_at, INTERVAL 8 HOUR)`
> 分桶；M2 上 `daily_stats` 后修正，接口形态（`metric` + `days` + 日期点数组）不变。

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

实现落点：`statsCacheKey()` 是**唯一构造点**（拼接 `kind` + `role` + `id` + 参数），
**指标权限校验在取缓存之前**执行 —— 放进 loader 的话，被拒的请求命中缓存
就绕过了检查。`admin-system.service.spec.ts` 有三条用例钉住这里：
同人命中缓存、60 秒后过期、**创作者 A 不串到 B**、超管缓存不被 ADMIN 命中。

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

**重算的对照关系**（`scope` 与表的对应）：

| scope | 表 | 重算的列 ← 明细来源 |
|---|---|---|
| `drama` | `drama` | `favorite_count` ← `user_favorite`；`comment_count` ← 可见评论数 |
| `episode` | `drama_episode` | `like_count` ← `user_like`；`comment_count` ← 可见评论数 |
| `comment` | `comment` | `like_count` ← `comment_like` |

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
> 不代表后面没有了。实现里终止条件只有「越过主键上界」这一条
> （`runBatches`），`maxId` 由各表的 `_max.id` 取。

- ⚠️ **不刷 `updated_at`**：这是对账，不是业务变更。刷了它会让
  「按更新时间排序」的出口（如 `drama-status` 回溯最近一条驳回理由）
  把一次维护看成一次编辑（对比 `b04-audit` 的 review **必须**手写
  `updated_at = NOW(3)`，两者刚好相反，别互相照抄）
- **`POST` 而非 `GET`** —— 它是有副作用的写操作
- **仅超管**，且写 `admin_operation_log`（这是能改全站数据的操作），
  `detail` 里带各表修正条数与 `elapsedMs`

**定时任务**：每天凌晨跑一次，把差异数打进日志。差异持续增长说明某处
的原子维护有 bug，是重要的告警信号。
⚠️ **定时部分是 M2**：`ScheduleModule` 尚未在 `app.module.ts` 注册
（`s00-common` 第十节），当前只有超管手动触发；手动触发时 `logger.log`
已经会打出 `dramaFixed` / `episodeFixed` / `commentFixed`。

> 本接口是 `c06-interaction` 5.1 和 `b07-interaction` 5.2 引用的兜底，
> **必须实现** —— 否则那两处提到的对账方案是断的。

> ⚠️ **`drama.likeCount` 不在重算范围内**：点赞是**集维度**（`user_like.episode_id`），
> 而 `drama.like_count` 目前**没有任何模块维护**（c06 只维护 `drama_episode.like_count`），
> 它恒为 0，却被 `c06` 的收藏接口响应和后台内容详情直接读出去。
> 这是既有缺口（`b03` / `c06`），**不是本模块能单方面修的** ——
> 见 §八 待确认第 5 条。

### 5.10 热搜词维护 —— ⚠️ MVP 不做

原设计：`search_hot_word` 是**人工编排**的表（同 `c08-search` 5.6），
后台支持新增、启用/停用、删除、**排序（拖拽）**。

**2026-10-13 产品裁定：MVP 不做维护界面与接口。** 当前状态：

- `search_hot_word` 的数据由 `pnpm seed` 播种（`prisma/seed.ts` 的
  `seedHotWords`，5 个示例词），运维要改只能改 seed 或直接改库
- C 端 `c08-search` 的 `/api/user/search/hot` 不受影响：仍只返回
  `status = ENABLED` 的、按 `sort` 升序
- 错误码 `21504`（`HOT_WORD_EXISTS`）与权限串 `hotword:write`
  **保留定义、暂无消费方**（同 `b05` 的 `21201` 一类的「已登记未实现」）
- 将来要做时，本节原来的 `PUT /hot-words/reorder`（按数组下标重写 `sort`）
  仍然有效 —— `search_hot_word` 没有唯一约束，可以逐条 update

## 六、错误码（本模块占用 `21500-21599`）

| 码 | 含义 | 消费方 |
|---|---|---|
| `21501` | 配置项取值不合法 | `PUT /configs/:key` |
| `21502` | 配置项不存在 | `PUT /configs/:key`（含库里有行但不在 `CONFIG_SCHEMA` 的遗留项） |
| `21503` | 该配置项不允许修改（系统保留项） | ⚠️ **暂无消费方** —— 当前 `CONFIG_SCHEMA` 里没有只读项，先留着码位 |
| `21504` | 热搜词已存在 | ⚠️ **暂无消费方**（热搜词维护 MVP 不做，见 5.10） |
| `21505` | 存储配置取值不合法 | ⚠️ **暂无消费方**（页面编辑已决策不做，见改造方案 D8） |
| `21506` | 对象存储连通性自检失败 | ⚠️ **暂无消费方**：`POST /storage/check` 用 `ok:false` + 逐步骤原因表达，不抛码 |
| `21507` | 该环境不允许在页面修改存储配置 | ⚠️ **暂无消费方**（同上，D8） |
| `21508` | 该存储驱动尚未接入（**数据面**没实现） | `POST /storage/check`：解析出的 driver **不在 `common/storage/storage-profile.ts` 的 `IMPLEMENTED_DRIVERS`（已接入集合）里**时抛它。⚠️ 判据**不是**「允许的驱动集合」`STORAGE_DRIVERS` —— 两者混用会把已接入的 `aws-s3` 误判成「尚未接入」，让它的连通性自检永远做不了。`aws-s3`（P2）与 `aliyun-oss` 均已接入，所以此码现在守的是「driver 名登记了、实现还没接」这种**未来**错误；`CosService` 构造里另有一道同判据的响亮失败（不静默落进 COS 分支） |

> 看板的「该指标你无权看」用的是 `b01` 的 `20102`（不是 400）——
> 这是**权限问题**，前端据此隐藏入口；`10001` 会被读成「参数写错了」。

## 七、验收标准

单测覆盖情况（`pnpm test` 内，不连库）：✅ = 有对应用例，🔶 = 需要 e2e / 真库才能验。

- ✅ 修改 `default_free_episode_count` 为 `999` 返回 `21501`（超出 schema 上限）
  —— 单测 + e2e（e2e 还断言**库里的值没变**）
- ✅ 修改配置后 **5 秒内**生效：`invalidate()` 被调用有单测。⚠️ **成功写路径没有被
  任何用例覆盖**（会改全站生效的配置，属运营动作），端到端时延仍需人工验一次
- ✅ 访问日志接口**不存在**任何删除/修改的 HTTP 方法（控制器路由表逐条断言 + e2e 实打）
- 🔶 提权、审核、下架、调金币、改配置在日志中均有记录，且含操作人 IP
  —— 本模块只保证 `UPDATE_CONFIG` / `REBUILD_COUNTS` 两条由 Service 写、含 `ip`
  （`REBUILD_COUNTS` 那条 e2e 跑得到）；其余三条属 b02/b03/b04/b05
- ✅ 超管看板返回全站数据；`ADMIN` 返回审核维度（**不含用户与资金**）；
  `CREATOR` **仅返回自己作品的数据**
- ✅ **资金边界三处一致**（2026-10-13 裁定「ADMIN 不看资金聚合」）：
  单测焊住「b08 资金可见性 ⇔ `stats:revenue`」；
  e2e 用真守卫链验 `ADMIN` → `b06 /trade/stats` 与 `b09 /income/*` 均 `20102`、
  而订单明细仍 `0`
- ✅ 创作者 A 的看板缓存不会串到创作者 B（并发请求两个创作者验证）
- ✅ `vipCount` 统计与 `SELECT COUNT(*) WHERE vip_expire_at > NOW()` 一致（断言 `gt: now`）
- ✅ `trend` 接口对无数据的日期返回 `value: 0`，不是跳过
- ✅ 时区为 Asia/Shanghai，早上 8 点前查「今日新增」结果正确
  （`stats-time.spec.ts` + e2e 断言最后一个日期桶 = 上海今天）
- — 热搜词停用后 C 端不再返回：**MVP 不做维护**，本模块无此接口；
  C 端行为由 `c08-search` 自己的用例负责

## 八、待确认

1. **看板是否需要导出报表？** M2
2. **是否需要「数据大屏」？** M2
3. **操作日志保留多久？** 建议至少 1 年；MVP 不清理
4. ✅ **已裁决（2026-10-13 产品）：「`ADMIN` 不看资金聚合」**，
   三处同时收紧（`b06 /trade/stats`、`b09 /income/*`、本模块看板），
   权限串 `stats:revenue` 仅超管。
   ⚠️ 当时选的是**「挡聚合、不挡明细」**：`order:read` 仍留给 ADMIN
   （客诉要逐单看订单号与金额）。**残余风险**：ADMIN 理论上能翻页把明细
   自己加总 —— 若将来要彻底封死，需把 `ORDER_READ` 从 ADMIN 移除，
   代价是订单页对 ADMIN 关闭（需产品再拍一次）。见 `permissions.ts` 的
   `STATS_REVENUE` 注释与 `s00-common` §9.1。
5. ⚠️ **`drama.like_count` 无人维护**（既有缺口，本模块不单方面修）：
   点赞是集维度（`user_like.episode_id`），c06 只维护 `drama_episode.like_count`；
   而 `drama.like_count` 被 `c06` 的收藏接口响应与后台内容详情直接读出去，
   恒为 0。要么让 c06 在点赞时同步维护剧级计数，要么把读它的出口改成
   「首集 / 指定集的 `likeCount`」—— 两条都要改既有模块，故上报。
6. **播放趋势的口径**（同上，M2 一并解决）：`play_history` 每用户每剧一行，
   `updated_at` 随观看前移，所以趋势数的是「当天有观看的去重用户数」。
   真正的「每日播放次数」需要事件流或 `daily_stats`。
7. **`ScheduleModule` 未注册**（`s00-common` 第十节）：5.9 的每日自动重算
   要等它注册后才能做（`c04-feed` 也有一处同样的依赖）。
