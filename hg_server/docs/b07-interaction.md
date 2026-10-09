# b07 · AdminInteractionModule（toB 评论与举报）

> 前缀 `/api/admin/interaction` · 目录 `src/modules/admin/interaction/`
> 角色：`ADMIN` / `SUPER_ADMIN`

## 一、职责边界

**做**：评论查询与处置、举报队列处理、屏蔽词库维护。

**不做**：
- ❌ 评论的**发布**（用户端的事）
- ❌ 先审后发（明确的产品决策：评论用**屏蔽词 + 举报下架**，见 5.1）
- ❌ 剧集内容的审核（属于 `b04-audit`）

## 二、接口清单

### 评论管理

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/interaction/comments` | 评论列表（按剧/集/用户/状态筛选） |
| PUT | `/api/admin/interaction/comments/:id/status` | **隐藏 / 恢复** |
| DELETE | `/api/admin/interaction/comments/:id` | 删除（软删） |

### 举报处理

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/interaction/reports` | 举报队列（默认按等待时长升序） |
| POST | `/api/admin/interaction/reports/:id/handle` | 处理举报 `{ action, remark }` |

### 屏蔽词库

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/interaction/sensitive-words` | 词库列表（分页/搜索） |
| POST | `/api/admin/interaction/sensitive-words` | 新增（支持批量，逗号/换行分隔） |
| DELETE | `/api/admin/interaction/sensitive-words/:id` | 删除 |

```jsonc
// POST /reports/12/handle
// action 取值见下表，按被举报目标的类型区分
{ "action": "HIDE_COMMENT", "remark": "含违规信息" }
```

### `action` 取值矩阵

| 被举报目标 | 可选 action | 效果 |
|---|---|---|
| **评论** | `HIDE_COMMENT` | 隐藏评论 + 举报 `HANDLED` |
| | `DELETE_COMMENT` | 删除评论 + 举报 `HANDLED` |
| | `REJECT` | 举报不成立，置 `REJECTED` |
| **剧** | `OFFLINE_DRAMA` | **下架该剧**（联动 `b03-content` 5.10）+ 举报 `HANDLED` |
| | `REJECT` | 举报不成立 |
| **剧集** | `OFFLINE_EPISODE` | **下架该集** + 举报 `HANDLED` |
| | `REJECT` | 举报不成立 |

> ⚠️ **剧/集举报必须有处置动作**。`ReportTargetType` 枚举里有 `DRAMA` / `EPISODE`。
> **2026-10 起 C 端只有 `COMMENT`（评论行）与 `DRAMA`（剧详情右上角）两个举报入口**，
> `EPISODE` 已无任何客户端入口 —— 但**枚举值与 `OFFLINE_EPISODE` 动作必须保留**，
> 用于历史数据与其它渠道受理，**不因客户端无入口而删除**。
> 如果后台只有评论类的 action，管理员对剧举报只能 `REJECT`，`report` 记录永远停在 `PENDING`，
> **举报通道形同摆设，违规内容无法通过举报链路下架**。

#### ⚠️ `OFFLINE_EPISODE` 必须同时把 `auditStatus` 置为 `REJECTED`

**只改 `shelfStatus` 是不够的** —— 那会被「重新上架」静默复活：

```
① 某集被举报 → 管理员 OFFLINE_EPISODE → shelfStatus = OFFLINE
   但 auditStatus 仍是 APPROVED
② 此后任何一次无关的「剧下架 → 重新上架」
③ b03 5.10 的恢复条件是 auditStatus='APPROVED' → 命中它 → 违规集重新上线
```

**正确做法**：

```ts
await prisma.$transaction(async (tx) => {
  await tx.dramaEpisode.update({
    where: { id: episodeId },
    data: {
      shelfStatus: 'OFFLINE',
      auditStatus: 'REJECTED',        // ← 关键：同时改审核状态
    },
  });
  await tx.dramaAuditLog.create({
    data: { dramaId, episodeId, auditorId: admin.id,
            action: 'REJECTED', remark: `举报处置：${remark}` },
  });
  await tx.report.updateMany({ /* 同目标的其他 PENDING 举报一并处理 */ });
});
```

置为 `REJECTED` 之后：

> ⚠️ **这一处**不调** `b03-content` 的 `DramaStatusService.recompute`。**
> （产品/设计决策 2026-09-30，与 `b03-content` 5.15 的调用点表一致。）
>
> **理由**：`recompute` 会派生剧状态，而举报处置**不是**审核结论 ——
> 它处置的是单集可见性。调它有两个副作用：
>
> 1. **可能改写 `drama.auditRemark`。** 那个字段的语义是「**审核**驳回理由」，
>    展示给创作者是「你这集哪里不合规」。一条「举报处置：xxx」混进去，
>    创作者会以为那是审核意见。
> 2. **可能把一部 `DRAFT` 剧推成 `REJECTED`。** 举报的创建不校验可见性
>    （见 `c06-interaction` 的 `POST /reports`），且举报可能是在剧在线时提的、
>    处置时剧已 `DRAFT` —— 那时 `recompute` 的早退条件不满足，分支 ③/④ 会真的跑。
>
> **代价（明确接受）**：剧状态可能出现**短暂漂移** —— 例如唯一一个 `APPROVED`
> 的集被举报下架后，剧仍停在 `APPROVED + ONLINE`。
> 这**不是**绕过审核的漏洞：那个集自己是 `REJECTED`，用户看不到它
> （`c05-play` 要求集级 `ONLINE`），而剧级状态不影响它。
> 且一旦创作者/超管做任何审核动作，`recompute` 会把它纠正回来。

- ✅ 被 `b03` 5.10 的 `auditStatus='APPROVED'` 恢复条件**天然排除**
- ✅ 创作者可以走正常的「编辑 → 重新提审」流程恢复它（是一条正路，而非永久卡死）
- ✅ `auditStatus` 如实反映「这一集没通过审核」

**权限**：`OFFLINE_DRAMA` 复用 `b03-content` 5.10 的下架逻辑（剧 + 全部在线集 → `OFFLINE`），
**仅 `SUPER_ADMIN` 可选**。`ADMIN` 对剧集举报只能选 `OFFLINE_EPISODE` 或 `REJECT`；
对 `DRAMA` 目标的举报**只有 `REJECT`** —— 下架整剧 `OFFLINE_DRAMA` 需 `SUPER_ADMIN`，
与 `permissions.ts` 的 `content:offline` 仅超管一致（同 `b03-content` 5.10 的「仅超管」）。

---

### ⚠️ 上线本模块前的数据前置：回填 `approved_at`

`drama_episode.approved_at`（「这一集播出过」，见 `b03-content` 0.1）在迁移里是用
**当前审核状态**反推回填的：

```sql
UPDATE drama_episode SET approved_at = updated_at
WHERE audit_status = 'APPROVED' AND approved_at IS NULL;
```

**本模块恰好会打破这个前提** —— `OFFLINE_EPISODE` 把一个**已播出**的集
`audit_status` 改成 `REJECTED`，那类行会被上面的 `WHERE` **整类跳过**，
`approved_at` 留 NULL → 被 `b03` 判定为「从未播出过」。

**实际影响有限**：`b03` 的删集判定链还有第 ④ 条「零用户数据」，
而指向 `drama_episode` 的用户数据表恰好就是它数的四张
（`episode_unlock` / `play_history` / `comment` / `user_like`）——
所以**有用户数据的集一定被拦住**。漏过去的只有
「**播过、但一次都没被人看过**」的集（举报本身可以落在这种集上，
因为 `c06` 的举报创建不校验目标可见性）。后果是**举报处置的证据可被删除**。

**为什么现在没有影响**：`b04`（`approved_at` 的唯一写入端）尚未实现，
库里也没有「b04 之前就过审」的历史行。**本模块上线后**才会出现这种行。

#### ⚠️ 部署本模块时，必须在同一次迁移里做一次回填

用**比 `audit_status` 可靠得多的信号** —— `drama_audit_log` 记着每一次
「通过」的**事件**，不受后续状态改写影响：

```sql
UPDATE drama_episode e
   SET approved_at = COALESCE(
         (SELECT MAX(l.created_at) FROM drama_audit_log l
           WHERE l.episode_id = e.id AND l.action = 'APPROVED'),
         e.updated_at)
 WHERE e.approved_at IS NULL
   AND EXISTS (SELECT 1 FROM drama_audit_log l
                WHERE l.episode_id = e.id AND l.action = 'APPROVED');
```

> `drama_audit_log.episode_id` 对 `drama_episode` 是 **SET NULL**
> （`20260928160501_init/migration.sql:455`），所以删过集的行会取不到 ——
> 那些集已经不在了，不影响。

两者都**必须写 `admin_operation_log`**。

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `comment` | 查、改（`status`） |
| `comment_like` | 删（删评论时清理） |
| `report` | 查、改（`status` / `handlerId` / `handleRemark` / `handledAt`） |
| `sensitive_word` | CRUD |
| `drama_episode` / `drama` | 改（`commentCount` 反向扣减） |
| `admin_operation_log` | 写操作记日志 |

## 四、依赖

- `b01-auth`（`AdminAuthGuard`）
- `c06-interaction` 的敏感词过滤服务（**共享**：词库变更时要刷新同一份缓存）

---

## 五、关键实现要点

### 5.1 评论不走先审后发

这是明确的产品决策。理由：先审后发会杀死互动——用户发完评论看不到，
体验极差，短剧这种轻互动场景下会直接导致评论量为零。

**替代方案**（本模块的职责）：

```
发布时  →  屏蔽词过滤（BLOCK 直接拒，REPLACE 替换为 *）
         ↓
发布后  →  用户可举报  →  进入本模块的举报队列  →  人工处置
```

### 5.2 ⚠️ 处置评论必须同步扣减计数

`c06-interaction` 在发评论时给 `drama_episode.commentCount` 和
`drama.commentCount` **都 +1**。处置时（隐藏或删除）必须**都 -1**，
否则计数只增不减，永久漂移。

#### ⚠️ 状态转移必须条件化，否则会双扣

**不能**写成无条件的 `comment.update` + `-1`。三种情况会重复扣减：

- 两个管理员并发处理同一条评论
- 对已经 `HIDDEN` 的评论再执行隐藏
- 管理员隐藏后，用户自己又把它删了（`c06-interaction` 的删除路径）

##### ⚠️ delta 必须按**转移**区分，不能按操作区分

计数语义是「**可见（`NORMAL`）评论数**」。

关键：`HIDDEN → DELETED` 这条转移的 delta 是 **0**，不是 -1 ——
评论在 `NORMAL → HIDDEN` 那一步**已经扣过了**。

| 操作 | `fromStatus` | `toStatus` | `delta` |
|---|---|---|---|
| 隐藏 | `NORMAL` | `HIDDEN` | `-1` |
| 删除 | `NORMAL` | `DELETED` | `-1` |
| 删除 | **`HIDDEN`** | `DELETED` | **0** ← 隐藏时已扣过 |
| 恢复 | `HIDDEN` | `NORMAL` | `+1` |
| 恢复 | `DELETED` | `NORMAL` | `+1` |

**「先隐藏、后删除」是真实会发生的路径**（管理员隐藏后，用户自己又删了），
按操作给固定 `-1` 会让每次这样的序列多扣一次，计数永久漂移。

##### 代码：按 fromStatus 分支，各自带自己的 delta

```ts
private async transitionComment(
  tx: Tx, commentId: number, dramaId: number, episodeId: number,
  from: CommentStatus, to: CommentStatus, delta: number,
): Promise<boolean> {
  const changed = await tx.comment.updateMany({
    where: { id: commentId, status: from },     // ← 条件化：只有当前状态匹配才推进
    data: { status: to },
  });
  if (changed.count === 0) return false;         // 没推进，幂等返回

  if (delta !== 0) {                             // ← delta 为 0 时不动计数
    await tx.dramaEpisode.update({
      where: { id: episodeId }, data: { commentCount: { increment: delta } },
    });
    await tx.drama.update({
      where: { id: dramaId }, data: { commentCount: { increment: delta } },
    });
  }
  return true;
}

// 「删除」调用处：依次尝试两条转移，各带自己的 delta
await prisma.$transaction(async (tx) => {
  if (await this.transitionComment(tx, id, dramaId, epId, 'NORMAL', 'DELETED', -1)) return;
  if (await this.transitionComment(tx, id, dramaId, epId, 'HIDDEN', 'DELETED', 0)) return;
  // 两条都没命中 → 已经是 DELETED，幂等返回
});
```

**`c06-interaction` 里「用户删自己的评论」必须复用同一个
`transitionComment`** —— 两条路径（管理员删 / 用户删）走同一份逻辑，
才不会再出现两处 delta 不一致。

> **兜底对账**：即使做到了上述所有条件化，计数仍可能因异常中断而漂移。
> `b08-system` 提供 `POST /api/admin/system/stats/rebuild-counts` 重算接口
> （见 `b08-system` 5.9），建议同时挂一个每日定时对账任务。

**`comment` 表没有 `dramaId` 字段**，需要先通过 `episodeId` 查出所属剧：

```ts
const comment = await prisma.comment.findUnique({
  where: { id },
  include: { episode: { select: { dramaId: true } } },
});
const dramaId = comment.episode.dramaId;
```

### 5.3 隐藏与删除的区别

| 操作 | `status` | 用户可见 | 计数 | 可否恢复 |
|---|---|---|---|---|
| **隐藏** | `HIDDEN` | ❌ | -1 | ✅ 可恢复 |
| **删除** | `DELETED` | ❌ | -1 | ⚠️ 可恢复但要手工 |

**优先用隐藏而不是删除**：隐藏保留了证据链，且可以撤销（误操作时能救回来）。
删除接口保留是为了应对明确要求删除的合规场景。

恢复（`HIDDEN` → `NORMAL`）时计数要 **+1 加回来**。

### 5.4 举报处理要联动，且能追溯

处理举报时，`action` 决定了要不要动评论。**必须在一个事务里**同时：

1. 改评论 `status`（如需要）
2. 扣减计数（如需要）
3. 更新 `report`：`status` / `handlerId` / `handledAt` / `handleRemark`
4. 写 `admin_operation_log`

`handlerId` 记录**谁处理的**，`handleRemark` 记录**为什么这么处理**。
两者都不能为空——举报处置是最容易产生纠纷的环节。

> ⚠️ **跨模块的例外（`OFFLINE_DRAMA`，2026-10 实现裁定）**：`OFFLINE_DRAMA` 要复用
> `b03-content` 的下架逻辑，而 `AdminContentService.updateShelf` **自带事务**且自带
> `DRAMA_OFFLINE` 日志 —— 因此「下架整剧」无法与「合并处置举报」放进同一个事务。
>
> 实现采用**幂等收敛**：先下架（自带事务），再合并写举报与操作日志；若第二步失败，
> 重试时因剧已 `OFFLINE` 会**跳过下架**、只补合并写，最终一致。
> 剧已是 `OFFLINE` / 未过审时也跳过下架调用，从而满足「重复处置同一目标幂等
> （不报错、不重复写日志）」。
>
> 其余三类动作（`HIDE_COMMENT` / `DELETE_COMMENT` / `OFFLINE_EPISODE`）**必须严格单事务**，
> 上面 4 步一起提交或一起回滚。

### 5.5 同一目标被多人举报时，一并处理

一条评论可能被 5 个人举报，产生 5 条 `report` 记录；**同一部剧（`DRAMA`）、同一集（`EPISODE`）同理**。
管理员处理其中一条时，**同目标（同 `targetType` + 同 `targetId`）的其他 PENDING 举报应当一并置为相同状态**：

```ts
await tx.report.updateMany({
  where: { targetType, targetId, status: 'PENDING' },
  data: { status, handlerId: admin.id, handledAt: new Date(), handleRemark: remark },
});
```

剧（`DRAMA`）与集（`EPISODE`）同理：同一目标的多条 PENDING **一次处置**，
`status` 与 `handlerId` / `handleRemark` / `handledAt` 一并写入。
**重复处置同一目标应当幂等** —— 例如对一部已下线的剧再 `OFFLINE_DRAMA`，
不得报错，也不得重复写日志。

否则管理员要重复处理 5 次同样的内容。

### 5.6 举报队列按等待时长升序

`ORDER BY created_at ASC`，并在列表里展示「已等待 X 小时」。
举报积压会直接导致违规内容长期在线，时效性比剧集审核更敏感。

### 5.7 屏蔽词缓存必须在变更时刷新

`c06-interaction` 把词库加载进内存用于过滤。本模块增删词后，
**必须通知对方刷新缓存**，否则新加的词要等下次重启才生效。

实现方式（MVP 用一个共享的 `SensitiveWordService`）：

```ts
// 共享服务，内部持有缓存
@Injectable()
export class SensitiveWordService {
  private cache: string[] = [];
  private loadedAt = 0;

  async getWords(): Promise<string[]> {
    if (Date.now() - this.loadedAt > 60_000) await this.reload();  // 60s 兜底
    return this.cache;
  }

  async reload(): Promise<void> { /* 从库里重新加载 */ }

  // 增删词后由 b07 调用
  async invalidate(): Promise<void> { await this.reload(); }
}
```

**双保险**：写操作后立即 `invalidate()`，同时保留 60 秒的兜底过期。
即使某次忘记调用，最多 60 秒后也会自动生效。

### 5.8 批量导入词库

运营通常有一份几百词的清单要导入。`POST` 接口应支持：

```jsonc
{ "words": ["加微信", "代购", "刷单"], "level": "BLOCK" }
```

服务端用 `createMany({ skipDuplicates: true })` 批量插入，
返回 `{ inserted: 2, skipped: 1 }`（跳过的已存在）。

**单条插入几百次会把接口拖垮**，必须批量。

### 5.9 词库的误伤防范

`REPLACE` 级别的词如果太宽泛（比如「死」），会把正常评论改成
「我笑*了」。建议：

- 短词（1–2 字）默认用 `REPLACE` 而非 `BLOCK`
- 词库变更后**抽样验证**：拿几十条正常评论跑一遍，看误伤率

界面上可以在删除词时提示「该词近 7 天命中 N 次」，帮助判断是否误伤。

## 六、错误码（本模块占用 `21400-21499`）

| 码 | 含义 |
|---|---|
| `21401` | 评论不存在（含「已 `DELETED` 的评论不能再隐藏」——状态转移表里没有该转移） |
| `21402` | **仅**表示举报不存在。⚠️ **「已处理」不抛它**：按 §5.5 的幂等要求返回成功（`alreadyHandled: true`、本次 `handledReports: 0`、不重复写日志、不重复下架）。原表述「举报不存在或已处理」的第二种读法与 §5.5 冲突，以 §5.5 为准 |
| `21403` | 处理动作不合法（动作与目标类型不匹配、或该角色不可选该动作） |
| `21404` | 屏蔽词已存在。**⚠️ 批量导入不抛它**——按 §5.8 重复词进 `skipped` 并回 `{inserted, skipped}` |
| `21405` | 屏蔽词不能为空 |

## 七、验收标准

- [ ] 隐藏评论后，C 端评论列表不再返回它，`commentCount` 正确 -1（两级都减）
- [ ] 恢复评论后，`commentCount` 正确 +1
- [ ] 删除评论时，该评论的 `comment_like` 记录一并清理
- [ ] 一条评论被 5 人举报，处理其中一条后，**其余 4 条同态**；同一部剧（或同一集）被多人举报同理
      （同目标的一次处置完，重复处置同一目标幂等）
- [ ] 举报处理记录中 `handlerId` / `handleRemark` / `handledAt` 均非空
- [ ] 举报队列默认按等待时长升序
- [ ] 新增屏蔽词后 **60 秒内**（理想为立即）C 端发含该词的评论被拦截
- [ ] 批量导入 300 个词，接口耗时 < 2 秒，重复词被跳过
- [ ] 所有处置操作在 `admin_operation_log` 有记录
- [ ] `CREATOR` 角色访问本模块返回 `20102`

## 八、已定事项

| 项 | 决策 |
|---|---|
| 禁言用户 | **不做**。违规内容靠处置评论本身解决，不对账号做禁言 |
| 举报排序 | **按等待时长升序**（`created_at ASC`），不做用户信誉加权 |
| 联动方向 | **只做「举报 → 处置内容」单向**。管理员直接走 `PUT /comments/:id/status` 或 `DELETE /comments/:id` 处置评论时，**不会**自动结案该评论的 `PENDING` 举报（M2 可加反向联动） |
| `ADMIN` 对 `DRAMA` 举报 | 只能 `REJECT`；`OFFLINE_DRAMA` 需 `SUPER_ADMIN`（越权时 `RolesGuard` 先抛 `20102`，不是 `21403`） |
