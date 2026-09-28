# s00 · Common 层契约（共享基础设施）

> 目录 `src/common/` · **所有模块的前置依赖**
> 本文定义「被 18 份文档反复引用但从未被写下来」的东西。**动工前必须先读这份。**

---

## 一、为什么有这份文档

业务模块文档里大量出现 `@OptionalAuth()`、`OperationLogInterceptor`、
`BizException`、`SensitiveWordService` 这类引用，但没有任何一份文档定义它们。

**结果是每个模块作者都在猜。** 本文把这些契约一次性写死。

---

## 二、目录结构

```
src/common/
├── decorators/
│   ├── public.decorator.ts          @Public()
│   ├── optional-auth.decorator.ts   @OptionalAuth()
│   ├── current-user.decorator.ts    @CurrentUser() / @CurrentAdmin()
│   ├── require-role.decorator.ts    @RequireRole()
│   └── log-action.decorator.ts      @LogAction()
├── guards/
│   ├── user-auth.guard.ts           C 端守卫（JWT_SECRET_C）
│   ├── admin-auth.guard.ts          B 端守卫（JWT_SECRET_B）
│   └── roles.guard.ts               角色校验（仅 B 端）
├── interceptors/
│   ├── response.interceptor.ts      统一响应包装
│   └── operation-log.interceptor.ts 操作审计
├── filters/
│   └── all-exceptions.filter.ts     全局异常 → 业务错误码
├── exceptions/
│   └── biz.exception.ts             BizException
├── constants/
│   ├── error-code.ts                错误码常量（全部模块汇总）
│   └── permissions.ts               ROLE_PERMISSIONS
├── access/
│   └── can-play.ts                  **共享纯函数**：付费闸门判定
├── config/
│   ├── config-schema.ts             CONFIG_SCHEMA（sys_config 的类型与边界）
│   ├── sys-config.service.ts        配置读取 + 缓存
│   └── sensitive-word.service.ts    敏感词过滤 + 缓存
└── dto/
    ├── page-query.dto.ts            页码分页入参基类
    └── cursor-query.dto.ts          游标分页入参基类
```

---

## 三、鉴权装饰器

### 3.1 清单

| 装饰器 | 适用端 | 语义 |
|---|---|---|
| `@Public()` | C / B | **完全跳过鉴权**。即使带了 token 也不解析。用于登录、注册、公开配置 |
| `@OptionalAuth()` | **仅 C 端** | 尝试解析 token，**允许无 token**。见 3.2 的精确语义 |
| `@CurrentUser()` | C 端 | 注入当前 `User` 实体；`@OptionalAuth` 下未登录时为 `null` |
| `@CurrentAdmin()` | B 端 | 注入当前 `AdminUser` 实体。**与 `@CurrentUser` 是两个不同的装饰器** |
| `@RequireRole(...roles)` | **仅 B 端** | 角色校验，**任一匹配即通过**（OR 语义） |

> ⚠️ **`@CurrentUser` 和 `@CurrentAdmin` 是两个装饰器，不是同一个。**
> 早期文档在总览里写「toB 也用 `@CurrentUser` 注入 AdminUser」，那是错的。
> 分开的原因：C 端 `User` 和 B 端 `AdminUser` 是两张完全不同的表，
> 类型不同、字段不同，合并成一个装饰器只会让类型标注变成 `User | AdminUser`。

### 3.2 ⚠️ `@OptionalAuth()` 的精确语义（**这条不定，C 端四个模块都写不了**）

| 请求头 | 行为 |
|---|---|
| **无** `Authorization` | 按**匿名**处理，`@CurrentUser()` 得到 `null`，**放行** |
| 有 `Authorization: Bearer <合法 token>` | 解析并注入用户 |
| 有 `Authorization` 但**签名无效 / 已过期 / 格式错误** | **返回 `20003` 拒绝**，不降级为匿名 |
| 有 token 但用户已**被禁用** | **返回 `20004` 拒绝** |

**为什么无效 token 要拒绝而不是降级匿名：**

用户带着一个过期 token 打开 App，如果服务端静默按匿名处理，他会看到
「免费集能看、付费集全锁」——**但界面上他还显示着登录状态**。
这种「看起来登录了、实际是匿名」的状态会导致大量无意义的客诉。

**拒绝对客户端是明确的信号**：收到 `20003` → 刷新 token 或跳登录页。
Flutter 端应把这个错误码统一拦截处理。

**为什么不禁用 token 时放行：** 这是转化漏斗的第一环——
未登录用户必须能刷到内容，撞到付费墙才有机会引导注册。

### 3.3 `@RequireRole()` 的用法

```ts
// 单角色
@RequireRole(AdminRole.SUPER_ADMIN)

// 多角色（OR 语义：满足任一即可）
@RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)
```

**`AdminRole` 只有三个值**：`SUPER_ADMIN` / `ADMIN` / `CREATOR`。
文档里写的 `SUPER_ADMIN / CREATOR` 就对应上面的多角色写法。

⚠️ **`ADMIN` 不在 `b03-content` 和 `s01-upload` 的任何写接口里** ——
见总览权限矩阵的职责分离说明（ADMIN 有审核权，不能同时有内容生产权）。

### 3.4 「ADMIN+」的含义

文档里出现的 `ADMIN+` 指「**`SUPER_ADMIN` 或 `ADMIN`**」，即
`@RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)`。

用在纯运营配置类接口（分类 / 标签 / 运营位 / 热搜词）——
这类不涉及内容生产，不破坏审核的职责分离。

---

## 四、守卫执行顺序

```
请求
  ↓
① @Public() ？ ──是──→ 跳过鉴权，直接放行
  ↓ 否
② 判定端：路径以 /api/admin 开头 → AdminAuthGuard
          其余                 → UserAuthGuard
  ↓
③ @OptionalAuth() 且无 Authorization 头 ？ ──是──→ 按匿名注入 null，放行
  ↓ 否
④ 解析 JWT（用对应端的密钥）
   失败 → 20003
  ↓
⑤ 校验 payload.type 是否匹配端（'user' / 'admin'）
   不匹配 → 20003        ← 第二道防线，防密钥配错
  ↓
⑥ **回查数据库**校验 status
   禁用 → 20004（C 端）/ 20103（B 端）
  ↓
⑦ B 端：RolesGuard 校验 @RequireRole
   ⚠️ **回查 admin_user.role，不信 token 里的 role**
   不匹配 → 20102
  ↓
⑧ 注入 @CurrentUser() / @CurrentAdmin()
  ↓
控制器
```

**「回查数据库」是刻意的**：无状态 JWT 的 payload 在签发时就固定了。
若只信 token，超管被降级为 ADMIN 后，**他的旧 token 在 7 天内仍是超管**；
用户被封禁后也还能继续用 7 天。

回查的代价是每个请求多一次主键查询。MVP 阶段直接查库即可
（数据量到瓶颈再加 Redis 缓存，但**封禁/降级时必须主动清缓存**）。

---

## 五、统一响应与错误

### 5.1 响应包装

`ResponseInterceptor` 全局注册，控制器**直接返回业务数据**：

```ts
// 控制器
return { id: 1, nickname: '张三' };

// 客户端收到
{ "code": 0, "message": "success", "data": { "id": 1, "nickname": "张三" } }
```

**已经包过的不要重复包**：拦截器要跳过已经含 `code` 字段的返回值
（例如文件流、或某些特殊接口）。

### 5.2 `BizException`

```ts
export class BizException extends HttpException {
  constructor(
    public readonly code: number,
    message?: string,
    public readonly data?: unknown,     // ← 必须支持，见下
  ) {
    super(message ?? ERROR_MESSAGE[code] ?? '操作失败', HttpStatus.OK);
  }
}
```

**HTTP 状态码恒为 200**（业务失败也是 200 + 非 0 code），
只有未捕获异常才返回 5xx。

**`data` 载荷是必需的** —— `s01-upload` 的 `complete` 校验失败时要返回：

```jsonc
{ "code": 10406, "message": "缺少 3 个切片文件",
  "data": { "mediaStatus": "INVALID", "missing": ["seg_0016.ts", "seg_0017.ts"] } }
```

`message` 从 `ERROR_MESSAGE` 表按 code 取默认值，允许调用处覆盖。

### 5.3 全局异常过滤器

| 捕获到的异常 | 处理 |
|---|---|
| `BizException` | 原样输出 `{ code, message, data }` |
| `ValidationPipe` 抛出的参数校验错误 | 转 `10001`，`data` 带字段级错误明细 |
| Prisma `P2002`（唯一冲突） | **不自动转换** —— 各模块必须显式捕获转成业务码（如 `20001` / `20302`）。落到这里说明漏处理了 → 记 `error` 日志 + 返回 `90001` |
| Prisma 其他错误 | 记 `error` 日志（含完整堆栈）→ 返回 `90002` |
| 其他未捕获异常 | 记 `error` 日志 → 返回 `90001` |

⚠️ **生产环境绝不把原始异常信息返回给客户端**（会泄露表结构、SQL、文件路径）。

### 5.4 系统级错误码（`90000-99999`）

| 码 | 含义 |
|---|---|
| `90001` | 系统繁忙，请稍后重试 |
| `90002` | 数据库操作异常 |
| `90003` | 外部服务异常（对象存储 / CDN / 转码） |

> 这一区间**只有这三个**。其余错误一律由业务模块在自己的区间内定义。
> 通用参数错误用 `10001`。

### 5.5 通用错误码（`10000-19999`）

| 码 | 含义 | 归属 |
|---|---|---|
| `10001` | 请求参数不合法 | 全局 `ValidationPipe` |
| `10400-10499` | 上传相关 | `s01-upload` |

---

## 六、操作日志

### 6.1 `@LogAction()` 装饰器

```ts
export interface LogActionOptions {
  /** 动作码，写进 admin_operation_log.action */
  action: string;
  /** 目标类型，写进 target_type。默认取控制器路径的第一段 */
  targetType?: string;
  /** 从哪个路由参数取目标 id。默认 'id'；取不到则为 null */
  targetIdParam?: string;
}
export const LogAction = (opts: LogActionOptions) => SetMetadata(LOG_ACTION_KEY, opts);
```

**用法**：

```ts
@LogAction({ action: 'AUDIT_REVIEW', targetType: 'episode' })
@Post('audit/review')
async review(@Body() dto: ReviewDto) { ... }
```

### 6.2 拦截器行为

**只记录带 `@LogAction()` 的接口** —— 不做「自动记录所有写操作」。

理由：自动推断出来的 `action` 是 `POST:/api/admin/content/dramas` 这种
URL 字符串，可读性差、且无法区分同路径的不同语义。**显式标注更可靠**，
代价是每个写接口加一行装饰器。

| 记什么 | 来源 |
|---|---|
| `adminUserId` | `@CurrentAdmin()` |
| `action` / `targetType` / `targetId` | `@LogAction()` 配置 + 路由参数 |
| `ip` | `req.ip` |
| `detail` | `{ body: <脱敏后的请求体> }` |

### 6.3 ⚠️ 三条硬约束

1. **必须在 `tap`/`catchError` 里写，且不阻塞响应** —— 日志写失败
   **绝不能**让业务请求失败（`void log().catch(...)` 吞掉）
2. **必须脱敏**：`password` / `oldPassword` / `newPassword` /
   `tmpSecretKey` / `sessionToken` 等字段一律替换为 `***`
3. **「变更前后」不在拦截器里做** —— 拦截器只有请求体，拿不到变更前的值。
   需要 before/after 的高危操作（改价、调金币、调 VIP、改配置）
   **由 Service 显式写一条带完整 detail 的日志**，不要指望拦截器

### 6.4 高危操作清单（必须显式写日志）

| action | 归属 |
|---|---|
| `CREATE_CREATOR` / `CREATE_ADMIN` / `RESET_PASSWORD` / `TOGGLE_STATUS` | `b02-account` |
| `AUDIT_REVIEW`（通过/驳回同一个动作码，`action` 记在 `detail` 里） | `b04-audit` |
| `DRAMA_OFFLINE` / `DRAMA_ONLINE` | `b03-content` |
| `REPORT_HANDLE` / `COMMENT_HIDE` | `b07-interaction` |
| `ADJUST_COIN` / `ADJUST_VIP` / `USER_BAN` | `b05-user` |
| `UPDATE_CONFIG` / `REBUILD_COUNTS` | `b08-system` |

---

## 七、共享服务与纯函数

### 7.1 `can-play.ts`（**纯函数，不是 Service**）

```ts
export function canPlay(
  user: { vipExpireAt: Date | null } | null,
  episode: { isFree: boolean; id: number },
  unlockedEpisodeIds: Set<number>,
  now = new Date(),
): boolean {
  if (episode.isFree) return true;
  if (!user) return false;
  if (user.vipExpireAt && user.vipExpireAt > now) return true;
  return unlockedEpisodeIds.has(episode.id);
}
```

**被 `c03-content`（详情页锁图标）和 `c05-play`（播放闸门）共用。**
做成纯函数而非 Service，是为了让两个模块互不依赖、各自查表。

### 7.2 `SysConfigService`

```ts
@Injectable()
export class SysConfigService {
  /** 按 CONFIG_SCHEMA 转型后返回；缺 key 时返回默认值 */
  async get<K extends keyof typeof CONFIG_SCHEMA>(key: K): Promise<ConfigValue<K>>;
  /** 批量读取，避免多次 await */
  async getMany(keys: string[]): Promise<Record<string, unknown>>;
  /** 写操作后必须调用，否则最多 5 分钟才生效 */
  async invalidate(): Promise<void>;
}
```

**缓存策略双保险**：写操作后立即 `invalidate()` + 5 分钟兜底过期。
即使某处忘了调用，最多 5 分钟也会生效。

### 7.3 `SensitiveWordService`

```ts
@Injectable()
export class SensitiveWordService {
  /** 过滤文本。BLOCK 级命中 → 抛 20901/20201；REPLACE 级 → 替换为 * */
  async filter(text: string): Promise<{ text: string; blocked: boolean }>;
  /** 词库增删后由 b07 调用 */
  async invalidate(): Promise<void>;
}
```

**被 `c06-interaction`（评论）和 `c02-account`（昵称）共用。**
同样是「写后立即失效 + 60 秒兜底」。

---

## 八、DTO 与响应契约

**服务同样的 API 给 Flutter App 和 Vue 后台，以下约定必须全局一致。**

### 8.1 类型约定

| 类型 | 约定 | 反例 |
|---|---|---|
| **ID** | `number` | ❌ 字符串 id（BigInt 序列化问题见 8.4） |
| **金额** | `number`，单位**分** | ❌ 浮点元。`10000` 是精确的，`100.00` 不是 |
| **金币** | `number`，整数 | |
| **枚举** | **字符串**，与 Prisma enum 完全一致（大写） | ❌ 数字码 |
| **时间** | **ISO 8601 UTC 字符串**（`2026-09-28T10:00:00.000Z`） | ❌ Unix 时间戳 |
| **空值** | `null` | ❌ `""` / `0` / 省略字段 |

**枚举用字符串的理由**：前端可以直接 `status === 'ONLINE'` 判断，
不需要维护一份数字↔名称的映射表。新增枚举值时也不会因为插队而错位。

**时间用 UTC + ISO 的理由**：客户端负责转本地时区展示。
服务端**只在统计聚合时**用 `Asia/Shanghai`（`b08-system` 5.6），
两者不冲突 —— 一个是**传输格式**，一个是**聚合口径**。

### 8.2 分页

**页码分页**（列表型：后台表格、收藏列表）：

```jsonc
// 请求 ?page=1&pageSize=20
{ "code": 0, "data": { "list": [...], "total": 137, "page": 1, "pageSize": 20 } }
```

**游标分页**（信息流型：推荐流、观看历史、评论列表）：

```jsonc
// 请求 ?cursor=<opaque>&limit=20
{ "code": 0, "data": { "list": [...], "nextCursor": "eyJpZCI6NDB9", "hasMore": true } }
```

- `pageSize` / `limit` 上限 **100**，默认 **20**，超出按上限截断（不报错）
- `cursor` 一律 **base64 编码的不透明串**，客户端不得构造
- `nextCursor` 为 `null` 时表示没有下一页

基类：`PageQueryDto` / `CursorQueryDto`，各模块继承。

### 8.3 数组与批量

批量操作的入参统一为 `{ "ids": [1, 2, 3] }`，**不要用裸数组**。
裸数组无法扩展（将来要加 `remark` 等参数就得改协议）。

### 8.4 BigInt 序列化（**容易踩**）

Prisma 的 `BigInt` 字段（如 `drama_episode.videoSize`）**`JSON.stringify` 会直接抛错**。

全局配置：`BigInt.prototype.toJSON = function () { return Number(this); }`，
或在该字段的 DTO 里显式 `Number(x)`。

**选前者**：一次性解决，避免每个 DTO 都要记得转。

---

## 九、权限字符串

`common/constants/permissions.ts` —— **单一事实来源**。
前端用它渲染菜单，守卫用它拦截。**两者必须一致**。

```ts
export const ROLE_PERMISSIONS: Record<AdminRole, string[]> = {
  SUPER_ADMIN: ['*'],                       // 通配

  ADMIN: [
    'audit:review',        // b04-audit
    'content:read',        // b03-content（**只读**）
    'category:write',      // b03-content 分类维护
    'tag:write',           // b03-content 标签维护
    'banner:write',        // b03-content 运营位维护
    'hotword:write',       // b08-system 热搜词维护
    'interaction:manage',  // b07-interaction
    'order:read',          // b06-trade（**只读**）
    'stats:review',        // b08-system 审核维度看板
  ],

  CREATOR: [
    'drama:write:own',     // b03-content 建剧/改剧（仅自己的）
    'episode:write:own',   // b03-content 加集 + s01-upload 传片
    'drama:submit',        // b03-content 提交/撤回审核
    'stats:own',           // b08-system 仅自己作品的数据
  ],
};
```

> ⚠️ **ADMIN 没有 `content:write`、没有 `content:offline`。**
> 前者会让「自己传自己审」成为可能，后者是超管专属。
> 分类/标签/运营位/热搜词是**纯运营配置**，不涉及内容生产，所以给了 ADMIN。

---

## 十、依赖清单

**当前 `package.json` 里没有这些，动工前必须安装。**

| 包 | 用途 | 引用处 |
|---|---|---|
| `@nestjs/jwt` | JWT 签发与校验 | `c01` / `b01` / `c05` |
| `@nestjs/throttler` | 限流（注册、登录、搜索） | `c01` / `c08` |
| `@nestjs/schedule` | 定时任务（缓存兜底、对账、清理旧切片） | `c04` / `b08` / `s01` |
| `class-validator` + `class-transformer` | DTO 校验 | 全局 |
| `cos-nodejs-sdk-v5` | 腾讯云 COS（服务端读取 m3u8） | `s01` |
| `qcloud-cos-sts` | STS 临时凭证签发 | `s01` |
| `dayjs` | 日期计算（VIP 天数叠加） | `c07` / `b05` |

**已装的**：`@nestjs/common` / `@nestjs/core` / `@nestjs/platform-express` /
`@prisma/client` / `@prisma/adapter-mariadb` / `bcryptjs` / `reflect-metadata` / `rxjs`

---

## 十一、环境变量契约

`.env.example` 必须与下表一致。**当前缺 5 个**。

| 变量 | 必填 | 说明 |
|---|---|---|
| `DATABASE_URL` | ✅ | MySQL 连接串 |
| `PORT` | ✅ | 服务端口（当前 3200） |
| `JWT_SECRET_C` | ✅ | C 端 JWT 密钥 |
| `JWT_SECRET_B` | ✅ | B 端 JWT 密钥 |
| `JWT_EXPIRES_IN` | ✅ | 默认 `7d` |
| **`PLAYLIST_SECRET`** | ✅ | **播放列表 token 密钥**（`c05` 5.3）。**必须与两个 JWT 密钥都不同** |
| **`CDN_BASE`** | ✅ | CDN 域名，如 `https://cdn.example.com`（`c05` 5.3） |
| **`CDN_AUTH_KEY`** | ✅ | CDN TypeD 鉴权密钥（`c05` 5.3）。**仅服务端持有** |
| **`COS_REGION`** | ✅ | 如 `ap-guangzhou` |
| **`COS_BUCKET`** | ✅ | 如 `hongguo-media-1300000000` |
| `COS_SECRET_ID` / `COS_SECRET_KEY` | ✅ | **服务端自己的密钥**（读 m3u8、ListObjects），与 STS 临时凭证不同 |
| `COS_APP_ID` | ✅ | 用于拼 STS policy 的 resource |
| `NODE_ENV` | ✅ | 生产环境用于拒绝降级模式启动 |

> ⚠️ **`.env.example` 里现有的 `OSS_*` 四个变量已废弃** ——
> 存储从阿里云 OSS 改成了腾讯云 COS。且其中的注释
> 「对象存储 M2 接入前可留空」**与 `s01` 的定位矛盾** ——
> COS 直传是 **MVP 必需**，不是 M2。

### 11.1 降级模式（本地开发无 COS）

`COS_BUCKET` 为空时进入降级模式：文件写本地 `./storage/`，
`main.ts` 用 `ServeStaticModule` 托管。

**启动时必须断言**：`NODE_ENV === 'production'` 且处于降级模式 → **拒绝启动**。

---

## 十二、全局配置（`main.ts`）

```ts
const app = await NestFactory.create(AppModule);

app.setGlobalPrefix('api');

app.useGlobalPipes(new ValidationPipe({
  whitelist: true,             // 剥离未声明的字段
  forbidNonWhitelisted: false, // 不报错，静默剥离（对客户端更宽容）
  transform: true,             // 自动转型（query 的 string → number）
  transformOptions: { enableImplicitConversion: true },
}));

app.useGlobalInterceptors(
  new ResponseInterceptor(),
  new OperationLogInterceptor(...),
);
app.useGlobalFilters(new AllExceptionsFilter());

// 允许后台（不同端口）跨域
app.enableCors({ origin: true, credentials: true });
```

**顺序有讲究**：

- `ResponseInterceptor` 在 `OperationLogInterceptor` **之前** —— 日志拦截器
  要能看到业务返回值（`tap` 里拿到的是包装前的数据）
- `ValidationPipe` 必须开 `transform` —— 否则 query 参数全是字符串，
  `@Query('page') page: number` 拿到的会是 `"1"`
