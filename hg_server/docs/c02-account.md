# c02 · AccountModule（toC 账号资料）

> 前缀 `/api/user/account` · 目录 `src/modules/user/account/`

## 一、职责边界

**做**：个人资料读写、设备上报、意见反馈。

**不做**：
- ❌ 注册/登录/令牌（属于 `c01-auth`）
- ❌ 金币余额的**变更**（属于 `c07-trade`，本模块只**读**余额用于展示）
- ❌ VIP 开通（属于 `c07-trade`）
- ❌ 观看历史/收藏列表（属于 `c05-play` / `c06-interaction`，本模块只读计数）

## 二、接口清单

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/user/account/profile` | 需登录 | 完整个人资料 |
| PUT | `/api/user/account/profile` | 需登录 | 修改昵称（**头像本期不做**，见 5.1） |
| POST | `/api/user/account/devices` | 需登录 | 设备上报（幂等） |
| POST | `/api/user/account/feedback` | 需登录 | 提交意见反馈 |
| GET | `/api/user/account/feedback` | 需登录 | 我的反馈记录 |

### 请求 / 响应

```jsonc
// GET /profile
// → { "code": 0, "data": {
//     "id": 1, "username": "zhangsan", "nickname": "张三", "avatar": "https://...",
//     "isVip": true, "vipExpireAt": "2026-10-28T00:00:00.000Z",
//     "coinBalance": 600,
//     "favoriteCount": 3,        // 收藏数
//     "historyCount": 12,        // 观看历史条数
//     "createdAt": "2026-09-01T00:00:00.000Z" } }

// PUT /profile —— 本期只支持改昵称
{ "nickname": "李四" }

// POST /devices
{ "deviceId": "abc-123", "platform": "android", "model": "Xiaomi 14", "pushToken": "..." }
```

`isVip` 是**服务端计算**的派生字段（`vipExpireAt > now`），不落库。
客户端**不要自己拿 `vipExpireAt` 判断**——客户端时钟可能不准。
所有鉴权判定以服务端为准。

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `user` | 查、改（`nickname`；`avatar` 本期不写） |
| `user_device` | upsert |
| `feedback` | 增、查 |
| `coin_account` | 只读（余额） |
| `user_favorite` | 只读（count） |
| `play_history` | 只读（count） |

## 四、依赖

前置：`c01-auth`（需要 `UserAuthGuard`）。

### ⚠️ 聚合查询的架构约束

`profile` 要展示金币余额和收藏数，跨了 3 个模块的表。**不要为此注入
`TradeService` / `InteractionService`** —— 那会让 account 变成依赖枢纽，
后面很容易演化成循环依赖。

正确做法：**直接用 `PrismaService` 查表**。`PrismaService` 是 `@Global()` 的，
数据归数据、逻辑归逻辑。跨模块**写操作**才需要注入对方的 Service。

## 五、关键实现要点

### 1. 头像本期不做 ⚠️

**已确定：头像上传不在本期范围。**

- `PUT /profile` **只接受 `nickname`**，请求体里出现 `avatar` 直接忽略（或返回 `20203`）
- `GET /profile` 仍返回 `avatar` 字段（`user.avatar` 列保留），只是本期恒为 `null`
- 客户端统一使用**预设头像**（本地资源或写死的 CDN 图）

**为什么保留数据库列**：加字段要迁移，删字段也要迁移。既然 `avatar`
迟早要用，先留在表里、接口层不开放，成本最低。

**将来开放时**：走 `s01-upload` 的通用 `/sign` 接口（`scene: user_avatar`），
客户端直传腾讯云 COS 拿 URL，再调 `PUT /profile` 提交。
**不要**把图片二进制塞进这个接口的 multipart 表单——那会让服务端承担图片流量，
与 COS 直传的整体架构冲突。

### 2. 设备上报必须幂等

同一用户同一设备会反复上报（每次启动）。用 `user_device` 的
`UNIQUE(userId, deviceId)` 做 upsert：

```ts
await prisma.userDevice.upsert({
  where: { userId_deviceId: { userId, deviceId } },
  update: { pushToken, platform, model },
  create: { userId, deviceId, platform, model, pushToken },
});
```

上报失败**不能阻断登录流程**，要 try/catch 吞掉并记日志。

### 3. 昵称要过滤

走 `sensitive_word` 表过滤（复用 `c06-interaction` 的过滤服务），
命中 `BLOCK` 级别的词直接拒绝（`20201`）。昵称是对外可见的，
不过滤会出现违规内容。

长度限制 1–20 字符，且不能与 `username` 相同（可选）。

### 4. 反馈图片本期**开放**，走 COS 直传

`feedback.images` 是 `Json?`，存 URL 数组。

与头像不同，反馈配图是**已确定要做**的：客户端调 `s01-upload` 的
`POST /api/user/upload/sign`（`scene: feedback_image`）拿**预签名 PUT URL**，
直传 COS 后把 URL 数组随反馈一起提交。

单条反馈最多 **3 张图**，每张 ≤ 5 MB。服务端在提交时校验 URL 前缀
必须是本桶的 `feedback/{userId}/`，防止用户塞外链 ——
⚠️ 这条校验现在**更容易做对**：对象名（含 `{userId}` 段）由服务端在
`sign` 时就定好并随响应返回，客户端只是把它原样交回来，拼不出别人的前缀。

## 六、错误码（本模块占用 `20200-20299`）

| 码 | 含义 |
|---|---|
| `20201` | 昵称包含敏感词 |
| `20202` | 昵称长度需在 1–20 字符之间 |
| `20203` | 头像功能暂未开放 |
| `20204` | 反馈内容不能为空 |
| `20205` | 反馈提交过于频繁 |

## 七、验收标准

- [ ] 登录后 `GET /profile` 返回完整资料，`isVip` 与实际 `vipExpireAt` 一致
- [ ] VIP 到期后（改库模拟），`isVip` 立即变为 `false`
- [ ] 修改昵称后，`GET /profile` 与播放器里的昵称同步更新
- [ ] 昵称含敏感词返回 `20201`
- [ ] 同一设备上报 3 次，`user_device` 表仍只有 1 条记录
- [ ] 设备上报接口故意传错参数导致内部报错时，**不影响其他接口**
- [ ] 响应体中搜不到 `passwordHash`

## 八、已定事项

| 项 | 决策 |
|---|---|
| 头像上传 | **本期不做**。`PUT /profile` 只改昵称，数据库列保留，见 5.1 |
| 反馈配图 | **本期做**，走 COS 直传，最多 3 张，见 5.4 |
| 反馈回复推送 | **不做**。反馈只存，不推送通知，M2 再加 |
