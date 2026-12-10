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
├── common.module.ts                @Global。JwtModule 空配置注册 —— 密钥按用途在
│                                   签发/校验时显式传入，不在这里绑死
├── env.ts                          运行环境判定。**全项目唯一的 `NODE_ENV` 读取点**
├── prisma-error.ts                 Prisma 错误识别（按 code 形态判，不用 instanceof）
├── throttle.ts                     限流阈值，可被环境变量覆盖（e2e 需放宽）
├── auth/
│   ├── jwt-key.service.ts          JWT 密钥读取：userSecret / adminSecret / playlistSecret
│   ├── jwt-payload.ts              各类 token 载荷的类型定义。
│   │                               ⚠️ 字段名是 **`type`**（不是 `typ`），见 3.2
│   ├── current-actor.ts            @CurrentUser()/@CurrentAdmin() 注入的实体类型
│   │                               （不含 passwordHash，类型系统同步排除）
│   └── request-end.ts              端判定与 pathname 提取；全局前缀常量也在这里
├── decorators/
│   ├── auth.decorators.ts          @Public() / @OptionalAuth() / @CurrentUser()
│   │                               / @CurrentAdmin() —— **四个在同一个文件里**，
│   │                               没有单独的 public.decorator.ts
│   ├── require-role.decorator.ts   @RequireRole()
│   └── log-action.decorator.ts     @LogAction()
├── guards/
│   ├── user-auth.guard.ts          C 端守卫（JWT_SECRET_C）
│   ├── admin-auth.guard.ts         B 端守卫（JWT_SECRET_B）
│   └── roles.guard.ts              角色校验（仅 B 端）
├── interceptors/
│   ├── response.interceptor.ts     统一响应包装（**非 JSON 响应要绕开它，见 5.1**）
│   └── operation-log.interceptor.ts 操作审计
├── filters/
│   └── all-exceptions.filter.ts    全局异常 → 业务错误码
├── exceptions/
│   └── biz.exception.ts            BizException
├── constants/
│   ├── error-code.ts               `EC`（码值）+ `ERROR_MESSAGE`（文案），
│   │                               **两者必须一一对应**，由 error-code.spec.ts 守着
│   ├── permissions.ts              ROLE_PERMISSIONS
│   └── password-policy.ts          密码策略（c01 与 b01 共用，避免两端强度分叉）
├── access/
│   └── can-play.ts                 **共享纯函数**：付费闸门判定（c03/c05/c07 共用）
├── config/
│   ├── config-schema.ts            CONFIG_SCHEMA —— **`sys_config` 表**的类型与边界。
│   │                               ⚠️ 这**不是**环境变量的 schema，两者极易混淆
│   ├── sys-config.service.ts       配置读取 + 缓存
│   └── sensitive-word.service.ts   敏感词过滤 + 缓存
├── dto/
│   ├── pagination.dto.ts           PageQueryDto / CursorQueryDto
│   │                               + pageResult / cursorResult / encode/decodeCursor
│   └── validation.factory.ts       class-validator 错误树 → `{字段: [文案]}`（递归拍平）
├── play/                           ✅ 播放侧共用（`c05-play` 与 `b04-audit` 都注入）
│   ├── slice-url.ts                切片地址签名：CDN TypeD / COS 预签名**按配置自动选**
│   ├── cdn-url.ts                  CDN TypeD 签名（`t` 是**生成时刻**，不是过期时刻）
│   └── rewrite-playlist.ts         改写 m3u8 下发（纯函数，切片名自校验）
└── storage/                        ✅ `s01-upload` 已落地
    ├── cos.service.ts              服务端 COS 客户端（读 / ListObjects / 写 / 删）
    │                               ⚠️ **不碰密钥** —— 密钥存 drama_episode.hls_key
    └── sts.service.ts              STS 临时凭证签发（限定前缀的**只写**权限）
```

**`src/modules/upload/`**（`00-OVERVIEW` 第 17 号共享模块，✅ 已落地）：

```
src/modules/upload/
├── upload.module.ts               两个 Controller 分端，共用一个 Service
├── admin-upload.controller.ts     /api/admin/upload/*  （SUPER_ADMIN / CREATOR）
├── user-upload.controller.ts      /api/user/upload/sts （需登录）
├── upload.service.ts              init / complete / status / sts
├── upload-scene.ts                场景白名单（纯数据 + 纯函数）
├── m3u8.ts                        HLS 解析与校验（纯函数）
└── dto/upload.dto.ts
```

> **放在 `modules/upload/` 而不是 `modules/admin/upload/`**：它同时服务两端，
> 归属任何一侧都会让另一侧反向依赖。

---

## 三、鉴权装饰器

### 3.1 清单

| 装饰器 | 适用端 | 语义 |
|---|---|---|
| `@Public()` | C / B | **完全跳过鉴权**。即使带了 token 也不解析。用于登录、注册、公开配置，以及**用 query token 自鉴权的接口**（见下方说明） |
| `@OptionalAuth()` | **仅 C 端** | 尝试解析 token，**允许无 token**。见 3.2 的精确语义 |
| `@CurrentUser()` | C 端 | 注入当前 `User` 实体；`@OptionalAuth` 下未登录时为 `null` |
| `@CurrentAdmin()` | B 端 | 注入当前 `AdminUser` 实体。**与 `@CurrentUser` 是两个不同的装饰器** |
| `@RequireRole(...roles)` | **仅 B 端** | 角色校验，**任一匹配即通过**（OR 语义） |

> ⚠️ **`@CurrentUser` 和 `@CurrentAdmin` 是两个装饰器，不是同一个。**
> 早期文档在总览里写「toB 也用 `@CurrentUser` 注入 AdminUser」，那是错的。
> 分开的原因：C 端 `User` 和 B 端 `AdminUser` 是两张完全不同的表，
> 类型不同、字段不同，合并成一个装饰器只会让类型标注变成 `User | AdminUser`。

#### ⚠️ 什么时候该用 `@Public()` 而不是 `@OptionalAuth()`

判据是**凭证从哪来**：

| 凭证位置 | 用哪个 | 例子 |
|---|---|---|
| `Authorization` 头（可带可不带） | `@OptionalAuth()` | `GET /play/episodes/:id` |
| **query 参数里的自签 token** | **`@Public()`** | `GET /play/playlist/:id?token=`、`GET /play/key/:id?token=` |

**为什么会漏**：这两类接口在业务上"都是不强制登录"，很容易顺手写
`@OptionalAuth()`。但 `@OptionalAuth()` 解决的是"请求头里有没有 JWT"，
而这类接口的 `uid` 来自 query token，**与请求头无关**。

更要注意的是**默认值**：`UserAuthGuard` 对「没有 `Authorization` 头、
且没标 `@Public()` / `@OptionalAuth()`」的请求**直接抛 `EC.UNAUTHORIZED`**。
所以漏标的表现是**接口永远返回 `20003`**，根本走不到 token 校验那一步 ——
而播放器请求 m3u8 时从来不带 `Authorization` 头，于是这条路径 100% 失败。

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

⚠️ **`ADMIN` 不在 `b03-content` / `s01-upload` 的「内容生产」写接口里** ——
建剧、加集、传片、编辑、提交/撤回审核、上下架，一律不含 ADMIN。
见总览权限矩阵的职责分离说明（ADMIN 有审核权，不能同时有内容生产权）。

### 3.4 「ADMIN+」的含义

文档里出现的 `ADMIN+` 指「**`SUPER_ADMIN` 或 `ADMIN`**」，即
`@RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)`。

用在**纯运营配置**类接口 —— 这类不产生内容，不破坏审核的职责分离：

| 权限串 | 接口 |
|---|---|
| `category:write` / `tag:write` / `banner:write` / `hotword:write` | 分类 / 标签 / 运营位 / 热搜词 |
| **`drama:sort`** | **剧的推荐加权**（`PUT /dramas/:id/sort`） |

> ⚠️ **`drama:sort` 归 ADMIN 是产品决策（2026-09-30），不是疏漏。**
> 它看着像内容字段（`drama` 表上的一列），实际是**流量分配权** ——
> `c04-feed` 的推荐流打分公式里它是唯一的人工项（`+ w5 × 人工加权(sort)`）。
> 所以它与 `banner` 同类，而不是与 `title` / `cover` 同类。
> **创作者不在此列**：给自己加曝光等于自我推广，且字段一旦对创作者开放，
> 所有人都会拉满、权重失效。

---

## 四、守卫执行顺序

```
请求
  ↓
⓪ 非 HTTP 上下文（定时任务等）？ ──是──→ 放行，交给各自的守卫
  ↓ 否
① @Public() ？ ──是──→ 跳过鉴权，直接放行
  ↓ 否
② 判定端：路径以 /api/admin 开头 → AdminAuthGuard
          其余                 → UserAuthGuard
  ↓
③ @OptionalAuth() 且**完全没有** Authorization 头 ？ ──是──→ 按匿名注入 null，放行
  ↓ 否
③′ **有 Authorization 头但格式错误** → 20003（**不降级为匿名**）
  ↓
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

### 4.1 端判定必须**大小写不敏感** ⚠️

Express 5 的路由默认大小写不敏感 —— `GET /api/Admin/auth/me` 会**正常命中**
后台控制器。端判定若写成大小写敏感的 `startsWith('/api/admin/')`，
该请求会被判为「非 B 端」→ `AdminAuthGuard` 直接放行 →
落到 `UserAuthGuard` 用**C 端密钥**验签 → **任意注册用户的 token 都能执行后台接口**。

这条路径是**实测复现过的**，不是理论风险：

```
POST /api/Admin/auth/logout
Authorization: Bearer <普通用户的有效 token>
→ {"code":0}
```

所以 `isAdminRequest()` 在比较前统一 `toLowerCase()`。
**不要**改成依赖「大小写敏感路由」—— 那需要改 Express 配置，
且守卫的安全性不该寄托在路由配置上。

### 4.1b 端判定必须取**路由器实际匹配的 pathname** ⚠️

**第二条实测复现过的越权路径**，与 4.1 是同一类：守卫与路由器的判定
依据必须一致，否则两者之间的缝隙就是绕过。

Express 用 `parseUrl(req).pathname` 匹配路由，而 `req.originalUrl`
**从不被改写**。请求行可以写成 absolute-form（RFC 7230 §5.3.2）：

```http
POST http://example.com/api/admin/auth/logout HTTP/1.1
Authorization: Bearer <普通用户的有效 token>
```

Node 把 `req.url` 原样设为 `http://example.com/api/admin/auth/logout`。
路由器用 `url.parse()` 取出 pathname `/api/admin/auth/logout`，
**正常命中后台控制器**；而守卫若比较 `originalUrl`，会认为「这不是 B 端」
→ 放行 → 落到 `UserAuthGuard` 用 C 端密钥验签 → **C 端 token 通过**。

修复前的实测结果：

```bash
curl --request-target 'http://example.com/api/admin/auth/logout' \
     -X POST http://host/ -H "Authorization: Bearer <C 端 token>"
→ {"code":0,"message":"success","data":{"ok":true}}
```

**为什么危害比 4.1 更大**：`/logout` 能过是因为它没有 `@CurrentAdmin()` 参数；
换成任何**不消费 `@CurrentAdmin()` 的后台接口**（列表、详情这类靠路由参数
驱动的，恰恰是 b03–b08 的主流形态），它就是完全敞开的 —— 而且
`RolesGuard` 与 `OperationLogInterceptor` 用的是同一个判定，会**一起被跳过**，
连 `@RequireRole` 都拦不住，审计也不留痕。

**修法**：取 `req.path`。Express 把它定义为 `parseUrl(req).pathname`，
与路由器**是同一份计算**，两者从此不可能再产生分歧。
**不要**退回去手写 `originalUrl.split('?')[0]` —— 那只解决了查询串，
解决不了 scheme+host。

### 4.2 为什么要区分「没带头」和「头格式错」

`@OptionalAuth()` 下：

- **完全没有** `Authorization` 头 → 匿名放行，`@CurrentUser()` 得到 `null`
- **有头但格式错误**（`Basic xxx`、`Bearer` 无 token、多段）→ **20003 拒绝**

后者若静默降级为匿名，用户带着损坏的 token 打开 App 会看到
「界面显示已登录、内容全是锁」，产生大量无意义客诉。
拒绝是明确信号 —— 客户端收到 20003 就刷新 token 或跳登录页。

因此 `parseAuthHeader()` 返回三态（`absent` / `malformed` / `bearer`）。

> 早期还有一个二态的 `extractBearer()`（取不到就返回 `null`），
> **已删除** —— 留一个宽松版在同一个文件里，迟早有人把它用到鉴权路径上，
> 那就是「坏 token 静默降级为匿名」。鉴权只允许走三态的那个。

### 4.3 `@CurrentUser()` / `@CurrentAdmin()` 注入的实体**不含 `passwordHash`**

守卫查询时显式 `omit: { passwordHash: true }`。

原因：注入的实体挂在 `req` 上，会流经拦截器、过滤器、日志、错误上报。
一旦带上 `passwordHash`，任何一处 `console.log(req)` 或异常堆栈快照
都会把它写进日志系统。需要校验密码的场景（改密、二次验证）
**自己再查一次**，见 `admin-auth.service.ts` 的 `changePassword()`。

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

**已经包过的不要重复包**：拦截器要跳过已经同时含 `code` / `message` / `data`
三个键的返回值（`response.interceptor.ts:19-27`）——这条是为内部转发准备的，
**不是给文件流用的**，见下。

#### ⚠️ 非 JSON 响应：不能"直接返回 `string` / `Buffer`"

拦截器只有两个跳过条件：返回值是 `StreamableFile`，或是个含
`code`+`message`+`data` 三键的对象。**`string` 与 `Buffer` 都不在其中**：

| 控制器返回 | 实际下发给客户端 | 结果 |
|---|---|---|
| `return '#EXTM3U...'` | `{"code":0,"message":"success","data":"#EXTM3U..."}` | ❌ 播放器解析失败 |
| `return buf`（`Buffer`） | `{"code":0,...,"data":{"type":"Buffer","data":[...]}}` | ❌ 同上 |

**两种正确写法，任选其一**（`c05-play` 的播放列表与密钥端点用第 ① 种）：

**① `@Res()` 手动写响应** —— 适合小体积、要精确控头的场景：

```ts
@Get('playlist/:id')
async playlist(@Param('id') id: number, @Res() res: Response) {
  const body = await this.play.rewritePlaylist(+id, uid);   // 失败时抛 BizException
  res.set('Content-Type', 'application/vnd.apple.mpegurl');
  res.set('Cache-Control', 'no-store');
  res.send(body);            // ← 原样下发，长度由 Express 自动算
}
```

**② `StreamableFile`** —— 框架托管，适合大文件 / 导出：

```ts
return new StreamableFile(buf, {
  type: 'application/octet-stream',   // ⚠️ 不写会用默认值，可能不符预期
  length: buf.length,                 // ← 传 Buffer 时框架会自动补，显式写更清楚
});
```

> **两种写法都能带 `Content-Length`。** `StreamableFile` 传 **`Buffer`**（而不是
> `ReadStream`）时，框架会用 `buffer.length` 补上 `Content-Length`
> （`@nestjs/common` 的 `streamable-file.js` + `platform-express` 的
> `applyStreamHeaders`）。**只有传 `ReadStream` 才没有长度**——流的长度本来就未知。
>
> ⚠️ 早期文档写的是"`StreamableFile` 不带 `Content-Length`，所以密钥端点只能
> 用 `@Res()`"，**那是错的**（实测读源码确认：传 Buffer 会带）。
>
> **不管用哪种，都不能 `return buf` 或 `return someString`。**
>
> 本模块的两个接口体积都很小（16 字节 / 几 KB），且都要精确控制 `Content-Type`
> 与 `Cache-Control`，所以**推荐 ①**。`StreamableFile` 更适合将来的导出类接口。

> 注入 `@Res()` 后 NestJS 进入**手动模式**：该 handler 的返回值被丢弃
> （不会二次发送），错误仍照常 `throw BizException`，异常过滤器行为不变。
>
> 实测（Express 5）：`res.send()` 之后再被拦截器调 `res.status(200)`
> **不抛错**，响应原样下发且 `Content-Length` 自动带上（`string` 与 `Buffer`
> 都一样）。所以这个逃生口是安全的，不需要给拦截器加例外。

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

**业务失败恒为 HTTP 200**（200 + 非 0 code），
**框架级拒绝保留语义化状态码**，未捕获异常返回 5xx：

| 来源 | HTTP | code |
|---|---|---|
| `BizException`（业务失败） | **200** | 异常自带的 code |
| 参数校验失败 | 400 | `10001` |
| 限流 | **429** | `20006` |
| 路由 / 方法不存在 | 404 / 405 | `10002` |
| 框架抛的 401/403 | 200 | `20003` / `20102` |
| 其余 4xx（413 / 415 / 431 …） | 原样保留 | `10001` |
| Prisma 已知错误 | **500** | `90002` / `90001` |
| 未捕获异常 | **500** | `90001` |

⚠️ 保留 429 / 404 而不是统统压成 200 是**刻意的**：

- **429** —— 网关和 CDN 直接按状态码限流，不必解析响应体；客户端也能
  只凭状态码决定「退避重试」
- **404** —— 「接口写错了」和「服务挂了」必须可区分。早期实现把 404
  兜底成 `90001 系统繁忙` + HTTP 200，排查时会去翻服务端日志，
  而真正的问题在前端路由
- **5xx** —— 依赖 HTTP 状态码告警的监控才看得到崩溃。全都返回 200
  的话，服务端在持续 500 而监控一片安静

**`data` 载荷是必需的** —— `s01-upload` 的 `complete` 校验失败时要返回：

```jsonc
{ "code": 10406, "message": "缺少 3 个切片文件",
  "data": { "mediaStatus": "INVALID", "missing": ["seg_0016.ts", "seg_0017.ts"] } }
```

`message` 从 `ERROR_MESSAGE` 表按 code 取默认值，允许调用处覆盖。

### 5.3 全局异常过滤器

| 捕获到的异常 | 处理 |
|---|---|
| `BizException` | 原样输出 `{ code, message, data }`，HTTP 200。**业务失败不记日志**（是常态） |
| `ValidationPipe` 抛出的参数校验错误 | 转 `10001`，HTTP 400，`data` 带字段级错误明细 |
| `ThrottlerException` | 转 `20006`，HTTP 429，记 **warn**（高频，记 error 会被低成本刷爆日志） |
| 路由 / 方法不存在 | `10002`，HTTP 404 / 405，不记日志 |
| Prisma `P2002`（唯一冲突） | **不自动转换** —— 各模块必须显式捕获转成业务码（如 `20001` / `20302`）。落到这里说明漏处理了 → 记 `error` 日志 + 返回 `90001` |
| Prisma 其他错误 | 记 `error` 日志（含完整堆栈）→ 返回 `90002` |
| 其他未捕获异常 | 记 `error` 日志 → 返回 `90001`，HTTP **500** |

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
| `10002` | 接口不存在 / 方法不支持 | 全局异常过滤器（**HTTP 404 / 405**） |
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
| `detail` | `{ success: boolean, body: <脱敏后的请求体> }` |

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
| `CREATE_CREATOR` / `CREATE_ADMIN` / `UPDATE_CREATOR` / `UPDATE_ADMIN` / `RESET_PASSWORD` / `TOGGLE_STATUS` | `b02-account` |
| `AUDIT_REVIEW`（通过/驳回同一个动作码，`action` 记在 `detail` 里） | `b04-audit` |
| `DRAMA_OFFLINE` / `DRAMA_ONLINE` | `b03-content` |
| `REPORT_HANDLE` / `COMMENT_HIDE` / `COMMENT_RESTORE` / `COMMENT_DELETE` / `SENSITIVE_WORD_CREATE` / `SENSITIVE_WORD_DELETE` | `b07-interaction`（后四个 2026-10 实现时补登记；本模块日志**全部由 Service 同事务写**，控制器不标 `@LogAction`） |
| `CREATE_VIP_PLAN` / `UPDATE_VIP_PLAN` / `CREATE_COIN_PLAN` / `UPDATE_COIN_PLAN` / `TOGGLE_STATUS`（targetType 区分 `vip_plan` / `coin_plan`） | `b06-trade`（2026-10 实现时登记） |
| `ADJUST_COIN` / `ADJUST_VIP` / `USER_BAN` | `b05-user` |
| `UPDATE_CONFIG` / `REBUILD_COUNTS` | `b08-system`（2026-10-13 交付；两条都由 **Service 显式写**，控制器不标 `@LogAction` —— 改配置要 before/after、重算要结果统计，拦截器只有请求体。`ip` 由控制器 `@Ip()` 传进 Service） |

---

## 七、共享服务与纯函数

### 7.1 `can-play.ts`（**纯函数，不是 Service**）

**三档定价**（2026-10-28 新增 VIP 免费截止集数，契约见
`docs/superpowers/plans/2026-10-28-vip-free-episodes-field.md` §1）：

| 条件（按顺序判定，不可调换） | 结果 |
|---|---|
| `episode.isFree` | 所有人可看（由 `freeEpisodeCount` 派生） |
| `episode_unlock` 里已有该集 | 该用户可看（永久，与 VIP 是否到期无关） |
| 有效 VIP **且** `episode.epNo <= drama.vipFreeEpisodeCount` | 可看，**不写 `episode_unlock`** |
| 有效 VIP 且 `floor(episodePriceCoin × vipDiscount / 10) === 0` | 可看（既有规则） |
| 其它 | 付费墙 |

`vipFreeEpisodeCount = 0`（存量剧默认值）= **关闭窗口**，行为与加字段前逐字一致。

```ts
/** 剧级定价上下文（整剧统一，不是逐集） */
export interface DramaPricing {
  episodePriceCoin: number;      // drama.episode_price_coin
  vipDiscount: number;           // drama.vip_discount（折，0–10）
  vipFreeEpisodeCount: number;   // drama.vip_free_episode_count（0 = 关闭 VIP 免费窗口）
}

/** 会员实付单价 = floor(episodePriceCoin × vipDiscount / 10)，**向下取整** */
export function vipCoinPrice(pricing: DramaPricing): number;

/** 当前用户实付单价：非会员 = 原价；会员 = 折后价 */
export function coinPriceForUser(pricing: DramaPricing, userIsVip: boolean): number;

export function canPlay(
  user: { vipExpireAt: Date | null } | null,
  // ⚠️ `epNo` 必填（VIP 免费窗口判定离不开集号），不给默认值兜底
  episode: { isFree: boolean; id: number; epNo: number },
  unlockedEpisodeIds: Set<number>,
  pricing: DramaPricing,      // ⚠️ 第 4 参**必填**（漏传的调用点编译不过）
  now = new Date(),
): boolean {
  if (episode.isFree) return true;
  if (unlockedEpisodeIds.has(episode.id)) return true;              // 永久，与 VIP 无关
  // ③ VIP 免费窗口：`vipFreeEpisodeCount = 0` 时窗口为空（关闭），回落旧行为
  if (isVip(user, now) && pricing.vipFreeEpisodeCount > 0
      && episode.epNo <= pricing.vipFreeEpisodeCount) return true;  // 只读不写
  if (isVip(user, now) && vipCoinPrice(pricing) === 0) return true; // 会员仅折后价为 0 时免费
  return false;
}
```

**被 `c03-content`（详情页锁图标）、`c05-play`（播放闸门）、`c07-trade`（解锁前置校验）共用。**
做成纯函数而非 Service，是为了让两个模块互不依赖、各自查表。

> ⚠️ **VIP 免费窗口只读不写** `episode_unlock` —— 会员到期立即失效，与 `00-OVERVIEW`「会员免费观看不写 `EpisodeUnlock`」的铁律一致。
> 所有调用点必须显式查出 `vipFreeEpisodeCount` 并传入 `epNo`（编译期强制，见
> `c03-content` / `c05-play` / `c07-trade` 的查询 `select`）。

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

> 唯一的 `invalidate()` 调用方是 `b08-system` 的 `PUT /configs/:key`
> （2026-10-13 交付）。⚠️ `invalidate()` **刻意不 join 在途刷新**
> （`ensureFresh()` 的 single-flight）—— join 会把写之前的旧值又写回缓存，
> 而「改配置 5 秒内生效」的验收标准会在并发下偶发失败。见服务内注释。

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

### 8.5 ⚠️ 部分更新 DTO 的 `null` 语义（`@IsOptional()` 不够用）

**表单清空后按 `null` 序列化是最常见的客户端行为** ——
`JSON.stringify` 一个 `{ title: null }` 的表单状态就会发出来。

而 class-validator 的 `@IsOptional()` 语义是
「值为 `null` **或** `undefined` 时**跳过全部校验**」，
于是 `null` 会一路穿透到 Prisma，NOT NULL 列收到它后抛
`PrismaClientValidationError` —— **它没有 `code`**，不是 `PrismaKnownError`，
`isPrismaError` 返回 false，全局过滤器认不出，
兜底成 **`90001`「系统异常」+ HTTP 500**。

客户端拿到的是「系统坏了」，而正确答案是「这个字段不能为空」。

**约定**：部分更新 DTO 里，凡对应 `schema.prisma` 中 **NOT NULL 列**的字段，
一律用 `IsOptionalButNotNull()`（`src/common/dto/optional.decorator.ts`）：

```ts
export class UpdateCategoryDto {
  // ✅ NOT NULL 列：不传跳过，传 null 报 10001
  @IsOptionalButNotNull()
  @IsString()
  name?: string;

  // ✅ 可空列：null 是「清空」的表达方式，必须放行
  @IsOptional()
  @IsString()
  icon?: string;
}
```

| 请求体 | `@IsOptional()` | `IsOptionalButNotNull()` |
|---|---|---|
| 不传该字段 | 跳过 ✓ | 跳过 ✓ |
| `{ "name": null }` | **跳过 → `null` 进 Prisma → 500** ✗ | `@IsString()` 失败 → `10001` + 字段级明细 ✓ |
| `{ "name": "x" }` | 校验 ✓ | 校验 ✓ |

⚠️ **判断依据只有一条：去 `schema.prisma` 看那一列有没有 `?`。**
可空列（`description` / `icon` / `categoryId` / `linkValue` / `startAt` …）
的 `null` 是有意义的，不要改成 `IsOptionalButNotNull`，否则「清空」这个
操作就没有表达方式了。

⚠️ **不要在 Service 里用 `!= null` 静默忽略** —— 那会让客户端以为清空了、
实际没变，是更难查的**静默失败**。

⚠️ **可空列的 `null` 放行之后，Service 侧要当「清空」处理，而不是拿去查库。**
这是最容易漏的一步：DTO 放行了，Service 却把 `null` 塞进 `where`：

```ts
// ❌ null 会被拿去查库 → PrismaClientValidationError（无 code）→ 90001 + 500
if (categoryId !== undefined) {
  await prisma.category.count({ where: { id: categoryId } });
}
// ✅ null 表示「清空分类」，跳过存在性校验即可（写入侧照常写 null）
if (categoryId != null) {
  await prisma.category.count({ where: { id: categoryId } });
}
```

判断方法：**凡是 DTO 放行 `null` 的可空字段，去 Service 里看它有没有被
当成"要传进 `where` 的值"**。`b03-content` 的 `categoryId` 就踩过这个坑
（`assertTaxonomyExists` 用 `!== undefined` 判，`null` 一路查到主键上）。

**回归守卫**：`src/common/dto/optional.decorator.spec.ts` 用一个
`[DTO 类, 字段名, 是否可空]` 的表逐字段钉住，新增字段忘了用对装饰器
会在那里被发现。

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
    'hotword:write',       // b08-system 热搜词维护（⚠️ MVP 未实现，码位/串保留）
    'interaction:manage',  // b07-interaction
    'order:read',          // b06-trade 订单明细（**只读**；客诉要逐单看金额）
    'stats:review',        // b08-system 看板 + b06 订单：**全站「非资金」**视角
  ],

  CREATOR: [
    'drama:write:own',     // b03-content 建剧/改剧（仅自己的）
    'episode:write:own',   // b03-content 加集 + s01-upload 传片
    'drama:submit',        // b03-content 提交/撤回审核
    'stats:own',           // b08/b09 仅自己作品的数据
  ],
};
```

> ⚠️ **`ADMIN` 没有 `content:write`、没有 `content:offline`。**
> 前者会让「自己传自己审」成为可能，后者是超管专属。
> 分类/标签/运营位/热搜词是**纯运营配置**，不涉及内容生产，所以给了 ADMIN。

### 9.1 ⚠️ **资金视角** `stats:revenue` —— 只经超管通配符获得

2026-10-13 裁定「**ADMIN 不看资金聚合**」，于是把它从 `stats:review` 里拆出来。
**三个消费方必须同时成立**（漏一处 = 收入数字在某页仍能打开，且不会报错）：

| 消费方 | 判据 |
|---|---|
| `b06` 的 `GET /trade/stats` | 逐方法 `@RequireRole(SUPER_ADMIN)`（类级仍留 ADMIN 给订单明细） |
| `b09` 的 `/income/*` | 类级 `@RequireRole(SUPER_ADMIN, CREATOR)` |
| `b08` 看板 | `scope: 'GLOBAL'` → 资金字段有值；收入趋势 / 收入榜可读 |

**边界是「挡聚合、不挡明细」**：`order:read` 仍留给 ADMIN（客诉要逐单看订单号
与金额）。残余风险：ADMIN 理论上能翻页把明细自己加总；要彻底封死就得连
`ORDER_READ` 一起收回，代价是 ADMIN 无法处理订单客诉 —— 本期不取。

⚠️ 回归防线：`permissions.spec.ts` 钉住「ADMIN 不得拥有 `stats:revenue`」，
`admin-system.service.spec.ts` 钉住「b08 看板资金可见性 ⇔ `stats:revenue`」，
`test/system.e2e-spec.ts` 用真守卫链验 b06 / b09 两处 + 订单明细那半。

---

## 十、依赖清单

> **2026-09-29 按实际 `package.json` 重写。** 本节原先写着「当前 `package.json`
> 里没有这些，动工前必须安装」，但实际**只有最后两个没装**。留一份过期的
> "待安装"清单，会让实现者重复安装、或怀疑环境不完整。

**已装**（`dependencies`）：

| 包 | 用途 | 引用处 |
|---|---|---|
| `@nestjs/jwt` | JWT 签发与校验 | `c01` / `b01` / `c05` |
| `@nestjs/throttler` | 限流（注册、登录、搜索） | `c01` / `c08` |
| `@nestjs/schedule` | 定时任务 | `c04` / `b08`（**注意 `app.module.ts` 尚未注册 `ScheduleModule`**） |
| `class-validator` + `class-transformer` | DTO 校验 | 全局 |
| `cos-nodejs-sdk-v5` | 服务端读 COS 对象（读 m3u8、列对象、删泄漏的 `.key`） | `s01` / `c05` |
| `qcloud-cos-sts` | STS 临时凭证签发 | `s01` |
| `@aws-sdk/client-s3` | S3 数据面（`STORAGE_DRIVER=aws-s3` / `aliyun-oss`，两者共用同一份实现）：读写对象、列对象、建桶域名 | `s01` / `c05` |
| `dayjs` | 日期计算（VIP 天数叠加） | `c07` / `b05` |
| `@nestjs/common` / `@nestjs/core` / `@nestjs/platform-express` | 框架 | 全局 |
| `@prisma/client` + `@prisma/adapter-mariadb` | ORM（Prisma 7） | 全局 |
| `bcryptjs` / `reflect-metadata` / `rxjs` / `dotenv` | — | 全局 |

**⚠️ 未装，本期也不需要**：

| 包 | 用途 | 何时需要 |
|---|---|---|
| `@nestjs/serve-static` | 降级模式下托管 `./storage/` | 只在做本地降级时才要 |
| `@types/multer` | `diskStorage` 的类型 | 同上 |
| `@aws-sdk/s3-request-presigner` | 官方 SigV4 预签名 | ⚠️ **本项目刻意不用** —— `getSignedUrl` 是自实现的同步 SigV4（`src/common/storage/sigv4-presign.ts`）。那个包只在 `sigv4-presign.spec.ts` 里**离线**算过一组期望值当基准，不是运行时依赖 |

> 这两个是 `s01-upload` 6.10（本地开发降级）用的。**该降级模式本期不做**
> （见 11.1），所以**不用安装**。将来要做时再装。

### 10.1 测试约定（写新代码前必读）

**测试框架是 vitest，不是 jest**（`npm test` → `vitest run`）。既有 spec 的写法：

```ts
import { describe, expect, it } from 'vitest';

import { canPlay, isVip } from './can-play.js';   // ⚠️ 相对导入带 .js 后缀
```

两点容易写错：

- **显式 `import { describe, expect, it } from 'vitest'`**。
  `vitest.config.ts` 里 `globals: true` 是开着的（全局 `describe`/`it` 也能用），
  但**既有 spec 一律显式 import** —— 照既有写法走，别混用两种风格。
  另外不要写 `@jest/globals`，那是 jest 的
- **相对导入要带 `.js` 后缀**（ESM 解析），即便源文件是 `.ts`。
  省略后缀会在运行时解析失败

#### ⚠️ e2e 造数据的铁律：**先登记，后断言**

e2e 会往真实数据库写数据，靠 `afterAll` 按 id 列表清理。所以：

```ts
const res = await request(server).post(url).send(body);
const id = track(createdIds, res);   // ✅ 先登记
expect(res.body.code).toBe(0);       // ✅ 后断言
```

**顺序反过来会造成跨轮的数据污染。** 请求发出去之后，那一行**可能已经建好了**；
此时断言失败会抛错，`createdIds.push(...)` **不执行**，`afterAll` 就不知道
要清理它 —— 实测两轮失败的运行在共享库里留下了 **22 个分类 + 6 个标签
+ 6 个运营位**，而后续所有运行都在这堆脏数据上跑。

`track(list, res)` 的安全写法（读不到 id 也不抛，交给后面的断言去报错）：

```ts
function track(list: number[], res: { body?: { data?: { id?: unknown } } }): number {
  const id = res.body?.data?.id;
  if (typeof id === 'number') list.push(id);
  return id as number;
}
```

同理，**用 `prisma.xxx.create` 直接造数据时也要立刻登记**（那种路径没有断言，
反而安全）。

⚠️ `afterAll` 里的清理步骤**按外键顺序**排列（引用方先删），
某一步失败会跳过后续所有步骤 —— 所以清理条件要尽量宽松到不会失败，
例如 `deleteMany({ where: { id: { in: ids } } })` 对不存在的 id 是静默成功的。

---

## 十一、环境变量契约

`.env.example` 必须与下表一致。

| 变量 | 必填 | 说明 |
|---|---|---|
| `DATABASE_URL` | ✅ | MySQL 连接串 |
| `PORT` | ✅ | 服务端口（当前 3200） |
| `NODE_ENV` | ✅ | **只能是 `development` / `test` / `staging` / `production`** |
| `TRUST_PROXY_HOPS` | ⚠️ | 反向代理层数。**生产在 Nginx/SLB 之后时必须设为实际跳数（通常 1）** |
| `JWT_SECRET_C` | ✅ | C 端 JWT 密钥 |
| `JWT_SECRET_B` | ✅ | B 端 JWT 密钥 |
| `JWT_EXPIRES_IN` | ✅ | 默认 `7d` |
| `PLAYLIST_SECRET` | ✅ | **播放列表 token 密钥**（`c05` 5.3）。**必须与两个 JWT 密钥都不同** |
| `PUBLIC_BASE_URL` | ✅ | **本服务的公网基址**，如 `https://api.example.com`（不带尾斜杠、不含路径）。见 11.2 |
| `CDN_BASE` | ⭕ | CDN 域名，如 `https://cdn.example.com`（`c05` 5.3）。**可选** —— 没配时切片走当前 driver 的预签名。⚠️ 实现的是**腾讯云 CDN TypeD**，`aliyun-oss` 部署本期**不配 CDN**（见根目录 runbook） |
| `CDN_AUTH_KEY` | ⭕ | CDN TypeD 鉴权密钥（`c05` 5.3）。**仅服务端持有**。与 `CDN_BASE` 同进同出（只配一个等于没配）|
| `STORAGE_DRIVER` | ⭕ | 对象存储驱动，`tencent-cos`（默认）/ `aws-s3` / `aliyun-oss`（阿里云 OSS 国际站）。**不设 = 腾讯云 COS**。一个部署环境只生效一种；`/#/system/cos` 页面展示当前生效值与连通性自检。⚠️ 写了非法值 = **生产拒绝启动**（非生产按默认值展示但服务端未就绪） |
| `COS_REGION` | ✅ | 如 `ap-guangzhou` |
| `COS_BUCKET` | ✅ | 如 `hongguo-media-1300000000` |
| `COS_SECRET_ID` / `COS_SECRET_KEY` | ✅ | **服务端自己的密钥**（读 m3u8、ListObjects），与 STS 临时凭证不同。**切片密钥不经它读写** —— 密钥存 `drama_episode.hls_key`，见 `s01` 0.1 |
| `COS_APP_ID` | ✅ | 用于拼 STS policy 的 resource |
| `STS_SECRET_ID` / `STS_SECRET_KEY` | ⭕ | 签发上传临时凭证用的密钥（`s01-upload`）。**缺省回退到 `COS_*`** —— 签发密钥只决定「这次签发能不能成功」，临时凭证的能力**完全由 policy 决定**，所以回退不放大权限。前提是 `COS_*` 能调 `GetFederationToken` |
| `AWS_REGION` / `AWS_S3_BUCKET` / `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | ⭕ | **仅 `STORAGE_DRIVER=aws-s3` 时必填**（生产环境缺一**拒绝启动**，判空口径同样是 `trim()`）。数据面有 `getObject` / `listObjects` / `headObject` / `putObject` / `deleteObject` / `getSignedUrl`，预签名下载走**自实现的同步 SigV4**（虚拟主机与 path-style 两种寻址，后者给 MinIO）；**浏览器直传走预签名 POST**（服务端用这两个密钥签 policy，`maxBytes` 取 `MAX_OBJECT_BYTES`）。⚠️ **不需要任何 IAM Role** |
| `AWS_S3_ENDPOINT` | ⭕ | 自定义 S3 端点（MinIO / R2）。**不配走 AWS 官方端点**；配了走 path-style 寻址（预签名与 POST 共用同一份寻址推导） |
| `ALIYUN_OSS_REGION` | ⭕ | **仅 `STORAGE_DRIVER=aliyun-oss` 时必填，生产缺项拒绝启动**（判空口径同样是 `trim()`）。OSS region ID（国际站海外 region，如 `ap-southeast-1`），同时是 SigV4 credential scope 里的 region |
| `ALIYUN_OSS_BUCKET` | ⭕ | **仅 `aliyun-oss` 时必填，生产缺项拒绝启动**。桶名（OSS 桶名**不带 appid 后缀**）。endpoint 由 region **派生**、没有独立环境变量：`https://s3.oss-{region}.aliyuncs.com`，对象 host 为虚拟主机风格 `{bucket}.s3.oss-{region}.aliyuncs.com`（OSS **只支持** virtual-hosted 寻址，path-style 会被拒） |
| `ALIYUN_OSS_ACCESS_KEY_ID` | ⭕ | **仅 `aliyun-oss` 时必填，生产缺项拒绝启动**。服务端 RAM 用户的 AccessKey ID，**只用于服务端签名**，不下发、不回显（页面只显示末 4 位指纹） |
| `ALIYUN_OSS_ACCESS_KEY_SECRET` | ⭕ | **仅 `aliyun-oss` 时必填，生产缺项拒绝启动**。对应 AccessKey Secret，**永不回显**（页面只显示「已配置」）。数据面读写与预签名 POST 都用它；**直传不签发 STS、不需要 RAM Role** |

> ⚠️ **`ALIYUN_OSS_*` 四项只在 `STORAGE_DRIVER=aliyun-oss` 时校验** ——
> 该驱动下**不校验** `COS_*` / `AWS_*` / `STS_*` / `CDN_*`（`aliyun-oss` 也不用
> `AWS_S3_ENDPOINT`，端点由 region 派生）。反过来 COS / AWS 部署也不受这四项影响。
> 驱动间的完整取舍见 `s01-upload` 6.2 与根目录 `docs/runbook-storage-migration.md`。

> ⚠️ **「必填」列以默认的 `tencent-cos` 部署为前提**：设了 `STORAGE_DRIVER=aws-s3` /
> `aliyun-oss` 时，`COS_*` 不再进入必填清单，只要各自那组 4 项 + `PUBLIC_BASE_URL` 齐全即可启动。

> ⚠️ **S3 协议侧的能力缺口（D9 已决策接受）—— 与 COS 侧是**不同的**一条缺口**
>
> 预签名 POST 是 `aws-s3` / `aliyun-oss` **共用**的直传路径，policy **只有
> `eq` / `starts-with` / `content-length-range` 三类条件**，
> **表达不了「后缀必须是 `.ts` / `index.m3u8`」**。于是：
>
> | 防护 | 腾讯云 COS | S3 协议（aws-s3 / aliyun-oss，预签名 POST） |
> |---|---|---|
> | 限定前缀只写 | ✅ `resource` 前缀 | ✅ `starts-with $key <prefix>` |
> | **拒写密钥类文件** | ✅ policy 后缀白名单 | ❌ **不存在**（这就是缺口） |
> | 单对象 ≤ 64MB | ✅ `cos:content-length` | ✅ `content-length-range`（POST policy 原生） |
> | 禁改对象 ACL | ✅ `cos:x-cos-acl = private` | ✅ 桶私有 / 禁用 ACL（POST 表单不传 ACL） |
>
> 缺口在代码里由 `src/common/storage/s3-post-policy.ts` 的 `S3_POST_CAPABILITY_NOTE`
> 常量承载并有断言，文档口径见 `s01-upload` 6.2。
> ⚠️ **S3 协议侧唯一的兜底是 `complete` 的校验 12，而它作用域更窄**（凭证可写「整集」，
> 校验 12 只列「当前版本目录」）—— 这一点必须让运维知道，不要写成「有兜底就没事」。

**限流阈值覆盖（可选）** —— 见 `src/common/throttle.ts`，留空用代码内默认值：

| 变量 | 默认 | 说明 |
|---|---|---|
| `THROTTLE_REGISTER_LIMIT` | 5 | 每小时。**e2e 必须放宽**，否则跑第二遍就命中限流 |
| `THROTTLE_LOGIN_LIMIT` | 10 | 每分钟 |
| `THROTTLE_REFRESH_LIMIT` | 20 | 每分钟 |
| `THROTTLE_ADMIN_LOGIN_LIMIT` | 10 | 每分钟 |
| `THROTTLE_SEARCH_LIMIT` | 30 | 每分钟 |

> ⚠️ 这些值在**模块加载时**读取一次，必须在进程启动前设好。

> ⚠️ **`.env.example` 里早期那组 `OSS_*`（无 `ALIYUN_` 前缀的四个变量）已废弃** ——
> 那是最早接阿里云 OSS 时的残留命名，与本期 `STORAGE_DRIVER=aliyun-oss` 用的
> `ALIYUN_OSS_*`（见上表）**不是同一组**，不要再按旧名字配。且当时那条注释
> 「对象存储 M2 接入前可留空」**与 `s01` 的定位矛盾** ——
> 对象存储直传是 **MVP 必需**，不是 M2。

### 11.0 `NODE_ENV` 是安全开关，不是环境标签 ⚠️

**必须显式设置**，取值必须来自白名单，否则**拒绝启动**（`src/common/env.ts`）。
不允许「读不到就当 development」的默认值：

它后面挂着一处降级 —— `JwtKeyService` 在缺失密钥时用**硬编码在仓库里的**
兜底密钥签 token。生产上漏配 `NODE_ENV` 会让它**静默生效**，
任何人都能用公开的兜底密钥自签一个超管 token。这条路径是**实测复现过的**。

> 守卫的 `payload.type` 校验（`'user'` / `'admin'`）**是无条件的**，
> 不随环境放宽。早期版本曾有过「development 下跳过 type 校验」的设想，
> **已废弃** —— 那正好抵消了双密钥的全部收益。

`allowsDevFallback()` 只在 `development` 返回 true —— 注意
**`test` / `staging` 也不允许兜底**，它们同样必须配齐真实密钥。

### 11.0.1 `TRUST_PROXY_HOPS` 配错的两个方向 ⚠️

`req.ip` 是限流的唯一依据，而它由 Express 的 `trust proxy` 决定。
两端都会出事，且**症状完全不同**：

| 配置 | 后果 |
|---|---|
| **该设没设**（生产在代理后面却留 0） | `req.ip` 恒为代理的 IP → **所有用户被当成同一个人** → 注册 5 次/小时后全站都注册不了 |
| **设多了**（信任了客户端可伪造的 `X-Forwarded-For`） | 攻击者每次请求换个伪造 IP → **限流被完全绕过** |

**优先用白名单**（`TRUST_PROXY`，取值原样透传给 Express）：

```bash
TRUST_PROXY="loopback, 10.0.0.0/8"   # 只信任这些来源发的 XFF
```

白名单是**失败关闭**的：对端不在名单里时 proxy-addr 直接返回 socket 地址，
伪造的 `X-Forwarded-For` 根本不被采信。

**跳数（`TRUST_PROXY_HOPS`）只在确定代理会覆写 XFF 时才可以**。
`trust proxy = 1` 的语义是 `req.ip` 取 XFF 的**最右一项** ——
只要链路上存在任何一条没有 L7 代理替你追加 XFF 的路径
（L4 SLB 只做 SNAT、安全组配错导致可直连 Node、内网 SSRF、docker host 网络），
那个值就是客户端自己填的：每个请求换一个随机 IP，
登录限流、**注册限流（唯一的防刷号手段）**、审计日志的 `ip` 字段全部失效。

> 用 Nginx 时同时配上 `proxy_set_header X-Forwarded-For $remote_addr;`
> （覆写而非追加），双保险。

默认值：`production` 为 1 跳，其余为 0（直连）。
见 `bootstrap.ts` 的 `readTrustProxy()`。

### 11.1 降级模式（本地开发无 COS）—— **本期不做**

> **已定：本期不实现本地降级模式。**
>
> `COS_BUCKET` 为空时**没有**"写到本地"的退路。需要 COS 的接口
> （`s01-upload` 的 `init`/`complete`、`c05-play` 的读 m3u8 与密钥）
> 在未配置时直接返回 `10414`「对象存储未配置」。
>
> **为什么不做**：降级路径要额外装 `@nestjs/serve-static` 与 `@types/multer`，
> 还要维护一条与生产隔离的本地写入分支。而它的失败方式——文件写到了本地
> 而不是 COS——**比直接报错更难排查**。本地开发直接配一个测试桶更省事。
>
> **原始设计（将来若要做）**，保留备查：
> - `init` 返回指向本地 `POST /api/admin/upload/local-dev` 的地址
> - 该接口用 multer 的 `diskStorage` 写入 `./storage/hls/{dramaId}/{episodeId}/`
> - `main.ts` 用 `ServeStaticModule` 托管该目录
> - `complete` 的校验逻辑完全复用，只把 `ListObjects` 换成 `fs.readdir`
> - **生产环境检测到降级模式必须拒绝启动**
>
> 这与 `s01-upload` 6.10 是同一件事，改动时两处要同步。

### 11.2 ⚠️ `PUBLIC_BASE_URL`：本服务的公网基址

**为什么必须有这一个变量**：有两个地方要把**本服务自己的地址**下发给客户端——
① `c05-play` 的 `playUrl`（播放列表接口的入口）② 写进 m3u8 的密钥端点 URI。
这两处都不能用 `req.headers.host` 拼：Host 头可伪造，且反向代理后拿到的是内网地址。

```
PUBLIC_BASE_URL = https://api.example.com

playUrl  = ${PUBLIC_BASE_URL}/api/user/play/playlist/88?token=...
密钥端点  = ${PUBLIC_BASE_URL}/api/user/play/key/88?token=...
```

**`KEY_ENDPOINT` 不是环境变量**，它是从 `PUBLIC_BASE_URL` 派生出来的常量：

```ts
const KEY_ENDPOINT = `${PUBLIC_BASE_URL}/api/user/play/key`;
```

> 早期草稿把 `KEY_ENDPOINT` 写成独立环境变量（`c05-play.md` 曾如此记载）。
> 那样会出现两个变量各指一个地址、其中一个配错而另一个正常的情况——
> 表现为**播放列表能取到、密钥取不到**，且两处代码看起来都对。
> 收敛成一个基址后这种不一致不可能发生。

**启动断言**：`bootstrap.ts` 的 `assertProductionConfig()` 按 `STORAGE_DRIVER` **三选一**
（三种情况都必须另有 `PUBLIC_BASE_URL`），见 `s01-upload` 第八节最后一条验收：

| `STORAGE_DRIVER` | 生产必填项 |
|---|---|
| 不设 / `tencent-cos` | `COS_BUCKET` / `COS_REGION` / `COS_APP_ID` / `COS_SECRET_ID` / `COS_SECRET_KEY` |
| `aws-s3` | `AWS_REGION` / `AWS_S3_BUCKET` / `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` |
| `aliyun-oss` | `ALIYUN_OSS_REGION` / `ALIYUN_OSS_BUCKET` / `ALIYUN_OSS_ACCESS_KEY_ID` / `ALIYUN_OSS_ACCESS_KEY_SECRET` |

⚠️ **`STS_SECRET_ID` / `STS_SECRET_KEY` 刻意不在清单里** —— 它们缺省时回退到
`COS_*`（见 `sts.service.ts` 的 `readStsConfig`），且只有 `tencent-cos` 会签发 STS。
列成必填会让「只用一把密钥」的部署直接起不来，而那是合法配置。同理 `CDN_BASE` /
`CDN_AUTH_KEY` 也不在（没配时切片走当前 driver 的预签名，见 `common/play/slice-url.ts`）；
`AWS_S3_ENDPOINT` 同理不在（不配 = AWS 官方端点；`aliyun-oss` 的端点由 region 派生，
没有对应变量）。

> ⚠️ 上面这几项之所以进必填清单，是因为本期**没有**本地降级模式
> （`s01-upload` 6.10）：缺任一项不是"少个功能"，而是上传模块整个不可用。
> （不在此列的两组 —— `STS_*` 与 `CDN_*` —— 都有明确的缺省行为，见上。）

> ⚠️ **漏配的后果是静默的**：本仓库**没有** fail-closed 的环境变量校验
> （`config-schema.ts` 管的是 `sys_config` 表，不是 env；`env.ts` 只管 `NODE_ENV`）。
> 少了 `PUBLIC_BASE_URL` 不会拒绝启动，而是把 `undefined/api/user/play/key/88?token=...`
> 下发给播放器 —— 上传、校验、切片分发**全部照常通过**，只有加密集播不了。
> 这正是 `s01-upload` 3.4.2 想避免的那类失败，所以它必须进启动断言。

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
