# c06 · InteractionModule（toC 互动）

> 前缀 `/api/user/interaction` · 目录 `src/modules/user/interaction/`

## 一、职责边界

**做**：收藏（剧维度）、点赞（集维度）、评论（集维度，各集独立）、举报。

**不做**：
- ❌ 评论的**管理**（删除他人评论属于 `b07-interaction`）
- ❌ 举报的**处理**（属于 `b07-interaction`，本模块只负责提交）
- ❌ 剧集元信息（属于 `c03-content`）

## 二、维度约定（重要，别记混）

| 动作 | 维度 | 唯一约束 |
|---|---|---|
| **收藏** | **剧** | `UNIQUE(userId, dramaId)` |
| **点赞** | **集** | `UNIQUE(userId, episodeId)` |
| **评论** | **集**（各集独立） | 无（一人可发多条） |
| 点赞评论 | 评论 | `UNIQUE(userId, commentId)` |

「收藏某集」在产品上不存在——播放器里点收藏，收的也是**整部剧**。

## 三、接口清单

### 收藏

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/user/interaction/favorites` | 收藏 `{ dramaId }` |
| DELETE | `/api/user/interaction/favorites/:dramaId` | 取消收藏 |
| GET | `/api/user/interaction/favorites` | 我的收藏（分页） |
| GET | `/api/user/interaction/favorites/:dramaId` | 是否已收藏 |

### 点赞

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/user/interaction/likes` | 点赞 `{ episodeId }` |
| DELETE | `/api/user/interaction/likes/:episodeId` | 取消点赞 |

### 评论

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/user/interaction/comments` | 评论列表 `?episodeId=&cursor=` |
| POST | `/api/user/interaction/comments` | 发评论 `{ episodeId, content, parentId? }` |
| DELETE | `/api/user/interaction/comments/:id` | 删自己的评论 |
| POST | `/api/user/interaction/comments/:id/like` | 点赞评论 |
| DELETE | `/api/user/interaction/comments/:id/like` | 取消 |

### 举报

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/user/interaction/reports` | 举报 `{ targetType, targetId, reason, description? }` |

```jsonc
// POST /favorites  → { "code": 0, "data": { "favorited": true, "favoriteCount": 321 } }
// POST /likes      → { "code": 0, "data": { "liked": true, "likeCount": 8912 } }
// POST /comments   → { "code": 0, "data": { "id": 55, "content": "...", "createdAt": "..." } }
```

**写接口返回变更后的最新计数**，客户端直接用它更新 UI，不用再拉一次。

## 四、涉及数据表

| 表 | 操作 |
|---|---|
| `user_favorite` | 增删 + `drama.favoriteCount` 累加 |
| `user_like` | 增删 + `drama_episode.likeCount` 累加 |
| `comment` | 增删查 + `drama_episode.commentCount`、`drama.commentCount` 累加 |
| `comment_like` | 增删 + `comment.likeCount` 累加 |
| `report` | 增 |
| `sensitive_word` | 只读（过滤） |

## 五、关键实现要点

### 5.1 计数冗余字段必须原子维护，且与增删在同一事务

`drama.favoriteCount` 等是冗余字段（为了列表页不用 count 聚合）。
它们**极易漂移**——只要有一处漏改，就永久错位。

```ts
await prisma.$transaction(async (tx) => {
  const created = await tx.userFavorite.createMany({
    data: [{ userId, dramaId }],
    skipDuplicates: true,        // ← 幂等关键
  });
  if (created.count === 0) return;              // 已收藏过，不重复计数
  await tx.drama.update({
    where: { id: dramaId },
    data: { favoriteCount: { increment: 1 } },
  });
});
```

**必须用 `skipDuplicates` 或捕获 `P2002`**，不能「先查再插」——并发下会重复计数。

同理，取消收藏时 `increment: -1`，且要 `deleteMany` 返回 `count > 0` 时才减。

> **计数漂移的兜底**：`b08-system` 提供 `POST /api/admin/system/stats/rebuild-counts`
> 重算接口（超管可手动触发），并挂一个每日定时对账任务。
> 即使上面所有条件化都写对了，异常中断仍可能让计数漂移 —— **兜底不能省**。

### 5.2 评论计数要同时更新两级

发一条评论，`drama_episode.commentCount` 和 `drama.commentCount` **都要 +1**。
后者是前者之和（剧详情页展示总热度用）。

删除评论（用户删自己的、或管理员删）时两级都要 -1。

### 5.3 敏感词过滤

发评论和改昵称都要过滤。规则见 `sensitive_word.level`：

| level | 行为 |
|---|---|
| `REPLACE` | 把命中词替换为 `*`，正常发布 |
| `BLOCK` | **直接拒绝发布**，返回 `20901` |

实现：把所有词加载进内存（`AhoCorasick` 或简单 `includes`，词库不大时后者够用），
**不要每条评论查一次库**。词库变更时刷新缓存。

**发评论前还要读 `sys_config.comment_enabled`**：为 `false` 时直接拒绝（`20908`）。

这是违规潮时的风控开关。**必须在接口里真的读它**，否则运营以为关掉了、
实际没有（见 `b08-system` 5.1 的配置消费表）。

评论长度上限读 `sys_config.comment_max_length`。

### 5.4 评论列表按游标分页

评论会持续新增，页码分页会重复。用 `createdAt DESC, id DESC` 做游标。

只返回 `status = NORMAL` 的评论。`HIDDEN`（被举报隐藏）和
`DELETED`（软删除）都要过滤掉。

**软删除，不物理删除**——举报处理需要保留证据链。

### 5.5 只能删自己的评论

```ts
const comment = await prisma.comment.findFirst({
  where: { id, userId },        // ← userId 合并进条件
});
if (!comment) throw new BizException(20902);
```

不要查出来再 `if (comment.userId !== userId)`，前者更简洁且不会漏。

管理员删评论走 `b07-interaction`，是另一条路径（可删任何人的）。

### 5.6 举报防重复

`report` 表**已有**唯一约束（见 `prisma/schema.prisma`）：

```prisma
@@unique([reporterId, targetType, targetId])
```

**语义：同一用户对同一目标，只能举报一次。**

实现只需捕获 `P2002`：

```ts
try {
  await prisma.report.create({
    data: { reporterId, targetType, targetId, reason, description },
  });
} catch (e) {
  if (isPrismaError(e, 'P2002')) throw new BizException(20903);  // 你已举报过该内容
  throw e;
}
```

**不要写成「先查再插」** —— 并发双击会同时通过检查，第二个请求撞唯一索引变成 500。

> ⚠️ **这是有意的设计取舍**：唯一约束意味着「举报被驳回后**不能再次举报**同一目标」。
>
> - **好处**：彻底杜绝刷举报，且不需要额外机制
> - **代价**：管理员误判时，用户无法二次举报（只能走客服）
> - **若将来要支持「处理后允许再举报」**：需要去掉唯一约束，改用
>   「查是否存在未处理的举报」+ 唯一索引兜并发。**MVP 不做**

### 5.7 不能举报自己

```ts
if (targetType === 'COMMENT') {
  const c = await prisma.comment.findUnique({ where: { id: targetId } });
  if (c?.userId === userId) throw new BizException(20904);
}
```

### 5.8 收藏列表要返回完整剧信息

「我的收藏」是收藏入口，需要封面、标题、更新进度：

```ts
const favorites = await prisma.userFavorite.findMany({
  where: { userId },
  orderBy: { createdAt: 'desc' },
  include: { drama: { select: { id, title, cover, totalEpisodes, finishStatus, auditStatus, shelfStatus } } },
});
// 过滤掉已下架的剧（但不要删除收藏记录，可能只是临时下架）
```

**剧下架时不要删用户的收藏记录** —— 下架可能是临时的，
删除会让用户重新上架后丢失收藏列表。

### 5.9 点赞、评论都要校验可见性（双层）

**点赞、评论发布、评论列表**三个入口都要校验目标可见，且都是**剧集级 + 剧级**双层
（同 `c05-play` 5.4）：

```ts
const ep = await prisma.dramaEpisode.findFirst({
  where: {
    id: episodeId,
    shelfStatus: 'ONLINE', auditStatus: 'APPROVED', mediaStatus: 'READY',
    drama: { shelfStatus: 'ONLINE', auditStatus: 'APPROVED' },   // ← 剧级
  },
});
if (!ep) throw new BizException(20907);
```

**评论列表同样要校验** —— 否则剧下架后，凭缓存页面/旧链接仍能读写评论区，
`commentCount` 继续增长，且用户能看到已下架内容的评论。

**不要只校验剧集级** —— 剧下架时虽然会联动剧集（`b03-content` 5.10），
但这里是双保险。

### 5.10 删自己的评论必须复用**共享的状态转移逻辑**

用户删自己的评论，与 `b07-interaction` 的管理员删除走的是**同一个状态转移**。
两处各写一份 delta 计算，必然漂移（上一版就是这样双扣的）。

**把转移逻辑抽成共享服务**，放在 `src/common/comment/comment-transition.service.ts`：

```ts
@Injectable()
export class CommentTransitionService {
  /** 条件化推进状态，并按转移扣减两级 commentCount。返回是否真的发生了转移 */
  async transition(
    tx: Tx, commentId: number,
    from: CommentStatus, to: CommentStatus, delta: number,
  ): Promise<boolean>;
}
```

**本模块删自己评论时**：

```ts
await prisma.$transaction(async (tx) => {
  // 1) 先校验归属与当前状态
  const comment = await tx.comment.findFirst({
    where: { id, userId },                       // ← userId 合并进条件，防越权
    include: { episode: { select: { dramaId: true } } },
  });
  if (!comment) throw new BizException(20902);

  // 2) 依次尝试两条转移，各带自己的 delta（见 b07-interaction 5.2 的 delta 表）
  const { dramaId } = comment.episode;
  if (await svc.transition(tx, id, 'NORMAL', 'DELETED', -1)) return;
  if (await svc.transition(tx, id, 'HIDDEN', 'DELETED', 0)) return;
  // 两条都没命中 → 已经是 DELETED，幂等返回
});
```

⚠️ **`NORMAL → DELETED` 是 -1，`HIDDEN → DELETED` 是 0。**
前者评论当时还可见，后者在隐藏那一步已经扣过。
按操作给固定 `-1` 会让「先被管理员隐藏、后自己删除」的评论多扣一次。

详见 `b07-interaction` 5.2 的 delta 表与完整实现。

## 六、错误码（本模块占用 `20900-20999`）

| 码 | 含义 |
|---|---|
| `20901` | 内容包含违规词，请修改后重试 |
| `20902` | 评论不存在或无权删除 |
| `20903` | 你已举报过该内容，正在处理中 |
| `20904` | 不能举报自己 |
| `20905` | 评论内容不能为空 |
| `20906` | 评论长度超出限制 |
| `20907` | 剧集不存在或已下架 |
| `20908` | 评论功能暂未开放 |

## 七、验收标准

- [ ] 同一用户对同一剧连点收藏 3 次，`user_favorite` 只有 1 条，`favoriteCount` 只 +1
- [ ] 并发 10 个收藏请求（同一用户同一剧），最终 `favoriteCount` 只 +1
- [ ] 收藏后取消，`favoriteCount` 回到原值
- [ ] 收藏接口返回的 `favoriteCount` 与数据库一致
- [ ] 发含 `BLOCK` 级敏感词的评论返回 `20901`；含 `REPLACE` 级的返回成功且词被替换为 `*`
- [ ] 发一条评论后，`drama_episode.commentCount` 和 `drama.commentCount` **都** +1
- [ ] 用户 A 删用户 B 的评论返回 `20902`
- [ ] 同一用户对同一评论重复举报返回 `20903`
- [ ] 举报自己发的评论返回 `20904`
- [ ] 管理员隐藏某条评论后，评论列表不再返回它，但数据库里记录仍在（`status = HIDDEN`）
- [ ] 剧下架后，「我的收藏」不再展示该剧，但 `user_favorite` 记录仍在；重新上架后恢复展示

## 八、待确认

1. **评论是否需要「回复」功能？** MVP 只做**一级评论**，`parentId` 保留不用（前端不展示回复入口）
2. **是否需要评论数上限？**（如单集最多 500 条）MVP 不做
