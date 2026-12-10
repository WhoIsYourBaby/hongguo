import { Injectable } from '@nestjs/common';

import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { pageResult } from '../../../common/dto/pagination.dto.js';
import {
  isForeignKeyViolation,
  isNotFound,
  isUniqueViolation,
} from '../../../common/prisma-error.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { EnabledStatus } from '../../../generated/prisma/enums.js';
import type {
  CreateCategoryDto,
  CreateTagDto,
  ListTaxonomyDto,
  UpdateCategoryDto,
  UpdateTagDto,
} from './dto/taxonomy.dto.js';

/**
 * 分类 / 标签维护（`b03-content` 批 3）。
 *
 * 这两张表是**纯运营配置**，不涉及内容生产，所以 ADMIN 也能写
 * （与「建剧/传片」不同，它不破坏审核的职责分离）。
 *
 * ---
 *
 * ## ⚠️ 三条容易做错的规则
 *
 * ### 1. 删除保护的两个方向**不一样**，理由也必须分开写
 *
 * | 关系 | 实测 `onDelete` | 不校验会怎样 |
 * |---|---|---|
 * | `drama.category_id` → `category` | **`SET NULL`** | 剧的分类被**静默清空**，不报错 |
 * | `drama_tag.tag_id` → `tag` | **`RESTRICT`** | 删标签直接 `P2003` → **`90002` + HTTP 500** |
 *
 * 一个静默、一个报 500，但**规则是同一条**：被引用就不许删（`20408`）。
 * 尤其**不能**因为 `category` 是 `SET NULL` 就以为「删了也没事」——
 * 剧的分类被清空后，那部剧就再也提交不了审核（`20407` 要求分类非空），
 * 而它可能已经上线、改不了分类。**正因为它静默，这个显式校验才是唯一防线。**
 *
 * ### 2. 重名必须自己查，不能靠数据库
 *
 * `tag.name` 有 `@unique`，撞了是 `P2002` → `90001` + HTTP 500；
 * 而 `category.name` **一个约束都没有** —— 两个同名分类在 C 端就是两个
 * 一模一样的 tab。两边都靠 Service 显式查重，统一抛 `20419`。
 *
 * ### 3. `status` 是**软下线**，不是装饰
 *
 * 被引用的分类永远删不掉（上面第 1 条），而**已上线剧的 `categoryId`
 * 不可编辑**（§5.1 矩阵），所以那些引用**不会随时间消失**。
 * 于是 `status = DISABLED` 就成了唯一能让一个分类从 C 端消失的手段。
 * 少了它，运营面对一个用过的分类将无路可走。
 *
 * ⚠️ **`sort` 的方向与 `drama.sort` 相反**，别抄错：
 * 本表的 `sort` 是**展示位**（**升序**，小的在前，与 `seed.ts` 里
 * 都市=0、年代=9 的意图一致）；`drama.sort` 是**推荐加权**（降序，大的在前）。
 */
@Injectable()
export class AdminTaxonomyService {
  constructor(private readonly prisma: PrismaService) {}

  // ══════════════════════════ 分类 ══════════════════════════

  async listCategories(query: ListTaxonomyDto): Promise<PageResult<CategoryVo>> {
    const where = {
      ...(query.keyword ? { name: { contains: query.keyword } } : {}),
      ...(query.status ? { status: query.status } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.category.findMany({
        where,
        // ⚠️ **升序** —— 与 `drama.sort` 的降序相反，见类注释
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        skip: query.skip,
        take: query.take,
        // 引用数直接给出来：运营在点「删除」之前就能看到会失败，
        // 而不是先撞一次 20408 再回来查
        include: { _count: { select: { dramas: true } } },
      }),
      this.prisma.category.count({ where }),
    ]);

    return pageResult(
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        icon: r.icon,
        sort: r.sort,
        status: r.status,
        dramaCount: r._count.dramas,
        createdAt: r.createdAt,
      })),
      total,
      query,
    );
  }

  async createCategory(dto: CreateCategoryDto): Promise<CategoryVo> {
    const name = normalizeName(dto.name);
    await this.assertNameFree('category', name);

    const row = await this.writeWithDuplicateGuard(() =>
      this.prisma.category.create({
        data: {
          name,
          icon: dto.icon ?? null,
          ...(dto.sort !== undefined ? { sort: dto.sort } : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
        },
      }),
    );
    return { ...toCategoryVo(row), dramaCount: 0 };
  }

  async updateCategory(id: number, dto: UpdateCategoryDto): Promise<CategoryVo> {
    const current = await this.prisma.category.findUnique({ where: { id } });
    if (!current) {
      throw new BizException(EC.DRAMA_TAXONOMY_INVALID, `分类不存在：${id}`);
    }

    let name: string | undefined;
    if (dto.name !== undefined) {
      name = normalizeName(dto.name);
      // ⚠️ 必须**排除自己** —— 改 icon 时把 name 原样回传是常见的前端行为，
      //    不排除的话「保存」会撞上自己的名字 → 20419，运营莫名其妙
      await this.assertNameFree('category', name, id);
    }

    const row = await this.writeOrNotFound(() =>
      this.writeWithDuplicateGuard(() =>
        this.prisma.category.update({
          where: { id },
          data: {
            ...(name !== undefined ? { name } : {}),
            ...(dto.icon !== undefined ? { icon: dto.icon } : {}),
            ...(dto.sort !== undefined ? { sort: dto.sort } : {}),
            ...(dto.status !== undefined ? { status: dto.status } : {}),
          },
        }),
      ),
    );

    const dramaCount = await this.prisma.drama.count({ where: { categoryId: id } });
    return { ...toCategoryVo(row), dramaCount };
  }

  /**
   * 删除分类。**被任何剧引用就拒绝**（`20408`）。
   *
   * ⚠️ 这里**不能**依赖数据库：`drama.category_id` 是 `SET NULL`，
   * 直接删会**静默**把剧的分类清空 —— 那些剧从此提交不了审核（`20407`），
   * 而其中「曾经上线过」的剧连分类都改不了（§5.1 矩阵）。
   */
  async deleteCategory(id: number): Promise<void> {
    const current = await this.prisma.category.findUnique({ where: { id } });
    if (!current) {
      throw new BizException(EC.DRAMA_TAXONOMY_INVALID, `分类不存在：${id}`);
    }

    // ⚠️ **必须在一个事务里「先锁行、再数引用、后删除」。**
    //
    //    分成两次独立往返的话有一个**静默丢数据**的窗口：运营 A 删一个
    //    "当前无引用"的分类，运营 B 同时把该分类挂到一部 DRAFT 剧上 ——
    //    A 的 `count` 读到 0，B 的 `update` 先提交，A 的 `DELETE` 随后执行；
    //    `drama.category_id` 是 `ON DELETE SET NULL`，删除**成功**，
    //    那部剧的分类被**静默清空**，之后它提交不了审核（`20407`），
    //    而运营看不到任何线索。
    //
    //    `SELECT ... FOR UPDATE` 锁住这一行后，并发的 `drama` 插入/更新
    //    在**外键检查时需要对父行加共享锁**，会被阻塞到本事务结束 ——
    //    窗口就此关闭。这是标签侧不需要的（那边 `RESTRICT` 会直接报错，
    //    有 `P2003` 兜底翻译成 `20408`），而分类侧**数据库根本不会报错**。
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM category WHERE id = ${id} FOR UPDATE`;

      const used = await tx.drama.count({ where: { categoryId: id } });
      if (used > 0) {
        throw new BizException(
          EC.CATEGORY_IN_USE,
          `该分类下仍有 ${used} 部剧，无法删除；如需下线请改为「禁用」`,
        );
      }

      await this.writeOrNotFound(() => tx.category.delete({ where: { id } }));
    });
  }

  // ══════════════════════════ 标签 ══════════════════════════

  async listTags(query: ListTaxonomyDto): Promise<PageResult<TagVo>> {
    const where = {
      ...(query.keyword ? { name: { contains: query.keyword } } : {}),
      ...(query.status ? { status: query.status } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.tag.findMany({
        where,
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        skip: query.skip,
        take: query.take,
        include: { _count: { select: { dramas: true } } },
      }),
      this.prisma.tag.count({ where }),
    ]);

    return pageResult(
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        sort: r.sort,
        status: r.status,
        dramaCount: r._count.dramas,
        createdAt: r.createdAt,
      })),
      total,
      query,
    );
  }

  async createTag(dto: CreateTagDto): Promise<TagVo> {
    const name = normalizeName(dto.name);
    await this.assertNameFree('tag', name);

    const row = await this.writeWithDuplicateGuard(() =>
      this.prisma.tag.create({
        data: {
          name,
          ...(dto.sort !== undefined ? { sort: dto.sort } : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
        },
      }),
    );
    return { ...toTagVo(row), dramaCount: 0 };
  }

  async updateTag(id: number, dto: UpdateTagDto): Promise<TagVo> {
    const current = await this.prisma.tag.findUnique({ where: { id } });
    if (!current) {
      throw new BizException(EC.DRAMA_TAXONOMY_INVALID, `标签不存在：${id}`);
    }

    let name: string | undefined;
    if (dto.name !== undefined) {
      name = normalizeName(dto.name);
      await this.assertNameFree('tag', name, id);
    }

    const row = await this.writeOrNotFound(() =>
      this.writeWithDuplicateGuard(() =>
        this.prisma.tag.update({
          where: { id },
          data: {
            ...(name !== undefined ? { name } : {}),
            ...(dto.sort !== undefined ? { sort: dto.sort } : {}),
            ...(dto.status !== undefined ? { status: dto.status } : {}),
          },
        }),
      ),
    );

    const dramaCount = await this.prisma.dramaTag.count({ where: { tagId: id } });
    return { ...toTagVo(row), dramaCount };
  }

  /**
   * 删除标签。**被任何剧引用就拒绝**（`20408`）。
   *
   * ⚠️ `drama_tag.tag_id` 是 `RESTRICT` —— 即使漏了这道校验，
   * 数据库也只是抛 `P2003`，会被全局过滤器压成 **`90002` + HTTP 500**
   * （「数据库操作异常」），运营只会以为系统坏了。所以下面的 catch
   * 把并发窗口里漏出来的 `P2003` 也翻译成 `20408`。
   */
  async deleteTag(id: number): Promise<void> {
    const current = await this.prisma.tag.findUnique({ where: { id } });
    if (!current) {
      throw new BizException(EC.DRAMA_TAXONOMY_INVALID, `标签不存在：${id}`);
    }

    const used = await this.prisma.dramaTag.count({ where: { tagId: id } });
    if (used > 0) {
      throw new BizException(
        EC.CATEGORY_IN_USE,
        `该标签下仍有 ${used} 部剧，无法删除；如需下线请改为「禁用」`,
      );
    }

    try {
      // ⚠️ 两层：`writeOrNotFound` 管「这行已被别人删了」（`P2025`），
      //    `isForeignKeyViolation` 管「校验之后被别人挂上了引用」（`P2003`）
      await this.writeOrNotFound(() => this.prisma.tag.delete({ where: { id } }));
    } catch (e) {
      // 校验与删除之间被并发挂上了引用 —— `RESTRICT` 会拒绝，这里翻译成业务码
      if (isForeignKeyViolation(e)) {
        throw new BizException(EC.CATEGORY_IN_USE, '该标签已被引用，无法删除');
      }
      throw e;
    }
  }

  // ══════════════════════════ 内部 ══════════════════════════

  /**
   * 名称查重。**必须走数据库比较，不能在 JS 里比**。
   *
   * ⚠️ MySQL 的 `VARCHAR` 比较是 **PAD SPACE** 的：`'甜宠'` 与 `'甜宠 '`
   * 在 SQL 里**相等**，在 JS 里不相等。我们自己先 `trim()` 归一，
   * 再用 Prisma 的 `=` 查（它生成的正是 SQL 的 `=`），两边语义才对齐。
   * 否则会出现「查重放过、插入撞 unique → `90001` + 500」的诡异现象。
   */
  private async assertNameFree(
    table: 'category' | 'tag',
    name: string,
    excludeId?: number,
  ): Promise<void> {
    const where = {
      name,
      ...(excludeId !== undefined ? { id: { not: excludeId } } : {}),
    };
    const found =
      table === 'category'
        ? await this.prisma.category.findFirst({ where, select: { id: true } })
        : await this.prisma.tag.findFirst({ where, select: { id: true } });

    if (found) {
      throw new BizException(EC.TAXONOMY_NAME_DUPLICATED, `名称已存在：${name}`);
    }
  }

  /**
   * 把 Prisma 的 `P2025`（记录不存在）映射成 `20418`。
   *
   * ⚠️ 与 `AdminContentService.writeOrNotFound` 同构。上面每个方法都先
   * `findUnique` 确认存在，但那与真正的 `update` / `delete` 之间隔着一次
   * 数据库往返 —— 两个管理员同时操作时，后者可能已被删掉。
   * 不翻译就是 `90002` + HTTP 500，而正确答案是「分类/标签不存在」。
   */
  private async writeOrNotFound<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (isNotFound(e)) {
        throw new BizException(EC.DRAMA_TAXONOMY_INVALID);
      }
      throw e;
    }
  }

  /**
   * 把并发窗口里漏出来的唯一键冲突翻译成 `20419`。
   *
   * 查重与写入之间是**两次数据库往返**，两个管理员同时提交同名时，
   * 双方都能通过查重，随后其中一个撞 `P2002`。不翻译的话它是
   * `90001` + HTTP 500，而正确答案是「名称已存在」。
   */
  private async writeWithDuplicateGuard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new BizException(EC.TAXONOMY_NAME_DUPLICATED);
      }
      throw e;
    }
  }
}

// ────────────────────────── 内部类型与映射 ──────────────────────────

interface CategoryRow {
  id: number;
  name: string;
  icon: string | null;
  sort: number;
  status: EnabledStatus;
  createdAt: Date;
}

interface TagRow {
  id: number;
  name: string;
  sort: number;
  status: EnabledStatus;
  createdAt: Date;
}

export interface CategoryVo {
  id: number;
  name: string;
  icon: string | null;
  sort: number;
  status: EnabledStatus;
  /**
   * 引用该分类的剧数。
   *
   * ⚠️ **`> 0` 就意味着删不掉**（`20408`）—— 提前给出来，运营点删除前
   * 就知道结果，而不是先失败一次。删掉之后这个数会变成 0。
   */
  dramaCount: number;
  createdAt: Date;
}

export interface TagVo {
  id: number;
  name: string;
  sort: number;
  status: EnabledStatus;
  /** 引用该标签的剧数。`> 0` 即删不掉（`20408`） */
  dramaCount: number;
  createdAt: Date;
}

function toCategoryVo(r: CategoryRow): Omit<CategoryVo, 'dramaCount'> {
  return {
    id: r.id,
    name: r.name,
    icon: r.icon,
    sort: r.sort,
    status: r.status,
    createdAt: r.createdAt,
  };
}

function toTagVo(r: TagRow): Omit<TagVo, 'dramaCount'> {
  return {
    id: r.id,
    name: r.name,
    sort: r.sort,
    status: r.status,
    createdAt: r.createdAt,
  };
}

/**
 * 名称归一：去首尾空白。
 *
 * ⚠️ `trim()` 之后**可能是空串** —— DTO 的 `@Length(1, 32)` 放行 `'   '`
 * （它数的是字符数），只有这里能拦住。存进去的话 C 端会出现一个
 * 点不中、看不见的分类项。
 */
function normalizeName(raw: string): string {
  const name = raw.trim();
  if (name.length === 0) {
    // ⚠️ **HTTP 路径上不可达** —— 四个 name 字段的 DTO 都有 `@Trim()`
    //    （先于 `@Length` 执行），`'   '` 在管道里就变成 `''` 被
    //    `@Length(1, 32)` 拦成 `10001` + **HTTP 400**，请求到不了这里。
    //
    //    保留它是为了**直接注入 Service 的调用方**（单测就是这么做的）——
    //    那种情况下写入一个空名，会在 C 端产生一个看不见、点不中的分类项。
    //
    //    用了通用的 `10001` 而不是 b03 段的码：它在这一支只会以 HTTP 200
    //    出现（DTO 那一支才可能 400），两者不会同时被客户端看到。
    throw new BizException(EC.INVALID_PARAM, '名称不能为空白');
  }
  return name;
}
