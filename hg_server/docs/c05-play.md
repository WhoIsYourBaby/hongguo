# c05 · PlayModule（toC 播放 + 付费闸门）

> 前缀 `/api/user/play` · 目录 `src/modules/user/play/`
> **全项目最核心的模块** —— 收银台就在这里

## 一、职责边界

**做**：播放凭证下发（含付费闸门判定）、播放地址签名、观看进度上报、观看历史。

**不做**：
- ❌ 解锁扣费（属于 `c07-trade`，本模块只**判定**，不**扣费**）
- ❌ 剧集元信息（属于 `c03-content`）
- ❌ 切片上传与完整性校验（属于 `s01-upload`）

## 二、接口清单

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/user/play/episodes/:id` | **可选登录** | **获取播放凭证**（付费闸门） |
| GET | `/api/user/play/playlist/:episodeId` | **Token 校验**（非 JWT） | 下发改写后的 m3u8（见 5.3） |
| GET | `/api/user/play/key/:episodeId` | **Token 校验**（非 JWT） | 下发 16 字节 AES-128 密钥（见 5.3.1） |
| POST | `/api/user/play/history` | 需登录 | 上报观看进度 |
| GET | `/api/user/play/history` | 需登录 | 观看历史 |
| DELETE | `/api/user/play/history/:dramaId` | 需登录 | 删除单条 |
| DELETE | `/api/user/play/history` | 需登录 | 清空 |

> ⚠️ **播放凭证接口是「可选登录」不是「需登录」**：未登录用户也要能看免费集
> （这是转化漏斗的第一环）。判定函数专门处理 `user === null` 的分支。
> 未登录时 `uid` 记为 `0` 参与签名。
>
> **进度上报和观看历史仍然需要登录**（未登录没有历史可存）。

### 请求 / 响应

```jsonc
// GET /play/episodes/3
// ✅ 允许播放
// → { "code": 0, "data": {
//     "episodeId": 3, "epNo": 3, "durationMs": 88000,
//     "playUrl": "https://api.example.com/api/user/play/playlist/3?token=eyJhbGci...",
//     "expiresAt": "2026-09-28T18:00:00.000Z",
//     "canPlay": true,
//     "nextEpisodeId": 4 } }

// 🔒 需要付费
// → { "code": 0, "data": {
//     "episodeId": 3, "epNo": 3, "durationMs": 88000,
//     "playUrl": null,
//     "canPlay": false,
//     "paywall": {
//       "dramaId": 1, "dramaTitle": "逆袭人生",
//       "priceCoin": 8, "coinBalance": 600,          // 余额不足时前端引导充值
//       "vipPlan": { "id": 1, "name": "会员月卡", "days": 30, "priceCents": 10000 } } } }

// POST /play/history
{ "dramaId": 1, "episodeId": 3, "progressMs": 42000, "durationMs": 88000 }
```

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
| `drama_episode` | 只读（`videoUrl` / `isFree` / `durationMs` / `mediaStatus` / **`mediaEncrypted`**） |
| `drama` | 只读（`episodePriceCoin` / `freeEpisodeCount` / `shelfStatus` / `auditStatus`） |
| `episode_unlock` | **只读**（判定）；**不写**（见 5.2） |
| `user` | 只读（`vipExpireAt`） |
| `coin_account` | 只读（付费墙展示余额） |
| **`vip_plan`** | **只读**（付费墙展示会员套餐入口，`status = ENABLED` 的第一条） |
| `play_history` | upsert / 查 / 删 |
| `drama_episode.playCount` / `drama.playCount` | 异步累加 |

> `vip_plan` 只读用于**展示**付费墙上的会员入口。真正的下单在 `c07-trade`，
> 两者都直接查表，不互相注入 Service（同 `c02-account` 4 的约束）。

## 四、依赖

- `c01-auth`（`UserAuthGuard`）
- `common/access/can-play.ts`（**与 `c03-content` 共用的纯函数**）
- `c07-trade` **反向依赖本模块**（解锁后调本模块的判定），单向，无循环

---

## 五、关键实现要点

### 5.1 付费闸门判定（全项目最关键的一段代码）

```
canPlay(user, episode, unlockedIds):
  ├─ episode.isFree                  → 放行
  ├─ user.vipExpireAt > now          → 放行
  ├─ unlockedIds.has(episode.id)     → 放行
  └─ 否则                            → 付费墙
```

**必须复用 `c03-content` 的同一个纯函数**，绝不能各写一份。
两份实现必然会漂移，导致「详情页显示已解锁、点进去播不了」。

判定顺序**不能调换**：`isFree` 优先于 VIP，VIP 优先于金币解锁。
虽然结果一样，但顺序固定后便于日后加调试日志。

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

**正确做法**：VIP 判定**只读不写**，每次实时比对 `vipExpireAt`。

```ts
// ✅
const allowed = isFree || isVip(user) || unlockedIds.has(episode.id);
//                        ↑ 纯内存判断，不落任何库
```

`episode_unlock` 表**只记录金币解锁**（`unlockType` 枚举里保留 `VIP` 是为了
历史兼容，MVP 不应产生此类记录）。

> **验收时必须断言**：VIP 用户看 10 集后，`episode_unlock` 表新增记录数为 **0**。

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

```ts
async rewritePlaylist(episodeId: number, uid: number): Promise<string> {
  const ep = await prisma.dramaEpisode.findUniqueOrThrow({ where: { id: episodeId } });
  const raw = await cos.getObject(ep.videoUrl!);        // 读 COS 里的原始 m3u8
  const dir = path.dirname(ep.videoUrl!);               // "hls/12/88/1790000000000"

  const out = raw
    .split('\n')
    .map((line) => {
      const l = line.trim();

      // ⚠️ 加密产物的密钥行必须先处理，且**不能**落进下面"标签原样保留"那一支。
      // 见 s01-upload 6.12：工具写的是占位符 URI="{KEY_URI}"，
      // 不替换的话播放器会拿到字面量并立刻失败。
      if (ep.mediaEncrypted && l.startsWith('#EXT-X-KEY')) {
        const keyToken = signKeyToken(episodeId, uid);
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

**只有 `mediaEncrypted = true` 的集才用得到**；未加密的集其 m3u8 里没有
`EXT-X-KEY` 行，端点被请求时返回 `20806`。

```
GET /api/user/play/key/:episodeId?token=<短时效 JWT>
```

| 项 | 规定 |
|---|---|
| 鉴权 | **Token 校验，非 JWT**（播放器请求不带 `Authorization` 头，同 5.3） |
| token 载荷 | `{ eid, uid }`，与播放列表 token 同构 |
| token 密钥 | 复用 `PLAYLIST_SECRET`（同 5.3），**不另立一套** |
| token TTL | **2 小时**，与播放列表 token 及 CDN 签名一致 |
| 失败 | token 无效/过期 → `20805`；未加密的集 → `20806` |
| 响应 | **16 字节裸密钥**，`Content-Type: application/octet-stream`，`Content-Length: 16` |
| 缓存 | `Cache-Control: no-store`（按用户签发的凭证不能缓存） |

```ts
async getKey(episodeId: number, token: string): Promise<Buffer> {
  const payload = jwt.verify(token, PLAYLIST_SECRET) as { eid: number; uid: number };
  if (payload.eid !== episodeId) throw new BizException(20805);

  const ep = await prisma.dramaEpisode.findUniqueOrThrow({ where: { id: episodeId } });
  if (!ep.mediaEncrypted) throw new BizException(20806);

  // 路径由 videoUrl 推导 —— 前提是写密钥时用了**同一个 {stamp}**
  // （见 s01-upload 6.12 的不变量）
  const stamp = path.basename(path.dirname(ep.videoUrl!));   // "hls/12/88/<stamp>/index.m3u8"
  const keyPath = `keys/${ep.dramaId}/${episodeId}/${stamp}.key`;

  const buf = await cos.getObject(keyPath);                   // 用服务端密钥读
  if (buf.length !== 16) {
    // 长度不对说明导入时就已经坏了，早失败比让播放器解密出乱码好
    throw new BizException(20806, `密钥长度异常: ${buf.length}`);
  }
  return buf;
}
```

> ⚠️ **`KEY_ENDPOINT` 是环境变量**，指向本服务的公网地址（如
> `https://api.example.com/api/user/play/key`），拼上 `/{episodeId}?token=` 才是完整 URI。
> 它**不在** 6.9 的 COS/CDN 配置表里——那是 CDN 的事，这是本服务的事。
> 本地开发时指向 `http://localhost:3000/api/user/play/key`。

> **为什么密钥不走 CDN 签名 URL**：CDN 签名（TypeD）无法绑定用户
> （见上方 TypeD 的说明），而密钥端点能。切片走 CDN 签名、密钥走按用户
> token，是两层独立防护；密钥若也走 CDN 签名，两层就塌成一层。
> 详见 `s01-upload` 3.4.1。

#### 签名函数（腾讯云 CDN TypeD）

官方公式是 `md5(pkey + uri + timestamp)`，**URL 只带 `sign` 和 `t` 两个参数**：

```ts
function signUrl(key: string, ttlSeconds = 7200): string {
  const t = Math.floor(Date.now() / 1000) + ttlSeconds;
  const uri = `/${key}`;                              // 以 / 开头，不含域名
  const sign = md5(`${CDN_AUTH_KEY}${uri}${t}`);      // ← 三部分直接拼接，无分隔符
  return `${CDN_BASE}${uri}?sign=${sign}&t=${t}`;
}
```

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
const token = jwt.sign({ eid: episodeId, uid }, PLAYLIST_SECRET, { expiresIn: '2h' });
```

- **有效期 2 小时**，与 CDN 签名一致
- 未登录用户 `uid = 0`

##### ⚠️ 两条硬规则（漏掉任一条都是越权漏洞）

**规则 1：`token.eid` 必须与路径参数 `:episodeId` 相等**

```ts
const payload = jwt.verify(token, PLAYLIST_SECRET) as PlaylistPayload;
if (payload.eid !== episodeId) throw new BizException(20801);   // ← 必须显式比对
```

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

> 该 Map 需要定期清理，否则会内存泄漏（超过 10 万条时清理最旧的一半）。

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

**去重**：同一用户反复看同一集不应反复计数。MVP 可用内存 `Set` 去重
（`userId:episodeId`，TTL 1 小时）；不追求精确。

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
| `20806` | 该集未加密，却请求了密钥端点（或密钥长度异常） |
| `20807` | 播放列表改写不完整：残留未替换的占位符，或密钥行根本没被改写（产物里是写死的绝对地址） |

> **付费拦截不走错误码**，走 `{ code: 0, data: { canPlay: false, paywall: {...} } }`。

## 七、验收标准

- [ ] 免费集（`isFree`）**未登录**也能拿到播放地址（`uid = 0` 参与签名）
- [ ] 非免费集未登录返回 `canPlay: false`，且**不返回 `playUrl`**
- [ ] VIP 用户拿到所有集的 `playUrl`，且 **`episode_unlock` 表零新增**（5.2 的断言）
- [ ] VIP 到期后（改 `vipExpireAt` 模拟），之前靠会员看的集立即变回 `canPlay: false`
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
- [ ] `GET .../play/key/:episodeId` **不带 token 返回 403**
- [ ] token 过期后返回 `20805`
- [ ] 对未加密的集请求密钥端点返回 `20806`
- [ ] 密钥端点返回**恰好 16 字节**裸密钥（`Content-Length: 16`，`application/octet-stream`）
- [ ] 用返回的 m3u8 + 密钥能**完整播放并拖拽进度**
- [ ] 把播放列表里的密钥 URL 转给另一个用户：**对方的 token 无效**（密钥端点按用户鉴权）
- [ ] 重传后，**旧版本仍在播放的会话仍能取到旧密钥**（版本化密钥，见 `s01-upload` 6.12）
- [ ] **m3u8 里的切片 URL 改为不带签名的裸 CDN 地址后请求，CDN 返回 403**
- [ ] 把播放列表 token 的有效期改成过期后重放，接口拒绝
- [ ] 播放列表 token 有效期内，用户 VIP 到期 → 再次请求播放列表被拒（**不能只验签名**）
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
