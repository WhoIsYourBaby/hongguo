# s01 · UploadModule（共享 · 切片上传 + 对象存储直传）

> 目录 `src/modules/shared/upload/` · **C 端与 B 端共用**
> 存储：**腾讯云 COS / AWS S3 / 阿里云 OSS（国际站）** 三选一（`STORAGE_DRIVER`，见 `s00` 第十一节）
> **服务端不做转码** —— 切片由创作者用离线工具生成

## 零、⚠️ 施工前必须同步的代码资产

**这一节列的不是"本模块的代码"，而是"本模块开工前必须先落到主干上的东西"。**
不先做这三件，下面的实现会编译不过。

### 0.1 Prisma 迁移：加 `drama_episode.hlsKey`

本模块要**写**这个字段，`c05-play` 要**读**它（决定要不要改写 `EXT-X-KEY` 行、
以及下发密钥），但**当前 `prisma/schema.prisma` 的 `DramaEpisode` 里没有它**。

在 `model DramaEpisode` 里、紧挨 `videoUrl` 加（语义相邻）：

```prisma
/// 该集**当前版本**的 AES-128 密钥（16 字节裸字节）。
///
/// ⚠️ **「是否加密」由本字段派生（`IS NOT NULL`），不另设布尔字段。**
/// 两个字段会漂移出「标记为加密但没有密钥」这种坏状态 —— 那时
/// `c05-play` 会去改写密钥行、密钥端点却查不到密钥，错误离原因更远。
/// 而 §6.4 校验 #9 已经在写路径上保证「m3u8 有 EXT-X-KEY ⇔ 提交了密钥」，
/// 所以两者本来就是双射。
hlsKey Bytes? @map("hls_key") @db.VarBinary(16)
```

> ⚠️ **Prisma 的 `Bytes` 在 MySQL 上默认映射 `LONGBLOB`**，必须显式写
> `@db.VarBinary(16)` 才是定长 16 字节。

迁移流程**照 `00-OVERVIEW` 第八节走**（远程 MySQL 账号没有全局 CREATE 权限，
`prisma migrate dev` 用不了）：

```bash
# 1. 生成迁移 SQL（时间戳自取）
npx prisma migrate diff --from-config-datasource \
  --to-schema prisma/schema.prisma --script \
  -o prisma/migrations/$(date +%Y%m%d%H%M%S)_add_episode_hls_key/migration.sql

# 2. 应用
npx prisma migrate deploy

# 3. 重新生成客户端
npm run db:generate
```

**为什么密钥放数据库而不是对象存储**（早期方案写的是存 COS 的
`keys/{dramaId}/{episodeId}/{stamp}.key`）：

| 理由 | 说明 |
|---|---|
| **消除一个跨模块不变量** | 早先要求「写密钥的 `{stamp}` 必须与切片前缀同源」，而 `c05-play` 又要从 `videoUrl` 反推同一个值 —— 两处必须永远一致，**错了两边都不报错**，只有用户播放时花屏。放同一行后 `videoUrl` 与密钥**结构上必然同版本** |
| **原子性** | 密钥与 `mediaStatus = READY` 可以在**同一个事务**里写。存 COS 则是「先写对象再更新行」，中途失败留一个孤儿对象 |
| **少一次对象存储往返** | 播放热路径上省一跳 |
| **少一个暴露面** | 密钥不进 COS，桶策略配错也不会泄漏它 |
| **代价** | 拿到数据库备份 = 能解密全部内容。MVP 可接受（备份本来就有全部业务数据）；将来若有合规要求，用 KMS 主密钥加密 `hlsKey` 后再存 |

**为什么不需要版本化**：早先的顾虑是「重传换 `{stamp}` 后有在播会话仍在引用旧版本，
密钥被覆盖会让它们解不开」。**这个顾虑不成立** —— 6.3 把重传限制在
`auditStatus ∈ {DRAFT, REJECTED}`（从未过审）的内容上，那时**不存在能跨过重传的
在播会话**：没公开过，就没有公开的播放列表指向它。

> ⚠️ **这条推理是 6.12 那节「设计前提」的同一条，且它是可被证伪的。**
> 一旦 6.3 放宽到允许重传已过审内容，单行存储就会静默失效。
> 改动 6.3 时必须连看 6.12。

> 存量数据都是未加密的（`hls_key IS NULL`），对本字段是正确值。

### 0.2 `error-code.ts`：补 6 个常量

`src/common/constants/error-code.ts` 的 s01 区间**目前止于 `10415`**。
本模块要用 `10416`–`10421`，**码值与文案要成对补进 `EC` 和 `ERROR_MESSAGE`**：

```ts
// ── src/common/constants/error-code.ts，EC 对象内、10415 之后 ──
KEY_MATERIAL_REQUIRED: 10416,
KEY_MATERIAL_UNEXPECTED: 10417,
KEY_URI_NOT_PLACEHOLDER: 10418,
KEY_IV_MISMATCH: 10419,
KEY_FILE_IN_UPLOAD: 10420,
KEY_MATERIAL_INVALID: 10421,
```

```ts
// ── ERROR_MESSAGE 内，与上面一一对应 ──
[EC.KEY_MATERIAL_REQUIRED]: 'm3u8 是加密的，但未提供密钥材料',
[EC.KEY_MATERIAL_UNEXPECTED]: '未加密的产物不应提交密钥',
[EC.KEY_URI_NOT_PLACEHOLDER]: 'EXT-X-KEY 的 URI 必须是占位符 {KEY_URI}',
[EC.KEY_IV_MISMATCH]: 'm3u8 里的 IV 与提交的 ivHex 不一致',
// ⚠️ 是「**上传清单**」不是「切片目录」—— 本地切片目录里**本来就有**一个
//    `<videoId>.key`（工具就是这么设计的），服务端根本看不到它。
//    这条检查的是 `ListObjects` 拿到的 COS 清单（见 6.4 #12）。
// ⚠️ **一个码管两类文件**：`*.key` 与 `*.manifest.json` 是同一个事故
//    （把密钥材料传上了 CDN 前缀下的桶），所以不给 manifest 另开码 ——
//    文案也要覆盖两类，否则前端只能把 manifest 泄漏提示成「.key 文件」。
[EC.KEY_FILE_IN_UPLOAD]: '上传清单里出现了密钥类文件（.key 或 .manifest.json，密钥不应上传）',
[EC.KEY_MATERIAL_INVALID]: '密钥材料非法（需为标准 base64 的 16 字节）',
```

> ⚠️ **两边都要加。** 只加 `EC`，`BizException` 能编译，但
> `ERROR_MESSAGE[code] ?? '操作失败'` 会让客户端收到"操作失败"；
> 只加 `ERROR_MESSAGE`，则 `error-code.spec.ts` 的「孤儿文案」断言会红
> （`EC` 与 `ERROR_MESSAGE` 必须一一对应，spec 还校验区间归属）。

### 0.3 `common/storage/`：本模块新建，`c05-play` 复用

本模块要「用服务端自己的密钥读 m3u8 / `ListObjects` / 删泄漏对象」
（见 6.1、6.4），`c05-play` 也要读 m3u8 来改写下发。
**两处不要各起一个 COS 客户端**——那样会变成
两份 SDK 初始化、两份错误处理、两份桶配置，迟早漂移。

在 `src/common/storage/cos.service.ts` 新建（目录规划见 `s00` 第二节），
由 `@Global` 的 `CommonModule` 导出。两个模块直接注入即可，
**`c05-play` 不需要 import 本模块**。

**同目录下还有 `sts.service.ts`**（`StsService`）—— 它原本没在 `s00`
的目录规划里，是施工时拆出来的：签发临时凭证要读 `COS_REGION` /
`COS_BUCKET` / `COS_APP_ID` 来拼 policy 的 `resource`，与 `CosService`
共享同一份配置。**独立成服务而不是塞进 `CosService`**，是因为两者的
密钥来源与权限模型完全不同（一个是桶级读写，一个是限定前缀只写），
放一个类里迟早有人把 `signUpload` 用的密钥当成 `getObject` 的密钥。

至少暴露：`getObject(key): Promise<Buffer>` / `listObjects(prefix)` /
`putObject(key, buf)` / **`deleteObject(key)`**。无 `COS_BUCKET` 时的降级行为见 6.10。

> ⚠️ `deleteObject` 不是可选项：6.4「校验 12」要求发现上传清单里有 **`.key`
> 或 `.manifest.json`**（`.key` 是裸密钥；**旧版工具**产出的清单里还含
> `keyBase64`）时**删除 + 拒绝**（不是只拒绝），
> 没有它那条恢复路径执行不了。
>
> ⚠️ **密钥不出现在这个清单里** —— 密钥存 `drama_episode.hlsKey`（见 0.1、6.12），
> 本服务只读写切片与播放列表。早期设计里那个「写 `keys/` 对象」的用法已废弃。

`StsService.signUpload({ prefix, resourcePrefix?, suffixes })` 签发**限定前缀的只写**凭证：
动作**只有 `PutObject`**，**没有 `GetObject` / `DeleteObject` / `ListBucket`**，
也**没有三个 `Multipart*`**（见 6.2）。
资源**收窄成调用方给定的后缀白名单**（每条展开成 `{base}*{后缀}`）——
切片路径是 `*.ts` + `*index.m3u8`，密钥类文件**根本写不进去**，不依赖事后清理；
图片场景是 `*.jpg` / `*.png` / `*.webp`（与 scene 表的 `contentTypes` 同源，见第四节）。
⚠️ **`suffixes` 必填、刻意没有默认值**：白名单给错/漏给的表现全是**客户端 403**，
而服务端看起来一切正常（图片场景就这么被写死的切片白名单堵死过）——
必填让它变成编译错误，而不是线上排查半天的静默失败。
`resourcePrefix` 缺省等于 `prefix`；`episode/init` 传更宽的
`hls/{dramaId}/{episodeId}/`，让创作者重传时不必再要一次凭证。

**还带三条 `condition`**（见 6.2 的 policy 代码块）：
`cos:content-length` 硬限单对象大小、`cos:x-cos-acl` 钉成 `private`、
五个 `cos:x-cos-grant-*` 必须为空。**这三条是 policy 相对预签名 URL 的核心优势** ——
预签名的签名只覆盖「方法 + key + 有效期」，表达不了任何条件。

> ⚠️ `STS_SECRET_ID/KEY` **缺省时回退到 `COS_SECRET_ID/KEY`**。
> 回退是安全的：签发用的那对密钥只决定「这次签发能不能成功」，
> **临时凭证的能力完全由 policy 决定** —— 客户端拿到的仍然只有那一条
> `PutObject`，桶级读权限留在服务端。
>
> 早先这里刻意拒绝隐式回退，理由是「没人知道它其实在用桶级密钥签发」。
> 那是**可观测性**问题不是权限问题，现在由构造函数里的 `logger.log`
> 明确打出「签发密钥：STS_SECRET_ID / 回退到 COS_SECRET_ID」来消解。
>
> ⚠️ 前提是 `COS_*` 那把密钥**能调 `GetFederationToken`**（主账号密钥天然可以，
> 子账号需 `sts:GetFederationToken` 策略）。不能调时 `init` 直接失败 ——
> 不会静默降级成别的什么。

> 放 `common/` 而不是 `modules/shared/`：它是跨端基础设施（C 端播放要读、
> B 端上传要写），与 `common/config/sys-config.service.ts` 同级同性质。

---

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
        └─→ 生成 {集目录}/ index.m3u8 + seg_0000.ts + … + <videoId>.key
                    │
                    │  ① 后台点「新增剧集」→ 拿到 episodeId
                    │  ② init 拿 COS 临时凭证
                    │  ③ 浏览器选中【整个集目录】→ 并发直传 COS
                    │     （⚠️ 目录里有 <videoId>.key，**必须过滤掉**，见 3.4）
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
  <videoId>.key       ← 16 字节裸密钥（加密时才有）
                        ⚠️ **在目录里，但绝不上传** —— 见 3.4.1
```

> ⚠️ **「本地切片目录」≠「上传清单」。** 密钥在目录里，但上传时必须过滤掉它。
> 上传端漏了这一步的话，服务端会在 `complete` 拦下（`10420`）并**把已上传的
> 密钥删掉**（见 6.4 #12）—— 但那只是兜底闸，不是第一道防线。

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
>
> ⚠️ **上面列的是视频轨的风险，音轨另有一条**：`-c copy` 同样原样复制音轨，
> 源音频是 **AC-3 / MP3** 时产物 TS 里就是 AC-3 / MP3，而 ffmpeg
> **退出码 0、stderr 无任何 warning**。重编码模式会输出 AAC，所以只有
> copy 模式受影响。
>
> **严重程度要诚实说**：这是**兼容性风险，不是已证实的硬失败** ——
> 工具侧审查没能证明它一定播不了（本机没有 AVPlayer / ExoPlayer / hls.js
> 可验，Apple 的 HLS Authoring Spec 里也没有「TS 必须 AAC」的硬规则）。
> 真正的问题是**静默**：创作者不会得到任何提示，只能等播放端报错。
>
> 服务端**不校验音轨**（要读 TS 才能判，成本远高于收益）。这条记在这里，
> 是为了让「播放端反馈音频异常」时能直接定位到这里，而不是从头查一遍。
> 工具侧的处理方案见 `hls_tool/docs/open-questions.md` 的 A2。
> （后者能解决像素格式与 profile，但解决不了分辨率）。
>
> 参考命令（含 `scale`，仅作源片转码用）：
> `ffmpeg -i in.mp4 -c:v libx264 -preset veryfast -crf 23 -profile:v main -pix_fmt yuv420p -vf "scale='if(gt(iw,720),720,iw)':-2" -c:a aac -b:a 128k -ac 2 -f hls -hls_time 6 -hls_playlist_type vod -hls_flags independent_segments -hls_segment_filename "out/seg_%04d.ts" out/index.m3u8`

### 3.4 ⚠️ 加密契约（AES-128）

工具**默认对切片做 AES-128 加密**。加密时 m3u8 里会多出一行 `#EXT-X-KEY`，
它带来三件必须在契约里说清的事。

#### 3.4.1 密钥在**本地切片目录**里，但**绝不能上传**

> **2026-09-29 变更**：这一节原先写的是「密钥**不能**放在切片目录里」，
> 理由是那样会让两层防护塌成一层。离线工具随后改了设计——密钥**现在故意**
> 落在切片目录内（`<集目录>/<videoId>.key`）。**理由仍然成立**，
> 因为密钥依然不在 CDN 上：变的是"本地切片目录"不再等于"上传清单"。

**新不变量：切片目录 ⊃ 上传清单。**

创作者本地的集目录里有三样东西：

```
<集目录>/
   index.m3u8
   seg_0000.ts …
   <videoId>.key      ← 16 字节裸密钥，**不得上传**
```

上传到 COS 的目录里**只有 `index.m3u8` 和 `seg_*.ts`**。密钥走的是
`complete` 的请求体（见 3.4.3），**落到数据库列 `drama_episode.hlsKey`**
（见 0.1、6.12）——不进对象存储，因此也不存在任何密钥前缀。

原因没有变：切片走的是 **CDN 签名 URL**（见 `c05-play` 5.3），密钥走的是
**服务端的按用户鉴权端点**。这是两层独立防护。如果密钥躺在切片前缀下，
凡能拿到切片签名 URL 的人就能用同样的方式拿到密钥——两层塌成一层。

**因此"排除密钥类文件"是上传端的显式义务，由两道防线保证：**

⚠️ 名单是 **`*.key` + `*.manifest.json`** —— 前者是 16 字节裸密钥，是密钥在
本机的**唯一**载体（上传端从这里读字节交给 `complete`，见 3.4.5）；
后者是工具产出的本地清单，本就**不该**出现在上传清单里（旧版工具里它还含
`keyBase64`，与 `.key` 是同一把密钥；2026-10-02 起工具已删该字段）。

| # | 防线 | 位置 | 失败表现 |
|---|---|---|---|
| ① | **COS 层拒绝**（凭证的 `resource` 只放行调用方给的后缀：切片是 `*.ts` / `index.m3u8`） | 凭证 policy，见 6.2 | 上传时 **403**，写不进去 |
| ② | **上传端过滤** | 浏览器（直传前筛文件清单） | 无——但它不再是唯一防线 |
| ③ | 服务端 `10420` 兜底 | `complete` 的文件清单校验（6.4 校验 #12） | `complete` 失败，返回 `10420` |

> ⚠️ **防线① 是后来补上的，它把这条红线的性质变了。** 早先（以及换成预签名
> URL 那段时间）「上传端过滤」被称作"唯一真正的防线"——一条**自觉**。
> 现在凭证的 `resource` 根本不允许写 `.key`，COS 直接 403。
> 防线③ 因此降级为**纵深防御**：它现在只对「凭证之外写入的对象」
> （历史遗留、运维带外操作）有意义。
>
> ⚠️ 顺带修掉了防线③ 的一个作用域缺口：凭证可写**整集**，
> 而校验 12 只列**当前版本目录** —— 传进同集其它版本目录的密钥
> 任何一次 `complete` 都列不到。防线① 不区分版本目录，结构上覆盖了它。

> ⚠️ **校验 #12 的语义变了**：它以前是"不该发生"的断言（因为工具压根不往切片
> 目录里放 `.key`），现在它是**活的兜底闸**——正常产物**一定**含一个 `.key`，
> 只要上传端漏了过滤，它就会真的触发。实现时不要以为这条永远不触发而把它
> 简略掉；也不要指望它替代上传端的过滤（它只是保证失败是响亮的，
> 而不是让密钥静默地上了 CDN）。
>
> 离线工具侧与此对称的守卫：`slicer_test.dart` 断言切片目录里**恰好一个**
> `<videoId>.key`、文件名可预测（这个前提成立，过滤规则才写得对）。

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
| 目录里**不得**出现 `*.key` / `*.manifest.json` | 说明**上传端漏了过滤**：`.key` 是 16 字节裸密钥；`.manifest.json` 是本地清单、不属于产物集（旧版工具里还含 `keyBase64`）。两者落在本地切片目录里是正常的，传上来才是事故——见 3.4.1 / 3.4.5 |

服务端在 `complete` 时校验前两条；第三条在文件清单里顺带检查。

#### 3.4.5 ⚠️ 密钥材料怎么到达 `complete`（契约里最容易漏的一跳）

**问题**：密钥的原始字节在**创作者本机**（切片目录里的 `<videoId>.key`），
而上传动作发生在**浏览器**里。浏览器读不到本机文件系统上的任意路径
（同源策略），所以密钥不能"自动"跟着切片走 —— 它必须由**上传端主动取出来**，
再放进 `complete` 的请求体。

**✅ 已定案（2026-10-02）：上传端走路径 A —— 直读切片目录里的 `<videoId>.key`。**
历史备选「读兄弟文件 `manifest.json` 的 `keyBase64`」已在工具侧删除该字段
（工具仓库 `docs/open-questions.md` A5）。

| | 路径 A：直接读目录（**已采用**） | 路径 B：读 `manifest.json`（已废弃） |
|---|---|---|
| 密钥来源 | 已选中的切片目录里的 `<videoId>.key` | 兄弟文件里的 `keyBase64` 字段 |
| 上传端要做 | `FileReader` 读那个文件 —— **要在按扩展名过滤之前把它留下**（它会被当密钥类文件滤掉，这是正确行为，见 3.4.1） | 解析 JSON 取字段 |
| 取舍 | 密钥与切片同源，不存在「清单陈旧而切片是新的」错配；用户少选一个文件 | 与切片**可能不同步**；且要用户单独去目录外找兄弟文件 |

> ⚠️ **这是上传端的实现选择，不是本模块的契约** —— 两条路产出的是
> **同一个 `complete` 请求体**（下面的 `key` 对象），本模块无感。
> IV 同理：`ivHex` 从 m3u8 的 `EXT-X-KEY` 行解析（上传端本地读，服务端
> 也是从 m3u8 解析后与提交值对账，见校验 11），不需要 manifest 参与。

**`key` 对象的字段规范**（路径 A 读出字节后按这套编码提交）：

| 项 | 规定 |
|---|---|
| `videoId` | **仅溯源**，不参与任何寻址。路径 A 取 `<videoId>.key` 的文件名 |
| `keyBase64` 编码 | **标准 base64**（不是 base64url） |
| `keyBase64` padding | **带 `=`** |
| `keyBase64` 解码后长度 | **恰好 16 字节** |
| `ivHex` | 32 位小写裸 hex、**无 `0x` 前缀**；必须与 m3u8 里的 IV 一致（校验 11） |
| 字段缺失时 | 视为未提供密钥 → 走 6.12 的组合表判 `10416` / `10417` |

**工具产出的 `<集名>.manifest.json`**（切片目录的**兄弟文件，不上传**——
注意文件名带源视频的名字，不是裸的 `manifest.json`）**从 2026-10-02 起不再含
密钥材料**，现在是纯本地记录：

```jsonc
{
  "videoId": "3f2a9c1e-...",     // 溯源用；切片目录里的密钥文件名是 {videoId}.key
  "keyPath": "/Users/.../video/3f2a9c1e-....key",  // 本机路径（切片目录内），仅供溯源
  "ivHex": "a485cc88cd0517dfd7181cb9ac6de2a5",     // 32 位小写裸 hex，无 0x
  "encrypted": true,
  "segmentCount": 18,
  "segmentDuration": 6,           // ⚠️ 这是**目标值**，不是实测值，见下方
  "reencoded": false
  // ...另有 sourcePath / outputDir / createdAt 等溯源字段
}
```

> ⚠️ **`.key` 是密钥的唯一本机载体**（`manifest.json` 曾经也载一份，已删）——
> 它**绝不上传**、不要贴进聊天或工单。上传端只在本地读字节。
> `manifest.json` 虽已不含密钥，但它是本地清单、不属于上传产物集，
> 所以**照旧**一并排除（旧版工具产出的清单仍含 `keyBase64`，
> 校验 12 的 `10420` 是给那种情况的兜底）。
>
> `keyPath` 保留只是为了溯源 —— **后端不要拿它当路径用**，
> 那是创作者本机的绝对路径。

**`segmentDuration` 是目标值不是实测值**：工具在 `-c copy` 模式下**达不到**它——
切片点只能落在源关键帧上。实测源关键帧间隔 8.33 秒时，
`-hls_time 6` 产出的是 8.33 秒的分片（`#EXT-X-TARGETDURATION` 随之为
不小于它的整数，具体取整方式由 ffmpeg 版本决定 —— **不要照着某个数字写死**）。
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
// → { "code": 0, "data": {                        // tencent-cos 部署
//     "episodeId": 88,
//     "prefix": "hls/12/88/1790000000000-a1b2c3/",  // ← 时间戳+随机，见 6.7
//     "uploadToken": "eyJhbGciOi...",             // ← complete 时回传，见 6.4.1
//     "region": "ap-guangzhou",
//     "bucket": "hongguo-media-1300000000",
//     "driver": "tencent-cos",     // ← **客户端据此选 SDK，不许自己猜**（见 6.2 的「非 COS 的 driver 一律预签名 POST」）
//     "credentials": {             // ← 与 post **恰好一个非空，由 driver 决定**
//       "tmpSecretId": "...", "tmpSecretKey": "...", "sessionToken": "...",
//       "expiredTime": 1790000000        // 30 分钟
//     },
//     "post": null                 // ← tencent-cos 部署恒为 null
//   } }

// 同一个接口在 aws-s3 部署下的返回值（**字段集合完全相同**，只有这两个字段换位）：
// → { "code": 0, "data": {
//     "episodeId": 88,
//     "prefix": "hls/12/88/1790000000000-a1b2c3/",
//     "uploadToken": "eyJhbGciOi...",
//     "region": "ap-northeast-1",
//     "bucket": "hongguo-media",
//     "driver": "aws-s3",
//     "credentials": null,         // ← S3 侧没有 STS 凭证（AssumeRole 已整条删除）
//     "post": {                    // ← 预签名 POST：url + 表单 fields，见 6.2
//       "url": "https://hongguo-media.s3.ap-northeast-1.amazonaws.com",
//       "fields": {
//         "bucket": "hongguo-media",
//         "key": "hls/12/88/1790000000000-a1b2c3/${filename}",  // 客户端要 replace
//         "policy": "...", "x-amz-algorithm": "AWS4-HMAC-SHA256",
//         "x-amz-credential": "...", "x-amz-date": "...", "x-amz-signature": "..."
//       } }
//   } }

// aliyun-oss 部署与上面的 aws-s3 返回**结构完全相同**（同一个预签名 POST 类型），
// 只有 region / bucket / post.url 换成 OSS 的：
//   "region": "ap-southeast-1", "bucket": "hongguo-media",
//   "post": { "url": "https://hongguo-media.s3.oss-ap-southeast-1.aliyuncs.com", ... }

// ② 客户端按 driver 选路：tencent-cos 用 cos-js-sdk-v5 并发上传整个目录到 prefix；
//    其余 driver（aws-s3 / aliyun-oss）走 post.url + post.fields 的表单 POST（每个文件一份 FormData）

// ③ POST /admin/upload/episode/complete
{
  "uploadToken": "eyJhbGciOi...",               // ← 回传 init 给的 token
  "key": {                                       // ← 加密时必填，见 3.4.5
    "videoId": "3f2a9c1e-...",                   //   切片目录里 <videoId>.key 的文件名；
                                                  //   ⚠️ 仅作**溯源**，不参与任何寻址
                                                  //   （密钥存 DB 同行的 hlsKey 列）
    "keyBase64": "q0XO7Z2m...",                  //   从 <videoId>.key 读出的 16 字节
                                                  //   → 标准 base64（带 = padding）
    "ivHex": "a485cc88cd0517dfd7181cb9ac6de2a5"  //   从 m3u8 的 EXT-X-KEY 行解析；
                                                  //   必须与服务端从 m3u8 读出的 IV 一致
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

> ⚠️ **凭证的 `resource` 按这张表的「扩展名」列放行**：签发时把该 scene 的
> 图片扩展名展开成 `{prefix}*.jpg` / `*.png` / `*.webp`（与 `contentTypes`
> 同源推导）—— 对**走 `/sts` 的场景**，这张表就是「客户端能写什么」的事实
> 来源，改表即改 policy。白名单曾经被写死成切片的 `.ts` / `index.m3u8`，
> 那期间图片场景签出来的凭证**一张图都传不上去**（COS 层 403）。见 0.3、6.2。
>
> ⚠️ 上面这条只适用于**走 `/sts` 的场景**（即本表）。`episode_video` 不在
> `UPLOAD_SCENES` 里、不会走 `resolveScene` —— 它的后缀由 `episode/init`
> 单独传（`{prefix}*.ts` + `{prefix}*index.m3u8`），不是表里那行字面的 `m3u8, ts`。

### ⚠️ `10401` / `10402` 是**声明式**校验，不是强制（`10403` 才是真的强制）

**这条必须说清，否则实现者会以为服务端能拦住超限文件——它拦不住。**

本模块走客户端直传 COS（见 6.1、6.2）：**文件不流经 NestJS**，
签发凭证时服务端只看到客户端自报的元数据，无法在字节层面执法。

| 码 | 触发点 | 能挡住什么 |
|---|---|---|
| `10403` | `scene` 不在表中，或调用者角色不允许该 scene | **真正的越权**——只依赖请求体，不需要看到文件，所以是强制的 |
| `10401` | 请求里的 `contentType` 不在该 scene 的允许列表 | 只在客户端**如实申报**时有效 |
| `10402` | 请求里的 `size` 超过该 scene 上限 | 同上 |

所以**两个 `/sts` 接口**的请求体要带 `contentType` 与 `size` 两个声明字段。
**`episode/init` 不带**——它签发的是**整个目录**的上传凭证，客户端要传
m3u8 + 多个 ts，**没有单一的 `size` 或 `contentType` 可声明**；
`episode_video` 的类型约束（m3u8 / ts）只能在 `complete` 时按实际文件清单校验
（见 6.4 的校验 1–7）。

**恶意客户端可以谎报这两个字段直接传** —— 签发阶段服务端看不到字节，拿不到事实。

**要真正强制大小，本期没有做。** `episode_video` 的大小上限在 scene 表里是
"—"（即不限），`cover` / `feedback` 的 5 MB 也只有声明式校验。如果将来要做，
唯一有效的点在 `complete`：那时 `ListObjects` 拿得到真实对象大小，可以在这里判
（见第九节待办 3）。

> 因此验收标准里**不要**写「传一个超限文件被拒」——那样测的是客户端有没有
> 如实申报，不是服务端有没有拦住。

### `POST /admin/upload/sts` 与 `POST /user/upload/sts`

两端的通用凭证接口（B 端封面 / 运营位，C 端反馈图）。
**三处（`episode/init` + 两个 `/sts`）的 `credentials` / `post` 用的是同一对类型**，
其余字段按端点不同 —— 前端只需要两套解析逻辑（按 `driver` 取 `credentials` 或 `post`）：

| 字段 | `episode/init` | 两个 `/sts`（`/admin` 与 `/user`） |
|---|---|---|
| `driver` | ✅ 客户端选 SDK 的**唯一**依据 | ✅ 同 |
| `credentials` / `post` | ✅ 恰好一个非空（同一对类型） | ✅ 同（`StsCredentialVo` / `S3PostPolicy`） |
| `prefix` / `region` / `bucket` | ✅ | ✅ |
| `uploadToken` | ✅（`complete` 回传用） | ❌ |
| `episodeId` | ✅ | ❌ |
| `publicUrl` | ❌（对象名由 `prefix` + 文件名拼，见 6.6） | ✅（两个场景目前都是 `null`） |

```jsonc
// 请求（两端同形）
{
  "scene": "drama_cover",
  "contentType": "image/jpeg",     // ← 声明字段，见上
  "size": 1048576                  // ← 字节
}
// → { "code": 0, "data": {                        // tencent-cos 部署
//     "prefix": "cover/42/",                        // ← 见 scene 表的「写入前缀」
//     "region": "ap-guangzhou",
//     "bucket": "hongguo-media-1300000000",
//     "driver": "tencent-cos",                      // ← 客户端据此选 SDK，不许自己猜
//     "credentials": {                              // ← 与 post 恰好一个非空，由 driver 决定
//       "tmpSecretId": "...", "tmpSecretKey": "...", "sessionToken": "...",
//       "expiredTime": 1790000000                    // 30 分钟
//     },
//     "post": null,                                 // ← 非 COS 的 driver（aws-s3 / aliyun-oss）时反过来：credentials 为 null、post 非空
//     "publicUrl": null            // 该场景有公开访问域名时给出，否则 null
//   } }
```

> ⚠️ **`credentials` 现在可以为 `null`**（而 `post` 那时是预签名 POST 对象）：
> R-3 之后**非 COS 的 driver（`aws-s3` / `aliyun-oss`）直传不再签发临时凭证**，
> **`driver` 是客户端选路的唯一依据**。照着「`credentials` 恒非空」写的客户端
> 在 S3 协议驱动部署上会当场取到 `null`。

### `GET /admin/upload/episode/:id/status`

```jsonc
// → { "code": 0, "data": {
//     "episodeId": 88,
//     "mediaStatus": "READY",       // PENDING | UPLOADING | READY | INVALID
//     "hlsKey": "<16 字节 base64>", // ← 见 0.1 与 6.12；未加密时为 null
//     "segmentCount": 18,
//     "durationMs": 108000,
//     "videoSize": 15728640,
//     "videoUrl": "hls/12/88/1790000000000-a1b2c3/index.m3u8",  // ← 相对路径；未就绪时为 null（见 6.6）
//     "updatedAt": "2026-09-29T10:00:00.000Z"
//   } }
```

权限与归属校验同 `init`（不属于当前创作者 → `10408`）。

## 五、涉及数据表

| 表 | 操作 |
|---|---|
| `drama_episode` | **只读**（校验归属与状态）、改（`videoUrl` / `mediaStatus` / `durationMs` / `videoSize` / `segmentCount` / **`hlsKey`**，见 6.12） |
| `drama` | **只读**（校验归属与状态）。⚠️ **本模块从不写 `drama`** —— `cover` 的值由客户端上传后自己拼 `cover/{adminId}/{文件名}` 交给 `b03-content`（见 `b03-content` 5.3.1），本模块只负责签发那个前缀的凭证 |

> ⚠️ **本模块不创建任何剧集记录** —— 那是 `b03-content` 的
> `POST /dramas/:id/episodes` 的职责（见 6.11）。本模块**只对已存在的剧集签发凭证**。
>
> 也**不新增表**。上传状态由 `init` 签发的 `uploadToken` 承载（见 6.4.1），
> 校验时通过 COS 的 `ListObjects` 获取实际文件列表，服务端不保存上传进度。
>
> ⚠️ **`hlsKey` 目前不在 schema 里**，要先做 0.1 的迁移。
> 除此之外本模块**不引入任何 schema 变更**（密钥存 COS 而不是加表，见 6.12）。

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

> ⚠️ **前置条件：桶上必须配 CORS 规则**。没配的表现：**浏览器直传全部失败** ——
> 预检（OPTIONS）被 COS 直接 `403 AccessForbidden`
> （「…not whitelisted by the resource's CORS spec」）+ 控制台一条 CORS error；
> 而服务端侧一切正常（init 照常签发），排起来像玄学。
> 2026-10-03 实测（`hongguo-1253701301` 桶未配时，`PUT` 与 `GET` 预检都 403）。
>
> 最少要放行的：管理后台的**源**（dev `http://localhost:8848`、e2e `http://localhost:8862`，
> 按环境追加）、方法 `PUT`/`GET`/`HEAD`、请求头（`*` 最省事，至少要覆盖
> `content-type` 与 `x-cos-security-token`）、暴露头 `ETag`。
> **审核预览的 hls.js 直接取 COS 分片，吃同一条规则的 `GET`/`HEAD`。**
>
> ```jsonc
> // 控制台：存储桶 → 安全管理 → 跨域访问 CORS 设置；或 PUT /?cors
> { "CORSRules": [{
>     "AllowedOrigins": ["http://localhost:8848", "http://localhost:8862"],
>     "AllowedMethods": ["PUT", "GET", "HEAD", "POST"],
>     "AllowedHeaders": ["*"],
>     "ExposeHeaders": ["ETag", "x-cos-request-id"],
>     "MaxAgeSeconds": 600
> }] }
> ```
>
> ⚠️ **别拿 e2e 绿推断浏览器可用**：`hg_admin` 的 e2e 上传走 `cos-nodejs-sdk-v5`
> （Node 不执行 CORS），预览套件里对分片的检查也只看到 HTTP 状态码 ——
> 两条路都能在「桶没配 CORS」时保持绿色，**只有真实浏览器会红**
> （这正是 2026-10-03 那次「所有切片上传都失败」瞒过 e2e 的原因）。

### 6.2 ⚠️ 临时凭证必须限定到「单个剧集目录」

```ts
const policy = {
  version: '2.0',
  statement: [{
    effect: 'allow',
    // ⚠️ **只有 PutObject** —— 三个 Multipart* 是刻意删掉的：
    //    · `cos:content-length` 限的是**单次请求**，分片下最多能拼出
    //      `10000 × 64MB` 的对象，大小上限形同虚设
    //    · `InitiateMultipartUpload` 也接受 `x-cos-acl`，而那条 condition
    //      对该动作是否生效**未经验证**
    //    · `UploadPartCopy` 是另一条服务端复制路径
    //    ⚠️ 代价：**客户端必须用单对象的 `putObject`，不能用 `uploadFile`**
    //    （后者默认 SliceSize 1MB，会把每个切片都拆成分片 → 全部 403）
    action: ['cos:PutObject'],
    // ⚠️ **资源是白名单形态，不是 `{prefix}*`** —— 密钥类文件根本写不进去。
    //    白名单按**调用方**给（`suffixes`）：切片是 `['.ts', 'index.m3u8']`，
    //    图片场景是 `['.jpg', '.png', '.webp']`（见第四节 scene 表）。
    //    真桶实测（切片那组后缀）：`*.ts` 与 `*index.m3u8` 放行；
    //    `.key` / `.manifest.json` / `.mp4` / `other.m3u8` 全部 403，且无一落盘。
    //    `*` 会跨 `/`，所以整集下**各个版本子目录**的切片都能写（重传要用）。
    resource: suffixes.map(
      (s) => `qcs::cos:${region}:uid/${appId}:${bucket}/${resourcePrefix}*${s}`,
    ),
    // ⚠️ 三条 condition —— **这是 policy 相对预签名 URL 的核心优势**
    condition: {
      // 服务端硬限单个对象大小（客户端申报的 size 拦不住任何东西）
      numeric_less_than_equal: { 'cos:content-length': 64 * 1024 * 1024 },
      // 把对象 ACL 限成 private。没有它，持有凭证的人可以用
      // `x-cos-acl: public-read` 把对象改成公有读 —— 绕开「私有桶 + 签名」
      // 整个模型，且过期也吊销不掉。
      //
      // ⚠️⚠️ **必须是 `string_equal_if_exist`，绝不能写成 `string_equal`。**
      //   两者语义不同，而后者会让**每一次正常上传都 403 AccessDenied**：
      //     · `string_equal`          = 「**必须带**这个头，且等于该值」
      //     · `string_equal_if_exist` = 「可以不带；带了就必须等于该值」
      //   客户端（cos-js-sdk-v5）默认**不带** `x-cos-acl`。
      //   真桶实测：`string_equal` → 普通 PUT 403；`string_equal_if_exist`
      //   → 普通 PUT 200 且 `public-read` 仍被拒。**改动前务必实测。**
      string_equal_if_exist: {
        'cos:x-cos-acl': 'private',
        // 「可以不带，带了就必须是空」—— 禁止把权限授予他人
        'cos:x-cos-grant-full-control': '',
        'cos:x-cos-grant-read': '',
        'cos:x-cos-grant-write': '',
        'cos:x-cos-grant-read-acp': '',
        'cos:x-cos-grant-write-acp': '',
      },
    },
  }],
};
```

**注意 `action` 里没有 `GetObject`** —— 校验需要的 m3u8 内容由**服务端用
自己的密钥**读取（见 6.4）。客户端不需要读权限，给了反而是横向读取他人切片的风险。

> ⚠️ 这三条 condition 的写法与 `pindou_web/webserver` 的
> `buildSingleObjectPutPolicy` 一致（那边已上线验证过），**改动时两边要同步**。

**必须做到**：

- 前缀**绑定到具体的 `{dramaId}/{episodeId}`**，创作者 A 拿不到创作者 B 的目录
- **不给 `DeleteObject`** —— 删除要走服务端接口，避免客户端误删已上线内容
- **不给 `ListBucket`** —— 列目录由服务端做（用服务端密钥），客户端不需要
- 有效期 **30 分钟** —— 一集切片总量不大，足够传完
- **资源只放行调用方给的后缀白名单**（切片是 `*.ts` 与 `index.m3u8`）——
  密钥类文件在 COS 层就写不进去；`suffixes` 必填的理由见 0.3
- **动作只有 `PutObject`** —— 不给分片，避免大小上限被绕过

> ⚠️ **客户端约定：不要显式传 `x-cos-acl`。** 条件把它限成 `private` 或「不带」，
> 而对象 ACL 的合法值还有 **`default`** —— 任何客户端只要显式传
> `ACL: 'default'` 就会**全量 403**，且报错是 `AccessDenied`、极难定位。
> 与 `string_equal` 那次是同一类事故（形状对了但堵死上传），所以写进约定。

> ⚠️ 凭证的 `resource` 已经把可写文件名限成白名单（切片是 `*.ts` / `*index.m3u8`），
> "往该目录传任意扩展名"在 **COS 层就 403**。（`*index.m3u8` 是**子串模式**，
> `evilindex.m3u8` 这类同后缀名仍会被放行 —— 它不含密钥、无读取路径，可接受；
> 要更紧可把条目换成 `/index.m3u8`，但那会让 6.2 的真桶实测表失效、需重测。）
> 服务端 `complete` 的文件清单校验（6.4 #12）是**纵深防御**：它兜的是
> 「凭证之外写入的对象」（历史遗留、带外操作），但 ⚠️ **它的作用域只有当前
> 版本目录** —— 凭证可写整集，传进同集**其它版本目录**的密钥/清单，任何一次
> `complete` 都列不到（这正是防线① 存在的理由，见 `sts.service.ts` 的说明）。
>
> ⚠️ **但清单里出现密钥类文件（`*.key` / `*.manifest.json`）时是「拒绝 + 删除」，
> 不是「忽略」。** 忽略等于把密钥静静地留在 CDN 路径上 —— 那正是 3.4.1 要防的事故。
> 见 6.4 #12。

#### ⚠️ 非 COS 的 driver **一律预签名 POST**（aws-s3 / aliyun-oss）

**直传路径只有两条，由 `driver` 决定**：`tencent-cos` 走上文的 STS 临时凭证；
**其余所有 driver 一律预签名 POST**。`aws-s3` 与 `aliyun-oss` 走的是**同一份实现**
（`s3-post-policy.ts` 的 `buildS3PostPolicy` + `StsService.signPresignedPost`）：
服务端用**当前 driver 自己的** AccessKey 签一份 POST policy，客户端把表单 POST 到桶上。
**因此这两个 driver 都不签发 STS、不需要任何 IAM Role / RAM Role**；
`aliyun-oss` 的密钥是 `ALIYUN_OSS_ACCESS_KEY_ID` / `ALIYUN_OSS_ACCESS_KEY_SECRET`
（见 `s00` 第十一节），端点 `url` 由 region 派生为
`https://{bucket}.s3.oss-{region}.aliyuncs.com`（OSS 只支持虚拟主机风格寻址）。

| 防护 | 腾讯云 COS | S3 协议驱动（aws-s3 / aliyun-oss，预签名 POST） |
|---|---|---|
| 限定前缀只写 | ✅ `resource` 前缀 | ✅ `starts-with $key <prefix>` |
| **拒写密钥类文件** | ✅ policy 后缀白名单 | ❌ **POST policy 表达不了后缀条件**（见下） |
| 单对象 ≤ 64MB | ✅ `cos:content-length` 条件键 | ✅ `content-length-range`（POST policy 原生条件） |
| 禁改对象 ACL | ✅ `cos:x-cos-acl = private` | ✅ 桶私有 / 禁用 ACL（POST 表单不传 ACL/Grant） |

- ⚠️ **这是 S3 协议驱动唯一的一条能力缺口（D9 已决策接受）**：POST policy 只有
  `eq` / `starts-with` / `content-length-range` 三类条件，**表达不了「后缀必须是 `.ts`」**，
  所以 COS 侧那条「`.key` / `.manifest.json` **根本写不进桶**」的防护
  **在 `aws-s3` 与 `aliyun-oss` 侧都不存在**。
  唯一的兜底是 `complete` 的校验 12（发现即删除 + 拒绝），而**它作用域更窄**：
  凭证可写「整集」，校验 12 只列「当前版本目录」—— 传进同集其它版本目录的密钥列不到。
  缺口由 `s3-post-policy.ts` 的 `S3_POST_CAPABILITY_NOTE` 常量承载（单测有断言）。
  客户端的 `partitionFiles` 仍会拒绝这两类文件，但那是**客户端自愿**的第一道，不是强制。
- ⚠️ **OSS 侧同样必须配 CORS 放行 `POST`**：预签名 POST 是**浏览器表单提交**（不是 PUT），
  OSS 桶的跨域规则要放行后台源的 `POST` 并暴露 `ETag`；漏配的表现与 AWS 完全一致
  —— 预检失败、**所有上传 403，而 `init` 照常成功**（签发不经过浏览器）。见 6.9。
- **`fields.key` 里的 `${filename}` 是字面量占位符，必须由客户端替换（不是拼接）**：
  服务端返回 `key = "<prefix>${filename}"` 并用 `starts-with $key <prefix>` 约束；
  客户端要 `form.append("key", fields.key.replace("${filename}", file.name))`。
  忘了替换 → 桶里出现一个真名叫 `${filename}` 的对象。
- ⚠️ **别给表单手动设 `Content-Type` 头**：浏览器要自己带
  `multipart/form-data; boundary=...`，手设会把 boundary 弄丢。
- ⚠️ **重试必须重建 `FormData`**：它被 `fetch` 消费过就不能复用。
- **ACL 那一列**：`aws-s3` 靠桶级 `Object Ownership = Bucket owner enforced`（禁用 ACL，见 6.9）；
  `aliyun-oss` 没有这个同名开关，靠把桶 ACL 设为**私有**、不开公共读。
  两者都比 COS 侧少一层（COS 还有 policy 里的 `cos:x-cos-acl` 条件），
  但 POST 表单本身不传 ACL/Grant。

> ⚠️ **签名公式（施工时踩过，别照抄 GET 预签名那套）**：POST 的待签串**就是 base64 policy 本身**，
> 没有 `AWS4-HMAC-SHA256\n<date>\n<scope>\n<sha256>` 那四行 ——
> `signature = hex(HMAC(signingKey, base64Policy))`。写成 GET 那套会让**每一次直传 403
> `SignatureDoesNotMatch`**，而 URL/policy 形状看起来完全正常。
> 证据与实测记录见 `src/common/storage/s3-post-policy.ts` 文件头。
> ⚠️ **这条 POST 签名是 AWS 风格的表单**，OSS 的 S3 兼容端点接受它这一点
> **已于 2026-10-28 在真实桶验证通过**（`ap-northeast-1` / bucket `hongguoai`：
> HTTP 204、对象可读、内容一致；同批验证了 SigV4 预签名 GET）。换 region / 桶 / 账号后
> 仍要按根目录 runbook 第七节重跑一次（自检四步覆盖不到预签名路径）。

> ⚠️ **两侧的 policy 形状不能互相污染**：COS 是小写键 + `condition` 嵌套；
> S3 协议驱动的 POST policy 是 `conditions` **数组**（字符串数组与对象混排）+ `expiration`。
> 拼装逻辑分别集中在 `src/common/storage/sts-policy.ts`（COS）与
> `src/common/storage/s3-post-policy.ts`（S3 协议），都是纯函数，改动前先看文件头的实测记录。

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
| **1b** | **`index.m3u8` 不超过 2 MB**（读取本身也要带上限，见下方 ⚠️） | `10407` |
| **0b** | **该剧集当前仍允许传片**（与 `init` 同一套 `auditStatus` 判据，见 6.3） | `10415` |
| **0c** | **`uploadToken` 的 `prefix` 指向的确实是这一集**（纵深防御，见 6.4.1） | `10404` |
| 1 | `index.m3u8` 存在 | `10405` |
| 2 | 至少 1 个 `.ts` 文件（**只数前缀的直接子文件**，见下方 ⚠️） | `10406` |
| 3 | m3u8 内容可解析（有 `#EXTM3U`） | `10407` |
| 4 | m3u8 里引用的**每个** ts 都已上传 | `10406`（返回 `missing` 列表） |
| 5 | 切片路径是**纯文件名**（不含 `/` **也不含 `\\`**，见下方格式规则表） | `10410` |
| 6 | 有 `#EXT-X-PLAYLIST-TYPE:VOD` | `10411` |
| 7 | 有 `#EXT-X-ENDLIST` | `10412` |
| 8 | 至少 1 个 `#EXTINF`，且**每一个**都能解析出正时长 | `10413` |
| 8b | **播放列表至少引用 1 个切片** | `10407` |
| **9** | **加密一致性**（见 6.12）：m3u8 有 `EXT-X-KEY` ⇔ 请求体带 `key` | `10416` / `10417` |
| **10** | **`EXT-X-KEY` 的 `URI` 必须是字面量 `{KEY_URI}`**，不能是绝对地址 | `10418` |
| **11** | **m3u8 里的 `IV` 与提交的 `ivHex` 一致** | `10419` |
| **12** | **文件清单里不得出现 `*.key` 或 `*.manifest.json`**（`.key` 是 16 字节裸密钥；`.manifest.json` 是本地清单、不属于产物集，旧版工具里还含 `keyBase64` —— 见 3.4.1 / 3.4.5。它们在本地切片目录里是正常的，**传上来才是事故**；这是上传端漏过滤的兜底闸，也是纵深防御——凭证 policy 已在 COS 层拒绝这两类） | `10420` |
| **13** | **密钥材料本身合法**：`keyBase64` 能按标准 base64 解开、**解码后恰好 16 字节** | `10421` |

#### ⚠️ 校验 12 必须是「**删除 + 拒绝**」，不能只拒绝

上传端漏了过滤时，那个 `.key` **已经躺在 CDN 加速的 `hls/` 前缀里了**。
只返回 `10420` 而不删的话，会同时留下两个问题：

1. **密钥泄漏不可逆** —— 它在 CDN 路径下，与被保护的切片只隔一层签名
2. **重试永久卡死** —— STS 凭证**不给 `DeleteObject`**（见 6.2），
   客户端删不掉它；而重试复用同一个 `prefix`，所以**每一次 `complete`
   都会再次命中 `10420`**，创作者看到的是一个无法自行恢复的死循环

所以服务端在 `complete` 里发现 `*.key` 时：

```ts
// ① **先记日志**（删除是网络调用，可能失败；而"密钥躺在 CDN 前缀下"
//    是安全事件，不能因为删除抛错就一行痕迹都没有）
this.logger.error(`上传清单里出现 .key：episode=${ep.id} prefix=${prefix} 文件=${names}`);
// ② 并发删 —— 串行 await 时第一个失败会中断，后面那些根本不会被尝试
const results = await Promise.allSettled(keys.map((o) => this.cos.deleteObject(o.key)));
// ③ **无论删除结果如何都拒**，并告诉上传端哪些没删掉
throw new BizException(EC.KEY_FILE_IN_UPLOAD, undefined, { deleted, failed });
```

失败响应带**两个**清单，且用的是**相对前缀的路径**而不是文件名 ——
同名文件落在不同子目录时才分得清是哪一个没删掉：

```jsonc
// → { "code": 10420, "message": "上传清单里出现了密钥类文件（.key 或 .manifest.json，密钥不应上传）",
//     "data": { "deleted": ["a/k.key"], "failed": ["b/k.key"] } }
```

> ⚠️ **删除失败时不要改抛 500。** 上传端只会看到一个框架错误，不知道是
> 自己的过滤逻辑漏了 —— 而「修好过滤后重试」正是本节写明的恢复路径。

删掉之后重试路径就通了：修好过滤的上传端重传时不会再传 `*.key`，
`complete` 即可通过。

> ⚠️ **`CosService` 因此需要 `deleteObject`**（见 0.3）。
> 服务端密钥的作用域是桶级的，删单个对象不需要额外授权。

> **为什么不在 `init` 时就拦**：`init` 只签发凭证，那时还没有任何对象。
> 真正的兜底点在 `complete`（那时才 `ListObjects`）。

> ⚠️ **校验 11 必须做归一化再比**：m3u8 里是 `IV=0x<32 位小写 hex>`
> （`0x` 由 ffmpeg 自动加），而提交的 `ivHex` 是 **32 位裸 hex、无前缀**
> （工具侧的 `HlsKey.ivHex` 恒为小写无前缀）。天真实现拿
> `"0x a485…" == "a485…"` 比会**永远失败**。
> 规则：**剥离 `0x` 前缀 + 转小写**后逐字符比较，长度必须都是 32。

> ⚠️ **校验 13 不能省。** 3.4.5 只定义了「字段**缺失**」的两种情形
> （`10416` / `10417`），但「字段在、内容非法」是另一回事 ——
> base64 解不开、或解开不是 16 字节。不在这里拦的话，
> 非法密钥会被原样写进 `drama_episode.hlsKey`，直到**播放时**才在密钥端点
> 炸出一个非业务错误码的 500（`c05-play` 5.3.1 的长度断言），
> 而那正是验收标准「提交长度不是 16 字节的密钥 → 被拒，
> 并在错误信息里说明期望长度」要求在这里拦下的。
>
> 错误文案要**说清期望**，例如
> `密钥材料非法：解码后应为 16 字节，实际 N 字节`。

> **校验 9–13 是加密相关的**，见 3.4 与 6.12。其中**校验 10 最关键**：
> 如果工具版本不匹配、把绝对地址写进了 `URI=`，`c05-play` 的替换会失配，
> 结果是**切片正常、上传正常、播放时才发现密钥取不到**。
> 服务端在这里拦一道，比等到播放时排查便宜得多。

#### ⚠️ 校验 1b 的上限必须**在读的时候**生效，不能只看 `Size`

`ListObjects` 给的 `Size` 与真正 `GetObject` 是**两次独立往返**，中间对象
可以被覆盖（上传凭证 30 分钟有效、权限边界是整集目录，见 6.2）。
「先看大小、再整个读进来」是先检查后使用 —— 窗口里被换成几 GB 的对象
会直接把进程读 OOM，而 **OOM 是全局异常过滤器兜不住的，那是整进程死**。

所以 `getObject` 支持 `maxBytes`，走 HTTP `Range: bytes=0-N`：
读到的字节数由**这次请求自己**决定，与之前看过什么无关。
对象超限时拿到的是 `N+1` 个字节（`Range` 是闭区间），多出的那 1 字节
就是"还有更多"的信号，调用方据此报 `10407`。

> 两道都留着：1b 让正常情况**早失败、不浪费一次往返**；
> `Range` 让竞态窗口里的情况也**有界**。

#### ⚠️ 报错顺序：解析类（3/5/6/7/8）**先于**校验 4

上表的编号是**校验项的编号，不是执行顺序**。实现里 `parseM3u8` 一次跑完
3/5/6/7/8/8b，**然后**才做校验 4（比对切片清单）。所以：

| 产物 | 实际报的码 | 照表顺序会以为 |
|---|---|---|
| 缺 `#EXT-X-ENDLIST` + 引用了未上传的切片 | `10412` | `10406` |
| 缺 `PLAYLIST-TYPE:VOD` + 引用了未上传的切片 | `10411` | `10406` |

这是有意的：解析类的成因是「工具写错了产物」，校验 4 的成因是
「某个切片没传上去」—— **处置方向完全不同**（改工具 vs 补传）。
先报前者能让排查不走弯路。客户端**不要**按表的行号顺序推断错误码。

#### ⚠️ 校验 2/4 必须只认「前缀的直接子文件」

`ListObjects` 对前缀是**递归**的 —— `{prefix}out/seg_0000.ts` 也会出现在清单里。
如果实现时拿 `basename` 去和 m3u8 里的名字比，子目录里的同名文件就会让
「这个切片已经传了」成立，而播放器实际请求的是 `{prefix}seg_0000.ts`，
**那个对象并不存在**。后果是「产物不完整却被判成完整」——
正是本模块存在的理由被反过来用来骗过它自己。

规则：先按「`key` 去掉 `prefix` 后不含 `/`」筛出直接子文件，
再在这个子集里数 `.ts`、算 `videoSize`、比对 m3u8 的引用。
子目录里的东西一律**忽略**（它们只是垃圾），不计入任何统计。

> ⚠️ **唯一的例外是校验 12**：它**故意用递归的全量清单**。
> 子目录里的 `.key` 同样躺在 CDN 加速前缀下、同样必须删掉 ——
> 那里「更严」是安全方向，与"忽略垃圾"不冲突。
> 它的报错 `data` 用**相对前缀的路径**（`a/k.key`）而不是文件名，
> 这样同名的 `a/k.key` 与 `b/k.key` 能区分开。

#### ⚠️ 校验 8 是「每一个 `#EXTINF` 都要能解析」，不是「加起来不为零」

只判 `durationMs === 0` 的话，100 段里坏 1 段就少 6 秒，
而校验照常通过、落库的时长比真实值小、**没有任何信号**。
这类「算错了但不吭声」比报错危险。任何一条 `#EXTINF` 解析不出正数 → `10413`。

同类的还有几条**产物格式**规则，都在同一次解析里判：

| 输入 | 处理 | 为什么 |
|---|---|---|
| `#EXTINF:` 后的值不是正数 | `10413` | 见上 |
| 一个切片行都没有 | `10407` | 否则 `segmentCount = 0` 的产物能置 `READY`，播放器拿到空清单直接报错 |
| 切片名含 `\` | `10410` | Windows 上传端的 `webkitRelativePath` 是 `sub\seg1.ts`，只判 `/` 会放它过去 |
| `EXT-X-KEY` 里同名属性出现两次 | `10407` | 见 6.4 校验 10 的说明 |
| 行尾是**裸 `\r`** | 正常解析 | 不切的话整份文件是一行，切片变空 |
| 出现**第二条**有效 `EXT-X-KEY` 行 | `10407` | 密钥轮换产物。本模块只存一条密钥（`hlsKey` 是单值列），而 `c05-play` 会对**每一行**做替换 → 第二行之后的切片拿到第一把密钥 + 错的 IV，**静默乱码** |
| `METHOD=NONE` | 视为**未加密** | RFC 8216 里它是「取消加密」，当成有密钥会误报 `10416` |

**校验 0 / 0b / 0c / 4 是最容易漏的**：

- **漏掉 0**：创作者 A 拿 B 的 `episodeId` 调 `complete`，可以读 B 的切片数/时长，
  甚至把 B 的剧集置为 `READY` 或 `INVALID` —— 横向越权
- **漏掉 0b**：`init` 与 `complete` 之间隔着**整个上传时长**
  （`uploadToken` 2 小时有效），这期间剧可能已经提交审核。
  只在 `init` 校验状态的话，「剧进入 `PENDING` 后切片仍被置为 `READY`」
  是一条真实路径
- **漏掉 0c**：`prefix` 只由服务端签发，正常路径上必然与 `eid` 一致 ——
  这条防的是 token 被重放/串用，那时 `eid` 与 `prefix` 会指向不同的集，
  而**形态校验拦不住**（形态完全合法）
- **漏掉 4**：客户端并发上传时某个切片失败是常事。不校验的话会出现
  「审核通过但播到第 16 分钟就卡住」

> ⚠️ **0、0b、0c 必须在任何写操作之前。** 这三条是**鉴权**，不是内容校验；
> 越权者不该有能力改动别人的剧集状态（哪怕只是把它置成 `INVALID`）。
> 实现上表现为：整段「内容校验 + 成功写入」包在一个 try 里统一置 `INVALID`，
> 而 0/0b 留在 try 外面。

> ⚠️ **失败置 `INVALID` 要覆盖全部内容校验项（1–13），不能只覆盖其中几条。**
> 在每条 `throw` 前手写一次 `markInvalid` 很容易漏 —— 漏掉的那条会让
> 「同样坏的产物，10406 把集置成 `INVALID`、10407 却留在 `PENDING`」，
> 而客户端会照状态显示两套文案。
> **但非业务异常（COS/DB 故障）不要置 `INVALID`** —— 那是运维问题，
> 打成 `INVALID` 会让创作者以为要重传。

返回 `missing` 列表让客户端**只补传缺的那几个**，不用整个目录重传。

#### 6.4.1 `complete` 怎么知道该校验哪个前缀 —— `uploadToken`

`init` 每次生成**带时间戳的新前缀**（见 6.7），而本模块**不新增表、不记录上传状态**。
那 `complete` 收到 `{ uploadToken, key? }` 时，服务端怎么知道该 List 哪个目录？

**解法：`init` 签发一个短时效的 `uploadToken`，客户端在 `complete` 时回传。**

```ts
// init 里签发。载荷类型用 common/auth/jwt-payload.ts 里**已定义**的 UploadJwtPayload
const uploadToken = await this.jwt.signAsync(
  { type: 'upload', eid: episodeId, prefix, uid: admin.id },
  { secret: this.keys.adminSecret, expiresIn: '2h' },  // 比 STS 凭证（30 分钟）长，留出上传时间
);

// complete 里校验并取出 prefix
const payload = await this.jwt.verifyAsync<UploadJwtPayload>(
  uploadToken,
  { secret: this.keys.adminSecret },
);
if (payload.type !== 'upload') throw new BizException(EC.UPLOAD_SESSION_INVALID);
const prefix = payload.prefix;      // ← 服务端说了算，不信客户端传的路径
```

> ⚠️ **调用形式必须照这里写，两个坑：**
>
> 1. **本仓的 `@nestjs/jwt` 签名是 `sign(payload, options)` /
>    `verifyAsync<T>(token, options)`——第二参是 options 对象，不是密钥字符串。**
>    既有写法见 `common/guards/user-auth.guard.ts`。照 jsonwebtoken 的位置参数式写
>    （`jwt.verify(token, secret)`）**编译不过**；用 `as any` 绕过去则密钥会被
>    当成 options、落到错误位置，运行时报 `invalid signature`。
> 2. **载荷字段是 `type` 不是 `typ`。** `UploadJwtPayload` 已在
>    `common/auth/jwt-payload.ts` 定义好（注释里就写着「上传会话 token
>    （`s01-upload` 6.4.1）」）。`type` 是第二道防线：即使两个密钥被配成一样，
>    `type` 不匹配也会被拒——同文件里的 `PlaylistJwtPayload` / `PreviewJwtPayload`
>    都带它。
>
> 密钥从 `JwtKeyService` 取（`this.keys.adminSecret`），**不要直接读
> `process.env.JWT_SECRET_B`**——该服务负责"生产环境不允许用兜底密钥"的断言。

**取到 `prefix` 后还要做两件事**（校验 0c）：

1. **形态校验**：`^hls/\d+/\d+/\d+-[0-9a-f]{6}/$`。这是纵深防御 ——
   签名保证了客户端改不了载荷，但它防的是「一个被篡改的实现」把 `../`
   或绝对 URL 塞进来。
2. **归属校验**：`prefix.startsWith(\`hls/${ep.dramaId}/${ep.id}/\`)`。
   形态合法但指向**另一集**的 token 拦不住第 1 条，而它能被拦住。
   正常路径上不会发生（前缀由服务端签发），这条防的是 token 重放/串用。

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
videoUrl = "hls/12/88/1790000000000-a1b2c3/index.m3u8"

// c05-play 改写播放列表时，以它为基准拼出每个切片的绝对地址
`${CDN_BASE}/hls/12/88/1790000000000-a1b2c3/seg_0000.ts?sign=...&t=...`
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
// ⚠️ 时间戳后面必须再挂一小段随机 —— 见下方
const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`;
const prefix = `hls/${dramaId}/${episodeId}/${stamp}/`;
```

> ⚠️ **只有 `Date.now()` 是不够的。** 它只有毫秒精度，同一毫秒内的两次 `init`
> 会得到**完全相同**的前缀 —— 于是「每次重传路径都不同」这条保证被击穿，
> 两次上传互相覆盖，正是本节要避免的 CDN 缓存混播。
> 加 6 位随机后同毫秒碰撞可忽略；浏览器里正常也不会这么快，但脚本会。
>
> 前缀的完整形态是 `hls/{dramaId}/{episodeId}/{毫秒时间戳}-{6 位小写 hex}/`，
> `complete` 会按这个形态校验 `uploadToken` 里的值（见 6.4.1）。

`complete` 成功后才把 `drama_episode.videoUrl` 指向这一版：

```ts
videoUrl = `${prefix}index.m3u8`
```

**用时间戳而不是版本号** —— 版本号需要在 `drama_episode` 上加
`media_version` 字段（一次迁移），而时间戳**零 schema 变更**就能达到
「每次重传路径都不同」的效果，这正是我们要的全部。

> 将来若需要「从路径看出是第几版」（排查问题、统计重传率），
> 再加 `media_version` 字段不迟。

**旧版本目录不立即删** —— 注意，这**不是**因为「可能有在播会话引用它」，
那个说法是错的：**重传只允许在 `auditStatus ∈ {DRAFT, REJECTED}` 时发生**
（见 6.3 的组合表），而这两种状态都意味着**这一集从未过审、从未上线、
从未被播放过**。唯一的例外是「曾过审 → 剧下架 → 撤回 → `DRAFT`」这条链，
但那是多步人工后台操作，而片段签名只有 2 小时 —— 下架后旧会话最多再活
2 小时，不可能跨过这条链。

所以旧版本留着只是**因为我们不做清理**（见下方 ⚠️），
而不是因为有谁必须依赖它。

> ⚠️ **本期不做清理 —— 这是明确的取舍，不是遗漏。**
>
> 原设计写的是「由定时任务在 7 天后清理」，但它一直没有规格：
> 全仓**没有注册 `ScheduleModule`**（`app.module.ts` 里没有），
> 任务的触发方式、枚举范围、失败重试、幂等、开关**全都没写**。
> 而这里最危险的一点是：**一旦误删仍被 `videoUrl` 引用的那个版本，
> 正在播放的会话会立刻断掉** —— 正是 6.12 花大篇幅要防的事故。
>
> 与其让实现者自创一套没有失败处理的清理逻辑，不如明确不做：
> **旧版本永久保留，存储只增不减。** 待办见第九节。
> （**密钥不在此列** —— 它存 `drama_episode.hlsKey` 一列，重传即覆盖，
> 与 COS 上的历史版本没有任何对应关系。见 6.12。）

**重传的前提是 6.3 的组合表判定为可传**：判据是
`auditStatus ∈ {DRAFT, REJECTED}`，**不是 `shelfStatus`**。

> 措辞上也不要写成"已上线的集不允许重传"。`shelfStatus = OFFLINE`
> 有两种来源，其中「曾过审、因整剧下架被联动置离线」的那一种
> **绝对不能放行** —— 那是 6.3 用整节描述的绕过审核攻击路径。
> 另外 `b03-content` 5.1 硬规则 4 约束的是**创作者在后台能不能重传**，
> 本模块的 `init` 是**独立的第二道**，两者都要有。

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

#### ⚠️ S3 协议桶的部署要求（`STORAGE_DRIVER=aws-s3` / `aliyun-oss` 时）

上面那张表是 COS 侧的配置；S3 协议桶（`aws-s3` / `aliyun-oss`）同样要求**私有读写 + 同样的缓存策略**，
另有**两项必配**，缺任何一项都会表现成「上传全 403，而 `init` 照常成功」这类难排查的故障：

| 项 | 配置 | 漏配的表现 |
|---|---|---|
| **CORS** | 放行**后台源的 `POST`**（预签名 POST 是表单提交，不是 PUT），`AllowedOrigins` 写后台域名，`AllowedHeaders` 至少含 `*` 或 `content-type` / `x-amz-*`，并**暴露 `ETag`**。⚠️ `aliyun-oss` 同样要配（OSS 控制台「跨域设置」，字段同义），少了它一样全量 403 | 预检请求失败 → 浏览器在真正发 POST 之前就拦下，**所有上传 403**，而 `init` 照常成功（签发不经过浏览器） |
| **ACL / 公共访问** | `aws-s3`：**`Object Ownership = Bucket owner enforced`**（禁用 ACL，**别改回 `ACL enabled`**）；`aliyun-oss`：桶 ACL 设为**私有**、**不开公共读** | ⚠️ 走预签名 POST 之后，**没有** policy 层的显式 deny 兜第二层（表单本身不传 ACL/Grant），这一项从「纵深防御之一」变成**唯一一层**，不能改 |

> ⚠️ **CDN 一列按云不同**：`aws-s3` 用 CloudFront 签名 URL / 签名 Cookie ——
> `CDN_BASE` / `CDN_AUTH_KEY` 实现的是**腾讯云 TypeD**，**不通用**；
> `aliyun-oss` **本期不配 CDN**（阿里云 CDN 的 URL 鉴权不是 TypeD，适配另立决策），
> 切片与封面走**当前 driver 的预签名 URL**（见 `c05-play` 5.3）。若在 `aliyun-oss`
> 部署上误配了 `CDN_BASE` / `CDN_AUTH_KEY`，签出来的地址是 OSS 不认的 TypeD 形态。

> ⚠️ **不再需要 Lifecycle 规则来兜「单对象大小」**：`content-length-range` 已经把
> 64MB 上限做在 policy 里（见 6.2 的对照表）。Lifecycle 仍可用来做过期清理，
> 但它与 D6/D9 的取舍无关。

> ⚠️ **反过来，S3 协议侧现在真正需要注意的是「密钥类文件可以写进桶」**（6.2 的那条缺口）：
> 运维侧**没有**桶级手段能补上它（S3 / OSS 的策略条件里都没有「后缀必须是什么」这类条件），
> 只能靠 ① 客户端 `partitionFiles` 过滤 ② `complete` 的校验 12（发现即删除+拒绝）。
> 换云评估时要**显式接受**这条差异，不要以为「AWS / 阿里云更严格所以没问题」。

> ⚠️ **CORS 与桶权限是两件不同的事**：CORS 是**浏览器侧**的准入，Bucket Policy / RAM 策略是
> **服务端侧**的授权。只看服务端日志会看到「请求根本没到」，很容易误判成凭证签发错了 ——
> 所以漏配 CORS 的表现（预检失败、`init` 却成功）写进表里备查。
>
> ⚠️ **`AWS_S3_ENDPOINT` 指向 MinIO / R2 时同样要配这两项**，但 `Object Ownership` 在非 AWS 实现上
> 可能没有对应开关（比如 MinIO 用匿名策略替代），部署时要显式确认。
> `aliyun-oss` **没有**自定义端点变量（端点由 region 派生），不需要配 `AWS_S3_ENDPOINT`。

### 6.10 本地开发降级 —— **本期不做**

> **已定：本期不实现本地降级模式。**
>
> `.env` 未配置 COS 时**没有**"写到本地"的退路：`init` / `complete` 直接返回
> `10414`「对象存储未配置」。本地开发请直接配一个测试桶。
>
> **为什么不做**：要额外装 `@nestjs/serve-static` 与 `@types/multer`
> （目前不在 `package.json` 里，见 `s00` 第十节），还要维护一条与生产隔离的
> 本地写入分支。而它的失败方式——文件写到了本地而不是 COS——**比直接报错
> 更难排查**。
>
> **原始设计（将来若要做）**，保留备查：
>
> - `init` 返回指向本地 `POST /api/admin/upload/local-dev` 的地址
> - 该接口用 multer 的 `diskStorage` 写入 `./storage/hls/{dramaId}/{episodeId}/`
> - `main.ts` 用 `ServeStaticModule` 托管该目录
> - **`complete` 的校验逻辑完全复用**，只是把 `ListObjects` 换成 `fs.readdir`
> - 降级代码必须与生产路径隔离，且**生产环境若检测到降级模式必须拒绝启动**
>
> 这与 `s00` 11.1 是同一件事，改动时两处要同步。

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
③ 客户端并发直传整个集目录到 prefix（**⚠️ 过滤掉 `*.key`**）
④ POST /api/admin/upload/episode/complete
   { uploadToken, key? }                          ← key 仅加密产物需要（见 3.4.3）
                                                  → 校验通过，mediaStatus = READY
⑤ POST /api/admin/content/episodes/submit { ids: [88] }
                                                  → auditStatus = PENDING，进入审核队列
```

> ⚠️ **`s01-upload` 的 `init` 绝不创建剧集记录。** 两个入口都建行会撞
> `UNIQUE(dramaId, epNo)`，且 `epNo` 的分配逻辑会分散在两处。

### 6.12 密钥的存储与下发 ⚠️（本模块与 `c05-play` 的分界）

#### 存哪：`drama_episode.hlsKey`（数据库列，不是对象存储）

```prisma
hlsKey Bytes? @map("hls_key") @db.VarBinary(16)   // 16 字节裸密钥；未加密为 null
```

定义、迁移与「为什么放数据库而不是 COS」的完整论证见 **0.1**。要点：

- 密钥与 `videoUrl` **在同一行** → 结构上必然同版本，不需要任何 `{stamp}` 约定
- 与 `mediaStatus = READY` 在**同一个事务**里写（见 6.4）
- 「是否加密」由 `hlsKey IS NOT NULL` **派生**，没有独立的布尔字段

> ⚠️ **`keys/` 前缀整个取消** —— 密钥不进对象存储。早期的
> `keys/{dramaId}/{episodeId}/{stamp}.key` 方案已废弃。
> 连带取消的还有「写密钥的 `{stamp}` 必须取自 `uploadToken.payload.prefix`」
> 这条跨模块不变量 —— 它当初是 `c05-play` 从 `videoUrl` 反推密钥路径的前提，
> 现在没有反推这回事了。
>
> **`CosService` 仍然需要**（读 m3u8、`ListObjects`、删泄漏的 `.key`），
> 但不再用于密钥。

#### ⚠️ 已知残留风险：STS 凭证在 `complete` 之后仍然有效

**STS 临时凭证一旦签发就无法吊销**（COS 的临时密钥没有撤销接口），
有效期固定 30 分钟（见 6.2）。于是有一条**窄但真实**的路径：

```
① init → 上传 → complete（该集变 READY，剧可以提交审核）
② 审核通过
③ 但凭证还在 30 分钟有效期内 —— 创作者可以直接 PutObject
   覆盖 {prefix} 下同名的 index.m3u8 / seg_*.ts
④ 审核看到的内容与最终播放的内容不是同一份
```

**为什么不在本期修**：唯一有效的修法是「服务端在播放/审核时重新校验产物」，
那是一个独立的能力（内容指纹 + 复核点），不是上传模块能自己闭合的。
把 STS 的 `resourcePrefix` 收窄到带版本段的 `{prefix}` **不解决问题** ——
攻击写的就是那个版本目录本身。

**当前的实际暴露面很小**：

- 凭证只有 30 分钟。审核流程跨过 30 分钟就自然失效
- 这个窗口内的写入者**是内容的所有者**（创作者只能写自己的剧），
  不是越权，而是「审核快照可能不等于最终内容」
- `complete` 之后的每一次 `init` 都会被 6.3 的组合表拦住
  （集已 `PENDING`/`APPROVED` → `10415`），所以**不能反复覆盖**，
  只有 init 时那一张凭证的残余有效期

**这条窗口还有第二个用途**：`complete` 内部「列清单」与「读播放列表」
之间也隔着这个窗口 —— 在窗口里把 `{prefix}index.m3u8` 换成一个超大对象，
就能让服务端把它读进内存。**这一条已经修掉了**：读取走
`Range: bytes=0-N`（见校验 1b 的说明），读多少由那次请求自己决定。
两条并在一起看：**只要 STS 凭证还可能有效，服务端对 COS 的每一次读取
都必须自带边界**，不能依赖"刚才列清单时看到的大小"。

**将来要做时的方向**（记在这里避免被当成"已经解决了"）：
`complete` 成功后记录一份产物指纹（`index.m3u8` 的哈希 + 切片总大小），
审核与播放前各核对一次；不一致就拒绝上线并告警。

#### ⚠️ 这套设计成立的前提：不存在「在播会话」

单行存储意味着**重传即覆盖密钥**，旧版本切片的密钥随即永久丢失。
这只有在「重传时没有任何人正在播那一集」时才无害。

**而这个前提由 6.3 保证**：`init` 要求 `auditStatus ∈ {DRAFT, REJECTED}`，
即**从未过审**的剧才允许重传 —— 已过审的内容（无论当前上架与否）一律
`10415`。从未过审 = 从未公开可播 = 不存在在播会话。

> **这是一个跨节的耦合，不是一个孤立结论。**
> 若将来有人放宽 6.3（比如"已上线内容也允许重传，只要先下架"），
> **本节的设计会静默失效**：那个被下架的剧仍有观众手里的播放列表
> 指向旧版本的切片 URL，他们拿到的会是**新**密钥，解密出乱码，
> 而服务端不会报任何错。
>
> 届时的修法是把密钥也版本化（回到 `keys/{stamp}.key` 或加一张表）——
> 也就是说，**6.12 与 6.3 必须一起改，改一个不改另一个就是 bug**。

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

> ⚠️ **`KEY_ENDPOINT` 不是环境变量**，它由 `PUBLIC_BASE_URL` 派生：
> ``const KEY_ENDPOINT = `${PUBLIC_BASE_URL}/api/user/play/key` ``
> （环境变量定义见 `s00` 11.2）。
>
> 早期草稿把它写成**独立**环境变量。那样会存在两个变量各指一个地址、
> 其中一个配错而另一个正常的情况——表现为「播放列表能取到、密钥取不到」，
> 而两处代码看起来都对。收敛成一个基址后，这种不一致不可能发生。

```ts
// c05-play 新增：GET /api/user/play/key/:episodeId?token=...
// 校验 token（短时效、绑定 uid）→ 读 drama_episode.hlsKey（同一行，无版本推导）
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
改写 `EXT-X-KEY` 行。

**字段名就是 `hlsKey`**（不是"如 `hlsKey`"这种待定说法——`c05-play` 已经
直接引用 `ep.hlsKey` 了）。定义与迁移见 **0.1**。

「是否加密」**由 `hlsKey IS NOT NULL` 派生**，没有独立的布尔字段 —— 见 0.1
的理由（两个字段会漂移出「标记为加密但没有密钥」这种坏状态）。
默认 `false`，理由见那一节。

不要靠"m3u8 里有没有那行"在播放期现判——那要求 `c05-play` 每次请求都解析一遍
播放列表，而它本来只需要读一个布尔字段。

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
| `10410` | m3u8 中的切片路径必须是纯文件名 |
| `10411` | m3u8 缺少 `#EXT-X-PLAYLIST-TYPE:VOD` |
| `10412` | m3u8 缺少 `#EXT-X-ENDLIST` |
| `10413` | 无法从 m3u8 解析出时长 |
| `10414` | 对象存储未配置（**当前 driver** 的必填环境变量不齐时调用本模块接口，见 6.10；`tencent-cos` / `aws-s3` / `aliyun-oss` 同码） |
| `10415` | 当前剧集状态不允许上传（见 6.3 的组合表） |
| `10416` | m3u8 是加密的，但请求体未提供密钥材料（见 6.12） |
| `10417` | 请求体提供了密钥，但 m3u8 未加密（不符） |
| `10418` | `EXT-X-KEY` 的 URI 不是占位符 `{KEY_URI}`（工具版本不匹配或配置错误） |
| `10419` | m3u8 里的 IV 与提交的 `ivHex` 不一致 |
| `10420` | 上传清单里出现了 `*.key` 或 `*.manifest.json`（`.key` 是裸密钥；`.manifest.json` 是本地清单、旧版工具里还含密钥。本地切片目录里有它们是正常的，上传端必须过滤掉，见 3.4.1 / 3.4.5） |
| `10421` | 密钥材料非法（不是合法 base64，或解码后不是 16 字节，见 3.4.4） |

> ⚠️ **`10416`–`10421` 的常量名与文案见 0.2**（六个常量都在 0.2，
> 含 `10420`），要成对补进 `EC` 与 `ERROR_MESSAGE`，否则客户端只会收到"操作失败"。
>
> ⚠️ **`10420` 是「一个码管两类文件」**：`*.key`（16 字节裸密钥）与
> `*.manifest.json`（本地清单、旧版工具里还含 `keyBase64`）。所以它的**文案
> 必须同时覆盖两类**（0.2 给出的就是这条覆盖两类的文案），
> **不要**为 `.manifest.json` 再开一个码 —— 两者是同一个事故
> （把密钥材料传上了 CDN 前缀下的桶），拆开只会让「同一个 bug 报两个码」。

**一个已删除的码，以及为什么删：**

| 原码 | 为何删除 |
|---|---|
| ~~`10409`~~「该剧集已上线，不允许重传」 | **它的名字本身就是个陷阱。** 6.3 用整节论证了"按上线与否判断"是错的（`shelfStatus=OFFLINE` 有两种来源，其中一种是"曾过审、被整剧下架联动置离线"，那种**绝不能放行重传**）。留着这个码名，会诱导实现者按 `shelfStatus` 去判——那正是绕过审核漏洞的根源。状态违规**一律用 `10415`** |

> **`10414` 一度也被删过，现已恢复。** 当时删它的理由是"无 COS 时走 6.10 的
> 降级模式、不报错，所以不可达"。但**降级模式本期不做**（见 6.10），
> 于是"未配置 COS"重新成为一个真实可触发的状态：本地开发没配桶就调 `init`，
> 应当得到一条可读的业务错误（`10414`），而不是 500。
>
> 记录这次反转是因为它演示了一个模式：**一个码"不可达"往往依赖于另一个设计
> 决策**。删码时要连带检查它的前提是否会长久成立。

## 八、验收标准

- [ ] 创作者 A 用创作者 B 的 `episodeId` 调 `episode/init` 返回 `10408`
- [ ] **创作者 A 用创作者 B 的 `episodeId` 调 `episode/complete` 返回 `10408`**（横向越权）
- [ ] **`ADMIN` 角色调 `episode/init` 返回 `20102`**
- [ ] **剧处于 `PENDING` 时调 `episode/init` 返回 `10415`**（防绕过整剧锁定）
- [ ] **剧已上线且该集 `ONLINE` 时调 `episode/init` 返回 `10415`**
- [ ] 拿到的临时凭证**只能写** `hls/{dramaId}/{episodeId}/*`，写其他前缀被 COS 拒绝
- [ ] **❗三条 `condition` 逐条验（本次加固的核心，缺一条就是一个真洞）** ——
      全部用**拿到的临时凭证**发请求：
      - [ ] 普通 PUT → **成功**（这是基线；`x-cos-acl` 那条若误写成
            `string_equal`，**这一步就会 403**，所以必须最先跑）
      - [ ] 带 `x-cos-acl: public-read` → **403**（否则能把对象改成公有读，
            **绕开「私有桶 + 签名」整个模型，且过期也吊销不掉**）
      - [ ] 带 `x-cos-grant-read: id="qcs::cam::anyone:anyone"` → **403**
            （否则能把对象读权限授予任何人）
      - [ ] 传一个 > 64 MB 的对象 → **被拒**（`cos:content-length` 是
            **服务端硬限**，与客户端申报的 `size` 无关）
- [ ] 临时凭证**不能删除**对象（尝试 `deleteObject` 被拒）
- [ ] 临时凭证**不能读取**对象（尝试 `getObject` 被拒）
- [ ] ⚠️ **分片上传不再支持**：改用 `cos-js-sdk-v5` 的 `uploadFile`（它默认
      `SliceSize` 1MB，会把每个切片拆成分片）→ **403**。客户端必须用单对象的
      `putObject`。这是删掉三个 `Multipart*` 的**有意代价**（见 6.2）——
      分片会让 `cos:content-length` 的大小上限形同虚设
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

- [ ] 加密产物上传后 `complete` 返回 `READY`，且 `drama_episode.hlsKey` **不为 NULL**（16 字节）
- [ ] 不加密产物上传后 `complete` 返回 `READY`，且 `hlsKey` **为 NULL**
- [ ] 加密产物**不带** `key` 调 `complete` → `10416`
- [ ] 未加密产物**带着** `key` 调 `complete` → `10417`
- [ ] 把 m3u8 里的 `URI="{KEY_URI}"` 改成绝对地址 → `10418`
- [ ] 把 m3u8 里的 `IV=` 改一个字符 → `10419`
- [ ] **上传端正确过滤**：选中一个含 `<videoId>.key` 的切片目录上传 →
      COS 前缀里**没有** `.key` 对象，且 `complete` 返回 `READY`
- [ ] **❗COS 层就写不进去**（防线的第一道，见 3.4.1）：拿临时凭证直接
      PUT 这些 key → **全部 403**，且 `ListObjects` 核实**一个都没落盘**：
      `{prefix}<videoId>.key`、`{prefix}x.manifest.json`、
      `{prefix}sub/x.key`（子目录）、`{prefix}movie.mp4`、`{prefix}other.m3u8`
      同时确认**正常产物仍能传**：`{prefix}{stamp}/seg_0000.ts` 与
      `{prefix}{stamp}/index.m3u8` → 200（**这条必须先跑** ——
      resource 白名单写错的表现就是「所有上传都 403」）
- [ ] **兜底闸仍然活着**（纵深防御）：对**凭证之外**写入的 `.key`
      （模拟历史遗留或运维带外操作）→ `complete` 返回 `10420`。
      ⚠️ 要写进**当前版本目录** —— 校验 12 的 `ListObjects` 只看那里；
      写进同集其它版本目录列不到（那正是防线① 要覆盖的缺口，见 6.2）
- [ ] **`.manifest.json` 走同一条闸**：同上 → `10420`，
      且它**被删掉**（不能只拒绝、留在桶里）——
      它是本地清单、不属于产物集；旧版工具产出的清单里还含 `keyBase64`，
      留着与 `.key` 泄漏是同一个事故
- [ ] **图片场景的凭证能写图片**（回归：白名单曾写死成切片后缀，
      见 0.3）：拿 `drama_cover` 的凭证 PUT `cover/{adminId}/x.jpg` → **200**；
      同一张凭证 PUT `cover/{adminId}/x.key` / `x.mp4` → **403**
- [ ] 提交长度不是 16 字节的密钥 → `10421`（并在消息里说明期望长度）
- [ ] 提交非 base64 的密钥 → `10421`
- [ ] **`key` 对象在但 `keyBase64` 整段缺失 → `10416`**（不是 `10001`）——
      这是上传端取密钥失败时最真实的形态
- [ ] `ivHex` 缺失 → `10419`（不是 500、不是 `10001`）
- [ ] **m3u8 里出现两条 `EXT-X-KEY` → `10407`**（密钥轮换产物）
- [ ] **播放列表一个切片都不引用 → `10407`**（不能置 `READY` 而 `segmentCount = 0`）
- [ ] **m3u8 里的切片名含 `../` 或 `/`** → 改写下发时抛错，不签出跨目录的 URL
      （`rewritePlaylist` 自己校验，不假设上游把关 —— 见 `c05-play` §5.3）
- [ ] 切片名含 `\`（`sub\seg_0000.ts`）→ `10410`
- [ ] 一条 `#EXTINF` 解析不出正数 → `10413`（不能跳过它继续累加）
- [ ] **`index.m3u8` 超过 2 MB → `10407`，且服务端没有把它整个读进内存**
- [ ] **整个桶里不存在任何 `*.key` 对象**（`ListObjects` 全量搜一遍为空）——
      密钥根本不进对象存储（见 0.1、6.12），所以"CDN 直出密钥"这条路径
      在结构上不存在，不靠桶策略兜底
- [ ] 播放时 `GET /api/user/play/key/:episodeId` **不带 token** → `20805`
      （**HTTP 200，不是 403**——本项目的契约是"业务失败恒为 200"，
      框架级 401/403 会被过滤器压成 code `20003`/`20102`，见 `s00` 5.2。
      验收脚本要判 `code`，不要判 HTTP 状态码）
- [ ] 播放时密钥端点返回的**恰好是 16 字节**（`Content-Length: 16`）
- [ ] **重传（换密钥）后 `hlsKey` 被覆盖为新密钥**，同一行里查不到旧密钥
- [ ] ⚠️ **耦合断言**：重传只可能发生在**从未过审**的剧上
      （`auditStatus ∈ {DRAFT, REJECTED}`，见 6.3）——
      即不存在「内容公开可播 → 重传」的路径。**这是"密钥放 DB 单行"
      能成立的全部理由**：没有公开流量，就没有"在播会话拿到被覆盖的密钥"。
      若哪天放宽 6.3 允许重传已过审内容，本节需重新评审（见 6.12）
- [ ] **生产环境缺该 driver 的必填配置时，服务启动失败**（`assertProductionConfig`）——
      本期**没有**本地降级模式（见 6.10），所以这些变量缺失不是"少个功能"，
      而是上传模块整个不可用。三组必填（`s00` 11.2）：`tencent-cos` 五项 /
      `aws-s3` 四项 / `aliyun-oss` 四项（`ALIYUN_OSS_*`）
      ⚠️ **`STS_SECRET_ID/KEY` 不在这条里** —— 它们缺省回退到 `COS_*`（见 0.3），
      且只有 `tencent-cos` 会签发 STS。
      列成必填会让「只用一把密钥」的部署生产起不来，而那是**合法配置**。

## 九、待确认

1. ~~**离线工具由谁开发、什么时候能就绪？**~~ **已就绪**：`hls_tool`
   （同仓库 `../hls_tool`），macOS + Windows 桌面程序，T1–T12 已实现、
   256 个自动化用例全过。它的输出契约见第三节，双方已对齐。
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
   **密钥不适用"保留"一说** —— DB 里每集只有一行，重传即覆盖，
   旧切片与旧密钥的对应关系随之丢失；但那些切片已经没有任何引用指向它们
   （见 6.12）。
5. ~~**密钥存 COS 还是加表？**~~ **已定（2026-09-29）：都不建表，
   存 `drama_episode.hlsKey` 一列**（见 0.1）。COS 独立前缀方案已废弃 ——
   它在 `videoUrl` 与密钥之间造了一条需要两边永远一致的 `{stamp}` 约定，
   而单行存储让两者**结构上必然同版本**。顺带取消了播放热路径上的一次
   对象存储往返。
6. **⬜ 旧版本切片的清理任务（本期明确不做，待办）**

   6.7 与 6.12 原先都承诺"由定时任务在 7 天后清理"。**本期不做**，
   理由见 6.7 的说明（`ScheduleModule` 未注册、任务无规格、
   误删在用版本会中断正在播放的会话）。

   **后果**：存储只增不减。重传次数越多，`hls/{dramaId}/{episodeId}/` 下的
  历史 `{stamp}` 目录越积越多。**密钥不在此列**（DB 单行，重传即覆盖）。

   **将来要做时，规格至少要包含**：
   - 触发方式与频率；开关（能否单独关闭）
   - 枚举范围：按 `hls/{dramaId}/{episodeId}/` 列出 `{stamp}` 目录
   - **安全条件（最关键）**：`stamp` 不等于任何**仍被引用**的版本 ——
     至少要排除 `drama_episode.videoUrl` 当前指向的那个
   - **不要碰 `drama_episode`**：本任务只删 COS 对象。早期设计里那条
    「密钥必须与切片同批次清理」的次序约束随密钥入库一并作废 ——
    现在删切片不会影响任何密钥的可用性
   - 失败处理与幂等：部分删除失败怎么办、重跑是否安全
   - 清理前是否需要先确认没有活跃播放会话（以及怎么确认）
7. ~~**6.10 的本地降级模式是否在本期范围内？**~~ **已定：本期不做**（2026-09-29）。

   连带影响：不装 `@nestjs/serve-static` / `@types/multer`；
   `COS_BUCKET` 为空时接口返回 `10414`（该码因此**恢复**，见第七节的说明）。
