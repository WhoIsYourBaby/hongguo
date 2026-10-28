# c05 · PlayModule（toC 播放 + 付费闸门）

> 前缀 `/api/user/play` · 目录 `src/modules/user/play/`
> **全项目最核心的模块** —— 收银台就在这里

## 零、⚠️ 施工前必须同步的代码资产

### 0.1 `error-code.ts`：补 4 个常量

`src/common/constants/error-code.ts` 的 c05 区间**目前只有 `20801` / `20802` / `20803`**。
本模块要用 `20804`–`20807`，**码值与文案要成对补进 `EC` 和 `ERROR_MESSAGE`**：

```ts
// ── EC 对象内，20803 之后 ──
PLAY_TOKEN_INVALID: 20804,
KEY_TOKEN_INVALID: 20805,
NOT_ENCRYPTED: 20806,
PLAYLIST_REWRITE_FAILED: 20807,
```

```ts
// ── ERROR_MESSAGE 内，与上面一一对应 ──
[EC.PLAY_TOKEN_INVALID]: '播放凭证无效或已过期',
[EC.KEY_TOKEN_INVALID]: '密钥凭证无效或已过期',
[EC.NOT_ENCRYPTED]: '该集未加密，无需请求密钥',
[EC.PLAYLIST_REWRITE_FAILED]: '播放列表改写不完整',
```

> ⚠️ **两边都要加**，理由同 `s01-upload` 0.2：只加 `EC` 会让客户端收到
> "操作失败"（`ERROR_MESSAGE[code] ?? '操作失败'`），只加 `ERROR_MESSAGE`
> 则 `error-code.spec.ts` 的孤儿文案断言会红。

### 0.2 环境变量 `PUBLIC_BASE_URL`

本模块的 `playUrl`、以及要写进 m3u8 的密钥端点 URI，**都要用它**——
而它**目前不存在于任何地方**（`.env.example`、`s00` 第十一节、
`bootstrap.ts` 的启动断言里都没有）。

定义、推导方式与"为什么不能用 `req.headers.host`"见 `s00` 11.2。要改三处：
`.env.example`、`s00` 第十一节的环境变量表、`assertProductionConfig()` 的必填清单。

**`KEY_ENDPOINT` 不是环境变量**，由它派生：

```ts
const KEY_ENDPOINT = `${PUBLIC_BASE_URL}/api/user/play/key`;
```

### 0.3 `CosService`（由 `s01-upload` 提供，本模块复用）

本模块要读 COS 上的 `index.m3u8`（5.3）—— **只要读这一个东西**。
密钥不在 COS 上（它存 `drama_episode.hlsKey`，见 5.3.1 与 `s01-upload` 6.12），
直接读数据库列即可，不需要对象存储往返。
**不要自己再起一个 COS 客户端**——用 `s01-upload` 在
`src/common/storage/cos.service.ts` 建的那个（见 `s01-upload` 0.3），
它是 `@Global` 导出的，直接注入即可。

> 这也是本模块与 `s01-upload` 之间**唯一的依赖关系**（见第四节）。

---

## 一、职责边界

**做**：播放凭证下发（含付费闸门判定）、播放地址签名、观看进度上报、观看历史。

**不做**：
- ❌ 解锁扣费（属于 `c07-trade`，本模块只**判定**，不**扣费**）
- ❌ 剧集元信息（属于 `c03-content`）
- ❌ 切片上传与完整性校验（属于 `s01-upload`）

## 二、接口清单

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/user/play/episodes/:id` | **可选登录** `@OptionalAuth()` | **获取播放凭证**（付费闸门） |
| GET | `/api/user/play/playlist/:episodeId` | **`@Public()` + query token** | 下发改写后的 m3u8（见 5.3） |
| GET | `/api/user/play/key/:episodeId` | **`@Public()` + query token** | 下发 16 字节 AES-128 密钥（见 5.3.1） |
| POST | `/api/user/play/history` | 需登录 | 上报观看进度 |
| GET | `/api/user/play/history` | 需登录 | 观看历史 |
| DELETE | `/api/user/play/history/:dramaId` | 需登录 | 删除单条 |
| DELETE | `/api/user/play/history` | 需登录 | 清空 |

> ⚠️ **播放凭证接口是「可选登录」不是「需登录」**：未登录用户也要能看免费集
> （这是转化漏斗的第一环）。判定函数专门处理 `user === null` 的分支。
> 未登录时 `uid` 记为 `0` 参与签名。
>
> **进度上报和观看历史仍然需要登录**（未登录没有历史可存）。

> ⚠️ **两个 token 接口必须显式标 `@Public()`，漏标会永远返回 `20003`。**
>
> 播放器（`video_player` / ExoPlayer / hls.js）请求 m3u8 与密钥时
> **不带 `Authorization` 头**，凭证只能放 query。而 `UserAuthGuard` 对
> 「没有 `Authorization` 头、且没标 `@Public()` / `@OptionalAuth()`」的请求
> **直接抛 `EC.UNAUTHORIZED`（20003）**——漏标的话接口永远走不到 token 校验。
>
> **为什么不是 `@OptionalAuth()`**：它表达的是"带了 JWT 就解析、没带也放行"，
> 而这两个接口的 `uid` **只能来自 query token**，与请求头无关。
> 标成 `@OptionalAuth()` 虽然也能跑，但会把"没带 JWT"和"没带 query token"
> 两种失败混成一种，排查时分不清。

### 请求 / 响应

```jsonc
// GET /play/episodes/3
// ✅ 允许播放
// → { "code": 0, "data": {
//     "episodeId": 3, "epNo": 3, "durationMs": 88000,
//     "playUrl": "https://api.example.com/api/user/play/playlist/3?token=eyJhbGci...",
//     "expiresAt": "2026-09-28T18:00:00.000Z",
//     "canPlay": true,
//     "nextEpisodeId": 4,
//     "paywall": null } }        // ← 可播时也要给 null，不要省略（见下方空值约定）

// 🔒 需要付费
// → { "code": 0, "data": {
//     "episodeId": 3, "epNo": 3, "durationMs": 88000,
//     "playUrl": null,          // ← 见下方「空值必须显式给 null」
//     "canPlay": false,
//     "expiresAt": null,        // ← 同上
//     "nextEpisodeId": 4,       // ← 与能否播放无关，照常给（见计算规则）
//     "paywall": {
//       "dramaId": 1, "dramaTitle": "逆袭人生",
//       "priceCoin": 8,                 // ← **当前用户的实付单价**：会员 = 折后价，非会员 = 原价
//       "originalPriceCoin": 8,         // ← 剧的原价（=`drama.episodePriceCoin`），用于「原价 Y」对比
//       "vipPriceCoin": 0,              // ← 会员折后单价 = floor(episodePriceCoin × vipDiscount / 10)；非会员也给，用于开通引导
//       "vipDiscount": 0,               // ← 会员折扣（折，0–10）
//       "isVip": false,                 // ← 请求者当前是不是有效会员（**客户端据此决定要不要推「开通会员」**）
//       "coinBalance": 600,             // 余额不足时前端引导充值
//       "vipPlan": { "id": 1, "name": "会员月卡", "days": 30, "priceCents": 10000 } } } }

// POST /play/history
{ "dramaId": 1, "episodeId": 3, "progressMs": 42000, "durationMs": 88000 }
```

> ⚠️ **空值必须显式给 `null`，不能省略字段。**
> `s00` 8.1 规定「空值用 `null`，❌ 省略字段」。上面付费墙里的
> `playUrl` / `expiresAt` 就是 `null`。省略会让客户端无法区分
> "这个字段在此场景下本来就没有"和"后端漏返回了"，
> 播放页与"已看完"逻辑都得写防御分支。`vipPlan` 无可用套餐时同理（`null`，
> 不是省略）。

> ⚠️ **付费墙的五个字段语义（2026-10 剧级会员折扣）：**
>
> | 字段 | 语义 |
> |---|---|
> | `priceCoin` | **当前用户的实付单价** —— 会员 = 折后价，非会员 = 原价。旧客户端只读它，**不会算错钱** |
> | `originalPriceCoin` | 剧的原价（`drama.episodePriceCoin`），用于「原价 Y」对比展示 |
> | `vipPriceCoin` | 会员折后单价 = `floor(episodePriceCoin × vipDiscount / 10)`（**向下取整**）；**无论当前用户是不是会员都给** |
> | `vipDiscount` | 会员折扣（折，0–10）：`0` = 会员免费，`10` = 会员全额付费 |
> | `isVip` | 请求者当前是否是有效会员（与放行判定同一个 `isVip(user)`）。⚠️ **会员撞到付费墙是正常状态**（折后价 > 0 时会员也要自己买这一集）—— 客户端必须据此**不**展示「开通会员」入口，否则用户点进去只看到「续费」、回来照样被拦 |
>
> **价格一律由服务端算好下发，客户端不传价、不算价**（`vipDiscount` 只用于文案）。

> **`playUrl` 的基址来自 `PUBLIC_BASE_URL`**（见 `s00` 11.2）：
> `` `${PUBLIC_BASE_URL}/api/user/play/playlist/${episodeId}?token=${t}` ``
>
> **不要用 `req.headers.host` 拼**——Host 头可伪造，且反向代理之后
> 拿到的是内网地址。本地开发把它设成 `http://localhost:3000`。

**付费墙返回 `code: 0` 而不是错误码** —— 这不是错误，是正常的业务状态。
用错误码会让 Flutter 端的异常处理流程变得别扭。

#### `nextEpisodeId` 的计算规则

**定义为「该剧中 `epNo` 更大、且当前可播（`shelfStatus=ONLINE`）的最近一集」**：

```ts
const next = await prisma.dramaEpisode.findFirst({
  where: {
    dramaId: ep.dramaId,
    epNo: { gt: ep.epNo },
    shelfStatus: 'ONLINE',
    auditStatus: 'APPROVED',
  },
  orderBy: { epNo: 'asc' },
  select: { id: true },
});
```

- **只算已上线的集** —— 跳过未过审的新增集，否则会返回一个播不了的 id
- **最后一集返回 `null`**，客户端据此显示「已看完」而不是继续请求
- **不判断 `canPlay`** —— 下一集可能需要付费，客户端拿到 id 后正常走闸门，
  弹付费墙即可

> ⚠️ **不能简单用 `epNo + 1`** —— 剧集可能被重排（见 `b03-content` 5.8），
> 也可能中间的集因举报下架，`epNo` 不连续。

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `drama_episode` | 只读（`videoUrl` / `isFree` / `durationMs` / `mediaStatus` / **`hlsKey`**） |
| `drama` | 只读（`episodePriceCoin` / `vipDiscount` / `vipFreeEpisodeCount` / `freeEpisodeCount` / `shelfStatus` / `auditStatus`） |
| `episode_unlock` | **只读**（判定）；**不写**（见 5.2） |
| `user` | 只读（`vipExpireAt`） |
| `coin_account` | 只读（付费墙展示余额） |
| **`vip_plan`** | **只读**（付费墙展示会员套餐入口，`status = ENABLED` 的第一条） |
| `play_history` | upsert / 查 / 删 |
| `drama_episode.playCount` / `drama.playCount` | 异步累加 |

> `vip_plan` 只读用于**展示**付费墙上的会员入口。真正的下单在 `c07-trade`，
> 两者都直接查表，不互相注入 Service（同 `c02-account` 4 的约束）。

## 四、依赖

- `c01-auth`：`UserAuthGuard` / `@Public()` / `@OptionalAuth()`
- `common/access/can-play.ts`：**与 `c03-content`、`c07-trade` 共用的纯函数**
- `common/storage/cos.service.ts`：**由 `s01-upload` 提供**（见 0.3），
  本模块用它读 m3u8（**不读密钥** —— 密钥在 `drama_episode.hlsKey` 列里）
- 数据表：`drama_episode`（含 `hlsKey`）/ `drama` / `episode_unlock` /
  `play_history` / `user` / `coin_account` / `vip_plan`
  —— 全部**直接查表**，不注入其它业务模块的 Service

> ⚠️ **本模块与 `c07-trade` 之间没有代码依赖。**
> 早期草稿写的是"`c07-trade` 反向依赖本模块（解锁后调本模块的判定）"，
> 但 `c07-trade` 的实现是**直接用共享纯函数 `canPlay` / `isVip` 加自己查表**，
> 不注入本模块的任何 Service（见 `c07-trade` 第四节）。
>
> **所以本模块不要为了"给 c07 用"而导出一个判定 Service** —— 那会成为
> 没人调用的死代码，还会让人误以为存在模块间调用。判定逻辑的唯一共享形式
> 就是 `common/access/can-play.ts` 里那个纯函数。

### ⚠️ 切片地址的签名有**两条路**（按配置自动选）

桶是私有读写，切片地址必须带签名。签名方式由 `common/play/slice-url.ts` 决定：

| 配置 | 走哪条 | 有效期由谁定 |
|---|---|---|
| 配了 `CDN_BASE` + `CDN_AUTH_KEY` | **CDN TypeD 签名** | **控制台的「有效时间」**（代码里的 `t` 只是生成时刻） |
| 没配 | **当前 driver 的预签名 URL** | **代码**（`expiresInSeconds` 算进签名里） |

开发/演示不必为了跑通播放去配 CDN；生产建议配上（边缘缓存、带宽便宜）。

> ⚠️ **预签名 URL 按 driver 生成**：`slice-url.ts` 只负责选路，真正签名的是注入的
> `CosService.getSignedUrl`（`cosPresign` 回调），所以 `tencent-cos` 是 COS 预签名、
> `aws-s3` / `aliyun-oss` 是**同一套自实现的 SigV4 预签名**（host / credential scope 里的
> region 随 driver 变）。`CDN_BASE` / `CDN_AUTH_KEY` 实现的是**腾讯云 CDN TypeD**，
> **不适用于 `aliyun-oss`**：该驱动本期不配 CDN（阿里云 CDN 鉴权适配另立决策），
> 切片与封面都走预签名 URL。见根目录 runbook 与 `b08-system` 的「对象存储」一节。

### 与 `b04-audit` 共用的改写逻辑（**不在本模块**）

改写内核是 **`src/common/play/rewrite-playlist.ts` 的纯函数**，
**依赖全部参数化**，两个模块各传各的：

```ts
export interface RewriteDeps {
  /** 桶内 key → 可公开访问的地址（CDN 签名） */
  signUrl: (key: string) => string;
  /** 该集的密钥端点地址；返回 null 表示这一集没加密 */
  keyUri: (episodeId: number) => string | null;
}

export function rewritePlaylist(
  raw: string, dir: string, episodeId: number, deps: RewriteDeps,
): string;
```

本模块调用时：

```ts
rewritePlaylist(raw, dir, episodeId, {
  signUrl: (key) => this.signCdnUrl(key),
  keyUri: (eid) =>
    ep.hlsKey != null ? `${KEY_ENDPOINT}/${eid}?token=${keyToken}` : null,
});
```

> ⚠️ **早期写法是「本模块必须导出 public 的 `rewritePlaylist(episodeId, uid)`，
> 供 `b04-audit` 注入」—— 那解不开，已经改掉。**
>
> 理由是**施工顺序**：`00-OVERVIEW.md` 把 `c05` 排在 `b04` **之后**，
> 而 b04 的审核预览要复用这套改写 —— 那是「反向依赖 + 逆序施工」，
> 两者不可能同时成立（c05 现在一行代码都没有）。
> 下沉到 `common` 之后：b04 用 `keyUri` 指向自己的
> `/api/admin/audit/key/:id`（**它不能复用本模块的密钥端点** ——
> 那边要求集 `APPROVED + ONLINE`，而待审集必然不满足），
> c05 用 `KEY_ENDPOINT`，**同一个函数、各传各的依赖**。
>
> 所以：**本模块不导出任何 Service 给 `b04`**。判定走共享纯函数
> （`common/access/can-play.ts`），改写走共享纯函数，其余全是本模块内部逻辑。

---

## 五、关键实现要点

### 5.1 付费闸门判定（全项目最关键的一段代码）

```
canPlay(user, episode, unlockedIds, pricing):
  ├─ episode.isFree                       → 放行
  ├─ unlockedIds.has(episode.id)          → 放行（永久，与 VIP 是否到期无关）
  ├─ 会员有效 **且** epNo ≤ vipFreeEpisodeCount → 放行（VIP 免费窗口，**只读不写**）
  ├─ 会员有效 **且** 折后价 = 0             → 放行（**只读不写**）
  └─ 否则                                 → 付费墙（会员按折后价、非会员按原价）
```

**必须复用 `c03-content` 的同一个纯函数**，绝不能各写一份。
两份实现必然会漂移，导致「详情页显示已解锁、点进去播不了」。

判定顺序**不能调换**：`isFree` → 已解锁 → **会员且在 VIP 免费窗口内
（`epNo <= vipFreeEpisodeCount`）** → **会员（仅当折后价为 0）**。
`pricing` 是剧级定价上下文
（`{ episodePriceCoin, vipDiscount, vipFreeEpisodeCount }`），
第 4 参**必填**（不设默认值 —— 漏传的调用点编译不过）；`episode` 参数必须带
**`epNo`**（同样必填，VIP 窗口判定离不开集号）。
虽然「窗口命中」与「折后价为 0」的结果一样，但顺序是契约冻结的
（`2026-10-28-vip-free-episodes-field.md` §1），且 `vipFreeEpisodeCount = 0`
时窗口恒为空、逐字回落旧行为。

> ⚠️ **VIP 窗口只读不写**：窗口内放行绝不写 `episode_unlock`（同 5.2 的铁律），
> 会员到期后立即失效。`buildPaywall` 的 `pricing` 也要带上该字段（类型必填），
> 但**付费墙 VO 不新增字段**。
> ⚠️ **存量剧默认 `0`**：窗口关闭，行为与加字段前逐字一致。

### 5.2 ⚠️ VIP 观看**绝不写** `episode_unlock`

这是全项目最容易埋雷的地方：

```ts
// ❌ 灾难性错误
if (user.vipExpireAt > now) {
  await prisma.episodeUnlock.create({ data: { userId, episodeId, unlockType: 'VIP' } });
  return playUrl;
}
```

后果：VIP 用户看过的每一集都会被永久记为「已解锁」。**会员到期后，
他依然能看这些集**——等于白送。而且这个 bug 上线后极难回滚，因为
`episode_unlock` 表里已经混入了大量不该有的记录。

**正确做法**：VIP 判定**只读不写**，每次实时比对 `vipExpireAt`，
且**只有折后价为 0 时才放行**。

```ts
// ✅
const allowed =
  isFree ||
  unlockedIds.has(episode.id) ||                    // 金币买过：永久有效
  (isVip(user) && vipCoinPrice(pricing) === 0);     // 会员免费只在折后价为 0 时成立
//  ↑ 纯内存判断，不落任何库
```

`episode_unlock` 表**只记录金币解锁**（`unlockType` 枚举里保留 `VIP` 是为了
历史兼容，MVP 不应产生此类记录）。

> ⚠️ **例外（2026-10 剧级会员折扣）：折后价 > 0 的会员照样要花钱。**
> 这类会员与普通用户走**同一条 `c07-trade` 金币解锁链路**，解锁时
> **会写 `episode_unlock`**（`unlockType = 'COIN'`，`coinCost` = 折后价快照）。
> 这是「会员产生 `episode_unlock`」的**唯一合法路径** ——
> 它等价于「会员用金币买下了这一集」，解锁永久有效、与 VIP 是否到期无关。
> **本模块（c05）对此依然零写入**：它只回答「现在能不能看」，写库在 `c07`。

> **验收时必须断言**：`vipDiscount = 0` 的剧，VIP 用户看 10 集后，
> `episode_unlock` 表新增记录数为 **0**。

### 5.3 播放地址签名与**播放列表改写** ⚠️

本模块最容易被做错的地方。**两个问题必须一起解决**：

1. m3u8 本身要签名（防盗链）
2. **m3u8 里的每一个切片也要签名**

#### 为什么不能只签 m3u8

`m3u8` 里写的是**相对路径** `seg_0000.ts`（见 `s01-upload` 3.2 的输出契约）。
播放器会以 m3u8 的 URL 为基准解析，**解析出来的 ts URL 不带任何签名参数**。

于是只有两个结局，都很糟：

| 做法 | 结果 |
|---|---|
| CDN 对 `.ts` 也强制鉴权 | ts 请求全部 403，**上线即全线播不了** |
| 只对 `.m3u8` 鉴权 | ts 裸奔。路径 `hls/{dramaId}/{episodeId}/seg_%04d.ts` **完全可枚举**，拿一个 m3u8 就能把整库顺序爬完 |

#### 解法：服务端改写播放列表

```
① 客户端 GET /api/user/play/episodes/88
      → 判定通过，返回
        playUrl = "https://api.example.com/api/user/play/playlist/88?token=eyJ..."
                                        ↑ 注意：不是 CDN 地址，是本服务的地址

② 播放器请求 playUrl

③ 服务端 GET /api/user/play/playlist/88?token=...
      a. 验 token（短时效，含 episodeId + uid）
      b. 用**服务端自己的密钥**从 COS 读取 hls/12/88/{stamp}/index.m3u8
      c. 把每个切片行改写成**带签名的 CDN 绝对 URL**
      d. 返回改写后的播放列表

④ 播放器按绝对 URL 请求切片（每个都带签名）

⑤ CDN 校验签名 → 返回 ts
```

**服务端只代理几 KB 的播放列表，完全不碰视频流。**

> ⚠️ **下面这段是本模块自己的取数 + 签 token 逻辑；改写的内核在
> `common/play/rewrite-playlist.ts`**（见第四节）。实现时把中间的
> `.split().map().join()` 那段换成对 `rewritePlaylist(raw, dir, episodeId, deps)`
> 的一次调用 —— **不要在本模块再写一份**。

```ts
async rewritePlaylist(episodeId: number, uid: number): Promise<string> {
  const ep = await prisma.dramaEpisode.findUniqueOrThrow({ where: { id: episodeId } });
  const raw = await this.cos.getObject(ep.videoUrl!);   // 读 COS 里的原始 m3u8
  const dir = path.dirname(ep.videoUrl!);              // "hls/12/88/1790000000000"

  // ⚠️ token 在循环**外面**签一次，两个原因：
  //   1. 下面的改写用同步的 `.map()`。把 `await` 塞进回调会让回调变成 async，
  //      于是 `map` 返回的是 `Promise<string>[]` 而不是 `string[]`，
  //      `join` 出来是 "[object Promise]..." —— 一个很隐蔽的坏法
  //      （产物看起来"有内容"，但每一行都是废的）。
  //   2. 同一个 episodeId+uid 签多次没有意义，只是多花 HMAC 开销。
  const keyToken = ep.hlsKey != null                   // ← 「是否加密」由密钥派生
    ? await this.signPlayToken(episodeId, uid)         // 见 5.3.1
    : null;

  const out = raw
    .split('\n')
    .map((line) => {
      const l = line.trim();

      // ⚠️ 加密产物的密钥行必须先处理，且**不能**落进下面"标签原样保留"那一支。
      // 见 s01-upload 6.12：工具写的是占位符 URI="{KEY_URI}"，
      // 不替换的话播放器会拿到字面量并立刻失败。
      if (ep.hlsKey != null && l.startsWith('#EXT-X-KEY')) {
        const replaced = l.replace(
          'URI="{KEY_URI}"',
          `URI="${KEY_ENDPOINT}/${episodeId}?token=${keyToken}"`,
        );
        // ⚠️ 必须断言"替换**确实发生了**"，不能只靠下面那条 `{` 检查。
        // 若工具写的是绝对地址（占位符没写上，例如用了旧版工具），
        // replace 是一次 no-op，产物里没有 `{`，`{` 检查会**静默通过**，
        // 那个旧地址就被原样下发给播放器 —— 表现为"取密钥失败"，
        // 排查时完全看不出是改写层的问题。见 s01-upload 校验 10（10418）。
        if (replaced === l) {
          throw new BizException(20807, `密钥行未改写: episode=${episodeId}`);
        }
        return replaced;
      }

      if (!l || l.startsWith('#')) return line;          // 其余标签与空行原样保留

      // 切片行 → 带签名的 CDN 绝对 URL
      // ⚠️ 必须带上 dir 与 l，早期草稿写成 signUrl('/')，
      // 那会让**每一行都指向同一个地址**（且该地址不存在）。
      return signUrl(`${dir}/${l}`);
    })
    .join('\n');

  // 漏替换会表现为"播放器拿到 {KEY_URI} 后立刻失败"。
  // 与其让用户报障，不如在服务端就炸出来 —— 见 s01-upload 6.12。
  // 用业务码而不是裸 Error：裸抛会变成 500，运维在日志里看到的是一次
  // 服务器错误而不是一条可读的业务失败。
  //
  // ⚠️ 这条检查是**兜底，不是充分条件**：它只能抓住"占位符原样残留"，
  // 抓不住"密钥行是绝对地址但根本没被替换"（那种产物里没有 `{`）。
  // 后者的守卫在上面密钥行分支的 `replaced === l` 断言。
  if (out.includes('{')) {
    throw new BizException(20807, `播放列表改写不完整: episode=${episodeId}`);
  }
  return out;
}
```

> **两处修正**（早期草稿的 bug）：
> 1. `return signUrl('/')` 丢掉了切片文件名与目录——**每一行都会变成同一个 URL**。
>    正确写法是 `signUrl(\`${dir}/${l}\`)`。
> 2. `l.startsWith('#')` 会把 `#EXT-X-KEY` 一起放行，占位符**永远不会被替换**。
>    必须先单独处理密钥行。
>
> **一处加固**（2026-09-29 契约复审）：密钥行的 `replaced === l` 断言。
> 实测把 `URI="{KEY_URI}"` 换成 `URI="https://old-cdn.example.com/..."`（模拟
> 旧版工具写死地址的产物）后，`{` 检查**不抛异常**，旧地址被原样下发。
> 也就是说 `{` 检查与散文里"改了没生效就会被抓到"的说法不等价——
> 两者互补，缺一不可。主要仍靠 `s01-upload` 校验 10（`10418`）在
> `complete` 时拦下绝对地址，这里是第二道。

#### 5.3.1 密钥端点（加密产物才需要）

**只有 `hlsKey != null` 的集才用得到**（「是否加密」没有独立布尔字段，
由密钥派生 —— 见 `s01-upload` 0.1）；未加密的集其 m3u8 里没有
`EXT-X-KEY` 行，端点被请求时返回 `20806`。

```
GET /api/user/play/key/:episodeId?token=<短时效 JWT>
```

| 项 | 规定 |
|---|---|
| 鉴权 | **Token 校验，非 JWT**（播放器请求不带 `Authorization` 头，同 5.3） |
| token 载荷 | `PlaylistJwtPayload`（`{ type: 'playlist', eid, uid }`），**与播放列表 token 完全同构** |
| token 密钥 | 复用 `playlistSecret`（同 5.3），**不另立一套** |
| token TTL | **2 小时**，与播放列表 token 及 CDN 签名一致 |
| 失败 | token 无效/过期或 `eid` 不匹配 → `20805`；未加密的集 → `20806` |
| 响应 | **16 字节裸密钥**，`Content-Type: application/octet-stream`，`Content-Length: 16` |
| 缓存 | `Cache-Control: no-store`（按用户签发的凭证不能缓存） |

**`signKeyToken` 不需要单独实现** —— 它与播放列表 token 是**同一个东西**：
同一个密钥、同样的载荷、同样的 TTL，只是用途不同（一个给 playlist 接口用，
一个写进 m3u8 的密钥行）。抽成一个私有方法，两处都调它：

```ts
// Service 内，5.3 的播放列表与 5.3.1 的密钥行都调这一个
private async signPlayToken(episodeId: number, uid: number): Promise<string> {
  return this.jwt.signAsync(
    { type: 'playlist', eid: episodeId, uid },
    { secret: this.keys.playlistSecret, expiresIn: '2h' },
  );
}
```

```ts
// ── 控制器：⚠️ 必须注入 @Res() 自己写响应，理由见下 ──
@Public()
@Get('key/:episodeId')
async key(
  @Param('episodeId', ParseIntPipe) episodeId: number,
  @Query('token') token: string | undefined,   // ← 可选，见 5.3 的说明
  @Res() res: Response,
) {
  const buf = await this.play.getKey(episodeId, token);
  res.set('Content-Type', 'application/octet-stream');
  res.set('Cache-Control', 'no-store');
  res.send(buf);       // ← Content-Length 由 Express 自动算（实测为 16）
}

// ── Service ──
async getKey(episodeId: number, token: string | undefined): Promise<Buffer> {
  // 验签 + type + eid 比对：与播放列表**共用** 5.3 的 verifyPlayToken。
  // 返回值这里用不到——密钥与该用户是谁无关，凭证有效即可下发。
  await this.verifyPlayToken(token, episodeId, EC.KEY_TOKEN_INVALID);

  // ⚠️ **必须复用 5.2 的 assertPlayable，不能直接 findUnique。**
  //    密钥 token 的有效期是 2 小时，远长于一次下架操作 —— 若这里不重校验状态，
  //    一集在会话中途被下架后，**播放列表拿不到了，密钥却还能拿到**。
  //    下架是处置违规内容的唯一手段，漏在下发链路的任何一环都是合规事故。
  //    顺带：findUniqueOrThrow 在剧集被删时抛 P2025 → 500，而这里应当是 20801。
  const ep = await this.assertPlayable(episodeId);   // 状态不过 → 20801 / 20802

  // ⚠️ 这里**没有任何路径推导**。早期设计要从 videoUrl 反推
  //    keys/{dramaId}/{episodeId}/{stamp}.key，于是"写密钥用的 {stamp} 必须与
  //    切片同源"成了一条跨模块不变量 —— 两处对不上时谁也不报错，
  //    只有观众播放时花屏。密钥在 drama_episode 行内，与 videoUrl 同一行，
  //    结构上不可能版本错配（见 s01-upload 0.1、6.12）。
  const key = ep.hlsKey;                             // Prisma Bytes → Uint8Array
  if (key == null) throw new BizException(EC.NOT_ENCRYPTED);

  // ⚠️ **必须 Buffer.from()。** Prisma 的 Bytes 列出来是 `Uint8Array`，
  //    而它不是 Buffer 实例：Express 的 `res.send(uint8array)` 会走
  //    「对象 → res.json()」那一支，播放器收到的是
  //    `{"0":18,"1":205,...}` —— 一个"成功返回了但完全不能用"的响应。
  //    （这正是本模块反复强调"别让拦截器包 Buffer"的同一个坑的另一面。）
  const buf = Buffer.from(key);
  if (buf.length !== 16) {
    // ⚠️ 这里**刻意不用业务码**：密钥长度不对说明写入时就坏了，属于服务端侧的
    //    数据损坏，客户端无能为力。报 500 让监控发现，比让播放器拿着解不开的
    //    密钥、在客户端表现为"黑屏"要好。
    throw new Error(`密钥长度异常：episode=${episodeId} 期望 16 实际 ${buf.length}`);
  }
  return buf;
}
```

> ⚠️ **这两个接口都不能"直接返回 `string` / `Buffer`"。**
>
> 全局 `ResponseInterceptor` 会把控制器返回值包成 `{code, message, data}`，
> **`string` 与 `Buffer` 都不例外**。直接 `return buf` 的话播放器收到的是
> `{"code":0,...,"data":{"type":"Buffer","data":[...]}}` —— HLS 立刻失败。
>
> 这里用 **`@Res()` 手动写响应**（另一种可行写法是 `StreamableFile`，
> 两者都能带 `Content-Length`，完整对照见 `s00` 5.1）。

> **`KEY_ENDPOINT` 不是环境变量**，由 `PUBLIC_BASE_URL` 派生：
> ``const KEY_ENDPOINT = `${PUBLIC_BASE_URL}/api/user/play/key` ``
> （见 `s00` 11.2 与本文档 0.2）。拼上 `/{episodeId}?token=` 才是完整 URI。
> 它**不在** COS/CDN 的配置表里——那是 CDN 的事，这是本服务的事。
> 本地开发把 `PUBLIC_BASE_URL` 设成 `http://localhost:3000` 即可。

> **为什么密钥不走 CDN 签名 URL**：CDN 签名（TypeD）无法绑定用户
> （见上方 TypeD 的说明），而密钥端点能。切片走 CDN 签名、密钥走按用户
> token，是两层独立防护；密钥若也走 CDN 签名，两层就塌成一层。
> 详见 `s01-upload` 3.4.1。

#### 签名函数（腾讯云 CDN TypeD）

官方公式是 `md5(pkey + uri + timestamp)`，**URL 只带 `sign` 和 `t` 两个参数**：

```ts
import { createHash } from 'node:crypto';   // ← 用 Node 内置，不要引入 md5 包

function md5(s: string): string {
  return createHash('md5').update(s).digest('hex');
}

function signUrl(key: string): string {
  // ⚠️⚠️ **`t` 是「生成鉴权 URL 的时刻」，不是过期时刻。**
  //    腾讯云官方定义：**失效时间 = `t` + 控制台配置的「有效时间」**，
  //    节点侧的判定是 `t + 有效时间 < 现在` → 403。
  //
  //    写成 `Date.now()/1000 + ttl` 是一个**静默的错误**：不会造成 403
  //    （`t` 永远在未来，只会更晚失效），只会让实际可用窗口变成
  //    「控制台有效时间 + ttl」—— 承诺的「2 小时」实际是 4 小时。
  //    **签名形状仍然自洽，所以没有任何测试能发现它。**
  //
  //    ⚠️ 有效期由运维在控制台「鉴权配置 → 有效时间」里设定，代码管不着。
  const t = Math.floor(Date.now() / 1000);
  const uri = `/${key}`;                              // 以 / 开头，不含域名
  const sign = md5(`${CDN_AUTH_KEY}${uri}${t}`);      // ← 三部分直接拼接，无分隔符
  return `${CDN_BASE}${uri}?sign=${sign}&t=${t}`;
}
```

> ⚠️ **`CDN_BASE` 不能带路径。** `https://cdn.example.com/static` 会拼出
> `.../static/hls/...`，而签名用的是 `/hls/...` —— 对不上，**每个切片 403**。
> 生产断言只查「非空」，查不出这种形态（`common/play/cdn-url.ts` 里有运行时拒绝）。

> **`md5` 用 `node:crypto` 的 `createHash`**，不需要装 `md5` / `crypto-js`
> 之类的包（`package.json` 里也没有）。

> ⚠️ **`rand` 和 `uid` 是 TypeA 的参数，TypeD 没有。**
> 早期草稿写的是 `md5(SECRET + uri + t + rand + uid)` 并拼上 `?rand=&uid=` ——
> 那是一个既不是 TypeD 也不是 TypeA 的杂交版，照抄会导致**每个切片请求 403**。
>
> 更要命的是连锁反应：官方明确「开启 TypeD 后 CDN 缓存会**自动忽略鉴权参数**」，
> 但你自造的 `rand` **不在忽略列表里** —— 每个切片 URL 都唯一，
> **边缘缓存永不命中、每次回源 COS**，且 `s01-upload` 6.7 关于
> 「重传导致边缘缓存旧内容」的整段论证前提也随之失效。
>
> **代价**：TypeD 无法把 `uid` 编进签名，所以播放地址与用户**不绑定** ——
> 用户把地址转给别人，对方在 2 小时内能看。这是可接受的折中（见 5.8）。
> 若确实需要绑定用户，得改用 TypeA（参数与拼接方式都不同），
> 但那会牺牲缓存命中率，MVP 不取。

> **实现前用一条真实 URL 验证能播**，不要只靠读文档 —— 控制台的鉴权配置
> 可能有主备密钥、有效期等额外设定。

#### 播放列表的 token

播放列表接口**不走 JWT** —— 播放器发起的请求不带 `Authorization` 头。
改用 query 参数里的短时效 token：

```ts
// 签发（在 /play/episodes/:id 里）
const token = await this.jwt.signAsync(
  { type: 'playlist', eid: episodeId, uid },                 // 未登录时 uid = 0
  { secret: this.keys.playlistSecret, expiresIn: '2h' },     // 与 CDN 签名一致
);
```

- **有效期 2 小时**，与 CDN 签名一致
- 未登录用户 `uid = 0`
- 载荷类型用**已定义**的 `PlaylistJwtPayload`（`common/auth/jwt-payload.ts`），
  它包含 `type: 'playlist'`。不要自己另立一个匿名类型

> ⚠️ **调用形式必须照这里写。** 本仓的 `@nestjs/jwt` 是
> `sign(payload, options)` / `verifyAsync<T>(token, options)`——
> **第二参是 options 对象，不是密钥字符串**（既有写法见
> `common/guards/user-auth.guard.ts`）。照 jsonwebtoken 的位置参数式写会
> **编译不过**；用 `as any` 绕过去则密钥被当成 options、落到错误位置，
> 运行时 `invalid signature`。
>
> 密钥从 `JwtKeyService` 取（`this.keys.playlistSecret`），
> **不要直接读 `process.env.PLAYLIST_SECRET`**。

##### ⚠️ 两条硬规则（漏掉任一条都是越权漏洞）

**规则 1：`token.eid` 必须与路径参数 `:episodeId` 相等**

```ts
// 一句话完成「验签 + type 校验 + eid 比对」，实现见下
const payload = await this.verifyPlayToken(token, episodeId, EC.PLAY_TOKEN_INVALID);
```

**`verifyPlayToken` 的实现——两个 token 接口共用同一个**：

```ts
/**
 * 校验播放凭证：验签 → 查 type → 比对 eid。任一阶段失败都抛同一个码。
 *
 * ⚠️ **`verifyAsync` 必须包 try/catch。** token 缺失、过期、签名不对、格式非法时
 * jsonwebtoken 会抛 `JsonWebTokenError` / `TokenExpiredError`；不接就会冒到
 * `AllExceptionsFilter` 变成 **HTTP 500 + `90001`** —— 而契约要求这些情况返回
 * `20804` / `20805`（HTTP 200）。既有写法见 `common/guards/user-auth.guard.ts`，
 * 那里是同一种 try/catch 结构。
 */
private async verifyPlayToken(
  token: string | undefined,
  episodeId: number,
  code: number,                  // 播放列表传 20804，密钥端点传 20805
): Promise<PlaylistJwtPayload> {
  // 缺 token 是**最常见**的一种（播放器配错、直接 curl 路径）。
  // 不给它单独的错误码：客户端对它的处理与"token 过期"完全一样——重新获取凭证。
  if (!token) throw new BizException(code);

  let payload: PlaylistJwtPayload;
  try {
    payload = await this.jwt.verifyAsync<PlaylistJwtPayload>(
      token,
      { secret: this.keys.playlistSecret },
    );
  } catch {
    throw new BizException(code);
  }

  // `type` 是第二道防线：即使两个密钥被配成一样，type 不匹配也会被拒
  if (payload.type !== 'playlist') throw new BizException(code);
  if (payload.eid !== episodeId) throw new BizException(code);   // ← 规则 1
  return payload;
}
```

> **三个失败原因收敛到同一个码是刻意的**：对客户端而言"凭证不可用"只有一种
> 处理——重新走 `/play/episodes/:id` 拿新的。区分"过期"和"签名错"只会让客户端
> 多写分支而没有实际价值（服务端日志里仍能看到具体原因）。
>
> **`20801` 不要用在这里**：它的语义是"这一集不可播"（内容问题），这里是
> "凭证无效"（鉴权问题）。密钥端点对应 `20805`。

控制器的 `@Query('token')` 要允许缺省：

```ts
@Query('token') token?: string,   // ← 可选；缺省由 verifyPlayToken 判空后抛业务码
```

> 若写成必填并配了 DTO 校验，缺 token 会先被 `ValidationPipe` 拦成 `10001`，
> 客户端拿到"请求参数不合法"而不是"凭证无效"——两者要采取的动作不同
> （前者是客户端 bug，后者是去刷新凭证）。

**为什么**：播放列表接口的路径是 `/playlist/:episodeId?token=...`，
如果只验 token 签名、不比对两者的 `episodeId`，那么**拿一个免费集的 token
就能取任意付费集的播放列表** —— 付费墙完全失效。

**规则 2：`canPlay` 重校验一律以「路径参数的剧集」为准，不是 token 里的 `eid`**

```ts
// ✅ 对路径参数的集重跑完整闸门（含剧级校验，见 5.4）
const ep = await this.assertPlayable(episodeId, user);
```

**为什么**：token 只是「这个用户在这个时刻有权看这一集」的凭证，
它的有效期是 2 小时。用户可能在有效期内 **VIP 到期**、**内容被下架**、
**剧被下架**。所以**每次请求播放列表都要重跑闸门**，不能只验签名。

> 注意规则 1 和规则 2 是配合的：先比对 `eid`（防拿 A 的 token 取 B），
> 再对 B 重跑闸门（防凭证过期）。两者的对象都必须是**路径参数**。

#### 缓存

| 对象 | 缓存策略 |
|---|---|
| 改写后的播放列表 | **`Cache-Control: no-store`** —— 每个用户的签名不同，CDN 不能缓存 |
| COS 里的原始 m3u8 | 无关紧要 —— **它永远不直接暴露给客户端** |
| `seg_*.ts` | 长缓存（内容不可变），见 `s01-upload` 6.9 |

**`key` 存的是相对路径**（如 `hls/12/88/1790000000000/index.m3u8`），不带域名 —— 见
`s01-upload` 6.6。换 CDN 域名时只改 `CDN_BASE` 环境变量，不用刷全表。

### 5.4 未上线 / 未过审的集不能播

**这段逻辑被两个地方调用**：获取播放凭证（5.1 的闸门）、以及**下发播放列表前的
重校验**（5.3 的规则 2）。

它拆成**两件独立的事**：`assertPlayable` 只管**状态**，付费判定交给共享纯函数
`canPlay`（由调用方组装参数）。**不要把两者揉进同一个方法** —— 两个调用点对
"不可付费"的处理完全不同（一个要返回付费墙，一个要抛错），揉不进去。

#### `assertPlayable`：只管状态，**不做付费判定**

```ts
/**
 * 剧集级 + 剧级的两层状态校验，外加切片就绪判断。
 * **不含付费判定** —— 那件事由调用方用 `canPlay` 做（见下）。
 *
 * 返回 episode 实体：调用方还要用它组装付费墙 / 播放地址。
 */
private async assertPlayable(episodeId: number): Promise<DramaEpisode>
```

**它不需要 `user` 参数**：状态校验与"谁在看"无关。

**失败码**（内部统一抛）：

| 情况 | 码 |
|---|---|
| 集不存在 / 未上线 / 未过审 / 剧被下架 | `20801` |
| 切片未就绪（`mediaStatus !== READY` 或缺 `videoUrl`） | `20802` |

实现就是下面那段双层查询 + `mediaStatus` 判断。

#### 付费判定：调用方组装 `canPlay` 的四个参数

共享纯函数（`common/access/can-play.ts`）的签名：

```ts
canPlay(
  user: { vipExpireAt: Date | null } | null,   // null = 未登录
  // ⚠️ `epNo` 必填：VIP 免费窗口按集号判定，不设默认值兜底
  episode: { id: number; isFree: boolean; epNo: number },
  unlockedEpisodeIds: Set<number>,             // ⚠️ 是 Set，不是数组
  // ⚠️ 第 4 参**必填**：剧级定价（会员折扣 + VIP 免费截止集数在这里）
  pricing: {
    episodePriceCoin: number;
    vipDiscount: number;
    vipFreeEpisodeCount: number;
  },
  now?: Date,
): boolean
```

`pricing` **必须和剧集一次查回来**（`assertPlayable` 用 Prisma `include`
把 `drama.episodePriceCoin` / `drama.vipDiscount` / `drama.vipFreeEpisodeCount`
带出来），高频接口上不要为了它再单独查一次 `drama`：

```ts
/** `assertPlayable` 的返回：集本身够用，但闸门还需要剧级定价 */
type PlayableEpisode = DramaEpisode & {
  drama: {
    episodePriceCoin: number;
    vipDiscount: number;
    vipFreeEpisodeCount: number;   // 0 = 关闭 VIP 免费窗口
  };
};
```

第三个参数**必须从 `episode_unlock` 表构建**——这一步以前文档里没写：

```ts
/** 查当前用户已解锁的集 id。未登录返回空 Set。 */
private async loadUnlockedIds(userId: number | null): Promise<Set<number>> {
  if (userId === null) return new Set();      // 未登录没有解锁记录
  const rows = await prisma.episodeUnlock.findMany({
    where: { userId },
    select: { episodeId: true },              // 只取 id，别把整行拉回来
  });
  return new Set(rows.map((r) => r.episodeId));
}
```

> ⚠️ **传数组会炸**：`canPlay` 内部调 `unlockedEpisodeIds.has(...)`，
> 数组没有 `has` → 运行时 `is not a function` → 500。
>
> ⚠️ **不要自己重写一套解锁判定**。"VIP 靠实时校验、金币解锁靠表"这个区分
> 全在 `canPlay` 里（见 5.2）；各写一份必然漂移，5.2 描述的那个 bug 会复活。

两个调用点的组装方式：

```ts
// ── GET /play/episodes/:id（凭证接口）──
const ep = await this.assertPlayable(episodeId);        // 状态不过 → 20801 / 20802
const unlockedIds = await this.loadUnlockedIds(user?.id ?? null);
// `ep` 自带 `epNo`/`isFree`/`id`；`ep.drama` 是三档定价上下文
const allowed = canPlay(user, ep, unlockedIds, ep.drama);   // user 可能为 null
// allowed === false 时**正常返回** canPlay:false + 付费墙（那是业务状态，不是错误）

// ── GET /play/playlist/:episodeId（播放列表接口）──
const ep = await this.assertPlayable(episodeId);
const unlockedIds = await this.loadUnlockedIds(user?.id ?? null);
if (!canPlay(user, ep, unlockedIds, ep.drama)) {
  // 它只能返回 m3u8，没有表达"付费墙"的余地 → 抛错。
  // 这条对应验收项「token 有效期内 VIP 到期 → 再次请求播放列表被拒」
  throw new BizException(EC.PLAY_NOT_AVAILABLE);
}
```

**播放列表接口的 `user` 从哪来**——它是 `@Public()`，没有 `@CurrentUser()`：

| 调用点 | user 来源 |
|---|---|
| `GET /play/episodes/:id` | `@OptionalAuth()`，守卫注入，可能为 `null` |
| `GET /play/playlist/:episodeId` | **从 query token 的 `uid` 回查** |

```ts
const user = payload.uid === 0
  ? null                                        // 约定值：0 = 未登录，见 5.3
  : await prisma.user.findUnique({ where: { id: payload.uid } });
```

> ⚠️ **`uid === 0` 要当成"未登录"，不要拿去查库。** 并且用 `findUnique`
> 而不是 `findUniqueOrThrow`：用户可能已被删除，那时该按未登录处理，不是 500。
>
> **回查而不是信任 token**，是为了让 VIP 到期 / 下架立即生效——token 有 2 小时
> 有效期，期间状态完全可能变化（这正是 5.3 规则 2 要重跑闸门的原因）。

除了付费判定，还要校验**剧集级 + 剧级**两层状态：

```ts
// ⚠️ 分两步查，否则 20802 永远抛不出来（`mediaStatus` 进了 where 就只剩 20801）
const ep = await prisma.dramaEpisode.findFirst({
  where: {
    id: episodeId,
    // ── 剧集级 ──
    shelfStatus: 'ONLINE',
    auditStatus: 'APPROVED',
    // ── 剧级（必须一起校验！）──
    drama: {
      shelfStatus: 'ONLINE',
      auditStatus: 'APPROVED',
    },
  },
});
if (!ep) throw new BizException(20801);          // 不存在 / 未上线 / 未过审

// 切片就绪单独判，这样客户端能区分「内容不可用」和「视频还没传好」
if (ep.mediaStatus !== 'READY' || !ep.videoUrl) {
  throw new BizException(20802);
}
```

**剧级校验不能省。** `b03-content` 下架时虽然会联动把剧集也置为 `OFFLINE`
（见 `b03-content` 5.10），但这里是**双保险**：

- 防止有人直接改库、或将来新增了下架路径却忘了联动剧集
- 下架是处置违规内容的**唯一手段**，一旦失效就是合规事故

漏掉 `mediaStatus` 则会导致 `videoUrl` 为 `null` 时签出一个
`null?sign=...` 的垃圾地址。

**同样的双层校验必须出现在**：

| 位置 | 说明 |
|---|---|
| `c07-trade` 5.5 解锁前置校验 | 否则用户能为已下架的剧付费 |
| `c06-interaction` 5.9 点赞 | 否则能给下架内容点赞 |
| `c06-interaction` 评论发布与列表 | 否则下架内容评论区仍可读写 |

### 5.5 进度上报要节流

客户端每 5 秒上报一次，1000 个在线用户 = 200 QPS 的纯写请求。

**服务端节流**：同一 `(userId, dramaId)` 的更新，若距上次 < 3 秒则**直接返回成功但不落库**。

```ts
// 进程内简单节流（单实例够用；多实例需换 Redis）
private lastWrite = new Map<string, number>();
const key = `${userId}:${dramaId}`;
const now = Date.now();
if (now - (this.lastWrite.get(key) ?? 0) < 3000) return;
this.lastWrite.set(key, now);
```

> 该 Map 需要定期清理，否则会内存泄漏（超过 10 万条时清理最旧的一半）——
> 用 5.7 末尾那个模块级的 `sweepOldestHalf()`，两处**共用同一份实现**。

### 5.6 观看历史是 upsert，每剧一条

`play_history` 有 `UNIQUE(userId, dramaId)`。用户看到第 5 集时，
**更新这一条**，而不是插入新行。这样「观看历史」列表天然是「每剧一条 + 最后观看位置」。

```ts
await prisma.playHistory.upsert({
  where: { userId_dramaId: { userId, dramaId } },
  update: { episodeId, progressMs, durationMs },
  create: { userId, dramaId, episodeId, progressMs, durationMs },
});
```

#### 接口规格

`GET /play/history` **用游标分页**（`s00` 8.2 明确要求）。`CursorQueryDto` /
`cursorResult` / `encodeCursor` / `decodeCursor` 已在
`common/dto/pagination.dto.ts` 实现，直接用，不要另写一套：

```jsonc
// GET /play/history?cursor=<opaque>&limit=20
// → { "code": 0, "data": {
//     "list": [                     // ← 字段名是 list，由 cursorResult() 产出
//       { "dramaId": 1, "dramaTitle": "逆袭人生",
//         "cover": "https://cdn.example.com/cover/1/a.jpg",   // ← 绝对 URL，同 c03
//         "episodeId": 3, "epNo": 3,
//         "progressMs": 42000, "durationMs": 88000,
//         "updatedAt": "2026-09-29T10:00:00.000Z" }
//     ],
//     "nextCursor": "eyJ...",    // ← 没有更多时为 null（不是省略，见 s00 8.1）
//     "hasMore": false } }
```

> ⚠️ **顶层字段是 `list` 不是 `items`。** 由 `cursorResult()` 产出
> （`common/dto/pagination.dto.ts`），全项目 C 端列表接口统一这个形状
> （`s00` 8.2、`00-OVERVIEW` 第五节）。自己手搓 `items` 会让前端
> `res.data.list` 全部 `undefined`，且与 `c03` / `c04` / `c06` 不一致。

`POST /play/history` 的入参边界——**这几条必须校验，否则历史页会展示错误的剧**：

| 校验 | 失败码 |
|---|---|
| `episodeId` 必须**属于** `dramaId` | `10001` |
| `progressMs >= 0` | `10001` |
| `durationMs > 0` | `10001` |
| `progressMs <= durationMs` | `10001` |

> ⚠️ **进度上报刻意不校验"当前是否可播"。**
> 5.8 明确「当前集可以看完 / 播放中途不打断」——用户正看着的时候剧被下架，
> 若上报接口返回 `20801`，客户端**每 5 秒一次**的上报会全部失败，进度直接丢失。
>
> 上报是**记录既成事实**，不是获取内容，不需要过闸门。
> 因此 `assertPlayable` 的调用点只有两个：`GET /play/episodes/:id`
> 与 `GET /play/playlist/:episodeId`（见 5.4）。

> ⚠️ **`episodeId` 与 `dramaId` 的匹配校验不能省。** `play_history` 的唯一键是
> `(userId, dramaId)`，`episodeId` 表示"看到哪一集"。不校验的话，客户端传一个
> 别的剧的 `episodeId` 就能写出「《A 剧》看到《B 剧》第 5 集」这种坏行——
> 历史页点进去会跳到一个不存在的位置。
>
> 校验写法：`prisma.dramaEpisode.findFirst({ where: { id: episodeId, dramaId } })`。

两个 `DELETE` 接口：`DELETE /play/history/:dramaId` 删当前用户在该剧的记录
（**不存在时也应返回成功，保持幂等**）；`DELETE /play/history` 清空当前用户
全部历史。两者都**只能操作 `userId = 当前用户` 的行**，`where` 里必须带
`userId`——只按 `dramaId` 删会删掉所有人的记录。

### 5.7 `playCount` 累加不要阻塞播放请求

播放凭证接口是**最高频**的接口，任何额外写入都会拖慢首帧。

```ts
// fire-and-forget，不 await，失败只记日志
void this.incrementPlayCount(episodeId).catch((e) => this.logger.warn(e));
```

累加用原子的 `increment`：

```ts
await prisma.$transaction([
  prisma.dramaEpisode.update({ where: { id }, data: { playCount: { increment: 1 } } }),
  prisma.drama.update({ where: { id: dramaId }, data: { playCount: { increment: 1 } } }),
]);
```

**去重**：同一用户反复看同一集不应反复计数。用**与 5.5 同一套**模式
（值存时间戳 + 超阈值清最旧一半）：

```ts
// ⚠️ 不要用裸 Set。理由见下方说明。
private countedAt = new Map<string, number>();   // `userId:episodeId` → 首次计数时间

private static readonly COUNT_TTL_MS = 3600_000;  // 1 小时
private static readonly SWEEP_THRESHOLD = 100_000;

private shouldCount(userId: number, episodeId: number): boolean {
  const key = `${userId}:${episodeId}`;
  const now = Date.now();
  const prev = this.countedAt.get(key);
  if (prev !== undefined && now - prev < C05PlayService.COUNT_TTL_MS) return false;

  this.countedAt.set(key, now);
  if (this.countedAt.size > C05PlayService.SWEEP_THRESHOLD) {
    sweepOldestHalf(this.countedAt);
  }
  return true;
}
```

```ts
/**
 * 清掉最旧的一半。
 *
 * ⚠️ 放在类**外面**（模块级函数）供 5.5 的 `lastWrite` 与上面的 `countedAt`
 * 共用 —— 同一份清理策略写两遍必然漂移。
 */
function sweepOldestHalf(map: Map<string, number>): void {
  const entries = [...map.entries()].sort((a, b) => a[1] - b[1]);  // 按时间升序
  for (const [k] of entries.slice(0, entries.length >> 1)) map.delete(k);
}
```

> ⚠️ **为什么不能用裸 `Set`**：早期草稿写的是"内存 `Set` 去重
> （`userId:episodeId`，TTL 1 小时）"——但 **`Set` 没有 TTL**，也没说谁来清。
>
> 而播放凭证接口是全项目**最高频**的接口，这个集合的写入量**远大于** 5.5 的
> `lastWrite` Map（那个同一用户同一剧只留一条，这个每个"用户×集"都留一条）。
> 进程内存会随 QPS 单调增长，长跑后 OOM。
>
> 两处的清理逻辑抽成一个共用的小工具更好——同一份需求写两遍必然漂移。
>
> **去重不追求精确**：进程重启后计数重新开始，可以接受——`playCount` 是
> 展示用的热度指标，不是计费依据。

### 5.8 会员到期 / 内容下架的**瞬间**语义（必须向客户端明确）

机制上已经自洽，但**文档要说清楚，否则客户端会自作主张**：

| 场景 | 行为 |
|---|---|
| 用户正在看第 50 集，中途会员到期 | **当前集可以看完**；**下一集**重新过闸门 |
| 用户正在看，超管把剧下架 | **当前集可以看完**；切集或刷新播放列表后被拦 |
| 用户正在看，创作者删了这一集 | 播放器因为切片 404 而中断 |

**⚠️ 要区分「切片 URL」和「播放列表 URL」这两种有效期：**

| | 有效期 | 是否重校验 |
|---|---|---|
| **切片 URL**（`seg_*.ts` 的签名） | 签发后 **2 小时内一直有效** | ❌ 不再校验 |
| **播放列表**（`/playlist/:id?token=`） | token 有效期 2 小时 | ✅ **每次请求都重跑闸门** |

所以「当前集可以看完」的准确含义是：**已经加载到播放器里的切片 URL 仍然有效**。
但如果播放器中途**重新拉取播放列表**（比如用户拖拽进度条触发重新加载），
就会被重校验拦下 —— 这时会员已到期，**拦是对的**。

**明确规则：闸门在「获取播放凭证」和「每次请求播放列表」时判定，不做播放中途打断。**

这是刻意的设计——中途掐断播放体验极差，且实现上要在客户端轮询状态。
**代价是「最多多看一集」**，可接受。

> **客户端不要缓存播放列表**：它带 `no-store`，且每次请求都可能被拒。

这是刻意的设计——中途掐断播放的体验极差，且实现上要在客户端轮询状态，
复杂且不可靠。**代价是「最多多看一集」**，可接受。

### 5.9 「看完了」的判定在客户端

`progressMs / durationMs > 0.9` 视为看完。服务端只存原始数据，不存布尔值——
将来调整阈值时不需要刷历史数据。

## 六、错误码（本模块占用 `20800-20899`）

| 码 | 含义 |
|---|---|
| `20801` | 剧集不存在或已下架 |
| `20802` | 视频文件尚未就绪 |
| `20803` | 观看历史不存在 |
| `20804` | 播放列表 token 无效或已过期 |
| `20805` | 密钥 token 无效或已过期（见 `s01-upload` 6.12） |
| `20806` | 该集未加密（`hlsKey IS NULL`），却被请求了密钥端点 |
| `20807` | 播放列表改写不完整：残留未替换的占位符，或密钥行根本没被改写（产物里是写死的绝对地址） |

> ⚠️ **`20804`–`20807` 的常量名与文案见 0.1** —— 要成对补进 `EC` 与
> `ERROR_MESSAGE`，否则客户端只会收到"操作失败"。
>
> **密钥长度异常不在这里**：它抛裸 `Error`（→ 500），因为那是服务端侧的数据
> 损坏，客户端无能为力。见 5.3.1 代码里的说明。
>
> ⚠️ **`20803` 目前没有使用点，建议删除。**
> 它声明的是"观看历史不存在"，但 5.6 里两个 `DELETE` 接口的设计是**幂等**的
> （记录不存在也返回成功），没有任何接口会抛它。
>
> 按与 `s01-upload` 删除 `10409` **同一个标准**（声明了却无触发点，
> 会让客户端以为存在这种情况），建议连同 `error-code.ts` 里对应的 `EC` 与
> `ERROR_MESSAGE` 条目一起删掉。若将来加"查询单条观看进度"的接口，
> 再按那时的需要重新定义。
>
> **付费拦截不走错误码**，走 `{ code: 0, data: { canPlay: false, paywall: {...} } }`。

## 七、验收标准

- [ ] 免费集（`isFree`）**未登录**也能拿到播放地址（`uid = 0` 参与签名）
- [ ] 非免费集未登录返回 `canPlay: false`，且**不返回 `playUrl`**
- [ ] VIP 用户拿到所有集的 `playUrl`，且 **`episode_unlock` 表零新增**（5.2 的断言，
      针对 `vipDiscount = 0` 的剧）
- [ ] **`vipDiscount = 0` 的剧：VIP 看完 10 集后 `episode_unlock` 零新增**
- [ ] **`vipDiscount = 9` 的剧：VIP 拿不到凭证（`canPlay: false`、`playUrl: null`），
      `paywall.priceCoin = 折后价`、`originalPriceCoin = 剧定价`、`vipPriceCoin = 折后价`、
      `vipDiscount = 9`、**`isVip = true`**（客户端据此**不**推「开通会员」——
      会员撞墙是正常状态，推开通只会把人带去「续费」页）
- [ ] VIP 到期后（改 `vipExpireAt` 模拟），之前靠会员看的集立即变回 `canPlay: false`
- [ ] **三档定价的 VIP 免费窗口**：`freeEpisodeCount=2, vipFreeEpisodeCount=4,
      episodePriceCoin=88, vipDiscount=10` 的剧 —— VIP 对 epNo 3/4 拿到 `playUrl`、
      对 epNo 5 得到 `canPlay:false` + 付费墙（`priceCoin = 88`）；非 VIP 对 epNo 3
      仍是付费墙
- [ ] **窗口内观看 `episode_unlock` 零新增**（VIP 免费窗口**只读不写**，5.2 的铁律）
- [ ] **`vipFreeEpisodeCount = 0` 的存量剧回归**：`vipDiscount = 10` 时 VIP 看非免费集
      仍被拦（0 = 关闭窗口，行为与加字段前逐字一致）
- [ ] 用金币解锁某集后，该集 `canPlay: true`（且此后一直为 `true`，与 VIP 无关）
- [ ] `playUrl` 指向**本服务的播放列表接口**，不是 CDN 地址
- [ ] **取 `playUrl` 返回的 m3u8 内容，其中每一行切片 URL 都带 `sign=` / `t=` 参数**
- [ ] 每一行切片 URL 指向**各自不同**的文件（早期草稿的 `signUrl('/')` 会让它们全部相同）

**加密相关（见 `s01-upload` 3.4 / 6.12）**：

- [ ] 加密的集：下发的 m3u8 里 `URI="..."` 已换成密钥端点地址，**不含 `{`**
- [ ] **把 COS 里的 m3u8 临时改成写死绝对地址的密钥行**（模拟旧版工具），
      请求播放列表应返回 `20807` 而**不是**静默下发那个地址
      —— 这条专测"替换没发生"，`{` 检查抓不住它
- [ ] 未加密的集：下发的 m3u8 里**没有** `EXT-X-KEY` 行
- [ ] `GET .../play/key/:episodeId` **不带 token** → `20805`
      （**HTTP 200，不是 403**——本项目「业务失败恒为 200」，框架级 403 会被
      过滤器压成 code `20102`，见 `s00` 5.2。验收脚本判 `code`，不判 HTTP 状态码）
- [ ] token 过期后返回 `20805`
- [ ] **播放列表与密钥端点都不带 `Authorization` 头也能正常工作**（证明标了
      `@Public()`）——漏标的话会返回 `20003`，且**永远走不到 token 校验**
- [ ] 对未加密的集请求密钥端点返回 `20806`
- [ ] 密钥端点返回**恰好 16 字节**裸密钥（`Content-Length: 16`，`application/octet-stream`）
- [ ] 用返回的 m3u8 + 密钥能**完整播放并拖拽进度**
- [ ] 把播放列表里的密钥 URL 转给另一个用户：**对方的 token 无效**（密钥端点按用户鉴权）
- [ ] 加密的集：`drama_episode.hlsKey` 非空，且取到的密钥**与上传时提交的一致**
- [ ] 未加密的集：`hlsKey` 为空（不是"空 buffer"、不是全零 16 字节）
- [ ] **密钥端点响应体是 16 字节裸二进制**：`curl -s .../key/88?token=... | xxd`
      首字节不是 `{`。**若看到 `{"0":18,...}` 说明 `Buffer.from()` 漏了**
      （Prisma 的 Bytes 是 `Uint8Array`，Express 会把它当对象 JSON 序列化）
- [ ] **下架联动**：会话中途把该集下架 → 播放列表与**密钥端点都**返回 `20801`
      （2 小时的 token 仍在有效期内，所以这条只能靠端点自己重校验，
      见 5.3.1 的 `assertPlayable`）
- [ ] 剧集被删除后携旧 token 请求密钥端点 → `20801`，**不是 500**
- [ ] **m3u8 里的切片 URL 改为不带签名的裸 CDN 地址后请求，CDN 返回 403**
- [ ] 把播放列表 token 的有效期改成过期后重放 → `20804`
      （**不是 `20801`**：凭证无效属鉴权问题，内容不可播才是 20801）
- [ ] 播放列表 token 有效期内，用户 VIP 到期 → 再次请求播放列表被拒
      （**不能只验签名**，见 5.3 规则 2 与 5.4 的失败码表）
- [ ] 播放列表响应头为 `Cache-Control: no-store`
- [ ] `mediaStatus` 非 `READY` 的集返回 `20802`
- [ ] **剧被下架后（剧级 `shelfStatus=OFFLINE`），即使剧集行仍为 `ONLINE`，播放接口也返回 `20801`**（5.4 的双保险）
- [ ] 连续上报进度 10 次（间隔 < 3 秒），`play_history` 的 `updatedAt` 只变 1–2 次
- [ ] 看第 1 集后看第 5 集，`play_history` 中该剧**仍只有 1 条记录**，`episodeId` 为 5
- [ ] 播放凭证接口 P99 < 200ms（`playCount` 累加不阻塞）
- [ ] 播放列表接口的响应体 < 10KB，耗时 < 100ms（未命中 COS 缓存时允许稍慢）

## 八、待确认

1. **是否允许「试看前 30 秒」？** 需要客户端在 30 秒处暂停并弹付费墙，
   服务端要额外下发 `previewSeconds` 字段。MVP 建议不做，直接用整集免费
2. **`play_history` 是否要限制条数？**（如只保留最近 100 条）MVP 不限制
