# b03 · AdminContentModule（toB 内容管理）

> 前缀 `/api/admin/content` · 目录 `src/modules/admin/content/`
> 角色：`CREATOR`（仅自己的作品）/ `ADMIN` / `SUPER_ADMIN`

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
| DELETE | `/api/admin/content/dramas/:id` | **SUPER_ADMIN / CREATOR** | 删除（见 5.9） |
| POST | `/api/admin/content/dramas/:id/submit` | **SUPER_ADMIN / CREATOR** | 提交审核 |
| POST | `/api/admin/content/dramas/:id/withdraw` | **SUPER_ADMIN / CREATOR** | 撤回审核（见 5.5） |
| PUT | `/api/admin/content/dramas/:id/shelf` | **仅超管** | 上架 / 下架（见 5.10） |
| PUT | `/api/admin/content/dramas/:id/sort` | ADMIN+ | 排序权重 |
| PUT | `/api/admin/content/dramas/:id/finish` | **SUPER_ADMIN / CREATOR** | 标记完结 / 连载中（见 5.11） |
| PUT | `/api/admin/content/dramas/:id/free-episodes` | **仅超管** | 调整免费集数（见 5.1 硬规则 3） |

> ⚠️ **ADMIN 只有 `GET`，没有任何写权限。** 见总览权限矩阵的职责分离说明——
> ADMIN 拥有审核权，若同时能建剧传片，就会出现「自己传、自己审」。

### 剧集

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/admin/content/dramas/:id/episodes` | 全部 | 剧集列表 |
| POST | `/api/admin/content/dramas/:id/episodes` | **SUPER_ADMIN / CREATOR** | **新增集（唯一入口）** |
| PUT | `/api/admin/content/episodes/:id` | **SUPER_ADMIN / CREATOR** | 编辑单集 |
| DELETE | `/api/admin/content/episodes/:id` | **SUPER_ADMIN / CREATOR** | 删除集（见 5.12） |
| PUT | `/api/admin/content/dramas/:id/episodes/reorder` | **SUPER_ADMIN / CREATOR** | 批量重排 |
| POST | `/api/admin/content/episodes/submit` | **SUPER_ADMIN / CREATOR** | 增量集提交审核（批量） |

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
| `drama_audit_log` | 提交/撤回时写记录 |

## 四、依赖

- `s01-upload`（拿 `videoUrl` / `cover`）
- `b01-auth`（`AdminAuthGuard` + `@RequireRole`）
- `b04-audit` 反向依赖本模块的数据（单向，无循环）

---

## 五、关键实现要点

### 5.1 ⚠️ 字段可编辑性矩阵（本模块最核心的规则）

剧有 `auditStatus`（审核）和 `shelfStatus`（上下架）两个正交状态。
哪些字段在什么时候能改，是全项目最容易写错的地方：

| 字段 / 操作 | DRAFT | PENDING | REJECTED | 已上线 | **下架中** |
|---|---|---|---|---|---|
| `title` / `description` / `cover` | ✅ | 🔒 | ✅ | 🔒 | 🔒 先撤回 |
| `categoryId` / tags | ✅ | 🔒 | ✅ | 🔒 | 🔒 先撤回 |
| **`episodePriceCoin`（定价）** | ✅ | 🔒 | ✅ | 🔒 **永久锁定** | 🔒 先撤回 |
| `freeEpisodeCount` | ✅ 创作者 | 🔒 | ✅ 创作者 | ✅ **仅超管** ᵇ | ✅ **仅超管** ᵇ |
| **新增剧集** | ✅ | 🔒 | ✅ | ✅ | ✅ |
| **替换视频 / 删除剧集** | ✅ | 🔒 | ✅ | ⚠️ **仅未过审的集** ᵃ | ⚠️ **仅未过审的集** ᵃ |
| 重排剧集顺序 | ✅ | 🔒 | ✅ | 🔒 | 🔒 |
| 上下架 | — | — | — | ✅ 仅超管 | ✅ 仅超管 |
| **撤回审核** | — | ✅ | — | ❌ | ✅ |

> **ᵃ 判据是剧集的 `auditStatus`，不是 `shelfStatus`。**
> `auditStatus = APPROVED` 的集（含因整剧下架而 `OFFLINE` 的）属于
> **已播出内容**，不能改。详见下方「未过审的增量集例外」。
> 删集的具体前置条件见 5.12。
>
> **ᵇ 是「超管」不是「管理员」。** ADMIN 对本模块**零写权限**（见接口表下方说明），
> 所以调整免费集数只能由超管通过独立接口 `PUT /dramas/:id/free-episodes` 完成。

> **「下架中」= `APPROVED + OFFLINE`**（超管下架后的状态）。
> 这是「上线后想改内容」的唯一合法入口。

### 四条硬规则

1. **`PENDING` 状态全字段锁定。** 管理员正在审的版本不能被改动，
   否则会出现「审的是 A 版本，上线的是 B 版本」。要改必须先**撤回**（`withdraw`）回 `DRAFT`。
2. **一旦「曾经上线过」（`publishedAt IS NOT NULL`），定价永久锁定。**
   判据是 **`publishedAt` 非空**，不是当前状态 ——
   因为「下架 → 撤回」后剧会变成 `DRAFT`，但**那时可能已有用户付过费**。
   用当前状态判断会得出「撤回后就能改价」的错误结论，破坏已购用户的权益。

   ```ts
   if (drama.publishedAt !== null && dto.episodePriceCoin !== undefined) {
     throw new BizException(20411);
   }
   ```

   填错了只能作废重传。
3. **已上线后 `freeEpisodeCount` 仅超管可改**（走 `PUT /dramas/:id/free-episodes`）。
   这是转化率杠杆，创作者不能自己调（否则会偷偷把免费集数改到 0 来逼付费）。
   **不给 `ADMIN`** —— 总览的职责分离要求 ADMIN 对内容零写权限，
   而调免费集数会直接影响收入，属于平台级决策，归超管。
4. **已上线后不能替换视频、不能删集、不能重排。** 已播出的内容被替换会让
   看过的用户困惑（「我记得不是这样」），被删则直接产生坏链接。
   唯一允许的直接变更是**新增集**。

### ⚠️ 例外：**从未过审**的增量集不受整剧锁定约束

一条新增的剧集如果被驳回，它用户根本看不到，
此时整剧的锁定规则不应适用于它，否则会死锁：

> 被驳回的增量集：删不掉（删集仅限草稿剧）、换不了视频（已上线锁定）、
> 传不了新的（重传要求 `mediaStatus != READY`，而它已是 READY）→ **永久卡在剧里占着 `epNo`**

#### 判据是 `auditStatus`，**不是 `shelfStatus`** ⚠️

**这是全项目最容易写错的一处。** `shelfStatus = OFFLINE` 有两种来源：

| 来源 | 该集 `auditStatus` | 是否可改 |
|---|---|---|
| 从未过审的增量集 | `DRAFT` / `REJECTED` | ✅ 可改 |
| **曾过审、因整剧下架被联动置 OFFLINE 的集** | **`APPROVED`** | ❌ **不可改** |

**用 `shelfStatus` 判断会产生绕过审核的漏洞**：超管下架一部剧 →
所有在线集被批量置 `OFFLINE`（见 5.10），但 `auditStatus` 仍是 `APPROVED` →
若判据只看 `shelfStatus`，这些**已播出的集**会被当成「未上线」而允许重传 →
超管重新上架时按 `auditStatus='APPROVED'` 恢复 →
**未经审核的新视频直接上线**。

```ts
// ✅ 正确判据
const isEpisodeLocked = episode.auditStatus === 'APPROVED';
```

**`auditStatus = APPROVED` 意味着这一集的内容已经被审核并播出过。**
要改它只能走「下架 → 撤回 → 编辑 → 重审 → 重新上架」。

因此对于 `auditStatus ∈ {DRAFT, REJECTED}` 的增量集：

- ✅ 允许**重传视频**（见 `s01-upload` 6.3 / 6.7）
- ✅ 允许**重新提交审核**（`DRAFT` / `REJECTED` → `PENDING`）
- ✅ 允许**删除**（见 5.12）

> `auditStatus = PENDING`（审核中）的集**不允许改** —— 要改先 `withdraw` 回 `DRAFT`。

### 创作者要修改**已上线**的剧怎么办？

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

**改免费集数时必须重跑这个同步**，否则会出现「改了配置但剧集标记没变」的脏数据。
`isFree` 是判定链路的直接输入，不能让它和配置漂移。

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
  if (!drama) throw new BizException(20401);    // 统一返回「不存在」，不暴露他人数据存在性
  return drama;
}
```

**关键**：把 `creatorId` 条件**合并进 SQL 查询**，而不是查出来再 `if (drama.creatorId !== admin.id) throw`。
后者容易在某个接口漏写。所有写操作（PUT/DELETE/submit）都必须走同一个 `findOne` 前置校验。

### 5.4 提交审核

#### 前置校验

`POST /dramas/:id/submit` 必须校验，任何一条不过就拒绝：

| 校验项 | 错误码 |
|---|---|
| 至少 1 集 | `20402` |
| 封面已上传 | `20403` |
| **所有剧集切片就绪**（`mediaStatus === READY` 且 `videoUrl` 非空） | `20404` |
| 定价已填（`episodePriceCoin > 0`） | `20405` |
| 免费集数 **≤** 总集数 | `20406` |
| 有分类 | `20407` |

`20404` 尤其重要——不校验的话会出现「审核通过但用户点开播不了」，
这类问题在线上极难排查。

> **`20406` 的边界是 `≤` 而不是 `<`。** 用 `<` 的话，一部只有 2 集的剧
> 配默认免费 2 集会被拒绝（`2 ≥ 2`）。「前 2 集免费」对短剧是常态，
> 1–2 集的剧全免费是合理需求。**上限校验同样要套用到管理员调整
> `freeEpisodeCount` 的接口上**（否则误填 999 会让整剧免费）。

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

  await tx.dramaAuditLog.create({
    data: { dramaId: id, auditorId: admin.id, action: 'PENDING', remark: '创作者提交' },
  });
});
```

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

撤回允许**两种**前置状态：

| 前置状态 | 场景 |
|---|---|
| `PENDING` | 审核中想改内容 |
| `APPROVED` + `OFFLINE` | **已下架的剧想改内容** —— 这是「上线后改内容」的唯一入口 |

`APPROVED` + `ONLINE`（正常在线）**不允许**直接撤回 —— 必须先由超管下架。

```ts
const drama = await this.findOne(id, admin);
const retractable =
  drama.auditStatus === 'PENDING' ||
  (drama.auditStatus === 'APPROVED' && drama.shelfStatus === 'OFFLINE');
if (!retractable) throw new BizException(20412);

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

已上线的剧，创作者可以**新增**剧集（不能改已有的）。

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
   → auditStatus: DRAFT | REJECTED → PENDING     ← 必须校验 mediaStatus = READY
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

### 5.7 分类/标签的删除保护

分类/标签被剧引用时**不能物理删除**（`drama.categoryId` 会悬空）：

```ts
const used = await prisma.drama.count({ where: { categoryId: id } });
if (used > 0) throw new BizException(20408);  // 请先移出该分类下的剧
```

或者改为软删除（`status = DISABLED`），MVP 建议直接拒绝。

### 5.8 剧集重排要在一个事务里做

`reorder` 接收一个 `[episodeId, ...]` 的有序数组，重写 `epNo`。
`UNIQUE(dramaId, epNo)` 会导致中间态冲突（比如把第 3 集改成第 2 集时第 2 集还在）。
**必须在一个事务里先整体偏移再赋值**：

```ts
await prisma.$transaction(async (tx) => {
  // 1. 先全部挪到一个不会被占用的区间
  await tx.dramaEpisode.updateMany({
    where: { dramaId }, data: { epNo: { increment: 100000 } },
  });
  // 2. 再按目标顺序写回
  for (const [i, id] of orderedIds.entries()) {
    await tx.dramaEpisode.update({ where: { id }, data: { epNo: i + 1 } });
  }
});
```

### 5.9 删除剧：仅 `DRAFT` / `REJECTED`，且**零用户数据**

| 剧 `auditStatus` | 能否删除 |
|---|---|
| `DRAFT` | ✅ |
| `REJECTED` | ✅ **弃稿可清理** |
| `PENDING` | ❌ 先撤回 |
| `APPROVED` | ❌ 只能下架 |

**`REJECTED` 也允许删** —— 创作者判断这部没救、要放弃重做时，
否则弃稿会在列表里永久堆积。

#### ⚠️ 「零解锁」不够，必须「零用户数据」

**这是 5.1 的撤回路径引入的新情况。**

撤回是 `APPROVED + OFFLINE → DRAFT`，所以 **`DRAFT` 不再等于「从未发布过」**——
一部上线过、被下架、被撤回的剧，状态虽是 `DRAFT`，但可能已经有：
用户收藏、观看历史、评论、点赞、金币解锁。

这些表对 `drama` / `drama_episode` 都是必填关系且**未声明 `onDelete`，
Prisma 默认 `Restrict`** —— 只校验「零解锁」的话，一部有收藏但没人付费的剧
删起来照样撞 500。

**规则：以下计数全部为 0 才允许删除。**

```ts
await prisma.$transaction(async (tx) => {
  const [unlocks, favorites, histories, comments, likes] = await Promise.all([
    tx.episodeUnlock.count({ where: { dramaId: id } }),
    tx.userFavorite.count({ where: { dramaId: id } }),
    tx.playHistory.count({ where: { dramaId: id } }),
    tx.comment.count({ where: { episode: { dramaId: id } } }),
    tx.userLike.count({ where: { episode: { dramaId: id } } }),
  ]);
  if (unlocks + favorites + histories + comments + likes > 0) {
    throw new BizException(20409);   // 该剧已有用户数据，只能下架不能删除
  }

  // 此时只剩自己与从属的创作数据，可安全清理
  await tx.dramaTag.deleteMany({ where: { dramaId: id } });
  await tx.dramaAuditLog.deleteMany({ where: { dramaId: id } });
  await tx.dramaEpisode.deleteMany({ where: { dramaId: id } });
  await tx.drama.delete({ where: { id } });
});
```

**为什么不做级联删除用户数据**：删掉用户的收藏和观看历史是**破坏性的**，
且用户无从知晓。相比之下「这部剧删不掉」只是运营上的不便。
**宁可拒绝删除，也不要静默销毁用户数据。**

> **为什么不加 `onDelete: CASCADE` 一劳永逸**：那会让任何一次误删
> 静默销毁大量用户数据且无法恢复。当前的 `Restrict` 是**安全网**，
> 配合上面的显式校验，把 500 转成友好的 `20409`。

**`report` 表无需处理** —— 多态关联（`targetType` + `targetId`）没有外键，
不会挡住删除。留下的悬空记录属可接受（举报记录本就该保留一段时间）。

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
  await tx.adminOperationLog.create({ /* 审计 */ });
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
| 何时能改 | **任何状态**都可改（含已上线） |
| 方向 | 双向（`ONGOING` ⇄ `FINISHED`），改错可撤销 |

完结状态**不影响任何鉴权判定**，纯粹是展示与榜单用途，所以不需要走审核。

> 增量审核通过后**不自动改** `finishStatus` —— 由创作者手动标记，
> 因为「传完最后一集」和「这部剧完结了」不是一回事（可能还有番外）。

### 5.12 删除集

判据同 5.1 —— **看该集的 `auditStatus`，不看 `shelfStatus`**：

| 剧 `auditStatus` | 该集 `auditStatus` | 能否删 |
|---|---|---|
| `PENDING` | 任意 | ❌ 先撤回 |
| `DRAFT` / `REJECTED` | 任意 | ✅ |
| `APPROVED` | `DRAFT` / `REJECTED` | ✅ **从未过审的增量集** |
| `APPROVED` | `PENDING` | ❌ 先撤回该集审核 |
| 任意 | `APPROVED` | ❌ **已播出内容，不能删** |

**删除前必须清理引用了该集的子表**，否则 `Restrict` 外键会让 delete 直接 500：

```ts
await prisma.$transaction(async (tx) => {
  // 顺序不能反：comment_like 引用 comment
  await tx.commentLike.deleteMany({ where: { comment: { episodeId: id } } });
  await tx.comment.deleteMany({ where: { episodeId: id } });
  await tx.userLike.deleteMany({ where: { episodeId: id } });
  await tx.dramaAuditLog.deleteMany({ where: { episodeId: id } });
  await tx.dramaEpisode.delete({ where: { id } });

  // 重算 totalEpisodes（见 5.13）
  await tx.drama.update({
    where: { id: dramaId },
    data: { totalEpisodes: await tx.dramaEpisode.count({ where: { dramaId } }) },
  });
});
```

**`episode_unlock` 和 `play_history` 不需要清理** —— 能走到删除的集一定是
`auditStatus ≠ APPROVED`，即**从未上线过**，不可能有用户解锁或观看记录。

> 若删除时仍然撞了 `Restrict` 外键，说明数据不一致（例如剧曾被上线、
> 状态被手工改回）。**让它 500 并记 error 日志** ——
> 不要为了"跑通"去级联删用户数据。

### 5.13 `totalEpisodes` 的口径

**定义为「该剧的剧集总条数」，包含未过审、未上线的集。**

```ts
await tx.drama.update({
  where: { id: dramaId },
  data: { totalEpisodes: await tx.dramaEpisode.count({ where: { dramaId } }) },
});
```

**维护时机**：新增集、删除集之后。**增量审核通过后不重算**（条数没变）。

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
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const maxEp = await tx.dramaEpisode.aggregate({
          where: { dramaId }, _max: { epNo: true },
        });
        const epNo = (maxEp._max.epNo ?? 0) + 1;
        return tx.dramaEpisode.create({ data: { dramaId, epNo, ...data } });
      });
    } catch (e) {
      if (isPrismaError(e, 'P2002') && attempt < 2) continue;
      throw e;
    }
  }
  throw new BizException(20415);   // 重试 3 次仍冲突
}
```

**重试 3 次**而不是 1 次 —— 3 个以上并发创建时，各方的重试可能同时取到
同一个新 `max`，一次重试预算不够。也不能无限循环。

> 更彻底的做法是在 `drama` 上维护 `nextEpNo` 计数列，用原子自增分配。
> MVP 不做 —— 剧集创建的并发量极低（一个创作者同时加两集已属罕见）。

`reorder` 是唯一的顺序调整入口（见 5.8）。

### 5.15 `recomputeDramaStatus()` —— 剧状态由剧集状态派生

**本模块导出 `DramaStatusService`，供自己与 `b04-audit` 共用。**

```ts
@Injectable()
export class DramaStatusService {
  /** 幂等。可在任意改变剧集状态的操作后调用 */
  async recompute(tx: Tx, dramaId: number): Promise<Drama>;
}
```

#### 为什么放在本模块

- 规则是「剧状态由剧集状态派生」—— **内容领域**的约束，不是审核领域的
- 本模块的 `submit` / `episodes/submit` 与 `b04` 的 `review` 都要用
- 若放在 `b04`，本模块就要反向依赖 `b04`，而 `b04` 已经依赖本模块 → **循环依赖**

#### 完整规则

```ts
async recompute(tx: Tx, dramaId: number) {
  const drama = await tx.drama.findUniqueOrThrow({
    where: { id: dramaId },
    select: { publishedAt: true },
  });

  // ⚠️ ① 已上线过的剧：直接返回
  //    「审核通过」是上线时的一次性既成事实，后来新增集出问题不该回溯推翻它
  //    判据是 publishedAt 非空，不是当前状态（撤回后剧会变 DRAFT，但它已上线过）
  if (drama.publishedAt !== null) return drama;

  const [draft, pending, approved, rejected] = await Promise.all([
    tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'DRAFT' } }),
    tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'PENDING' } }),
    tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'APPROVED' } }),
    tx.dramaEpisode.count({ where: { dramaId, auditStatus: 'REJECTED' } }),
  ]);

  // ② 有待审的集 → 剧待审，不可见
  if (pending > 0) {
    return tx.drama.update({ where: { id: dramaId },
      data: { auditStatus: 'PENDING', shelfStatus: 'OFFLINE' } });
  }

  // ③ 有草稿集（创作者还在编辑）→ 剧退回草稿
  //    防御性分支：保证「集全为草稿」时剧不会停在错误状态
  if (draft > 0) {
    return tx.drama.update({ where: { id: dramaId },
      data: { auditStatus: 'DRAFT', shelfStatus: 'OFFLINE' } });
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

  // ⑤ 全部通过且有内容 → **首次上线**
  if (approved > 0) {
    return tx.drama.update({ where: { id: dramaId },
      data: { auditStatus: 'APPROVED', shelfStatus: 'ONLINE',
              auditRemark: null, publishedAt: new Date() } });
  }

  // ⑥ 一集都没有 → 不动
  return drama;
}
```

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
- **`publishedAt` 只在分支 ⑤ 设置一次** —— 分支 ① 的早退保证了
  「每部剧只走一次首次上线」

#### 谁调用它

| 调用方 | 时机 |
|---|---|
| `b03-content` `POST /dramas/:id/submit` | 集置 `PENDING` 后 |
| `b03-content` `POST /episodes/submit` | 增量集置 `PENDING` 后（已上线剧走分支 ①，无变化） |
| `b04-audit` `POST /audit/review` | 批量改集后 |
| **`b03-content` `POST /dramas/:id/withdraw`** | ❌ **不调用** —— 它显式设置剧状态，见 5.5 的说明 |

**漏掉任何一处调用，剧状态就会和集状态漂移。**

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
| `20409` | 该剧已有用户付费，禁止删除 |
| `20410` | 当前状态不允许此操作（如待审核时改字段） |
| `20411` | 定价已锁定，上线后不可修改 |
| `20412` | 当前状态不允许撤回审核（需先下架） |
| `20413` | 该剧集已上线，不允许修改或删除 |
| `20414` | 该剧集尚未上传切片文件 |
| `20415` | 剧集序号分配冲突，请重试 |

## 七、验收标准

- [ ] 创作者 A 用剧 B 的 id 调详情/编辑/删除，**全部**返回 `20401`（不泄露存在性）
- [ ] **ADMIN 调任何写接口（建剧/加集/编辑/提交/撤回）均返回 `20102`**
- [ ] 创作者调 `PUT /dramas/:id/shelf` 返回 `20102`
- [ ] `PENDING` 状态下改标题返回 `20410`；先 `withdraw` 后可改
- [ ] 剧上线后改 `episodePriceCoin` 返回 `20411`
- [ ] 剧上线后调 `PUT /dramas/:id/free-episodes`：**SUPER_ADMIN 成功、ADMIN 与 CREATOR 均返回 `20102`**
- [ ] 调整 `freeEpisodeCount` 超出总集数返回 `20406`
- [ ] 有剧集 `mediaStatus != READY` 时提交审核返回 `20404`
- [ ] 改 `freeEpisodeCount` 后，`drama_episode.isFree` 全部同步正确
- [ ] **只有 2 集的剧配免费 2 集，提交审核成功**（不被 `20406` 拒绝）
- [ ] 已上线剧新增一集，该集出生为 `auditStatus=DRAFT`、`shelfStatus=OFFLINE`、`mediaStatus=PENDING`
- [ ] 重排剧集顺序不触发 `UNIQUE(dramaId, epNo)` 冲突
- [ ] 删除有付费记录的剧返回 `20409`
- [ ] **下架后，该剧所有原本在线的剧集 `shelfStatus` 均变为 `OFFLINE`**
- [ ] **下架后调 `c05-play` 的播放接口，返回 `20801`**（剧级校验生效）
- [ ] 重新上架后，`auditStatus=APPROVED` 的集恢复 `ONLINE`，`PENDING`/`REJECTED` 的集**保持 `OFFLINE`**
- [ ] **`APPROVED + OFFLINE` 的剧可以 `withdraw`，`APPROVED + ONLINE` 的剧 `withdraw` 返回 `20412`**
- [ ] **撤回后剧和所有剧集的 `auditStatus` 都回到 `DRAFT`**（不是只改剧）
- [ ] 被驳回的增量集（`REJECTED` + `OFFLINE`）：能重传视频、能重新提交、能删除
- [ ] 已上线的集（`ONLINE`）：替换视频/删除/重排**全部返回 `20413`**
- [ ] 并发新增两集，`epNo` 不冲突（`P2002` 重试生效）
- [ ] 删除剧时，`drama_episode` / `drama_tag` 一并清理，无残留
- [ ] `REJECTED` 状态的剧可以删除

## 八、已定事项

| 项 | 决策 |
|---|---|
| `epNo` 是否允许自定义 | **不允许**，由系统按上传顺序生成 |
| 替换视频 | **提交审核前**（`DRAFT` / `REJECTED`）自由编辑；**审核中**（`PENDING`）与**通过审核后**（已上线）不允许 |
| 审核中想改内容 | 先**撤销审核**（`withdraw`）→ 回到 `DRAFT` 自由编辑 → 重新提交 |
| 已上线想改内容 | 只能**新增集**，见 5.1 硬规则 4 |

见 5.1 的可编辑性矩阵。