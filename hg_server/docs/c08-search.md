# c08 · SearchModule（toC 搜索）

> 前缀 `/api/user/search` · 目录 `src/modules/user/search/`

## 一、职责边界

**做**：剧名搜索、热搜词、搜索历史。

**不做**：
- ❌ 全文检索/ES（MVP 不做，见 5.1）
- ❌ 搜创作者、搜演员（MVP 只搜剧名，`actor` 表尚未启用）
- ❌ 搜索推荐/联想词（M2）

## 二、接口清单

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/user/search` | 可选登录 | 搜索 `?q=关键词&page=1&pageSize=20` |
| GET | `/api/user/search/hot` | 公开 | 热搜词 |
| GET | `/api/user/search/history` | 需登录 | 我的搜索历史（**无请求参数**，直接返回数组，最多 20 条） |
| DELETE | `/api/user/search/history` | 需登录 | 清空历史 |

```jsonc
// GET /search?q=逆袭
// → { "code": 0, "data": { "list": [ /* 剧卡片，同 c03 的列表结构 */ ],
//     "total": 12, "page": 1, "pageSize": 20 } }

// GET /search/hot → { "code": 0, "data": [ { "word": "都市逆袭", "sort": 0 } ] }

// GET /search/history        ← 需登录；无请求参数；**不分页**，直接返回数组
// → { "code": 0, "data": [
//     { "id": 12, "keyword": "逆袭",   "createdAt": "2026-10-05T08:30:00.000Z" },
//     { "id": 9,  "keyword": "都市",   "createdAt": "2026-10-04T21:12:33.000Z" } ] }
// 字段 ← search_history.id / keyword / createdAt
//   ⚠️ 不返回 `userId`（永远是本人）
// 排序：`createdAt DESC`（最近搜的在前）；服务端每用户最多保留 20 条（见 5.4）
// 没有历史 / 已清空 → `data: []`（**空数组，不是 null**）
// 未登录 → `20003`（不带「可选登录」降级，见接口清单的鉴权列）
```

## 三、涉及数据表

| 表 | 操作 |
|---|---|
| `drama` | 只读 |
| `search_history` | 增、查、删 |
| `search_hot_word` | 只读 |

## 四、依赖

- `c01-auth`（`@OptionalAuth()` / `UserAuthGuard`）
- 复用 `c03-content` 的剧卡片序列化逻辑与可见性条件

---

## 五、关键实现要点

### 5.1 MVP 用 `LIKE` 就够，不要上 ES

内容库在 MVP 阶段是**几百部**量级。MySQL 的 `LIKE '%关键词%'` 在
几千行数据上毫无压力，引入 Elasticsearch 只会增加运维负担。

```ts
where: {
  ...visibleWhere,
  OR: [{ title: { contains: q } }, { description: { contains: q } }],
}
```

**什么时候该换 ES**：剧数超过 5 万，或需要分词、拼音、纠错、相关度排序时。
到那时再迁移，接口形态不用变。

> ⚠️ `contains` 在 MySQL 上会翻译成 `LIKE '%x%'`，**无法使用索引**。
> MVP 数据量下可接受；数据涨起来后先考虑加 `title` 前缀索引或改用全文索引
> （`FULLTEXT` + `MATCH AGAINST`），再考虑 ES。

### 5.2 只搜已上线且过审的剧

同 `c03-content` 5.3，必须带 `auditStatus: 'APPROVED', shelfStatus: 'ONLINE'`。

### 5.3 搜索结果排序

MVP 按相关度近似 + 热度：

```
排序优先级：
1. 标题完全匹配
2. 标题前缀匹配
3. 播放量倒序
```

实现可以在 SQL 里用 `CASE WHEN` 做，或查出来在内存里排（结果集小，推荐后者，逻辑更清晰）。

### 5.4 搜索历史要去重 + 限条数

```ts
// 同一个词重复搜索，只更新时间不新增
await prisma.$transaction([
  prisma.searchHistory.deleteMany({ where: { userId, keyword } }),
  prisma.searchHistory.create({ data: { userId, keyword } }),
]);
```

`search_history` 表**没有** `UNIQUE(userId, keyword)`，用「先删后插」保证去重。

> ⚠️ **已知的极小概率问题**：用户双击搜索、或并发请求同一个词时，
> 两个请求的 `deleteMany` 都会在对方 `create` 之前执行，产生**重复行**。
> 影响仅限于搜索历史出现重复项，**属可接受缺陷**。
>
> 若要根治需加 `UNIQUE(userId, keyword)` + `upsert`（一次迁移）。
> **MVP 不动** —— 收益（历史不重复）与成本（一次迁移 + 唯一冲突处理）不成正比。

再限制每个用户最多保留 **20 条**，超出时删最旧的：

```ts
const old = await prisma.searchHistory.findMany({
  where: { userId }, orderBy: { createdAt: 'desc' }, skip: 20,
  select: { id: true },
});
if (old.length) await prisma.searchHistory.deleteMany({ where: { id: { in: old.map(o => o.id) } } });
```

### 5.5 搜索词也要过敏感词过滤

用户搜什么词会被记进历史。**空的、超长的、纯符号的**要拒绝：

- 去首尾空格后为空 → 返回空结果，**不记录历史**
- 长度 > 50 → 截断或拒绝
- 命中 `BLOCK` 级敏感词 → 正常返回空结果，但**不记录进历史**

### 5.6 热搜词是运营配置，不是统计出来的

`search_hot_word` 是后台手工维护的表（`b08-system` 提供维护入口），
**不是**根据真实搜索量实时统计的。

理由：MVP 阶段搜索量太小，统计出来的榜没有代表性；人工编排更可控
（可以配合运营活动推词）。

将来要做真实热搜榜，再加 `search_log` 明细表 + 定时聚合任务。

### 5.7 搜索要限流

搜索是**最容易被打的接口**（无成本、可遍历）。加限流：

```
同一用户/IP：每分钟 30 次
```

超限返回 `21101`。这不是为了防攻击，是为了防止某个客户端 bug 导致
无限循环搜索把数据库打满。

## 六、错误码（本模块占用 `21100-21199`）

| 码 | 含义 |
|---|---|
| `21101` | 搜索过于频繁，请稍后再试 |
| `21102` | 搜索关键词不合法 |

## 七、验收标准

- [ ] 搜剧名能搜到，未上线/未过审的剧**不出现在结果里**
- [ ] 搜索关键词为空或纯空格，返回空列表且**不写入历史**
- [ ] 连续搜同一个词 3 次，`search_history` 只有 1 条
- [ ] 搜 25 个不同的词后，历史只剩最近 20 条
- [ ] 含 `BLOCK` 敏感词的搜索不写入历史
- [ ] 一分钟内搜 31 次返回 `21101`
- [ ] 未登录用户可搜索（但不记录历史）
- [ ] 清空历史后 `GET /history` 返回空数组

## 八、待确认

1. **是否需要搜索联想/自动补全？** MVP 不做，M2 可用剧名做前缀匹配
2. **热搜词是否需要按分类展示？**（如「大家都在搜」）MVP 只做单列
