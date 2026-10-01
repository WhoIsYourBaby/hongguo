# b04 · AdminAuditModule（toB 内容审核）

> 前缀 `/api/admin/audit` · 目录 `src/modules/admin/audit/`
> 角色：`ADMIN`（主职责）/ `SUPER_ADMIN`。**`CREATOR` 无权访问**

## 一、职责边界

**做**：待审队列、通过、驳回、审核记录查询。

**不做**：
- ❌ 修改内容的任何业务字段（审核员**只审不改**）
- ❌ 上传内容（属于 `b03-content`）
- ❌ 审核评论（评论不走先审后发，见 `b07-interaction`）

## 二、核心模型：**审核单元是「剧集」，不是「剧」**

这是本模块最重要的设计决策。

**「整剧审核」和「增量集审核」不是两套流程，而是同一个动作的两种调用方式**：

| 场景 | 实际做的事 |
|---|---|
| 首次上架 | 审核该剧**全部待审的集** |
| 新增集 | 审核该剧**新增的那几集** |

**为什么这样建模**：`drama_episode` 本来就有独立的 `auditStatus`（增量集审核要求的）。
既然集有独立状态，让审核动作只针对集，逻辑就自洽了 ——
不需要维护「剧审核」「集审核」两套语义。

**剧的 `auditStatus` / `shelfStatus` 不再由审核接口直接设置**，
而是审核完成后由 `DramaStatusService.recompute()` **重算**（见 `b03-content` 5.15）。

> **前台 UX 不变**：审核员在列表页看到的仍是「待审剧」，
> 点进去看整部剧，点「通过」时前端把该剧所有待审集的 id 一次性提交。
> **界面上仍是整剧决策，底层是批量集操作。**

## 三、接口清单

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/admin/audit/queue?level=drama` | Bearer | 按**剧**聚合的待办（列表页） |
| GET | `/api/admin/audit/queue?level=episode[&dramaId=]` | Bearer | 按**集**展开的明细。**`dramaId` 可省略** —— 省略时是「全局待审增量集」（见 6.4 场景 B） |
| GET | `/api/admin/audit/dramas/:id` | Bearer | 待审详情（含**全部**剧集；⚠️ **不含预览地址** —— 一次签 N 个 token 会让它们同时开始计时，预览走 `episodes/:id/preview` 按需签） |
| **POST** | **`/api/admin/audit/review`** | Bearer | **唯一的写入口：通过 / 驳回** |
| GET | `/api/admin/audit/logs` | Bearer | 审核记录 |
| GET | `/api/admin/audit/episodes/:id/preview` | Bearer | 签发预览凭证（见 6.8①） |
| GET | `/api/admin/audit/playlist/:id?token=` | **`@Public()`** | 下发改写后的播放列表（见 6.8②） |
| GET | `/api/admin/audit/key/:id?token=` | **`@Public()`** | 加密集的密钥（见 6.8，自建，不复用 c05 的） |
| POST | `/api/admin/audit/recompute` | 仅超管 | 修复剧状态（见 6.10） |

> ⚠️ **两个 `@Public()` 的路由不能标 `@RequireRole`** —— 播放器不发
> `Authorization` 头，鉴权完全由 query token 承担。详见 6.8 的三条约束。
>
> ⚠️ **`@Public()` 意味着「任何人都能打这个 URL」**，安全性全靠 token ——
> 所以 8.2 的 token 绑定（`type` + `eid`）与 5 分钟有效期不是可选项。

**写入口从 4 个减到 1 个。**

```jsonc
// GET /queue?level=drama
// → { "code": 0, "data": { "list": [{
//     "dramaId": 12, "title": "逆袭人生", "cover": "https://...",
//     "creatorName": "某某工作室",
//     "pendingCount": 100,          // 该剧还有多少集待审
//     "submittedAt": "2026-09-28T10:00:00.000Z",
//     "waitHours": 3.2 }],
//   "total": 3, "page": 1, "pageSize": 20 } }

// GET /queue?level=episode&dramaId=12
// → { "code": 0, "data": { "list": [{
//     "episodeId": 101, "dramaId": 12, "dramaTitle": "逆袭人生",
//     "epNo": 101, "title": "第101集", "durationMs": 88000,
//     "segmentCount": 18, "mediaStatus": "READY",
//     "submittedAt": "...", "waitHours": 1.1 }], ... } }

// POST /review —— 唯一的写入口
{ "episodeIds": [1, 2, 3], "action": "approve" }
{ "episodeIds": [16], "action": "reject", "remark": "画面有水印" }
// → { "code": 0, "data": {
//     "processed": 3,                    // 实际处理的集数
//     "skipped": 1,                      // 已被他人处理的
//     "dramas": [{ "dramaId": 12, "auditStatus": "APPROVED",
//                  "shelfStatus": "ONLINE", "publishedAt": "..." }] } }
```

## 四、涉及数据表

| 表 | 操作 |
|---|---|
| `drama_episode` | 改（`auditStatus` / `shelfStatus` / **`auditRemark`**） |
| `drama` | 改（`auditStatus` / `shelfStatus` / `auditRemark` / `publishedAt`）—— 由 `DramaStatusService.recompute()` 派生，**本模块不直接写** |
| `drama_audit_log` | 增 |

## 五、依赖

- `b03-content`（读取剧与剧集数据；`DramaStatusService.recompute()`）
- **`common/play/rewrite-playlist.ts`**（见 6.8）——
  ⚠️ **不是依赖 `c05-play`**：c05 排在 b04 之后且尚未开工，
  把改写下沉到 `common` 的纯函数才解得到这个顺序矛盾
- `common/auth/jwt-payload.ts` 的 `PreviewJwtPayload`（**已存在**）+ `JwtKeyService.playlistSecret`
- `admin_operation_log`（通过 `@LogAction` 拦截器记录，见 6.9）

> ⚠️ **新增环境变量 `CDN_AUTH_KEY`**：`signUrl` 需要它做 CDN 签名
> （`CDN_BASE` 在 `bootstrap.ts:130` 已有）。要同时改
> `.env.example` / `s00-common.md` 的环境变量表 / `bootstrap.ts` 的生产断言
> —— 三处缺一不可（`s00-common.md` 有明文的强制要求）。

---

## 六、关键实现要点

### 6.1 唯一的写入口

```ts
async review(dto: ReviewDto, auditor: AdminUser) {
  if (dto.action === 'reject' && !dto.remark?.trim()) {
    throw new BizException(20501);                    // 驳回必填理由
  }

  // ⚠️ **先去重。** `[1,1,2]` 不去重的话 `skipped` 会多算 1，
  //    前端提示「1 集已被他人处理」—— 与事实不符。
  //    （`b03` 的 `submitEpisodes` 第一行就是 `[...new Set(dto.ids)]`，同例。）
  const ids = [...new Set(dto.episodeIds)];
  const approve = dto.action === 'approve';
  const remark = dto.remark?.trim() ?? null;   // ⚠️ 落库也要 trim，别只在校验时 trim

  const result = await prisma.$transaction(async (tx) => {
    // 1) 一次查全，区分「不存在」与「已被处理」—— 两者是不同的码
    const all = await tx.dramaEpisode.findMany({
      where: { id: { in: ids } },
      // ⚠️ 这里**不需要** select `approvedAt` —— 「不刷新首次通过时间」
      //    那一半由下面 SQL 里的 `COALESCE` 承担，在数据库里算更安全
      select: { id: true, dramaId: true, auditStatus: true },
    });
    if (all.length !== ids.length) throw new BizException(20505);  // id 不存在

    const eps = all.filter((e) => e.auditStatus === 'PENDING');
    if (eps.length === 0) throw new BizException(20502);           // 全部已被处理

    const pendingIds = eps.map((e) => e.id);
    const dramaIds = [...new Set(eps.map((e) => e.dramaId))];

    // 2) 通过前校验切片就绪
    if (approve) {
      const notReady = await tx.dramaEpisode.count({
        where: { id: { in: pendingIds }, mediaStatus: { not: 'READY' } },
      });
      if (notReady > 0) throw new BizException(20504);
    }

    // 3) **锁住仍归我处理的行**
    //
    //    ⚠️ 这一步同时解决两件事：
    //
    //    a) **并发**：上面的 `findMany` 是**快照读**，两个管理员同时点通过时
    //       双方都能捞到。`FOR UPDATE` 是**当前读**，谁先拿到行锁谁赢。
    //    b) **性能**：**不要逐集 `update`。** 那语义是对的，但每集一次往返 ——
    //       100 集在远程 MySQL 上直接把事务的 5 秒超时撑爆（实测：`90002`）。
    const locked = await tx.$queryRaw<Array<{ id: number }>>(Prisma.sql`
      SELECT id FROM drama_episode
       WHERE id IN (${Prisma.join(pendingIds)}) AND audit_status = 'PENDING'
       FOR UPDATE
    `);
    const doneIds = locked.map((r) => Number(r.id));
    if (doneIds.length === 0) throw new BizException(20502);   // 全被别人抢先

    // 4) 改集 —— **一条语句**
    //
    //    ⚠️ `COALESCE(approved_at, NOW(3))` 就是 `ep.approvedAt ?? new Date()`：
    //       字段语义是「**首次**通过」，重复通过（下架撤回后重审）不能刷新它 ——
    //       它是「这一集播出过」这个事实的唯一载体，`b03` 的删集保护依赖它。
    //       用 `updateMany({ data: { approvedAt: new Date() } })` 会把重审的集
    //       也刷成今天，历史事实就没了。
    if (approve) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE drama_episode
           SET audit_status = 'APPROVED', shelf_status = 'ONLINE',
               audit_remark = NULL,
               approved_at = COALESCE(approved_at, NOW(3))
         WHERE id IN (${Prisma.join(doneIds)})
      `);
    } else {
      await tx.$executeRaw(Prisma.sql`
        UPDATE drama_episode
           SET audit_status = 'REJECTED', shelf_status = 'OFFLINE',
               audit_remark = ${remark}
         WHERE id IN (${Prisma.join(doneIds)})
      `);
    }
    const done = eps.filter((e) => doneIds.includes(e.id));

    // 5) 逐集写审核日志 —— ⚠️ 只给**真正改动成功**的那些集写
    await tx.dramaAuditLog.createMany({
      data: done.map((e) => ({
        dramaId: e.dramaId, episodeId: e.id, auditorId: auditor.id,
        action: approve ? 'APPROVED' : 'REJECTED', remark,
      })),
    });

    // 6) 重算受影响的剧（幂等，见 6.2）
    //
    //    ⚠️ `allowPublish: true` —— 审核通过是**显式的发布意图**，
    //    是仅有的两个允许传 `true` 的调用点之一（另一个是 b03 的 `submit`）。
    //    这个参数是必填的，漏了编译不过（刻意的，见 `drama-status.service.ts`）。
    const dramas = [];
    for (const dramaId of dramaIds) {
      dramas.push(
        await this.dramaStatus.recompute(tx, dramaId, { allowPublish: true }),
      );
    }

    return { processed: done.length, skipped: ids.length - done.length, dramas };
  });

  return result;
}
```

**本模块不直接设置 `drama.auditStatus`** —— 全部经 `DramaStatusService.recompute()`（见 6.2）。

### 6.2 重算剧状态

**完整规则与实现见 `b03-content` 5.15。** 那是一个 **`b03` 导出、`b04` 注入调用**的服务方法。

⚠️ **调用时必须传 `{ allowPublish: true }`**（`review` 是显式的发布意图）。
该参数是 `RecomputeOptions` 的**必填**字段、无默认值 —— 这是刻意的编译期强制
（「上线必须经过审核」）。b03 的 6 个调用点全部显式传了，本模块也不能例外。

**为什么放在 `b03` 而不是本模块**：

- 规则是「剧状态由剧集状态派生」—— 这是**内容领域**的约束，不是审核领域的
- `b03-content` 的 `submit` / `episodes/submit` 也需要调用它
- 若放在 `b04`，`b03` 就要反向依赖 `b04`，而 `b04` 已经依赖 `b03` → **循环依赖**

所以：**`b03-content` 导出 `DramaStatusService`，`b04` 注入使用。**

```ts
// b04 的 review() 里
constructor(private readonly dramaStatus: DramaStatusService) {}

// 事务内调用
const dramas = [];
for (const dramaId of dramaIds) {
  dramas.push(await this.dramaStatus.recompute(tx, dramaId));
}
```

**审核流程中写 `drama.auditStatus` 的唯一入口就是它** ——
本模块不直接写。

> **唯一的例外是 `b03-content` 的 `withdraw`** —— 它显式设置剧状态，
> 因为已上线过的剧会被 `recompute` 的分支 ① 早退（见 `b03-content` 5.5）。
> 那是创作者主动发起的状态变更，不是派生结果。

### 6.3 ⚠️ 已上线剧的特例：**审核通过是既成事实**

一部已上线的剧新增了 3 集，其中 1 集被驳回。此时：

| | 结果 |
|---|---|
| 那 1 集 | `auditStatus = REJECTED`、`shelfStatus = OFFLINE`，用户看不到 |
| 另外 2 集 | `APPROVED` + `ONLINE`，正常播放 |
| **剧** | **完全不动** —— 仍是 `APPROVED + ONLINE` |

**理由**：「审核通过」是这部剧上线时的**一次性既成事实**，后来的新增集出问题
不该回溯推翻它。新增集的问题在**集维度**体现，后台看「待审集」列表即可发现。

**如果改成实时反映全剧集状态**，后果是**整部剧在 C 端消失** ——
`recompute` 的分支 ④ 会同时写 `auditStatus = REJECTED` **和**
`shelfStatus = OFFLINE`（不是早期稿说的「`REJECTED` + `ONLINE` 自相矛盾」，
那个组合**根本造不出来**）。而 `c05-play` 的剧级校验要求
`剧 ONLINE + APPROVED`，于是：

- **一部已上线、攒了几百集播放量的剧，会因为新增的 1 集被驳回而整部下架**
- `b03-content` 5.10 的重新上架要求剧 `auditStatus = 'APPROVED'`
  —— 而它刚被推成 `REJECTED`，**超管点「重新上架」会被拒**，
  得先走一遍「撤回 → 重新提审 → 全剧重审」
- `b07-interaction` 5.4 的举报下架（置集 `REJECTED` 后靠 `APPROVED` 条件排除）
  也会被牵连

结论不变（**剧状态不该被增量集推翻**），但论据是「整剧消失 + 重新上架被拒」，
不是「状态自相矛盾」。

⚠️ **判据是 `publishedAt IS NOT NULL` 且 `auditStatus = 'APPROVED'` 的合取**，
**不是**只判 `publishedAt`。这正是 `recompute` 分支 ① 的早退条件
（`drama-status.service.ts`，由 4 条 spec 锁死）：

```ts
// ✅ 实际实现：合取
if (drama.publishedAt !== null && drama.auditStatus === 'APPROVED') return;

// ❌ 只判 publishedAt —— 这会让「下架重审」**永久死锁**：
//    剧上线过 → 下架 → 撤回（剧变 DRAFT，publishedAt 保留）→ 重新提审 →
//    审核通过 → 每次都早退 → **剧永远回不到 APPROVED**，
//    而重新上架要求 APPROVED、再撤回要求 PENDING/APPROVED+OFFLINE、
//    提交因集已过审不命中、删除因有用户数据被拒 —— 没有任何出路。
```

⚠️ **不要照抄早期稿的「判据用 `publishedAt IS NOT NULL`」** ——
那正是被修掉的那版规则，`b03-content` 5.15 花了一整段论证它为什么会死锁。

### 6.4 队列的过滤条件

#### `level=drama`（按剧聚合）

⚠️ **不能用 `groupBy`** —— 实测 Prisma 7 下它**既不支持关系计数、
也不支持关系聚合**（`_count: { episodes: true }` 报
`Unknown field 'episodes' for select statement on model DramaCountAggregateOutputType`），
而响应样例要的 `title` / `cover` / `pendingCount` / `submittedAt`
一个都拿不到。且一旦要分页就会撞上「带 `take` 时 `orderBy` 只能是 `by` 里的字段」。
**用 `findMany` + 过滤的 `_count`**：

```ts
const pendingWhere = { auditStatus: 'PENDING', mediaStatus: 'READY' } as const;

const rows = await prisma.drama.findMany({
  where: {
    auditStatus: 'PENDING',
    episodes: { some: pendingWhere },        // 至少有一集待审，避免空条目
  },
  include: {
    _count: { select: { episodes: { where: pendingWhere } } },   // → pendingCount
    creator: { select: { nickname: true } },                     // → creatorName
    // ⚠️ 取「最先提交的那一集」的时刻，用于排序与 waitHours
    episodes: {
      where: pendingWhere,
      orderBy: { updatedAt: 'asc' },   // ⚠️ updatedAt，见 6.6
      take: 1,
      select: { updatedAt: true },
    },
  },
  take: query.take,
  skip: query.skip,
});
```

⚠️ **排序与分页**：`§6.6` 要求按等待时长升序，而它取自那个 `take: 1` 的子查询 ——
`findMany` 的 `orderBy` **不能跨关系排序**。两个可行做法：

- **A**：`dramaEpisode.groupBy({ by: ['dramaId'], _min: { updatedAt: true } })`
  拿到每个剧的最早时刻（实测可用，**但不能带 `take`** —— 同上那条限制），
  在内存里排序后再对 `dramaId` 列表分页，最后按 id 取剧的详情；
- **B**：直接 `$queryRaw` 一条带 `JOIN` + `ORDER BY MIN(...)` 的 SQL。

MVP 数据量下 A 够用，实现时**必须二选一并写清**，不能留白。

⚠️ **已知全表扫描**：`drama_episode` 只有 `@@index([dramaId, shelfStatus])`，
而这里按 `auditStatus + mediaStatus` 过滤。MVP 量级无所谓，
量级上来后需要补索引 —— 免得后来者把它当 bug。

> ⚠️ **一个可达的错位状态**：集已 `PENDING` 时剧被超管下架，
> 该集**两个队列都不再匹配**（场景 A 要求剧 `PENDING`、场景 B 要求剧 `ONLINE`），
> 但已打开页面的审核员仍能提交 `review` → 写出「剧 `OFFLINE` + 集 `ONLINE`」。
> **不是漏洞**（`c05-play` 的剧级双保险会挡住播放，重新上架也会恢复它），
> 在这里说明只是避免后来者误判成 bug。

#### `level=episode`（按集展开）

**两种调用场景，过滤条件不同**：

```ts
// 场景 A：审「首次上架」的剧 —— 该剧还没上线，剧级 auditStatus = PENDING
where: {
  dramaId,
  auditStatus: 'PENDING',
  mediaStatus: 'READY',
  drama: { auditStatus: 'PENDING' },
}

// 场景 B：全局的「待审新增集」列表 —— 只看已上线剧的新增集
where: {
  auditStatus: 'PENDING',
  mediaStatus: 'READY',
  drama: { shelfStatus: 'ONLINE', auditStatus: 'APPROVED' },
}
```

**`mediaStatus: 'READY'` 不能省** —— 漏掉的话半成品会进队列，
审核员点通过命中 `20504`。

> ⚠️ **早期稿在这两个 `where` 里还写了集级的 `shelfStatus: 'OFFLINE'`，
> 已删掉。** 它与实现的判据重复（`auditStatus = PENDING` 的集本来就是离线的），
> 而在「剧被下架、集却仍 `ONLINE`」的错位库态下会把集**错误地排除出队列** ——
> 那种集恰恰需要审。

**场景 B 的 `drama.auditStatus` 不能省** —— 否则一部**未过审却被误操作上架**的剧，
其增量集会混进队列。通过后集变 `ONLINE`，但 `c03-content` / `c05-play` 的
`auditStatus = 'APPROVED'` 条件会把剧挡住 —— 用户看到一部「有集在架但打不开」的剧。

### 6.5 驳回必须填理由，且理由给创作者看

理由写进 **`drama_episode.auditRemark`**（逐集），剧变 `REJECTED` 时
同步一份到 `drama.auditRemark` 供列表页展示。

**文案要指导性**，不要写「内容不合格」。给审核员预置理由模板：

| 模板 |
|---|
| 画面质量不达标（模糊/黑边/水印） |
| 音频异常（无声/杂音/音画不同步） |
| 内容存在违规信息 |
| 标题/简介与实际内容不符 |
| 封面不合规 |

理由不清晰会导致创作者反复提交，审核队列被无效提交淹没。

### 6.6 审核列表按「等待时长」升序

先提交的先审。列表展示「已等待 X 小时」，让管理员看到积压。

⚠️ **用 `updatedAt`，不是 `createdAt`。** `createdAt` 是**建集时间** ——
增量集可以建好几天后才 `POST /episodes/submit`（那个接口只改
`auditStatus`，不碰 `createdAt`），拿它算积压时长会**严重虚高**，
而这一列的全部意义就是让管理员看到真实的积压。

对**当前处于 `PENDING`** 的集，`updatedAt` 恰好等于它**进入 PENDING 的那一刻**：
`submitDrama` 与 `submitEpisodes` 的 `updateMany` 都写这一行，
**没有其他写入者**（b04 的 `review` 会把它改走，那时它也不再是 PENDING 了）。

> schema 上**没有 `submittedAt` 列**。真要精确到「提交时刻」，
> `drama_audit_log`（`action = 'PENDING'`，每集一条、带真实时间戳）是备选，
> 但那要额外 join，MVP 不值得。

### 6.7 防重复审靠条件化，不靠锁

两个管理员同时打开同一条并点通过时，`6.1` 的条件化捞取已经兜住：

```ts
where: { id: { in: ids }, auditStatus: 'PENDING' },   // ← 只有仍是待审才处理
```

第二次执行时 `eps.length === 0` → 抛 `20502`。

**`processed` / `skipped` 两个计数字段让前端能区分「全失败」和「部分被别人抢先」**
—— 批量审 20 集时，可能 18 集成功、2 集已被处理。这时不该整体报错，
应该返回 `{ processed: 18, skipped: 2 }` 让前端提示「18 集通过，2 集已被他人处理」。

### 6.8 审核预览必须能播（**改写逻辑下沉到 `common/`**）

「直接返回 `videoUrl`」是**播不了**的：

- `videoUrl` 存的是**私有桶的相对路径**（`hls/12/88/{stamp}/index.m3u8`）
- 即便拼上 CDN 域名，**m3u8 里的切片行是相对路径、不带签名** ——
  正是 `c05-play` 5.3 要解决的那个 403 死局

#### ⚠️ 先解决一个顺序矛盾：改写逻辑**必须**放在 `common/`

`00-OVERVIEW.md` 的施工顺序是 **b03 → b04 → c03/c04 → c05**，
而 c05 现在**一行代码都没有**（`src/modules/user/` 下只有 `auth`）。

所以**不能**「由 c05 导出 `rewritePlaylist`」—— 那是反向依赖 + 逆序施工。
改写逻辑放 `src/common/play/rewrite-playlist.ts`，**做成纯函数、依赖全部参数化**：

```ts
export interface RewriteDeps {
  /** 把一个桶内 key 换成可公开访问的地址（CDN 签名）。b04 / c05 各传各的 */
  signUrl: (key: string) => string;
  /** 该集的密钥端点地址；返回 null 表示这一集没加密（m3u8 里没有 EXT-X-KEY） */
  keyUri: (episodeId: number) => string | null;
}

export function rewritePlaylist(
  raw: string,
  dir: string,
  episodeId: number,
  deps: RewriteDeps,
): string;
```

⚠️ **依赖必须走参数，不能在函数里读模块常量**（比如 c05 的 `KEY_ENDPOINT`
或 CDN 配置）—— 那样两个模块就绑死了，又回到「谁导出谁」的问题。

⚠️ **`c05-play.md` 的 §4「对外暴露的方法」与 §5.3 的示例要同步改**：
那里现在写的是 `PlayService` 私有方法 + 模块常量。不改的话，c05 施工时
**必然写第二份**，而这个函数的每一处细节（相对路径、签名、密钥行）都是踩过坑的。

#### 预览的两个接口

```
① GET /api/admin/audit/episodes/:id/preview     ← 需要 Bearer（普通后台接口）
     → 校验：该集存在、属于待审状态（auditStatus = PENDING）
     → 签发 preview token
     → 返回 { playUrl: `${PUBLIC_BASE_URL}/api/admin/audit/playlist/:id?token=...` }

② GET /api/admin/audit/playlist/:id?token=...   ← ⚠️ 见下面的三条约束
     → 验 token：type 必须是 'preview'、eid 必须等于路径参数
     → **跳过 canPlay 判定**（管理员不受付费墙限制）
     → 仍校验该集可播（mediaStatus = READY）→ 否则 20507
     → 用 common 的 `rewritePlaylist()` 改写并返回
```

#### ⚠️ ② 有三条**照抄就会错**的约束

| 约束 | 不这么做会怎样 |
|---|---|
| **标 `@Public()`** | `AdminAuthGuard` 是全局守卫，对 `/api/admin/*` 一律要求 Bearer；而**播放器（hls.js）取播放列表时不带 `Authorization` 头** —— 接口必然 401 |
| **不能同时标 `@RequireRole`** | `@Public()` 的路由没有 admin 身份，`RolesGuard` 会抛 `20003`。**鉴权完全由 token 承担** |
| **用 `@Res()` 手写响应**（或 `StreamableFile`） | `ResponseInterceptor` 是全局的、只放行 `StreamableFile`，`return string` 会被包成 `{code:0,data:"#EXTM3U..."}` → **播放器收到 JSON，HLS 立刻失败**。同时要设 `Content-Type: application/vnd.apple.mpegurl` 与 `Cache-Control: no-store` |

> **连带**：§八 的验收项「`CREATOR` 访问**任意**审核接口返回 `20102`」
> 与 ② 的公开性冲突，必须改成逐接口列举（**除 `/playlist/:id` 外**）。

#### ⚠️ 加密集还需要**自己的密钥端点**

c05 的 `rewritePlaylist` 把 `#EXT-X-KEY` 行指向 C 端的
`/api/user/play/key/:id`，而那个端点**必须复用 `assertPlayable`**
（集要 `APPROVED + ONLINE`、剧要 `ONLINE + APPROVED`）。
**待审集必然不满足** → 密钥请求被拒 → **播放列表拿到了、密钥拿不到 → 黑屏**。

所以 b04 要自建 `GET /api/admin/audit/key/:id?token=`：

- 同样 `@Public()` + 只认 `type: 'preview'` 的 token
- 直接返回 `Buffer.from(episode.hlsKey)`，且**逐字照抄 c05 的三个坑**
  （`c05-play.md:435-468`：`Buffer.from` 的入参形态、`Content-Length`、
  `@Res()` 手写响应）
- ⚠️ **不要**让 c05 的密钥端点接受 `type: 'preview'` —— 那等于在 c05 的
  合规闸门上开一个口子

#### token 用现成资产，不要另立第四把密钥

```ts
// src/common/auth/jwt-payload.ts 已定义 PreviewJwtPayload: { eid, aid, type: 'preview' }
const token = this.jwt.sign(payload, {
  secret: this.keys.playlistSecret,   // JwtKeyService 已有
  expiresIn: '5m',                    // 审核预览是一次性的，缩短泄露窗口
});
```

⚠️ **不新增密钥**：`JwtKeyService.assertDistinct` 只校验现有三把，
加第四把要动 `common` 和启动断言；`type: 'preview'` 是第二道防线
（同 `s01-upload` 复用 `adminSecret` 的先例）。

⚠️ **② 回查 `aid` 的当前角色**，不能只靠 ① 签发时判 ——
token 有 5 分钟窗口，期间管理员可能被降级
（`AdminAuthGuard` 专门强调过「不信 token 里的 role」）。

#### 安全约束

| 约束 | 原因 |
|---|---|
| token 里带 `type: 'preview'` | 防止 C 端播放列表 token 拿来调审核接口（反之亦然） |
| `eid` 必须等于路径参数 | 同 `c05-play` 5.3 规则 1，防拿 A 的 token 取 B |
| **有效期 5 分钟**（不是 2 小时） | 审核预览是一次性的，缩短泄露窗口 |
| 仅 `SUPER_ADMIN` / `ADMIN` 可调 | `CREATOR` 不能审自己的剧 |

> **「5 分钟后失效」可验证**：用同一把密钥签发一个 `expiresIn: '-1s'` 的
> token 重放，应被拒（`20506`）。
> ⚠️ 不是「把 `exp` 改到过去」—— 那需要密钥，测试里做不到。

### 6.9 两级日志：`admin_operation_log` + `drama_audit_log`

#### 操作审计（`@LogAction`，`s00-common` 的强制项）

`s00-common` §6.4 的高危清单里**明确列了 `AUDIT_REVIEW`**
（「通过/驳回同一个动作码，`action` 记在 `detail` 里」），
而 `log-action.decorator.ts` 的注释里就写着「批量接口（如 `POST /audit/review`）
用不到 `targetIdParam`，留空即可」—— **契约早就为 b04 预留好了**。

| 接口 | `action` | `targetType` |
|---|---|---|
| `POST /review` | `AUDIT_REVIEW` | `episode`（批量，`targetId` 为 null，方向记在 `detail.body.action`） |
| `POST /recompute` | `REBUILD_COUNTS` | `drama` |

⚠️ **不要给 `@LogAction` 加 `targetIdParam`** —— `review` 是批量的，
路径里没有 id。

#### 业务审计（`drama_audit_log`）

`drama_audit_log` 逐集记录（`dramaId` / `episodeId` / `auditorId` / `action` / `remark`）。
用 `createMany` 批量写，不要逐集 `create`。

**整剧审核会产生 N 条日志**（100 集就是 100 条）—— 这是刻意的：
日志要能回答「这一集是谁在什么时候批的」，所以必须逐集粒度。

### 6.10 历史遗留：`drama.auditStatus` 与集状态的一致性

`DramaStatusService.recompute()` 是**审核流程中**写 `drama.auditStatus` 的唯一入口（`withdraw` 是例外，见 6.2）。
若发现两者不一致（人工改库、脚本出错），跑一次重算即可修复：

```
POST /api/admin/audit/recompute   { "dramaIds": [12] }    // 仅超管
```

**这个接口不产生审核动作，只修状态**，写 `admin_operation_log` 但不写 `drama_audit_log`。

⚠️ **内部传 `{ allowPublish: true }`**，尽管这是「修复」而不是「审核」。

最初想写成 `false`（「修复工具不该产生不可逆副作用」），但那让修复**不完整**：
`recompute` 分支 ⑤ 要求 `allowPublish` 才上线，于是「**全部集都已过审、
剧状态却被改成了 `DRAFT`**」这种脏数据修不回来 —— 而它恰恰是最需要修的一种。

传 `true` 不会「错误地上线」：

| 剧的状态 | 结果 |
|---|---|
| 已上线且过审 | 分支 ① 早退，不动 |
| 被下架（`APPROVED + OFFLINE`） | 同样早退，**不会被重新上架** |
| 有驳回集 | 分支 ④ 要求剧是 `REJECTED`，上线那步走不到 |
| 集全部过审、剧却在下面 | 上线 —— **那本就是它该在的位置** |

且上线时 `publishedAt` 用 `??`，已有值不会被刷新。

⚠️ **不存在的 `dramaId` 必须返回 `20505`，不能让它冒成 500。**
`recompute` 内部用 `findUniqueOrThrow`，dramaId 不存在时抛 `P2025`
—— 全局过滤器会把它映射成 **`90002` + HTTP 500**。
一个「修复状态」的接口对着不存在的 id 报「数据库操作异常」不可接受。
所以**调用前先查存在性**，或捕获 `isNotFound` 转成 `20505`。

## 七、错误码（本模块占用 `20500-20599`）

### ⚠️ 先补 `error-code.ts`（本模块新增 7 个）

`error-code.spec.ts` 有一条断言守着 `EC` 与 `ERROR_MESSAGE` 的**成对**关系，
所以每个码都要**同时**加进两个对象。

| 码 | 含义 |
|---|---|
| `20501` | 驳回时必须填写理由 |
| `20502` | 该内容已被其他管理员处理 |
| `20503` | 该内容当前不是待审核状态 |
| `20504` | 存在切片未就绪的剧集，无法通过 |
| `20505` | 剧集不存在或不属于可审范围 |
| **`20506`** | **预览凭证无效或已过期**（新增，见 6.8） |
| **`20507`** | **该剧集不可预览**（`mediaStatus != READY`，新增） |
| **`20508`** | **该剧集没有加密密钥**（新增，见 6.8 的密钥端点） |

> ⚠️ **`20506`/`20507`/`20508` 不能借 C 端的 `20804`/`20805`/`20806`** ——
> `error-code.ts` 反复申明「每个模块独占 100 个码值、禁止跨区间借码」，
> 跨段借会让两个 App 的错误处理表互相污染。不补的后果是实现者要么借码、
> 要么裸抛 → `90001` + HTTP 500。

### ⚠️ `20503` / `20505` 必须真正接上（否则是孤儿码）

早期稿只在 §6.1 用了 `20501`/`20502`/`20504`，`20503` 与 `20505`
**任何流程都没触发过**；而 §6.1 对「id 不存在」也返回 `20502`，
与 `20505` 的定义直接矛盾。约定：

| 场景 | 用哪个码 |
|---|---|
| `episodeIds` 里的 id **在库里不存在** | `20505` |
| id 存在但**不是 `PENDING`**（已被处理） | `20502` |
| `20503` | 由 §6.8① 使用：该集存在、但不属于可预览的待审状态 |

## 八、验收标准

- [ ] 通过一部剧的全部待审集后，**剧自动变 `APPROVED + ONLINE` + `publishedAt` 非空**
- [ ] **（待 c03/c08 落地后验证）** 通过后 App 端立即可搜到、可播放
      —— ⚠️ 这两条现在**无法验证**：`c03-content` / `c08-search` 都还没实现。
      本批能验证的是「剧变 `APPROVED + ONLINE` + `publishedAt` 非空」
- [ ] **通过一部剧时只传了部分集的 id → 剧保持 `PENDING` + `OFFLINE`**（不可见）
- [ ] 不填理由驳回返回 `20501`
- [ ] 驳回某集后，该集 `auditStatus=REJECTED`、`shelfStatus=OFFLINE`、`auditRemark` 有值
- [ ] 创作者在 `b03-content` 的剧详情页能看到**具体哪一集**被驳回及理由
- [ ] 驳回后创作者可改该集并重新提交（`REJECTED → PENDING`）
- [ ] 已有 1 集被驳回、其余通过的剧，剧的 `auditStatus = REJECTED`（**未上线过的情况**）
- [ ] **已上线剧新增 3 集，驳回其中 1 集 → 剧的 `auditStatus` 和 `shelfStatus` 完全不变**
- [ ] 已上线剧新增 3 集，通过全部 3 集 → 原有剧集的 `updatedAt` **未被改动**
- [ ] 批量审 20 集，其中 2 集已被他人处理 → 返回 `{ processed: 18, skipped: 2 }`，不整体报错
- [ ] 全部 20 集都已被处理 → 返回 `20502`
- [ ] 待审集中有 `mediaStatus != READY` 的，通过时返回 `20504`
- [ ] `level=drama` 的队列**不返回没有待审集的剧**
- [ ] `level=episode` 的全局列表**不返回草稿剧的集**
- [ ] 审核员点通过 100 集 → `drama_audit_log` **新增 100 条**（逐集粒度）
- [ ] **`CREATOR` 角色访问除 `/playlist/:id`、`/key/:id` 之外的审核接口返回 `20102`**
      —— ⚠️ 不能写「任意接口」：那两个是 `@Public()`（播放器不发
      `Authorization` 头），它们的安全性由 token 承担，见 6.8
- [ ] **`/playlist/:id` 与 `/key/:id` 不带 `Authorization` 头也能访问**，且返回的是
      **裸 m3u8 / 裸二进制**，不是 `{code,message,data}` 信封
      —— 被 `ResponseInterceptor` 包成 JSON 的话播放器会立刻失败
- [ ] 预览 token **用错 `type`**（拿 C 端的 playlist token 来调）→ `20506`
- [ ] 预览 token **用同一把密钥、`expiresIn: '-1s'` 签发**后重放 → `20506`
      （⚠️ 不是「把 `exp` 改到过去」—— 那需要密钥，测试里做不到）
- [ ] 拿 A 集的 token 取 B 集 → `20506`
- [ ] **签发后管理员被降级成 `CREATOR` → ② 回查角色时被拒**（不能只靠签发时判）
- [ ] 加密集的 `/key/:id` 返回的密钥字节与库里 `hlsKey` 一致
- [ ] `recompute` 接口能把人为改乱的剧状态修正回来
- [ ] **`recompute` 传不存在的 `dramaId` → `20505`**（不是 `90002` + 500）
- [ ] `POST /review` 写 `admin_operation_log`：`action = 'AUDIT_REVIEW'`、
      `targetType = 'episode'`、`targetId` 为 `null`、方向在 `detail.body.action` 里
- [ ] `POST /recompute` 写 `admin_operation_log`（`action = 'REBUILD_COUNTS'`）
- [ ] **事务内并发纵深防御**：两个管理员同时通过同一集时，
      只有一个写成功、且 `drama_audit_log` **只多一条**
- [ ] **撤回一部「下架中」的剧后，剧状态是 `DRAFT`**（验证 5.5 的显式设置生效，没被 recompute 早退吃掉）
- [ ] 撤回一部「待审」的剧后，剧状态同样是 `DRAFT`

### ⚠️ `approvedAt` 的写入（`b03-content` 0.1.1）

`drama_episode.approved_at`（「这一集播出过」）的**唯一写入端就是本模块**。
它撑着 `b03` 的删集判定链①（播出过的集不可删）—— **本模块不写它，那条链就是空的**。

- [ ] **通过审核后，每个被通过的集 `approved_at` 非空**
- [ ] **驳回不写 `approved_at`**（没播出过）
- [ ] **⚠️ 重复通过**（一集先通过、下架撤回后再次通过）→ `approved_at` **保持首次的值不变**
      —— 用 `ep.approvedAt ?? new Date()`，**逐集**写。
      这一条是 `??` 那半的守卫，**只有重审路径才测得到**（首次通过用不上 `??`）
- [ ] 批量通过时**逐集取值**（不能 `updateMany` 批量写 `new Date()` ——
      那会把重复通过的集也刷成今天）
- [ ] **`approved_at` 用的是 `COALESCE(approved_at, NOW(3))`** ——
      不要 select 出来再 `?? new Date()` 写回（早期写法）。
      在数据库里算少一次往返，也不会因为漏 select 而静默刷新时间戳
- [ ] 重审路径（通过 → 重置回 PENDING → 再通过）两次时间戳**完全相同**
      —— 这是 `COALESCE` 那半的守卫，首次通过用不上它

### ⚠️ 用真实接口重走一遍 `b03` 的伪造用例

`b03-content` 批 1 的 e2e 里有一批用例**直接写库伪造「已审核」状态**
（`seedEpisode({ auditStatus: 'APPROVED', approvedAt })`、
`seedDrama({ publishedAt })`）—— 因为当时造出这些状态的**真实代码路径还不存在**。

它们证明的是「`b03` 的代码能正确处理这种库态」，**不是**「这种库态能被正常业务产生」。
本模块落地后，这个验证缺口就补得上了：

- [ ] **把 `b03` 里所有伪造 `APPROVED` / `approvedAt` / `publishedAt` 的 e2e 用例，
      改用 `POST /review` 真实走一遍**，确认结论不变。
      至少覆盖：
  - `DELETE /episodes/:id` 对「播出过」的集返回 `20413`（链①）
  - `DELETE /episodes/:id` 删掉「最后一个被驳回的集」后**剧不上线**（`allowPublish: false`）
  - `PUT /episodes/:id` / s01 的换片对「在架」与「被举报下架」的集分别放行/拦截
  - `recompute` 分支 ① 的早退与分支 ⑤ 的上线

> **为什么单列这一节**：伪造的库态会让一条本该报警的规则**看起来是绿的**。
> `approved_at` 全库为 NULL 时，链① 永不触发，而现有 e2e 因为直接塞了字段
> 照样通过 —— 这个缺口只有用真实接口重跑一遍才能关掉。

## 九、已定事项

| 项 | 决策 |
|---|---|
| 二级审核（审核员看、超管批） | **不做**，一级足够 |
| **审核单元** | **剧集** —— 「整剧审核」是「批量审该剧所有待审集」的调用方式，不是独立流程 |
| **剧状态** | 由 `DramaStatusService.recompute()` **派生**，审核接口不直接写 |
| **已上线剧** | `publishedAt` 非空的剧，**剧状态不再被增量集审核影响**（见 6.3） |
| 审核员权限 | **只审不改**，审核界面不提供任何字段编辑 |
| 写入口 | **只有 `POST /review` 一个** |

### 与旧设计的差异（历史参考）

上一版把「整剧审核」和「增量集审核」建模为**两条独立路径**（两套队列 + 四个写接口），
导致：

- 剧集状态与剧状态之间的联动规则写不全 —— **提交时不同步集状态、驳回时不改集**，
  两个真实缺口
- 两条路径的实现容易漂移（一边改剧+集、一边只改集）

统一为「审核单元 = 剧集」后，这两类问题从结构上消失了。
