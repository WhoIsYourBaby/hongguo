# s01 · UploadModule（共享 · 切片上传 + COS 直传）

> 目录 `src/modules/shared/upload/` · **C 端与 B 端共用**
> 存储：**腾讯云对象存储（COS）**
> **服务端不做转码** —— 切片由创作者用离线工具生成

## 零、⚠️ 施工前必须同步的代码资产

**这一节列的不是"本模块的代码"，而是"本模块开工前必须先落到主干上的东西"。**
不先做这三件，下面的实现会编译不过。

### 0.1 Prisma 迁移：加 `drama_episode.mediaEncrypted`

本模块要**写**这个字段（见 6.12），`c05-play` 要**读**它（决定要不要改写
`EXT-X-KEY` 行），但**当前 `prisma/schema.prisma` 的 `DramaEpisode` 里没有它**。

在 `model DramaEpisode` 里、紧挨 `mediaStatus` 加（语义相邻）：

```prisma
/// 该集切片是否做了 AES-128 加密。由 s01-upload 的 complete 依据
/// 「m3u8 里有没有 EXT-X-KEY」写入；c05-play 据此决定是否改写密钥行
mediaEncrypted Boolean @default(false) @map("media_encrypted")
```

迁移流程**照 `00-OVERVIEW` 第八节走**（远程 MySQL 账号没有全局 CREATE 权限，
`prisma migrate dev` 用不了）：

```bash
# 1. 生成迁移 SQL（时间戳自取）
npx prisma migrate diff --from-config-datasource \
  --to-schema prisma/schema.prisma --script \
  -o prisma/migrations/$(date +%Y%m%d%H%M%S)_add_media_encrypted/migration.sql

# 2. 应用
npx prisma migrate deploy

# 3. 重新生成客户端
npm run db:generate
```

**为什么默认值是 `false` 而不是 `true`**：默认 `false` = "未加密"。万一
`complete` 漏写了这个字段，`c05-play` 就不会去改写 `EXT-X-KEY` 行，
但它随后会命中 `out.includes('{')` 的守卫并抛 **`20807`** ——
**播放列表根本不会返回给播放器**，是在服务端就报出来的**响亮失败**
（见 `c05-play` 5.3）。若默认 `true`，漏写会让未加密的集被当成加密的，
`c05-play` 去找一个不存在的密钥，错误离原因更远。
**不要为了"看起来更安全"改成 `true`。**

> ⚠️ **别把这里的描述当成"播放器会拿到字面量 `{KEY_URI}` 然后失败"。**
> 那样理解的话，实现者可能就不写那个 `includes('{')` 守卫了 ——
> 而**那个守卫才是让失败在服务端可见的东西**。没有它，播放列表会带着
> 未替换的占位符返回，失败点被推到播放器，排查成本高一个数量级。

> 存量数据都是未加密的，`false` 对它们是正确值。

### 0.2 `error-code.ts`：补 5 个常量

`src/common/constants/error-code.ts` 的 s01 区间**目前止于 `10415`**。
本模块要用 `10416`–`10421`，**码值与文案要成对补进 `EC` 和 `ERROR_MESSAGE`**：

```ts
// ── src/common/constants/error-code.ts，EC 对象内、10415 之后 ──
KEY_MATERIAL_REQUIRED: 10416,
KEY_MATERIAL_UNEXPECTED: 10417,
KEY_URI_NOT_PLACEHOLDER: 10418,
KEY_IV_MISMATCH: 10419,
KEY_FILE_IN_SEGMENT_DIR: 10420,
KEY_MATERIAL_INVALID: 10421,
```

```ts
// ── ERROR_MESSAGE 内，与上面一一对应 ──
[EC.KEY_MATERIAL_REQUIRED]: 'm3u8 是加密的，但未提供密钥材料',
[EC.KEY_MATERIAL_UNEXPECTED]: '未加密的产物不应提交密钥',
[EC.KEY_URI_NOT_PLACEHOLDER]: 'EXT-X-KEY 的 URI 必须是占位符 {KEY_URI}',
[EC.KEY_IV_MISMATCH]: 'm3u8 里的 IV 与提交的 ivHex 不一致',
[EC.KEY_FILE_IN_SEGMENT_DIR]: '切片目录里不允许出现 .key 文件',
[EC.KEY_MATERIAL_INVALID]: '密钥材料非法（需为标准 base64 的 16 字节）',
```

> ⚠️ **两边都要加。** 只加 `EC`，`BizException` 能编译，但
> `ERROR_MESSAGE[code] ?? '操作失败'` 会让客户端收到"操作失败"；
> 只加 `ERROR_MESSAGE`，则 `error-code.spec.ts` 的「孤儿文案」断言会红
> （`EC` 与 `ERROR_MESSAGE` 必须一一对应，spec 还校验区间归属）。

### 0.3 `CosService`：本模块新建，`c05-play` 复用

本模块要「用服务端自己的密钥读 m3u8 / `ListObjects` / 写 `keys/` 对象」（见 6.1、6.4、6.12），
`c05-play` 也要读 m3u8 与密钥。**两处不要各起一个 COS 客户端**——那样会变成
两份 SDK 初始化、两份错误处理、两份桶配置，迟早漂移。

在 `src/common/storage/cos.service.ts` 新建（目录规划见 `s00` 第二节），
由 `@Global` 的 `CommonModule` 导出。两个模块直接注入即可，
**`c05-play` 不需要 import 本模块**。

至少暴露：`getObject(key): Promise<Buffer>` / `listObjects(prefix)` /
`putObject(key, buf)`。无 `COS_BUCKET` 时的降级行为见 6.10。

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
        └─→ 生成 {集目录}/ index.m3u8 + seg_0000.ts + seg_0001.ts + ...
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
`complete` 的请求体（见 3.4.3），落到 COS 的独立前缀 `keys/`（见 6.12）。

原因没有变：切片走的是 **CDN 签名 URL**（见 `c05-play` 5.3），密钥走的是
**服务端的按用户鉴权端点**。这是两层独立防护。如果密钥躺在切片前缀下，
凡能拿到切片签名 URL 的人就能用同样的方式拿到密钥——两层塌成一层。

**因此"排除 `*.key`"是上传端的显式义务，由两道防线保证：**

| # | 防线 | 位置 | 失败表现 |
|---|---|---|---|
| ① | **上传端过滤 `*.key`** | 浏览器（`cos-js-sdk-v5` 直传前筛文件清单） | 无——这是唯一真正的防线 |
| ② | 服务端 `10420` 兜底 | `complete` 的文件清单校验（6.4 校验 #12） | `complete` 失败，返回 `10420` |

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
| 目录里**不得**出现 `*.key` 文件 | 说明**上传端漏了过滤**（密钥落在本地切片目录里是正常的，传上来才是事故）——见 3.4.1 |

服务端在 `complete` 时校验前两条；第三条在文件清单里顺带检查。

#### 3.4.5 ⚠️ 密钥材料怎么到达 `complete`（契约里最容易漏的一跳）

**问题**：密钥的原始字节在**创作者本机**（切片目录里的 `<videoId>.key`），
而上传动作发生在**浏览器**里。浏览器读不到本机文件系统上的任意路径
（同源策略），所以密钥不能"自动"跟着切片走。

> **2026-09-29 起有两条可行的路**（见 3.4.1 的变更说明）：密钥现在就在
> 上传端已经选中的那个切片目录里，所以浏览器**可以直接读它**；
> 而 `keyBase64` 这条路仍然有效。本节描述的是后者。
> 前者若被采用，`keyBase64` 就可以从 manifest 里删掉——
> 那是一次跨文档的契约变更，**尚未定案**（工具的 `docs/open-questions.md` A5）。

**解法：`manifest.json` 携带密钥材料，上传端读它。**

工具的 `<集名>.manifest.json`（切片目录的**兄弟文件，不上传**——注意文件名带源视频的名字，不是裸的 `manifest.json`）现在是：

```jsonc
{
  "videoId": "3f2a9c1e-...",     // 溯源用；COS 里的文件名是 {stamp}.key，不是它
  "keyPath": "/Users/.../video/3f2a9c1e-....key",  // 本机路径（切片目录内），仅供溯源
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

两端的通用凭证接口。**响应形状与 `episode/init` 的 `credentials` 保持一致**——
三处字段名必须一样，否则前端要写三套解析。

```jsonc
// 请求（两端同形）
{
  "scene": "drama_cover",
  "contentType": "image/jpeg",     // ← 声明字段，见上
  "size": 1048576                  // ← 字节
}
// → { "code": 0, "data": {
//     "prefix": "cover/42/",                        // ← 见 scene 表的「写入前缀」
//     "region": "ap-guangzhou",
//     "bucket": "hongguo-media-1300000000",
//     "credentials": {
//       "tmpSecretId": "...", "tmpSecretKey": "...", "sessionToken": "...",
//       "expiredTime": 1790000000                    // 30 分钟
//     },
//     "publicUrl": null            // 该场景有公开访问域名时给出，否则 null
//   } }
```

### `GET /admin/upload/episode/:id/status`

```jsonc
// → { "code": 0, "data": {
//     "episodeId": 88,
//     "mediaStatus": "READY",       // PENDING | UPLOADING | READY | INVALID
//     "mediaEncrypted": true,       // ← 见 0.1 与 6.12
//     "segmentCount": 18,
//     "durationMs": 108000,
//     "videoSize": 15728640,
//     "updatedAt": "2026-09-29T10:00:00.000Z"
//   } }
```

权限与归属校验同 `init`（不属于当前创作者 → `10408`）。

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
>
> ⚠️ **`mediaEncrypted` 目前不在 schema 里**，要先做 0.1 的迁移。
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
| **12** | **文件清单里不得出现 `*.key`**（密钥在本地切片目录里是正常的，**传上来才是事故**——这是上传端漏过滤的兜底闸，见 3.4.1） | `10420` |
| **13** | **密钥材料本身合法**：`keyBase64` 能按标准 base64 解开、**解码后恰好 16 字节** | `10421` |

> ⚠️ **校验 11 必须做归一化再比**：m3u8 里是 `IV=0x<32 位小写 hex>`
> （`0x` 由 ffmpeg 自动加），而提交的 `ivHex` 是 **32 位裸 hex、无前缀**
> （工具侧的 `HlsKey.ivHex` 恒为小写无前缀）。天真实现拿
> `"0x a485…" == "a485…"` 比会**永远失败**。
> 规则：**剥离 `0x` 前缀 + 转小写**后逐字符比较，长度必须都是 32。

> ⚠️ **校验 13 不能省。** 3.4.5 只定义了「字段**缺失**」的两种情形
> （`10416` / `10417`），但「字段在、内容非法」是另一回事 ——
> base64 解不开、或解开不是 16 字节。不在这里拦的话，
> 非法密钥会被原样存进 `keys/`，直到**播放时**才在密钥端点炸出
> 一个非业务错误码的 500（`c05-play` 5.3.1 的长度断言），
> 而那正是验收标准「提交长度不是 16 字节的密钥 → 被拒，
> 并在错误信息里说明期望长度」要求在这里拦下的。
>
> 错误文案要**说清期望**，例如
> `密钥材料非法：解码后应为 16 字节，实际 N 字节`。

> **校验 9–13 是加密相关的**，见 3.4 与 6.12。其中**校验 10 最关键**：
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

**旧版本目录不立即删**（可能有正在播放的会话引用它）。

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
> 密钥同理（见 6.12）—— 切片还在就绝不能删对应的密钥。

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

**必须带 `{stamp}`**：见 6.7，重传换前缀后旧版本的切片**永久保留**（本期不做
清理），正在播放的会话随时可能还在引用它。如果密钥被就地覆盖，
**那些会话会立刻解不开**——这是很容易漏的一点。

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

> ⚠️ **`KEY_ENDPOINT` 不是环境变量**，它由 `PUBLIC_BASE_URL` 派生：
> ``const KEY_ENDPOINT = `${PUBLIC_BASE_URL}/api/user/play/key` ``
> （环境变量定义见 `s00` 11.2）。
>
> 早期草稿把它写成**独立**环境变量。那样会存在两个变量各指一个地址、
> 其中一个配错而另一个正常的情况——表现为「播放列表能取到、密钥取不到」，
> 而两处代码看起来都对。收敛成一个基址后，这种不一致不可能发生。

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
改写 `EXT-X-KEY` 行。

**字段名就是 `mediaEncrypted`**（不是"如 `mediaEncrypted`"这种待定说法——
`c05-play` 已经直接引用 `ep.mediaEncrypted` 了）。定义与迁移见 **0.1**。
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
| `10414` | 对象存储未配置（`COS_BUCKET` 为空时调用本模块接口，见 6.10） |
| `10415` | 当前剧集状态不允许上传（见 6.3 的组合表） |
| `10416` | m3u8 是加密的，但请求体未提供密钥材料（见 6.12） |
| `10417` | 请求体提供了密钥，但 m3u8 未加密（不符） |
| `10418` | `EXT-X-KEY` 的 URI 不是占位符 `{KEY_URI}`（工具版本不匹配或配置错误） |
| `10419` | m3u8 里的 IV 与提交的 `ivHex` 不一致 |
| `10420` | 上传清单里出现了 `*.key` 文件（密钥在本地切片目录里是正常的，上传端必须过滤掉它，见 3.4.1） |

> ⚠️ **`10416`–`10420` 的常量名与文案见 0.2**，要成对补进
> `EC` 与 `ERROR_MESSAGE`，否则客户端只会收到"操作失败"。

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
- [ ] **上传端正确过滤**：选中一个含 `<videoId>.key` 的切片目录上传 →
      COS 前缀里**没有** `.key` 对象，且 `complete` 返回 `READY`
- [ ] **兜底闸仍然活着**：**不**过滤 `.key` 直接上传（模拟上传端漏了这条）→ `10420`
- [ ] 提交长度不是 16 字节的密钥 → 被拒（并在错误信息里说明期望长度）
- [ ] 控制台看不到任何 `keys/` 前缀的文件被 CDN 直出
- [ ] 播放时 `GET /api/user/play/key/:episodeId` **不带 token** → `20805`
      （**HTTP 200，不是 403**——本项目的契约是"业务失败恒为 200"，
      框架级 401/403 会被过滤器压成 code `20003`/`20102`，见 `s00` 5.2。
      验收脚本要判 `code`，不要判 HTTP 状态码）
- [ ] 播放时密钥端点返回的**恰好是 16 字节**（`Content-Length: 16`）
- [ ] 重传后旧版本仍在播放的会话**仍能取到旧密钥**（版本化密钥生效，见 6.12）
- [ ] 生产环境误配降级模式时，服务启动失败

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
   **密钥同理**（见 6.12）——旧版本的密钥必须跟着旧切片一起保留，
   否则正在播放的会话会中途解不开。
5. **密钥存 COS 还是加表？**（见 6.12）MVP 取 COS 独立前缀方案，
   理由是零 schema 迁移、版本化语义天然成立。若将来播放路径的延迟成为瓶颈
   （每次播放列表请求要多一次对象存储往返），再考虑迁到表。
6. **⬜ 旧版本切片与密钥的清理任务（本期明确不做，待办）**

   6.7 与 6.12 原先都承诺"由定时任务在 7 天后清理"。**本期不做**，
   理由见 6.7 的说明（`ScheduleModule` 未注册、任务无规格、
   误删在用版本会中断正在播放的会话）。

   **后果**：存储只增不减。重传次数越多，`hls/` 与 `keys/` 下的历史版本越积越多。

   **将来要做时，规格至少要包含**：
   - 触发方式与频率；开关（能否单独关闭）
   - 枚举范围：按 `hls/{dramaId}/{episodeId}/` 列出 `{stamp}` 目录
   - **安全条件（最关键）**：`stamp` 不等于任何**仍被引用**的版本 ——
     至少要排除 `drama_episode.videoUrl` 当前指向的那个
   - 密钥必须与切片**同批次**清理：先删切片后删密钥，中间崩溃会留下孤儿密钥
     （无害）；反过来则会让还没删掉的切片播不了（有害）
   - 失败处理与幂等：部分删除失败怎么办、重跑是否安全
   - 清理前是否需要先确认没有活跃播放会话（以及怎么确认）
7. ~~**6.10 的本地降级模式是否在本期范围内？**~~ **已定：本期不做**（2026-09-29）。

   连带影响：不装 `@nestjs/serve-static` / `@types/multer`；
   `COS_BUCKET` 为空时接口返回 `10414`（该码因此**恢复**，见第七节的说明）。
