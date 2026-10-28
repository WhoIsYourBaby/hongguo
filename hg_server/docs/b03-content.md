# b03 · AdminContentModule（toB 内容管理）

> 前缀 `/api/admin/content` · 目录 `src/modules/admin/content/`
> 角色：`CREATOR`（仅自己的作品）/ `ADMIN` / `SUPER_ADMIN`

## 零、⚠️ 施工前必须同步的代码资产

本模块的几条核心规则**依赖当前 schema 里没有的东西**。先做完这一节再写业务代码，
否则会出现「按文档实现但行为不对」——而且很难归因到缺了前置。

### 0.1 Prisma 迁移：`drama_episode.approvedAt`

```prisma
/// 该集**首次审核通过**的时间。只写一次，此后永不修改、永不回退。
///
/// ⚠️ 存在的理由：`auditStatus` 会被 b07 的举报处置改写
/// （`OFFLINE_EPISODE` → `REJECTED`），于是「这一集曾经播出过」这个事实
/// 在 `auditStatus` 上**丢失了**。一个被举报下架、有用户付费和观看记录的集，
/// 会变得和「从未过审的增量集」一模一样。
///
/// ⚠️ **它只用于「删除」保护（5.12 链①），不用于「能否换片」。**
/// 换片的判据是「集当前是否离线」（见 5.1）—— 产品决策是
/// 「集下线后创作者可以换片，换完重审才能上线」，所以已播出的集**可以**换。
/// 而删除没有审核兜底（用户付费拿到的集会直接消失），所以一律拒绝。
/// **两个问题的答案故意不同。**
///
/// ⚠️ 2026-10 起链① 是**两条判据**（`approvedAt` 非空 **或** `auditStatus
/// = 'APPROVED'`）—— `approvedAt` 仍是那条「不可变历史事实」的证据，
/// 详见 5.12。
approvedAt DateTime? @map("approved_at")
```

**与 `drama.publishedAt` 是同一个模式**：用**不可变的历史事实**表达
「曾经上线过」，而不是用可变的当前状态。§5.1 硬规则 2 的定价锁定
（`publishedAt`）已经这么做了，本字段是它在剧集粒度上的对应物。

写入点只有一处：`b04-audit` 的 `approve` 分支，用
`approvedAt: ep.approvedAt ?? new Date()`。

> ⚠️ **为什么必须带 `??`**：字段的语义是「**首次**审核通过」，重复通过时
> 覆盖它就名不副实了。而 `approvedAt` 是「这一集播出过」这个事实的唯一载体
> （删除保护依赖它），**一个会被刷新的时间戳撑不起「历史事实」这个角色**。
> 将来要统计「这一集从过审到上线隔了多久」之类也要靠它。
>
> （早期草稿把这句写成「否则会污染 `c03` 的新剧榜排序」—— **不成立**：
> 新剧榜按 `drama.publishedAt` 倒序，与集的 `approvedAt` 无关。）

迁移命令见 `s01-upload` 0.1（同一套 `migrate diff` + `migrate deploy` 流程）。

### 0.1.1 ⚠️ `approvedAt` 的写入端：只有 `b04-audit` 一处要改

**`approvedAt` 是本次 review 新引入的字段 —— 它现在只存在于本文档里。**
`grep -rn approvedAt docs/ src/ prisma/ test/` 除本文档外**零命中**。
只加字段、不改写入端，它会**恒为 `null`**，5.12 链① 静默失效。

**写入端只有一处**（下面 ①）—— 集变 `APPROVED` 的唯一来源就是 `b04` 的审核通过。

> **读取端不需要改任何代码。** 本文档上一版曾把 `s01-upload` 列为「第二端」，
> 那是基于「已播出内容一律不许换片」的旧设想。产品决策改成
> 「集离线即可换片」之后，**s01 现行判据已经足够**（见 ②）—— 一行都不用动。

#### ① 写入端：`b04-audit` 的 approve 分支

`b04-audit.md` 的审核事务（当前是）：

```ts
data: approve
  ? { auditStatus: 'APPROVED', shelfStatus: 'ONLINE', auditRemark: null }
  : { auditStatus: 'REJECTED', shelfStatus: 'OFFLINE', auditRemark: dto.remark },
```

要改成**逐集**写 `approvedAt`：

```ts
// ⚠️ 不能用 updateMany 批量写 `approvedAt: new Date()` ——
//    那会把"重复通过"的集也刷新成今天，污染 c03 的新剧榜。
//    改成先取出各集的 approvedAt，逐集 update：
for (const ep of eps) {
  await tx.dramaEpisode.update({
    where: { id: ep.id },
    data: approve
      ? { auditStatus: 'APPROVED', shelfStatus: 'ONLINE', auditRemark: null,
          approvedAt: ep.approvedAt ?? new Date() }
      : { auditStatus: 'REJECTED', shelfStatus: 'OFFLINE', auditRemark: dto.remark },
  });
}
```

（`eps` 的查询要 `select` 出 `approvedAt`。批量接口的往返次数不是问题 ——
一次审核通常几十集，且本来就在逐集写 `drama_audit_log`。）

#### ② 执行端：`s01-upload` —— **不需要改**（已核对）

**真正拦住"替换视频"的代码在 s01，不在本模块**（见 5.1 的说明）。
核对结论：`upload.service.ts` 的 `assertUploadable`（init 与 complete 共用）与 5.1 的判据
**是同一句话**（不是"恰好安全"），所以一个字都不用动：

```ts
if (dramaAudit === PENDING) → 10415                       // ①
if (episodeAudit ∈ {APPROVED, PENDING}) → 10415           // ②
```

逐条对上 5.1 的 `canEditEpisodeContent`：

| 场景 | 集 `auditStatus` | 剧 `auditStatus` | s01 行为 | 5.1 判据 | 一致？ |
|---|---|---|---|---|---|
| **首次投稿被驳回**（最常见） | `REJECTED` | `REJECTED` | 放行 | 可改 | ✅ |
| 增量集（剧在架） | `DRAFT` | `APPROVED` | 放行 | 可改 | ✅ |
| **被举报下架的集**（剧在架） | `REJECTED` | `APPROVED` | 放行 | 可改 | ✅ 产品决策 |
| 撤回后返工 | `DRAFT` | `DRAFT` | 放行 | 可改 | ✅ |
| **整剧下架未撤回 + 未过审的集** | `DRAFT`/`REJECTED` | `APPROVED` | 放行 | 可改 | ✅ |
| **整剧下架未撤回 + 已过审的集**（联动置 `OFFLINE`） | `APPROVED` | `APPROVED` | `②` 拦 → `10415` | 不可改 | ✅ |
| 审核中 | `PENDING` | `APPROVED` | `②` 拦 → `10415` | 不可改 | ✅ |
| 正常在线 | `APPROVED` | `APPROVED` | `②` 拦 → `10415` | 不可改 | ✅ |

**八行全一致 —— 因为两边的判据是同一句话**
（`集 auditStatus ∈ {DRAFT,REJECTED}` ∧ `剧 auditStatus ≠ PENDING`）。

⚠️ **上一版的核对表少列了两行**（「首次投稿被驳回」与「下架未撤回 + 未过审的集」），
而 5.1 的旧判据恰好在这两行上与 s01 相反 —— 那是本文档本轮修掉的一个**过度拦截**：
「首次投稿被驳回」是最常见的路径，旧判据会让创作者什么都改不了。

**所以 `upload.service.spec.ts` 里那两组用例也都不用改** ——
`剧 APPROVED + 集 REJECTED → 放行`（`:331`）与
`剧 REJECTED + 集 DRAFT → 放行`（`:343`）固化的都是产品决策要的行为。

> ⚠️ 这一节的结论经过修订：本文档**上一版**曾要求给 s01 加第三个判据
> （`approvedAt` 非空且剧非 `DRAFT` 就不许换片），那是基于「已播出内容一律锁定」
> 的旧设想。产品决策改为「集离线即可换、重审才能上线」之后，那个改动就不需要了。
> **`approvedAt` 的作用因此收窄为「删除保护」** —— 见 5.12 链①
> （2026-10 起链① 另有 `auditStatus = 'APPROVED'` 一条判据）。

### 0.2 `error-code.ts`：补常量

```ts
// ── b03-content 区间，20415 之后 ──
ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN: 20416,
EPISODE_HAS_USER_DATA: 20417,
DRAMA_TAXONOMY_INVALID: 20418,
```

```ts
[EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN]: '剧集不存在或无权访问',
[EC.EPISODE_HAS_USER_DATA]: '该剧集已有用户数据（解锁/观看/评论），只能下架不能删除',
[EC.DRAMA_TAXONOMY_INVALID]: '分类或标签不存在',
```

> ### ⚠️ 2026-10 口径变更：`DRAMA_HAS_USER_DATA` 已停用，新增 `DRAMA_DELETE_FORBIDDEN`
>
> ```ts
> // ── 2026-10：剧任何情况下都不允许删除（见 5.9）──
> DRAMA_DELETE_FORBIDDEN: 20424,   // '剧不允许删除，请改用下架'
> ```
>
> `DRAMA_HAS_USER_DATA(20409)` **不再有任何抛出点**（剧级用户数据计数与整条
> 级联删除路径一并删除，见 5.9）。常量与文案**保留**（`error-code.ts` 里已标
> 「已停用」），避免码值被别的模块复用时语义漂移；`ERROR_MESSAGE` 的同步表
> 不做删除。**后续 reviewer 不要把它当"漏接的码"报回来。**

> ### 2026-10-28 新增：`DRAMA_VIP_FREE_EPISODES_EXCEED_TOTAL`（三档定价）
>
> ```ts
> // ── 2026-10-28：VIP 免费截止集数上限（见 5.1 / 5.4）──
> DRAMA_VIP_FREE_EPISODES_EXCEED_TOTAL: 20425,   // 'VIP 免费集数不能超过总集数'
> ```
>
> 消费方只有两处：`PUT /dramas/:id`（更新）与 `POST /dramas/:id/submit`
> （提交审核）；`0 <= vipFreeEpisodeCount <= totalEpisodes`（`total` **现算**）。
> ⚠️ **不复用 `20406`**：两个字段的上限判定会让客户端分不清该改哪个字段；
> ⚠️ **建剧时不校验**（此刻总集数为 0，与 `freeEpisodeCount` 的现状同口径）。
> 契约见 `docs/superpowers/plans/2026-10-28-vip-free-episodes-field.md` §1、§2。

> **`20418` 是把 500 转成业务码的必需步骤**：`drama.category_id` 与
> `drama_tag.tag_id` 都是必填外键，**插入不存在的 id 会撞 `P2003`**
> → 全局过滤器映射成 `90002` + HTTP 500。
>
> ⚠️ 别被 `category_id` 的 **`SET NULL`** 误导 —— 那说的是**删除方向**
> （删分类时把剧的分类清空），**插入时外键照样要存在**。
>
> 尤其要紧：分类/标签的写接口在**批 3**、`tag` 表当前是空的 ——
> 不校验的话，今天任何非空 `tagIds` 都必然 500。

> ⚠️ **`20416` 的常量名不能叫 `EPISODE_NOT_FOUND_OR_FORBIDDEN`** ——
> 那个名字**已经被 s01 占了**（`error-code.ts:27`，值 `10408`，
> 文案恰好也是「剧集不存在或无权访问」）。同名会触发 **TS1117**
> （对象字面量里重复的属性名），`ERROR_MESSAGE` 那边同理；就算有人
> 「聪明地」复用它，后台接口就会返回 `10408` 而不是本文档断言的 `20416`。
> 两个码语义不同：`10408` 是**上传侧**的（`episode/init` 的归属），
> `20416` 是**内容管理侧**的（`PUT/DELETE /episodes/:id`）。
>
> `EC` 与 `ERROR_MESSAGE` 必须成对补，`error-code.spec.ts` 守着这条。

### 0.3 `CosService`：补 `headObject`（封面存在性校验用）

§5.4 的 `20403 请先上传封面` 目前**没有任何东西可判**：封面图没有
`complete` 步骤，服务端手里没有「已上传」的记录。唯一能验真的手段是问 COS。
现有的 `tryGetObject` 会把整个对象读下来（图片可能几 MB），不合适 ——
补一个 `headObject(key): Promise<{ size: number } | null>`（COS `headObject`，
404 时返回 `null`）。

---

## 一、职责边界

**做**：剧与剧集的全生命周期管理、分类/标签维护、运营位（Banner）维护。

**不做**：
- ❌ 审核动作（属于 `b04-audit`，本模块只负责**提交**审核）
- ❌ 文件上传本身（属于 `s01-upload`，本模块消费其产出的 URL）
- ❌ 数据看板（属于 `b08-system`）

## 二、接口清单

### 剧

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/content/dramas` | 全部 | 列表（创作者仅见自己的） |
| GET | `/api/admin/content/dramas/:id` | 全部 | 详情（含剧集） |
| POST | `/api/admin/content/dramas` | **SUPER_ADMIN / CREATOR** | 创建草稿 |
| PUT | `/api/admin/content/dramas/:id` | **SUPER_ADMIN / CREATOR** | 编辑（受状态限制，见 5.1） |
| DELETE | `/api/admin/content/dramas/:id` | **SUPER_ADMIN / CREATOR** | ⚠️ **恒定拒绝（已废弃）** —— 剧不允许删除，一律 `20424`，请改用下架（见 5.9） |
| POST | `/api/admin/content/dramas/:id/submit` | **SUPER_ADMIN / CREATOR** | 提交审核 |
| POST | `/api/admin/content/dramas/:id/withdraw` | **SUPER_ADMIN / CREATOR** | 撤回审核（见 5.5） |
| PUT | `/api/admin/content/dramas/:id/shelf` | **仅超管** | 上架 / 下架（见 5.10） |
| PUT | `/api/admin/content/dramas/:id/sort` | **ADMIN+** | 推荐加权（见下方 ⚠️） |
| PUT | `/api/admin/content/dramas/:id/finish` | **SUPER_ADMIN / CREATOR** | 标记完结 / 连载中（见 5.11） |
| PUT | `/api/admin/content/dramas/:id/free-episodes` | **仅超管** | 调整免费集数（见 5.1 硬规则 3） |

> ⚠️ **ADMIN 对本模块的「内容生产」零写权限**（注意：**运营配置**类有 —— 分类/标签/运营位/推荐加权，见下） —— 建剧、加集、传片、编辑、
> 提交/撤回审核、上下架，全部不含 ADMIN。理由见总览权限矩阵：
> ADMIN 拥有审核权，若同时能建剧传片，就会出现「自己传、自己审」。
>
> **但 ADMIN 可以写分类 / 标签 / 运营位**（见下表）—— 那是纯运营配置，
> 不产生内容，不破坏职责分离。`00-OVERVIEW` 的权限矩阵对这三项明确给了 ADMIN。
>
> ⚠️ **`sort` 不是内容字段，是流量分配权 —— 它归 `ADMIN` / 超管，**
> **绝不给 `CREATOR`。**
>
> 它在 `c04-feed` 的推荐流打分公式里是**唯一的人工项**
> （`score = … + w5 × 人工加权(sort)`）。所以它与 `banner` 同类
> （运营配置），与 `category` / `tag` 一起由 ADMIN 维护；
> **创作者自己调等于给自己加曝光**，必须排除 —— 而且字段一旦对创作者开放，
> 所有人都会拉满，权重直接失效。
>
> 权限串 `drama:sort`（`permissions.ts` 的 `PERM.DRAMA_SORT`）。
> 产品决策 2026-09-30：**ADMIN + 超管**。

### 剧集

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/content/dramas/:id/episodes` | 全部 | 剧集列表 |
| POST | `/api/admin/content/dramas/:id/episodes` | **SUPER_ADMIN / CREATOR** | **新增集（唯一入口）** |
| PUT | `/api/admin/content/episodes/:id` | **SUPER_ADMIN / CREATOR** | 编辑单集 |
| DELETE | `/api/admin/content/episodes/:id` | **SUPER_ADMIN / CREATOR** | 删除集（见 5.12；判据是「从未过审**且**从未播出过」） |
| PUT | `/api/admin/content/dramas/:id/episodes/reorder` | **SUPER_ADMIN / CREATOR** | 批量重排 |
| POST | `/api/admin/content/episodes/submit` | **SUPER_ADMIN / CREATOR** | 增量集提交审核（批量） |

> ⚠️ **带 `episodes/:id`（不带 `dramaId`）的三个接口必须自己做归属校验。**
> `PUT /episodes/:id`、`DELETE /episodes/:id`、`POST /episodes/submit`
> 的路径里**没有 dramaId**，所以 §5.3 那个只服务 drama 查询的 `scopeWhere`
> 覆盖不到它们 —— 条件要**穿过 `drama` 关系**合并进查询（见 5.3 的
> `loadOwnedEpisode`）。漏掉就是跨租户改写：创作者 A 能改、能删、
> 能把 B 的剧集推进审核队列。
>
> ⚠️ **`POST /dramas/:id/episodes` 是创建剧集记录的唯一入口。**
> `s01-upload` 的 `episode/init` **只对已存在的剧集签发上传凭证，不创建记录**
> （见 `s01-upload` 6.3 与 6.11）。两个入口都建行会撞 `UNIQUE(dramaId, epNo)`。

### 分类 / 标签 / 运营位

| 方法 | 路径 | 角色 |
|---|---|---|
| GET/POST/PUT/DELETE | `/api/admin/content/categories[/:id]` | **ADMIN+ 写**，全部可读 |
| GET/POST/PUT/DELETE | `/api/admin/content/tags[/:id]` | **ADMIN+ 写**，全部可读 |
| GET/POST/PUT/DELETE | `/api/admin/content/banners[/:id]` | **ADMIN+ 写**，全部可读 |

> 这三类是**纯运营配置**，不涉及内容生产，所以 ADMIN 可以维护。
> 与「建剧/传片」不同，它不破坏审核的职责分离。

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `drama` | 全生命周期 |
| `drama_episode` | 全生命周期 |
| `drama_tag` | 关联维护 |
| `category` / `tag` / `banner` | CRUD |
| `drama_audit_log` | 提交/撤回时写记录（`episodeId` 外键是 **SET NULL**，删集不会连带删日志 —— 见 5.12） |
| `comment` / `comment_like` / `user_like` | 删集时**只读计数**（作为删除闸门），并在校验通过后做防御性清理 |
| `episode_unlock` / `play_history` | **只读计数**（删除闸门 ④）。永不写入、永不删除 |
| **`admin_operation_log`** | **写**（见 5.16 的审计清单）—— 早期文档漏了这张表，尽管 §5.10 里已经在写它 |

## 四、依赖

- `s01-upload`（拿 `videoUrl`；**`cover` 的值由客户端拼**，见 5.3.1 ——
  s01 没有任何接口返回它）
- `b01-auth`（`AdminAuthGuard` + `@RequireRole`）
- `common/storage/cos.service.ts`（**新增 `headObject`**，封面存在性校验用，见 0.3）
- `common/prisma-error.ts` 的 `retryOnConflict`（`epNo` 分配用，见 5.14）
- `b04-audit` 反向依赖本模块的数据（单向，无循环）
- ⚠️ **`b07-interaction` 会改剧集的 `auditStatus`**（举报下架）——
  它现在也必须调 `recompute`，见 5.15 的调用点表。这是**反向**的信息流，
  不在代码依赖里，靠文档约定。

---

## 五、关键实现要点

### 5.1 ⚠️ 字段可编辑性矩阵（本模块最核心的规则）

剧有 `auditStatus`（审核）和 `shelfStatus`（上下架）两个正交状态。
哪些字段在什么时候能改，是全项目最容易写错的地方：

> ### ⚠️ 先说术语：「已上线」在本文档里指**四种不同的东西**
>
> 这个词不带限定地出现时，读者会各自脑补一个判据 —— 而这四个判据
> 在本模块里**故意不同**。下文一律用精确措辞，**禁止再出现孤立的「已上线」**：
>
> | 措辞 | 判据 | 用在哪 |
> |---|---|---|
> | **曾经上线过** | `drama.publishedAt IS NOT NULL` | 定价永久锁定（硬规则 2） |
> | **该集播出过** | `episode.approvedAt IS NOT NULL` | **删除保护之一**（5.12 链① 的另一条是 `auditStatus = 'APPROVED'`） |
> | **当前在架** | `drama.shelfStatus = 'ONLINE'` | 展示与播放；以及**能否重排** |
> | **该集待审/被驳回** | `episode.auditStatus ∈ {DRAFT, REJECTED}` | **能否换片**（见下）。它与「该集离线」同义 |
>
> 四者会分叉。典型反例：一部**下架 + 撤回**过的剧，`publishedAt` 非空、
> 但 `shelfStatus = OFFLINE`、`auditStatus = DRAFT` —— 它「曾经上线过」
> 却既不「播出过」也不「在架」。用错哪一个都会得出错误结论。

| 字段 / 操作 | DRAFT | PENDING | REJECTED | **在架**（ONLINE） | **下架中** |
|---|---|---|---|---|---|
| `title` / `description` / `cover` | ✅ | 🔒 | ✅ | 🔒 | 🔒 先撤回 |
| `categoryId` / tags | ✅ | 🔒 | ✅ | 🔒 | 🔒 先撤回 |
| **`episodePriceCoin`（定价）** | ✅ | 🔒 | ✅ | 🔒 **永久锁定** | 🔒 先撤回 |
| **`vipDiscount`（会员折扣）** | ✅ | 🔒 | ✅ | 🔒 **永久锁定**（同定价） | 🔒 先撤回 |
| **`vipFreeEpisodeCount`（VIP 免费截止集数）** | ✅ | 🔒 | ✅ | 🔒 **永久锁定**（同定价） | 🔒 先撤回 |
| `freeEpisodeCount` | ✅ 创作者 | 🔒 | ✅ 创作者 | ✅ **仅超管** ᵇ | ✅ **仅超管** ᵇ |
| **新增剧集** | ✅ | 🔒 | ✅ | ✅ | ✅ |
| **替换视频** | ✅ | 🔒 | ✅ | ⚠️ **仅未过审的集** ᵃ | 🔒 见 5.1 的护栏 |
| **删除剧集** | ✅ | 🔒 | ✅ | ⚠️ **仅未过审且未播出过的集** ᵃ | ⚠️ **仅未过审且未播出过的集** ᵃ |
| **删除剧**（整剧） | ❌ | ❌ | ❌ | ❌ | ❌ ⚠️ **任何状态都不允许**（`20424`，只能下架） |
| 重排剧集顺序 | ✅ | 🔒 | ✅ | 🔒 | 🔒 |
| 上下架 | — | — | — | ✅ 仅超管 | ✅ 仅超管 |
| **撤回审核** | — | ✅ | — | ❌ | ✅ |

> **ᵃ 换片与删除的判据不同，两格要分开看：**
>
> | 操作 | 判据 | 为什么 |
> |---|---|---|
> | **替换视频** | 集 `auditStatus ∈ {DRAFT, REJECTED}` 且剧非 `PENDING` | 有审核兜底 —— 改完必须重审才能上线 |
> | **删除集** | 该集 `approvedAt IS NULL` **且** `auditStatus ≠ 'APPROVED'` | 没有兜底 —— 用户付费拿到的集、或已过审的集会直接消失 |
> | **删除剧** | **恒不允许**（`20424`） | 一次性作废整个作品，级联清理会牵连用户数据与举报处置证据（见 5.9） |
>
> 所以「被举报下架的集」**能换片、不能删**（`approvedAt` 非空）；「整剧下架未撤回时被联动置 `OFFLINE` 的集」
> **两个都不能**（换片被 `auditStatus` 拦，删除被 `approvedAt` / `auditStatus` 拦）。
> 详见 5.1 的换片判据与 5.12 的判定链。
> 删集的具体前置条件见 5.12；删剧见 5.9。
>
> **ᵇ 是「超管」不是「管理员」。** ADMIN 对本模块**零写权限**（见接口表下方说明），
> 所以调整免费集数只能由超管通过独立接口 `PUT /dramas/:id/free-episodes` 完成。

> **「下架中」= `APPROVED + OFFLINE`**（超管下架后的状态）。
> 这是「上线后想改内容」的唯一合法入口。

> ### ⚠️ 钱组的判据是**合取**，不是二选一
>
> 「内容字段」（`title` / `cover` / `categoryId` / `tagIds`…）与「钱字段」
> （`episodePriceCoin` / `vipDiscount` / `vipFreeEpisodeCount` / `freeEpisodeCount`）
> 分组只是**为了用不同的错误码**，不代表判据互斥。**每一组都必须先过
> `auditStatus ∈ {DRAFT, REJECTED}`**：
>
> | 字段 | 判据 |
> |---|---|
> | 内容字段 | `auditStatus ∈ {DRAFT, REJECTED}` → 否则 `20410` |
> | `episodePriceCoin` | 同上 **且** `publishedAt IS NULL` → 否则 **`20411`** |
> | `vipDiscount` | 同上 **且** `publishedAt IS NULL` → 否则 **`20411`**（与定价**共用同一个码**：判据相同、文案相同，只有字段名不同） |
> | `vipFreeEpisodeCount` | 同上 **且** `publishedAt IS NULL` → 否则 **`20411`**（同钱组）；另加 `<= totalEpisodes` → 否则 **`20425`** |
> | `freeEpisodeCount` | 同上 **且** `publishedAt IS NULL` → 否则 **`20410`** |
>
> ⚠️ **把它当成互斥的两条判据会开一个不可逆的口子**：
> `PENDING` 且从未上线过的剧 `publishedAt` 为 null，钱组就完全不受锁 ——
> 创作者能在**审核期间**把定价改成 0。一旦这版被通过，`publishedAt` 落库，
> 定价立刻被硬规则 2 永久锁死，**平台没有任何接口能改回来**（`free-episodes`
> 只管免费集数）。这违背硬规则 1「`PENDING` 状态全字段锁定」。
>
> ⚠️ **免费集数被拒时报 `20410` 而不是 `20411`** —— `20411` 的文案是
> 「定价已锁定」，与「这个字段只能走超管接口」是两回事，客户端按码分支会走错。
>
> ⚠️ **矩阵的 `DRAFT` 列有两格不适用 —— 它们是「曾经上线过」的剧撤回后的样子。**
> 撤回会把剧置回 `DRAFT`，但那时 `publishedAt` 仍然非空，钱的两格必须继续锁：
>
> | 字段 | `DRAFT` 列的真实规则 |
> |---|---|
> | `episodePriceCoin` | **`publishedAt` 非空则恒 `20411`**，与当前状态无关（硬规则 2） |
> | `vipDiscount` | **`publishedAt` 非空则恒 `20411`**，与当前状态无关（同硬规则 2，同锁同码） |
> | `vipFreeEpisodeCount` | **`publishedAt` 非空则恒 `20411`**，与当前状态无关（同硬规则 2，同锁同码）；上限 `20425` 同样在锁之后判 |
> | `freeEpisodeCount` | **`publishedAt` 非空则只能走超管的 `PUT /dramas/:id/free-episodes`**；在 `PUT /dramas/:id` 的 DTO 里出现且 `publishedAt` 非空 → `20410` |
>
> 也就是说：矩阵里 `freeEpisodeCount` 那一行写的「✅ 创作者」**指的是从未上线过的剧**
> （`publishedAt IS NULL`）。硬规则 3 只写了「已上线后」，措辞不够 ——
> 它要防的是「创作者自己把免费集数改成 0 或 999」，而**撤回恰好提供了这条路径**。
>
> **具体规则（`REJECTED` 列同理）**：
>
> | 剧的状态 | `freeEpisodeCount` |
> |---|---|
> | `publishedAt IS NULL` | `POST /dramas` 与 `PUT /dramas/:id` 的 DTO **接受**该字段，创作者可改 |
> | `publishedAt` 非空（含撤回后、重审被驳后） | 出现在 `PUT /dramas/:id` 的 DTO 里 → **`20410`**；改它只能调超管的 `PUT /dramas/:id/free-episodes` |
>
> ⚠️ **不要简单地把该字段从 DTO 里删掉** —— 建剧时它必须有值
> （`free_episode_count` 有默认值 2），创作者需要能一次配好。
> 所以判据是**运行时按 `publishedAt` 分支**，不是静态删字段。

#### ⚠️ 「不设上限」是有意的产品决策，不是遗漏

唯一的上限校验是 `freeEpisodeCount ≤ totalEpisodes`（见 5.4 的 `20406`）。
**这意味着创作者可以合法地把免费集数设成等于总集数 —— 整部剧免费、平台零收入。**

**2026-09-30 产品决策：维持现状，不加上限。** 理由：免费几集是创作者
（在上线前）的营销自由，平台通过「上线后锁定 + 超管可调」来做兜底，
而不是在入口设一道硬闸。

> ⚠️ **`vipFreeEpisodeCount` 不套用这条「不设上限」** —— 它有独立的上限
> `≤ totalEpisodes`（`20425`，见 5.4）。它降低的是**会员**的付费集数，
> 设成 999 等于「会员整剧免费」，与「freeEpisodeCount 设满 = 所有人免费」
> 是两种不同的白送。但两者都**没有比例上限**（2026-10-28 契约冻结）：
> 只要 `≤ totalEpisodes`，会员整剧免费仍被允许。
> 契约见 `docs/superpowers/plans/2026-10-28-vip-free-episodes-field.md` §1。

> ⚠️ **后续的 reviewer / 实现者请不要再把这条当漏洞报一遍** ——
> 它是**已知并接受**的。要改的话是产品决策，不是缺陷修复。
>
> 真出现滥用（创作者普遍设满占便宜）时，可选的补救方向按代价排序：
> ① 超管用 `PUT /dramas/:id/free-episodes` 逐部调回；
> ② 加比例上限（如 ≤ 总集数的 30%，并保底 2 集）；
> ③ 加硬上限（如 ≤ 10 集）。

### 四条硬规则

1. **`PENDING` 状态全字段锁定。** 管理员正在审的版本不能被改动，
   否则会出现「审的是 A 版本，上线的是 B 版本」。要改必须先**撤回**（`withdraw`）回 `DRAFT`。
2. **一旦「曾经上线过」（`publishedAt IS NOT NULL`），定价永久锁定。**
   判据是 **`publishedAt` 非空**，不是当前状态 ——
   因为「下架 → 撤回」后剧会变成 `DRAFT`，但**那时可能已有用户付过费**。
   用当前状态判断会得出「撤回后就能改价」的错误结论，破坏已购用户的权益。

   ```ts
   if (drama.publishedAt !== null && dto.episodePriceCoin !== undefined) {
     throw new BizException(EC.DRAMA_PRICE_LOCKED);
   }
   ```

   填错了只能作废重传。

   ⚠️ **会员折扣 `vipDiscount` 与定价同组同锁**：判据与错误码完全一样
   （`publishedAt` 非空 → `20411`），实现里由同一个 `assertPriceLocked(drama)`
   兜住 —— 两处分别写判据必然漂移。见 §5.1 的可编辑性矩阵与 5.17 速查表。

   ⚠️ **VIP 免费截止集数 `vipFreeEpisodeCount` 也在这条硬规则里**（2026-10-28
   新增的三档定价字段）：`publishedAt` 非空后改它同样是 `20411`，**没有超管
   后门接口**（`free-episodes` 只管 `freeEpisodeCount`）。另有两个它独有的点：
   - **建剧时不校验上限**（此刻总集数为 0，与 `freeEpisodeCount` 同口径）；
   - **更新 / 提交审核**时校验 `≤ totalEpisodes`（**现算**）→ `20425`。
   契约见 `docs/superpowers/plans/2026-10-28-vip-free-episodes-field.md` §1。

   > **错误码一律用 `EC.XXX` 常量，不写字面量。** `error-code.ts` 的契约是
   > 「`EC` 与 `ERROR_MESSAGE` 一一对应，`error-code.spec.ts` 守着」——
   > 写数字会让这条守卫失去意义（改了码值而文档里的数字没跟着改，没人会发现）。
3. **`publishedAt` 非空后 `freeEpisodeCount` 仅超管可改**（走 `PUT /dramas/:id/free-episodes`）。
   这是转化率杠杆，创作者不能自己调（否则会偷偷把免费集数改到 0 来逼付费）。
   **不给 `ADMIN`** —— 总览的职责分离要求 ADMIN 对内容零写权限，
   而调免费集数会直接影响收入，属于平台级决策，归超管。
4. **播出过的集不能删除；剧在架时不能重排**（要重排先走 5.5 的撤回返工）。
   删掉会让看过的用户撞上坏链接；重排会让选集顺序在用户眼皮底下跳。
   ⚠️ **换片不在这条规则里** —— 它有独立判据（见 5.1），允许集在下线状态下
   替换视频（改完必须重审才能上线）。**播出过的内容被删除或悄悄换掉**都会让
   看过的用户困惑，但两者的处置不同：删除不可逆，换片有审核兜底。

### ⚠️ 例外：**从未过审**的增量集不受整剧锁定约束

一条新增的剧集如果被驳回，它用户根本看不到，
此时整剧的锁定规则不应适用于它，否则会死锁：

> 被驳回的增量集：删不掉（**剧在架**，删集只允许在「未过审且 `approvedAt` 为
> `null`」的集上，见 5.12 链①）、
> 传不了新的 → **永久卡在剧里占着 `epNo`**
>
> （**「换不了视频」不是理由** —— 被驳回的增量集是离线的，按 5.1 的判据
> **可以**换片，改完重新提审即可。这正是它不必依赖"整剧撤回"的原因。）
>
> ⚠️ **早期草稿把「传不了新的」的理由写成「重传要求 `mediaStatus != READY`，
> 而它已是 READY」—— 那条规则在 `s01-upload` 里根本不存在。**
> `episode/init` 的前置只检查 `auditStatus`（`upload.service.ts` 的 `assertUploadable`），
> **从不读 `mediaStatus`**。所以那个死锁前提是错的。
> 真正的理由是：**审核单元是剧集，要修一集不该被迫撤回整部在架的剧**
> —— 这跟切片状态无关。把错误理由留在文档里很危险：它很可能被照抄成一条
> 真实的可上传性判断，从而**真的造出**它描述的那个死锁。

#### ⚠️ 换片判据：**与 `s01-upload` 的上传闸门逐字相同**

**这是全项目最容易写错的一处。** 先说结论，再解释为什么：

```ts
/**
 * ⚠️ **这个判据与 s01 的 `assertUploadable` 完全一致**（见 0.1.1）——
 * 不是"长得像"，是同一条规则。本模块**不要**另写一套。
 *
 * 两句话：
 *   ① 集必须是 `DRAFT` / `REJECTED`（= 没有"当前生效的审核通过"）
 *   ② 剧不能处于 `PENDING`（整剧在审核中，锁定全部字段）
 */
const canEditEpisodeContent =
  (episode.auditStatus === 'DRAFT' || episode.auditStatus === 'REJECTED') &&
  drama.auditStatus !== 'PENDING';

// 同义不变式（由状态机保证，可作断言）：
//   auditStatus ∈ {DRAFT, REJECTED} ⇒ shelfStatus === 'OFFLINE'
//   —— "集离线即可换片" 与上面的判据是同一件事
```

| 场景 | 集 `auditStatus` | 剧 `auditStatus` | 可换片？ |
|---|---|---|---|
| **首次投稿被驳回**（`REJECTED + OFFLINE`） | `REJECTED` | `REJECTED` | ✅ **最常见的路径** |
| 从未过审的增量集 | `DRAFT` | `APPROVED` | ✅ |
| **被举报下架的集**（b07 置成 `REJECTED`） | `REJECTED` | `APPROVED` | ✅ 产品决策允许 |
| **下架 + 撤回后返工** | `DRAFT` | `DRAFT` | ✅ |
| 整剧下架、**尚未撤回**（集被联动置 `OFFLINE`） | `APPROVED` | `APPROVED` | ❌ **护栏** |
| 审核中 | `PENDING` | `APPROVED` | ❌ 先 `withdraw` |
| 正常在线 | `APPROVED` | `APPROVED` | ❌ 用户正在看 |

> ### ⚠️ 护栏靠的是 ① 这一条，不是剧状态
>
> 要防的攻击：**创作者改了内容，然后不经审核就上线**。
>
> 唯一能改视频的入口是 `s01` 的 `episode/init` + `complete`；
> 而"上线"只有两条路 ——
>
> | 上线路径 | 判据 | 被 ① 挡住？ |
> |---|---|---|
> | `b04` 审核通过 | 真的过审 | 不适用（这就是审核） |
> | 5.10 重新上架 | 只恢复 `auditStatus = 'APPROVED'` 的集 | ✅ **挡得住** —— 被改的集是 `DRAFT`/`REJECTED`，恢复条件命不中它 |
>
> **所以 `auditStatus !== 'APPROVED'`（判据 ①）就是那道护栏**：
> 只要集不是 `APPROVED`，它就没法被"重新上架"顺带恢复上线，
> 必须先过一次真实的审核。
>
> ⚠️ **本文档上一版把护栏写成 `drama.shelfStatus === 'ONLINE'`，那是错的** ——
> 它会**过度拦截**：「首次投稿被驳回」（剧 `REJECTED + OFFLINE`）这个
> **最常见的路径**两子句都不满足，创作者什么都改不了，整部剧卡死。
> 而那条攻击本来就由 ① 挡住，与剧状态无关。
>
> ⚠️ **`approvedAt` 不参与这个判断。** 它只用于**删除**保护（5.12 链①；
> 2026-10 起链① 另有 `auditStatus = 'APPROVED'` 一条判据）。
> 替换内容有审核兜底，删除没有（用户付费拿到的集直接消失）——
> 这两个问题的答案故意不同，见 5.10 的判据对照表。

**为什么判据不是 `auditStatus === 'APPROVED'`（那个更"直觉"的写法）**：
`b07` 的举报处置会把一个已播出的集置成 `REJECTED`，于是它在 `auditStatus` 上
看起来和「从未过审的增量集」一模一样 —— 按上面这条判据，它**可以换片**。
**这是 2026-09-30 的产品决策**：集已离线（用户看不到），换完必须重审才能上线，
合规上没有敞口；而创作者需要一个自纠错通道。

**它换不走的是什么**：`approvedAt`（只写一次）保住了「这一集播出过」这个事实，
所以**删除集**仍然被拒（5.12 链①）—— 用户付费拿到的内容不会因为"它被下架了"就消失。
（链① 另有一条 `auditStatus = 'APPROVED'` 判据，见 5.12。）

因此对于 `auditStatus ∈ {DRAFT, REJECTED}` 的剧集：

- ✅ 允许**重传视频**（见 `s01-upload` 6.3 / 6.7）
- ✅ 允许**重新提交审核**（`DRAFT` / `REJECTED` → `PENDING`）
- ✅ 允许**删除** —— 但**另有**一道闸门：必须**未过审且从未播出过**
  （`auditStatus ≠ APPROVED` **且** `approvedAt IS NULL`，见 5.12 链①）

> ⚠️ **「能重传」的闸门在 `s01-upload`，不在本模块。** `episode/init` 只检查
> `auditStatus`（剧 `PENDING` → `10415`；集 `APPROVED`/`PENDING` → `10415`），
> **完全不看 `mediaStatus`**。所以一个 `REJECTED` 的集**无论 `mediaStatus`
> 是什么都能重传** —— 本模块不要自己再实现一遍「可上传性」判断，
> 更不要写成「`mediaStatus != READY` 才允许重传」：那会**真的造出**一个死锁
> （集已 `READY` → 不允许重传 → 但它是被驳回的，又不能上线 → 永久卡住）。

> ⚠️ **`videoUrl` 不进本模块的任何 DTO。** 它是 `s01` 的 `complete` 独占写入的
> 字段；本模块的编辑接口只改 `title` / `isFree` 等元数据。
> 一旦给 DTO 开了 `videoUrl`，上面这条判据就没有执行点了。

> `auditStatus = PENDING`（审核中）的集**不允许改** —— 要改先 `withdraw` 回 `DRAFT`。

### 创作者要修改**曾经上线过**（`publishedAt` 非空）的剧怎么办？

走**下架重审**：

```
超管下架（剧 + 全部在线集 → OFFLINE）
   ↓
创作者撤回审核（APPROVED + OFFLINE → DRAFT）
   ↓
自由编辑（定价除外 —— 它永久锁定）
   ↓
重新提交审核 → 管理员通过 → 剧和所有 APPROVED 的集重新上线
```

**代价**：下架期间用户搜不到、播不了这部剧。这是内容不可变的必然代价，
**必须在界面上向创作者明示**。

用 DTO + Service 双重校验实现，**不要只靠前端禁用输入框**。

### 5.2 `freeEpisodeCount` 落库时自动标记 `isFree`

```ts
// 保存剧时，按 freeEpisodeCount 重算所有集的 isFree
async syncFreeFlags(tx, dramaId, freeCount) {
  await tx.dramaEpisode.updateMany({
    where: { dramaId, epNo: { lte: freeCount } }, data: { isFree: true },
  });
  await tx.dramaEpisode.updateMany({
    where: { dramaId, epNo: { gt: freeCount } }, data: { isFree: false },
  });
}
```

**⚠️ `isFree` 的判据是 `epNo`，所以凡是改 `epNo` 的操作都必须重跑同步。**

| 触发点 | 为什么 |
|---|---|
| 保存剧（`freeEpisodeCount` 变了） | 配置变了 |
| `PUT /dramas/:id/free-episodes` | 同上 |
| **`PUT /dramas/:id/episodes/reorder`**（见 5.8） | **`epNo` 全变了 —— 免费窗口会留在旧的前 N 集** |
| 新增集 / 删除集 | 新的集可能落进免费窗口 |

**漏掉 reorder 的后果比想象中重**：`c05-play` 的 `canPlay` 第一优先级就是
`episode.isFree`（**全文不使用 `drama.freeEpisodeCount`**），所以 C 端无法自愈。
漂移的表现是「用户必须付费才能看第 1 集」或者「中间两集白送」——
直接打击转化，而这正是硬规则 3 要保护的东西。

抽一个 `syncFreeFlags(tx, dramaId, freeCount)` 出来，上面四处共用。

> ⚠️ **`vipFreeEpisodeCount` 不参与 `isFree` 同步**（2026-10-28 新增字段）：
> 免费集是「所有人可看」、VIP 免费窗口是「仅有效 VIP 可看」，两者受众不同。
> 窗口是**判定期实时读 `drama.vip_free_episode_count`** 的（`can-play.ts` ③），
> 不落任何集级标记 —— 因此改它**不需要**、也**不应该**重跑 `syncFreeFlags`。
> 把它写进 `isFree` 会让非会员也能看窗口内的集（资损）。

### 5.3 创作者数据隔离 ⚠️ 最容易出安全漏洞的地方

创作者 A **绝对不能**读到或改到创作者 B 的剧。做法：

```ts
// Service 层统一收口，不要在每个接口手写 if
private scopeWhere(admin: AdminUser) {
  return admin.role === AdminRole.CREATOR ? { creatorId: admin.id } : {};
}

async findOne(id: number, admin: AdminUser) {
  const drama = await prisma.drama.findFirst({
    where: { id, ...this.scopeWhere(admin) },   // ← 条件合并进查询
  });
  if (!drama) throw new BizException(EC.DRAMA_NOT_FOUND_OR_FORBIDDEN);   // 不暴露他人数据存在性
  return drama;
}
```

**关键**：把 `creatorId` 条件**合并进 SQL 查询**，而不是查出来再 `if (drama.creatorId !== admin.id) throw`。
后者容易在某个接口漏写。所有**剧级**写操作（PUT/DELETE/submit/withdraw）都必须走同一个 `findOne`。

#### ⚠️ 剧集级也要一个同构的收口

`PUT /episodes/:id`、`DELETE /episodes/:id`、`POST /episodes/submit` 的路径里
**没有 dramaId**，上面那个 `findOne` 覆盖不到。它们必须自己穿关系：

```ts
/** 加载剧集并校验归属。**条件合并进 where**，与 s01 的 loadOwnedEpisode 同构 */
private async loadOwnedEpisode(admin: CurrentAdminEntity, episodeId: number) {
  const ep = await prisma.dramaEpisode.findFirst({
    where: {
      id: episodeId,
      // 创作者只能碰自己剧里的集；超管不受限
      drama: admin.role === AdminRole.CREATOR ? { creatorId: admin.id } : {},
    },
    include: { drama: true },
  });
  // ⚠️ 与「不存在」返回同一个码，不区分 —— 否则能探测出别人有哪些 episodeId
  if (!ep) throw new BizException(EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN);   // 20416
  return ep;
}
```

**`POST /episodes/submit` 是批量的**，校验要更严一层：先按上面的条件把
**全部** id 一次查出来，条数对不上就整体拒绝 —— 不能「逐个查、跳过查不到的」，
那会让「A 提交时混进 B 的集」变成一个静默的部分成功。

```ts
const eps = await prisma.dramaEpisode.findMany({
  where: { id: { in: ids }, ...scopeThroughDrama(admin) },
  include: { drama: true },
});
if (eps.length !== new Set(ids).size) {
  throw new BizException(EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN);
}
```

### 5.3.1 ⚠️ 封面契约（早期文档完全没有定义）

`drama.cover` 是 `String @db.VarChar(512)` **NOT NULL**，所以创建草稿时必须有值。
但早期文档只写了「§四 依赖 `s01-upload`（拿 `videoUrl` / `cover`）」——
**`s01-upload` 没有任何接口返回 cover 值**：

- `/admin/upload/sts` 的 `drama_cover` 场景只回 `prefix: "cover/{adminId}/"`
  与 `publicUrl: null`（`src/modules/upload/upload-scene.ts:50-57`）
- s01 **从不写 `drama` 表**（`upload.service.ts` 全文没有 `drama.update`）
- **图片没有 `complete` 步骤**（s01 只有 `episode/init|complete|status|sts`），
  所以服务端手里**没有任何「封面已上传」的记录**

（`s01-upload.md` 的「涉及数据表」里原写「`drama` | 改（`cover`）」，与该文档的实现不符 —— 实现里 s01 从不写 `drama`。**已一并修正为「只读」**。）

#### 契约

| 项 | 规则 |
|---|---|
| 客户端提交什么 | **桶内相对路径**，如 `cover/42/abc.jpg`（`prefix` + 自选文件名）。与 `videoUrl` 存相对路径是同一套约定 |
| 必须的前缀 | 该值必须以 `cover/{调用者 adminId}/` 开头 |
| 超管代改 | 允许任意 `cover/{任意 adminId}/` 前缀（超管本就能操作所有剧） |
| 服务端判「已上传」 | **问 COS**（`headObject`，见 0.3），对象不存在 → `20403` |
| 校验时机 | **创建 / 编辑时就校验**，不要只等到 submit —— 让错误在填表当下出现 |
| 空值 | 创建草稿时 `cover` 为空则显式落 `''`，所有读路径按「未上传」处理 |

#### ⚠️ 为什么必须校验前缀**且**校验存在性

两者缺一不可，各自挡一类攻击：

- **只校验非空**（最容易退化的实现）：创作者可以填
  `https://evil.example.com/x.jpg` —— C 端 `<img src>` 直接渲染外域内容，
  或填**别人的** `cover/42/x.jpg` 盗用他人素材。
- **只校验前缀**：填一个根本不存在的 `cover/42/nonexistent.jpg` 能过，
  上线后封面是裂图，而这种问题在审核队列里**看不出来**（审核看的是视频）。

> `20403` 的语义因此是「**封面文件不存在**」，不只是「字段为空」。
> 文案维持 `请先上传封面`。

### 5.4 提交审核

#### 前置校验

`POST /dramas/:id/submit` 必须校验，任何一条不过就拒绝：

| 校验项 | 错误码 |
|---|---|
| 至少 1 集 | `20402` |
| 封面已上传（按 5.3.1 的前缀 + COS 存在性校验） | `20403` |
| **所有剧集切片就绪**（`mediaStatus === READY` 且 `videoUrl` 非空） | `20404` |
| 定价已填（`episodePriceCoin > 0`） | `20405` |
| 免费集数 **≤** 总集数（**现算**，见下） | `20406` |
| VIP 免费截止集数 **≤** 总集数（**现算**，同 `20406` 口径） | `20425` |
| 有分类 | `20407` |

`20404` 尤其重要——不校验的话会出现「审核通过但用户点开播不了」，
这类问题在线上极难排查。

> **`20406` 的边界是 `≤` 而不是 `<`。** 用 `<` 的话，一部只有 2 集的剧
> 配默认免费 2 集会被拒绝（`2 ≥ 2`）。「前 2 集免费」对短剧是常态，
> 1–2 集的剧全免费是合理需求。**上限校验同样要套用到管理员调整
> `freeEpisodeCount` 的接口上**（否则误填 999 会让整剧免费）。
>
> ⚠️ **分子分母都要现算，不能读 `drama.totalEpisodes`。**
> `total_episodes` 的默认值是 **0**（`schema.prisma`），而 `free_episode_count`
> 默认是 **2** —— 新建的剧若按字面比较 `2 ≤ 0`，**第一次提交就返回 20406，
> 这部剧永远提交不了**。`totalEpisodes` 是派生列，它的维护散在多个写路径上
> （见 5.13），拿它当校验依据就是把「派生列有没有同步」变成提交的前置条件。
>
> ```ts
> const total = await tx.dramaEpisode.count({ where: { dramaId: id } });  // ← 现算
> if (drama.freeEpisodeCount > total) throw new BizException(EC.FREE_EPISODES_EXCEED_TOTAL);
> ```
>
> ⚠️ **`20425` 用同一个现算的 `total`，不要另查一次**（同一条提交请求里两次
> `count` 在并发下可能读到不同的分母）。边界同样是 `≤`：
> `vipFreeEpisodeCount === total` 合法（整剧对会员免费）。
>
> `PUT /dramas/:id` 更新时也校验同一条件（`20425`），但**建剧时不做**
> （此刻一集都没有，会把「先建剧再传片」堵死 —— 与 `20406` 同口径）。

#### ⚠️ 提交时必须**同步剧集状态**

**这是最容易漏掉的一步。** `b04-audit` 里审核单元是**剧集**，
审核员审的是集。只把剧置为 `PENDING` 而不动集的话，
审核队列里**根本看不到这些集** —— 审核员看到一部「待审的剧」，
点进去发现所有集都还是 `DRAFT`，无从下手。

```ts
await prisma.$transaction(async (tx) => {
  // 1) 把该剧所有「可提交」的集一并置为待审
  await tx.dramaEpisode.updateMany({
    where: { dramaId: id, auditStatus: { in: ['DRAFT', 'REJECTED'] } },
    data: { auditStatus: 'PENDING', auditRemark: null },
  });

  // 2) 剧状态由服务重算 —— ⚠️ 不要直接写 drama.auditStatus，见 5.15
  await this.dramaStatus.recompute(tx, id);

  // ⚠️ 这里的 `admin` 是**创作者**，不是审核员 —— 见下方说明
  await tx.dramaAuditLog.create({
    data: { dramaId: id, auditorId: admin.id, action: 'PENDING', remark: '创作者提交' },
  });
});
```

#### ⚠️ `drama_audit_log.auditorId` 在本表的语义是「**操作者**」，不只是审核员

`submit` 与 `withdraw` 写进去的 `auditorId` 是**创作者**的 id，
而字段名（与关系名）都叫 `auditor`。这会让 `b04-audit` 的 `/logs` 查询
在「按 auditor 过滤」时把创作者的行混进来。

两种处理，**选一种并写进 b04 的查询条件里**：

- **A（推荐）**：`b04` 的 `/logs` 固定加 `action: { in: ['APPROVED', 'REJECTED'] }`，
  并在文档里写明 `auditorId` 的语义是「操作者」；
- **B**：`submit` / `withdraw` 不写 `drama_audit_log`，改用 `admin_operation_log`
  记「谁提交的、谁撤回的」（见 5.16 的清单，那里已经列了这两个 action）。

**选 A 的理由**：`drama_audit_log` 的价值是「这一集的完整流转史」——
只要审批记录、不要提交记录，就看不出「驳回后多久才重新提交」。

**为什么条件要写 `in: ['DRAFT', 'REJECTED']`**：

- 已 `APPROVED` 的集**不动** —— 重复提交不能把已通过的集打回
- 已 `PENDING` 的集**不动** —— 幂等

#### 与撤回的对称性

| 动作 | 剧 `auditStatus` | 剧集 |
|---|---|---|
| **`submit`** | `PENDING` | `DRAFT` / `REJECTED` → **`PENDING`** |
| **`withdraw`**（见 5.5） | `DRAFT` | 全部 → **`DRAFT` + `OFFLINE`** |

两者必须一起改 —— 只改一边会让剧和集的状态漂移，审核员看到的状态是错的。

### 5.5 撤回机制

撤回允许**三种**前置状态：

| 前置状态 | 场景 |
|---|---|
| `PENDING` | 审核中想改内容 |
| `APPROVED` + `OFFLINE` | **已下架的剧想改内容** —— 这是「上线后改内容」的入口 |
| **`REJECTED` + `OFFLINE`** | **重审被驳回想再改** —— 见下 ⚠️ |

`APPROVED` + `ONLINE`（正常在线）**不允许**直接撤回 —— 必须先由超管下架。

```ts
const drama = await this.findOne(id, admin);
// ⚠️ 判据是「不在线 且 有审核结果可撤回」，不是枚举两个状态 ——
//    漏掉 REJECTED 会让「下架重审被驳回」变成死胡同（见下）
const retractable =
  drama.shelfStatus === 'OFFLINE' &&
  (drama.auditStatus === 'PENDING' ||
   drama.auditStatus === 'APPROVED' ||
   drama.auditStatus === 'REJECTED');
if (!retractable) throw new BizException(EC.DRAMA_NOT_RETRACTABLE);

await prisma.$transaction(async (tx) => {
  // 1) 剧集一起回到 DRAFT + OFFLINE
  await tx.dramaEpisode.updateMany({
    where: { dramaId: id },
    data: { auditStatus: 'DRAFT', shelfStatus: 'OFFLINE', auditRemark: null },
  });

  // 2) ⚠️ 剧状态**显式**置 DRAFT —— 不能只依赖 recompute
  //    已上线过的剧会被 recompute 的分支 ① 早退，剧状态不会变
  await tx.drama.update({
    where: { id },
    data: { auditStatus: 'DRAFT', shelfStatus: 'OFFLINE', auditRemark: null },
  });

  await tx.dramaAuditLog.create({
    data: { dramaId: id, auditorId: admin.id, action: 'DRAFT', remark: '创作者撤回' },
  });
});
```

#### ⚠️ 为什么 `REJECTED` 也必须允许撤回

这是一条**只有修好 §5.15 分支 ① 之后才会出现**的状态（上一轮复核发现的）：

```
① 剧在线 → 超管下架 → 创作者撤回（剧 DRAFT，publishedAt 保留）
② 重新提交 → 审核员在**一次** review 里通过 E1/E2、驳回 E3
   → recompute：pending=0, draft=0, rejected=1 → 分支 ④ → 剧 REJECTED + OFFLINE
③ 创作者要改 E3 —— 剧是 `REJECTED + OFFLINE`，E3 是 `APPROVED`
   （`auditStatus` 不满足 5.1 的判据 ①）→ 锁定，只能先 `withdraw`
```

`REJECTED` 不允许撤回的话，第 ③ 步无路可走：集被锁定改不了、
删不掉（5.12 链①）、重新提交只会再被驳回一次 —— **整部剧作废**。
允许撤回后：剧回到 `DRAFT` → 全部集可改（5.1 的返工例外）→ 修好 E3 → 重新提交。
**这是唯一能把 E3 改对的路径。**

> ⚠️ **这个状态同时解释了 5.1 的返工例外为什么必须存在**：
> 「剧 DRAFT 时允许改已播出的集」不是为了方便，是因为**没有它就没有修复通道**。
> 记为 §5.17 的 **#11**。

> ⚠️ **撤回要把剧集也一起置回 `DRAFT` + `OFFLINE`。** 只改剧会导致
> 「剧是草稿、集还是 `APPROVED`」的错配，重新提审时审核员看到的集状态是错的。

#### ⚠️ 撤回是唯一「显式设置剧状态」的例外

`recompute` 是审核流程中写 `drama.auditStatus` 的唯一入口（见 5.15），
但**撤回不调它**，而是显式设置。原因：

| 前置状态 | 若只依赖 `recompute` |
|---|---|
| `PENDING`（未上线过的剧） | 集全变 `DRAFT` → 分支 ③ → 剧 `DRAFT` ✅ 能work |
| **`APPROVED + OFFLINE`（已上线过的剧）** | **分支 ① 早退 → 剧状态不变，停在 `APPROVED`** ❌ |

所以撤回**必须显式写 `drama`**。

**这是设计上的必要例外**：`recompute` 的定位是「审核动作后派生剧状态」，
而撤回是**创作者主动发起的、明确要求回到草稿态**的操作 ——
它不是一个派生结果，是一个直接意图。

> 副作用：撤回后 `publishedAt` **不清空** —— 这是对的，因为
> 5.1 硬规则 2 的定价锁定正是靠它判断「这部剧曾经上线过」。

### 5.6 增量集的状态流

**在架**的剧，创作者可以**新增**剧集（不能改已有的）。

**新集出生是 `DRAFT`，不是 `PENDING`** —— 此刻切片还没上传。出生即待审会让
审核队列被半成品污染（审核员点通过会命中 `20504`）。

```
新增集（POST /dramas/:id/episodes）
   → auditStatus = DRAFT · shelfStatus = OFFLINE · mediaStatus = PENDING
        ↓
上传切片（s01 episode/init → 直传 COS → complete）
   → mediaStatus = READY
        ↓
提交审核（POST /episodes/submit）
   → auditStatus: DRAFT | REJECTED → PENDING     ← 必须校验 mediaStatus = READY（20414）
        ↓
管理员审核（b04 的 POST /audit/review）
   → 通过：auditStatus = APPROVED · shelfStatus = ONLINE
   → 驳回：auditStatus = REJECTED（保持 OFFLINE）
        ↓
驳回后：允许重传视频 + 重新 submit（见 5.1「未上线增量集例外」）
```

```ts
const ep = await prisma.dramaEpisode.create({
  data: {
    dramaId, epNo,
    isFree: epNo <= drama.freeEpisodeCount,   // ← 自动继承剧的免费设置
    auditStatus: 'DRAFT',                      // ← 出生是草稿，不是待审
    shelfStatus: 'OFFLINE',
    mediaStatus: 'PENDING',                    // ← 还没有切片
  },
});
```

`epNo` 由**服务端生成**（`max(epNo) + 1`），不接受客户端传入 —— 见 5.14。

**新增集之后必须重算 `totalEpisodes`**（见 5.13）—— 抽一个
`refreshTotalEpisodes(tx, dramaId)`，与删集共用：

```ts
await tx.drama.update({
  where: { id: dramaId },
  data: { totalEpisodes: await tx.dramaEpisode.count({ where: { dramaId } }) },
});
```

#### `POST /episodes/submit` 的完整规格

文档早期只写了「必须校验 `mediaStatus = READY`」而没给码，也没有前置条件。
补全如下：

| 项 | 规则 |
|---|---|
| 请求体 | `{ ids: number[] }`（与 `s01-upload` §四 ⑤ 已写死的形状一致） |
| 归属 | **全部 id 必须属于调用者可操作的剧** → 否则 `20416`（见 5.3） |
| ⚠️ 为什么要求剧在线 | 增量集提交后是 `PENDING`，而 `b04` 的**全局待审增量集**队列（场景 B）要求 `drama.shelfStatus = ONLINE`。剧不在线时提交，这一集**审核员在任何入口都看不到**（剧级队列要求剧 `PENDING`，也不匹配），而创作者又删不掉它（5.12 链③）—— 唯一的"撤回"是剧级的，会把整部剧打回 `DRAFT` 逼他重审全剧 |
| 前置 | 剧必须是 **`auditStatus = APPROVED` 且 `shelfStatus = ONLINE`** → 否则 `20410` |
| | **每个集**的 `mediaStatus` 必须是 `READY` → 否则 `20414` |
| 集的当前状态 | 只处理 `DRAFT` / `REJECTED`；`APPROVED` / `PENDING` 的**跳过**（不报错，幂等） |
| 返回 | `{ processed, skipped }`（与 `b04-audit` 的 `review` 同形） |
| 行为 | 置 `PENDING` + `auditRemark: null`，然后调 `recompute`，并写 `drama_audit_log` |

> ⚠️ **`mediaStatus = INVALID` 的集不能提交**（它 `!= READY`，天然被挡住）。
> `INVALID` 是 `complete` 校验失败时被置上的，**本模块没有恢复它的手段** ——
> 唯一的路径是创作者重新 `init`（会换一个新前缀）+ 重新上传 + `complete` 成功。
> 本模块的职责只是**用它挡住提交**，不要试图去"修复"它。
>
> ⚠️ **`20414` 与 `20404` 的分工**：`20404` 是**剧级批量**提交时的整体校验
> （`submit` 一次提交全剧），`20414` 是**集级**提交时的单集校验。
> 返回 `20404` 时 `data` 要带 `{ episodeIds, mediaStatus }`，
> 让客户端能直接跳去重传对应的集，而不是只给一句"尚未就绪"。

### 5.7 分类/标签维护

#### 5.7.1 删除保护：两条链的行为不同，规则相同

**分类和标签的删除保护是两段不同的代码，早期草稿只写了分类那一半。**

```ts
// 删分类：查 drama 表
const usedByDrama = await prisma.drama.count({ where: { categoryId: id } });
if (usedByDrama > 0) throw new BizException(EC.CATEGORY_IN_USE);   // 20408

// 删标签：查 drama_tag 关联表（⚠️ 早期草稿漏了这一段）
const usedByTag = await prisma.dramaTag.count({ where: { tagId: id } });
if (usedByTag > 0) throw new BizException(EC.CATEGORY_IN_USE);     // 20408
```

> ⚠️ **两处的 FK 行为不同，理由也必须分开写**（早期草稿的理由是错的）：
>
> | 关系 | 实测 onDelete | 不校验会怎样 |
> |---|---|---|
> | `drama.category_id` → `category` | **`SET NULL`** | 剧的分类被**静默清空**（已上线剧从分类页掉出去），不报错 |
> | `drama_tag.tag_id` → `tag` | **`RESTRICT`** | 删标签直接 `P2003` → **`90002` + HTTP 500** |
>
> 早期文档写的「`drama.categoryId` 会悬空」**不是事实** —— 它是 `SET NULL`。
> **正因为它静默、不报错，这个显式校验才是唯一防线**，不能省。
> 实测见 `20260928160501_init/migration.sql:443` 与 `:464`。

#### 5.7.2 ⚠️ `20408` **不是死胡同** —— `status = DISABLED` 是唯一出路

> **这一节是早期草稿最缺的一环。** 它只写了「拒绝删除」，
> 然后在末尾轻描淡写地加了一句「或者改为软删除（`status = DISABLED`），
> MVP 建议直接拒绝」—— 那句话把两条**必须同时存在**的路径写成了二选一。

`20408` 是**永久性**的拒绝，不是「暂时有引用」：已上线剧的 `categoryId`
不可编辑（§5.1 矩阵），所以那些引用**不会随时间消失**。
只做拒绝、不给软下线通道，运营面对一个用过的分类将**无路可走** ——
它永远删不掉，也永远挂在 C 端的分类列表里。

| 想做的事 | 用什么 |
|---|---|
| 让它从 C 端消失，但保留已有剧的归属 | **`status = DISABLED`** |
| 让它彻底不存在 | `DELETE`（**仅当无人引用**） |

⚠️ 因此 `status` **必须出现在写接口的 body 里**。
`EnabledStatus` 不是装饰性字段 —— 它是 `20408` 的配套出口，
少了它整个删除保护就是半成品。

⚠️ **禁用只影响 C 端的分类入口，不影响已挂在该分类下的剧** ——
那些剧仍可编辑、仍出现在推荐流里、`categoryId` 不变。
禁用**不是**删除的下位替代，它是「不再作为分类入口展示」。

> 有一个值得知道的取舍：**新建剧时不校验分类 `status = ENABLED`**。
> 加了会发现「已挂禁用分类的老剧改不了标题」—— 前端回显整个表单会把
> 那个 `categoryId` 原样传回来，一校验就拒。要做得对，必须改成
> 「只在 `categoryId` **发生变化**时才校验」，复杂度不小而收益很低。
> 本批**不做**，等 C 端（`c03`）落地时再一并考虑。

#### 5.7.3 重名必须自己查（`20419`）

```ts
const found = await prisma.category.findFirst({ where: { name, id: { not: id } } });
if (found) throw new BizException(EC.TAXONOMY_NAME_DUPLICATED);  // 20419
```

**不能靠数据库**：

| 表 | 约束 | 靠数据库会怎样 |
|---|---|---|
| `tag.name` | 有 `@unique` | 撞 `P2002` → **`90001` + HTTP 500**，客户端拿不到原因 |
| `category.name` | **一个都没有** | 两个同名分类在 C 端就是两个一模一样的 tab，用户无法分辨 |

⚠️ 更新时必须**排除自己**（`id: { not: id }`）—— 改 icon 时把 `name`
原样回传是常见的前端行为，不排除的话「保存」会撞上自己的名字，
运营会觉得莫名其妙。

#### 5.7.4 名称归一（trim）

写入前 `trim()`，两个理由：

1. `'   '`（三个空格）能通过 DTO 的 `@Length(1, 32)`（它数的是**字符数**），
   存进去后在 C 端是一个**看不见、点不中**的分类项。
2. MySQL 的 `VARCHAR` 比较是 **PAD SPACE** 的：`'甜宠'` 与 `'甜宠 '`
   在 SQL 里**相等**、在 JS 里**不等**。不归一就会出现
   「查重放过、插入却撞 unique」这种最难查的现象。

⚠️ DTO 用 `@Transform` 做（它先于 `@Length` 执行，客户端能拿到字段级错误），
Service 再做一次以防绕过。

#### 5.7.5 并发窗口的两个兜底

查重 / 查引用与写入之间隔着一次往返，要把两类数据库错误翻译成业务码：

| 码 | 场景 | 翻译成 |
|---|---|---|
| `P2002` | 两个管理员同时提交同名 | `20419` |
| `P2003` | 校验后、删除前被并发挂上引用（**仅标签**） | `20408` |

⚠️ **分类没有 `P2003` 兜底** —— 它是 `SET NULL`，数据库不会报错。
所以这条链**必须自己把窗口关掉**：删分类不能是「先 `count` 再 `delete`」
两次独立往返 —— 那中间有一个**静默丢数据**的窗口：

> A 删一个「当前无引用」的分类，B 同时把该分类挂到一部 `DRAFT` 剧上。
> A 的 `count` 读到 0，B 先提交，A 的 `DELETE` 随后执行 ——
> `SET NULL` 让删除**成功**，那部剧的分类被静默清空，
> 之后它提交不了审核（`20407`），而运营看不到任何线索。

```ts
await this.prisma.$transaction(async (tx) => {
  await tx.$queryRaw`SELECT id FROM category WHERE id = ${id} FOR UPDATE`;
  const used = await tx.drama.count({ where: { categoryId: id } });
  if (used > 0) throw new BizException(EC.CATEGORY_IN_USE);
  await tx.category.delete({ where: { id } });
});
```

`SELECT … FOR UPDATE` 锁住这一行后，并发的 `drama` 插入/更新在**外键检查时
需要对父行加共享锁**，会被阻塞到本事务结束 —— 窗口就此关闭。

⚠️ **标签侧不需要这把锁**：那边是 `RESTRICT`，数据库会直接报错，
已有的 `P2003` 兜底会把它翻译成 `20408`。分类侧**数据库根本不会报错**，
所以只能靠锁。这个不对称是有理由的，不是漏写。

> **这把锁的两个固有代价，已知且接受**（窗口都是毫秒级、需要两人同时操作）：
>
> 1. **并发里输的那一方拿到的是 `90002` + HTTP 500，不是可读业务码。**
>    B 的 `PUT /dramas/:id`（改 `categoryId`）如果是在 A 提交**之后**才做外键检查，
>    会撞 `P2003`（父行已删）—— 而分类侧没有 `P2003` 翻译。
>    改前 B 会「成功、然后被静默清空」，改后它**响亮地失败**，这是改进；
>    但错误码仍是 500 而不是 `20418`。要闭合得在 `updateDrama` 里
>    也捕一次 `P2003`，本批**不做**（触发面极窄，而那条路径已经很复杂）。
> 2. **这是本模块唯一一个不带重试的写事务**，用 Prisma 默认的
>    `maxWait 2000 / timeout 5000`。若在这行上排队超过 5 秒，会以
>    `P2028`（Transaction already closed）冒成 `90001` + 500，
>    而不是干净的 `20408`。同样极窄。

### 5.8 剧集重排 ⚠️（越权面 + 完整性 + isFree 三个坑）

`reorder` 接收一个 `[episodeId, ...]` 的有序数组，重写 `epNo`。
`UNIQUE(dramaId, epNo)` 会导致中间态冲突（比如把第 3 集改成第 2 集时第 2 集还在），
所以**必须在一个事务里先整体偏移再赋值**。

#### ⚠️ 坑 1：写回时只按 `id` 定位 = 跨租户写

```ts
// ❌ 早期草稿：where 只有 id
await tx.dramaEpisode.update({ where: { id }, data: { epNo: i + 1 } });
```

第一步的 `where: { dramaId }` 只保护了整体偏移，**第二歩没有**。
创作者 A 在自己的 reorder body 里混入 B 的 `episodeId`，后果二选一：
目标 `epNo` 空闲 → **B 的剧集顺序被静默改掉**（C 端选集、`c05-play` 的
`nextEpisodeId`、免费窗口全乱，无报错无审计）；撞上 B 已有的 `epNo` →
`P2002` → 全局过滤器 → **`90001` + HTTP 500**。

#### ⚠️ 坑 2：不校验 id 集合的完整性

只传 3 个 id（该剧有 10 集）时，其余 7 集留在 `epNo = 10000x` 的偏移区间里，
`epNo` 值域被**永久污染** —— 而 `isFree` 是按 `epNo <= freeCount` 判的，
那 7 集从此永远非免费。

#### ⚠️ 坑 3：`epNo` 变了，`isFree` 没跟着变

见 5.2 的调用点表。免费窗口会留在旧的前 N 集。

#### 正确写法

```ts
await prisma.$transaction(async (tx) => {
  // ① 归属 + 完整性：必须是本剧剧集的一个**排列**
  const own = await tx.dramaEpisode.findMany({
    where: { dramaId }, select: { id: true },
  });
  const ownSet = new Set(own.map((e) => e.id));
  const uniq = new Set(orderedIds);
  if (
    uniq.size !== orderedIds.length ||          // 有重复
    orderedIds.length !== ownSet.size ||        // 少了或多了
    orderedIds.some((id) => !ownSet.has(id))    // 混进了别人的
  ) {
    throw new BizException(EC.DRAMA_STATE_FORBIDS_OPERATION);   // 20410
  }

  // ② 先整体挪到不会被占用的区间
  await tx.dramaEpisode.updateMany({
    where: { dramaId }, data: { epNo: { increment: 100000 } },
  });

  // ③ 再按目标顺序写回。⚠️ `where` 里**再带一次 dramaId** ——
  //    上面校验过就等于没校验：校验与写入之间隔着若干次 await，
  //    纵深防御不嫌多，且 updateMany 的 count 能当场断言
  for (const [i, id] of orderedIds.entries()) {
    const r = await tx.dramaEpisode.updateMany({
      where: { id, dramaId }, data: { epNo: i + 1 },
    });
    if (r.count !== 1) throw new BizException(EC.DRAMA_STATE_FORBIDS_OPERATION);
  }

  // ④ **重跑 isFree 同步**（`epNo` 全变了）
  await this.syncFreeFlags(tx, dramaId, drama.freeEpisodeCount);

  // ⑤ 剧从未上线过才允许重排（见 5.1 矩阵），且重排后剧状态可能变
  await this.dramaStatus.recompute(tx, dramaId);
});
```

> **性能**：N 次串行 `updateMany` 在事务里持有该剧全部集的行锁，
> 100 集就是 100 次往返。MVP 可接受（重排是极低频操作），
> 若将来成为瓶颈，改成一条带 `CASE WHEN` 的原生 update。

### 5.9 删除剧：**禁止删除**（`20424`，恒定拒绝）⚠️

> **产品口径 2026-10（用户拍板）：剧任何角色、任何状态下都不允许删除，只能下架 / 上架。**

| 剧 `auditStatus` | 能否删除 |
|---|---|
| `DRAFT` | ❌ |
| `REJECTED` | ❌ |
| `PENDING` | ❌ |
| `APPROVED` | ❌ |

**路由保留、行为恒定失败** —— `DELETE /api/admin/content/dramas/:id`
继续存在（避免旧客户端/旧脚本得到 404），但一律抛 `20424`
（「剧不允许删除，请改用下架」）。归属校验仍然先做：不是自己的剧返回
`20401`（见 5.3 的「不泄露存在性」），是自己的剧才是 `20424`。

```ts
async deleteDrama(admin: CurrentAdminEntity, id: number): Promise<void> {
  await this.loadOwnedDrama(admin, id);        // 归属校验保留
  throw new BizException(EC.DRAMA_DELETE_FORBIDDEN);  // 20424，恒定
}
```

#### ⚠️ 已经删掉的死代码（不要恢复）

早期版本允许删 `DRAFT` / `REJECTED` 且零用户数据的剧，其事务里有：

1. **五张用户数据表的计数**（`episode_unlock` / `user_favorite` /
   `play_history` / `comment` / `user_like`）→ `20409`；
2. **运营位降级**（`banner.linkType = 'DRAMA'` 且 `linkValue = String(id)`
   → `NONE` + `null`，防死链，见原 5.18.5）；
3. **级联清理** `drama_tag` / `drama_audit_log` / `drama_episode` 后删 `drama`。

恒定拒绝之后这四步**一步都不可达**，已从代码中删除。留着它们的害处不是
「多几行」，而是**读者会以为「某些状态下剧还是会被删 / 运营位还是会被降级」**，
并据此在别处做错误假设（例如以为 banner 需要重建）。

> ⚠️ **`DRAMA_HAS_USER_DATA(20409)` 因此停用**：常量与文案保留在
> `error-code.ts` 里并标注「已停用」，但**已无任何抛出点**。
> **后续 reviewer 不要再把它当"漏接的码"报回来**（见 0.2）。
>
> ⚠️ **`EC.DRAMA_STATE_FORBIDS_OPERATION(20410)` 也不再从删剧路径抛出** ——
> 删剧不再看 `auditStatus`。

#### 为什么不做成「有用户数据就拒、没有就删」（即旧设计）

旧设计把「零用户数据」当成删除的前置闸门。问题在于**剧级删除的爆炸半径
不是一部剧**：

- 剧下面挂着集，集下面挂着 `comment` / `user_like` / `episode_unlock` /
  `play_history`，还有 `drama_audit_log` —— **举报处置的证据**。
  b07 的处置记录会以 `dramaId` 挂在剧上，删剧会把它们一起带走，
  与「处置要能追溯」的硬要求冲突。
- 而且 `report` 表对剧是**多态弱引用**（`targetType` + `targetId`，无外键），
  删剧不会挡住它，只会留下一批指向不存在剧的举报记录。

「剧删不掉」只是运营上的不便（下架即可），而「静默销毁证据 / 用户数据」
是不可逆的。**宁可拒绝删除，也不要不可逆操作。**

#### ⚠️ 误建的草稿剧从此没有清理途径 —— 产品已知并接受

`DRAFT` / `REJECTED` 的弃稿剧会永久留在剧库里，**没有归档 / 隐藏功能**。
这是 2026-10 决策时明确接受的代价。
**不要在客户端或服务端顺手加「归档草稿剧」之类的旁路** —— 那等于把删除
改个名字绕回来，需要重新走一次产品决策。

### 5.10 上下架必须联动剧集 ⚠️

**这是上一版设计的严重漏洞**：只改 `drama.shelfStatus` 的话，
剧集仍是 `ONLINE`，而 `c05-play` 的播放闸门只校验剧集级状态 ——
**下架后内容照播**。下架是处置违规内容的唯一手段，失效即合规事故。

```ts
// 下架
await prisma.$transaction(async (tx) => {
  await tx.drama.update({ where: { id }, data: { shelfStatus: 'OFFLINE' } });
  await tx.dramaEpisode.updateMany({
    where: { dramaId: id, shelfStatus: 'ONLINE' },
    data: { shelfStatus: 'OFFLINE' },
  });
  // ⚠️ **这里不要写 adminOperationLog** —— 上下架标 `@LogAction`
  //    （见 5.16 的逐接口清单），拦截器会在事务外 fire-and-forget 写一条。
  //    两处都写会出现**同一动作两条语义不同的日志**。
});

// 重新上架：把「审核通过」的集全部恢复在线，PENDING/REJECTED 的保持离线
await prisma.$transaction(async (tx) => {
  await tx.drama.update({ where: { id }, data: { shelfStatus: 'ONLINE' } });
  await tx.dramaEpisode.updateMany({
    where: { dramaId: id, auditStatus: 'APPROVED' },   // ← 只恢复过审的
    data: { shelfStatus: 'ONLINE' },
  });
});
```

**重新上架用「`auditStatus = APPROVED` 就恢复」而不是「记录下架时哪些是 ONLINE」** ——
前者是幂等的、无需额外状态存储，且天然正确。

> ⚠️ **这里用的是 `auditStatus` 而不是 `approvedAt`，与 5.1 / 5.12 的判据不同 ——
> 这不是笔误，是它们回答的问题不一样。**
>
> | 问题 | 判据 | 为什么 |
> |---|---|---|
> | 「这一集能恢复上线吗？」 | `auditStatus = 'APPROVED'` | **当前**审没审过。被举报下架的集是 `REJECTED`，就该排除在外 |
> | 「这一集的内容能改吗？」 | **集的 `shelfStatus`** | **当前**用户看不看得到。离线就能改（改完重审），在架就锁死 |
>
> 用反了会出两种事故：拿 `approvedAt` 去恢复 → 违规集重新上线（举报处置失效）；
> 拿 `shelfStatus` 去拦删除 → 那正要拦的集（离线但播出过）反而被判可删（见 5.12 链①）。
>
> **删除集**的判据是「`approvedAt` 非空**或** `auditStatus = 'APPROVED'`」
> （曾经播没播过 / 过没过审 —— 付费用户的权益不能因为「现在下架了」就消失，
> 过审内容也不能被创作者抽走）；**换片**的判据是 `shelfStatus`
> （现在看不看得到 —— 看不到就能改，反正要重审）。
> **删剧**（2026-10 起）不看任何判据，恒定拒绝（见 5.9）。

#### 为什么这个条件能同时挡住「举报下架的集」

`b07-interaction` 的 `OFFLINE_EPISODE` 处置**不是**只改 `shelfStatus`，
而是把该集的 `auditStatus` 也置为 `REJECTED`（见 `b07-interaction` 5.4）。

这样设计的原因是：如果举报下架只改 `shelfStatus`，那么**此后任何一次
无关的「下架 → 重新上架」都会把这个违规集一起恢复上线** ——
上面的 `where: { auditStatus: 'APPROVED' }` 会命中它，举报处置形同虚设。

置为 `REJECTED` 之后：

- ✅ 被上面的恢复条件天然排除
- ✅ 创作者可以走正常的「编辑 → 重新提审」流程恢复它（这是一条正路，
  而不是永久卡死）
- ✅ `auditStatus` 如实反映了「这一集没通过审核」

**重新上架的额外前置校验**：`drama.auditStatus` 必须是 `APPROVED`。
当前不是 `APPROVED` 的剧（如草稿剧被误操作）不允许直接置 `ONLINE` ——
否则会出现「剧 `OFFLINE→ONLINE` 但 `auditStatus` 仍是 `DRAFT`」的错位状态，
`c03-content` / `c05-play` 的 `APPROVED` 条件会把它挡住，用户看到一部
「在架但打不开」的剧。

> **`c05-play` / `c07-trade` / `c06-interaction` 仍要**额外校验剧级
> `shelfStatus = 'ONLINE' AND auditStatus = 'APPROVED'`（双保险）——
> 防止将来有人直接改库、或新增了下架路径却忘了联动剧集。

### 5.11 标记完结

`Drama.finishStatus`（`ONGOING` / `FINISHED`）影响完结榜（见 `c03-content` 5.5）。

| 项 | 规则 |
|---|---|
| 谁能改 | `SUPER_ADMIN` / `CREATOR`（仅自己的剧） |
| 何时能改 | **任何状态**都可改（含在架） |
| 方向 | 双向（`ONGOING` ⇄ `FINISHED`），改错可撤销 |

完结状态**不影响任何鉴权判定**，纯粹是展示与榜单用途，所以不需要走审核。

> ⚠️ **但它不是完全无风险**：`c03-content` 的完结榜按 `finishStatus` 过滤 +
> `playCount` 排序，池子越小排名越靠前。一个从未过审的剧标上 `FINISHED`
> 虽然进不了榜（`c03` 还会按 `auditStatus` 过滤），但**在架的剧**可以靠
> 「只留少数几部标完结」来挤榜位。MVP 接受这一点（创作者只能操作自己的剧，
> 且榜单本身也按播放量排序），但值得记一笔：**若将来发现刷榜，
> 第一个要加的就是「完结榜的最小集数门槛」**。

> 增量审核通过后**不自动改** `finishStatus` —— 由创作者手动标记，
> 因为「传完最后一集」和「这部剧完结了」不是一回事（可能还有番外）。

### 5.12 删除集

⚠️ **本节早期版本有一个会删掉「曾播出过」的集的漏洞**（见下方「为什么不能只看
`auditStatus`」），现已改成**有序判定链**。表格形式的规则在这里不适用 ——
多行条件互相重叠，实现只能靠猜哪一行优先。

**判定链（顺序不可调换，先命中先返回）：**

| 序 | 条件 | 结果 |
|---|---|---|
| ① | 该集 `approvedAt IS NOT NULL` **或** `auditStatus = 'APPROVED'` | ❌ **`20413`** 已播出 / 已过审的内容，不能删 |
| ② | 剧 `auditStatus = PENDING` | ❌ **`20410`** 先撤回整剧审核 |
| ③ | 该集 `auditStatus = PENDING` | ❌ **`20410`** 先撤回该集审核 |
| ④ | 该集有**用户数据**（unlock / history / comment / like 任一 > 0） | ❌ **`20417`** 只能下架不能删 |
| ⑤ | 以上都不命中 | ✅ 允许删除 |

> ⚠️ **链① 的两条判据都必须保留，缺一条就会开出一条删除路径：**
>
> | 判据 | 缺了它会怎样 |
> |---|---|
> | `auditStatus = 'APPROVED'` | 已过审但 `approvedAt` 尚未落库的集（写入端在 b04）会被放行 —— 删除**没有审核兜底** |
> | `approvedAt IS NOT NULL` | **这正是下方那段事故**：被举报下架（`REJECTED`）但播出过的集变得可删 = 举报处置证据被销毁 |
>
> 两条互为兜底，`20413` 的文案「该剧集已过审，不允许修改或删除」对两条都成立。
> 单测里两条各有一条用例（`approvedAt` 非空 + `REJECTED`；`APPROVED` + `approvedAt` 为 null）。

#### ⚠️ 与「删除剧」（5.9）的口径差异 —— 故意的，不是疏漏

| 操作 | 闸门 |
|---|---|
| **删除剧**（5.9） | **恒定拒绝**（`20424`），**不看任何状态** —— 只能下架 / 上架 |
| **删除集**（本节） | 链① 已过审或播出过即拒；链④ 零用户数据 |

2026-10 之前两者的口径是「删剧更松（可删弃稿）、删集更严」，**现在删剧
整条路径关闭**，所以「删剧会把已播出的集一起删掉」这个分叉**已不存在** ——
剧根本删不掉，弃稿剧只能下架或留在库里（见 5.9 的「已知并接受」）。

> ⚠️ 链④ 的「与 §5.9 同构」只指**闸门本身**（零用户数据），
> 且 §5.9 自 2026-10 起已整体停用 —— 这句历史措辞不再指向任何现行规则。
> **删集的链④ 仍然生效**（它有独立的抛出点 `EPISODE_HAS_USER_DATA`）。

#### ⚠️ 为什么不能只看 `auditStatus`（这是本节最要紧的一处）

`b07-interaction` 的举报处置 `OFFLINE_EPISODE` 会把一个**已播出**的集
`auditStatus` 置为 `REJECTED`。早期表格里有一行是
「剧 `APPROVED` + 集 `DRAFT`/`REJECTED` → ✅」——**正好命中它**：

```
① 某集已过审、在线，用户看过、评论过、花金币解锁过
② 管理员处置举报 → shelfStatus=OFFLINE + auditStatus=REJECTED
③ 创作者看到「剧 APPROVED + 集 REJECTED」→ 判定可删
④ 删除撞 episode_unlock / play_history 的 RESTRICT 外键 → 90002 + HTTP 500
```

`20260928160501_init/migration.sql` 实测：`episode_unlock_episode_id_fkey`、
`play_history_episode_id_fkey`、`comment_episode_id_fkey`、
`user_like_episode_id_fkey` **全部是 `ON DELETE RESTRICT`**。

而早期文档把这种情况归为「数据不一致（有人手改过库）」并说"让它 500"——
**归因错了**：这是**正常的举报处置路径**，不是什么异常数据。
判据 `approvedAt`（见 0.1）与闸门 ④（零用户数据）一起把它堵住。
**注意闸门 ④ 兜不住它**：处置后的集可能确实没有付费/评论数据，
所以链① 的 `approvedAt` 判据是**唯一**能拦住这条证据销毁路径的东西 ——
2026-10 的复核正是据此**保留**了它（同时新增了 `auditStatus` 判据）。

#### 删除事务

```ts
await prisma.$transaction(async (tx) => {
  // ⚠️ 走到这里说明闸门 ④ 已确认这四张表对该集都是空的，
  //    下面的 deleteMany 是**防御性**的（防"校验与写入之间"有并发写入），
  //    不是清场 —— 真删掉用户数据是不允许的
  await tx.commentLike.deleteMany({ where: { comment: { episodeId: id } } });
  await tx.comment.deleteMany({ where: { episodeId: id } });
  await tx.userLike.deleteMany({ where: { episodeId: id } });

  // ⚠️ **不要删 drama_audit_log**。它的 episodeId 外键是 SET NULL
  //    （migration.sql:455），删集不会挡，日志会**自动保留**并把 episodeId 置空。
  //    早期草稿写了一句 deleteMany({ where: { episodeId: id } })，
  //    那会连 b07 写的「举报处置：xxx」证据一起销毁 —— 与 b07 5.4
  //    「举报处置要能追溯」的硬要求直接冲突，且这行**根本不必要**。
  await tx.dramaEpisode.delete({ where: { id } });

  await this.refreshTotalEpisodes(tx, dramaId);   // 见 5.13
  // ⚠️ **`allowPublish: false`** —— 删集绝不能让剧上线，
  //    否则「删掉最后一个被驳回的集」会让一部从未通过的剧自动发布，
  //    而 §5.4 的七项前置一道都没跑。见 5.15「上线必须经过审核」。
  await this.dramaStatus.recompute(tx, dramaId, { allowPublish: false });
});
```

> **`episode_unlock` / `play_history` 不做任何清理**，任何情况下都不做。
> 它们存在就意味着这一集播出过、用户付过费 —— 那时闸门 ①/④ 已经拒绝了删除。
> 若仍然撞了 RESTRICT 外键，那就是**真的数据不一致**，让它 500 并记 error 日志。

### 5.13 `totalEpisodes` 的口径

**定义为「该剧的剧集总条数」，包含未过审、未上线的集。**

```ts
await tx.drama.update({
  where: { id: dramaId },
  data: { totalEpisodes: await tx.dramaEpisode.count({ where: { dramaId } }) },
});
```

**维护时机**：新增集、删除集之后。**增量审核通过后不重算**（条数没变）。

抽一个 `refreshTotalEpisodes(tx, dramaId)` 由那两处共用 ——
散着写迟早有一处漏掉，而它漏掉的后果是「`20406` 用的是过期分母」（见 5.4）。

> ⚠️ 因此 `totalEpisodes` **可能大于实际可播集数**（有集还没过审）。
> **客户端渲染选集列表时必须用 `episodes` 数组的长度，不能用 `totalEpisodes`** ——
> 见 `c03-content` 5.4。`totalEpisodes` 只用于「共 N 集」这类展示。

### 5.14 `epNo` 由服务端生成

**不接受客户端传入 `epNo`**：

```ts
const maxEp = await tx.dramaEpisode.aggregate({
  where: { dramaId }, _max: { epNo: true },
});
const epNo = (maxEp._max.epNo ?? 0) + 1;
```

理由：

- 客户端传 `epNo` 会撞 `UNIQUE(dramaId, epNo)`，处理冲突的代码很啰嗦
- 并发新增时会竞态（两个请求都取到同一个 `max`）
- 剧集顺序本来就靠 `reorder` 接口调整，上传顺序 ≠ 最终顺序

**并发保护**：用**外层重试循环**，`P2002` 时**重开整个事务**。

⚠️ **不能在同一事务里 catch 后重插** —— Prisma 的交互式事务内某条语句抛错后，
该事务已被标记为失败，后续语句必然再失败：

```ts
// ❌ 这个 tx 在第一次 P2002 之后已经废了
await prisma.$transaction(async (tx) => {
  try {
    return await tx.dramaEpisode.create({ data: { dramaId, epNo: await next(tx), ... } });
  } catch (e) {
    if (isPrismaError(e, 'P2002')) {
      return await tx.dramaEpisode.create({ data: { dramaId, epNo: await next(tx), ... } });
    }
    throw e;
  }
});
```

```ts
// ✅ 外层循环，每次重试都开新事务
async createEpisode(dramaId: number, data: CreateEpisodeDto) {
  try {
    return await retryOnConflict(() =>
      prisma.$transaction(async (tx) => {
        const maxEp = await tx.dramaEpisode.aggregate({
          where: { dramaId }, _max: { epNo: true },
        });
        const epNo = (maxEp._max.epNo ?? 0) + 1;
        return tx.dramaEpisode.create({ data: { dramaId, epNo, ...data } });
      }),
    );
  } catch (e) {
    // ⚠️ **这一步不能省。** `retryOnConflict` 按设计把最后一次的 P2002
    //    **原样 rethrow**，未捕获的它会被全局过滤器映射成 `90001` + HTTP 500。
    //    而 `20415` 需要在这里转出来 —— 早期草稿把
    //    `if (isPrismaError(e,'P2002') && attempt < 2) continue; throw e;` 写在
    //    循环里，`attempt === 2` 时条件恒 false，**`throw new BizException(20415)`
    //    那一行永远不可达**，实际返回的是 500。
    if (isUniqueViolation(e)) throw new BizException(EC.EPISODE_NO_CONFLICT);
    throw e;
  }
}
```

`retryOnConflict(fn, attempts = 3)` 在 `src/common/prisma-error.ts`，
注释里就点名了「典型场景：b03-content 5.14 分配 `epNo`」——直接用它，别自己写循环。

**重试 3 次**而不是 1 次 —— 3 个以上并发创建时，各方的重试可能同时取到
同一个新 `max`，一次重试预算不够。也不能无限循环。

> 更彻底的做法是在 `drama` 上维护 `nextEpNo` 计数列，用原子自增分配。
> MVP 不做 —— 剧集创建的并发量极低（一个创作者同时加两集已属罕见）。

`reorder` 是唯一的顺序调整入口（见 5.8）。

### 5.15 `recomputeDramaStatus()` —— 剧状态由剧集状态派生

**本模块导出 `DramaStatusService`，供自己与 `b04-audit` 共用。**

```ts
/**
 * ⚠️ **`allowPublish` 必填、无默认值** —— 每个调用点都必须显式声明意图。
 * 「剧能不能在这一刻上线」后果不可逆（`publishedAt` 一落库定价就永久锁死），
 * 所以忘了传应该是**编译错误**，不是线上事故。
 */
export interface RecomputeOptions {
  /** 本次调用是否允许把剧推到 ONLINE（即是否允许写 `publishedAt`） */
  allowPublish: boolean;
}

/** 只含状态字段 —— ⚠️ 不要用 `Promise<Drama>`：分支 ①/⑥ 会把查出来的行原样返回，
 *  而那时 select 里没有的字段是 undefined，JSON 序列化会把它们**整个丢掉**，
 *  b04 的 review 响应就会出现「字段时有时无」。 */
export interface DramaStatusVo {
  /** ⚠️ 叫 `dramaId` 而不是 `id` —— b04 的 review 响应里就是 `dramaId`
   *  （`b04-audit.md` 的响应样例），叫 `id` 序列化出来对不上 */
  dramaId: number;
  auditStatus: AuditStatus;
  shelfStatus: ShelfStatus;
  publishedAt: Date | null;
}

@Injectable()
export class DramaStatusService {
  /** 幂等。可在任意改变剧集 `auditStatus`、或改变该剧集集合的操作后调用 */
  async recompute(
    tx: Tx,
    dramaId: number,
    opts: RecomputeOptions,
  ): Promise<DramaStatusVo>;
}
```

#### 为什么放在本模块

- 规则是「剧状态由剧集状态派生」—— **内容领域**的约束，不是审核领域的
- 本模块的 `submit` / `episodes/submit` 与 `b04` 的 `review` 都要用
- 若放在 `b04`，本模块就要反向依赖 `b04`，而 `b04` 已经依赖本模块 → **循环依赖**

#### 完整规则

```ts
async recompute(tx: Tx, dramaId: number): Promise<DramaStatusVo> {
  const drama = await tx.drama.findUniqueOrThrow({
    where: { id: dramaId },
    // ⚠️ 必须 select 全 —— ① 与 ⑥ 会把它**原样返回**，
    //    而 b04 的 review 响应要用到 auditStatus / shelfStatus / publishedAt。
    //    只 select publishedAt 会让这些字段在 JSON 里**消失**（undefined 不序列化）
    select: { id: true, auditStatus: true, shelfStatus: true, publishedAt: true },
  });

  // ⚠️ ① 已上线**且仍在审定态**的剧：直接返回
  //    「审核通过」是上线时的一次性既成事实，后来新增集出问题不该回溯推翻它。
  //
  //    ⚠️ **`auditStatus === 'APPROVED'` 这一半不能省 —— 早期版本漏了它，
  //    会让「下架重审」整条流程死锁**：
  //      publishedAt 非空 → 永远早退 → 剧停在 DRAFT → 谁也救不回来
  //      （重新上架要求 APPROVED、再 withdraw 要求 PENDING/APPROVED+OFFLINE、
  //       submit 因集已 APPROVED 而不命中、删除因有用户数据被拒）。
  //      连 b04 的 POST /audit/recompute 这个"修复接口"调的也是本方法，一起被挡。
  //    判据是「当前处于已上线/已下架态」而不是「曾经上线过」——
  //    后者正是让撤回后的剧永远回不到线上的原因。
  if (drama.publishedAt !== null && drama.auditStatus === 'APPROVED') {
    return drama;
  }

  const [draft, pending, approved, rejected] = await Promise.all([
    tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'DRAFT' } }),
    tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'PENDING' } }),
    tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'APPROVED' } }),
    tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'REJECTED' } }),
  ]);

  // ② 有待审的集 → 剧待审，不可见
  //    ⚠️ 一并清 auditRemark —— 剧可能刚从 REJECTED 回来，
  //    不清的话审核列表会显示一条**过期的驳回理由**（如「封面不合规」）
  if (pending > 0) {
    return tx.drama.update({ where: { id: dramaId },
      data: { auditStatus: 'PENDING', shelfStatus: 'OFFLINE', auditRemark: null } });
  }

  // ③ 有草稿集（创作者还在编辑）→ 剧退回草稿
  //    防御性分支：保证「集全为草稿」时剧不会停在错误状态
  if (draft > 0) {
    return tx.drama.update({ where: { id: dramaId },
      data: { auditStatus: 'DRAFT', shelfStatus: 'OFFLINE', auditRemark: null } });
  }

  // ④ 无待审无草稿但有驳回 → 整剧未通过
  if (rejected > 0) {
    const ep = await tx.dramaEpisode.findFirst({
      where: { dramaId, auditStatus: 'REJECTED', auditRemark: { not: null } },
      orderBy: { updatedAt: 'desc' }, select: { auditRemark: true },
    });
    return tx.drama.update({ where: { id: dramaId },
      data: { auditStatus: 'REJECTED', shelfStatus: 'OFFLINE',
              auditRemark: ep?.auditRemark ?? null } });   // 供列表页展示
  }

  // ⑤ 全部通过且有内容 **且本次调用允许发布** → 上线
  //
  // ⚠️ `opts.allowPublish` 这一道不能省 —— 见下方「上线必须经审核」
  if (approved > 0 && opts.allowPublish) {
    return tx.drama.update({ where: { id: dramaId },
      data: {
        auditStatus: 'APPROVED', shelfStatus: 'ONLINE', auditRemark: null,
        // ⚠️ `?? new Date()` 而不是直接 `new Date()` ——
        //    修好分支 ① 之后，本分支会**第二次**走到「下架重审」的剧上，
        //    直接覆盖会把首次上线时间重置成今天，污染 c03 的新剧榜
        //    （publishedAt DESC）与飙升榜（playCount / daysSince(publishedAt)）
        publishedAt: drama.publishedAt ?? new Date(),
      } });
  }

  // ⑥ 一集都没有 → 不动
  return drama;
}
```

#### ⚠️ 上线必须经过审核（2026-09-30 产品决策）

**「上线」只能由「提交审核 / 审核通过」这类显式发布意图触发，不能是内容编辑的副作用。**

反例（`deleteEpisode` 曾经会触发）：

```
① 剧有 E1(已过审)、E2(被驳回)，剧是 REJECTED，publishedAt = null
② 创作者删掉 E2（合法：它没播出过、无用户数据）
③ 计数变成 approved=1、其余全 0 → 分支 ⑤ 命中 → **剧自动上线**
   → 而 §5.4 的七项提交前置（封面/切片/定价/分类…）一道都没跑
   → publishedAt 落库 → 定价被硬规则 2 **永久锁死**
```

**删一集不该产生不可逆的副作用。**

所以 `recompute` 的 `allowPublish` 由调用点显式声明：

| 调用方 | `allowPublish` | 为什么 |
|---|---|---|
| `b04-audit` 的 `review`（通过） | **`true`** | 这就是审核，是唯一的显式发布意图 |
| `b03` 的 `POST /dramas/:id/submit` | **`true`** | 创作者显式请求发布；**且这一刻会跑完整的七项前置校验** |
| `b03` 的新增集 / 删除集 | **`false`** | 内容编辑只允许把剧状态**往下推**，永远不往上 |

> ⚠️ **传 `false` 而分支 ⑤ 本来会命中时，剧状态不动**（走分支 ⑥）——
> 它会停在 `REJECTED` 且所有集已过审。**这不是死锁**：
> 创作者重新 `POST /dramas/:id/submit` 即可上线，而那一次会跑完整校验。
> （`submit` 对全 `APPROVED` 的剧是空操作，但 `recompute` 仍会执行且允许发布。）

> ⚠️ **`allowPublish` 是必填参数，没有默认值** —— 忘了传是编译错误。
> 如果给它一个默认值，「删除集忘了传」就会静默地自动上线。

#### 各分支的触发场景（对照表）

| 分支 | 触发场景 |
|---|---|
| ① 早退 | 已上线剧新增集被审（通过或驳回）—— **剧状态完全不变** |
| ② `PENDING` | `submit` 把集置为 `PENDING` 之后 |
| ③ `DRAFT` | 集全为 `DRAFT` 时 —— **防御性分支**，保证不会停在错误状态 |
| ④ `REJECTED` | 首次审核中，有集被驳回且无待审集 |
| ⑤ `APPROVED + ONLINE` | 首次审核全部通过 → **自动上线** |
| ⑥ 不动 | 新建的剧还没有任何集 |

#### 两条实现约束

- **`approved > 0` 不能省** —— 一部一集都没有的剧（`totalEpisodes = 0`）
  不该被置为在线。虽然 5.4 的提交校验要求至少 1 集，但重算是独立调用的，要自己兜住
- **`publishedAt` 只被写一次** —— 靠 `drama.publishedAt ?? new Date()` 保证，
  **不是**靠分支 ① 早退。修好分支 ① 之后，「下架重审」会第二次走到分支 ⑤，
  那时必须保留原值（见分支 ⑤ 的注释）

#### 谁调用它

| 调用方 | 时机 | `allowPublish` |
|---|---|---|
| `b03-content` `POST /dramas/:id/submit` | 集置 `PENDING` 后 | **`true`** |
| `b03-content` `POST /episodes/submit` | 增量集置 `PENDING` 后（已上线剧走分支 ①，无变化） |
| `b03-content` `PUT /dramas/:id/free-episodes` | ❌ 不调 —— 它只改 `isFree`，不碰 `auditStatus` 也不改集集合 |
| `b03-content` `PUT /dramas/:id/episodes/reorder` | `epNo` 变了（见 5.8 步骤 ⑤）。⚠️ 它**不改 `auditStatus` 也不改集集合**，所以通用规则覆盖不到它 —— 列在这里是显式的例外 | **`false`** |
| `b03-content` `POST /dramas/:id/episodes`（新增集） | 防御性：只有**从未上线过**的剧会被分支 ③ 影响；已上线剧（`publishedAt` 非空 + `APPROVED`）恒走分支 ① | **`false`** |
| `b03-content` `DELETE /episodes/:id`（删集） | ⚠️ **这条能真的命中分支 ⑤**（见上方「上线必须经过审核」），必须传 `false` | **`false`** |
| `b04-audit` `POST /audit/review` | 批量改集后 | **`true`** |
| **`b07-interaction` `OFFLINE_EPISODE`（举报下架）** | ❌ **不调** —— 见下方 ⚠️ | — |
| **`b03-content` `POST /dramas/:id/withdraw`** | ❌ **不调用** —— 它显式设置剧状态，见 5.5 的说明 | — |

**漏掉任何一处调用，剧状态就会和集状态漂移。**

> ⚠️ **`b07` 的举报处置不调 `recompute`** —— 决策 2026-09-30。
>
> **理由**：`recompute` 派生的是**审核结论**，而举报处置处置的是**单集可见性**。
> 调它有两个副作用：① 可能把「举报处置：xxx」写进 `drama.auditRemark`
> （那个字段的语义是审核驳回理由，创作者会误以为是审核意见）；
> ② 举报的创建不校验可见性（`c06` 的 `POST /reports`），处置时剧可能已 `DRAFT`，
> 那时早退不成立、分支 ③/④ 会真的跑，把剧推成 `REJECTED`。
>
> **代价（明确接受）**：剧状态可能**短暂漂移** —— 唯一一个 `APPROVED` 的集被
> 举报下架后，剧仍停在 `APPROVED + ONLINE`。
> **不是漏洞**：那个集自己是 `REJECTED`，用户看不到它（`c05-play` 要求集级
> `ONLINE`）；且任何后续审核动作都会让 `recompute` 纠正回来。
> b07 文档已同步写明。
>
> **判断一处写操作要不要调 `recompute` 的通用规则**：
> 「这个操作改了 `drama_episode` 的 `auditStatus`，或改了该剧的集集合」→ 要调。

### 5.16 操作审计（`s00-common` 的强制项）

**早期文档全文只出现一次 `adminOperationLog`（5.10 的下架），零个 `@LogAction`。**
而 `s00-common` 把 `DRAMA_OFFLINE` / `DRAMA_ONLINE` 列进了高危操作清单
（§6.4），并在 §6.3 明确要求「改价、调金币、调 VIP、改配置」这类需要
before/after 的操作**由 Service 显式写带完整 detail 的日志**。

#### 两个实现约束

1. **不要在事务里手写日志。** `OperationLogInterceptor` 是
   **事务外、fire-and-forget**（`operation-log.interceptor.ts:146-155` 的
   `write()` → `void this.doWrite(...).catch(...)`）。
   同一个接口既标 `@LogAction` 又在 Service 里写，会出现**两条语义不同的日志**。
   规则：**普通写操作用 `@LogAction`；需要 before/after 的，由 Service 显式写一条**
   （此时该接口不再标 `@LogAction`，避免重复）。
2. ⚠️ **`targetType` 必须显式给。** `deriveTargetType` 取的是控制器路径第一段
   （`operation-log.interceptor.ts:88-102`），b03 的所有接口都会得到 `'content'` ——
   于是 `PUT /episodes/:id` 写进去的 **episodeId** 和
   `PUT /dramas/:id/shelf` 写进去的 **dramaId** 混在同一个 `targetType` 下，
   **排查时无法区分**（会把 episodeId=12 当成剧 12）。

#### 逐接口清单

| 接口 | action | targetType | 备注 |
|---|---|---|---|
| `POST /dramas` | `CREATE_DRAMA` | `drama` | |
| `PUT /dramas/:id` | `UPDATE_DRAMA` | `drama` | |
| `DELETE /dramas/:id` | `DELETE_DRAMA` | `drama` | ⚠️ 路由保留但**恒定拒绝** `20424`（5.9）—— 日志照记（失败也是审计事实） |
| `POST /dramas/:id/submit` | `SUBMIT_DRAMA` | `drama` | |
| `POST /dramas/:id/withdraw` | `WITHDRAW_DRAMA` | `drama` | |
| `PUT /dramas/:id/shelf` | `DRAMA_ONLINE` / `DRAMA_OFFLINE` | `drama` | **`s00` 已登记** |
| `PUT /dramas/:id/sort` | `SORT_DRAMA` | `drama` | |
| `PUT /dramas/:id/finish` | `FINISH_DRAMA` | `drama` | |
| `PUT /dramas/:id/free-episodes` | — | — | **Service 显式写 before/after**（金额相关） |
| `POST /dramas/:id/episodes` | `CREATE_EPISODE` | `drama_episode` | |
| `PUT /episodes/:id` | `UPDATE_EPISODE` | `drama_episode` | |
| `DELETE /episodes/:id` | `DELETE_EPISODE` | `drama_episode` | |
| `POST /episodes/submit` | `SUBMIT_EPISODE` | `drama_episode` | 批量，`targetId` 为 null |
| categories / tags / banners 的写接口 | `CREATE_/UPDATE_/DELETE_*` | `category` / `tag` / `banner` | ⚠️ 见下 |

> ⚠️ **taxonomy 的 `targetType` 必须显式传，不能靠拦截器推导。**
> 三个控制器都是 `@Controller('admin/content')` —— 推导出来全是 `content`，
> 三种资源就分不开了。（剧那部分不受影响：`deriveTargetType` 取的是
> 路径第一段，全模块都是 `content`，所以它们本来就逐个显式标了。）
>
> ⚠️ **`POST` 的 `targetId` 是 `null`** —— 新资源的 id 只有 Service 知道，
> 而拦截器只有 `req.params` 和 `req.body`，`POST /categories` 的路径里
> 没有 id。**要查「谁建了哪个分类」得靠 `detail.body.name`**
> （名称唯一，Service 会查重）。这与 `CREATE_EPISODE` 的取舍同源
> —— 让 Service 写日志会与拦截器产生两条语义重复的记录。
> `PUT` / `DELETE` 有 `:id`，`targetId` 准确。

> **改价（`PUT /dramas/:id` 里改 `episodePriceCoin`）**：它走的接口同时改其它字段，
> 不适合让 Service 独占日志。取中间方案 —— 标 `@LogAction({ action: 'UPDATE_DRAMA' })`，
> 而**改价能否发生是硬规则 2 判的**（`publishedAt` 非空即 `20411`），
> 所以实际能改价的场景只有「从未上线过的剧」，风险本就低。
> **调免费集数**则必须 before/after：`PUT /dramas/:id/free-episodes`
> 不标 `@LogAction`，由 Service 写一条带 `{ before, after }` 的日志。

### 5.17 ⚠️ 状态组合速查表（实现与验收的自查清单）

本文档的多数分歧都来自「某个状态组合下允许做什么」没有一个统一出处。
下表把 `drama.auditStatus` × `drama.shelfStatus` × 集的 `approvedAt` / `auditStatus`
的**主要可达组合**列出来。

> ⚠️ **它不是完备的，别当成"不在表里就是 bug"。**
> 集的 `approvedAt` 在同一部剧里**可以混合**（部分通过的剧、举报处置过的集、
> 撤回后重审的剧都会产生混合态），穷举会爆炸。本表的用途是
> **给实现者一个可达性的直觉**，而**每一条具体的操作判定一律以
> §5.1 的可编辑性判据与 §5.12 的判定链为准**，不要拿本表去反推。

| # | 剧 audit | 剧 shelf | 剧 publishedAt | 集 approvedAt | 集 audit | 场景 | 允许的操作 |
|---|---|---|---|---|---|---|---|
| 1 | `DRAFT` | `OFFLINE` | null | null | `DRAFT` | 新建的剧 | 自由编辑、加集、删集、提交（**删剧恒被拒**，见 5.9） |
| 2 | `PENDING` | `OFFLINE` | null | null | `PENDING` | 首次提审中 | **只读**，改动一律先 `withdraw` |
| 3 | `REJECTED` | `OFFLINE` | null | null | `REJECTED`/`DRAFT` | 首次被驳回 | 自由编辑、加集、删集、重新提交（**删剧恒被拒**） |
| 4 | `REJECTED` | `OFFLINE` | null | **非空** | `APPROVED` | **部分通过**被驳回的剧（审核员只批了一部分） | 已过审的集**锁定**；未过审的可改可删 |
| 5 | `APPROVED` | `ONLINE` | 非空 | 非空 | `APPROVED` | 正常在线 | 只能加集；已有集全锁；定价、会员折扣与 VIP 免费集数均锁（`20411`） |
| 6 | `APPROVED` | `OFFLINE` | 非空 | 非空 | `APPROVED` | 超管下架 | 同 #5 + 可 `withdraw` 去改内容 |
| 7 | `APPROVED` | `ONLINE` | 非空 | 非空 | `APPROVED` + 个别 `REJECTED` | 某集被举报下架 | 同 #5；**被举报的那集可换片**（它已离线），改完须重审；**但不可删**（`approvedAt` 非空） |
| 8 | `DRAFT` | `OFFLINE` | **非空** | **非空**（撤回前已过审的集）/ `null`（增量集） | `DRAFT` | **下架 + 撤回**（返工中） | 自由编辑（**定价除外**）—— 这是「改已播出内容」的唯一通道 |
| 9 | `PENDING` | `OFFLINE` | **非空** | **非空** / `null` | `PENDING` | 重审提审中 | 只读，改动先 `withdraw` |
| 10 | `APPROVED` | `ONLINE` | **非空** | 非空 | `APPROVED` | 重审通过 → 回到在线 | 同 #5 |
| **11** | **`REJECTED`** | `OFFLINE` | **非空** | 非空 | `APPROVED` / `REJECTED` | **重审被驳**（#8 → 提交 → 部分通过部分驳回） | 已过审的集**锁定**；可 `withdraw` 再返工（见 5.5）；**删剧恒被拒**（`20424`），删集看链① |
| **12** | `DRAFT` | `OFFLINE` | null | 非空 | `APPROVED` | **部分通过后被驳回**的剧，创作者又加了一集 → 分支 ③ 把剧推回 `DRAFT` | 已过审的集**可改**（剧 DRAFT = 返工态）；⚠️ 加集**会顺带清掉 `drama.auditRemark`** |
| **13** | `APPROVED` | `OFFLINE` | **非空** | 非空 | `APPROVED` / `REJECTED` | #6 的在线态被超管下架，且其中有被举报处置过的集 | ⚠️ **全部锁定** —— 剧已下架但**未撤回**，超管可直接重新上架，此时改内容会绕过审核（见 5.1 的护栏） |

**几处容易看漏的**：

- **#4 与 #12 说明「剧的状态」不能决定「集能不能改」** —— 审核员部分通过、
  部分驳回时，同一部剧里 `APPROVED` 与 `REJECTED` 的集并存。
  §5.12 的判定链**必须逐集判**（这也是链① 用 `approvedAt` / `auditStatus`
  而不是剧状态的原因）。
- **⚠️ #8 与 #1 只差 `publishedAt`，但 #8 的集维度必然是"有 `approvedAt` 非空的集"**
  —— 因为 `publishedAt` 非空意味着走过分支 ⑤，而分支 ⑤ 要求 `approved > 0`。
  早期版本把 #8 的集 `approvedAt` 写成 `DRAFT`（一个状态值填进了 DateTime 列），
  掩盖了这个事实。
- **#7 是「换片」与「删除」两个判据分道扬镳的地方**：被举报下架的集
  `auditStatus` 是 `REJECTED`、`shelfStatus` 是 `OFFLINE` ——
  **可以换片**（已离线，改完重审），**不可以删除**（`approvedAt` 非空，
  用户付费拿到的内容不能消失）。
  只看 `auditStatus` 会让它变成「可删」（**链① 保留 `approvedAt` 就是为了堵它**），
  只看 `shelfStatus` 也会让它变成「可删」，两个判据必须各管各的。
- **⚠️ #11 是修好 §5.15 分支 ① 之后才出现的状态**（上一轮复核发现），
  也是 5.5 必须允许从 `REJECTED` 撤回的原因 —— 否则它是个死胡同。
- **⚠️ #11 与 #12 的「允许的操作」列对钱的两格不适用**：它们
  `publishedAt` 非空，所以定价、会员折扣与 VIP 免费集数恒 `20411`、免费集数只能走超管接口。
  这对 §5.1 矩阵的 **`REJECTED` 列**同样成立（早期只给 `DRAFT` 列加了注）。

### 5.18 运营位（Banner）

#### 5.18.1 `linkType` × `linkValue` 是一对，必须校验一致性

| `linkType` | `linkValue` 要求 | 不校验会怎样 |
|---|---|---|
| `NONE` | **必须为空** | 存了一个不生效的链接，运营以为配上了 |
| `DRAMA` | 必须是**真实存在**的剧 id | C 端点进去是空白页（弱引用，无外键） |
| `URL` | 必须是 `http(s)://` 的合法地址 | C 端跳转到 `javascript:` → **存储型 XSS** |

⚠️ **`URL` 的白名单协议不能省**：`new URL('javascript:alert(1)')`
**能解析成功**，只判断「能不能解析」会把它放行。

⚠️ **`DRAMA` 的 id 必须整体是数字**：`parseInt('12abc')` 得到 `12`，
那样 `12abc` 会被当成剧 12 存下来 —— 看着能用，但语义是错的。

#### 5.18.2 ⚠️ 部分更新要按**最终态**校验

只传 `linkType` 或只传 `linkValue`，都会得到自相矛盾的组合
（比如原有的 `linkType = NONE` 配上新传的 `linkValue`）。
所以先把「改动后长什么样」组装出来，再整体校验。

**但有一个必须特判的分支**：`linkType` 改成 `NONE` 时**自动清空** `linkValue`。

不特判的话，运营想把「带链接的 banner」改成「纯图片」会撞上
「NONE 时不能填跳转值」—— 因为库里那个旧的 `linkValue` 被当成了
"本次要写的值"，而运营**根本不知道那个值是什么**，也拿不到。

#### 5.18.3 时间窗

`endAt` 必须**晚于** `startAt`（`20422`）。写反的 banner **永远不会展示**，
而管理端列表看起来一切正常 —— 最典型的「静默失效」。

单边为空是**合法**的：`startAt = null` 立即生效，`endAt = null` 长期有效。

#### 5.18.4 图片契约（与 `drama.cover` 同构）

桶内相对路径 `banner/{文件名}` + COS 存在性。**两道缺一不可**：

| 只做哪一道 | 会怎样 |
|---|---|
| 只校验格式 | 填一个不存在的对象能过 → C 端裂图，而**管理端看不出来** |
| 只校验存在性 | 能填 `https://evil.example.com/x.jpg` → C 端 `<img src>` 渲染外域 |

⚠️ 两种情况都返回 `20423`（**b03 段**），不复用通用的 `10001`：
`10001` 在 DTO 校验失败时是 HTTP **400**、在 Service 里抛时是 HTTP **200**，
按状态码分派的客户端会在同一个码上走错分支。

⚠️ **`linkValue` 的长度必须在 URL 归一化之后再判一次。** DTO 的
`@MaxLength(512)` 量的是**原始输入**，而 `new URL().toString()` 会把非 ASCII
百分号编码 —— **一个汉字 3 字节 → 9 个字符**。实测：入参 74 字符
（含 60 个汉字）归一化后是 **554 字符**，超过 `link_value VARCHAR(512)`，
MariaDB 报 `LengthMismatch` → Prisma 映射为 `P2000` → **`90002` + HTTP 500**。

⚠️ 与封面不同，**不按 admin 分目录** —— 运营位是全平台的编排资源，
不像剧那样有归属。

> **已知缺口**：`s01-upload` 只签发 `episode` 场景，**运营位图没有上传通道**。
> 本批仍做了完整校验（放松会立刻产生 C 端裂图，且事后无法补救），
> 代价是运营目前需要手动把图放进桶的 `banner/` 目录。
> 等有了上传通道，这里不需要改。

#### 5.18.5 ⚠️ 「删剧时降级运营位」已随删剧禁用而删除（死代码）

`banner.linkValue` 对剧是**弱引用**（存的是 id 字符串，没有外键）。
**2026-10 之前**，删剧的事务里会把指向它的运营位降级成「纯图片」，
防止 C 端点进去是空白页：

```ts
// ⚠️ 已经删掉的死代码 —— 剧不再可删，这段永远不会执行
await tx.banner.updateMany({
  where: { linkType: 'DRAMA', linkValue: String(id) },
  data: { linkType: 'NONE', linkValue: null },
});
```

**为什么现在删掉**：剧任何情况下都删不掉（5.9），「剧被删掉后留下死链」
这个前提**不存在**了。留着它反而有害 —— 一旦有人（误）恢复它，
运营会看到一条**指向存活剧的 banner 被静默改成不跳转**。

> ⚠️ **原来这里记的那个「毫秒级竞态盲区」也随之消失**，不需要再修：
> 它说的正是「另一个管理员删剧的降级与本次 `banner.create` 交错」。
> 剧删不掉 → 没有降级 → 没有交错。
>
> ⚠️ 但**弱引用本身的读侧兜底仍然值得做**：如果将来真的出现「banner
> 指向不存在的剧」（例如直接改库），`c03-content` 的读侧应能识别并跳过。
> 当前 `banner.create` / `banner.update` 的 `resolveLink` 已经校验
> `linkType = DRAMA` 的目标存在性（`20421`，见 5.18.1）。

⚠️ `link_value` 是 **`VARCHAR`**，必须 `String(id)` —— 写成数字 `12`
永远匹配不上，且失败是**静默**的（`updateMany` 返回 `count: 0`，不报错）。
这条仍然适用于**校验**（`resolveLink` 比对目标 id 时的类型口径）。

#### 5.18.6 列表口径

管理端列表**不过滤 `status`、不过滤时间窗** —— 运营要能看到并修改
已过期 / 已禁用的运营位，否则「过期了就再也改不了」。
C 端的口径（只返回 `ENABLED` 且在窗口内的）在 `c03-content` 侧。

⚠️ `sort` 是**展示位**（**升序**，小的在前），与 `drama.sort`
（推荐加权，**降序**）**方向相反**。同名不同向，抄错不会报错，
只是运营看到的顺序反了。

⚠️ **本模块的写接口没有引用保护的是 banner**：它不被任何表引用，
删掉不影响内容数据。

## 六、错误码（本模块占用 `20400-20499`）

| 码 | 含义 |
|---|---|
| `20401` | 剧不存在或无权访问 |
| `20402` | 至少需要 1 集才能提交审核 |
| `20403` | 请先上传封面 |
| `20404` | 有剧集的切片文件尚未就绪 |
| `20405` | 请填写单集定价 |
| `20406` | 免费集数不能超过总集数 |
| `20407` | 请选择分类 |
| `20408` | 该分类/标签下仍有剧，无法删除 |
| `20409` | ~~该剧已有用户数据，只能下架不能删除~~ ⚠️ **已停用**（2026-10 口径变更：剧任何状态都不允许删除，见 5.9 / 20424）。常量与文案保留，**已无抛出点**，后续 reviewer 不要当漏接的码报回来 |
| `20410` | 当前状态不允许此操作（如待审核时改字段） |
| `20411` | 定价已锁定，上线后不可修改（**同时覆盖会员折扣 `vipDiscount`** —— 两者同组同锁、共用此码，码值/文案都不新增） |
| `20412` | 当前状态不允许撤回审核（需先下架） |
| `20413` | 该剧集**已过审或已播出过**，不允许删除（判据是 `auditStatus = 'APPROVED'` **或** `approvedAt` 非空，**不是** `shelfStatus = ONLINE`。两条都要留 —— 见 5.12 链①） |
| `20414` | 该剧集尚未上传切片文件 |
| `20415` | 剧集序号分配冲突，请重试（⚠️ 必须由 `retryOnConflict` 的 catch 转出来，否则实际返回 500 —— 见 5.14） |
| `20416` | 剧集不存在或无权访问（**新增**，见 0.2。与 `10408` 不是同一个码：`10408` 是上传侧，本码是内容管理侧） |
| `20417` | 该剧集已有用户数据（解锁/观看/评论），只能下架不能删除（**新增**，见 0.2） |
| `20418` | 分类或标签不存在（**新增**，见 0.2。不校验会撞外键 → 90002 + HTTP 500） |
| `20419` | 名称已存在（**新增**，批 3。⚠️ 靠数据库的话：`tag` 是 `P2002`→`90001`，`category` **一个约束都没有**） |
| `20420` | 运营位不存在（**新增**，批 3） |
| `20421` | 跳转配置不合法（**新增**，批 3。`linkType` 与 `linkValue` 不匹配） |
| `20422` | 结束时间必须晚于开始时间（**新增**，批 3） |
| `20423` | 运营位图片不可用（**新增**，批 3。⚠️ **不复用通用的 `10001`** —— 那个码在 DTO 校验失败时是 HTTP 400、在 Service 里抛时是 200，按状态码分派的客户端会走错分支） |
| `20424` | **剧不允许删除，请改用下架**（**新增**，2026-10。`DELETE /dramas/:id` 保留路由但**恒定拒绝**，任何角色任何状态都是这个码 —— 见 5.9） |
| `20425` | **VIP 免费集数不能超过总集数**（**新增**，2026-10-28 三档定价。消费方：`PUT /dramas/:id` 与 `POST /dramas/:id/submit`；分母**现算**；建剧时不校验 —— 见 5.4） |

## 七、验收标准

> ⚠️ **每一条都要断言「返回码」，不能只断言「没成功」。**
> 早期版本有几条测的是容易的那个方向（如只测「上线后改价被拒」，
> 而硬规则 2 存在的理由恰恰是「下架+撤回后剧变 `DRAFT` 时仍必须拒绝」），
> 那种用例全绿也说明不了规则生效。

### 越权与权限

- [ ] 创作者 A 用剧 B 的 id 调详情/编辑/删除/提交/撤回，**全部** `20401`（不泄露存在性）
      —— ⚠️ 删剧虽有 5.9 的恒定 `20424`，**归属校验仍在前面**：别人的剧必须是 `20401`，
      否则「这个 id 存在且属于别人」与「这个 id 是我自己的」返回同一个码
- [ ] **创作者 A 用 B 的 `episodeId` 调 `PUT /episodes/:id` → `20416`**
- [ ] **创作者 A 用 B 的 `episodeId` 调 `DELETE /episodes/:id` → `20416`，且 B 的集**未被删除**
- [ ] **`POST /episodes/submit` 的 ids 混入一个 B 的集 → 整体 `20416`，A 自己的集也没被改动**（不能部分成功）
- [ ] `reorder` 的 body 里混入 B 的 `episodeId` → `20410`，**B 的剧集顺序未变**
- [ ] `reorder` 的 ids 少了几个、或有重复 → `20410`（不能只把传进来的那几个重排）
- [ ] **ADMIN 调任何内容生产写接口（建剧/加集/编辑/提交/撤回/上下架/免费集数）均 `20102`**
- [ ] **ADMIN 调 `PUT /dramas/:id/sort` → 成功**（产品决策 2026-09-30：推荐加权归 ADMIN + 超管）
- [ ] **CREATOR 调 `PUT /dramas/:id/sort` → `20102`**
      —— ⚠️ 这是决策②**唯一能落地的守卫点**：`RolesGuard` 是 fail-open 的，
      而前端菜单靠 `permissionsOf(role)` 渲染 —— 少了这条，创作者能给自己刷曝光
- [ ] ADMIN 调分类/标签/运营位的写接口 → **成功**（这三类 ADMIN 可写）
- [ ] 创作者调 `PUT /dramas/:id/shelf` 与 `PUT /dramas/:id/free-episodes` → `20102`

### 状态锁（每条对应 5.17 速查表的一行）

- [ ] `PENDING` 时改标题 → `20410`；先 `withdraw` 后可改
- [ ] 剧上线后改 `episodePriceCoin` → `20411`
- [ ] 剧上线后改 `vipDiscount` → `20411`（与定价同组同锁、同码）
- [ ] **新建剧不传 `vipDiscount` → 落库 `0`**（`sys_config.default_vip_discount`，会员免费）
- [ ] **`vipDiscount: 11` → HTTP 400 / `10001`**（DTO 越界拦在管道里，**不是** `20411`）
- [ ] **⚠️「下架 + 撤回」后剧变 `DRAFT`，此时改 `episodePriceCoin` 仍必须 `20411`**（判据是 `publishedAt`，不是当前状态）
- [ ] **「下架 + 撤回」后剧变 `DRAFT`，此时改 `vipDiscount` 仍必须 `20411`**（同上）
- [ ] 剧上线后改 `vipFreeEpisodeCount` → `20411`（与定价同组同锁）
- [ ] 从未上线过时改 `vipFreeEpisodeCount` 且超过总集数 → `20425`；正好等于总集数 → 成功（边界 `≤`）
- [ ] 新建剧不传 `vipFreeEpisodeCount` → 落库 `0`；传 4 → 落 4；建剧传 999（0 集）也不报 `20425`（建剧不校验上限）
- [ ] **「下架 + 撤回」后剧变 `DRAFT`，此时改 `vipFreeEpisodeCount` 仍必须 `20411`**（同上）
- [ ] **「下架 + 撤回」后通过 `PUT /dramas/:id` 传 `freeEpisodeCount` → `20410`**（它只能走超管接口）
- [ ] **在架的集（`auditStatus = APPROVED`）替换视频 → `10415`**
- [ ] **⚠️ 被举报下架（b07 处置，集 `REJECTED` + `OFFLINE`）的集替换视频 → 成功**
      （产品决策 2026-09-30：集离线即可换，改完必须重审才能上线）
- [ ] **⚠️ 首次投稿被驳回（剧 `REJECTED` + 集 `REJECTED`）替换视频 → 成功**
      —— **这是最常见的路径**；早期判据在这里过度拦截，会让整部剧卡死
- [ ] **整剧下架、尚未撤回时被联动置 `OFFLINE` 的集替换视频 → `10415`**（护栏）
- [ ] **⚠️ 被举报下架（b07 的 `OFFLINE_EPISODE`）的集：`DELETE` → 恰好 `20413`**
      （证明 §5.12 链① 生效；**不要写成「`20413` 或 `20417` 都算过」** ——
      那样 `approvedAt` 全线没写也能通过，链④ 会兜成 `20417`）
      —— ⚠️ **这是唯一能证明 `approvedAt` 真被写入的用例**：
      s01 全文不读该字段，换片路径证明不了它
- [ ] **`approvedAt` 为 `null` 但有用户数据的集（需直接写库构造）：`DELETE` → `20417`**
      （证明链④ 作为安全网生效）
- [ ] **⚠️「下架 + 撤回」后（剧 `DRAFT`）替换视频 → 允许**（返工通道，见 5.1 的例外）
- [ ] **同上状态：`DELETE` 仍被拒 `20413`**（删除**不受**返工例外影响）
- [ ] 部分通过的剧（表 #4）：已过审的集锁定，未过审的集可改可删
- [ ] 已上线剧新增一集，该集出生为 `DRAFT` / `OFFLINE` / `mediaStatus=PENDING`

### ⚠️ 状态机闭环（早期版本完全没测，而这正是死锁所在）

- [ ] **「下架 → 撤回 → 编辑 → 重新提交 → 审核通过」之后，剧回到 `APPROVED + ONLINE`**
      （`recompute` 分支 ① 的早退条件修好才成立；见 5.15）
- [ ] 上一条走完后，**`publishedAt` 没有被重置**（仍是首次上线的时间）
- [ ] 撤回后剧和所有剧集的 `auditStatus` 都回到 `DRAFT`（不是只改剧）
- [ ] 撤回后 `publishedAt` **不清空**（定价锁定依赖它）
- [ ] `APPROVED + OFFLINE` 的剧可 `withdraw`；`APPROVED + ONLINE` 的 `withdraw` → `20412`
- [ ] **举报下架不触发 `recompute`**：处置后剧状态**不变**（允许短暂漂移，见 5.15）
      —— 断言 `drama.auditRemark` **没有**被写成「举报处置：…」
- [ ] 剧从 `REJECTED` 重新提交后，`drama.auditRemark` 被清空（不显示过期的驳回理由）
- [ ] **⚠️ 删掉「最后一个被驳回的集」后剧上不了线**：剧仍是 `REJECTED` + `OFFLINE`，
      且 `publishedAt` **仍为 `null`**（删集不得产生不可逆副作用，见 5.15）
- [ ] 上一条之后重新 `submit` → 剧上线（**这是唯一出路，且会跑完整七项前置**）

### 提交审核

- [ ] 有剧集 `mediaStatus != READY` 时提交 → `20404`，且 **`data` 里带 `{ episodeIds, mediaStatus }`**（断言 `data` 内容，不只是码）
- [ ] **剧不在线（`shelfStatus = OFFLINE`）时 `POST /episodes/submit` → `20410`**
- [ ] **⚠️「下架重审被驳回」（剧 `REJECTED` + `publishedAt` 非空）时 `withdraw` 成功、剧回到 `DRAFT`**（§5.17 #11 的唯一出路）
- [ ] **`mediaStatus = INVALID` 的集：`POST /episodes/submit` → `20414`**；重新 `init`+`complete` 成功后能提交
- [ ] **只有 2 集的剧配免费 2 集，提交审核成功**（`20406` 边界是 `≤`）
- [ ] **VIP 免费集数超过总集数 → 提交审核返回 `20425`**；等于总集数 → 成功（边界同为 `≤`）
- [ ] **`vipFreeEpisodeCount = 0` 的存量剧提交审核成功**（0 是合法值，不是「未配置」）
- [ ] **新建的剧（`totalEpisodes` 初始为 0）配默认免费 2 集，提交成功**
      —— 断言 `20406` 用的是现算的集数，不是 `totalEpisodes` 列（见 5.4）
- [ ] 调整 `freeEpisodeCount` 超出总集数 → `20406`
- [ ] `POST /episodes/submit` 混入 `APPROVED`/`PENDING` 的集 → 被**跳过**（`skipped` 里体现），不报错

### 数据一致性

- [ ] 改 `freeEpisodeCount` 后，`drama_episode.isFree` 全部同步正确
- [ ] **⚠️ `reorder` 之后 `isFree` 与 `freeEpisodeCount` 一致**（`epNo` 变了，免费窗口必须跟着移）
- [ ] 新增集之后 `totalEpisodes` 正确
- [ ] 删除集之后 `totalEpisodes` 正确
- [ ] 重排剧集顺序不触发 `UNIQUE(dramaId, epNo)` 冲突
- [ ] **创作者 A 用自己的、但属于 B 的 `dramaId` 调 reorder → `20401`**
- [ ] **删集之后 `isFree` 与 `freeEpisodeCount` 一致**（§5.2 的调用点表列了删集）
- [ ] **编辑剧时就校验封面存在性**（不只在提交时，见 5.3.1）
- [ ] **b07 举报处置后 `drama.auditRemark` 不被改写成「举报处置：…」**
- [ ] **并发新增两集 → 断言返回码**：两个都成功，或落败的那个是 `20415`（**不是 `90001`/500**）
- [ ] 删集**不会**删掉 `drama_audit_log`（`episodeId` 外键是 SET NULL，日志应保留且 `episodeId` 变 null）
- [ ] **任何状态（`DRAFT` / `REJECTED` / `PENDING` / `APPROVED`）删剧 → 恒定 `20424`**，
      **且数据零残留**（剧在、剧集一条不少、`drama_tag` / `drama_audit_log` 未被动过、
      指向它的 banner 未降级）—— 见 5.9。**参数化四种状态**是这条的要点，
      早期版本只有 `DRAFT` / `REJECTED` 可删
- [ ] **有用户数据（收藏 / 历史 / 评论 / 点赞 / 解锁）的剧 → 仍然是 `20424`**
      （`20409` 已停用；断言**不是** `20409`，且用户数据原样保留）
- [ ] **删别人的剧 → `20401`**（归属校验先于恒定拒绝，不泄露存在性）
- [ ] **未过审且从未播出过的集仍可删**（`auditStatus ≠ APPROVED` 且 `approvedAt IS NULL`）
      —— 这是创作者清理误传集的唯一途径，见 5.12 链⑤
- [ ] **已过审（`auditStatus = 'APPROVED'`）但 `approvedAt` 为 `null` 的集 → `20413`**
      —— 链① 的第二条判据（需直接写库构造）
- [ ] 删除**被引用的标签** → `20408`（**不是 500**）；删被引用的分类 → `20408`

### 分类 / 标签 / 运营位（批 3）

- [ ] **ADMIN 调分类/标签/运营位的写接口 → 成功**（与「内容生产」相反的对照）
- [ ] **创作者调这三类的写接口 → `20102`**（9 条路由逐条验）
- [ ] **创作者能读分类 / 标签**（建剧时要选）→ 成功
- [ ] 删除被引用的分类 → `20408`，**且分类仍在**（`SET NULL` 会静默删成功）
- [ ] 删除被引用的标签 → `20408`（**不是 `90001`/500**）
- [ ] **⚠️ 被引用的分类删不掉，但能 `PUT { status: 'DISABLED' }` → 成功**
      —— 没有这条，`20408` 就是死胡同（5.7.2）
- [ ] 引用解除后能删除（拒绝不是永久的）
- [ ] 分类重名 → `20419`；标签重名 → `20419`（**不是 `90001`**）
- [ ] **改名成自己的名字不算重名**（前端会把 name 原样回传）
- [ ] **`" 名称 "` 与 `"名称"` 视为同一个**（trim + PAD SPACE）
- [ ] 删除不存在的分类 / 标签 / 运营位 → `20418` / `20418` / `20420`
- [ ] 列表按 `sort` **升序**（与 `drama.sort` 的降序相反）
- [ ] 列表带 `dramaCount`，**不带 `status` 时返回全部**（含 DISABLED）
- [ ] `linkType = DRAMA` 指向不存在的剧 → `20421`；指向存在的剧 → 成功
- [ ] `linkType = NONE` 却填了跳转值 → `20421`
- [ ] **`javascript:` 跳转 → `20421`**（`new URL()` 能解析它）
- [ ] 时间窗写反 → `20422`
- [ ] 图片不存在 → `20423`（服务端真的问了 COS）；外域图片 → `20423`
- [ ] **URL 归一化后超过 512 字符 → `20421`**（不是 `90002` + 500）
- [ ] **`{"categoryId": null}` → 成功（清空分类），不是 500**
      —— 可空列的 `null` 要**在 Service 侧当「清空」处理**，不能拿去查库
      （`prisma.category.count({ where: { id: null } })` 抛无 `code` 的错 → `90001` + 500）
- [ ] `{"categoryId": 不存在的id}` → `20418`（对照组：修 `null` 不能把存在性校验一起放过）
- [ ] **删分类时三步在同一个事务里且顺序为「锁行 → 数引用 → 删除」**
- [ ] **`{ name: null }` / `{ title: null }` / `{ sort: null }` 等 NOT NULL 字段传 `null`
      → **HTTP 400 + `10001` + 字段级明细**（不是 500）；可空字段（`icon`）传 `null` 放行
- [ ] **并发删除后保存 → `20418` / `20420`**（`P2025` 翻译，不是 `90002` + 500）
- [ ] **越权探针用一次性资源，且守卫失灵时资源不被改动**（断言改名/删除都没发生）
- [ ] **只传 `linkType: 'NONE'` → 旧的 `linkValue` 被清空**
- [ ] **删剧恒定被拒后，指向它的 banner 保持原样**（`linkType = 'DRAMA'`、`linkValue` 不变）
      —— 2026-10 起剧删不掉，「降级防死链」的兜底已删除（见 5.18.5）。
      **不要**再断言「删剧后 banner 被降级成 `NONE`」
- [ ] 审计：`targetType` 是 `category` / `tag` / `banner`（不是 `content`）；
      失败也记（`success: false`）；`POST` 的 `targetId` 为 `null`
- [ ] **写接口的 HTTP 状态码是 `200` 不是 `201`**（envelope 统一了状态码）

### 上下架

- [ ] 下架后，该剧所有原本在线的剧集 `shelfStatus` 均变 `OFFLINE`
- [ ] 下架后调 `c05-play` 的播放接口 → `20801`（剧级校验生效）
- [ ] 重新上架后，**`auditStatus = 'APPROVED'` 的集**恢复 `ONLINE`；
      `PENDING`/`REJECTED` 的集（**含被举报下架、`approvedAt` 非空的集**）**保持 `OFFLINE`**
      —— ⚠️ 判据是 `auditStatus` 不是 `approvedAt`（见 5.10 的对照表）。写反会把违规集恢复上线
- [ ] `auditStatus != APPROVED` 的剧调重新上架 → 被拒（不能造出「在架但打不开」的剧）

### 封面（5.3.1）

- [ ] 提交不存在的 `cover/42/xxx.jpg` → `20403`（服务端真的问了 COS）
- [ ] 提交 `https://evil.example.com/x.jpg` → `20403`（外域地址）
- [ ] 创作者提交 `cover/99/xxx.jpg`（别人的前缀）→ `20403`；超管代改时允许
- [ ] 创建草稿时 `cover` 为空 → 落 `''`，且 `c03` 的读路径按「未上传」处理

### 审计（5.16）

- [ ] 改价、调免费集数之后，`admin_operation_log` 里有 **before/after** 记录
- [ ] 每个写接口的 `targetType` 是 `drama` / `drama_episode` / `category` … 而**不是 `content`**
- [ ] `PUT /episodes/:id` 写出的 `targetId` 与 `PUT /dramas/:id/shelf` 的**能区分开**

## 八、已定事项

| 项 | 决策 |
|---|---|
| `epNo` 是否允许自定义 | **不允许**，由系统按上传顺序生成 |
| 替换视频 | 该集 `auditStatus ∈ {DRAFT, REJECTED}` 且剧非 `PENDING` 时允许（见 5.1）。含**被举报下架**与**首次被驳回**两种情况 |
| 审核中想改内容 | 先**撤销审核**（`withdraw`）→ 回到 `DRAFT` 自由编辑 → 重新提交 |
| 曾上线想改内容 | 该集**离线**即可换片（改完必须重审才能上线）；**在架**锁死；**整剧下架但未撤回时也锁死**（见 5.1 的护栏）。删除另有更严的判据 |

见 5.1 的可编辑性矩阵与 5.17 的状态组合速查表。

### 本轮（施工前 review）新定的决策

| 项 | 决策 | 理由 |
|---|---|---|
| 集「曾经播出过」的判据 | **新增 `drama_episode.approvedAt`**，不用 `auditStatus` | `b07` 的举报处置会把 `auditStatus` 改成 `REJECTED`，那个事实会丢失（见 0.1 / 5.12） |
| `recompute` 分支 ① 的早退条件 | **`publishedAt` 非空 **且** `auditStatus = APPROVED`** | 只判 `publishedAt` 会让「下架重审」永久死锁（见 5.15） |
| ~~`PUT /dramas/:id/sort` 的角色~~ | **已被下面的产品决策取代 → ADMIN + 超管** | 它在 `c04-feed` 的推荐流打分里是人工加权项，属**运营配置**而非内容字段 |
| `reorder` 的归属校验 | 必须校验 id 集合是本剧的一个**排列** | 早期只按 `id` 写回 = 跨租户写（见 5.8） |
| 删集的额外闸门 | **零用户数据** + **链①：`approvedAt` 非空或 `auditStatus = APPROVED` 即拒** | 只判 `auditStatus` 会删掉被举报下架、有付费记录的集；只判 `approvedAt` 会放过「已过审但 `approvedAt` 尚未落库」的集（见 5.12） |
| ~~删剧的闸门（`DRAFT`/`REJECTED` + 零用户数据 + 级联清理 + banner 降级）~~ | **已废止 → 剧恒定不可删（`20424`）** | 2026-10 口径变更，见下节与 5.9 |

### 产品决策（2026-09-30，用户拍板）

| 决策点 | 结论 | 影响 |
|---|---|---|
| **已播出剧集的换片权限** | **集离线即可换，重审才能上线** | 创作者有自纠错通道；护栏是「整剧下架未撤回时锁死」。`approvedAt` 收窄为只管删除 |
| **`sort` 推荐加权** | **`ADMIN` + 超管** | 新增权限串 `drama:sort`（`permissions.ts` 已加）；它与 `banner` 同类（运营配置），不是内容字段 |
| **免费集数谁能改** | **创作者上线前可设，上线后锁超管** | 上线前无风险；上线后改动会造成「昨天免费今天收费」的客诉与退款诉求 |
| **免费集数上限** | **不加，维持 ≤ 总集数** | ⚠️ 已知并接受：创作者可以合法地把整部剧设为免费。**后续 reviewer 不要再当漏洞报** |
| `20406` 的分母 | **现算** `dramaEpisode.count()`，不读 `totalEpisodes` | 后者默认 0，会让新剧第一次提交就被拒（见 5.4） |
| 封面的值 | 桶内相对路径 `cover/{adminId}/{文件名}`，**服务端查 COS 验存在** | 图片没有 `complete` 步骤，服务端手里没有「已上传」记录（见 5.3.1） |
| `post /episodes/submit` 的请求体 | `{ ids: number[] }` | `s01-upload` §四 ⑤ 已经这么写了，b03 之前没定义 |
| 审计 | 每个写接口显式给 `targetType`；钱相关的走 Service 写 before/after | 拦截器默认推出来的 `targetType` 全是 `content`，区分不了剧和集（见 5.16） |

### 产品决策（2026-10，用户拍板）⚠️ 变更了已上线模块的行为

| 决策点 | 结论 | 影响 |
|---|---|---|
| **剧能否删除** | **任何角色、任何状态下都不允许** —— 路由保留但恒定拒绝 `20424`，只能下架 / 上架 | 删掉整条级联清理 + banner 降级死代码；`DRAMA_HAS_USER_DATA(20409)` 停用；误建草稿剧**没有清理途径**（已知并接受，**不要加归档/隐藏旁路**）。见 5.9 |
| **删集的判据** | 由「`approvedAt` 非空」**扩为**「`approvedAt` 非空 **或** `auditStatus = 'APPROVED'`」，链②③④ 顺序与语义不变 | 已过审的集不能被创作者抽走（删除没有审核兜底）；**`approvedAt` 判据必须保留** —— 只看 `auditStatus` 会让被举报下架但播出过的集变得可删，那正是 b07 警告的证据销毁路径。错误码沿用 `20413`。见 5.12 |
| **管理端入口** | 剧列表**摘掉「删除」按钮**；剧集页 `deletable` 加 `auditStatus !== 'APPROVED'`，tooltip 改为「该集已审核通过，不能删除」 | 后端契约变了，前端不能还留可点入口（点了必 `20424`）。见 `hg_admin/src/views/content/` |
