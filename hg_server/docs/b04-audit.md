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

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/audit/queue?level=drama` | 按**剧**聚合的待办（列表页） |
| GET | `/api/admin/audit/queue?level=episode&dramaId=` | 按**集**展开的明细 |
| GET | `/api/admin/audit/dramas/:id` | 待审详情（含全部剧集 + 预览地址） |
| **POST** | **`/api/admin/audit/review`** | **唯一的写入口：通过 / 驳回** |
| GET | `/api/admin/audit/logs` | 审核记录 |
| GET | `/api/admin/audit/episodes/:id/preview` | 签发预览凭证（见 6.8） |
| GET | `/api/admin/audit/playlist/:id` | 下发改写后的播放列表（见 6.8） |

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

- `b03-content`（读取剧与剧集数据）
- `c05-play`（复用 `rewritePlaylist()`，见 6.8）
- `admin_operation_log`（通过拦截器自动记录）

---

## 六、关键实现要点

### 6.1 唯一的写入口

```ts
async review(dto: ReviewDto, auditor: AdminUser) {
  if (dto.action === 'reject' && !dto.remark?.trim()) {
    throw new BizException(20501);                    // 驳回必填理由
  }

  const result = await prisma.$transaction(async (tx) => {
    // 1) 条件化捞出：只有仍是 PENDING 的才处理（防重复审）
    const eps = await tx.dramaEpisode.findMany({
      where: { id: { in: dto.episodeIds }, auditStatus: 'PENDING' },
      // ⚠️ `approvedAt` 必须 select 出来 —— 下面 approve 分支要写
      //    `approvedAt: ep.approvedAt ?? new Date()`（见 b03-content 0.1.1）
      select: { id: true, dramaId: true, approvedAt: true },
    });
    const skipped = dto.episodeIds.length - eps.length;
    if (eps.length === 0) throw new BizException(20502);   // 全部已被他人处理

    const ids = eps.map((e) => e.id);
    const dramaIds = [...new Set(eps.map((e) => e.dramaId))];

    // 2) 通过前校验切片就绪
    if (dto.action === 'approve') {
      const notReady = await tx.dramaEpisode.count({
        where: { id: { in: ids }, mediaStatus: { not: 'READY' } },
      });
      if (notReady > 0) throw new BizException(20504);
    }

    // 3) 改集
    const approve = dto.action === 'approve';
    if (approve) {
      // ⚠️ **逐集写**，不能用 updateMany —— 要写 `approvedAt`。
      //    它是 `drama_episode` 上「这一集播出过」这个事实的唯一载体，
      //    而 b03 的删除保护（5.12 链①）依赖它。
      //    用 `?? new Date()` 而不是 `new Date()`：字段语义是「**首次**通过」，
      //    重复通过不能刷新它（会被刷新的时间戳撑不起「历史事实」这个角色）。
      for (const ep of eps) {
        await tx.dramaEpisode.update({
          where: { id: ep.id },
          data: {
            auditStatus: 'APPROVED', shelfStatus: 'ONLINE', auditRemark: null,
            approvedAt: ep.approvedAt ?? new Date(),
          },
        });
      }
    } else {
      await tx.dramaEpisode.updateMany({
        where: { id: { in: ids } },
        data: { auditStatus: 'REJECTED', shelfStatus: 'OFFLINE', auditRemark: dto.remark },
      });
    }

    // 4) 逐集写审核日志
    await tx.dramaAuditLog.createMany({
      data: eps.map((e) => ({
        dramaId: e.dramaId, episodeId: e.id, auditorId: auditor.id,
        action: approve ? 'APPROVED' : 'REJECTED', remark: dto.remark ?? null,
      })),
    });

    // 5) 重算受影响的剧（幂等，见 6.2）
    const dramas = [];
    for (const dramaId of dramaIds) {
      dramas.push(await this.dramaStatus.recompute(tx, dramaId));
    }

    return { processed: eps.length, skipped, dramas };
  });

  return result;
}
```

**本模块不直接设置 `drama.auditStatus`** —— 全部经 `DramaStatusService.recompute()`（见 6.2）。

### 6.2 重算剧状态

**完整规则与实现见 `b03-content` 5.15。** 那是一个 **`b03` 导出、`b04` 注入调用**的服务方法。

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

**如果改成实时反映全剧集状态**，会得到一部 `auditStatus = REJECTED` 但
`shelfStatus = ONLINE` 的剧 —— **状态自相矛盾**，且任何按
`auditStatus = 'APPROVED'` 判断的逻辑都会误伤它：

- `b03-content` 5.10 的重新上架（恢复 `APPROVED` 的集）
- `b07-interaction` 5.4 的举报下架（置 `REJECTED` 后靠 `APPROVED` 条件排除）
- `c03-content` / `c05-play` 的可见性校验

**判据用 `publishedAt IS NOT NULL`，不是当前状态** —— 因为「下架 → 撤回」后
剧会变成 `DRAFT`，但它显然已经上线过了。

### 6.4 队列的过滤条件

#### `level=drama`（按剧聚合）

```ts
await prisma.drama.groupBy({
  by: ['id'],
  where: {
    auditStatus: 'PENDING',
    // 至少有一集待审（避免出现空条目）
    episodes: { some: { auditStatus: 'PENDING', mediaStatus: 'READY' } },
  },
});
```

#### `level=episode`（按集展开）

**两种调用场景，过滤条件不同**：

```ts
// 场景 A：审「首次上架」的剧 —— 该剧还没上线，剧级 auditStatus = PENDING
where: {
  dramaId,
  auditStatus: 'PENDING',
  mediaStatus: 'READY',
  shelfStatus: 'OFFLINE',
}

// 场景 B：全局的「待审新增集」列表 —— 只看已上线剧的新增集
where: {
  auditStatus: 'PENDING',
  mediaStatus: 'READY',
  shelfStatus: 'OFFLINE',
  drama: { shelfStatus: 'ONLINE', auditStatus: 'APPROVED' },
}
```

**`mediaStatus: 'READY'` 不能省** —— 漏掉的话半成品会进队列，
审核员点通过命中 `20504`。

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

先提交的先审。用 `createdAt ASC`，列表展示「已等待 X 小时」，让管理员看到积压。

### 6.7 防重复审靠条件化，不靠锁

两个管理员同时打开同一条并点通过时，`6.1` 的条件化捞取已经兜住：

```ts
where: { id: { in: ids }, auditStatus: 'PENDING' },   // ← 只有仍是待审才处理
```

第二次执行时 `eps.length === 0` → 抛 `20502`。

**`processed` / `skipped` 两个计数字段让前端能区分「全失败」和「部分被别人抢先」**
—— 批量审 20 集时，可能 18 集成功、2 集已被处理。这时不该整体报错，
应该返回 `{ processed: 18, skipped: 2 }` 让前端提示「18 集通过，2 集已被他人处理」。

### 6.8 审核预览必须能播（**复用播放列表改写**）

「直接返回 `videoUrl`」是**播不了**的：

- `videoUrl` 存的是**私有桶的相对路径**（`hls/12/88/{stamp}/index.m3u8`）
- 即便拼上 CDN 域名，**m3u8 里的切片行是相对路径、不带签名** ——
  正是 `c05-play` 5.3 要解决的那个 403 死局

**正确做法：复用 `c05-play` 的播放列表改写，但跳过付费闸门。**

```
① GET /api/admin/audit/episodes/:id/preview
     → 校验管理员身份 + 该集属于待审状态
     → 签发 adminPreview token（含 eid + adminId + type:'preview'）
     → 返回 { playUrl: "/api/admin/audit/playlist/:id?token=..." }

② GET /api/admin/audit/playlist/:id?token=...
     → 验 token：type 必须是 'preview'，eid 必须等于路径参数
     → **跳过 canPlay 判定**（管理员不受付费墙限制）
     → 但**仍校验该集可播**（mediaStatus = READY）
     → 调用与 c05 同一个 rewritePlaylist() 改写并返回
```

**为什么不直接复用 C 端的 `/api/user/play/playlist`**：那个接口会对管理员
跑付费闸门，管理员看到的是「未解锁」而不是视频。

**两个接口共享 `rewritePlaylist()` 实现，但鉴权与闸门逻辑分开。**
这个方法放在 `common/` 或由 `c05-play` 导出，**不要在两个模块各写一份**。

#### 安全约束

| 约束 | 原因 |
|---|---|
| token 里带 `type: 'preview'` | 防止 C 端播放列表 token 拿来调审核接口（反之亦然） |
| `eid` 必须等于路径参数 | 同 `c05-play` 5.3 规则 1，防拿 A 的 token 取 B |
| **有效期 5 分钟**（不是 2 小时） | 审核预览是一次性的，缩短泄露窗口 |
| 仅 `SUPER_ADMIN` / `ADMIN` 可调 | `CREATOR` 不能审自己的剧 |

> **「5 分钟后失效」可验证**：把 token 的 `exp` 改到过去后重放，应被拒。

### 6.9 审核日志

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

## 七、错误码（本模块占用 `20500-20599`）

| 码 | 含义 |
|---|---|
| `20501` | 驳回时必须填写理由 |
| `20502` | 该内容已被其他管理员处理 |
| `20503` | 该内容当前不是待审核状态 |
| `20504` | 存在切片未就绪的剧集，无法通过 |
| `20505` | 剧集不存在或不属于可审范围 |

## 八、验收标准

- [ ] 通过一部剧的全部待审集后，**剧自动变 `APPROVED + ONLINE` + `publishedAt` 非空**
- [ ] 通过后 App 端立即可搜到、可播放（无需任何其他操作）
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
- [ ] `CREATOR` 角色访问任意审核接口返回 `20102`
- [ ] 审核预览地址 5 分钟后失效
- [ ] `recompute` 接口能把人为改乱的剧状态修正回来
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
- [ ] `eps` 的查询 `select` 里**包含 `approvedAt`**（漏了的话 `??` 永远拿到 `undefined`）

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
