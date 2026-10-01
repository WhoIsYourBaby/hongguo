import { describe, expect, it, vi } from 'vitest';

import { AdminTaxonomyService } from './admin-taxonomy.service.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import type { ListTaxonomyDto } from './dto/taxonomy.dto.js';

/**
 * `AdminTaxonomyService` 单测。
 *
 * ⚠️ **这里测的东西端到端很难测到**：
 *
 * 1. **删除保护的两条链理由不同** —— `category` 是 `SET NULL`（静默清空），
 *    `tag` 是 `RESTRICT`（`P2003` → 500）。走 API 时都返回 `20408`，
 *    分不出「校验生效」还是「数据库兜底」。**而 `category` 根本没有兜底**：
 *    少一次 `count`，删分类会静默成功并清空剧的分类。
 * 2. **并发窗口的兜底**（`P2002` / `P2003`）—— 要靠精确的竞态才能触发，
 *    端到端基本测不到。
 * 3. **列表的排序方向** —— 本表的 `sort` 是**升序**，而 `drama.sort` 是降序。
 *    抄错不会有任何报错，只是运营看到的顺序反了。
 */

interface FakeCategory {
  id: number;
  name: string;
  icon: string | null;
  sort: number;
  status: 'ENABLED' | 'DISABLED';
  createdAt: Date;
}

interface FakeTag {
  id: number;
  name: string;
  sort: number;
  status: 'ENABLED' | 'DISABLED';
  createdAt: Date;
}

const CREATED = new Date('2026-01-01T00:00:00Z');

function categoryRow(over: Partial<FakeCategory> = {}): FakeCategory {
  return {
    id: 1,
    name: '都市',
    icon: null,
    sort: 0,
    status: 'ENABLED',
    createdAt: CREATED,
    ...over,
  };
}

function tagRow(over: Partial<FakeTag> = {}): FakeTag {
  return {
    id: 5,
    name: '甜宠',
    sort: 0,
    status: 'ENABLED',
    createdAt: CREATED,
    ...over,
  };
}

function query(over: Partial<ListTaxonomyDto> = {}): ListTaxonomyDto {
  return {
    page: 1,
    pageSize: 20,
    skip: 0,
    take: 20,
    ...over,
  } as ListTaxonomyDto;
}

function makeService(
  opts: {
    category?: FakeCategory | null;
    tag?: FakeTag | null;
    /** 分类列表返回的行 */
    categories?: Array<FakeCategory & { _count: { dramas: number } }>;
    tags?: Array<FakeTag & { _count: { dramas: number } }>;
    /** 查重命中（返回非 null 即视为重名） */
    duplicate?: { id: number } | null;
    /** 引用该分类的剧数 */
    dramaUsingCategory?: number;
    /** 引用该标签的剧数 */
    dramaUsingTag?: number;
    /** 让 delete 抛出指定错误（测并发兜底） */
    deleteThrows?: unknown;
    /** 让 create 抛出指定错误（测并发兜底） */
    createThrows?: unknown;
    /** 让 update 抛出指定错误 */
    updateThrows?: unknown;
  } = {},
) {
  const categoryCreate = vi.fn(async (args: { data: Record<string, unknown> }) => {
    if (opts.createThrows) throw opts.createThrows;
    return categoryRow(args.data as Partial<FakeCategory>);
  });
  const categoryUpdate = vi.fn(async (args: { data: Record<string, unknown> }) => {
    if (opts.updateThrows) throw opts.updateThrows;
    return categoryRow({ ...opts.category, ...(args.data as Partial<FakeCategory>) });
  });
  // ⚠️ 形参要声明出来 —— 事务里的 wrapper 会把它连入参一起调用，
  //    写成 0 参 `vi.fn(async () => …)` 会让下面的 `mock.calls[0]![0]`
  //    变成 `TS2493: Tuple type '[]' of length '0' has no element at index '0'`
  const categoryDelete = vi.fn(async (..._args: unknown[]) => {
    if (opts.deleteThrows) throw opts.deleteThrows;
    return categoryRow();
  });

  const tagCreate = vi.fn(async (args: { data: Record<string, unknown> }) => {
    if (opts.createThrows) throw opts.createThrows;
    return tagRow(args.data as Partial<FakeTag>);
  });
  const tagUpdate = vi.fn(async (args: { data: Record<string, unknown> }) => {
    if (opts.updateThrows) throw opts.updateThrows;
    return tagRow({ ...opts.tag, ...(args.data as Partial<FakeTag>) });
  });
  const tagDelete = vi.fn(async () => {
    if (opts.deleteThrows) throw opts.deleteThrows;
    return tagRow();
  });

  /** 事务内的调用顺序（删分类必须「先锁行 → 再数引用 → 后删除」） */
  const calls: string[] = [];

  const prisma = {
    category: {
      findMany: vi.fn(async () => opts.categories ?? []),
      count: vi.fn(async () => (opts.categories ?? []).length),
      findUnique: vi.fn(async () => opts.category ?? null),
      findFirst: vi.fn(async () => opts.duplicate ?? null),
      create: categoryCreate,
      update: categoryUpdate,
      delete: categoryDelete,
    },
    tag: {
      findMany: vi.fn(async () => opts.tags ?? []),
      count: vi.fn(async () => (opts.tags ?? []).length),
      findUnique: vi.fn(async () => opts.tag ?? null),
      findFirst: vi.fn(async () => opts.duplicate ?? null),
      create: tagCreate,
      update: tagUpdate,
      delete: tagDelete,
    },
    drama: {
      count: vi.fn(async () => opts.dramaUsingCategory ?? 0),
    },
    dramaTag: {
      count: vi.fn(async () => opts.dramaUsingTag ?? 0),
    },
    // ⚠️ 删分类走**交互式事务**（先 `SELECT ... FOR UPDATE` 锁行再数引用，
    //    见 `deleteCategory` 的注释），所以这个 mock 必须把同一个 tx
    //    透传给回调，否则测不到真实的删除路径
    $transaction: vi.fn(
      async (fn: (t: unknown) => Promise<unknown>) => {
        const tx = {
          $queryRaw: vi.fn(async () => {
            calls.push('lock');
            return [{ id: opts.category?.id ?? 1 }];
          }),
          category: {
            delete: vi.fn(async (args: unknown) => {
              calls.push('delete');
              return categoryDelete(args);
            }),
          },
          drama: {
            count: vi.fn(async () => {
              calls.push('count');
              return opts.dramaUsingCategory ?? 0;
            }),
          },
        };
        return fn(tx);
      },
    ),
  } as unknown as PrismaService;

  return {
    service: new AdminTaxonomyService(prisma),
    calls,
    categoryCreate,
    categoryUpdate,
    categoryDelete,
    tagCreate,
    tagUpdate,
    tagDelete,
  };
}

/**
 * 断言抛出的业务码。
 *
 * ⚠️ **只调用被测函数一次** —— 写成两条 `await expect(fn()).rejects.…`
 * 会把它跑两遍。对这些纯校验函数无害，但换成有副作用的函数就会骗人。
 */
async function expectCode(fn: () => Promise<unknown>, code: number): Promise<void> {
  const error = await fn().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, '应当抛错').toBeInstanceOf(BizException);
  expect(error).toMatchObject({ code });
}

describe('AdminTaxonomyService', () => {
  // ══════════════════════════ 删除保护 ══════════════════════════

  describe('⚠️ 删除保护：被引用就拒绝（20408）', () => {
    it('⚠️ 分类下有剧 → `20408`，**且没有真的删**', async () => {
      // ⚠️ 这条的关键在第二个断言：`drama.category_id` 是 `SET NULL`，
      //    如果实现里少了 `count` 这一道，delete 会**成功**并把剧的分类
      //    静默清空 —— 只断言「抛了 20408」是不够的，必须证明没删成。
      const { service, categoryDelete } = makeService({
        category: categoryRow(),
        dramaUsingCategory: 3,
      });

      await expectCode(() => service.deleteCategory(1), EC.CATEGORY_IN_USE);
      expect(categoryDelete).not.toHaveBeenCalled();
    });

    it('⚠️ 删分类的顺序必须是「**先锁行 → 再数引用 → 后删除**」', async () => {
      // ⚠️ 这三步**必须在同一个事务里、且顺序不能换**。
      //
      //    分成两次独立往返有一个**静默丢数据**的窗口：A 删一个"当前无引用"
      //    的分类，B 同时把该分类挂到一部 DRAFT 剧上 —— A 的 `count` 读到 0，
      //    B 先提交，A 的 `DELETE` 随后执行；`category_id` 是 `SET NULL`，
      //    删除**成功**，那部剧的分类被静默清空（之后它提交不了审核 20407），
      //    而运营看不到任何线索。
      //
      //    ⚠️ 这条只能钉住**结构**，钉不住竞态本身 —— 单测的 mock 不还原
      //    InnoDB 的锁语义。但它能挡住"把锁删掉""把顺序调换"这类回归。
      const { service, calls } = makeService({
        category: categoryRow(),
        dramaUsingCategory: 0,
      });

      await service.deleteCategory(1);
      expect(calls).toEqual(['lock', 'count', 'delete']);
    });

    it('⚠️ 有引用时**不许走到删除**（锁了行也要拦住）', async () => {
      const { service, calls, categoryDelete } = makeService({
        category: categoryRow(),
        dramaUsingCategory: 2,
      });

      await expectCode(() => service.deleteCategory(1), EC.CATEGORY_IN_USE);
      expect(calls).toEqual(['lock', 'count']);
      expect(categoryDelete).not.toHaveBeenCalled();
    });

    it('分类没有剧引用 → 删除成功', async () => {
      const { service, categoryDelete } = makeService({
        category: categoryRow(),
        dramaUsingCategory: 0,
      });

      await service.deleteCategory(1);
      expect(categoryDelete).toHaveBeenCalledWith({ where: { id: 1 } });
    });

    it('⚠️ 标签被引用 → `20408`，**且没有真的删**', async () => {
      // `drama_tag.tag_id` 是 RESTRICT：漏了这道校验会撞 P2003 → 90002 + 500
      const { service, tagDelete } = makeService({
        tag: tagRow(),
        dramaUsingTag: 2,
      });

      await expectCode(() => service.deleteTag(5), EC.CATEGORY_IN_USE);
      expect(tagDelete).not.toHaveBeenCalled();
    });

    it('标签没有引用 → 删除成功', async () => {
      const { service, tagDelete } = makeService({
        tag: tagRow(),
        dramaUsingTag: 0,
      });

      await service.deleteTag(5);
      expect(tagDelete).toHaveBeenCalledWith({ where: { id: 5 } });
    });

    it('⚠️ 并发窗口：删除时撞 `P2003` 外键 → 翻译成 `20408`（不是 500）', async () => {
      // 校验与删除之间被并发挂上了引用。不翻译的话是 `90002` + HTTP 500
      const { service } = makeService({
        tag: tagRow(),
        dramaUsingTag: 0,
        deleteThrows: { code: 'P2003', message: 'fk constraint fails' },
      });

      await expectCode(() => service.deleteTag(5), EC.CATEGORY_IN_USE);
    });

    it('删除不存在的分类 → `20418`', async () => {
      const { service, categoryDelete } = makeService({ category: null });
      await expectCode(() => service.deleteCategory(999), EC.DRAMA_TAXONOMY_INVALID);
      expect(categoryDelete).not.toHaveBeenCalled();
    });

    it('删除不存在的标签 → `20418`', async () => {
      const { service, tagDelete } = makeService({ tag: null });
      await expectCode(() => service.deleteTag(999), EC.DRAMA_TAXONOMY_INVALID);
      expect(tagDelete).not.toHaveBeenCalled();
    });
  });

  // ══════════════════════════ 重名 ══════════════════════════

  describe('⚠️ 重名（20419）—— 不能靠数据库', () => {
    it('创建分类重名 → `20419`，且没有写库', async () => {
      // `category.name` **一个约束都没有**，数据库不会拦
      const { service, categoryCreate } = makeService({ duplicate: { id: 9 } });
      await expectCode(
        () => service.createCategory({ name: '都市' }),
        EC.TAXONOMY_NAME_DUPLICATED,
      );
      expect(categoryCreate).not.toHaveBeenCalled();
    });

    it('创建标签重名 → `20419`，且没有写库', async () => {
      // `tag.name` 有 unique，但撞了是 P2002 → 90001 + 500，也不是可读错误
      const { service, tagCreate } = makeService({ duplicate: { id: 9 } });
      await expectCode(
        () => service.createTag({ name: '甜宠' }),
        EC.TAXONOMY_NAME_DUPLICATED,
      );
      expect(tagCreate).not.toHaveBeenCalled();
    });

    it('⚠️ 更新时重名 → `20419`，且查重**排除自己**', async () => {
      // 改 icon 时把 name 原样回传是常见的前端行为；
      // 不排除自己的话「保存」会撞上自己的名字
      // ⚠️ 形参要声明 —— 下面要读 `mock.calls[0]![0]` 断言 where 的内容，
      //    写成 0 参 mock 会得到 `TS2493: Tuple type '[]' of length '0'`
      const findFirst = vi.fn(async (..._args: unknown[]) => null);
      const prisma = {
        category: {
          findUnique: vi.fn(async () => categoryRow()),
          findFirst,
          update: vi.fn(async () => categoryRow()),
        },
        drama: { count: vi.fn(async () => 0) },
      } as unknown as PrismaService;

      await new AdminTaxonomyService(prisma).updateCategory(1, { name: '都市' });

      const where = findFirst.mock.calls[0]![0] as { where: Record<string, unknown> };
      expect(where.where).toMatchObject({ name: '都市', id: { not: 1 } });
    });

    it('⚠️ 并发窗口：写入撞 `P2002` → 翻译成 `20419`（不是 90001）', async () => {
      // 查重与写入是两次往返：两个管理员同时提交同名时，双方都能通过查重，
      // 随后其中一个撞唯一键。不翻译的话它是 `90001` + HTTP 500，
      // 而正确答案是「名称已存在」—— 客户端重试一次就好
      const { service } = makeService({
        duplicate: null,
        createThrows: { code: 'P2002', message: 'unique constraint' },
      });

      await expectCode(
        () => service.createTag({ name: '甜宠' }),
        EC.TAXONOMY_NAME_DUPLICATED,
      );
    });

    it('⚠️ `P2002` 之外的错误**原样抛出**（不吞成 20419）', async () => {
      // 兜底只能是「唯一键」这一种。如果连超时、连接断开都吞成「名称已存在」，
      // 运营会去改一个根本没问题名字，而真正的问题被掩盖
      const { service } = makeService({
        duplicate: null,
        createThrows: { code: 'P2024', message: 'pool timeout' },
      });

      await expect(service.createTag({ name: '甜宠' })).rejects.toMatchObject({
        code: 'P2024',
      });
    });
  });

  // ══════════════════════════ 名称归一 ══════════════════════════

  describe('名称归一（trim）', () => {
    it('⚠️ 存库前 trim —— MySQL 的 `VARCHAR` 比较是 PAD SPACE 的', async () => {
      // `'甜宠 '` 与 `'甜宠'` 在 SQL 里相等、在 JS 里不等。
      // 不归一的话，「查重放过、插入撞 unique」就会出现在生产里
      const { service, categoryCreate } = makeService();
      await service.createCategory({ name: '  都市  ' });

      const data = (categoryCreate.mock.calls[0]![0] as { data: { name: string } }).data;
      expect(data.name).toBe('都市');
    });

    it('⚠️ 全是空白 → `10001`（DTO 的 `@Length` 数的是字符数，拦不住）', async () => {
      const { service, categoryCreate } = makeService();
      await expectCode(() => service.createCategory({ name: '   ' }), EC.INVALID_PARAM);
      expect(categoryCreate).not.toHaveBeenCalled();
    });

    it('标签同样归一', async () => {
      const { service, tagCreate } = makeService();
      await service.createTag({ name: ' 甜宠 ' });
      const data = (tagCreate.mock.calls[0]![0] as { data: { name: string } }).data;
      expect(data.name).toBe('甜宠');
    });
  });

  // ══════════════════════════ 列表排序 ══════════════════════════

  describe('⚠️ 列表排序：本表的 sort 是**升序**', () => {
    it('分类列表按 `sort ASC`（与 `drama.sort` 的**降序相反**）', async () => {
      // 本表的 sort 是「展示位」（小的在前，与 seed.ts 都市=0 一致）；
      // drama.sort 是「推荐加权」（大的在前）。抄错不会报错，只是顺序反了
      const { service } = makeService({ categories: [] });
      const prisma = (
        service as unknown as { prisma: { category: { findMany: ReturnType<typeof vi.fn> } } }
      ).prisma;
      await service.listCategories(query());

      const args = prisma.category.findMany.mock.calls[0]![0] as {
        orderBy: unknown;
      };
      expect(args.orderBy).toEqual([{ sort: 'asc' }, { id: 'asc' }]);
    });

    it('标签列表按 `sort ASC`', async () => {
      const { service } = makeService({ tags: [] });
      const prisma = (
        service as unknown as { prisma: { tag: { findMany: ReturnType<typeof vi.fn> } } }
      ).prisma;
      await service.listTags(query());

      const args = prisma.tag.findMany.mock.calls[0]![0] as { orderBy: unknown };
      expect(args.orderBy).toEqual([{ sort: 'asc' }, { id: 'asc' }]);
    });

    it('⚠️ 列表带上引用数 —— 运营点删除前就能看到会不会失败', async () => {
      const { service } = makeService({
        categories: [{ ...categoryRow(), _count: { dramas: 7 } }],
      });
      const r = await service.listCategories(query());
      expect(r.list[0]!.dramaCount).toBe(7);
    });

    it('⚠️ 不带 `status` 时返回**全部**（含 DISABLED）—— 管理端要能重新启用', async () => {
      const { service } = makeService();
      const prisma = (
        service as unknown as { prisma: { category: { findMany: ReturnType<typeof vi.fn> } } }
      ).prisma;
      await service.listCategories(query());

      const args = prisma.category.findMany.mock.calls[0]![0] as {
        where: Record<string, unknown>;
      };
      expect(args.where).not.toHaveProperty('status');
    });
  });

  // ══════════════════════════ 创建 / 更新 ══════════════════════════

  describe('创建与更新', () => {
    it('创建分类：`sort` / `status` 不传时不写进 data（走数据库默认值）', async () => {
      const { service, categoryCreate } = makeService();
      await service.createCategory({ name: '都市' });

      const data = (categoryCreate.mock.calls[0]![0] as { data: Record<string, unknown> })
        .data;
      expect(data).not.toHaveProperty('sort');
      expect(data).not.toHaveProperty('status');
      expect(data).toMatchObject({ name: '都市', icon: null });
    });

    it('创建时 `icon` 不传 → 落 null（不是 undefined）', async () => {
      const { service, categoryCreate } = makeService();
      await service.createCategory({ name: '都市' });
      const data = (categoryCreate.mock.calls[0]![0] as { data: Record<string, unknown> })
        .data;
      expect(data['icon']).toBeNull();
    });

    it('更新不存在的分类 → `20418`，且没有写库', async () => {
      const { service, categoryUpdate } = makeService({ category: null });
      await expectCode(
        () => service.updateCategory(999, { name: '新名' }),
        EC.DRAMA_TAXONOMY_INVALID,
      );
      expect(categoryUpdate).not.toHaveBeenCalled();
    });

    it('⚠️ 更新只写传了的字段（部分更新）', async () => {
      const { service, categoryUpdate } = makeService({ category: categoryRow() });
      await service.updateCategory(1, { sort: 5 });

      const data = (categoryUpdate.mock.calls[0]![0] as { data: Record<string, unknown> })
        .data;
      expect(data).toEqual({ sort: 5 });
      expect(data).not.toHaveProperty('name');
      expect(data).not.toHaveProperty('status');
    });

    it('⚠️ `status: DISABLED` 能被写进去 —— 这是被引用分类的唯一出路', async () => {
      // 删不掉（20408）时，运营只能禁用。少了对 status 的写入，
      // 一个用过的分类将永远无法从 C 端消失
      const { service, categoryUpdate } = makeService({ category: categoryRow() });
      await service.updateCategory(1, { status: 'DISABLED' });

      const data = (categoryUpdate.mock.calls[0]![0] as { data: Record<string, unknown> })
        .data;
      expect(data).toMatchObject({ status: 'DISABLED' });
    });

    it('⚠️ 并发窗口：`findUnique` 之后被删走 → `P2025` 翻译成 `20418`', async () => {
      // ⚠️ 两个管理员同时操作：A 删掉了分类，B 的页面还停在编辑弹窗、
      //    点保存。存在性检查通过，`update` 却撞上已被删的行 → `P2025`。
      //    不翻译就是 `90002`「数据库操作异常」+ HTTP 500
      const { service } = makeService({
        category: categoryRow(),
        updateThrows: { code: 'P2025', message: 'record not found' },
      });

      await expectCode(
        () => service.updateCategory(1, { sort: 3 }),
        EC.DRAMA_TAXONOMY_INVALID,
      );
    });

    it('⚠️ 并发窗口：删除时那行已不在 → `P2025` 翻译成 `20418`', async () => {
      const { service } = makeService({
        category: categoryRow(),
        dramaUsingCategory: 0,
        deleteThrows: { code: 'P2025', message: 'record not found' },
      });

      await expectCode(() => service.deleteCategory(1), EC.DRAMA_TAXONOMY_INVALID);
    });

    it('⚠️ `P2025` 之外的错误**原样抛出**（不吞成 20418）', async () => {
      const { service } = makeService({
        category: categoryRow(),
        updateThrows: { code: 'P2024', message: 'pool timeout' },
      });
      await expect(service.updateCategory(1, { sort: 3 })).rejects.toMatchObject({
        code: 'P2024',
      });
    });

    it('更新分类后返回的 `dramaCount` 是真实引用数', async () => {
      const { service } = makeService({
        category: categoryRow(),
        dramaUsingCategory: 4,
      });
      const vo = await service.updateCategory(1, { sort: 1 });
      expect(vo.dramaCount).toBe(4);
    });
  });
});
