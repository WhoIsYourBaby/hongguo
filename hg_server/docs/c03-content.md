# c03 · ContentModule（toC 内容查询）

> 前缀 `/api/user/content` · 目录 `src/modules/user/content/`

## 一、职责边界

**做**：分类、剧列表、剧详情、剧集列表、榜单。

**不做**：
- ❌ **不返回播放地址**（属于 `c05-play`，见 5.1，这是本模块最重要的约束）
- ❌ 推荐流（属于 `c04-feed`）
- ❌ 搜索（属于 `c08-search`）
- ❌ 收藏/点赞/评论的**写**操作（属于 `c06-interaction`）

## 二、接口清单

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/user/content/categories` | 公开 | 分类列表（**无请求参数**，直接返回数组） |
| GET | `/api/user/content/tags` | 公开 | 标签列表（**无请求参数**，直接返回数组） |
| GET | `/api/user/content/dramas` | 可选登录 | 剧列表（分类/标签筛选 + `?sort=default\|hot\|newest`，页码分页） |
| GET | `/api/user/content/dramas/:id` | 可选登录 | 剧详情（含剧集列表 + 解锁状态） |
| GET | `/api/user/content/rankings` | 公开 | 榜单 `?type=hot\|rising\|newest\|finished&limit=20` |

> 大部分接口用 **`@OptionalAuth()`（可选登录）**：未登录也能浏览，
> 用于提高转化——先让用户看到内容，撞到付费墙再引导登录。
> 未登录时 `favoriteCount` 等个性化字段返回 `null` 或 `false`。

### 请求 / 响应

```jsonc
// GET /dramas?categoryId=1&tagId=3&sort=hot&page=1&pageSize=20
// → { "code": 0, "data": {
//     "list": [{
//       "id": 1, "title": "逆袭人生", "cover": "https://...",
//       "description": "……", "categoryName": "逆袭",
//       "totalEpisodes": 100, "freeEpisodeCount": 2,
//       "playCount": 15230, "favoriteCount": 320, "likeCount": 8900,
//       "finishStatus": "FINISHED" }],
//     "total": 137, "page": 1, "pageSize": 20 } }

// GET /dramas/1
// → { "code": 0, "data": {
//     "id": 1, "title": "逆袭人生", "cover": "https://...", "description": "……",
//     "categoryId": 1, "categoryName": "逆袭", "tags": [{"id":3,"name":"爽剧"}],
//     "totalEpisodes": 100, "freeEpisodeCount": 2, "episodePriceCoin": 8,
//     "vipDiscount": 0,                         // 会员折扣（折，0–10）：0 = 会员免费，10 = 全额付费
//     "vipFreeEpisodeCount": 0,                 // VIP 免费截止集数：有效 VIP 且 epNo <= 本值可看；0 = 关闭（存量剧默认）
//     "vipPriceCoin": 0,                        // 会员折后单价＝floor(episodePriceCoin × vipDiscount / 10)，服务端已取整
//     "finishStatus": "FINISHED", "playCount": 15230,
//     "favoriteCount": 320,                     // 整剧收藏总数，与列表卡片同义
//     "isFavorite": true,                       // 未登录时 null
//     "creatorName": "某某工作室",
//     "resumeEpisodeId": 5, "resumeProgressMs": 42000,   // 续播位置，无记录时 null
//     "episodes": [{
//       "id": 1, "epNo": 1, "title": "第1集", "durationMs": 95000,
//       "isFree": true, "likeCount": 120, "commentCount": 8,
//       "isLiked": true,                        // ← 当前用户赞没赞，未登录为 null（见下方说明块）
//       "canPlay": true                         // ← 服务端判定，见 5.1
//     }, {
//       "id": 3, "epNo": 3, "durationMs": 88000,
//       "isFree": false, "likeCount": 45, "commentCount": 2,
//       "isLiked": false,
//       "canPlay": false                        // ← 前端据此显示锁图标
//     }] } }
```

> **`episodes[].likeCount` vs `episodes[].isLiked`（两个字段都要，不要合并）**：
>
> 与下面 `favoriteCount` / `isFavorite` 是**同一组关系**，理由也一样：
>
> - `likeCount` 是**所有人可见的社会证明**（`drama_episode.like_count`），恒为整数、无 `null`
> - `isLiked` 是**当前用户的私有状态**，**未登录为 `null`**（不是 `false`）
>
> ⚠️ **为什么 `isLiked` 必须在详情里给**：点赞是**集维度**（`user_like`），而
> `c06` 的写接口**只在动作之后**才回 `liked` —— 于是播放页刷新后**拿不到初值**：
> 用户明明赞过，图标却显示未选中，想取消要点两下（点一下才拿到 `liked:true` 变实心）。
> 详情里的剧集列表是**唯一**能在「动作发生之前」给出初值的地方。
>
> ⚠️ **实现口径**：一次 `user_like.findMany` 查全该用户在本剧的点赞、装 `Set` 逐集判定
> （**不在循环里查库**，与 `canPlay` 用 `episode_unlock` 装 Set 是同一个做法）。
> ⚠️ `user_like` **没有** `dramaId` 列，所以走 `episode: { dramaId }` 关系过滤
> （不像 `episode_unlock` 能直接按 `dramaId` 查）。
> ⚠️ **未登录不查这张表**（少一次无意义的库往返）。

> **`favoriteCount` vs `isFavorite`（两个字段都要，不要合并）**：
>
> | 字段 | 是什么 | 取值来源 |
> |---|---|---|
> | `favoriteCount` | **整剧的收藏总数**（社会证明，所有人看得见） | `drama.favorite_count`，**与列表卡片 `DramaCard.favoriteCount` 同源同值** |
> | `isFavorite` | **当前用户**有没有收藏这部剧 | `user_favorite`，**未登录为 `null`** |
>
> 详情页在**收藏动作发生之前**也要显示收藏数（`content_drama_detail.yaml`
> 验收：「收藏成功后展示的收藏数与接口返回的 `favoriteCount` 一致」）——
> 那个初始值只能来自本接口：`c06` 的 `POST /api/user/interaction/favorites`
> 只在**动作之后**才返回 `favoriteCount`。没有它，前端只能画图标、画不出数字。
>
> `favoriteCount` **恒为整数、无 `null`**（`isFavorite` 才有 `null` 语义，
> 两者别搞混：把 `null` 当 0 渲染会把「没登录」显示成「0 人收藏」）。


### 2.1 分类 / 标签 / 榜单的请求与响应（S0-3 字段级契约）

> 字段的唯一事实来源是 `prisma/schema.prisma`；下列每个字段都能追到具体 model/field，
> **没有依据的字段一个都不要加**（尤其：`tag` 表**没有 `icon` 列**）。

```jsonc
// GET /categories          ← 无请求参数；不分页，直接返回数组
// → { "code": 0, "data": [
//     { "id": 1, "name": "逆袭", "icon": "https://...", "sort": 0 },
//     { "id": 2, "name": "都市", "icon": null,          "sort": 1 } ] }
// 字段 ← category.id / name / icon / sort
//   ⚠️ **`icon` 是「运营手填的完整 URL」，服务端原样返回、不做签名** ——
//      它与 `cover` 本质不同，不要照搬 cover 的签名逻辑：
//      · `cover` = 剧封面上传到 COS 的**桶内 key**（如 `cover/162/xxx.jpg`）→ 必须签名成绝对 URL
//      · `icon`  = 后台分类页那个**纯文本输入框**填的完整 URL（`hg_admin/src/views/content/categories/index.vue:277`）
//                  —— `UPLOAD_SCENES` 里**没有** category_icon 场景（只有 `drama_cover`/`feedback_image`/`actor`），
//                  所以它从来不经过 STS 直传，库里存的就该是 URL
//      · 当前 10 个分类的 `icon` **全为 `null`**，所以现状两种解释都不裂图；本条是**把语义定死在 URL** 上
//   ⚠️ 不返回 `status`：本接口**只查 `status = 'ENABLED'`**，返回它没有信息量
// 排序：`sort ASC, id ASC`（与后台 `GET /api/admin/content/categories` 同口径）
// 分类为空时返回 `[]`

// GET /tags                ← 无请求参数；不分页，直接返回数组
// → { "code": 0, "data": [
//     { "id": 3, "name": "爽剧", "sort": 0 } ] }
// 字段 ← tag.id / name / sort
//   ⚠️ **`tag` 表没有 `icon` 列**（只有 `category` 有），不要返回 `icon`，也不要返回 `null` 占位
// 同样只返回 `status = 'ENABLED'`，排序 `sort ASC, id ASC`；为空时返回 `[]`

// GET /rankings?type=hot&limit=20
// type  必填，取值见下表；缺失或非法 → 参数校验失败 `10001`（HTTP 400）
// limit 可选，默认 20、上限 100，超出夹取（同全局分页上限，见 00-OVERVIEW 五）
// → { "code": 0, "data": [
//     { "id": 1, "title": "逆袭人生", "cover": "https://...",
//       "description": "……", "categoryName": "逆袭",
//       "totalEpisodes": 100, "freeEpisodeCount": 2,
//       "playCount": 15230, "favoriteCount": 320, "likeCount": 8900,
//       "finishStatus": "FINISHED" },
//     { "id": 7, "title": "……", "cover": "https://...", /* 同上字段，逐个相同 */ } ] }
// 数组元素 = **与 `/dramas` 的 `list[]` 逐个字段相同**的剧卡片（App 复用同一个模型）
// 字段 ← drama.id / title / cover / description / totalEpisodes / freeEpisodeCount /
//        playCount / favoriteCount / likeCount / finishStatus + category.name → categoryName
//   ⚠️ 不返回 `rank`：名次由客户端按数组下标派生（服务端不承诺该字段）
//   ⚠️ 仍然**绝不返回 `videoUrl` / 剧集数据**（见 5.1）
// 该接口**不分页**：响应体是裸数组，没有 `total`/`page`/`pageSize`，也没有 `nextCursor`/`hasMore`
// 该接口**没有分类维度参数**（MVP 只做全站榜，见 §八 待确认 1）
// 榜单为空时返回 `[]`；有 5 分钟缓存，短时间内重复请求结果可以不变（不是 bug）
```

| `type` | 榜单 | 排序（口径见 5.5） |
|---|---|---|
| `hot` | 热播榜 | `playCount` DESC |
| `rising` | 飙升榜 | `velocity = playCount / max(1, daysSince(publishedAt))` DESC（**历史日均近似**） |
| `newest` | 新剧榜 | `publishedAt` DESC |
| `finished` | 完结榜 | `finishStatus = 'FINISHED'` + `playCount` DESC |

> 4 个 `type` 取值（`hot` / `rising` / `newest` / `finished`）**不是 schema 里的枚举**——
> schema 没有「榜单类型」表/枚举，这里按 `c03` 自身的既有惯例（`/dramas` 示例里的 `sort=hot`）
> 用小写 ASCII 定稿。`newest` 不用 `new`，避免 `new` 在 TS/Dart 里是关键字。

### 2.2 `/dramas` 的筛选与 `sort` 取值（S0-3b）

```jsonc
// GET /dramas?categoryId=1&tagId=3&sort=hot&page=1&pageSize=20
//   categoryId 可选，`category.id`；**不传 = 「全部」**（取消筛选就是不带这个参数，不要传空串）
//   tagId      可选，`tag.id`；同上
//   sort       可选，取值见下表；**不传 = `default`**；非法取值 → `10001`（HTTP 400）
//   page / pageSize 页码型分页（见 §2 顶部示例），`page` 默认 1、`pageSize` 默认 20 上限 100，越界夹取
// 四个参数**全部可自由组合**（正交）：筛选条件（categoryId/tagId）先过滤，再按 sort 排序，最后分页
// 响应 = 既有示例：{ "list": [剧卡片], "total", "page", "pageSize" }（**无 totalPages**）
```

| `sort` | 语义 | 排序口径（**复用 §5.5 的榜单口径，不另立一套**） | schema 依据 |
|---|---|---|---|
| `default` | 综合（**默认值**，不传即此值） | `drama.sort` DESC → `drama.publishedAt` DESC → `drama.id` DESC | `drama.sort` / `drama.publishedAt` / `drama.id` |
| `hot` | 最热 | `playCount` DESC → `id` DESC（= §5.5 热播榜） | `drama.playCount` / `drama.id` |
| `newest` | 最新 | `publishedAt` DESC → `id` DESC（= §5.5 新剧榜） | `drama.publishedAt` / `drama.id` |

**口径说明（定稿理由，逐条可追溯）**：

- **只定 3 个取值 —— 规格没规定的就不加**。`content_drama_list.yaml` 的排序口径见
  `data_model.sort`（`:47-52`），取值枚举的待确认项见 `open_questions`（`:172`），
  没有规定具体维度。**2026-10 起 App 剧场页只传 `categoryId`**，不传 `tagId`、不传 `sort`
  —— `sort` 的接口能力与下表三档取值**保留不变**，只是没有 UI 入口。`rising`（飙升）与
  `finished`（完结）是**榜单专有维度**，已有独立入口
  `GET /rankings`，不在剧场列表里重复；若产品后续要加，直接复用 §5.5 口径的 `rising` / `finished`
  两个取值即可，**向后兼容、不动现有形态**。
- **`sort` 参数名与 `drama.sort` 列同名但语义不同**：查询参数 `sort` 是「排序方式」（枚举字符串），
  `drama.sort` 是运营权重（Int，越大越靠前）。`default` 口径里第一个排序键就是 `drama.sort DESC`。
- **与后台默认排序故意不同**：后台 `GET /api/admin/content/dramas` 用 `sort DESC, createdAt DESC`
  （后台关心「最近建的行」）；用户端用 `publishedAt DESC` 做次级键 ——
  `createdAt` 是建草稿的时间，一部 3 个月前建、今天才上线的剧用 `createdAt` 会被埋掉。
  两边受众不同，**不视为冲突**；S1-1 实现时不要直接照抄后台的 `orderBy`。
- **每个取值都追加 `id DESC` 兜底**：前几个排序键会大量相等（`playCount` 相同的剧很多），
  没有确定性兜底键时 MySQL 的行序不稳定，**翻页会重复/漏项**。`id` 唯一且单调，是 schema 里现成的。
- 全部排序键都在 `drama` 表内，**不依赖 join**（`categoryName` 只用于返回，不参与排序）。

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `drama` | 只读 |
| `drama_episode` | 只读 |
| `category` / `tag` / `drama_tag` | 只读 |
| `admin_user` | 只读（取创作者昵称） |
| `user_favorite` | 只读（`isFavorite`） |
| `episode_unlock` | 只读（判定 `canPlay`） |
| `play_history` | 只读（续播位置） |

## 四、依赖

- `c01-auth`（`@OptionalAuth()` 装饰器）
- **共享判定函数**（见 5.1）

---

## 五、关键实现要点

### 5.1 ⚠️ 本模块**绝不返回 `videoUrl`**

列表和详情接口返回的剧集数据**只有元信息**，绝不能带播放地址。原因有两层：

1. **防盗链**：裸的 m3u8 地址会被扒走直接盗刷 CDN 流量
2. **性能**：列表接口 20 条 × 100 集 = 2000 条记录，塞进 URL 字段会让响应体积暴涨

播放地址**只能**从 `c05-play` 获取，那里会做三件事：付费闸门判定、签名、设短时效。

> **代码复审时的自查点**：全文搜索 `videoUrl`，确认它只出现在 `c05-play`（签名下发）
> 和 `s01-upload`（上传校验回写）两处。

### 5.2 `canPlay` 用共享纯函数判定，不要各自实现

详情页要给每集显示锁图标，`c05-play` 要拦播放。两处**必须用同一份逻辑**，
否则会出现「详情页显示已解锁，点进去播不了」。

判定逻辑做成**纯函数**放在 `common/access/can-play.ts`：

```ts
/** 剧级定价上下文（整剧统一，不是逐集） */
export interface DramaPricing {
  episodePriceCoin: number;      // drama.episode_price_coin
  vipDiscount: number;           // drama.vip_discount（折，0–10）
  vipFreeEpisodeCount: number;   // drama.vip_free_episode_count（0 = 关闭 VIP 免费窗口）
}

export function canPlay(
  user: { vipExpireAt: Date | null } | null,
  // ⚠️ `epNo` 必填（VIP 免费窗口判定离不开集号），不设默认值
  episode: { isFree: boolean; id: number; epNo: number },
  unlockedEpisodeIds: Set<number>,
  pricing: DramaPricing,      // ⚠️ 第 4 参**必填**（不设默认值，漏传的调用点编译不过）
  now = new Date(),
): boolean {
  if (episode.isFree) return true;
  if (unlockedEpisodeIds.has(episode.id)) return true;   // 解锁永久有效，与 VIP 无关
  // ③ VIP 免费窗口：0 = 关闭；只读不写 episode_unlock（会员到期立即失效）
  if (isVip(user, now) && pricing.vipFreeEpisodeCount > 0
      && episode.epNo <= pricing.vipFreeEpisodeCount) return true;
  if (isVip(user, now) && vipCoinPrice(pricing) === 0) return true;   // 会员仅折后价为 0 时免费
  return false;
}
```

会员实付单价由同文件的 `vipCoinPrice(pricing)`
（= `Math.floor(episodePriceCoin × vipDiscount / 10)`，**向下取整**）/
`coinPriceForUser(pricing, userIsVip)` 提供；详情接口下发的 `vipPriceCoin`
就是 `vipCoinPrice(pricing)`，**客户端不得自己乘折扣**。

> **VIP 免费窗口（2026-10-28 新增三档定价）**：`freeEpisodeCount` 管「所有人免费」，
> `vipFreeEpisodeCount` 管「有效 VIP 免费」—— 两者不要混用。窗口的判定是
> **实时读剧级字段 + 集号**，不落任何集级标记，所以 VIP 到期后立即失效。
> 详情响应必须带 `vipFreeEpisodeCount`（客户端据此渲染「会员免费」标记），
> 逐集 `canPlay` 的入参必须带 `epNo`（编译期强制）。

**为什么是纯函数而不是 Service**：`c03-content` 和 `c05-play` 互相不需要依赖，
各自查自己需要的表，共用同一份判定。避免循环依赖。

`c03-content` 的做法：一次查出该用户在此剧的所有 `episode_unlock`，
装进 `Set`，然后对每集调用函数。**不要在循环里查库**。
定价上下文直接取详情查询（`include`）回来的剧行 —— 整行都在手上，不必再查一次库。

### 5.3 只返回已上线的剧

所有查询必须带：

```ts
where: { auditStatus: 'APPROVED', shelfStatus: 'ONLINE' }
```

建议封装成 `whereVisible()` 常量/辅助函数，避免某个接口漏写。
**漏写的后果是未审核或已下架的内容直接暴露给用户**，这是重大事故。

### 5.4 剧集列表按 `epNo` 升序，且要处理「部分上线」

已上线的剧新增集时，新集是 `OFFLINE` 直到增量审核通过。所以剧集列表：

```ts
where: { dramaId, shelfStatus: 'ONLINE' }   // 未过审的新集不展示
```

同时 `drama.totalEpisodes` 可能大于实际可播集数（新集还没过审）。
前端用**剧集数组的长度**渲染选集，不要用 `totalEpisodes`。

### 5.5 榜单规则

| 榜单 | 排序依据 |
|---|---|
| 热播榜 | `playCount` 倒序 |
| 飙升榜 | 见下方说明（MVP 用近似公式） |
| 新剧榜 | `publishedAt` 倒序 |
| 完结榜 | `finishStatus = FINISHED` + `playCount` 倒序 |

MVP 阶段**直接查库排序即可**。榜单数据变化慢，加一层 5 分钟的内存或 Redis 缓存。

> 本表的排序口径**同时是 `/dramas?sort=` 的口径来源**（`hot` / `newest` 直接复用，见 §2.2）。
> 改这里必须同步改 §2.2，反之亦然 —— 两套口径漂移会出现「榜单第 1 名与最热列表第 1 名不是同一部剧」。

> **飙升榜的确切算法（MVP 用近似，只此一处定义）：**
>
> 真正的飙升榜需要「近 7 天播放增量」，而当前 schema 没有播放明细表。
> **MVP 用「日均播放量 × 新鲜度」近似**：
>
> ```
> velocity = playCount / max(1, daysSince(publishedAt))
> 飙升榜 = ORDER BY velocity DESC
> ```
>
> **口径说明写进代码注释**：这是「历史日均」而非「近期增量」——
> 一部上线 100 天、总播放 10 万的老剧（日均 1000）会排在
> 上线 3 天、总播放 2000 的新剧（日均 667）前面，即使后者正在快速起量。
>
> 要精确需加 `drama_play_daily` 汇总表（每日跑定时任务聚合），**M2 再做**。
> 届时接口形态不变，只换排序实现。

### 5.6 列表查询的索引匹配

`drama` 表已建索引 `(auditStatus, shelfStatus)` 和 `(categoryId, shelfStatus)`。
列表查询的 `where` 条件顺序要和索引一致，排序字段注意**避免 filesort**。

当数据量到百万级再加覆盖索引，MVP 阶段不用过度优化。

### 5.7 N+1 查询防范

剧列表要显示 `categoryName`。**不要**在 `map` 里逐个查分类：

```ts
// ❌ N+1
for (const d of dramas) { d.categoryName = await prisma.category.findUnique(...); }

// ✅ 用 include，或先批量查分类再在内存里 join
const dramas = await prisma.drama.findMany({
  where: visibleWhere,
  include: { category: { select: { name: true } }, tags: { include: { tag: true } } },
});
```

## 六、错误码（本模块占用 `20600-20699`）

| 码 | 含义 |
|---|---|
| `20601` | 剧不存在或未上线 |
| `20602` | 分类不存在 |
| `20603` | 剧集不存在 |

> 剧详情若不存在或未上线，**统一返回 `20601`**，不区分「不存在」和「未上线」，
> 避免探测未发布内容。

## 七、验收标准

- [ ] **全文检索确认：`c03-content` 的任何响应体中都没有 `videoUrl`**
- [ ] 未登录用户可正常调 `/dramas` 和 `/dramas/:id`
- [ ] 未登录时 `isFavorite` 为 `null`，`canPlay` 对非免费集为 `false`
- [ ] 未上线（`OFFLINE`）或未过审（`PENDING`）的剧，调详情返回 `20601`
- [ ] 已上线剧的未过审新集**不出现在 `episodes` 数组里**
- [ ] `vipDiscount = 0` 的剧：VIP 用户调详情，所有非免费集 `canPlay = true`
- [ ] `vipDiscount = 9` 的剧：VIP 用户调详情，非免费集 `canPlay = false`，
      且 `vipPriceCoin = floor(episodePriceCoin × 0.9)`（原价字段 `episodePriceCoin` 语义不变）
- [ ] **三档定价**：`freeEpisodeCount=2, vipFreeEpisodeCount=4, episodePriceCoin=88, vipDiscount=10`
      的剧 —— VIP 用户对 epNo 3/4 的 `canPlay = true`、epNo 5 的 `canPlay = false`；
      非 VIP 对 epNo 3 的 `canPlay = false`；详情响应带 `vipFreeEpisodeCount = 4`
- [ ] **`vipFreeEpisodeCount = 0` 的存量剧行为不变**：`vipDiscount = 10` 时 VIP 对非免费集仍 `canPlay = false`
- [ ] VIP 到期后（改库模拟）再调，非免费集 `canPlay = false`（验证判定是实时的，不是缓存的）
- [ ] 用金币解锁某集后，详情接口该集 `canPlay` 立即变 `true`
- [ ] 剧列表接口在 20 条数据下，SQL 查询次数是常数（不是 1+20）
- [ ] `?sort=default|hot|newest` 三档都生效；带 `categoryId` / `tagId` 时排序仍正确（筛选与排序正交）
- [ ] `/dramas?sort=hot` 的第 1 条与 `/rankings?type=hot` 的第 1 条是同一部剧；`sort=newest` 与 `type=newest` 同理
  （验证 §5.5 与 §2.2 没有口径漂移）
- [ ] 传非法 `sort=xxx` 返回 `10001` + HTTP 400；不传 `sort` 时按 `default` 排序
- [ ] `resumeEpisodeId` 与 `play_history` 中的记录一致
- [ ] `episodes[].isLiked`：未登录为 **`null`**（不是 `false`，且**不查** `user_like` 表）；
      登录后赞过某集 → 该集 `true`、其余 `false`；取消赞后再查 → 变回 `false`
      （验证它是**点赞动作的初值来源**，见 §二 的 `likeCount` vs `isLiked` 说明块）

## 八、待确认

1. **榜单是否需要「分类维度」的榜？**（如「都市类热播榜」）
   → **S0-3 已按「MVP 只做全站榜」定稿**：`GET /rankings` 不提供 `categoryId` 参数。
   若 M2 要做，加一个**可选** `categoryId` 即可向后兼容，本接口现有形态不变。
2. **剧列表默认排序用什么？** → **S0-3b 已定稿**（见 §2.2）：
   `sort` 可选，缺失即 `default` = `drama.sort DESC, drama.publishedAt DESC, drama.id DESC`；
   取值枚举 `default` / `hot` / `newest`，非法值 → `10001`（HTTP 400）；
   `categoryId` / `tagId` / `sort` / 分页四个参数正交可组合。
   后台 `listDramas` 的 `sort DESC, createdAt DESC` 是后台口径，**两者故意不同**（理由见 §2.2）。
   若产品后续要在剧场加入 `rising` / `finished`，按 §5.5 口径追加即可，向后兼容。
