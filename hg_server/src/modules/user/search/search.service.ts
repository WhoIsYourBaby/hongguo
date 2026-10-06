import { Injectable } from '@nestjs/common';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import { SensitiveWordService } from '../../../common/config/sensitive-word.service.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { pageResult } from '../../../common/dto/pagination.dto.js';
import { buildSliceSigner } from '../../../common/play/slice-url.js';
import { CosService } from '../../../common/storage/cos.service.js';
import type { FinishStatus } from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import {
  toCoverUrl,
  whereVisible,
  type CoverSigner,
  type DramaCardVo,
} from '../content/content.service.js';
import type { SearchQueryDto } from './dto/search.dto.js';

/**
 * 每个用户最多保留的搜索历史条数（`docs/c08-search.md` §5.4）。
 *
 * ⚠️ 超出时**删最旧的**（契约明文：`skip: 20` 把第 21 条起全删掉），
 *    不是「拒绝写入」。这两种口径在 App 上的表现完全不同 ——
 *    删最旧时历史稳定在 20 条；拒绝写入则会让新搜的词**根本不出现**。
 */
export const SEARCH_HISTORY_LIMIT = 20;

/**
 * 关键词长度上限（`docs/c08-search.md` §5.5）。
 *
 * 契约在这里留了「**截断或拒绝**」两个选项，本实现取**截断**：
 * App 规格的 `states` 里**没有 `21102` 分支**（只有 21101 / 空结果 / 通用 error），
 * 返回 `21102` 会让 App 落到通用错误分支、用户看到「操作失败」；
 * 截断则让搜索继续可用。同时 `50 ≤ search_history.keyword` 的 `VarChar(64)`，
 * 不会撞列宽（`prisma/schema.prisma`）。
 */
export const KEYWORD_MAX_LENGTH = 50;

/**
 * 「这个词值得搜」的判据：至少含一个**字母 / 数字 / 汉字**（`\p{L}` 覆盖 CJK）。
 *
 * ⚠️ **纯符号必须挡掉，直接动机之一是防 SQL LIKE 的通配符注入面**：
 *    Prisma 的 `contains` 生成 `LIKE '%<value>%'` 且**不转义** value 里的
 *    `%` 与 `_`。于是 `q=%` 会变成 `LIKE '%%%'` → **匹配全表**（`q=_` 同理，
 *    匹配任意单字符）。那不是「搜不到」，而是把整库剧集当成搜索结果返回，
 *    既费带宽又费全表扫描。纯符号一律先短路成空结果，根本不下发这条查询。
 *
 * 副作用（正面）：`%`、`_`、纯标点/emoji 的查询不会再触达数据库。
 * **混有**通配符的关键词（`q=100%`）由 `escapeLikePattern()` 在查询前转义，
 * 不再当作模式匹配（实测见该函数）。
 */
const SEARCHABLE_CHAR = /[\p{L}\p{N}]/u;

/**
 * 把关键词转义成 **LIKE 的字面量模式**。
 *
 * ⚠️ **为什么必须转义（真实库实测，不是推理）**：Prisma 的 `contains` 生成
 *    `LIKE '%<value>%'` 且**不转义** value，MySQL 会把 value 里的 `%` / `_`
 *    当通配符。自建 4 部剧（标题分别含 `百%分` / `百X分` / `百_分` / `百Y分`）
 *    后直接问库，结果：
 *
 *    | 查询 | 命中数 | 说明 |
 *    |---|---|---|
 *    | `contains: '百%分'` | **4** | `%` = 任意串 → 4 部全中（**过宽匹配**） |
 *    | `contains: '百\%分'` | **1** | 只中字面量 `%` 那部 → **反斜杠转义有效** |
 *    | `contains: '百_分'` | **4** | `_` = 任意单字符 → 4 部全中 |
 *    | `contains: '百\_分'` | **1** | 只中字面量 `_` 那部 → 有效 |
 *
 *    所以按 MySQL `LIKE` 的默认转义字符 `\` 转义即可（`\` 自身要转两次）。
 *    `q=%` 这类**纯符号**已被 `SEARCHABLE_CHAR` 短路挡死（那是「全表匹配」级别）；
 *    这里解决的是**混有**通配符的关键词（如 `q=100%`）返回过宽结果的问题。
 *
 * ⚠️ 转义后的串**只用于 `contains`**；排序档位（`relevanceTier`）与写历史
 *    仍用**原文** —— 否则 `title === '100%'` 永远匹配不上 `'100\%'`。
 */
export function escapeLikePattern(value: string): string {
  return value
    .replace(/\\/g, '\\\\') // 先转反斜杠自身，否则会把后面新加的 \ 再转一遍
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

export interface NormalizedKeyword {
  /** 真正用于查询与写历史的关键词：已 trim、已截断 */
  keyword: string;
  /** `false` = 空词 / 纯符号 → 直接返回空结果且**不记历史** */
  usable: boolean;
}

/** 剧卡片所需的列（与 c03 的 `list[]` 同构） */
type DramaCardRow = {
  id: number;
  title: string;
  cover: string;
  description: string | null;
  totalEpisodes: number;
  freeEpisodeCount: number;
  playCount: number;
  favoriteCount: number;
  likeCount: number;
  finishStatus: FinishStatus;
  category: { name: string } | null;
};

/** 分类名用 `include` 取（**避免 N+1**，同 c03 §5.7） */
const CARD_INCLUDE = { category: { select: { name: true } } } as const;

/**
 * 热搜词。字段 ← `search_hot_word.word / sort`。
 *
 * ⚠️ 不返回 `id` / `status` / `createdAt` —— 契约示例只有这两个字段
 *    （`c08-search.md` §2：「`GET /search/hot` → `[{ "word", "sort" }]`」）。
 */
export interface HotWordVo {
  word: string;
  sort: number;
}

/**
 * 搜索历史项。字段 ← `search_history.id / keyword / createdAt`。
 *
 * ⚠️ **不返回 `userId`**（永远是本人，返回它没有信息量且泄露内部结构）。
 * `createdAt` 由 JSON 序列化成 ISO 8601 UTC 字符串（s00 8.1）。
 */
export interface SearchHistoryVo {
  id: number;
  keyword: string;
  createdAt: Date;
}

/**
 * 归一化关键词：trim → 空/纯符号判定 → 截断。
 *
 * 纯函数、导出是为了单测能直接钉住边界（尤其是 `%` 那一类）。
 */
export function normalizeKeyword(
  raw: string,
  maxLength: number = KEYWORD_MAX_LENGTH,
): NormalizedKeyword {
  const trimmed = raw.trim();
  if (trimmed === '') return { keyword: '', usable: false };
  // 空 / 纯符号 → 不搜、不记历史（见 SEARCHABLE_CHAR 的说明）
  if (!SEARCHABLE_CHAR.test(trimmed)) return { keyword: trimmed, usable: false };
  return { keyword: trimmed.slice(0, maxLength), usable: true };
}

/**
 * 相关度档位（`docs/c08-search.md` §5.3）：0 = 标题完全匹配，1 = 标题前缀匹配，
 * 2 = 仅正文/标题包含。
 *
 * ⚠️ **三档，不是 `LIKE ... ORDER BY playCount`** —— 直接按播放量排会让
 *    「搜『你好少年』时那部同名剧」排在一位大热剧后面，用户以为没搜到。
 *
 * 比较用 `toLowerCase()`：MySQL 的 `LIKE` 走 `utf8mb4_*_ci` 排序规则（大小写不敏感），
 * JS 侧若用 `===` 会与「引擎认为匹配上了」的事实不自洽（`ABC` 能被 `q=abc` 命中，
 * 却进不了「完全匹配」档）。
 */
export function relevanceTier(title: string, keyword: string): 0 | 1 | 2 {
  const t = title.toLowerCase();
  const k = keyword.toLowerCase();
  if (t === k) return 0;
  if (t.startsWith(k)) return 1;
  return 2;
}

/**
 * 搜索结果的确定性排序：档位 → `playCount DESC` → `id DESC`。
 *
 * `id DESC` 兜底的理由同 c03 §2.2：同档同播放量的剧可能很多，
 * 没有确定性兜底键时行序不稳定 → **翻页会重复 / 漏项**。
 */
export function compareSearchResults(
  a: { id: number; title: string; playCount: number },
  b: { id: number; title: string; playCount: number },
  keyword: string,
): number {
  const tier =
    relevanceTier(a.title, keyword) - relevanceTier(b.title, keyword);
  if (tier !== 0) return tier;
  if (a.playCount !== b.playCount) return b.playCount - a.playCount;
  return b.id - a.id;
}

/** 行 → 卡片 VO。**只挑契约里的字段**，绝不 spread 整个 Prisma 行 */
function toCardVo(row: DramaCardRow, cover: CoverSigner): DramaCardVo {
  return {
    id: row.id,
    title: row.title,
    cover: cover(row.cover),
    description: row.description,
    categoryName: row.category?.name ?? null,
    totalEpisodes: row.totalEpisodes,
    freeEpisodeCount: row.freeEpisodeCount,
    playCount: row.playCount,
    favoriteCount: row.favoriteCount,
    likeCount: row.likeCount,
    finishStatus: row.finishStatus,
  };
}

/**
 * C 端搜索（`c08-search`）。前缀 `/api/user/search`。
 *
 * ⚠️ **没有为了复用而把 c03 的 `toCardVo` 抄过来之外的东西**：
 *    - 可见性 → 直接 import c03 的 `whereVisible()`
 *    - 封面签名 → 直接 import c03 的 `toCoverUrl()` + 同一套 `buildSliceSigner`
 *    - 卡片契约 → 直接 import c03 的 `DramaCardVo` **类型**
 *    只有那个对象字面量是本地的（c03 的映射函数未导出）；**类型共享**保证了
 *    「字段多了少了」会在编译期报错，不会两个模块悄悄漂移。
 */
@Injectable()
export class SearchService {
  /** 封面签名器。口径与 c03/c05 完全一致（CDN 优先，否则 COS 预签名） */
  private readonly sliceSigner: (key: string) => string;

  /** `cover` 出口的唯一入口：空值 → null，非空 → 带签名的绝对 URL */
  private readonly coverUrl: CoverSigner = (rawCover) =>
    toCoverUrl(rawCover, this.sliceSigner);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cos: CosService,
    private readonly sensitive: SensitiveWordService,
  ) {
    this.sliceSigner = buildSliceSigner({
      // ⚠️ 以回调注入 —— `common/play` 是纯逻辑，不该把 COS SDK 拖进去
      cosPresign: (key) => this.cos.getSignedUrl(key),
    }).signer;
  }

  /**
   * `GET /search?q=&page=&pageSize=` —— **可选登录**。
   *
   * 流程（顺序有讲究）：
   * 1. 归一化：空词 / 纯符号 → **立刻返回空结果**（连库都不查，见 `SEARCHABLE_CHAR`）
   * 2. BLOCK 级敏感词 → 空结果，**绝不写历史**（否则等于把违规词存进用户的历史）
   * 3. 查库（`title` **或** `description` 包含，且只查可见剧）
   * 4. **内存三档排序**（契约 §5.3 推荐；结果集小，比 SQL `CASE WHEN` 清晰）
   * 5. 分页切片 → 写历史（仅登录用户）
   */
  async search(
    rawKeyword: string,
    user: CurrentUserEntity | null,
    query: SearchQueryDto,
  ): Promise<PageResult<DramaCardVo>> {
    const { keyword, usable } = normalizeKeyword(rawKeyword);

    // ① 空词 / 纯符号：空结果，**不查库、不记历史**
    if (!usable) return pageResult([], 0, query);

    // ② 命中 BLOCK 级：空结果，**不记历史** —— 这条是红线
    if (await this.sensitive.isBlocked(keyword)) {
      return pageResult([], 0, query);
    }

    // ③ 两列都要搜（契约 §5.1：`title` / `description`），且只搜可见剧。
    //    ⚠️ 模式串必须转义：Prisma 的 `contains` 不转义 `%` / `_`，不转就是过宽匹配
    const pattern = escapeLikePattern(keyword);
    const rows = await this.prisma.drama.findMany({
      where: {
        ...whereVisible(),
        OR: [
          { title: { contains: pattern } },
          { description: { contains: pattern } },
        ],
      },
      include: CARD_INCLUDE,
    });

    // ④ 三档排序（在内存里做，`total` 就是匹配总数，无需再 count 一次）
    const sorted = [...rows].sort((a, b) =>
      compareSearchResults(a, b, keyword),
    );

    // ⑤ 分页切片：`skip/take` 由 PageQueryDto 夹取（越界 → 空列表，不是报错）
    const page = sorted
      .slice(query.skip, query.skip + query.take)
      .map((row) => toCardVo(row, this.coverUrl));

    // ⑥ 记历史：**只有已登录才记**（契约 §七：未登录可搜但不记历史）；
    //    注意「搜到 0 条」也是正常历史（只有空词/纯符号/BLOCK 才不记）
    if (user) await this.recordHistory(user.id, keyword);

    return pageResult(page, sorted.length, query);
  }

  /**
   * `GET /search/hot` —— **公开**、无请求参数、裸数组。
   *
   * `search_hot_word` 是**运营手工维护**的表（不是统计出来的，§5.6），
   * 只取 `ENABLED`，排序 `sort ASC, id ASC`（与 c03 的分类/标签同口径）。
   */
  async listHotWords(): Promise<HotWordVo[]> {
    const rows = await this.prisma.searchHotWord.findMany({
      where: { status: 'ENABLED' },
      orderBy: [{ sort: 'asc' }, { id: 'asc' }],
      select: { word: true, sort: true },
    });
    return rows.map((r) => ({ word: r.word, sort: r.sort }));
  }

  /**
   * `GET /search/history` —— **需登录**、无请求参数、裸数组、最多 20 条。
   *
   * 排序 `createdAt DESC`（最近搜的在前）+ `id DESC` 兜底：同一毫秒写入的多条
   * 若不兜底，MySQL 行序不稳定，`take: 20` 会在边界上抖动（多一条少一条）。
   */
  async listHistory(userId: number): Promise<SearchHistoryVo[]> {
    const rows = await this.prisma.searchHistory.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: SEARCH_HISTORY_LIMIT,
      // ⚠️ select 里**没有 `userId`** —— 永远是本人（契约 §2）
      select: { id: true, keyword: true, createdAt: true },
    });
    return rows.map((r) => ({
      id: r.id,
      keyword: r.keyword,
      createdAt: r.createdAt,
    }));
  }

  /**
   * `DELETE /search/history` —— **需登录**、清空自己的历史。
   *
   * **幂等**：没有历史时 `deleteMany` 静默成功（App 契约要求「接口幂等」）。
   * `where` 里**必须带 `userId`** —— 漏了就是删全表所有人的历史。
   *
   * 响应体契约未定义，返回 `{ ok: true }`（与 `play.controller` 的清空/删除同形）。
   */
  async clearHistory(userId: number): Promise<{ ok: true }> {
    await this.prisma.searchHistory.deleteMany({ where: { userId } });
    return { ok: true };
  }

  /**
   * 写一条搜索历史，并把超出 20 条的旧记录删掉（§5.4）。
   *
   * ⚠️ **去重靠「先删后插」**，因为 `search_history` 上没有
   *    `UNIQUE(userId, keyword)`（schema 如此，本任务不改 schema）。
   *    已登记的极小概率缺陷：并发搜同一个词可能留下重复行 —— 契约 §5.4
   *    明确「MVP 不动」，这里保持一致。
   *
   * ⚠️ **不能静默吞掉失败**：历史是 c08 三个接口里的正经功能，
   *    写失败却返回成功会让用户以为存下了（s00 8.5 说的「静默失败」）。
   */
  private async recordHistory(userId: number, keyword: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.searchHistory.deleteMany({ where: { userId, keyword } }),
      this.prisma.searchHistory.create({ data: { userId, keyword } }),
    ]);

    // 保留最近 20 条：第 21 条起（更旧的）全删
    const stale = await this.prisma.searchHistory.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: SEARCH_HISTORY_LIMIT,
      select: { id: true },
    });
    if (stale.length > 0) {
      await this.prisma.searchHistory.deleteMany({
        where: { id: { in: stale.map((s) => s.id) } },
      });
    }
  }
}
