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
| GET | `/api/user/content/categories` | 公开 | 分类列表 |
| GET | `/api/user/content/tags` | 公开 | 标签列表 |
| GET | `/api/user/content/dramas` | 可选登录 | 剧列表（分类/标签筛选） |
| GET | `/api/user/content/dramas/:id` | 可选登录 | 剧详情（含剧集列表 + 解锁状态） |
| GET | `/api/user/content/rankings` | 公开 | 榜单 |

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
//     "finishStatus": "FINISHED", "playCount": 15230,
//     "isFavorite": true,                       // 未登录时 null
//     "creatorName": "某某工作室",
//     "resumeEpisodeId": 5, "resumeProgressMs": 42000,   // 续播位置，无记录时 null
//     "episodes": [{
//       "id": 1, "epNo": 1, "title": "第1集", "durationMs": 95000,
//       "isFree": true, "likeCount": 120, "commentCount": 8,
//       "canPlay": true                         // ← 服务端判定，见 5.1
//     }, {
//       "id": 3, "epNo": 3, "durationMs": 88000,
//       "isFree": false, "likeCount": 45, "commentCount": 2,
//       "canPlay": false                        // ← 前端据此显示锁图标
//     }] } }
```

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
export function canPlay(
  user: { vipExpireAt: Date | null } | null,
  episode: { isFree: boolean; id: number },
  unlockedEpisodeIds: Set<number>,
  now = new Date(),
): boolean {
  if (episode.isFree) return true;
  if (!user) return false;
  if (user.vipExpireAt && user.vipExpireAt > now) return true;
  return unlockedEpisodeIds.has(episode.id);
}
```

**为什么是纯函数而不是 Service**：`c03-content` 和 `c05-play` 互相不需要依赖，
各自查自己需要的表，共用同一份判定。避免循环依赖。

`c03-content` 的做法：一次查出该用户在此剧的所有 `episode_unlock`，
装进 `Set`，然后对每集调用函数。**不要在循环里查库**。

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
- [ ] VIP 用户调详情，所有非免费集 `canPlay = true`
- [ ] VIP 到期后（改库模拟）再调，非免费集 `canPlay = false`（验证判定是实时的，不是缓存的）
- [ ] 用金币解锁某集后，详情接口该集 `canPlay` 立即变 `true`
- [ ] 剧列表接口在 20 条数据下，SQL 查询次数是常数（不是 1+20）
- [ ] `resumeEpisodeId` 与 `play_history` 中的记录一致

## 八、待确认

1. **榜单是否需要「分类维度」的榜？**（如「都市类热播榜」）MVP 建议只做全站榜
2. **剧列表默认排序用什么？** 建议 `sort DESC, publishedAt DESC`
