# 红果短剧 服务端 —— 总览

> 本文是所有模块计划文档的基准。新增模块前先读这份。

---

## 一、目录结构

C 端与 B 端**在目录上就物理隔离**，路径隔离靠结构保证，不靠自觉：

```
src/
├── main.ts                     # 全局前缀 'api'，全局管道/过滤器/拦截器
├── app.module.ts
├── common/                     # 跨端共享
│   ├── decorators/             # @CurrentUser() @RequireRole() @Public()
│   ├── guards/                 # UserAuthGuard / AdminAuthGuard / RolesGuard
│   ├── interceptors/           # 响应包装、操作日志
│   ├── filters/                # 全局异常过滤器
│   ├── dto/                    # 分页等基类
│   └── constants/              # 错误码
├── prisma/                     # ✅ 已完成
├── modules/
│   ├── user/                   # toC —— 前缀 /api/user
│   │   ├── auth/
│   │   ├── account/
│   │   ├── content/
│   │   ├── feed/
│   │   ├── play/
│   │   ├── interaction/
│   │   ├── trade/
│   │   └── search/
│   ├── admin/                  # toB —— 前缀 /api/admin
│   │   ├── auth/
│   │   ├── account/
│   │   ├── content/
│   │   ├── audit/
│   │   ├── user/
│   │   ├── trade/
│   │   ├── interaction/
│   │   └── system/
│   └── shared/                 # C/B 共用
│       └── upload/             # COS 直传凭证 + 切片完整性校验
└── generated/prisma/           # Prisma 生成物（已 gitignore）
```

---

## 二、路径规范

`main.ts` 中 `app.setGlobalPrefix('api')`，控制器只声明后半段：

| 端 | 控制器装饰器 | 实际路径 |
|---|---|---|
| toC | `@Controller('user/auth')` | `/api/user/auth/*` |
| toC | `@Controller('user/content')` | `/api/user/content/*` |
| toB | `@Controller('admin/auth')` | `/api/admin/auth/*` |
| toB | `@Controller('admin/content')` | `/api/admin/content/*` |

### 命名说明

`/api/user/*` 里的 `user` 是 **toC 端的命名空间**，不是「用户资源」。

- ✅ `/api/user/content/dramas` —— toC 查剧列表
- ✅ `/api/user/account/profile` —— toC 个人资料
- ❌ 不要把 toB 接口挂在 `/api/user/*` 下

**为什么这样分**：App 和后台用两套完全独立的 JWT 密钥与守卫。路径隔离之后，
可以在网关/Nginx 层直接按前缀做不同的限流、鉴权和访问控制，不需要解析 token 内容。

---

## 三、鉴权体系

### 双密钥、双守卫

| 端 | 登录接口 | 密钥 | 守卫 | JWT payload |
|---|---|---|---|---|
| toC | `POST /api/user/auth/login` | `JWT_SECRET_C` | `UserAuthGuard` | `{ sub, type: 'user' }` |
| toB | `POST /api/admin/auth/login` | `JWT_SECRET_B` | `AdminAuthGuard` | `{ sub, type: 'admin', role }` |

**两套密钥必须不同**（`.env` 里已各自随机生成）。这样即使 App 端 token 泄露，
拿去打后台接口也会因为签名验证失败而直接被拒。

`payload.type` 是第二道防线：`UserAuthGuard` 会校验 `type === 'user'`，
即使密钥配错也不会串。

### 装饰器

**完整语义与守卫执行顺序见 `s00-common.md` 第三节。** 速查：

```ts
@Public()                        // 完全跳过鉴权（登录、注册、公开配置）
@OptionalAuth()                  // 仅 C 端：允许无 token；但 token 无效时拒绝
@CurrentUser()                   // C 端，注入 User
@CurrentAdmin()                  // B 端，注入 AdminUser（**与上面是两个装饰器**）
@RequireRole(AdminRole.SUPER_ADMIN, AdminRole.CREATOR)   // 多角色是 OR 语义
```

守卫执行顺序：`Public` → 选端 → `OptionalAuth` → 验签 → 校验 `type` →
**回查数据库校验 `status`** → 角色（回查 `role`）。

### 权限矩阵（toB）

| 功能 | SUPER_ADMIN | ADMIN | CREATOR |
|---|---|---|---|
| **建剧 / 加集 / 传片** | ✅ | ❌ | ✅ 仅自己的 |
| **提交 / 撤回审核** | ✅ | ❌ | ✅ 仅自己的 |
| 审核剧 / 集 | ✅ | ✅ | ❌ |
| 上架 / 下架 | ✅ | ❌ | ❌ |
| 内容只读（剧/集列表详情） | ✅ | ✅ | ✅ 仅自己的 |
| 分类 / 标签 / 运营位维护 | ✅ | ✅ | ❌ |
| **推荐加权（`drama.sort`）** | ✅ | ✅ | ❌ |
| 创建账号（管理员/创作者） | ✅ | ❌ | ❌ |
| C 端用户管理 | ✅ | ❌ | ❌ |
| 订单查看 | ✅ | ✅ | ❌ |
| 套餐 / 定价配置 | ✅ | ❌ | ❌ |
| 评论与举报处理 | ✅ | ✅ | ❌ |
| 数据看板 | ✅ 全站 | ✅ 审核维度 | ✅ 仅自己作品 |
| 系统配置 / 操作日志 | ✅ | ❌ | ❌ |

### ⚠️ 为什么 ADMIN 不能建剧/传片

**职责分离**：ADMIN 拥有审核权。如果同时允许他上传内容，就会出现
**「自己传、自己审」** —— 审核制度形同虚设。

因此：

- **ADMIN** = 只读内容 + 审核 + 评论举报处置 + 订单查看
- **CREATOR** = 生产内容（自己的）+ 提交审核
- **SUPER_ADMIN** = 两者兼有 + 平台管理

`s01-upload` 的上传凭证接口、`b03-content` 的建剧/加集接口，
角色要求均为 **`SUPER_ADMIN | CREATOR`，不含 `ADMIN`**。

---

## 四、统一响应格式

全局拦截器包装，控制器直接返回业务数据即可：

```jsonc
// 成功
{ "code": 0, "message": "success", "data": { ... } }

// 失败
{ "code": 21001, "message": "金币余额不足", "data": null }
```

HTTP 状态码：

| 情况 | HTTP | code |
|---|---|---|
| 成功 | 200 | `0` |
| **业务失败** | **200** | 非 0，见各模块错误码表 |
| 参数校验失败 | 400 | `10001` |
| 限流 | 429 | `20006` |
| 路由/方法不存在 | 404 / 405 | `10002` |
| **未捕获异常** | **500** | `90001` |

> 主体方案是「成败都看 `code`」，Flutter 端只判断 `code` 即可。
> **但框架级拒绝保留语义化状态码**（400/404/429）、**崩溃返回 5xx** ——
> 这样网关能直接按状态码限流，监控能靠 5xx 告警。
> 完整理由见 `s00-common.md` 5.2。

### 错误码分段

**按模块分配区间**（不是按业务领域），每个模块独占 100 个码值：

| 区间 | 归属 |
|---|---|
| `0` | 成功 |
| `10400-10499` | 通用 / 上传（`s01-upload`） |
| `20000-20099` | C 端认证（`c01-auth`） |
| `20100-20199` | B 端认证与权限（`b01-auth`） |
| `20200-20299` | C 端账号资料（`c02-account`） |
| `20300-20399` | B 端账号管理（`b02-account`） |
| `20400-20499` | B 端内容管理（`b03-content`） |
| `20500-20599` | B 端审核（`b04-audit`） |
| `20600-20699` | C 端内容查询（`c03-content`） |
| `20700-20799` | C 端推荐流（`c04-feed`） |
| `20800-20899` | C 端播放（`c05-play`） |
| `20900-20999` | C 端互动（`c06-interaction`） |
| `21000-21099` | C 端交易（`c07-trade`） |
| `21100-21199` | C 端搜索（`c08-search`） |
| `21200-21299` | B 端用户管理（`b05-user`） |
| `21300-21399` | B 端订单与套餐（`b06-trade`） |
| `21400-21499` | B 端评论与举报（`b07-interaction`） |
| `21500-21599` | B 端系统与看板（`b08-system`） |
| `21600-21699` | B 端创作者收入（`b09-creator-income`，**只读、暂不占码值**） |
| `90000-99999` | 系统级异常（未捕获异常、依赖故障） |

各模块文档负责定义自己区间的具体码值。**新增模块时在此表登记**，避免撞区间。

---

## 五、分页规范

**列表型**（后台表格、收藏列表）用页码分页：

```jsonc
// 请求 GET /api/admin/content/dramas?page=1&pageSize=20&keyword=xxx
{ "code": 0, "data": { "list": [...], "total": 137, "page": 1, "pageSize": 20 } }
```

**信息流型**（推荐流、观看历史、**评论列表**）用游标分页 —— 页码分页在内容变动时会漏项/重复：

```jsonc
// 请求 GET /api/user/feed?cursor=<opaque>&limit=10
{ "code": 0, "data": { "list": [...], "nextCursor": "eyJ...", "hasMore": true } }
```

`pageSize` 上限 100，默认 20。

---

## 六、模块清单与施工顺序

### toC（前缀 `/api/user`）

| # | 模块 | 职责 | 依赖 | 文档 |
|---|---|---|---|---|
| 1 | `auth` | 注册、登录、刷新、登出 | — | `c01-auth.md` |
| 2 | `account` | 个人资料、设备上报、意见反馈 | auth | `c02-account.md` |
| 3 | `content` | 剧/集/分类/标签/榜单 查询、详情 | auth | `c03-content.md` |
| 4 | `feed` | 推荐流 | content | `c04-feed.md` |
| 5 | `play` | **播放地址 + 付费闸门 + 观看历史** | content（查表）, common/storage | `c05-play.md` |
| 6 | `interaction` | 收藏、点赞、评论、举报 | content | `c06-interaction.md` |
| 7 | `trade` | VIP 订单、金币订单、mock 支付、钱包 | auth | `c07-trade.md` |
| 8 | `search` | 搜索、热搜、历史 | content | `c08-search.md` |

> ⚠️ **`play` 的依赖是"查表 + 共享纯函数"，不是模块间调用。**
> 它直接查 `drama` / `drama_episode` / `episode_unlock` 等表，**不注入
> `c03-content` 的 Service**；付费判定走 `common/access/can-play.ts` 的纯函数
> （与 `c03` / `c07` 共用）；读 COS 走 `s01-upload` 提供的
> `common/storage/cos.service.ts`。详见 `c05-play` 第四节。
>
> 早期这一行写的是 `content, trade` —— `c07-trade` **不注入本模块**，
> 两边共用的是纯函数。
>
> ⚠️ **`rewritePlaylist` 不在本模块、也不由本模块导出** —— 它是
> `src/common/play/rewrite-playlist.ts` 的**纯函数，依赖全部参数化**
> （`signUrl` / `keyUri` 由调用方传）。
>
> 早期写的是「`play` 对 `b04-audit` 有一个**反向**暴露（`rewritePlaylist`
> 必须 public）」，但**施工顺序是 `b04` 在 `c05` 之前** —— 那是
> 「反向依赖 + 逆序施工」，两者不可能同时成立（c05 现在一行代码都没有）。
> 下沉到 `common` 才解得开：b04 用 `keyUri` 指向自己的
> `/api/admin/audit/key/:id`，c05 用 `KEY_ENDPOINT`，**同一个函数、各传各的依赖**。
> 详见 `b04-audit` 6.8 与 `c05-play` 第四节。

### toB（前缀 `/api/admin`）

| # | 模块 | 职责 | 依赖 | 文档 |
|---|---|---|---|---|
| 9 | `auth` | 后台登录、当前账号 | — | `b01-auth.md` |
| 10 | `account` | 管理员/创作者账号管理 | auth | `b02-account.md` |
| 11 | `content` | 剧/集/分类/标签/运营位 + 上传 | auth | `b03-content.md` |
| 12 | `audit` | 审核队列 | content | `b04-audit.md` |
| 13 | `user` | C 端用户管理 | auth | `b05-user.md` |
| 14 | `trade` | 订单查询、套餐配置 | auth | `b06-trade.md` |
| 15 | `interaction` | 评论、举报、屏蔽词 | auth | `b07-interaction.md` |
| 16 | `system` | 系统配置、操作日志、数据看板 | auth | `b08-system.md` |
| 18 | `income` | 创作者收入（**只读**；受众含 `CREATOR`，只看自己名下剧） | auth | `b09-creator-income.md` |

### 共享模块（C 端与 B 端共用）

| # | 模块 | 职责 | 说明 |
|---|---|---|---|
| **0** | **`common`** | **装饰器 / 守卫 / 拦截器 / 异常 / 错误码 / 共享服务** | **`s00-common.md`，所有模块的前置依赖，动工前必读** |
| 17 | `upload` | 腾讯云 COS 直传凭证 + 切片完整性校验 | `s01-upload.md`，**服务端不做转码** |

基础设施层 `common/` 的完整契约（装饰器语义、守卫顺序、拦截器规范、
`BizException` 签名、系统级错误码、权限字符串、依赖清单、环境变量）
**全部在 `s00-common.md`** —— 本文只做导航。

### 建议施工顺序

```
common/ 骨架
   ↓
c01-auth  +  b01-auth          ← 双鉴权先跑通
   ↓
c02-account + b02-account      ← 账号体系闭环
   ↓
s01-upload（COS 直传 + 切片校验）← 先能收片
   ↓
b03-content                    ← 再能建剧挂片
   ↓
common/play/rewrite-playlist   ← ⚠️ b04 与 c05 共用的纯函数，必须先落地
   ↓                              （否则 b04 的审核预览没得复用，见 b04-audit 6.8）
b04-audit                      ← 审核闭环（含审核预览）
   ↓
c03-content + c04-feed         ← 用户能看到剧
   ↓
c05-play（付费闸门）            ← 播放闭环（复用上面那个纯函数，不另写一份）
   ↓
c07-trade → c05-play 打通      ← mock 支付 + 解锁
   ↓
c06-interaction + c08-search   ← 互动与搜索
   ↓
b05~b08                        ← 后台剩余管理能力
   ↓
b09-income                     ← 创作者收入（只读；受众含 CREATOR —— 需要归属隔离）
```

**先上片、再播放、最后收钱** —— 因为付费闸门依赖前面所有环节。

---

## 六点五、术语约定

文档与代码里统一用左列的叫法，**不要用右列的别名**：

| 统一用法 | 不要用 | 说明 |
|---|---|---|
| **收藏** | 追剧 | 剧维度的收藏，对应 `user_favorite` / `favoriteCount` / `/favorites` |
| **上架 / 下架**（动作） | 上线 / 下线 | 对应 `shelfStatus = ONLINE / OFFLINE` |
| **已上线 / 未上线**（状态描述） | 已上架 / 已下架 | 描述 `shelfStatus` 的当前值 |
| **切片** | 分片、转码产物 | HLS 的 `seg_*.ts` 文件 |
| **播放列表** | 索引文件 | HLS 的 `index.m3u8` |
| **剧集**（单条记录） | 分集、单集 | `drama_episode` |
| **集**（数量单位） | 集数 | 「共 100 集」 |

> **「审核通过 = 自动上线」** 里的「上线」是**动词**，等价于「自动置为 `ONLINE`」。
> 这个说法保留了，因为它准确描述了「不需要管理员再点一次上架」这个产品行为。

## 七、已定架构决策速查

写在代码之前，避免实现时走回头路。

### 账号
1. C 端 `User` 与 B 端 `AdminUser` **物理分表**，零交集
2. 创作者由**超管在后台创建账号**，不是从 C 端用户提升
3. 创作者账号**只允许禁用，禁止物理删除**（否则 `drama.creator_id` 悬空）
4. 创作者**不能登录 App**（B 端账号），如需看剧要另注册 C 端账号
5. 密码 `bcryptjs` 哈希，cost 10

### 内容
6. 剧有 `auditStatus`（审核）与 `shelfStatus`（上下架）两个正交状态
7. **审核通过 = 自动上线**，无需二次操作；超管保留下架权
8. 待审核状态下内容锁定，创作者要改必须先**撤回 → 修改 → 重新提交**
9. 增量新集**自动继承**剧的定价与免费集数
10. **下架 = 剧和它的所有在线剧集一起置 `OFFLINE`**（不是只改剧级）。
    重新上架时，把该剧所有 `auditStatus=APPROVED` 的集恢复 `ONLINE`
11. **下架态（`APPROVED + OFFLINE`）允许创作者撤回重审** —— 这是「上线后想改内容」
    的唯一合法路径：`下架 → 撤回 → 编辑 → 重新提交 → 通过后重新上架`
12. ⚠️ **「能否改这一集的内容」与「能否删这一集」是两个判据，别用一个去套另一个：**

    | 问题 | 判据 | 为什么 |
    |---|---|---|
    | **换片 / 编辑** | 集 `auditStatus ∈ {DRAFT, REJECTED}` 且剧非 `PENDING` | 有审核兜底 —— 改完必须重审才能上线 |
    | **删除** | 该集 `approvedAt IS NULL`（从未播出过） | **没有**兜底 —— 用户付费拿到的集会直接消失 |
    | **恢复上线** | 集 `auditStatus = 'APPROVED'` | **当前**审没审过；被举报下架的集是 `REJECTED`，就该排除 |

    `auditStatus` 会被 `b07` 的举报处置改写（`OFFLINE_EPISODE` → `REJECTED`），
    所以「**曾经**播出过」这个事实只能靠只写一次的 `drama_episode.approvedAt`
    承载 —— 用 `auditStatus` 去判删除会把已播出、有付费记录的集当成
    「从未过审的增量集」删掉，撞 `RESTRICT` 外键报 500。
    完整规则见 `b03-content.md` 5.1（换片）、5.12（删除）、5.10（恢复上线）
13. **ADMIN 不建剧、不传片、不提交审核** —— 见权限矩阵下方说明（职责分离）

### 定价与付费
14. 汇率 `1 元 = 10 金币`；单集默认 **8 金币**；会员月卡 **100 元/30 天**
15. 单集定价存在 `Drama.episodePriceCoin`（**整剧统一**，不在每集上）
16. **会员折扣存在 `Drama.vipDiscount`**（整剧统一，`Int`，`0–10` 折，
    `NOT NULL DEFAULT 0`）：
    - `0` = 会员免费看该剧；`10` = 会员全额付费（无优惠）
    - 会员实付 = `floor(episodePriceCoin × vipDiscount / 10)`，**金币不接受小数、
      一律向下取整**（15 × 9 折 = 13.5 → **13**）；折后价算出 0 ⇔ 会员免费
    - 与定价**同组同锁**：`publishedAt` 非空后永久锁定（`20411`）
    - 新建剧与存量剧默认 `0` —— 未显式配置的剧，会员体验与变更前一致
17. **上线前可改价/改折扣，上线后永久锁定**；锁定后只有作废重传
18. **VIP 免费截止集数存在 `Drama.vipFreeEpisodeCount`**（`Int`，`NOT NULL
    DEFAULT 0`，2026-10-28 新增，三档定价）：有效 VIP 且 `epNo <= 本值` 的
    付费集对会员免费（**只读不写** `episode_unlock`）；`0` = 关闭，存量剧行为不变。
    - 校验 `0 <= vipFreeEpisodeCount <= totalEpisodes`（新增错误码 `20425`）；
      建剧时不校验（此刻总集数为 0，与 `freeEpisodeCount` 同口径）
    - 与 `episodePriceCoin` / `vipDiscount` **同组同锁**：`publishedAt` 非空后
      永久锁定（`20411`）
    - 三档范例：`freeEpisodeCount=2, vipFreeEpisodeCount=4` ⇒ 1-2 免费 /
      3-4 VIP 免费 / 5+ 每人付费。见 `b03-content.md` 5.1
19. 免费集数是**转化率杠杆**，权限按「是否曾经上线过」切分：
    - **`publishedAt IS NULL`**（从未上线）：创作者可在建剧 / 编辑时自行设定
    - **`publishedAt` 非空**（含撤回后、重审被驳后）：**仅超管**可通过
      `PUT /dramas/:id/free-episodes` 调整，创作者改它返回 `20410`

    ⚠️ **不设上限**（只校验 `≤ 总集数`）是 2026-09-30 的产品决策，不是遗漏 ——
    创作者（在上线前）可以合法地把整部剧设为免费，平台靠「上线后锁定 +
    超管可调」兜底。见 `b03-content.md` 5.1

### 解锁判定（全项目最关键的一段逻辑）

```
canPlay(user, episode, unlockedIds, pricing):
  ├─ episode.isFree                       → 放行
  ├─ unlockedIds.has(episode.id)          → 放行（永久，与 VIP 是否到期无关）
  ├─ 会员有效 **且** epNo ≤ vipFreeEpisodeCount → 放行（VIP 免费窗口，**只读不写**）
  ├─ 会员有效 **且** 折后价 = 0             → 放行（**只读不写**）
  └─ 否则                                 → 付费面板（会员按折后价、非会员按原价）
```

> ⚠️ 顺序**不可调换**：VIP 免费窗口排在「折后价为 0」之前（契约冻结），
> `vipFreeEpisodeCount = 0` 时窗口恒为空 → 逐字回落旧行为。

20. **会员免费（折后价 0）观看不写 `EpisodeUnlock`** —— 否则会员到期后这些集会变成
    永久已解锁；会员**按折后价付费**买下的集照常写 `COIN` 记录，永久有效
21. 金币解锁**永久有效**；VIP 到期后靠会员看的集恢复为需付费
22. VIP 续费 = 在现有到期时间上**叠加**天数，不是重置。**必须用 SQL 原子叠加**，
    读-算-写会丢天数
23. 金币**永不过期、不可提现、不可转赠**

### 互动
24. **收藏 = 剧维度**；**点赞 = 集维度**；**评论 = 集维度且各集独立**
25. 剧详情页**不设评论区**，评论区只在播放器内、跟随当前集
26. 评论不走先审后发，用**屏蔽词 + 举报下架**
27. ⚠️ **举报处置下架某集时，必须同时把该集 `auditStatus` 置为 `REJECTED`** ——
    只改 `shelfStatus` 会被「重新上架」静默复活
28. 计数字段（`commentCount` 等）的状态转移**按转移给 delta**，不按操作给固定值，
    且用户删自己的评论与管理员删评论**复用同一份转移逻辑**

### 交易
29. **mock 支付必须走完整订单状态机** `CREATED → PAID`，将来接真支付只替换回调那一步
30. **状态推进 + 发货必须在同一事务** —— 分开写会在发货失败时丢单，且无法自动补发
31. 金币扣费 + 解锁**必须在同一事务**，`EpisodeUnlock` 的 `UNIQUE(userId, episodeId)` 兜并发

### 媒体与存储
32. **服务端不做转码**。切片由**独立的离线工具**（MP4 → m3u8 + ts）生成，工具另行开发
33. 创作者以**集**为单位，一次性选中整个集目录（m3u8 + 全部 ts）上传
34. 存储用**腾讯云 COS**，客户端持临时凭证**直传**，文件不流经服务端
35. m3u8 必须满足：切片路径为**纯文件名**、`#EXT-X-PLAYLIST-TYPE:VOD`、结尾有 `#EXT-X-ENDLIST`
36. **播放列表由服务端改写后下发**：COS 里的 m3u8 是相对路径，直接给客户端会导致
    切片无签名（要么播不了、要么整库可爬）。播放接口返回的是**本服务的一个代理地址**，
    服务端读 COS 的 m3u8 → 把切片行改写成带签名的绝对 URL → 返回。
    服务端只代理几 KB 的播放列表，**不碰视频流**
37. CDN 用**腾讯云 TypeD**：`sign = md5(KEY + uri + timestamp)`，URL 只带 `sign`/`t`。
    **`rand`/`uid` 是 TypeA 的参数，混用会导致全线 403 且缓存永不命中**
38. `drama_episode.mediaStatus = READY` 才允许提交审核
39. 时长由服务端**解析 m3u8 的 `#EXTINF` 累加**得出，不需要 ffmpeg/ffprobe
40. 重传必须**换前缀**（带时间戳），否则 CDN 的 `immutable` 缓存会返回旧切片
41. 封面走 COS 直传；**头像本期不做**（数据库列保留，接口不开放）

### 数据库
42. 迁移流程：`migrate diff --from-config-datasource` 生成 SQL → `migrate deploy` 应用
    （因远程库账号无全局 CREATE 权限，用不了 `migrate dev` 和 `--from-migrations`）
43. 金额一律用**分**（`Int`）；金币一律用 `Int`
44. **剧任何情况下都不允许删除**（产品口径 2026-10，恒定 `20424`）—— 只能下架 / 上架。
    **删除剧集前必须校验「零用户数据」且该集未过审、未播出过**（`approvedAt IS NULL`
    且 `auditStatus <> 'APPROVED'`）—— 字段冗余的 `Restrict` 外键是安全网，
    不要为了「跑通」去级联删用户数据

---

## 八、本地开发

```bash
npm run start:dev     # 开发模式（watch）
npm run db:generate   # 改完 schema 后重新生成客户端
npm run seed          # 灌参考数据（幂等；不创建任何账号）
BOOTSTRAP_SUPER_ADMIN_PASSWORD=<强密码> npm run bootstrap:super-admin -- --apply
npm run test          # 单测
```

**改 schema 后的迁移流程**（方案 B）：

```bash
# 1. 生成迁移 SQL（时间戳自取）
npx prisma migrate diff --from-config-datasource \
  --to-schema prisma/schema.prisma --script \
  -o prisma/migrations/$(date +%Y%m%d%H%M%S)_<变更名>/migration.sql

# 2. 应用
npx prisma migrate deploy

# 3. 重新生成客户端
npm run db:generate
```

> ⚠️ **必须用 `--from-config-datasource`**（对比线上库当前结构），
> **不要用 `--from-migrations`** —— 后者同样需要影子库，在本项目会直接报错。
>
> 因为远程 MySQL 账号 `hongguo` 无全局 `CREATE` 权限，`migrate dev` 无法创建影子库。
>
> **执行 `DROP TABLE` / `DROP COLUMN` 类迁移前，先确认目标表的数据量**
> （本项目已有先例：`transcode_job` 建表后 1 小时即因架构变更被废弃）。
> 若将来授权，可换回 `npx prisma migrate dev`。
