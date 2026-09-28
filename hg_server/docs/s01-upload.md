# s01 · UploadModule（共享 · 切片上传 + COS 直传）

> 目录 `src/modules/shared/upload/` · **C 端与 B 端共用**
> 存储：**腾讯云对象存储（COS）**
> **服务端不做转码** —— 切片由创作者用离线工具生成

## 一、职责边界

**做**：签发 COS 临时凭证、按「集」接收整目录切片、校验切片完整性、解析 m3u8。

**不做**：
- ❌ **不做转码**（由独立的离线工具完成，见第三节）
- ❌ 不中转文件二进制（客户端直传 COS，见 5.1）
- ❌ 不管理剧集业务字段（属于 `b03-content`）

## 二、整体架构

```
创作者本地
  ├─ MP4 原片
  └─ 离线切片工具（独立开发）
        └─→ 生成 {集目录}/ index.m3u8 + seg_0000.ts + seg_0001.ts + ...
                    │
                    │  ① 后台点「新增剧集」→ 拿到 episodeId
                    │  ② init 拿 COS 临时凭证
                    ▼
        浏览器选中【整个集目录】→ 并发直传 COS
                    │
                    │  ③ complete 触发服务端校验
                    ▼
        服务端 ListObjects → 校验 m3u8 + 切片齐全 → 解析时长
                    │
                    ▼
        drama_episode.mediaStatus = READY  →  可提交审核
```

**关键变化**：服务端从「转码执行者」变成「凭证签发者 + 质检员」。

## 三、⚠️ 离线切片工具的输出契约

工具由**另一条线独立开发**。它的输出必须满足以下约定，
否则上传后会播不了。这份契约要同步给工具开发者。

### 3.1 目录结构

```
{任意集目录名}/
  index.m3u8          ← 播放列表，文件名必须是 index.m3u8
  seg_0000.ts         ← 切片，命名不限但必须是 .ts
  seg_0001.ts
  ...
```

### 3.2 m3u8 内容要求

```m3u8
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:7
#EXT-X-PLAYLIST-TYPE:VOD          ← 必须是 VOD，不能是 EVENT
#EXTINF:6.000,
seg_0000.ts                        ← 必须是【相对路径】，只有文件名
#EXTINF:6.000,
seg_0001.ts
#EXT-X-ENDLIST                     ← 必须有结束标记
```

**必须遵守的三条**：

| 要求 | 原因 |
|---|---|
| 切片路径是**纯文件名**（`seg_0000.ts`） | 带目录（`out/seg_0000.ts`）或绝对路径（`/Users/x/...`）上传后全部 404 |
| `#EXT-X-PLAYLIST-TYPE:VOD` | EVENT 类型会导致播放器认为还在直播，进度条不可拖拽 |
| 结尾有 `#EXT-X-ENDLIST` | 缺失会让播放器一直等待新切片 |

**服务端会校验这三条**，不满足直接拒绝上传（`10410`–`10412`）。

### 3.3 编码参数建议

| 项 | 建议值 |
|---|---|
| 分辨率 | 720×1280（竖屏 9:16） |
| 编码 | H.264 High/Main profile |
| 像素格式 | **yuv420p**（否则部分安卓机黑屏） |
| 码率 | 1.2–2 Mbps |
| 音频 | AAC-LC，128 kbps，双声道 |
| 切片时长 | 6 秒 |
| 关键帧间隔 | 与切片时长一致（GOP = 6s） |

> 工具的参考命令：
> `ffmpeg -i in.mp4 -c:v libx264 -preset veryfast -crf 23 -profile:v main -pix_fmt yuv420p -vf "scale='if(gt(iw,720),720,iw)':-2" -c:a aac -b:a 128k -ac 2 -f hls -hls_time 6 -hls_playlist_type vod -hls_flags independent_segments -hls_segment_filename "out/seg_%04d.ts" out/index.m3u8`

## 四、接口清单

| 方法 | 路径 | 端 | 鉴权 | 说明 |
|---|---|---|---|---|
| POST | `/api/admin/upload/episode/init` | toB | **SUPER_ADMIN / CREATOR** | **对已存在的剧集**签发 COS 凭证 |
| POST | `/api/admin/upload/episode/complete` | toB | **SUPER_ADMIN / CREATOR** | 校验切片完整性 |
| GET | `/api/admin/upload/episode/:id/status` | toB | **SUPER_ADMIN / CREATOR** | 查询该集媒体状态 |
| POST | `/api/admin/upload/sts` | toB | **SUPER_ADMIN / CREATOR** | 通用凭证（封面图等） |
| POST | `/api/user/upload/sts` | toC | 需登录 | 通用凭证（反馈图） |

> ⚠️ **本模块不接受 `ADMIN` 角色**（同 `b03-content` 的职责分离 ——
> ADMIN 有审核权，不能再有内容上传权）。

> **本期不做头像上传**，`user_avatar` 场景暂不实现。

```jsonc
// ① POST /admin/upload/episode/init
//    ⚠️ episodeId 由 b03-content 的「新增集」接口先创建，本接口不建记录
{ "episodeId": 88 }
// → { "code": 0, "data": {
//     "episodeId": 88,
//     "prefix": "hls/12/88/1790000000000/",      // ← 带时间戳，见 6.7
//     "uploadToken": "eyJhbGciOi...",             // ← complete 时回传，见 6.4.1
//     "region": "ap-guangzhou",
//     "bucket": "hongguo-media-1300000000",
//     "credentials": {
//       "tmpSecretId": "...", "tmpSecretKey": "...", "sessionToken": "...",
//       "expiredTime": 1790000000        // 30 分钟
//     } } }

// ② 客户端用 cos-js-sdk-v5 并发上传整个目录到 prefix

// ③ POST /admin/upload/episode/complete
{ "uploadToken": "eyJhbGciOi..." }              // ← 回传 init 给的 token
// ✅ 校验通过
// → { "code": 0, "data": {
//     "mediaStatus": "READY", "segmentCount": 18,
//     "durationMs": 108000, "videoSize": 15728640 } }
// ❌ 校验失败（HTTP 200，业务码非 0）
// → { "code": 10406, "message": "缺少 3 个切片文件", "data": {
//     "mediaStatus": "INVALID",
//     "missing": ["seg_0016.ts", "seg_0017.ts", "seg_0018.ts"] } }
```

### `scene` 取值（通用 `/sts` 接口）

| scene | 允许的角色 | 大小上限 | 扩展名 | 写入前缀 |
|---|---|---|---|---|
| `episode_video` | **SUPER_ADMIN / CREATOR** | — | m3u8, ts | 由 `episode/init` 分配，不走此接口 |
| `drama_cover` | **SUPER_ADMIN / CREATOR** | 5 MB | jpg, png, webp | `cover/{adminId}/` |
| `feedback_image` | 任意登录用户 | 5 MB | jpg, png, webp | `feedback/{userId}/` |

> ⚠️ **不含 `ADMIN`**（同本模块顶部说明与总览权限矩阵）——
> ADMIN 有审核权，不能再有内容上传权。

用户头像（`user_avatar`）**本期不实现**，见 `c02-account` 5.1。

## 五、涉及数据表

| 表 | 操作 |
|---|---|
| `drama_episode` | **只读**（校验归属与状态）、改（`videoUrl` / `mediaStatus` / `durationMs` / `videoSize` / `segmentCount`） |
| `drama` | 改（`cover`）、只读（校验归属与状态） |

> ⚠️ **本模块不创建任何剧集记录** —— 那是 `b03-content` 的
> `POST /dramas/:id/episodes` 的职责（见 6.11）。本模块**只对已存在的剧集签发凭证**。
>
> 也**不新增表**。上传状态由 `init` 签发的 `uploadToken` 承载（见 6.4.1），
> 校验时通过 COS 的 `ListObjects` 获取实际文件列表，服务端不保存上传进度。

---

## 六、关键实现要点

### 6.1 客户端直传 COS，服务端不碰文件

一集 20 个切片、总计 20–40 MB；一部 100 集的剧约 2–4 GB。
**任何情况下都不要让文件流经 NestJS。**

```ts
// ❌ 绝对不要
@Post('upload')
@UseInterceptors(FileInterceptor('video'))
async upload(@UploadedFile() file: Express.Multer.File) { ... }
```

正确：服务端只签发**限定前缀**的临时凭证，客户端直传 COS。

### 6.2 ⚠️ 临时凭证必须限定到「单个剧集目录」

```ts
const policy = {
  version: '2.0',
  statement: [{
    effect: 'allow',
    action: [
      'cos:PutObject',
      // ⚠️ 分片上传必需 —— cos-js-sdk-v5 对超过 SliceSize（约 8MB）的文件
      // 会自动走分片上传，缺这三个会报权限错误，且错误信息很难定位
      'cos:InitiateMultipartUpload',
      'cos:UploadPart',
      'cos:CompleteMultipartUpload',
    ],
    resource: [
      `qcs::cos:${region}:uid/${appId}:${bucket}/hls/${dramaId}/${episodeId}/*`,
    ],
  }],
};
```

**注意 `action` 里没有 `GetObject`** —— 校验需要的 m3u8 内容由**服务端用
自己的密钥**读取（见 6.4）。客户端不需要读权限，给了反而是横向读取他人切片的风险。

**必须做到**：

- 前缀**绑定到具体的 `{dramaId}/{episodeId}`**，创作者 A 拿不到创作者 B 的目录
- **不给 `DeleteObject`** —— 删除要走服务端接口，避免客户端误删已上线内容
- **不给 `ListBucket`** —— 列目录由服务端做（用服务端密钥），客户端不需要
- 有效期 **30 分钟** —— 一集切片总量不大，足够传完

> ⚠️ `PutObject` 无法限制「只能传 .ts/.m3u8」，客户端理论上能传任意扩展名到该目录。
> 服务端在 `complete` 校验时会过滤非 `.ts` / `.m3u8` 文件，所以影响可控。

### 6.3 `init` 必须校验**归属 + 剧状态**（两道）

#### 第一道：归属

**必须校验当前创作者有权操作该剧集**（同 `b03-content` 5.3 的 `scopeWhere`）。
否则创作者 A 可以往创作者 B 的剧目录里传切片。

```ts
const ep = await prisma.dramaEpisode.findFirst({
  where: {
    id: episodeId,
    drama: admin.role === AdminRole.CREATOR ? { creatorId: admin.id } : {},
  },
  include: { drama: true },
});
if (!ep) throw new BizException(10408);
```

#### 第二道：状态校验 ⚠️ 判据是 `auditStatus`，**不是 `shelfStatus`**

**这是本模块最容易写错、后果最严重的地方。**

一开始的设计用「集的 `shelfStatus` 是否为 `ONLINE`」来判断该集有没有上线过。
**这是错的** —— `shelfStatus = OFFLINE` 有两种来源，语义完全不同：

| 来源 | 该集 `auditStatus` | 能否重传 |
|---|---|---|
| 从未过审的增量集 | `DRAFT` / `REJECTED` | ✅ 可以 |
| **曾过审、因整剧下架被联动置 OFFLINE 的集** | **`APPROVED`** | ❌ **绝对不行** |

漏掉这个区别会产生**绕过审核的完整攻击路径**：

```
① 剧正常在线，某集已过审（auditStatus=APPROVED, shelfStatus=ONLINE）
② 超管下架该剧 → b03 5.10 把所有在线集批量置 OFFLINE
                 但 auditStatus 仍是 APPROVED
③ 创作者对那一集调 init 重传 → 若只判 shelfStatus，判定为「未上线」→ 放行
④ complete 置 READY，auditStatus 仍是 APPROVED
⑤ 超管重新上架 → b03 5.10 恢复所有 APPROVED 的集
⑥ 未经审核的新视频直接上线
```

**正确判据**：只有 `auditStatus ∈ {DRAFT, REJECTED}`（从未过审）的集才允许传片。

```ts
const drama = ep.drama;

// 1) 剧在待审核 → 全字段锁，不允许加集也不允许传片
if (drama.auditStatus === 'PENDING') throw new BizException(10415);

// 2) ⚠️ 该集已过审或正在审核 → 不允许传片
//    注意这里只看 auditStatus，不看 shelfStatus
if (ep.auditStatus === 'APPROVED' || ep.auditStatus === 'PENDING') {
  throw new BizException(10415);
}
```

**允许传片的组合**：

| 剧 `auditStatus` | 集 `auditStatus` | 集 `shelfStatus` | 允许 | 场景 |
|---|---|---|---|---|
| `DRAFT` / `REJECTED` | `DRAFT` / `REJECTED` | `OFFLINE` | ✅ | 首次传片 |
| `PENDING` | 任意 | 任意 | ❌ `10415` | 剧在审核，全锁 |
| `APPROVED` | `DRAFT` / `REJECTED` | `OFFLINE` | ✅ | 新增集传片 / 被驳回的集重传 |
| `APPROVED` | `PENDING` | `OFFLINE` | ❌ `10415` | 集在审核，先撤回 |
| 任意 | **`APPROVED`** | 任意（**含 `OFFLINE`**） | ❌ `10415` | **已过审的集 = 已播出内容** |

**最后一行是这条规则的核心**：`auditStatus = APPROVED` 意味着这一集的内容
已经被审核并播出过。要改它只能走 `b03-content` 的
**下架 → 撤回 → 编辑 → 重审 → 重新上架**，不能靠重传绕过。

> **`init` 不创建剧集记录** —— 那是 `b03-content` 的 `POST /dramas/:id/episodes`
> 的职责（见 6.11）。两个入口都建行会撞 `UNIQUE(dramaId, epNo)`。

### 6.4 `complete` 的校验清单（本模块的核心价值）

服务端 `ListObjects` 拿到该前缀下的**全部**文件，逐项校验：

| # | 校验项 | 失败码 |
|---|---|---|
| **0** | **该剧集属于当前创作者**（`complete` 也必须校验，不能只在 `init` 校验） | `10408` |
| 1 | `index.m3u8` 存在 | `10405` |
| 2 | 至少 1 个 `.ts` 文件 | `10406` |
| 3 | m3u8 内容可解析（有 `#EXTM3U`） | `10407` |
| 4 | m3u8 里引用的**每个** ts 都已上传 | `10406`（返回 `missing` 列表） |
| 5 | 切片路径是**纯文件名**（不含 `/`） | `10410` |
| 6 | 有 `#EXT-X-PLAYLIST-TYPE:VOD` | `10411` |
| 7 | 有 `#EXT-X-ENDLIST` | `10412` |
| 8 | 至少 1 个 `#EXTINF`（能算出非零时长） | `10413` |

**校验 0 和校验 4 是最容易漏的**：

- **漏掉 0**：创作者 A 拿 B 的 `episodeId` 调 `complete`，可以读 B 的切片数/时长，
  甚至把 B 的剧集置为 `READY` 或 `INVALID` —— 横向越权
- **漏掉 4**：客户端并发上传时某个切片失败是常事。不校验的话会出现
  「审核通过但播到第 16 分钟就卡住」

返回 `missing` 列表让客户端**只补传缺的那几个**，不用整个目录重传。

#### 6.4.1 `complete` 怎么知道该校验哪个前缀 —— `uploadToken`

`init` 每次生成**带时间戳的新前缀**（见 6.7），而本模块**不新增表、不记录上传状态**。
那 `complete` 收到 `{ episodeId }` 时，服务端怎么知道该 List 哪个目录？

**解法：`init` 签发一个短时效的 `uploadToken`，客户端在 `complete` 时回传。**

```ts
// init 里签发（复用 B 端 JWT 密钥，payload 形状区分开）
const uploadToken = jwt.sign(
  { typ: 'upload', eid: episodeId, prefix, uid: admin.id },
  process.env.JWT_SECRET_B,
  { expiresIn: '2h' },        // 比 STS 凭证（30 分钟）长，留出上传时间
);

// complete 里校验并取出 prefix
const payload = jwt.verify(uploadToken, process.env.JWT_SECRET_B) as UploadPayload;
if (payload.typ !== 'upload') throw new BizException(10404);
const prefix = payload.prefix;      // ← 服务端说了算，不信客户端传的路径
```

**为什么不让客户端直接传 `prefix` 字符串：**

那等于让客户端指定「去校验哪个目录」。虽然最坏结果只是校验一个空目录
（返回 `10406`），但配合 `ListObjects` 就变成了**任意前缀探测**——
客户端可以用它枚举桶里有哪些目录。

**用签名 token 则前缀由服务端在 `init` 时定死**，客户端只能回传不能构造。
且 token 里带了 `uid`，`complete` 可以顺带校验「是不是同一个人发起的上传」。

**为什么不用「服务端记住状态」：**

那需要新增一张 `upload_session` 表（或给 `drama_episode` 加字段），
还要处理会话过期清理。签名 token 是**无状态**的，零 schema 变更、
零清理成本，且天然带时效。

### 6.5 时长从 m3u8 解析，不需要 ffprobe

```ts
function parseM3u8(content: string) {
  const lines = content.split('\n').map((l) => l.trim());
  let durationMs = 0;
  const segments: string[] = [];

  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const sec = parseFloat(line.slice('#EXTINF:'.length).split(',')[0]);
      if (!Number.isNaN(sec)) durationMs += Math.round(sec * 1000);
    } else if (line && !line.startsWith('#')) {
      segments.push(line);
    }
  }

  return {
    durationMs,
    segments,
    isVod: lines.some((l) => l.startsWith('#EXT-X-PLAYLIST-TYPE:VOD')),
    hasEndList: lines.includes('#EXT-X-ENDLIST'),
    hasAbsolutePath: segments.some((s) => s.includes('/')),
  };
}
```

**服务端不再需要 ffmpeg/ffprobe** —— 工具已把时长信息编码在 m3u8 里。

### 6.6 `videoUrl` 存相对路径，下发时再拼 CDN

```ts
// 数据库存（含时间戳版本段，见 6.7）
videoUrl = "hls/12/88/1790000000000/index.m3u8"

// c05-play 改写播放列表时，以它为基准拼出每个切片的绝对地址
`${CDN_BASE}/hls/12/88/1790000000000/seg_0000.ts?sign=...&t=...`
```

> ⚠️ **客户端永远拿不到上面这个 CDN 地址。** `c05-play` 返回的是
> **本服务的播放列表代理接口**，客户端请求它、拿到改写后的 m3u8。
> COS 里这份相对路径的 m3u8 **只被服务端读取**（见 `c05-play` 5.3）。

好处：换 CDN 域名 / 迁存储时**只改环境变量**，不用刷全表。

### 6.7 重传必须**换前缀**，不能覆盖同名文件 ⚠️

允许重传的场景（见 6.3 的组合表）：**未上线的集**（`shelfStatus = OFFLINE`）。

#### 为什么不能覆盖同名文件

`seg_*.ts` 配了**一年 `immutable` 长缓存**（见 6.9）。一旦某个切片被
CDN 边缘节点缓存过（比如审核预览时拉过一次），**覆盖同名文件后边缘节点仍返回旧内容**。
而 `index.m3u8` 是不缓存的 —— 结果就是**新旧切片混播**，
用户看到的内容前后不一致，且极难排查（清 CDN 缓存才恢复，但没人知道要清）。

#### 正确做法：版本化前缀

```
hls/{dramaId}/{episodeId}/v1/index.m3u8
hls/{dramaId}/{episodeId}/v2/index.m3u8      ← 重传时 +1
```

`init` 时返回**带时间戳**的 `prefix`：

```ts
const stamp = Date.now();
const prefix = `hls/${dramaId}/${episodeId}/${stamp}/`;
```

`complete` 成功后才把 `drama_episode.videoUrl` 指向这一版：

```ts
videoUrl = `${prefix}index.m3u8`
```

**用时间戳而不是版本号** —— 版本号需要在 `drama_episode` 上加
`media_version` 字段（一次迁移），而时间戳**零 schema 变更**就能达到
「每次重传路径都不同」的效果，这正是我们要的全部。

> 将来若需要「从路径看出是第几版」（排查问题、统计重传率），
> 再加 `media_version` 字段不迟。

**旧版本目录不立即删**（可能有正在播放的会话引用它），由定时任务
在 7 天后清理。

**已上线的集不允许重传**（见 `b03-content` 5.1 硬规则 4）。

### 6.8 上传并发数要限制

一集 20 个切片，浏览器对同域并发通常限制 6 个。`cos-js-sdk-v5` 支持
`onUploadProgress` 和队列控制。

建议客户端**并发 3–5**。并发太高反而会因为 TCP 竞争变慢，且 COS 按请求数计费。

**失败重试**：单个切片失败应自动重试 2 次，仍失败则记录下来，
在 `complete` 时由服务端返回 `missing` 让用户补传。

### 6.9 COS 桶与 CDN 配置

| 项 | 配置 |
|---|---|
| 桶权限 | **私有读写** —— 绝不能开公有读，否则切片被白嫖 |
| CDN 加速 | 开启，回源到 COS |
| CDN 鉴权 | **TypeD（时间戳防盗链）**，与 `c05-play` 的签名配合 |
| 缓存策略 | `*.ts` → `max-age=31536000, immutable`；`*.m3u8` → `no-cache` |

**`seg_*.ts` 可以放心用一年 immutable** —— 前提是**重传必须换前缀**（见 6.7）。
换前缀后，同名文件永远对应同一份内容，"immutable" 才成立。

**`index.m3u8` 必须不缓存**：否则重传后 CDN 返回旧列表，指向已不存在的切片。

#### ⚠️ COS 里的原始 m3u8 永远不直接暴露给客户端

客户端拿到的播放列表是**服务端改写过的**（见 `c05-play` 5.3）——
COS 里那份相对路径的 m3u8 **只被服务端读取**。

因此：

- 客户端**永远**不会请求 `https://cdn/.../index.m3u8`
- CDN 上真正被请求的只有 `seg_*.ts`
- **临时凭证也不能给 `GetObject` 到 `hls/` 前缀**（见 6.2）——
  上传者不该能读回别人的切片

> 如果将来发现有客户端直连 CDN 拿 m3u8，说明前端接错接口了 ——
> 那会导致切片无签名，且暴露出可枚举的路径。

### 6.10 本地开发降级

`.env` 未配置 COS 时进入**降级模式**：

- `init` 返回指向本地 `POST /api/admin/upload/local-dev` 的地址
- 该接口用 multer 的 `diskStorage` 写入 `./storage/hls/{dramaId}/{episodeId}/`
- `main.ts` 用 `ServeStaticModule` 托管该目录
- **`complete` 的校验逻辑完全复用**，只是把 `ListObjects` 换成 `fs.readdir`

**降级代码必须与生产路径隔离**，且**生产环境若检测到降级模式必须拒绝启动**。

### 6.11 与 `b03-content` 的职责分工（**不能重叠**）

两个模块都能"碰"剧集，边界必须清晰：

| 动作 | 归属模块 | 接口 |
|---|---|---|
| **创建剧集记录**（建行、分配 `epNo`） | **`b03-content`** | `POST /api/admin/content/dramas/:id/episodes` |
| **签发上传凭证** | `s01-upload` | `POST /api/admin/upload/episode/init` |
| **校验切片完整性** | `s01-upload` | `POST /api/admin/upload/episode/complete` |
| 修改剧集业务字段（标题等） | `b03-content` | `PUT /api/admin/content/episodes/:id` |
| 删除剧集 | `b03-content` | `DELETE /api/admin/content/episodes/:id` |
| 提交审核 | `b03-content` | `POST /api/admin/content/episodes/submit` |

**完整的新增一集流程**：

```
① POST /api/admin/content/dramas/12/episodes     → 建记录，返回 episodeId = 88
                                                    auditStatus=DRAFT, mediaStatus=PENDING
② POST /api/admin/upload/episode/init { episodeId: 88 }
                                                  → 返回 COS 临时凭证 + prefix
③ 客户端并发直传整个集目录到 prefix
④ POST /api/admin/upload/episode/complete { episodeId: 88 }
                                                  → 校验通过，mediaStatus = READY
⑤ POST /api/admin/content/episodes/submit { ids: [88] }
                                                  → auditStatus = PENDING，进入审核队列
```

> ⚠️ **`s01-upload` 的 `init` 绝不创建剧集记录。** 两个入口都建行会撞
> `UNIQUE(dramaId, epNo)`，且 `epNo` 的分配逻辑会分散在两处。

## 七、错误码（本模块占用 `10400-10499`，通用区间）

| 码 | 含义 |
|---|---|
| `10401` | 不支持的文件类型 |
| `10402` | 文件大小超出限制 |
| `10403` | 无权限上传该类型的文件 |
| `10404` | 上传会话不存在或已过期 |
| `10405` | 未找到 index.m3u8 |
| `10406` | 切片文件缺失（`data.missing` 返回列表） |
| `10407` | m3u8 文件格式非法 |
| `10408` | 剧集不存在或无权访问 |
| `10409` | 该剧集已上线，不允许重传 |
| `10410` | m3u8 中的切片路径必须是纯文件名 |
| `10411` | m3u8 缺少 `#EXT-X-PLAYLIST-TYPE:VOD` |
| `10412` | m3u8 缺少 `#EXT-X-ENDLIST` |
| `10413` | 无法从 m3u8 解析出时长 |
| `10414` | 对象存储未配置 |
| `10415` | 当前剧集状态不允许上传（见 6.3 的组合表） |

## 八、验收标准

- [ ] 创作者 A 用创作者 B 的 `episodeId` 调 `episode/init` 返回 `10408`
- [ ] **创作者 A 用创作者 B 的 `episodeId` 调 `episode/complete` 返回 `10408`**（横向越权）
- [ ] **`ADMIN` 角色调 `episode/init` 返回 `20102`**
- [ ] **剧处于 `PENDING` 时调 `episode/init` 返回 `10415`**（防绕过整剧锁定）
- [ ] **剧已上线且该集 `ONLINE` 时调 `episode/init` 返回 `10415`**
- [ ] 拿到的临时凭证**只能写** `hls/{dramaId}/{episodeId}/*`，写其他前缀被 COS 拒绝
- [ ] 临时凭证**不能删除**对象（尝试 `deleteObject` 被拒）
- [ ] 临时凭证**不能读取**对象（尝试 `getObject` 被拒）
- [ ] 传一个 > 8MB 的 m3u8/mp4，COS SDK 自动分片上传**成功**（验证分片三件套权限已授权）
- [ ] 上传完整目录后 `complete` 返回 `READY`，`segmentCount` / `durationMs` / `videoSize` 均正确
- [ ] `durationMs` 与本地播放器显示的总时长**误差 < 1 秒**
- [ ] 故意漏传 2 个 ts，`complete` 返回 `10406` 且 `missing` 精确列出这 2 个文件
- [ ] 补传缺失文件后再次 `complete` 成功
- [ ] m3u8 里写成 `out/seg_0000.ts` → 返回 `10410`
- [ ] m3u8 里写成 `/Users/x/seg_0000.ts` → 返回 `10410`
- [ ] m3u8 缺 `#EXT-X-ENDLIST` → 返回 `10412`
- [ ] 上传后**没有任何文件流经 NestJS 进程**（用 `netstat` 或日志确认）
- [ ] `mediaStatus != READY` 的剧集在 `b03-content` 提交审核时被拒（`20404`）
- [ ] **重传同一集后，新文件的路径与旧版本不同**（版本化前缀生效）
- [ ] 重传后 `c05-play` 下发的 m3u8 指向**新版本**目录
- [ ] `*.ts` 响应头为长缓存，`*.m3u8` 为 `no-cache`
- [ ] 生产环境误配降级模式时，服务启动失败

## 九、待确认

1. **离线工具由谁开发、什么时候能就绪？** 服务端 `complete` 的校验规则依赖它的输出契约（第三节），契约定了才能并行开发
2. **一集是否允许包含多个 m3u8（多码率）？** 当前设计只认 `index.m3u8` 单码率。若将来要多码率，需要主播放列表（master playlist）+ 子列表，校验逻辑要改
3. **切片文件是否要限制单集总大小？**（如 100 MB 上限）防止误传超长视频
4. **重传时是否要清空旧文件？** 当前不清（见 6.7），浪费存储但实现简单
