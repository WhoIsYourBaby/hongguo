# c04 · FeedModule（toC 推荐流）

> 前缀 `/api/user/feed` · 目录 `src/modules/user/feed/`

## 一、职责边界

**做**：首页信息流的下发。

**不做**：
- ❌ **推荐算法**（MVP 明确不做，见 5.1）
- ❌ 播放地址（客户端拿到剧 id 后调 `c05-play`）
- ❌ 榜单（属于 `c03-content`）

## 二、接口清单

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/user/feed` | 可选登录 | 推荐流 |

```jsonc
// GET /api/user/feed?cursor=<opaque>&limit=10
// → { "code": 0, "data": {
//     "list": [{
//       "id": 1, "title": "逆袭人生", "cover": "https://...",
//       "categoryName": "逆袭", "totalEpisodes": 100, "freeEpisodeCount": 2,
//       "finishStatus": "FINISHED",
//       "description": "阿斌学习不好，很早就辍学了",  // 首页「简介摘要（可展开）」用，见 5.9
//       "resumeEpisodeId": 5,        // 看过则给续播位置，没看过为 null
//       "resumeProgressMs": 42000,
//       "firstEpisodeId": 88,        // 首集 id（无续播记录时从这里起播），见 5.9
//       "reason": "热门"              // 曝光埋点用，见 5.8
//     }],
//     "nextCursor": "eyJpZCI6NDB9",
//     "hasMore": true } }
```

> `firstEpisodeId` 与 `description` 都是 2026-10-05 为消除首页 N+1 补的字段
> （**方案 A**，决策依据与查询位置见 5.9）：前者让 App 不必问「首集是谁」，
> 后者让 App 不必为简介再打一次 c03 详情 —— 两者都**不增加任何查询**。

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `drama` | 只读 |
| `drama_episode` | 只读（**仅候选池构建时**取首集 id，见 5.9） |
| `play_history` | 只读（已看去重 + 续播位置） |
| `category` | 只读 |

## 四、依赖

- `c01-auth`（`@OptionalAuth()`）
- `c03-content` 的可见性条件（`APPROVED` + `ONLINE`）

---

## 五、关键实现要点

### 5.1 MVP 不做推荐算法

冷启动阶段内容库只有几十到几百部，**算法没有数据可学**，做了也是负收益。
用「人工编排 + 规则打分」足够，等有真实用户行为数据（M3）再上模型。

规则打分公式：

```
score = w1 × 播放量归一化
      + w2 × 收藏率(收藏/播放)
      + w3 × 新鲜度衰减
      - w4 × 已看过惩罚
      + w5 × 人工加权(sort 字段)
```

建议权重起点（后续按数据调）：`w1=0.3, w2=0.2, w3=0.2, w4=0.25, w5=0.05`

新鲜度衰减：`exp(-(now - publishedAt) / 30天)` —— 30 天半衰期。

### 5.2 「一屏一剧」还是「一屏一集」—— 返回**剧**

推荐流返回的是**剧**，不是集。客户端拿到一部剧后，在播放器内**自动连播**该剧的剧集；
播到付费集弹付费面板；用户继续下滑 = 换下一部剧。

**理由**：短剧的核心体验是「一口气看完一部」，把剧拆成散集会破坏叙事钩子。
红果、抖音短剧都是这个形态。

**代价**：客户端需要自己管理「剧内连播」。`resumeEpisodeId` 就是为此提供的——
服务端告诉客户端「这部剧你看到第 5 集了」，客户端直接从那集开始，不用自己算。

### 5.3 播放地址不在 feed 里下发

feed 返回剧的元信息，**不含 `videoUrl`**（同 `c03-content` 5.1 的理由）。

客户端拿到列表后，对**当前可视 + 后 2 个** item 并发调 `c05-play` 预取播放地址。
这是抖音等产品的标准做法——首屏只预取 3 个，不是 20 个。

**代价**：多一轮请求。**缓解**：feed 响应要快（走缓存），让预取窗口足够早。

### 5.4 游标分页在**内存候选池**上做，不是数据库查询

信息流在翻页期间内容会变动（新剧上线、排序变化），页码分页会导致
**重复项和漏项**。所以用游标。

#### ⚠️ 不要写成数据库游标查询

```ts
// ❌ 错误：score 是运行时算出来的，schema 里没有这一列
where: {
  OR: [
    { score: { lt: cursor.s } },              // ← Prisma 类型检查就过不了
    { score: cursor.s, id: { lt: cursor.id } },
  ],
}
```

打分是**内存里算的**（见 5.1），`Drama` 表只有 `sort`，没有 `score` 列。
把它当查询条件用，编译不过；就算用原生 SQL 硬写，也和 5.6 的候选池方案冲突。

#### ✅ 正确做法：在候选池的有序数组上截取

```ts
// 游标只需存上一页最后一项的 id（列表已按 score 排好序）
type FeedCursor = { id: number };

// 候选池是内存里按 score 降序排好的数组
const pool: ScoredDrama[] = await this.getCandidatePool();   // 见 5.6

let startIndex = 0;
if (cursor) {
  const idx = pool.findIndex((d) => d.id === cursor.id);
  // 找不到（候选池已刷新、该剧下架）= 从头开始，宁可重复也不要漏
  startIndex = idx >= 0 ? idx + 1 : 0;
}

// ① 尽力从池里取
const fromPool = pool.slice(startIndex, startIndex + limit);

// ② ⚠️ 游标只由「池内是否还有剩余」决定，与 filler 无关
const poolExhausted = startIndex + fromPool.length >= pool.length;
const nextCursor = fromPool.length === limit && !poolExhausted
  ? { id: fromPool[fromPool.length - 1].id }
  : null;

// ③ filler 只用于「首屏太稀疏」的美化，且不参与游标
const list = nextCursor || cursor
  ? fromPool                                    // 有下一页 / 非首屏 → 不掺 filler
  : await this.padFirstPage(fromPool, limit);   // 仅首屏补足，见 5.7

return { list, nextCursor, hasMore: nextCursor !== null };
```

游标要**不透明**（base64 编码），不要让客户端能构造任意游标。

> **为什么可以接受「找不到游标就从头开始」**：候选池每 5 分钟刷新一次，
> 刷新后顺序会变。这时用 id 定位比用 score 定位更稳（id 是唯一的，
> score 会因播放量变化而漂移）。极端情况下用户会看到少量重复项 ——
> 相比「漏掉一整页」，重复是更好的失败模式。

#### ⚠️ 为什么 filler 绝不能参与游标

早期设计让 filler 补足到 `limit` 条后，用**最后一条的 id** 生成游标。
在内容库很小时（比如只有 3 部剧）会死循环：

```
第 1 页：3 条池内 + 7 条 filler = 10 条 → nextCursor 取的是 filler 的 id（不在池内）
第 2 页：findIndex 在池里找不到那个 id → startIndex 归零 → 又从头开始
第 3 页：同上 …… 用户永远在这 3 部剧里循环
```

**规则**：**池耗尽就返回 `nextCursor: null`**，客户端显示「没有更多了」。

内容少的时候如实说「没有更多」，比伪装成无限流、实则重复轰炸要好得多。
配合 5.7 的首屏填充，用户不会看到空白页。

**`hasMore` 由游标唯一决定**，不要另算一套。

### 5.5 已看去重

已看过的剧**降权而不是排除**——用户看到一半退出，应该还能刷到。

```ts
// 查询时带上用户在此剧的观看进度，用于打分
const watched = await prisma.playHistory.findMany({
  where: { userId },
  select: { dramaId: true, progressMs: true, durationMs: true },
});
// 看完的(progress/duration > 0.9) → 强降权
// 看了一部分的 → 轻降权 + 给 resumeEpisodeId
```

未登录用户没有历史，直接走无个性化排序。

### 5.6 候选池 + 缓存

不要每次请求都全表扫描打分。做法：

```
定时任务(5min) → 构建候选池 Top 500（已算好分数）→ 写入 Redis/内存
用户请求 → 从候选池取 → 内存中做已看去重 + 分页 → 返回
```

**MVP 可以先用进程内内存缓存**（`Map` + 定时刷新），避免引入 Redis 的部署成本。
单实例部署时完全够用。多实例后换 Redis。

**必须在应用启动时同步构建一次候选池**，否则冷启动的头几个请求会全表扫描。

### 5.7 首屏填充（仅美化，**不改变分页语义**）

内容库还小的时候（比如只有 3 部剧），首屏只有 3 条会显得很空。
补几条让第一屏不至于太稀疏 —— 但**仅限首屏**，且**不参与游标**。

```ts
private padFirstPage(fromPool: ScoredDrama[], limit: number): ScoredDrama[] {
  // ⚠️ 池里只有 **1 部剧**时不填充 —— 见下方「为什么 1 部剧不填充」
  if (fromPool.length >= limit || fromPool.length <= 1) return fromPool;

  // 从池内循环补足。会重复，但池子本身就小，且只发生在首屏
  const padded = [...fromPool];
  for (let i = 0; padded.length < limit; i++) {
    padded.push({ ...fromPool[i % fromPool.length], reason: '随机推荐' });
  }
  return padded;
}
```

**为什么 1 部剧不填充**（2026-10-05 定稿）：填充的目的是「几部剧混排时首屏不至于稀疏」——
它的前提是**池里至少有 2 部不同的剧**可轮换。只有 1 部剧时循环填充会把同一部剧重复 `limit` 次，
正是本节下面明确批评的「反复推同样的内容，比直接说『没有更多』更伤体验」。
所以 1 部剧时**如实返回 1 条** + `nextCursor: null` + `hasMore: false`。

> 该口径同时与 [`hg_app/docs/04-backend-gap-tickets.md`](../../hg_app/docs/04-backend-gap-tickets.md)
> 的 S1 c04 验收一致（「内容只有 1 部剧时第一页返回 1 条、`nextCursor` 为 null」）——
> 两处原先冲突（本节代码块原为 `=== 0`），已在本版统一。

**边界**：

- `fromPool` 为空（内容库一部剧都没有）→ **返回空列表，不要造数据**
- `fromPool` 只有 1 部剧 → **不填充**，如实返回 1 条（理由见上）
- `fromPool` ≥ 2 部剧且少于 `limit` → 循环填充到 `limit`（验收用例：3 部剧 + `limit=10` 首屏有填充）
- 填充项**绝不写进游标** —— 用户滑到第二页就结束（`nextCursor: null`）

#### 明确不做：内容看完后「循环推荐」

用户把库里所有剧都看过时，**如实返回 `hasMore: false`**，
客户端显示「没有更多了」。

**伪装成无限流、实则反复推同样的内容，比直接说「没有更多」更伤体验** ——
用户会以为 App 卡了或者内容重复投放。冷启动期内容少是事实，诚实比粉饰好。

### 5.8 曝光埋点

`reason` 字段返回给客户端，客户端上报曝光时一并带上，用于后续分析
「人工编排」和「热门兜底」各自的转化率。这是将来做算法时的训练数据来源。

### 5.9 `firstEpisodeId`：为什么要把首集 id 下发（2026-10-05 定案）

**问题**（B2 推荐流实施时暴露）：App 要「进入即起播」，就必须有一个**集 id** 去调
`c05` 的播放凭证。而本模块原来的条目里只有 `resumeEpisodeId` —— 它**仅在有观看记录时非 null**。
于是没有观看记录时，App 只能再打一次 `c03` 的
`GET /api/user/content/dramas/:id` 取 `episodes[0].id`。

后果是**首页 N+1**：推荐流对「当前 + 后 2 条」预取凭证（见 `hg_app/docs/specs/feed_home.yaml`
的 `prefetching`），每条都要先打一次详情 → **每屏多 3 次请求**，而且把
「首集是谁」这个**后端知识泄漏到了客户端**。

**定案**：条目增加字段 **`firstEpisodeId: number | null`**（与 `resumeEpisodeId` 并列）。

| 项 | 口径 |
|---|---|
| 可见性 | `drama_episode.shelf_status = ONLINE`、按 `ep_no` **升序**取第一条 |
| 与 `c03` 详情的关系 | **逐字一致** —— `content.service.ts` 的 `getDrama` 用的就是同一条件，所以 `firstEpisodeId === episodes[0].id`（e2e 有跨模块断言守着） |
| 为 `null` 时 | 该剧**当前没有 ONLINE 的集**（增量集都还没上架）→ 客户端取不到可播凭证，按 `20802` 处理；**`null` 不代表剧不可见** |
| 覆盖 `resumeEpisodeId` 的场景 | 「无记录则第 1 集」直接用本字段；**有记录时仍以 `resumeEpisodeId` 为准**（续播位置优先） |

**⚠️ 计算发生在哪：候选池构建时，不是在响应时。**

```ts
// buildPool() 里的一次嵌套 select —— 整批剧共用一条 IN (...) 关系查询
episodes: {
  where: { shelfStatus: ShelfStatus.ONLINE },
  orderBy: { epNo: 'asc' },
  take: 1,
  select: { id: true },
}
```

候选池是「**启动预构建 + 5 分钟刷新**」（见 5.6），所以：

- **每屏请求的额外查询数 = 0** —— 响应阶段只是把池里早已算好的字段映射出去
- 每次池构建多 1 条关系查询（整批剧一次），与「每屏 3 次详情」不是一个量级
- **绝不要在 `toItemVo` / 分页逻辑里逐条 join** —— 那等于把 N+1 从客户端搬到服务端

**为什么不直接下发整个 `episodes` 数组**：feed 是「推荐流」不是「选集页」，
数组会让响应体积随集数膨胀（一部 100 集的剧要下 100 个对象），而客户端此刻只需要
**一个** id。选集数据走 `c03` 详情（`GET /dramas/:id`）。

> 该字段不参与打分（`w1..w5`），只做透传 —— 打分与排序口径不受影响。

#### 5.9.1 同批补上的 `description`（2026-10-05，同日追加）

`firstEpisodeId` 让 App 不再为「首集是谁」打 c03 详情，但**首页信息区按规格
（`hg_app/docs/specs/feed_home.yaml:83-84`）还必须显示「简介摘要（可展开）」+「展开简介」**。
简介原先只能从 c03 详情拿 —— 那就等于**为了补一块 UI 又把 N+1 打回来**。

**定案**：条目再带一个 **`description: string | null`**。

| 项 | 口径 |
|---|---|
| 来源 | `drama.description`（**同一行上的标量列**），在候选池那次 `findMany` 的 `select` 里多取一列 |
| 查询成本 | **零增加** —— 同一个 SELECT 多一列，不是一次 join、更不是每屏一次查询 |
| 与 c03 的关系 | 与 `GET /dramas/:id` 的 `description` **同源同列**，取值必然一致（e2e 有跨模块断言） |
| 空值 | 库内为 `NULL` 或空串 → `null`（`s08` 口径：空值一律 null，不吐空串）；客户端据此决定要不要渲染简介块与「展开简介」 |
| 库内为空时 | 客户端**不显示**简介块与「展开简介」（没有内容就不摆按钮），其余信息照常 |

**⚠️ 刻意不加 `tags`**：规格 `feed_home.yaml:83` 逐字列出的内容是
「剧名、简介摘要（可展开）、当前集号 / 总集数、连载状态、续播提示、进入剧详情的入口（可选）」，
**没有标签**。多带一个字段就多一份契约面与一致性负担，等规格明确要求再说。

## 六、错误码（本模块占用 `20700-20799`）

| 码 | 含义 |
|---|---|
| `20701` | 游标格式非法 |

## 七、验收标准

- [ ] 未登录用户可正常刷 feed
- [ ] 响应中**不含 `videoUrl`**
- [ ] 内容库充足时，同一用户连续翻 5 页**无重复剧 id**
- [ ] 已看完的剧排在明显靠后的位置（或不出现在第一页）
- [ ] 看到一半的剧，返回正确的 `resumeEpisodeId` / `resumeProgressMs`
- [ ] 内容库只有 3 部剧时，请求 `limit=10`：首屏有填充不为空，且 `nextCursor` 为 `null`（**不循环推荐**）
- [ ] 每条都带 `firstEpisodeId`，且**等于** `GET /api/user/content/dramas/:id` 的 `episodes[0].id`（§5.9）
- [ ] 每条都带 `description`，且**等于** c03 详情的同名字段（非空样本：剧 4485；§5.9.1）
- [ ] 同一候选池内的连续请求**不产生**额外查询（首集 id / 简介都来自池，不在响应阶段 join）
- [ ] 服务启动后**第一个请求**的响应时间 < 200ms（验证候选池已预构建）
- [ ] 候选池缓存 5 分钟后自动刷新

## 八、已定事项

| 项 | 决策 |
|---|---|
| 「不感兴趣」按钮 | **不做**。不需要 `user_feed_dislike` 表 |
| 分类「频道」 | **M1 不做**。按分类浏览走 `c03-content` 的列表接口 |

## 九、已定：feed 条目的**计数与互动态**由本模块提供（**每请求现查**）

`specs/feed_home.yaml` 的 rail 要求 `:88`「点赞（集）**与计数**」「评论入口**与计数**」，
`:178-180` 又要求「集维度点赞、剧维度收藏；**用响应计数更新 UI**」。
而 c06 的写接口**只在动作之后**才回状态与计数 —— 所以 feed 条目必须自带初值。

### `FeedItemVo` 补 5 个字段

```ts
favoriteCount: number;          // 整剧收藏数（社会证明，恒为整数、无 null）
likeCount: number;              // **首个集**的点赞数
commentCount: number;           // **首个集**的评论数
isFavorite: boolean | null;     // 当前用户收没收藏**整剧**；未登录为 null（不是 false）
isLiked: boolean | null;        // 当前用户赞没赞**首个集**；未登录为 null（不是 false）
```

⚠️ **计数与「看人而变」的态是两个字段、不要合并**（同 `c03` 的 `favoriteCount` vs `isFavorite`）：
前三个所有人可见、恒为整数；后两个有 `null` 语义。

### ⚠️ **五个字段全部「每请求现查」，一律不吃候选池的快照**

这是一个**踩过坑之后才定下来的**约定（2026-10-07）：

候选池有 `FEED_POOL_TTL_MS = 5 分钟`（`feed-score.ts`），而 `isFavorite` / `isLiked`
按页现查。若**计数从池里取**，两者混用会产生**自相矛盾的显示** ——

> 用户点赞后，`isLiked` 立刻是 `true`，而 `likeCount` 还是池里的旧值 `0`：
> 界面显示「**已点赞 · 0 赞**」，**要等池过期（最长 5 分钟）才对上**。

App 侧同学用「动作后**干等 330 秒**让池自然过期再抓一次」的决定性实验证明了这一点：
池过期后计数与 DB 完全一致。**一个实时、一个滞后，比两个都滞后更糟**——
用户会认为计数坏了。

所以：**池只用于排序**（`favoriteCount` 仍是打分的「收藏率」输入，保留在池里），
**显示值一律每请求查**。

### 代价：每个请求 **2 条按主键的批量查询**（匿名也要）

- 剧：`drama.findMany({ where: { id: { in: 本页剧 id } }, select: { id, favoriteCount } })`
- 首集：`dramaEpisode.findMany({ where: { id: { in: 本页首集 id } }, select: { id, likeCount, commentCount } })`
- 登录时另有 2 条查互动状态（`user_favorite` / `user_like`）

四条都**按 `in` 批量、走主键索引、去重**（池里有 filler 会复用剧，不去重会发出
`IN (1,1,1,1,1,2,…)`），**不是 N+1**。

⚠️ **明确不接受**「客户端逐条再打 c03 详情」——那是 N 个请求。
⚠️ **也不要**用「首帧先渲染成未点赞、等用户点一下再自愈」：那正是 `c03` 那次踩过的坑。
