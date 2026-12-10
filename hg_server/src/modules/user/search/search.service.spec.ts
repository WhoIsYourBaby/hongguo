import { plainToInstance } from 'class-transformer';
import { describe, expect, it, vi } from 'vitest';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import type { SensitiveWordService } from '../../../common/config/sensitive-word.service.js';
import type { CosService } from '../../../common/storage/cos.service.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import {
  KEYWORD_MAX_LENGTH,
  SEARCH_HISTORY_LIMIT,
  SearchService,
  compareSearchResults,
  escapeLikePattern,
  normalizeKeyword,
  relevanceTier,
} from './search.service.js';
import { SearchQueryDto } from './dto/search.dto.js';

/**
 * `c08-search` 单测。
 *
 * 断言重点是契约里**「差一点点就不对」**的四处：
 *
 * 1. **两列都搜**（`title` / `description`），且只搜可见剧
 * 2. **三档排序**（完全匹配 > 前缀匹配 > 播放量），不是 `LIKE + playCount`
 * 3. **空词 / 纯符号 / BLOCK 词 → 不记历史**（记了就是把违规词存进库）
 * 4. **历史最多 20 条 = 删最旧**（不是拒绝写入）
 *
 * 外加一条**安全回归**：`q=%` 不能变成全表匹配（见 `SEARCHABLE_CHAR` 的说明）。
 */

// ────────────────────────── mock ──────────────────────────

type DramaRow = {
  id: number;
  title: string;
  cover: string;
  description: string | null;
  totalEpisodes: number;
  freeEpisodeCount: number;
  playCount: number;
  favoriteCount: number;
  likeCount: number;
  finishStatus: 'ONGOING' | 'FINISHED';
  category: { name: string } | null;
};

function makePrisma() {
  return {
    drama: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    searchHotWord: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    searchHistory: {
      findMany: vi.fn(async (): Promise<unknown[]> => []),
      deleteMany: vi.fn(async (): Promise<{ count: number }> => ({ count: 0 })),
      create: vi.fn(async (): Promise<unknown> => ({})),
    },
    // 数组形式的事务：本项目只用这一种
    $transaction: vi.fn(async (arg: unknown): Promise<unknown> =>
      Array.isArray(arg) ? Promise.all(arg) : (arg as Promise<unknown>),
    ),
  };
}

type PrismaMock = ReturnType<typeof makePrisma>;

const fakeCos = {
  getSignedUrl: (key: string): string =>
    `https://cos.example.com/${key}?sign=test`,
};

const signedCover = (key: string): string => fakeCos.getSignedUrl(key);

function makeService(prisma: PrismaMock = makePrisma()) {
  const sensitive = { isBlocked: vi.fn(async (): Promise<boolean> => false) };
  return {
    prisma,
    sensitive,
    service: new SearchService(
      prisma as unknown as PrismaService,
      fakeCos as unknown as CosService,
      sensitive as unknown as SensitiveWordService,
    ),
  };
}

/** 模拟 ValidationPipe：query 字符串 → DTO（含 page/skip/take 的 getter） */
function asQuery(raw: Record<string, unknown>): SearchQueryDto {
  return plainToInstance(SearchQueryDto, raw, { enableImplicitConversion: true });
}

function currentUser(id = 7): CurrentUserEntity {
  return { id, vipExpireAt: null } as unknown as CurrentUserEntity;
}

function dramaRow(over: Partial<DramaRow> = {}): DramaRow {
  return {
    id: 1,
    title: '你好少年',
    cover: 'cover/1/pic.jpg',
    description: '一个少年的故事',
    totalEpisodes: 12,
    freeEpisodeCount: 2,
    playCount: 100,
    favoriteCount: 3,
    likeCount: 4,
    finishStatus: 'ONGOING',
    category: { name: '都市' },
    ...over,
  };
}

function argOf(fn: { mock: { calls: unknown[][] } }, index = 0): any {
  return fn.mock.calls[index]?.[0];
}

// ────────────────────────── 关键词归一化 ──────────────────────────

describe('normalizeKeyword', () => {
  it('空串 / 纯空格 → 不可用', () => {
    expect(normalizeKeyword('')).toEqual({ keyword: '', usable: false });
    expect(normalizeKeyword('   ').usable).toBe(false);
    expect(normalizeKeyword('\t\n').usable).toBe(false);
  });

  it('⚠️ 纯符号 → 不可用（直接动机：挡住 `%` / `_` 的 LIKE 通配注入）', () => {
    for (const pure of ['%', '_', '%%%', '___', '!!!', '...', '《》', '😀', '  %  ']) {
      expect(normalizeKeyword(pure).usable, pure).toBe(false);
    }
  });

  it('首尾空格被去掉', () => {
    expect(normalizeKeyword('  逆袭  ')).toEqual({
      keyword: '逆袭',
      usable: true,
    });
  });

  it('汉字 / 字母 / 数字都算可用', () => {
    expect(normalizeKeyword('少年').usable).toBe(true);
    expect(normalizeKeyword('abc').usable).toBe(true);
    expect(normalizeKeyword('123').usable).toBe(true);
  });

  it('混有通配符但含字母数字 → 仍可用（**查询前由 escapeLikePattern 转义**）', () => {
    expect(normalizeKeyword('100%')).toEqual({
      keyword: '100%',
      usable: true,
    });
  });

  it('⚠️ 超长截断到 50（不是报错；App 没有 21102 分支，也不能撞 VarChar(64)）', () => {
    const long = 'a'.repeat(200);
    const out = normalizeKeyword(long);
    expect(out.usable).toBe(true);
    expect(out.keyword).toHaveLength(KEYWORD_MAX_LENGTH);
    expect(out.keyword).toBe('a'.repeat(50));
  });
});

// ────────────────────────── LIKE 模式转义（实测驱动） ──────────────────────────

/**
 * 真实库实测过（自建 `百%分` / `百X分` / `百_分` / `百Y分` 四部剧）：
 * 不转义时 `contains:'百%分'` 命中 **4** 部、`contains:'百_分'` 也命中 **4** 部；
 * 转义成 `百\%分` / `百\_分` 后各只命中 **1** 部。
 * 下面钉住「转义后的模式串长什么样」，别再退回不转义的写法。
 */
describe('escapeLikePattern', () => {
  it('普通关键词原样返回（不影响绝大多数搜索）', () => {
    expect(escapeLikePattern('少年')).toBe('少年');
    expect(escapeLikePattern('abc123')).toBe('abc123');
  });

  it('⚠️ `%` → `\\%`、`_` → `\\_`（否则是任意串 / 任意单字符）', () => {
    expect(escapeLikePattern('100%')).toBe('100\\%');
    expect(escapeLikePattern('a_b')).toBe('a\\_b');
    expect(escapeLikePattern('百%分')).toBe('百\\%分');
  });

  it('⚠️ 反斜杠自身必须先转 —— 否则 `\\%` 会被转成 `\\\\%`（仍是通配）', () => {
    // 字面量反斜杠 + 百分号：两个字符都要转义
    expect(escapeLikePattern('a\\%')).toBe('a\\\\\\%');
    expect(escapeLikePattern('\\')).toBe('\\\\');
  });
});

// ────────────────────────── 三档排序 ──────────────────────────

describe('relevanceTier / compareSearchResults', () => {
  it('① 完全匹配 ② 前缀匹配 ③ 其余', () => {
    expect(relevanceTier('逆袭人生', '逆袭人生')).toBe(0);
    expect(relevanceTier('逆袭人生2', '逆袭人生')).toBe(1);
    expect(relevanceTier('人生逆袭', '逆袭')).toBe(2);
  });

  it('大小写不敏感（与 MySQL `LIKE` 的 `_ci` 排序规则自洽）', () => {
    expect(relevanceTier('ABC', 'abc')).toBe(0);
    expect(relevanceTier('AbcDef', 'abc')).toBe(1);
  });

  it('同档内按 playCount DESC', () => {
    const low = { id: 1, title: '逆袭人生', playCount: 10 };
    const high = { id: 2, title: '逆袭人生', playCount: 999 };
    expect(compareSearchResults(low, high, '逆袭人生')).toBeGreaterThan(0);
    expect(compareSearchResults(high, low, '逆袭人生')).toBeLessThan(0);
  });

  it('同档同播放量按 id DESC 兜底（翻页才稳定）', () => {
    const a = { id: 10, title: 'X', playCount: 5 };
    const b = { id: 20, title: 'X', playCount: 5 };
    expect(compareSearchResults(b, a, 'X')).toBeLessThan(0);
  });

  it('⚠️ 档位优先于播放量：完全匹配的小剧排在播放量很高的大剧前面', () => {
    const rows = [
      { id: 1, title: '你好少年', playCount: 999 },
      { id: 2, title: '少年的你', playCount: 1 }, // 前缀匹配？不是 —— 见下
      { id: 3, title: '少年', playCount: 1 },
    ];
    // 关键词「少年」：id=3 完全匹配 → 最前；id=2 前缀匹配次之；id=1 仅包含 → 最后
    const sorted = [...rows].sort((a, b) =>
      compareSearchResults(a, b, '少年'),
    );
    expect(sorted.map((r) => r.id)).toEqual([3, 2, 1]);
  });
});

// ────────────────────────── 搜索主流程 ──────────────────────────

describe('SearchService.search', () => {
  describe('⚠️ 空词 / 纯符号 / BLOCK 词：空结果 + 不记历史', () => {
    it('空词 → 空结果、**不查库、不写历史**', async () => {
      const { prisma, service } = makeService();

      const out = await service.search('   ', currentUser(), asQuery({ q: '   ' }));

      expect(out).toEqual({ list: [], total: 0, page: 1, pageSize: 20 });
      expect(prisma.drama.findMany).not.toHaveBeenCalled();
      expect(prisma.searchHistory.create).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('⚠️ `q=%`（纯符号）→ 空结果且**根本不查库** —— 否则 Prisma 的 `contains` 会变成 LIKE %%% 全表匹配', async () => {
      const { prisma, service } = makeService();
      // 哪怕库里「有数据」（mock 返回全量），也不能走到查询那一步
      prisma.drama.findMany.mockResolvedValue([
        dramaRow({ id: 1 }),
        dramaRow({ id: 2 }),
        dramaRow({ id: 3 }),
      ]);

      const out = await service.search('%', currentUser(), asQuery({ q: '%' }));

      expect(out.list).toEqual([]);
      expect(out.total).toBe(0);
      expect(prisma.drama.findMany).not.toHaveBeenCalled();
      expect(prisma.searchHistory.create).not.toHaveBeenCalled();
    });

    it('`q=_` 同理（LIKE 的单字符通配）', async () => {
      const { prisma, service } = makeService();
      const out = await service.search('_', null, asQuery({ q: '_' }));
      expect(out.total).toBe(0);
      expect(prisma.drama.findMany).not.toHaveBeenCalled();
    });

    it('⚠️ 命中 BLOCK 敏感词 → 空结果，**绝不写 search_history**', async () => {
      const { prisma, sensitive, service } = makeService();
      sensitive.isBlocked.mockResolvedValueOnce(true);

      const out = await service.search(
        '违规词',
        currentUser(),
        asQuery({ q: '违规词' }),
      );

      expect(out.total).toBe(0);
      expect(out.list).toEqual([]);
      expect(sensitive.isBlocked).toHaveBeenCalledWith('违规词');
      // 这两条是红线：命中屏蔽词还写库 == 把违规词存进用户历史
      expect(prisma.searchHistory.create).not.toHaveBeenCalled();
      expect(prisma.searchHistory.deleteMany).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      // 也不该为了「空结果」去查库
      expect(prisma.drama.findMany).not.toHaveBeenCalled();
    });
  });

  describe('查询条件', () => {
    it('⚠️ `title` 与 `description` **两列都搜**', async () => {
      const { prisma, service } = makeService();

      await service.search('少年', null, asQuery({ q: '少年' }));

      expect(argOf(prisma.drama.findMany).where.OR).toEqual([
        { title: { contains: '少年' } },
        { description: { contains: '少年' } },
      ]);
    });

    it('⚠️ 含通配符的关键词在**查询前被转义**（`q=100%` 不能变成模式匹配）', async () => {
      const { prisma, service } = makeService();

      await service.search('100%', null, asQuery({ q: '100%' }));

      expect(argOf(prisma.drama.findMany).where.OR).toEqual([
        { title: { contains: '100\\%' } },
        { description: { contains: '100\\%' } },
      ]);
      // ⚠️ 排序与写历史仍用**原文**（否则完全匹配档永远匹配不上）
      expect(prisma.searchHistory.create).not.toHaveBeenCalled(); // 匿名
    });

    it('⚠️ 只搜可见剧（APPROVED + ONLINE，复用 c03 的 whereVisible）', async () => {
      const { prisma, service } = makeService();

      await service.search('少年', null, asQuery({ q: '少年' }));

      expect(argOf(prisma.drama.findMany).where).toMatchObject({
        auditStatus: 'APPROVED',
        shelfStatus: 'ONLINE',
      });
    });

    it('分类名用 include 取（无 N+1）', async () => {
      const { prisma, service } = makeService();

      await service.search('少年', null, asQuery({ q: '少年' }));

      expect(argOf(prisma.drama.findMany).include).toEqual({
        category: { select: { name: true } },
      });
    });

    it('BLOCK 判定拿到的是**截断后**的关键词', async () => {
      const { sensitive, service } = makeService();
      const long = 'x'.repeat(80);

      await service.search(long, null, asQuery({ q: long }));

      expect(sensitive.isBlocked).toHaveBeenCalledWith('x'.repeat(50));
    });
  });

  describe('排序与分页', () => {
    it('⚠️ 三档排序端到端：完全匹配 > 前缀匹配 > 播放量倒序', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([
        dramaRow({ id: 1, title: '少年派', playCount: 5000 }), // 前缀
        dramaRow({ id: 2, title: '少年', playCount: 1 }), // 完全
        dramaRow({ id: 3, title: '热血少年', playCount: 9999 }), // 仅包含
        dramaRow({ id: 4, title: '少年歌行', playCount: 8000 }), // 前缀
      ]);

      const out = await service.search('少年', null, asQuery({ q: '少年' }));

      expect(out.list.map((d) => d.id)).toEqual([2, 4, 1, 3]);
    });

    it('同档按 playCount DESC，再按 id DESC', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([
        dramaRow({ id: 1, title: '少年A', playCount: 10 }),
        dramaRow({ id: 2, title: '少年B', playCount: 10 }),
        dramaRow({ id: 3, title: '少年C', playCount: 99 }),
      ]);

      const out = await service.search('少年', null, asQuery({ q: '少年' }));

      expect(out.list.map((d) => d.id)).toEqual([3, 2, 1]);
    });

    it('分页：total 是**匹配总数**（不是本页条数），list 是排序后的切片；**无 totalPages**', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue(
        Array.from({ length: 5 }, (_, i) =>
          dramaRow({ id: i + 1, title: `少年${i + 1}`, playCount: 5 - i }),
        ),
      );

      const out = await service.search(
        '少年',
        null,
        asQuery({ q: '少年', page: '2', pageSize: '2' }),
      );

      expect(out.total).toBe(5);
      expect(out.page).toBe(2);
      expect(out.pageSize).toBe(2);
      // 排序后 id 顺序 = [1,2,3,4,5]（playCount 递减），第 2 页是 3、4
      expect(out.list.map((d) => d.id)).toEqual([3, 4]);
      expect(out).not.toHaveProperty('totalPages');
    });

    it('越界 page → 空列表 + 回显请求值（夹取口径，不报错）', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([dramaRow({ id: 1 })]);

      const out = await service.search(
        '少年',
        null,
        asQuery({ q: '少年', page: '999' }),
      );

      expect(out.list).toEqual([]);
      expect(out.total).toBe(1);
      expect(out.page).toBe(999);
    });

    it('卡片字段与 c03 `DramaCardVo` 同构（不多不少），cover 是签名绝对 URL', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([dramaRow({ id: 9 })]);

      const out = await service.search('少年', null, asQuery({ q: '少年' }));

      expect(out.list[0]).toEqual({
        id: 9,
        title: '你好少年',
        cover: signedCover('cover/1/pic.jpg'),
        description: '一个少年的故事',
        categoryName: '都市',
        totalEpisodes: 12,
        freeEpisodeCount: 2,
        playCount: 100,
        favoriteCount: 3,
        likeCount: 4,
        finishStatus: 'ONGOING',
      });
      expect(out.list[0]!.cover).toMatch(/^https:\/\//);
    });

    it('空封面（`\'\'`）→ `null`，不给空字符串', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([dramaRow({ cover: '' })]);

      const out = await service.search('少年', null, asQuery({ q: '少年' }));

      expect(out.list[0]!.cover).toBeNull();
    });
  });

  describe('搜索历史写入', () => {
    it('⚠️ 未登录 → **不写历史**（可搜）', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([dramaRow({ id: 1 })]);

      const out = await service.search('少年', null, asQuery({ q: '少年' }));

      expect(out.total).toBe(1);
      expect(prisma.searchHistory.create).not.toHaveBeenCalled();
      expect(prisma.searchHistory.deleteMany).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('已登录 → 先删后插（去重），关键词已 trim 且截断', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([dramaRow({ id: 1 })]);

      await service.search('  少年  ', currentUser(42), asQuery({ q: '少年' }));

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.searchHistory.deleteMany).toHaveBeenCalledWith({
        where: { userId: 42, keyword: '少年' },
      });
      expect(prisma.searchHistory.create).toHaveBeenCalledWith({
        data: { userId: 42, keyword: '少年' },
      });
    });

    it('⚠️ 搜到 0 条**也**记历史（只有空词/纯符号/BLOCK 不记）', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([]);

      const out = await service.search('不存在的剧', currentUser(), asQuery({ q: '不存在的剧' }));

      expect(out.total).toBe(0);
      expect(prisma.searchHistory.create).toHaveBeenCalledTimes(1);
    });

    it('⚠️ 超过 20 条时**删最旧**（skip: 20 的 id 全删），不是拒绝写入', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([]);
      prisma.searchHistory.findMany.mockResolvedValueOnce([
        { id: 101 },
        { id: 102 },
      ]);

      await service.search('少年', currentUser(42), asQuery({ q: '少年' }));

      // 裁剪查询：按 createdAt DESC + id DESC，跳掉最新 20 条
      expect(argOf(prisma.searchHistory.findMany)).toEqual({
        where: { userId: 42 },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: SEARCH_HISTORY_LIMIT,
        select: { id: true },
      });
      // 第 21 条起被删
      expect(prisma.searchHistory.deleteMany).toHaveBeenLastCalledWith({
        where: { id: { in: [101, 102] } },
      });
    });

    it('第 21 条不存在时不发多余的删除请求', async () => {
      const { prisma, service } = makeService();
      prisma.drama.findMany.mockResolvedValue([]);
      prisma.searchHistory.findMany.mockResolvedValueOnce([]);

      await service.search('少年', currentUser(42), asQuery({ q: '少年' }));

      // 只有去重那一次 deleteMany（在事务里），没有裁剪用的第二次
      expect(prisma.searchHistory.deleteMany).toHaveBeenCalledTimes(1);
    });
  });
});

// ────────────────────────── 热搜词 ──────────────────────────

describe('SearchService.listHotWords', () => {
  it('只取 ENABLED，排序 sort ASC, id ASC，字段只有 word/sort', async () => {
    const { prisma, service } = makeService();
    prisma.searchHotWord.findMany.mockResolvedValueOnce([
      { word: '都市逆袭', sort: 0 },
      { word: '甜宠', sort: 1 },
    ]);

    const out = await service.listHotWords();

    expect(argOf(prisma.searchHotWord.findMany)).toEqual({
      where: { status: 'ENABLED' },
      orderBy: [{ sort: 'asc' }, { id: 'asc' }],
      select: { word: true, sort: true },
    });
    expect(out).toEqual([
      { word: '都市逆袭', sort: 0 },
      { word: '甜宠', sort: 1 },
    ]);
    // ⚠️ 不返回 id / status / createdAt
    expect(Object.keys(out[0]!)).toEqual(['word', 'sort']);
  });

  it('没有热搜词 → `[]`（不是 null）', async () => {
    const { service } = makeService();
    await expect(service.listHotWords()).resolves.toEqual([]);
  });
});

// ────────────────────────── 搜索历史 ──────────────────────────

describe('SearchService.listHistory', () => {
  it('按 userId 过滤、createdAt DESC + id DESC 兜底、最多 20 条、**不返回 userId**', async () => {
    const { prisma, service } = makeService();
    const createdAt = new Date('2026-10-05T08:30:00.000Z');
    prisma.searchHistory.findMany.mockResolvedValueOnce([
      { id: 12, keyword: '逆袭', createdAt },
    ]);

    const out = await service.listHistory(42);

    expect(argOf(prisma.searchHistory.findMany)).toEqual({
      where: { userId: 42 },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: SEARCH_HISTORY_LIMIT,
      select: { id: true, keyword: true, createdAt: true },
    });
    expect(out).toEqual([{ id: 12, keyword: '逆袭', createdAt }]);
    expect(Object.keys(out[0]!)).toEqual(['id', 'keyword', 'createdAt']);
    expect(out[0]).not.toHaveProperty('userId');
  });

  it('没有历史 → `[]`（空数组，不是 null）', async () => {
    const { service } = makeService();
    await expect(service.listHistory(42)).resolves.toEqual([]);
  });
});

describe('SearchService.clearHistory', () => {
  it('只删自己的（where 带 userId），返回 { ok: true }', async () => {
    const { prisma, service } = makeService();

    await expect(service.clearHistory(42)).resolves.toEqual({ ok: true });

    expect(prisma.searchHistory.deleteMany).toHaveBeenCalledWith({
      where: { userId: 42 },
    });
  });

  it('幂等：本来就没有历史也成功', async () => {
    const { prisma, service } = makeService();
    prisma.searchHistory.deleteMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.clearHistory(42)).resolves.toEqual({ ok: true });
  });
});
