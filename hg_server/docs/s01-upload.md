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
                    │  ③ 浏览器选中【整个集目录】→ 并发直传 COS
                    │     （⚠️ 密钥**不在**这个目录里，见 3.4）
                    ▼
        COS: hls/{dramaId}/{episodeId}/{stamp}/
                    │
                    │  ④ complete 触发服务端校验
                    │     ⚠️ 请求体同时携带【密钥材料】（见 3.4）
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
#EXT-X-VERSION:6
#EXT-X-TARGETDURATION:7
#EXT-X-PLAYLIST-TYPE:VOD          ← 必须是 VOD，不能是 EVENT
#EXT-X-KEY:METHOD=AES-128,URI="{KEY_URI}",IV=0xa485cc88cd0517dfd7181cb9ac6de2a5
                                  ↑ 加密时才有这一行，URI 必须是占位符，见 3.4
#EXTINF:6.000,
seg_0000.ts                        ← 必须是【相对路径】，只有文件名
#EXTINF:6.000,
seg_0001.ts
#EXT-X-ENDLIST                     ← 必须有结束标记
```

> 上面的 `#EXT-X-VERSION` 只是示例。实际值由工具决定（加密时 ffmpeg 产出 6），
> 服务端**不校验它**。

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

> 上面是**目标形态**，不是工具的默认产出。工具的实际行为分两条路径，
> 因此**不能把 3.3 当成对上传内容的事实描述**：
>
> | 模式 | 实际做了什么 |
> |---|---|
> | 默认（`-c copy`） | **一项都不改**。分辨率、profile、像素格式全部原样继承源片 |
> | 重编码模式 | libx264 + AAC 128k 双声道，并**显式**带 `-pix_fmt yuv420p -profile:v main`；**不做 `scale`**，分辨率与源一致（奇数宽高会补 1px 到偶数，见下） |
>
> `scale` 会改变画面构图，属产品决策，工具不擅自决定——所以 720×1280 这条
> 得由创作者自己保证，工具不兜底。
>
> **奇数宽高的源**：`yuv420p` 是色度二次采样格式，宽高必须都是偶数，
> 否则 libx264 直接拒绝初始化（`width not divisible by 2`、exit 1、零分片）。
> 工具用 `-vf pad=ceil(iw/2)*2:ceil(ih/2)*2` 把奇数尺寸**补边**到偶数——
> 不是缩放，偶数尺寸下是恒等变换。所以重编码产物在奇数源上会变成
> 641×481 → 642×482。**服务端不要假设产物尺寸与源片逐像素相同。**
>
> **因此：靠 `-c copy` 切出来的产物可能不满足 3.3。** 若源片不是
> `yuv420p` / Main 以上 profile，需在上传前自行转码，或在工具里开启重编码
> （后者能解决像素格式与 profile，但解决不了分辨率）。
>
> 参考命令（含 `scale`，仅作源片转码用）：
> `ffmpeg -i in.mp4 -c:v libx264 -preset veryfast -crf 23 -profile:v main -pix_fmt yuv420p -vf "scale='if(gt(iw,720),720,iw)':-2" -c:a aac -b:a 128k -ac 2 -f hls -hls_time 6 -hls_playlist_type vod -hls_flags independent_segments -hls_segment_filename "out/seg_%04d.ts" out/index.m3u8`

### 3.4 ⚠️ 加密契约（AES-128）

工具**默认对切片做 AES-128 加密**。加密时 m3u8 里会多出一行 `#EXT-X-KEY`，
它带来三件必须在契约里说清的事。

#### 3.4.1 密钥**不能**放在切片目录里

上传到 COS 的目录里**只有 `index.m3u8` 和 `seg_*.ts`**，没有密钥文件。

原因：切片走的是 **CDN 签名 URL**（见 `c05-play` 5.3），密钥走的是
**服务端的按用户鉴权端点**。这是两层独立防护。如果密钥也躺在切片前缀下，
凡能拿到切片签名 URL 的人就能用同样的方式拿到密钥——两层塌成一层。

> 这与离线工具的目录设计一致：它把密钥写到**独立密钥目录**，
> 切片目录里刻意不放 `.key`。

#### 3.4.2 m3u8 里的密钥 URI 是**占位符**

工具产出的是：

```
#EXT-X-KEY:METHOD=AES-128,URI="{KEY_URI}",IV=0x...
```

`{KEY_URI}` 是**精确的字面量**（含花括号、大小写敏感、每个 m3u8 恰好出现一次）。
工具**不写域名也不写路径**——因为在切片时没人知道这份内容将来从哪个地址服务，
而且同一份切片要投放到 dev / staging / prod、换 CDN 厂商时，
写死就意味着必须重切。

**替换由 `c05-play` 的播放列表改写层完成**（它本来就在逐行改写切片地址，
见 `c05-play` 5.3）——所以这是**零新增架构**，只是多改写一行。

#### 3.4.3 密钥材料随 `complete` 提交

客户端在 `complete` 的请求体里带上密钥（见第四节）。服务端校验并存储，
播放时由 `c05-play` 下发。

**为什么不随切片一起传到 COS：** 见 3.4.1。而且密钥只有 16 字节，
走 JSON 接口比走对象存储简单得多。

**为什么放在 `complete` 而不是单独一个接口：** 校验需要三者互相印证——
m3u8 里的 `IV`、提交的 `ivHex`、以及切片确实是加密的。分两个接口会出现
"密钥已登记但切片校验失败"的中间态。合并在一次请求里，校验是原子的。

#### 3.4.4 三条不变量

| 不变量 | 违反的后果 |
|---|---|
| 密钥必须是 **16 字节** | 长度不对时 ffmpeg 侧要么报错、要么自己按分片序号派生 IV，**而 m3u8 里写的还是原来那个 IV** —— 两边不一致且不报错，只有播放时才发现 |
| m3u8 里的 `IV` 必须与提交的 `ivHex` **一致** | 不一致则解密出乱码，且服务端无从发现 |
| 目录里**不得**出现 `*.key` 文件 | 说明工具配置错了（密钥落到了切片目录）——那是 3.4.1 要防的事故 |

服务端在 `complete` 时校验前两条；第三条在文件清单里顺带检查。

#### 3.4.5 ⚠️ 密钥材料怎么到达 `complete`（契约里最容易漏的一跳）

**问题**：密钥的原始字节在**创作者本机**（密钥目录里的 `<videoId>.key`），
而上传动作发生在**浏览器**里。浏览器读不到本机文件系统上的任意路径
（同源策略），所以密钥不能"自动"跟着切片走。

**解法：`manifest.json` 携带密钥材料，上传端读它。**

工具的 `<集名>.manifest.json`（切片目录的**兄弟文件，不上传**——注意文件名带源视频的名字，不是裸的 `manifest.json`）现在是：

```jsonc
{
  "videoId": "3f2a9c1e-...",     // 溯源用；COS 里的文件名是 {stamp}.key，不是它
  "keyPath": "/Users/.../keys/3f2a9c1e-....key",   // 本机路径，仅供溯源
  "keyBase64": "q0XO7Z2m...",     // ★ 16 字节裸密钥，标准 base64（见下方规范）
  "ivHex": "a485cc88cd0517dfd7181cb9ac6de2a5",     // 32 位小写裸 hex，无 0x
  "encrypted": true,
  "segmentCount": 18,
  "segmentDuration": 6,           // ⚠️ 这是**目标值**，不是实测值，见下方
  "reencoded": false
  // ...另有 sourcePath / outputDir / createdAt 等溯源字段
}
```

上传端在调 `complete` 前读取它，把 `videoId` / `keyBase64` / `ivHex`
放进请求体的 `key` 对象（见第四节）。

> ⚠️ **`manifest.json` 现在含密钥，是敏感文件。**
> 它**绝不能**上传到 COS（它是切片目录的兄弟文件，本来就不在集目录里），
> 也不要贴进聊天或工单。它同时承担"交给服务端登记密钥"的职责，
> 所以运维拿到它即可完成密钥导入。
>
> `keyPath` 保留只是为了溯源——**后端不要拿它当路径用**，
> 那是创作者本机的绝对路径。

**`keyBase64` 的编码规范（必须钉死，否则验收项无法执行）**：

| 项 | 规定 |
|---|---|
| 编码 | **标准 base64**（不是 base64url） |
| padding | **带 `=`** |
| 解码后长度 | **恰好 16 字节** |
| 字段缺失时 | 视为未提供密钥 → 走 6.12 的组合表判 `10416` / `10417` |

**`segmentDuration` 是目标值不是实测值**：工具在 `-c copy` 模式下**达不到**它——
切片点只能落在源关键帧上。实测源关键帧间隔 8.33 秒时，
`-hls_time 6` 产出的是 8.33 秒分片与 `#EXT-X-TARGETDURATION:8`。
后端**不要**把它当"实际分片时长"用；真实时长请用 `durationMs`（从 `#EXTINF` 累加）。

---

---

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
{
  "uploadToken": "eyJhbGciOi...",               // ← 回传 init 给的 token
  "key": {                                       // ← 加密时必填，见 3.4.3
    "videoId": "3f2a9c1e-...",                   //   manifest.json 里的；
                                                  //   ⚠️ 仅作**溯源**，不参与 COS 路径
                                                  //   （COS 里是 keys/.../{stamp}.key）
    "keyBase64": "q0XO7Z2m...",                  //   标准 base64（带 = padding）
                                                  //   解码后必须恰好 16 字节
    "ivHex": "a485cc88cd0517dfd7181cb9ac6de2a5"  //   必须与 m3u8 里的 IV 一致
  }
}
// 不加密的产物：不带 key 字段（带了会被拒，见 10417）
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
| `drama_episode` | **只读**（校验归属与状态）、改（`videoUrl` / `mediaStatus` / `durationMs` / `videoSize` / `segmentCount` / **`mediaEncrypted`**，见 6.12） |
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
| **9** | **加密一致性**（见 6.12）：m3u8 有 `EXT-X-KEY` ⇔ 请求体带 `key` | `10416` / `10417` |
| **10** | **`EXT-X-KEY` 的 `URI` 必须是字面量 `{KEY_URI}`**，不能是绝对地址 | `10418` |
| **11** | **m3u8 里的 `IV` 与提交的 `ivHex` 一致** | `10419` |

> ⚠️ **校验 11 必须做归一化再比**：m3u8 里是 `IV=0x<32 位小写 hex>`
> （`0x` 由 ffmpeg 自动加），而提交的 `ivHex` 是 **32 位裸 hex、无前缀**
> （工具侧的 `HlsKey.ivHex` 恒为小写无前缀）。天真实现拿
> `"0x a485…" == "a485…"` 比会**永远失败**。
> 规则：**剥离 `0x` 前缀 + 转小写**后逐字符比较，长度必须都是 32。
| **12** | **文件清单里不得出现 `*.key`**（密钥不该在切片目录里） | `10420` |

> **校验 9–12 是加密相关的**，见 3.4 与 6.12。其中**校验 10 最关键**：
> 如果工具版本不匹配、把绝对地址写进了 `URI=`，`c05-play` 的替换会失配，
> 结果是**切片正常、上传正常、播放时才发现密钥取不到**。
> 服务端在这里拦一道，比等到播放时排查便宜得多。

**校验 0 和校验 4 是最容易漏的**：

- **漏掉 0**：创作者 A 拿 B 的 `episodeId` 调 `complete`，可以读 B 的切片数/时长，
  甚至把 B 的剧集置为 `READY` 或 `INVALID` —— 横向越权
- **漏掉 4**：客户端并发上传时某个切片失败是常事。不校验的话会出现
  「审核通过但播到第 16 分钟就卡住」

返回 `missing` 列表让客户端**只补传缺的那几个**，不用整个目录重传。

#### 6.4.1 `complete` 怎么知道该校验哪个前缀 —— `uploadToken`

`init` 每次生成**带时间戳的新前缀**（见 6.7），而本模块**不新增表、不记录上传状态**。
那 `complete` 收到 `{ uploadToken, key? }` 时，服务端怎么知道该 List 哪个目录？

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
④ POST /api/admin/upload/episode/complete
   { uploadToken, key? }                          ← key 仅加密产物需要（见 3.4.3）
                                                  → 校验通过，mediaStatus = READY
⑤ POST /api/admin/content/episodes/submit { ids: [88] }
                                                  → auditStatus = PENDING，进入审核队列
```

> ⚠️ **`s01-upload` 的 `init` 绝不创建剧集记录。** 两个入口都建行会撞
> `UNIQUE(dramaId, epNo)`，且 `epNo` 的分配逻辑会分散在两处。

### 6.12 密钥的存储与下发 ⚠️（本模块与 `c05-play` 的分界）

#### 存哪：COS 的**独立前缀**，与版本化前缀同构

```
hls/{dramaId}/{episodeId}/{stamp}/index.m3u8     ← 切片（CDN 加速）
hls/{dramaId}/{episodeId}/{stamp}/seg_*.ts
keys/{dramaId}/{episodeId}/{stamp}.key           ← 密钥（16 字节，绝不进 CDN 路径）
```

**必须带 `{stamp}`**：见 6.7，重传换前缀后旧版本的切片还要被正在播放的会话
引用 7 天。如果密钥被就地覆盖，**那些会话会解不开**——这是很容易漏的一点。

**⚠️ 不变量：写密钥用的 `{stamp}` 必须取自 `uploadToken.payload.prefix`**，
不能另取一次 `Date.now()`。这是 `c05-play` 能由 `videoUrl` 推导出密钥路径的
**唯一前提**——两者不同源的话，播放时永远读不到密钥。

**为什么放 COS 而不是加一张表**：与 6.7 的版本化方案同构，天然版本化；
且本模块已有的「不新增表」原则（见第五节）得以保持。密钥路径可由
`videoUrl` 直接推导（同一个 `{stamp}`），`c05-play` 不需要额外查询。

**为什么单独一个前缀**：CDN 只配了 `hls/` 的加速与鉴权，
`keys/` 不在其中——它**只能由服务端用自身密钥读取**，与 6.4 读 m3u8 的方式一致。
STS 临时凭证的作用域是 `hls/{dramaId}/{episodeId}/*`（见 6.2），
客户端**本来就写不到 `keys/`**，这正是我们要的。

> **备选方案（加表）**：给 `drama_episode` 加 `keyBytes` / `keyIv` 两列，
> 或新增 `episode_key` 表（主键含 `{stamp}`）。
> 好处是播放路径少一次对象存储往返；代价是一次 schema 迁移，
> 且要自己保证版本化语义。**MVP 取 COS 方案**，理由是零迁移、版本化天然成立。

#### 谁下发：归 `c05-play`，不归本模块 ⚠️

**本模块只负责「收编并存储」密钥**（在 `complete` 里），**不负责下发**。

下发是播放期的按用户鉴权行为，属于 `c05-play`：

```ts
// c05-play 5.3 的 rewritePlaylist 里，多处理一种行
if (l.startsWith('#EXT-X-KEY')) {
  // 把 URI="{KEY_URI}" 换成本服务的密钥端点 + 按用户签发的短期 token
  return l.replace('URI="{KEY_URI}"',
    `URI="${KEY_ENDPOINT}/${episodeId}?token=${keyToken}"`);
}
```

```ts
// c05-play 新增：GET /api/user/play/key/:episodeId?token=...
// 校验 token（短时效、绑定 uid）→ 读 COS 的 keys/{dramaId}/{episodeId}/{stamp}.key
// → 返回 16 字节裸密钥
res.set('Content-Type', 'application/octet-stream');
res.send(keyBytes);
```

**这个端点必须做按用户鉴权**——否则 3.4.1 那套"两层防护"就白设计了：
切片用 CDN 签名、密钥用服务端 token，两层独立。
如果密钥也换成 CDN 签名 URL，两层就塌成一层。

> ⚠️ **`c05-play` 的 `rewritePlaylist` 必须断言替换后不再含 `{`**。
> 漏替换的话播放器会拿到字面量 `{KEY_URI}` 并立刻失败——
> 这比"地址写错、切片上传都成功、播放时才 404"暴露得早，是刻意保留的性质。

#### 加密产物与未加密产物的判定

`complete` 以 **m3u8 里有没有 `EXT-X-KEY`** 为准（不是以请求体有没有 `key` 为准）：

| m3u8 | 请求体 | 结果 |
|---|---|---|
| 有 `EXT-X-KEY` | 带 `key` | ✅ 正常 |
| 有 `EXT-X-KEY` | 不带 `key` | ❌ `10416`（缺密钥材料） |
| 无 `EXT-X-KEY` | 带 `key` | ❌ `10417`（不符：未加密却提交了密钥） |
| 无 `EXT-X-KEY` | 不带 `key` | ✅ 正常（不加密是允许的，见工具侧的可选开关） |

`drama_episode` 需要记录"这一集到底加没加密"，供 `c05-play` 决定要不要
改写 `EXT-X-KEY` 行。**用一个布尔字段**（如 `mediaEncrypted`），
不要靠"m3u8 里有没有那行"在播放期现判——那要求 `c05-play` 每次都解析。

---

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
| `10416` | m3u8 是加密的，但请求体未提供密钥材料（见 6.12） |
| `10417` | 请求体提供了密钥，但 m3u8 未加密（不符） |
| `10418` | `EXT-X-KEY` 的 URI 不是占位符 `{KEY_URI}`（工具版本不匹配或配置错误） |
| `10419` | m3u8 里的 IV 与提交的 `ivHex` 不一致 |
| `10420` | 切片目录里出现了 `*.key` 文件（密钥不该在那里，见 3.4.1） |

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

**加密相关（见 3.4 / 6.12）**：

- [ ] 加密产物上传后 `complete` 返回 `READY`，`mediaEncrypted = true`
- [ ] 不加密产物上传后 `complete` 返回 `READY`，`mediaEncrypted = false`
- [ ] 加密产物**不带** `key` 调 `complete` → `10416`
- [ ] 未加密产物**带着** `key` 调 `complete` → `10417`
- [ ] 把 m3u8 里的 `URI="{KEY_URI}"` 改成绝对地址 → `10418`
- [ ] 把 m3u8 里的 `IV=` 改一个字符 → `10419`
- [ ] 往切片目录里塞一个 `x.key` 一起上传 → `10420`
- [ ] 提交长度不是 16 字节的密钥 → 被拒（并在错误信息里说明期望长度）
- [ ] 控制台看不到任何 `keys/` 前缀的文件被 CDN 直出
- [ ] 播放时 `GET .../play/key/:episodeId?token=` **不带 token 返回 403**
- [ ] 播放时密钥端点返回的**恰好是 16 字节**（`Content-Length: 16`）
- [ ] 重传后旧版本仍在播放的会话**仍能取到旧密钥**（版本化密钥生效，见 6.12）
- [ ] 生产环境误配降级模式时，服务启动失败

## 九、待确认

1. ~~**离线工具由谁开发、什么时候能就绪？**~~ **已就绪**：`hls_tool`
   （同仓库 `../hls_tool`），macOS + Windows 桌面程序，T1–T12 已实现、
   234 个自动化用例全过。它的输出契约见第三节，双方已对齐。
   **注意两处工具与本文档的差异**：
   - 3.3 是**目标形态**，不是工具的事实描述，且**不存在"开重编码就满足 3.3"这种兜底**：
     - 默认 `-c copy`：分辨率、profile、像素格式全部原样继承源片，**一项都不改**
     - 重编码模式：只补 `-pix_fmt yuv420p -profile:v main`，
       **不做 `scale`**——分辨率仍与源片一致（奇数宽高补 1px 到偶数）
     - 所以 `yuv420p` / profile 这两项可以靠重编码解决，**720×1280 竖屏解决不了**，
       得由创作者自己保证。详见 3.3 的表格。
   - ~~分片位数不一致~~ **已统一为 4 位**（`seg_%04d.ts`），
     工具与本文档 3.3 的参考命令一致。
2. **一集是否允许包含多个 m3u8（多码率）？** 当前设计只认 `index.m3u8` 单码率。若将来要多码率，需要主播放列表（master playlist）+ 子列表，校验逻辑要改
3. **切片文件是否要限制单集总大小？**（如 100 MB 上限）防止误传超长视频
4. **重传时是否要清空旧文件？** 当前不清（见 6.7），浪费存储但实现简单。
   **密钥同理**（见 6.12）——旧版本的密钥必须跟着旧切片一起保留到清理任务运行时，
   否则正在播放的会话会中途解不开。
5. **密钥存 COS 还是加表？**（见 6.12）MVP 取 COS 独立前缀方案，
   理由是零 schema 迁移、版本化语义天然成立。若将来播放路径的延迟成为瓶颈
   （每次播放列表请求要多一次对象存储往返），再考虑迁到表。
