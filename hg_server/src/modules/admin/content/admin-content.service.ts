import { Injectable } from '@nestjs/common';

import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { SysConfigService } from '../../../common/config/sys-config.service.js';
import { CosService } from '../../../common/storage/cos.service.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import {
  isNotFound,
  isUniqueViolation,
  retryOnConflict,
} from '../../../common/prisma-error.js';
import { pageResult, type PageResult } from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import type {
  AuditStatus,
  FinishStatus,
  MediaStatus,
  ShelfStatus,
} from '../../../generated/prisma/enums.js';
import { DramaStatusService, type Tx } from './drama-status.service.js';
import type {
  CreateDramaDto,
  CreateEpisodeDto,
  ListDramasDto,
  ListEpisodesDto,
  UpdateDramaDto,
  UpdateEpisodeDto,
} from './dto/content.dto.js';

/** `epNo` 分配的并发重试次数。3 个以上并发创建时一次预算不够（见 5.14） */
const EPNO_MAX_ATTEMPTS = 3;

export interface DramaVo {
  id: number;
  title: string;
  cover: string;
  description: string | null;
  categoryId: number | null;
  creatorId: number;
  auditStatus: AuditStatus;
  auditRemark: string | null;
  shelfStatus: ShelfStatus;
  finishStatus: FinishStatus;
  freeEpisodeCount: number;
  episodePriceCoin: number;
  totalEpisodes: number;
  playCount: number;
  likeCount: number;
  favoriteCount: number;
  commentCount: number;
  sort: number;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** 仅详情接口返回 */
  tagIds?: number[];
}

export interface EpisodeVo {
  id: number;
  dramaId: number;
  epNo: number;
  title: string | null;
  durationMs: number;
  videoUrl: string | null;
  /** BigInt 转出来的 number。**切片总量远小于 2^53**，转 number 安全 */
  videoSize: number;
  segmentCount: number;
  mediaStatus: MediaStatus;
  isFree: boolean;
  auditStatus: AuditStatus;
  auditRemark: string | null;
  shelfStatus: ShelfStatus;
  /**
   * 首次审核通过的时间；**从未播出过为 `null`**。
   *
   * ⚠️ 对外暴露它是有意的：客户端要能显示「这一集播出过、不能删」，
   * 而不是等点删除才拿到 `20413`。
   */
  approvedAt: Date | null;
  playCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * 内容管理（`b03-content`）。前缀 `/api/admin/content`。
 *
 * **批 1 范围**：剧 / 剧集的 CRUD、可编辑性矩阵（5.1）、归属隔离（5.3）、
 * 封面契约（5.3.1）、`recompute` 的落地点（5.15）。
 *
 * **尚未实现**（批 2，见 `docs/b03-content.md` §二）：
 * `submit` / `withdraw` / `shelf` / `sort` / `finish` / `free-episodes` /
 * `episodes/submit` / `reorder`。
 * 缺了它们不影响本批的自洽性 —— 本批只会把剧推向 `DRAFT`
 * （新建、加集、删集），不会推到任何需要审核才能离开的状态。
 */
@Injectable()
export class AdminContentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sysConfig: SysConfigService,
    private readonly cos: CosService,
    private readonly dramaStatus: DramaStatusService,
  ) {}

  // ══════════════════════════ 归属隔离（5.3）══════════════════════════

  /**
   * 归属条件。**合并进查询**，不是查出来再 `if` —— 后者容易在某个接口漏写。
   *
   * 超管得到空对象 = 不受限；创作者只能碰自己的。
   */
  private scopeWhere(admin: CurrentAdminEntity): { creatorId?: number } {
    return admin.role === AdminRole.CREATOR ? { creatorId: admin.id } : {};
  }

  /**
   * 加载剧并校验归属。
   *
   * ⚠️ 「不存在」与「不是你的」返回**同一个码**，不区分 ——
   * 否则能探测出别人有哪些剧 id。
   */
  private async loadOwnedDrama(admin: CurrentAdminEntity, id: number) {
    const drama = await this.prisma.drama.findFirst({
      where: { id, ...this.scopeWhere(admin) },
    });
    if (!drama) throw new BizException(EC.DRAMA_NOT_FOUND_OR_FORBIDDEN);
    return drama;
  }

  /**
   * 加载剧集并校验归属。
   *
   * ⚠️ **条件要穿过 `drama` 关系。** `PUT/DELETE /episodes/:id` 这类路径里
   * **没有 `dramaId`** —— `loadOwnedDrama` 覆盖不到它们，漏掉就是跨租户改写
   * （创作者 A 改、删、或把 B 的剧集推进审核队列）。
   */
  private async loadOwnedEpisode(admin: CurrentAdminEntity, id: number) {
    const ep = await this.prisma.dramaEpisode.findFirst({
      where: {
        id,
        drama: admin.role === AdminRole.CREATOR ? { creatorId: admin.id } : {},
      },
      include: {
        drama: {
          select: {
            id: true,
            auditStatus: true,
            freeEpisodeCount: true,
          },
        },
      },
    });
    if (!ep) throw new BizException(EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN);
    return ep;
  }

  // ══════════════════════════ 可编辑性（5.1）══════════════════════════

  /**
   * 剧的「内容字段」是否可编辑（`title` / `description` / `cover` /
   * `categoryId` / `tagIds`）。
   *
   * ⚠️ 判据是 `auditStatus ∈ {DRAFT, REJECTED}` —— **与 s01 的
   * `assertUploadable` 是同一句话**（见 5.1，那里有一张八行的对照表）。
   *
   * 逐条对上矩阵：`PENDING` 全字段锁（管理员正在审的版本不能被改动，
   * 否则会出现「审的是 A 版本，上线的是 B 版本」）；在架（`APPROVED + ONLINE`）
   * 与下架中（`APPROVED + OFFLINE`）都要先撤回。
   */
  private assertDramaContentEditable(drama: { auditStatus: AuditStatus }): void {
    if (drama.auditStatus !== 'DRAFT' && drama.auditStatus !== 'REJECTED') {
      throw new BizException(
        EC.DRAMA_STATE_FORBIDS_OPERATION,
        `当前状态（${drama.auditStatus}）不允许修改内容，请先撤回审核`,
      );
    }
  }

  /**
   * 剧集的「内容字段」是否可编辑。
   *
   * ⚠️ 与上面那条**是同一个判据的剧集版**：集的 `auditStatus ∈ {DRAFT, REJECTED}`
   * **且**剧不在 `PENDING`。产品决策 2026-09-30「集离线即可换片」在服务端
   * 就是这句话 —— 而真正的执行点在 `s01-upload` 的 `assertUploadable`
   * （那里管的是视频，这里管的是元数据）。
   */
  private assertEpisodeEditable(ep: {
    auditStatus: AuditStatus;
    drama: { auditStatus: AuditStatus };
  }): void {
    if (ep.drama.auditStatus === 'PENDING') {
      throw new BizException(
        EC.DRAMA_STATE_FORBIDS_OPERATION,
        '剧正在审核中，请先撤回',
      );
    }
    if (ep.auditStatus !== 'DRAFT' && ep.auditStatus !== 'REJECTED') {
      throw new BizException(
        EC.DRAMA_STATE_FORBIDS_OPERATION,
        `当前状态（${ep.auditStatus}）不允许修改该集，请先撤回审核`,
      );
    }
  }

  /**
   * 定价是否可改（硬规则 2）。**判据是 `publishedAt` 非空**，不是当前状态 ——
   * 因为「下架 → 撤回」后剧会变 `DRAFT`，但**那时可能已有用户付过费**。
   * 用当前状态判断会得出「撤回后就能改价」的错误结论。
   *
   * ⚠️ 这个判据是 `20411`，与免费集数的 `20410` **故意不同** ——
   * 两个码的文案与客户端处置都不一样（见 5.1 的加注）。
   */
  private assertPriceLocked(drama: { publishedAt: Date | null }): void {
    if (drama.publishedAt !== null) {
      throw new BizException(EC.DRAMA_PRICE_LOCKED);
    }
  }

  /**
   * 免费集数是否可改。
   *
   * ⚠️ 判据同样是 `publishedAt` 非空（上线后锁超管），但**报 `20410` 而不是
   * `20411`** —— `20411` 是「定价已锁定」，而这里是「这个字段只能走
   * `PUT /dramas/:id/free-episodes`」。
   */
  private assertFreeCountEditable(drama: { publishedAt: Date | null }): void {
    if (drama.publishedAt !== null) {
      throw new BizException(
        EC.DRAMA_STATE_FORBIDS_OPERATION,
        '免费集数上线后只能由超管调整',
      );
    }
  }

  /**
   * 分类 / 标签的 id 必须存在。
   *
   * ⚠️ **不校验就会撞外键**：`drama.category_id` 与 `drama_tag.tag_id` 都是
   * 必填外键，插入不存在的 id → `P2003` → 全局过滤器映射成 `90002` + HTTP 500。
   *
   * ⚠️ 注意 `category_id` 的 **`SET NULL` 只管删除方向**（那说的是「删分类时
   * 剧的分类被清空」），**插入时外键照样要存在** —— 这两件事容易被读混。
   *
   * 尤其要紧的是：分类/标签的写接口在**批 3**，`tag` 表当前是空的 ——
   * 不校验的话，今天任何非空 `tagIds` 都必然 500。
   */
  private async assertTaxonomyExists(
    categoryId?: number,
    tagIds?: number[],
  ): Promise<void> {
    if (categoryId !== undefined) {
      const found = await this.prisma.category.count({
        where: { id: categoryId },
      });
      if (found === 0) {
        throw new BizException(
          EC.DRAMA_TAXONOMY_INVALID,
          `分类不存在：${categoryId}`,
        );
      }
    }
    const unique = [...new Set(tagIds ?? [])];
    if (unique.length > 0) {
      const found = await this.prisma.tag.count({ where: { id: { in: unique } } });
      if (found !== unique.length) {
        throw new BizException(
          EC.DRAMA_TAXONOMY_INVALID,
          '有标签不存在',
        );
      }
    }
  }

  // ══════════════════════════ 封面契约（5.3.1）══════════════════════════

  /**
   * 校验封面值。**两道缺一不可**：
   *
   * | 只做哪一道 | 会怎样 |
   * |---|---|
   * | 只校验前缀 | 填一个不存在的对象能过，上线后封面裂图，而审核队列里**看不出来**（审的是视频） |
   * | 只校验存在性 | 能填 `https://evil.example.com/x.jpg`（C 端 `<img src>` 直接渲染外域），或盗用别人的 `cover/42/x.jpg` |
   *
   * 封面图**没有 `complete` 步骤**（s01 只有 `episode/init|complete`），
   * 服务端手里没有任何「已上传」的记录，只能问 COS —— 用 `headObject`
   * 而不是 `getObject`：后者会把整张图读进内存。
   */
  private async assertCoverUsable(
    admin: CurrentAdminEntity,
    cover: string,
  ): Promise<void> {
    // 空串 = 「还没传」，允许（提交审核时才强制，见 20403）
    if (cover === '') return;

    const m = /^cover\/(\d+)\/[^/]+$/.exec(cover);
    if (!m) {
      throw new BizException(
        EC.DRAMA_COVER_REQUIRED,
        `封面必须是桶内相对路径，形如 cover/{adminId}/{文件名}，实际为 "${cover}"`,
      );
    }
    // 创作者只能写自己的目录；超管本就能操作所有剧，允许任意前缀
    if (admin.role === AdminRole.CREATOR && Number(m[1]) !== admin.id) {
      throw new BizException(EC.DRAMA_COVER_REQUIRED, '封面前缀必须是自己的目录');
    }

    if (!(await this.cos.headObject(cover))) {
      throw new BizException(EC.DRAMA_COVER_REQUIRED, `封面文件不存在：${cover}`);
    }
  }

  // ══════════════════════════ 剧：读 ══════════════════════════

  async listDramas(
    admin: CurrentAdminEntity,
    query: ListDramasDto,
  ): Promise<PageResult<DramaVo>> {
    const where = {
      ...this.scopeWhere(admin),
      ...(query.keyword ? { title: { contains: query.keyword } } : {}),
      ...(query.auditStatus ? { auditStatus: query.auditStatus } : {}),
      ...(query.shelfStatus ? { shelfStatus: query.shelfStatus } : {}),
      ...(query.finishStatus ? { finishStatus: query.finishStatus } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.drama.findMany({
        where,
        // 默认排序 `sort DESC, createdAt DESC` —— 与 c03 的列表口径一致
        orderBy: [{ sort: 'desc' }, { createdAt: 'desc' }],
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.drama.count({ where }),
    ]);

    return pageResult(rows.map(toDramaVo), total, query);
  }

  async getDrama(admin: CurrentAdminEntity, id: number): Promise<DramaVo> {
    const drama = await this.loadOwnedDrama(admin, id);
    const tags = await this.prisma.dramaTag.findMany({
      where: { dramaId: id },
      select: { tagId: true },
    });
    return { ...toDramaVo(drama), tagIds: tags.map((t) => t.tagId) };
  }

  // ══════════════════════════ 剧：写 ══════════════════════════

  async createDrama(
    admin: CurrentAdminEntity,
    dto: CreateDramaDto,
  ): Promise<DramaVo> {
    const cover = dto.cover ?? '';
    await this.assertCoverUsable(admin, cover);
    await this.assertTaxonomyExists(dto.categoryId, dto.tagIds);

    // 定价与免费集数不传时取平台默认值 —— 与 b08 的 `sys_config` 同源。
    // ⚠️ 不要在代码里硬编码 8 / 2，那会让超管改配置不生效。
    const [defaultPrice, defaultFree] = await Promise.all([
      this.sysConfig.get('default_episode_price_coin'),
      this.sysConfig.get('default_free_episode_count'),
    ]);

    // ⚠️ **建剧与写标签必须在同一个事务里。** 早期实现是「先 create（自动提交）、
    //    再 replaceTags（另一个事务）」—— 标签写失败时剧**已经建出来了**，
    //    客户端拿到 500 却留下一个孤儿剧；而 `drama` 没有唯一约束，
    //    重试会再建一部同名的。`updateDrama` 一直是把标签放进同一事务的，
    //    两条路径行为必须一致。
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.drama.create({
        data: {
          title: dto.title,
          cover,
          description: dto.description ?? null,
          categoryId: dto.categoryId ?? null,
          // ⚠️ `creatorId` 取**当前调用者**，不从 DTO 读 ——
          //    超管代建时也归超管（要归别人得显式支持，本期不做）
          creatorId: admin.id,
          episodePriceCoin: dto.episodePriceCoin ?? defaultPrice,
          // ⚠️ 建剧时**不校验** `freeEpisodeCount ≤ totalEpisodes`：
          //    此刻一集都没有（分母 0），校验会把「先建剧再传片」这条
          //    正常流程整个堵死。提交审核时才校验（20406）。
          freeEpisodeCount: dto.freeEpisodeCount ?? defaultFree,
          // 出生即草稿。schema 的默认值也是 DRAFT，显式写出是为了让规则可见
          auditStatus: 'DRAFT',
          shelfStatus: 'OFFLINE',
        },
      });
      if (dto.tagIds?.length) {
        await this.replaceTagsIn(tx, row.id, dto.tagIds);
      }
      return row;
    });

    return toDramaVo(created);
  }

  async updateDrama(
    admin: CurrentAdminEntity,
    id: number,
    dto: UpdateDramaDto,
  ): Promise<DramaVo> {
    const drama = await this.loadOwnedDrama(admin, id);

    // ── 判据是**两条的合取**，不是二选一 —— 先全部校验、再写 ──
    //
    // ⚠️ **每一组都必须先过 `assertDramaContentEditable`。**
    //    早期实现把「内容组」与「钱组」当成互斥的两条判据，于是
    //    `PENDING` 且从未上线过的剧（`publishedAt` 为 null）**钱组完全不受锁** ——
    //    创作者可以在**审核期间**把定价改成 0 或把免费集数改到 999。
    //    后果不可逆：一旦这版被通过，`publishedAt` 落库，定价立刻被硬规则 2
    //    永久锁死（20411），平台没有任何接口能改回来。
    //    这违背硬规则 1「`PENDING` 状态全字段锁定」（矩阵两行的 PENDING 列都是 🔒）。
    const wantsContent =
      dto.title !== undefined ||
      dto.cover !== undefined ||
      dto.description !== undefined ||
      dto.categoryId !== undefined ||
      dto.tagIds !== undefined;

    if (
      wantsContent ||
      dto.episodePriceCoin !== undefined ||
      dto.freeEpisodeCount !== undefined
    ) {
      this.assertDramaContentEditable(drama);
    }

    if (dto.episodePriceCoin !== undefined) {
      // ⚠️ 顺序：**定价锁排在前面**。硬规则 2 的判据是 `publishedAt`，
      //    与当前状态无关 —— 一部「上线过 → 撤回 → 再提审」的剧
      //    是 `PENDING` 且 `publishedAt` 非空，报 `20411` 比 `20410` 准确。
      this.assertPriceLocked(drama);
    }
    if (dto.freeEpisodeCount !== undefined) {
      // ⚠️ 免费集数被拒时报 **`20410` 而不是 `20411`**（见 5.1 的加注）：
      //    `20411` 的文案是「定价已锁定」，与「免费集数只能走超管接口」
      //    是两回事，客户端按码分支会走错。
      this.assertFreeCountEditable(drama);
    }
    if (dto.categoryId !== undefined || dto.tagIds !== undefined) {
      await this.assertTaxonomyExists(dto.categoryId, dto.tagIds);
    }
    if (dto.cover !== undefined) await this.assertCoverUsable(admin, dto.cover);

    const updated = await this.writeOrNotFound(() =>
      this.prisma.$transaction(async (tx) => {
        // ⚠️ `where` 里不带归属条件 —— `loadOwnedDrama` 刚查过，
        //    而 Prisma 的 `update` 要求 where 至少含一个唯一字段，
        //    嵌套关系过滤在写路径上的支持因版本而异。归属由上面那道保证。
        const row = await tx.drama.update({
          where: { id },
          data: {
            ...(dto.title !== undefined ? { title: dto.title } : {}),
            ...(dto.cover !== undefined ? { cover: dto.cover } : {}),
            ...(dto.description !== undefined
              ? { description: dto.description }
              : {}),
            ...(dto.categoryId !== undefined
              ? { categoryId: dto.categoryId }
              : {}),
            ...(dto.episodePriceCoin !== undefined
              ? { episodePriceCoin: dto.episodePriceCoin }
              : {}),
            ...(dto.freeEpisodeCount !== undefined
              ? { freeEpisodeCount: dto.freeEpisodeCount }
              : {}),
          },
        });

        if (dto.tagIds !== undefined) {
          await this.replaceTagsIn(tx, id, dto.tagIds);
        }
        // ⚠️ 免费集数变了**必须重跑** isFree 同步 —— 否则会出现
        //    「改了配置但剧集标记没变」的脏数据，而 `c05-play` 的 `canPlay`
        //    第一优先级就是 `episode.isFree`，C 端无法自愈（见 5.2）
        if (dto.freeEpisodeCount !== undefined) {
          await this.syncFreeFlags(tx, id, dto.freeEpisodeCount);
        }
        return row;
      }),
    );

    return toDramaVo(updated);
  }

  /**
   * 删除剧。**仅 `DRAFT` / `REJECTED`，且零用户数据**（见 5.9）。
   *
   * ⚠️ 「零解锁」不够，必须**零用户数据**。这些表对 `drama` / `drama_episode`
   * 都是必填外键且 **`ON DELETE RESTRICT`**（实测 `migration.sql`）——
   * 只校验解锁的话，一部有收藏但没人付费的剧删起来照样撞 500。
   * **这一步不是优化，是把 500 转成可读业务错误的必需步骤。**
   *
   * ⚠️ **不做级联删除用户数据**：删掉用户的收藏与观看历史是破坏性的、
   * 且用户无从知晓。相比之下「这部剧删不掉」只是运营上的不便。
   * **宁可拒绝删除，也不要静默销毁用户数据。**
   */
  async deleteDrama(admin: CurrentAdminEntity, id: number): Promise<void> {
    const drama = await this.loadOwnedDrama(admin, id);

    if (drama.auditStatus !== 'DRAFT' && drama.auditStatus !== 'REJECTED') {
      throw new BizException(
        EC.DRAMA_STATE_FORBIDS_OPERATION,
        '仅草稿或已驳回的剧可以删除，已上线的请改为下架',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const [unlocks, favorites, histories, comments, likes] =
        await Promise.all([
          tx.episodeUnlock.count({ where: { dramaId: id } }),
          tx.userFavorite.count({ where: { dramaId: id } }),
          tx.playHistory.count({ where: { dramaId: id } }),
          tx.comment.count({ where: { episode: { dramaId: id } } }),
          tx.userLike.count({ where: { episode: { dramaId: id } } }),
        ]);

      if (unlocks + favorites + histories + comments + likes > 0) {
        throw new BizException(EC.DRAMA_HAS_USER_DATA);
      }

      // 此时只剩自己与从属的创作数据，可安全清理。
      // ⚠️ `drama_audit_log → drama` 是 **RESTRICT**（实测 `migration.sql:452`），
      //    必须显式删，否则 delete 会撞 500。
      await tx.dramaTag.deleteMany({ where: { dramaId: id } });
      await tx.dramaAuditLog.deleteMany({ where: { dramaId: id } });
      await tx.dramaEpisode.deleteMany({ where: { dramaId: id } });
      await tx.drama.delete({ where: { id } });
    });
  }

  // ══════════════════════════ 剧集 ══════════════════════════

  async listEpisodes(
    admin: CurrentAdminEntity,
    dramaId: number,
    query: ListEpisodesDto,
  ): Promise<PageResult<EpisodeVo>> {
    await this.loadOwnedDrama(admin, dramaId);

    const where = {
      dramaId,
      ...(query.auditStatus ? { auditStatus: query.auditStatus } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.dramaEpisode.findMany({
        where,
        orderBy: { epNo: 'asc' },
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.dramaEpisode.count({ where }),
    ]);

    return pageResult(rows.map(toEpisodeVo), total, query);
  }

  /**
   * 新增集。**这是创建剧集记录的唯一入口**（见 5.6 / 6.11）——
   * `s01-upload` 的 `episode/init` 只对已存在的集签发凭证，**不建行**，
   * 两个入口都建行会撞 `UNIQUE(dramaId, epNo)`。
   *
   * **新集出生是 `DRAFT`，不是 `PENDING`** —— 此刻切片还没上传。
   * 出生即待审会让审核队列被半成品污染（审核员点通过会命中 `20504`）。
   */
  async createEpisode(
    admin: CurrentAdminEntity,
    dramaId: number,
    dto: CreateEpisodeDto,
  ): Promise<EpisodeVo> {
    const drama = await this.loadOwnedDrama(admin, dramaId);

    // ⚠️ 「新增剧集」在 5.1 的矩阵里**任何状态都允许**（含在架）——
    //    它是唯一被允许的「已上线后直接变更」，与换片 / 删集不同。
    //    唯一要排除的是「剧在审核中」：那时管理员正在审的版本不能被改动。
    if (drama.auditStatus === 'PENDING') {
      throw new BizException(
        EC.DRAMA_STATE_FORBIDS_OPERATION,
        '剧正在审核中，请先撤回再新增剧集',
      );
    }

    const created = await this.createEpisodeWithRetry(
      dramaId,
      dto,
      drama.freeEpisodeCount,
    );

    await this.prisma.$transaction(async (tx) => {
      await this.refreshTotalEpisodes(tx, dramaId);
      // 新增集**只允许把剧状态往下推** —— 新集是 DRAFT，命中分支 ③，
      // 本来就到不了 ⑤；`allowPublish: false` 是把这条意图写死
      await this.dramaStatus.recompute(tx, dramaId, { allowPublish: false });
    });

    return toEpisodeVo(created);
  }

  async updateEpisode(
    admin: CurrentAdminEntity,
    id: number,
    dto: UpdateEpisodeDto,
  ): Promise<EpisodeVo> {
    const ep = await this.loadOwnedEpisode(admin, id);
    this.assertEpisodeEditable(ep);

    // ⚠️ **空 body 直接返回当前值，不写库。**
    //    `UpdateEpisodeDto` 的字段全可省，所以 `{}` 是合法请求。
    //    而 Prisma 对**空 data**（或所有值都是 `undefined`）会**短路**不发 UPDATE，
    //    `updateMany` 于是返回 `count: 0` —— 下面那句「命中 0 行 = 不存在」
    //    会把一个**存在且有权**的集误报成 `20416`。
    if (dto.title === undefined) {
      return toEpisodeVo(ep);
    }

    const updated = await this.writeOrNotFound(() =>
      this.prisma.$transaction(async (tx) => {
        // ⚠️ 用 `updateMany` + 归属条件而不是 `update({ where: { id } })`。
        //    **嵌套关系过滤在写路径上是支持的**（实测 Prisma 7.10 +
        //    mariadb adapter：条件被编译成 `EXISTS(SELECT ... FROM drama ...)`
        //    进了 UPDATE 的 WHERE，未命中时 `count` 为 0）。
        //    这里用它是因为 `count` 能当场断言命中了一行。
        const res = await tx.dramaEpisode.updateMany({
          where: {
            id,
            drama:
              admin.role === AdminRole.CREATOR ? { creatorId: admin.id } : {},
          },
          data: { title: dto.title },
        });
        if (res.count !== 1) {
          throw new BizException(EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN);
        }
        return tx.dramaEpisode.findUniqueOrThrow({ where: { id } });
      }),
    );

    return toEpisodeVo(updated);
  }

  /**
   * 删除集。**有序判定链，顺序不可调换**（见 5.12）。
   *
   * ⚠️ **不能只看 `auditStatus`** —— 举报处置会把一个**已播出**的集置成
   * `REJECTED`，那时它在 `auditStatus` 上和「从未过审的增量集」一模一样。
   * 只看它会删掉一个有付费记录、有观看历史的集，撞 `RESTRICT` 外键报 500 ——
   * 而那是**正常的举报处置路径**，不是什么异常数据。
   */
  async deleteEpisode(admin: CurrentAdminEntity, id: number): Promise<void> {
    const ep = await this.loadOwnedEpisode(admin, id);
    const dramaId = ep.dramaId;

    // ① 播出过 → 拒。**这一条与「能否换片」的判据故意不同**：
    //    换片有审核兜底，删除没有（用户付费拿到的内容直接消失）
    if (ep.approvedAt !== null) {
      throw new BizException(EC.EPISODE_ALREADY_APPROVED);
    }
    // ② 整剧在审核 → 先撤回
    if (ep.drama.auditStatus === 'PENDING') {
      throw new BizException(
        EC.DRAMA_STATE_FORBIDS_OPERATION,
        '剧正在审核中，请先撤回整剧审核',
      );
    }
    // ③ 该集在审核 → 先撤回
    if (ep.auditStatus === 'PENDING') {
      throw new BizException(
        EC.DRAMA_STATE_FORBIDS_OPERATION,
        '该集正在审核中，请先撤回该集审核',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      // ④ 零用户数据
      const [unlocks, histories, comments, likes] = await Promise.all([
        tx.episodeUnlock.count({ where: { episodeId: id } }),
        tx.playHistory.count({ where: { episodeId: id } }),
        tx.comment.count({ where: { episodeId: id } }),
        tx.userLike.count({ where: { episodeId: id } }),
      ]);
      if (unlocks + histories + comments + likes > 0) {
        throw new BizException(EC.EPISODE_HAS_USER_DATA);
      }

      // ⑤ 清理。刚数过是空的，所以下面几步是**防御性**的
      //    （防「校验与写入之间」有并发写入），不是清场。
      //    顺序不能反：`comment_like` 引用 `comment`
      await tx.commentLike.deleteMany({ where: { comment: { episodeId: id } } });
      await tx.comment.deleteMany({ where: { episodeId: id } });
      await tx.userLike.deleteMany({ where: { episodeId: id } });

      // ⚠️ **不要删 `drama_audit_log`。** 它的 `episodeId` 外键是 **SET NULL**
      //    （实测 `migration.sql:455`），删集不会挡，日志会**自动保留**并把
      //    `episodeId` 置空。删它会连「举报处置：xxx」的证据一起销毁 ——
      //    与「处置要能追溯」的硬要求冲突，且这行根本不必要。
      await tx.dramaEpisode.delete({ where: { id } });

      // `episode_unlock` / `play_history` **不做任何清理**，任何情况下都不做 ——
      // 它们存在就意味着这一集播出过，那时闸门 ①/④ 已经拒绝了删除。

      await this.refreshTotalEpisodes(tx, dramaId);
      // ⚠️ **删集绝不允许让剧上线。**
      //    反例：剧有 E1(已过审)、E2(被驳回)，剧是 REJECTED。创作者删掉 E2 →
      //    计数变成 approved=1、其余全 0 → 分支 ⑤ 命中 → **剧自动上线**，
      //    而 §5.4 的六项提交前置一道都没跑；`publishedAt` 一落库，
      //    定价又被硬规则 2 永久锁死。**删一集不该产生不可逆的副作用。**
      await this.dramaStatus.recompute(tx, dramaId, { allowPublish: false });
    });
  }

  // ══════════════════════════ 供批 2 / b04 复用 ══════════════════════════

  /**
   * 按 `freeEpisodeCount` 重算所有集的 `isFree`（见 5.2）。
   *
   * ⚠️ **判据是 `epNo`**，所以**凡是改 `epNo` 的操作都必须重跑同步** ——
   * 改配置、`reorder`、新增集、删除集。
   *
   * 漏掉 `reorder` 的后果最重：免费窗口会留在旧的前 N 集，而 `c05-play` 的
   * `canPlay` 第一优先级就是 `episode.isFree`（**全文不使用
   * `drama.freeEpisodeCount`**），C 端无法自愈 —— 表现为
   * 「用户必须付费才能看第 1 集」或者「中间两集白送」。
   */
  async syncFreeFlags(
    tx: Tx,
    dramaId: number,
    freeCount: number,
  ): Promise<void> {
    await tx.dramaEpisode.updateMany({
      where: { dramaId, epNo: { lte: freeCount } },
      data: { isFree: true },
    });
    await tx.dramaEpisode.updateMany({
      where: { dramaId, epNo: { gt: freeCount } },
      data: { isFree: false },
    });
  }

  /** 重算 `totalEpisodes`（见 5.13）。口径含未过审、未上线的集 */
  async refreshTotalEpisodes(tx: Tx, dramaId: number): Promise<void> {
    await tx.drama.update({
      where: { id: dramaId },
      data: {
        totalEpisodes: await tx.dramaEpisode.count({ where: { dramaId } }),
      },
    });
  }

  // ══════════════════════════ 内部 ══════════════════════════

  /**
   * 分配 `epNo` 并创建剧集。
   *
   * **不接受客户端传入 `epNo`**（见 5.14）：客户端传会撞
   * `UNIQUE(dramaId, epNo)`，且并发新增时会竞态（两个请求取到同一个 `max`）。
   *
   * ⚠️ **必须用外层重试循环，`P2002` 时重开整个事务** —— Prisma 的交互式
   * 事务内某条语句抛错后该事务**已被标记为失败**，在同一个 `tx` 里 catch
   * 后重试必然再失败。`retryOnConflict` 就是干这个的，它的注释里点名了本场景。
   */
  private async createEpisodeWithRetry(
    dramaId: number,
    dto: CreateEpisodeDto,
    freeEpisodeCount: number,
  ) {
    try {
      return await retryOnConflict(
        () =>
          this.prisma.$transaction(async (tx) => {
            const maxEp = await tx.dramaEpisode.aggregate({
              where: { dramaId },
              _max: { epNo: true },
            });
            const epNo = (maxEp._max.epNo ?? 0) + 1;

            return tx.dramaEpisode.create({
              data: {
                dramaId,
                epNo,
                title: dto.title ?? null,
                // 自动继承剧的免费设置（见 5.6）
                isFree: epNo <= freeEpisodeCount,
                auditStatus: 'DRAFT',
                shelfStatus: 'OFFLINE',
                mediaStatus: 'PENDING',
              },
            });
          }),
        EPNO_MAX_ATTEMPTS,
      );
    } catch (e) {
      // ⚠️ **这一步不能省。** `retryOnConflict` 按设计把最后一次的 `P2002`
      //    **原样 rethrow**，未捕获的它会被全局过滤器映射成 `90001` + HTTP 500，
      //    而 `20415` 需要在这里转出来。
      if (isUniqueViolation(e)) {
        throw new BizException(EC.EPISODE_NO_CONFLICT);
      }
      throw e;
    }
  }

  /** 标签关联**整体替换**。先 `Set` 去重，避免撞 `@@unique([dramaId, tagId])` */
  private async replaceTagsIn(
    tx: Tx,
    dramaId: number,
    tagIds: number[],
  ): Promise<void> {
    const unique = [...new Set(tagIds)];
    await tx.dramaTag.deleteMany({ where: { dramaId } });
    if (unique.length > 0) {
      await tx.dramaTag.createMany({
        data: unique.map((tagId) => ({ dramaId, tagId })),
      });
    }
  }

  /**
   * 把 Prisma 的 `P2025`（记录不存在）映射成业务错误。
   *
   * 读与写之间目标被并发删除时会抛它，不映射就会变成 `90002` + HTTP 500。
   */
  private async writeOrNotFound<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (isNotFound(e)) {
        throw new BizException(EC.DRAMA_NOT_FOUND_OR_FORBIDDEN);
      }
      throw e;
    }
  }
}

/**
 * 剧 → VO。
 *
 * **显式逐字段挑**，不用 `{...row}` —— 后者会在 schema 新增列时
 * **自动把它泄露给客户端**（如将来给 `drama` 加了内部字段）。
 * 类型系统在这里帮不上忙，只能靠写全。
 */
function toDramaVo(d: DramaVo): DramaVo {
  return {
    id: d.id,
    title: d.title,
    cover: d.cover,
    description: d.description,
    categoryId: d.categoryId,
    creatorId: d.creatorId,
    auditStatus: d.auditStatus,
    auditRemark: d.auditRemark,
    shelfStatus: d.shelfStatus,
    finishStatus: d.finishStatus,
    freeEpisodeCount: d.freeEpisodeCount,
    episodePriceCoin: d.episodePriceCoin,
    totalEpisodes: d.totalEpisodes,
    playCount: d.playCount,
    likeCount: d.likeCount,
    favoriteCount: d.favoriteCount,
    commentCount: d.commentCount,
    sort: d.sort,
    publishedAt: d.publishedAt,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

/** 剧集 → VO。同上，逐字段挑；`videoSize` 的 BigInt 必须转 number */
function toEpisodeVo(e: {
  id: number;
  dramaId: number;
  epNo: number;
  title: string | null;
  durationMs: number;
  videoUrl: string | null;
  videoSize: bigint | null;
  segmentCount: number;
  mediaStatus: MediaStatus;
  isFree: boolean;
  auditStatus: AuditStatus;
  auditRemark: string | null;
  shelfStatus: ShelfStatus;
  approvedAt: Date | null;
  playCount: number;
  createdAt: Date;
  updatedAt: Date;
}): EpisodeVo {
  return {
    id: e.id,
    dramaId: e.dramaId,
    epNo: e.epNo,
    title: e.title,
    durationMs: e.durationMs,
    videoUrl: e.videoUrl,
    // ⚠️ BigInt 不能 JSON 序列化，`res.json()` 会直接抛
    videoSize: Number(e.videoSize ?? 0),
    segmentCount: e.segmentCount,
    mediaStatus: e.mediaStatus,
    isFree: e.isFree,
    auditStatus: e.auditStatus,
    auditRemark: e.auditRemark,
    shelfStatus: e.shelfStatus,
    approvedAt: e.approvedAt,
    playCount: e.playCount,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}
