import { Injectable } from '@nestjs/common';

import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { SysConfigService } from '../../../common/config/sys-config.service.js';
import { CosService } from '../../../common/storage/cos.service.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  isNotFound,
  isUniqueViolation,
  retryOnConflict,
} from '../../../common/prisma-error.js';
import {
  pageResult,
  type PageResult,
} from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import type {
  AuditStatus,
  FinishStatus,
  MediaStatus,
  ShelfStatus,
} from '../../../generated/prisma/enums.js';
import {
  DramaStatusService,
  type DramaStatusVo,
  type Tx,
} from './drama-status.service.js';
import type {
  CreateDramaDto,
  CreateEpisodeDto,
  ListDramasDto,
  ListEpisodesDto,
  ReorderEpisodesDto,
  SubmitEpisodesDto,
  UpdateDramaDto,
  UpdateEpisodeDto,
  UpdateFinishDto,
  UpdateFreeEpisodesDto,
  UpdateShelfDto,
  UpdateSortDto,
} from './dto/content.dto.js';

/** `epNo` 分配的并发重试次数。3 个以上并发创建时一次预算不够（见 5.14） */
const EPNO_MAX_ATTEMPTS = 3;

/**
 * `reorder` 的整体偏移量。取一个远超任何真实集数的值 ——
 * 正常路径下 `epNo ≤ 剧集数`，不可能撞上偏移后的区间。
 */
const EPNO_OFFSET = 100_000;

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
  /** 会员折扣（折，0–10）。`0` = 会员免费看该剧 */
  vipDiscount: number;
  /**
   * VIP 免费截止集数：有效 VIP 且 `epNo <= 本值` 的付费集对会员免费。
   * `0` = 关闭（存量剧默认 0）。与定价同组同锁（`20411`）。
   */
  vipFreeEpisodeCount: number;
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

/** `POST /episodes/submit` 的返回，与 `b04-audit` 的 `review` 同形 */
export interface SubmitEpisodesVo {
  /** 实际推进到 `PENDING` 的集数 */
  processed: number;
  /** 被跳过的（已经是 `APPROVED` / `PENDING`，幂等） */
  skipped: number;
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
  private assertDramaContentEditable(drama: {
    auditStatus: AuditStatus;
  }): void {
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
    // ⚠️ 判据是 `!= null`，**不是** `!== undefined`。
    //
    //    `null` 是**合法输入** —— `categoryId` 是可空列，`null` 表示「清空分类」
    //    （草稿剧允许没有分类，`20407` 只在提交审核时才卡）。
    //    用 `!== undefined` 的话 `null` 会被拿去查库，
    //    而 `prisma.category.count({ where: { id: null } })` 对**主键**
    //    传 `null` 会抛 `PrismaClientValidationError` —— **它没有 `code`**，
    //    不是 `PrismaKnownError`，全局过滤器认不出 → `90001` + HTTP 500。
    //    触发面不小：前端保存整表单会把 `categoryId: null` 原样传回来，
    //    一次「改标题」就是 500。
    if (categoryId != null) {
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
      const found = await this.prisma.tag.count({
        where: { id: { in: unique } },
      });
      if (found !== unique.length) {
        throw new BizException(EC.DRAMA_TAXONOMY_INVALID, '有标签不存在');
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
      throw new BizException(
        EC.DRAMA_COVER_REQUIRED,
        '封面前缀必须是自己的目录',
      );
    }

    if (!(await this.cos.headObject(cover))) {
      throw new BizException(
        EC.DRAMA_COVER_REQUIRED,
        `封面文件不存在：${cover}`,
      );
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

    // 定价、免费集数与会员折扣不传时取平台默认值 —— 与 b08 的 `sys_config` 同源。
    // ⚠️ 不要在代码里硬编码 8 / 2 / 0，那会让超管改配置不生效。
    const [defaultPrice, defaultFree, defaultVipDiscount] = await Promise.all([
      this.sysConfig.get('default_episode_price_coin'),
      this.sysConfig.get('default_free_episode_count'),
      this.sysConfig.get('default_vip_discount'),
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
          // 默认 0 = 会员免费 —— 与变更前的会员体验完全一致
          vipDiscount: dto.vipDiscount ?? defaultVipDiscount,
          // ⚠️ 建剧时**不校验** `freeEpisodeCount ≤ totalEpisodes`：
          //    此刻一集都没有（分母 0），校验会把「先建剧再传片」这条
          //    正常流程整个堵死。提交审核时才校验（20406）。
          freeEpisodeCount: dto.freeEpisodeCount ?? defaultFree,
          // VIP 免费截止集数不取 sys_config 默认值：`0` = 关闭该功能，
          // 正是存量剧的语义（与加字段前逐字一致）。
          vipFreeEpisodeCount: dto.vipFreeEpisodeCount ?? 0,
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
      // 会员折扣与定价同属钱组：内容组门禁（auditStatus）同样要拦它
      dto.vipDiscount !== undefined ||
      // VIP 免费截止集数也属于钱组（决定哪些集对会员免费）
      dto.vipFreeEpisodeCount !== undefined ||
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
    if (dto.vipDiscount !== undefined) {
      // ⚠️ 与定价共用 20411：同属「钱组」，判据同样是 `publishedAt`
      this.assertPriceLocked(drama);
    }
    if (dto.vipFreeEpisodeCount !== undefined) {
      // ⚠️ 同样与定价共用 20411：它决定「哪些集对会员免费」，
      //    与 `episodePriceCoin` / `vipDiscount` 是同一笔生意，同组同锁。
      this.assertPriceLocked(drama);
    }
    if (dto.freeEpisodeCount !== undefined) {
      // ⚠️ 免费集数被拒时报 **`20410` 而不是 `20411`**（见 5.1 的加注）：
      //    `20411` 的文案是「定价已锁定」，与「免费集数只能走超管接口」
      //    是两回事，客户端按码分支会走错。
      this.assertFreeCountEditable(drama);
    }
    if (dto.vipFreeEpisodeCount !== undefined) {
      // ⚠️ 上限**现算**（不读派生列 `totalEpisodes`，同 20406/20425 的口径）：
      //    派生列没同步时拿它当校验依据会误判。
      const total = await this.prisma.dramaEpisode.count({
        where: { dramaId: id },
      });
      if (dto.vipFreeEpisodeCount > total) {
        throw new BizException(EC.DRAMA_VIP_FREE_EPISODES_EXCEED_TOTAL);
      }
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
            ...(dto.vipDiscount !== undefined
              ? { vipDiscount: dto.vipDiscount }
              : {}),
            ...(dto.vipFreeEpisodeCount !== undefined
              ? { vipFreeEpisodeCount: dto.vipFreeEpisodeCount }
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
   * 删除剧。**任何角色、任何状态都恒定拒绝**（产品口径 2026-10，见 5.9）。
   *
   * ⚠️ **路由保留、行为恒定失败** —— 剧只能**下架 / 上架**，不能删除。
   * 早期版本允许删 `DRAFT` / `REJECTED` 且零用户数据的剧；那次口径变更的
   * 理由是「删剧」= 一次性作废整个作品，而它下面的集可能与用户付费、
   * 观看历史、举报处置证据纠缠在一起，级联清理的副作用无法收敛。
   *
   * ⚠️ **先做归属校验，再恒定拒绝。** `loadOwnedDrama` 必须保留：
   * 否则「不存在 / 不是你的剧」与「是你自己的剧」会得到同一个 `20424`，
   * 5.3 的归属语义（不泄露别人的剧 id）就丢了。
   *
   * ⚠️ **原来的级联清理与 banner 降级已随本次口径变更删除。**
   * 它们在本函数进入事务之前就已不可达（恒定抛 `20424`），留着只会让
   * 后来者误以为「某些状态下剧还是会被删 / 运营位还是会被降级」——
   * 而这是**死代码**，永远不会执行。`EC.DRAMA_HAS_USER_DATA(20409)`
   * 与「剧级用户数据计数」一并停用。
   */
  async deleteDrama(admin: CurrentAdminEntity, id: number): Promise<void> {
    await this.loadOwnedDrama(admin, id);
    throw new BizException(EC.DRAMA_DELETE_FORBIDDEN);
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
   * ⚠️ **链① 有两条判据，缺一条就会开出一条删除路径，所以两条都要留：**
   *
   * - `auditStatus === 'APPROVED'`：**已过审**的集不能删。它已经通过审核，
   *   删除没有审核兜底（创作者抽走一集，用户侧直接少一集）。
   * - `approvedAt !== null`：**播出过**的集不能删。`b07-interaction` 的举报
   *   处置会把一个已播出的集置成 `REJECTED`，那时它在 `auditStatus` 上和
   *   「从未过审的增量集」一模一样 —— 只看状态会删掉一个有付费记录、
   *   有观看历史的集，撞 `RESTRICT` 外键报 500，而那正是 **b07 文档警告的
   *   「举报处置证据被删除」**。这条判据是那次事故留下的安全网。
   *
   * 两条互为兜底：只看 `approvedAt` 会放过「已过审但 `approvedAt` 尚未落库」
   * 的集（写入端在 b04）；只看 `auditStatus` 会放过被举报下架的已播出集。
   *
   * ⚠️ 这条链与「能否换片」的判据**故意不同** —— 换片有审核兜底（改完要重审），
   * 删除没有（用户付费拿到的内容直接消失）。
   */
  async deleteEpisode(admin: CurrentAdminEntity, id: number): Promise<void> {
    const ep = await this.loadOwnedEpisode(admin, id);
    const dramaId = ep.dramaId;

    // ① **播出过或已过审 → 拒。** 两条判据都要（理由见上方注释）
    if (ep.approvedAt !== null || ep.auditStatus === 'APPROVED') {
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
      await tx.commentLike.deleteMany({
        where: { comment: { episodeId: id } },
      });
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
      //    而 §5.4 的七项提交前置一道都没跑；`publishedAt` 一落库，
      //    定价又被硬规则 2 永久锁死。**删一集不该产生不可逆的副作用。**
      await this.dramaStatus.recompute(tx, dramaId, { allowPublish: false });
    });
  }

  // ══════════════════════════ 状态流转（批 2）══════════════════════════

  /**
   * 提交审核。`POST /dramas/:id/submit`。
   *
   * **七项前置校验**（见 5.4）。其中 `20404`（切片就绪）尤其重要 ——
   * 不校验的话会出现「审核通过但用户点开播不了」，这类问题在线上极难排查。
   *
   * ⚠️ **必须同步把剧集置为 `PENDING`**。只改剧不改集的话，审核队列里
   * **根本看不到这些集** —— 审核员看到一部「待审的剧」，点进去发现所有集
   * 都还是 `DRAFT`，无从下手。
   */
  async submitDrama(
    admin: CurrentAdminEntity,
    id: number,
  ): Promise<DramaStatusVo> {
    const drama = await this.loadOwnedDrama(admin, id);

    // 只有草稿/被驳回的剧可以提交（在架的不必提交、审核中的重复提交无意义）
    if (drama.auditStatus !== 'DRAFT' && drama.auditStatus !== 'REJECTED') {
      throw new BizException(
        EC.DRAMA_STATE_FORBIDS_OPERATION,
        `当前状态（${drama.auditStatus}）不允许提交审核`,
      );
    }

    // ── 七项前置 ──
    //
    // ⚠️ **分母是现算的**，不读 `drama.totalEpisodes` —— 那个列的默认值是 0，
    //    按字面比较 `2 <= 0` 会让**新建的剧第一次提交就返回 20406，永远提交不了**。
    //    它是派生列，拿它当校验依据就是把「派生列有没有同步」变成提交的前置条件。
    const [total, episodes] = await Promise.all([
      this.prisma.dramaEpisode.count({ where: { dramaId: id } }),
      this.prisma.dramaEpisode.findMany({
        where: { dramaId: id },
        select: {
          id: true,
          mediaStatus: true,
          videoUrl: true,
          auditStatus: true,
        },
      }),
    ]);

    if (total === 0) throw new BizException(EC.DRAMA_NEEDS_EPISODE);
    await this.assertCoverUsable(admin, drama.cover);
    if (drama.cover === '') throw new BizException(EC.DRAMA_COVER_REQUIRED);

    // 切片就绪：`mediaStatus === READY` **且** `videoUrl` 非空
    const notReady = episodes.filter(
      (e) => e.mediaStatus !== 'READY' || !e.videoUrl,
    );
    if (notReady.length > 0) {
      throw new BizException(
        EC.EPISODE_MEDIA_NOT_READY,
        `有 ${notReady.length} 集的切片文件尚未就绪`,
        {
          episodeIds: notReady.map((e) => e.id),
          // ⚠️ 带上状态：客户端据此区分「还没传」（`PENDING`，跳去上传）
          //    与「传坏了」（`INVALID`，要重新 init 换前缀再传）
          mediaStatus: [...new Set(notReady.map((e) => e.mediaStatus))],
        },
      );
    }

    if (drama.episodePriceCoin <= 0) {
      throw new BizException(EC.DRAMA_PRICE_REQUIRED);
    }
    // ⚠️ 边界是 `≤` 而不是 `<` —— 用 `<` 的话「只有 2 集的剧配免费 2 集」会被拒
    if (drama.freeEpisodeCount > total) {
      throw new BizException(EC.FREE_EPISODES_EXCEED_TOTAL);
    }
    // VIP 免费截止集数同样按**现算的 total** 校验（建剧时不校验，见 §1）
    if (drama.vipFreeEpisodeCount > total) {
      throw new BizException(EC.DRAMA_VIP_FREE_EPISODES_EXCEED_TOTAL);
    }
    if (drama.categoryId === null) {
      throw new BizException(EC.DRAMA_CATEGORY_REQUIRED);
    }

    // ⚠️ **只推进「刚才校验过的那批 id」。**
    //
    //    七项校验在事务外，而校验里夹着 `assertCoverUsable`（一次 COS HEAD 往返，
    //    几十毫秒）。并发发起「提交」与「新增集」时，新集会在校验之后、写入之前
    //    落库 —— 只按 `{dramaId, auditStatus}` 匹配的话，那个**还没传切片的新集**
    //    会被一起扫进 `PENDING`，审核员点通过必定命中 `20504`，
    //    而创作者删不掉它（剧已 `PENDING`），只能整剧撤回。
    //    这恰好击穿了 `20404` 这道校验存在的意义。
    const submittableIds = episodes
      .filter((e) => e.auditStatus === 'DRAFT' || e.auditStatus === 'REJECTED')
      .map((e) => e.id);

    return this.prisma.$transaction(async (tx) => {
      // ⚠️ 两个条件都要留：`id: { in: submittableIds }` 保证**只动校验过的**，
      //    `auditStatus: { in: [...] }` 保证并发下的幂等
      //    （已 `APPROVED` 的集不能被打回、已 `PENDING` 的不动）
      await tx.dramaEpisode.updateMany({
        where: {
          id: { in: submittableIds },
          auditStatus: { in: ['DRAFT', 'REJECTED'] },
        },
        data: { auditStatus: 'PENDING', auditRemark: null },
      });

      // ⚠️ **`allowPublish: true`** —— 提交是创作者的**显式发布意图**，
      //    而这一刻刚跑完上面七项前置。这是唯一允许上线的两条路之一（见 5.15）
      const status = await this.dramaStatus.recompute(tx, id, {
        allowPublish: true,
      });

      // ⚠️ 这里的 `admin` 是**创作者**，不是审核员 ——
      //    `drama_audit_log.auditorId` 的语义是「**操作者**」（见 5.4 的说明）
      await tx.dramaAuditLog.create({
        data: {
          dramaId: id,
          auditorId: admin.id,
          action: 'PENDING',
          remark: '创作者提交',
        },
      });

      return status;
    });
  }

  /**
   * 撤回审核。`POST /dramas/:id/withdraw`。
   *
   * ⚠️ **这是唯一「显式设置剧状态」的例外**（见 5.5）——
   * 它**不调 `recompute`**。理由：`recompute` 的定位是「审核动作后派生剧状态」，
   * 而撤回是创作者**主动要求回到草稿态**的直接意图，不是一个派生结果。
   *
   * 而且靠 `recompute` 根本退不回去：已上线过的剧会被分支 ① 早退。
   */
  async withdrawDrama(admin: CurrentAdminEntity, id: number): Promise<void> {
    const drama = await this.loadOwnedDrama(admin, id);

    // ⚠️ 三种前置，**不能只枚举 PENDING 与 APPROVED+OFFLINE**。
    //    漏掉 `REJECTED + OFFLINE` 会让「下架重审被驳回」变成死胡同：
    //    那时集被锁定（要改先撤回）、删不掉、重新提交只会再被驳回一次
    //    —— 整部剧作废。见 5.5 的说明。
    const retractable =
      drama.shelfStatus === 'OFFLINE' &&
      (drama.auditStatus === 'PENDING' ||
        drama.auditStatus === 'APPROVED' ||
        drama.auditStatus === 'REJECTED');
    if (!retractable) {
      throw new BizException(EC.DRAMA_NOT_RETRACTABLE);
    }

    await this.prisma.$transaction(async (tx) => {
      // 1) 剧集一起回到 DRAFT + OFFLINE
      //    ⚠️ **不动 `approvedAt`** —— 那是「这一集播出过」的既成事实，
      //       只写一次、永不回退。撤回不改变历史。
      await tx.dramaEpisode.updateMany({
        where: { dramaId: id },
        data: {
          auditStatus: 'DRAFT',
          shelfStatus: 'OFFLINE',
          auditRemark: null,
        },
      });

      // 2) ⚠️ 剧状态**显式**置 DRAFT —— 不能只依赖 recompute
      //    （已上线过的剧会被分支 ① 早退，剧状态不会变）
      await tx.drama.update({
        where: { id },
        data: {
          auditStatus: 'DRAFT',
          shelfStatus: 'OFFLINE',
          auditRemark: null,
        },
      });

      // ⚠️ 副作用：`publishedAt` **不清空** —— 这是对的，
      //    硬规则 2 的定价锁定正是靠它判断「这部剧曾经上线过」
      await tx.dramaAuditLog.create({
        data: {
          dramaId: id,
          auditorId: admin.id,
          action: 'DRAFT',
          remark: '创作者撤回',
        },
      });
    });
  }

  /**
   * 上下架。**仅超管**。`PUT /dramas/:id/shelf`。
   *
   * ⚠️ **必须联动剧集。** 只改 `drama.shelfStatus` 的话剧集仍是 `ONLINE`，
   * 而 `c05-play` 的播放闸门只校验**剧集级**状态 —— **下架后内容照播**。
   * 下架是处置违规内容的唯一手段，失效即合规事故。
   */
  async updateShelf(
    admin: CurrentAdminEntity,
    id: number,
    dto: UpdateShelfDto,
  ): Promise<DramaVo> {
    const drama = await this.loadOwnedDrama(admin, id);

    // ⚠️ 两个方向都要求 `auditStatus === 'APPROVED'`：
    //    · 重新上架：否则会出现「剧 ONLINE 但 auditStatus 是 DRAFT」的错位状态，
    //      `c03` / `c05` 的 `APPROVED` 条件会挡住它 —— 用户看到一部
    //      「在架但打不开」的剧
    //    · 下架：未过审的剧本来就不在线，下架是无意义操作
    if (drama.auditStatus !== 'APPROVED') {
      throw new BizException(
        EC.DRAMA_STATE_FORBIDS_OPERATION,
        `当前状态（${drama.auditStatus}）不允许上下架`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.shelfStatus === 'OFFLINE') {
        // 下架：剧 + 全部在线集一起置离线
        const row = await tx.drama.update({
          where: { id },
          data: { shelfStatus: 'OFFLINE' },
        });
        const offlined = await tx.dramaEpisode.updateMany({
          where: { dramaId: id, shelfStatus: 'ONLINE' },
          data: { shelfStatus: 'OFFLINE' },
        });
        // ⚠️ **日志由 Service 写，控制器上不标 `@LogAction`。**
        //    原因见方法尾部的说明 —— 动作名要按方向区分，而 `@LogAction`
        //    只接受静态字面量，写不出 `DRAMA_ONLINE` / `DRAMA_OFFLINE` 两个名字。
        await this.writeShelfLog(tx, admin, id, 'OFFLINE', offlined.count);
        return toDramaVo(row);
      }

      // 重新上架：**只恢复 `auditStatus = 'APPROVED'` 的集**。
      // ⚠️ 判据是 `auditStatus` 而不是 `approvedAt`（见 5.10 的对照表）——
      //    被举报下架的集是 `REJECTED`，就该被排除在外；
      //    用 `approvedAt` 会把违规集一起恢复上线，举报处置形同虚设。
      //
      // ⚠️ **但「一集都恢复不了」时必须拒绝。** 否则会造出
      //    「剧 `ONLINE`、零个 `ONLINE` 的集」—— `c03`/`c05` 按剧级
      //    `APPROVED + ONLINE` 展示，列表里有这部剧、点进去一部可播的都没有。
      //    `recompute` 分支 ⑤ 的 `approved > 0` 守卫防的正是这个状态，
      //    而本接口是绕过它的那扇门。
      const restorable = await tx.dramaEpisode.count({
        where: { dramaId: id, auditStatus: 'APPROVED' },
      });
      if (restorable === 0) {
        throw new BizException(
          EC.DRAMA_STATE_FORBIDS_OPERATION,
          '该剧没有可上架的集（全部未过审或被举报下架）',
        );
      }

      const row = await tx.drama.update({
        where: { id },
        data: { shelfStatus: 'ONLINE' },
      });
      const onlined = await tx.dramaEpisode.updateMany({
        where: { dramaId: id, auditStatus: 'APPROVED' },
        data: { shelfStatus: 'ONLINE' },
      });
      await this.writeShelfLog(tx, admin, id, 'ONLINE', onlined.count);
      return toDramaVo(row);
    });
  }

  /**
   * 推荐加权。**ADMIN + 超管**（`drama:sort`）。
   *
   * ⚠️ 它**不是内容字段，是流量分配权** —— `c04-feed` 的推荐流打分公式里
   * 它是唯一的人工项。所以它**不受可编辑性矩阵约束**：
   * 改它不影响「审的是 A 版本还是 B 版本」，`PENDING` 期间也能调。
   * 但**创作者必须排除**（给自己加曝光 = 自我推广），
   * 由控制器的 `@RequireRole(SUPER_ADMIN, ADMIN)` 保证。
   */
  async updateSort(
    admin: CurrentAdminEntity,
    id: number,
    dto: UpdateSortDto,
  ): Promise<DramaVo> {
    await this.loadOwnedDrama(admin, id);
    const row = await this.writeOrNotFound(() =>
      this.prisma.drama.update({ where: { id }, data: { sort: dto.sort } }),
    );
    return toDramaVo(row);
  }

  /** 标记完结 / 连载中。**任何状态都可改，双向**（不影响任何鉴权判定） */
  async updateFinish(
    admin: CurrentAdminEntity,
    id: number,
    dto: UpdateFinishDto,
  ): Promise<DramaVo> {
    await this.loadOwnedDrama(admin, id);
    const row = await this.writeOrNotFound(() =>
      this.prisma.drama.update({
        where: { id },
        data: { finishStatus: dto.finishStatus },
      }),
    );
    return toDramaVo(row);
  }

  /**
   * 调整免费集数。**仅超管**（转化率杠杆，见 5.1 硬规则 3）。
   *
   * ⚠️ 改完**必须重跑 `isFree` 同步** —— 否则「改了配置但剧集标记没变」，
   * 而 `c05-play` 的 `canPlay` 第一优先级就是 `episode.isFree`，C 端无法自愈。
   */
  async updateFreeEpisodes(
    admin: CurrentAdminEntity,
    id: number,
    dto: UpdateFreeEpisodesDto,
  ): Promise<DramaVo> {
    const drama = await this.loadOwnedDrama(admin, id);

    // ⚠️ 分母**现算**（同 `submit` 的 20406）—— 派生列不可信
    const total = await this.prisma.dramaEpisode.count({
      where: { dramaId: id },
    });
    if (dto.freeEpisodeCount > total) {
      throw new BizException(EC.FREE_EPISODES_EXCEED_TOTAL);
    }

    const row = await this.writeOrNotFound(() =>
      this.prisma.$transaction(async (tx) => {
        const updated = await tx.drama.update({
          where: { id },
          data: { freeEpisodeCount: dto.freeEpisodeCount },
        });
        await this.syncFreeFlags(tx, id, dto.freeEpisodeCount);
        return updated;
      }),
    );

    // ⚠️ **这一条必须由 Service 写，不能靠拦截器。**
    //
    //    `s00-common` §6.3 第 3 条：拦截器只有请求体、**拿不到变更前的值**，
    //    所以「改价 / 调金币 / 改配置」这类需要 before/after 的操作
    //    必须由 Service 显式写一条带完整 `detail` 的日志。
    //    免费集数正是这类 —— 它是转化率杠杆，上线后改小会让
    //    「昨天能免费看的用户今天要付费」，是客诉与退款的源头。
    //    只记一个 `after` 的话，事后根本判断不出「改没改过、改了多少」。
    //
    //    因此控制器上**不标 `@LogAction`**（否则会写出两条语义不同的日志）。
    await this.prisma.adminOperationLog.create({
      data: {
        adminUserId: admin.id,
        action: 'FREE_EPISODES',
        targetType: 'drama',
        targetId: id,
        detail: {
          before: drama.freeEpisodeCount,
          after: dto.freeEpisodeCount,
        },
      },
    });

    return toDramaVo(row);
  }

  /**
   * 增量集提交审核（批量）。`POST /episodes/submit`。
   *
   * ⚠️ **归属校验是整体的** —— 任一 id 不属于调用者可操作的剧就整体拒绝，
   * 不能「逐个查、跳过查不到的」：那会让「A 提交时混进 B 的集」变成一个
   * **静默的部分成功**。
   */
  async submitEpisodes(
    admin: CurrentAdminEntity,
    dto: SubmitEpisodesDto,
  ): Promise<SubmitEpisodesVo> {
    const ids = [...new Set(dto.ids)];

    const eps = await this.prisma.dramaEpisode.findMany({
      where: {
        id: { in: ids },
        drama: admin.role === AdminRole.CREATOR ? { creatorId: admin.id } : {},
      },
      select: {
        id: true,
        dramaId: true,
        auditStatus: true,
        mediaStatus: true,
        drama: { select: { auditStatus: true, shelfStatus: true } },
      },
    });

    // ⚠️ 条数对不上就是有越权 id（或不存在），**整体拒绝**
    if (eps.length !== ids.length) {
      throw new BizException(EC.ADMIN_EPISODE_NOT_FOUND_OR_FORBIDDEN);
    }

    // ⚠️ 要求剧必须**在架**：提交后集是 `PENDING`，而 `b04` 的
    //    「全局待审增量集」队列要求 `drama.shelfStatus = ONLINE`。
    //    剧不在线时提交，这一集**审核员在任何入口都看不到**
    //    （剧级队列要求剧 `PENDING`，也不匹配），而创作者又删不掉它 ——
    //    唯一的"撤回"是剧级的，会把整部剧打回 `DRAFT` 逼他重审全剧。
    //
    //    ⚠️ **必须逐个剧校验，不能只看 `eps[0]`。** 同一个创作者名下可以有多部剧
    //    （A 在架、B 是草稿），批量提交时 id 可以**跨剧**。只看第一条的话，
    //    B 的集会被推进 `PENDING` 而 B 剧不在线 —— 正是上面描述的那个死胡同，
    //    而且 `recompute` 还会把 B 剧拖成 `PENDING`。
    for (const drama of new Map(
      eps.map((e) => [e.dramaId, e.drama]),
    ).values()) {
      if (drama.auditStatus !== 'APPROVED' || drama.shelfStatus !== 'ONLINE') {
        throw new BizException(
          EC.DRAMA_STATE_FORBIDS_OPERATION,
          '剧必须处于在架状态才能提交增量集',
        );
      }
    }

    // ⚠️ 只处理 `DRAFT` / `REJECTED`；`APPROVED` / `PENDING` 的**跳过**（幂等）
    const target = eps.filter(
      (e) => e.auditStatus === 'DRAFT' || e.auditStatus === 'REJECTED',
    );

    // 切片未就绪的**报错**（不是跳过）—— 让创作者补传，
    // 而不是提交上去以后审核员点通过才命中 20504
    const notReady = target.filter((e) => e.mediaStatus !== 'READY');
    if (notReady.length > 0) {
      throw new BizException(EC.EPISODE_MEDIA_NOT_UPLOADED);
    }

    if (target.length === 0) {
      return { processed: 0, skipped: eps.length };
    }

    const targetIds = target.map((e) => e.id);
    const dramaIds = [...new Set(target.map((e) => e.dramaId))];

    await this.prisma.$transaction(async (tx) => {
      await tx.dramaEpisode.updateMany({
        where: {
          id: { in: targetIds },
          auditStatus: { in: ['DRAFT', 'REJECTED'] },
        },
        data: { auditStatus: 'PENDING', auditRemark: null },
      });
      await tx.dramaAuditLog.createMany({
        // ⚠️ **每条日志用它自己的 `dramaId`**，不能用 `dramaIds[0]` ——
        //    跨剧批量时那会把 B 剧的提交记到 A 剧头上，事后追责必错
        data: target.map((e) => ({
          dramaId: e.dramaId,
          episodeId: e.id,
          auditorId: admin.id,
          action: 'PENDING',
          remark: '创作者提交',
        })),
      });
      // 剧已上线 → `recompute` 分支 ① 早退，剧状态不变（见 5.15 的调用点表）。
      // ⚠️ `allowPublish: false` —— 本接口是**内容编辑**（新增集的提交），
      //    按 5.15 的通用规则只允许把剧状态往下推。传 `true` 虽然今天无害
      //    （正常路径下剧必 `APPROVED` → 分支 ① 早退），但那是依赖巧合
      for (const dramaId of dramaIds) {
        await this.dramaStatus.recompute(tx, dramaId, { allowPublish: false });
      }
    });

    return {
      processed: targetIds.length,
      skipped: eps.length - targetIds.length,
    };
  }

  /**
   * 剧集重排。`PUT /dramas/:id/episodes/reorder`。
   *
   * ⚠️ 三个坑（见 5.8）：
   * 1. **写回时只按 `id` 定位 = 跨租户写** —— 混入别人的 `episodeId` 会
   *    静默改掉别人的顺序，或撞 `P2002` 报 500
   * 2. **不校验 id 集合完整性** —— 只传一部分的话，其余集永久留在 `epNo`
   *    的偏移区间里，而 `isFree` 按 `epNo` 判，它们从此永远非免费
   * 3. **`epNo` 变了 `isFree` 没跟着变** —— 免费窗口留在旧的前 N 集
   */
  async reorderEpisodes(
    admin: CurrentAdminEntity,
    dramaId: number,
    dto: ReorderEpisodesDto,
  ): Promise<void> {
    const drama = await this.loadOwnedDrama(admin, dramaId);
    const orderedIds = dto.episodeIds;

    // 矩阵：重排只在 DRAFT / REJECTED 允许（在架 🔒 / 下架中 🔒 先撤回）
    this.assertDramaContentEditable(drama);

    // ⚠️ **整个事务要能被重试。** 两个不同排列的并发重排，会在写回循环里
    //    以**相反顺序**加行锁 → 死锁（`P2034`）。实测 5 并发 × 3 轮，
    //    15 次里 10~11 次直接 500。死锁是并发下的正常现象，正确做法是重试。
    await retryOnConflict(() =>
      this.prisma.$transaction(async (tx) => {
        // ① 必须是本剧剧集的一个**排列**
        const own = await tx.dramaEpisode.findMany({
          where: { dramaId },
          select: { id: true },
        });
        const ownSet = new Set(own.map((e) => e.id));
        const uniq = new Set(orderedIds);
        if (
          uniq.size !== orderedIds.length || // 有重复
          orderedIds.length !== ownSet.size || // 少了或多了
          orderedIds.some((epId) => !ownSet.has(epId)) // 混进了别人的
        ) {
          throw new BizException(EC.DRAMA_STATE_FORBIDS_OPERATION);
        }

        // ② 先整体挪到一个**不会被占用的区间**。
        //
        // ⚠️ **这一步不能省** —— 实测（把下面那条 CASE 单独跑）会撞
        //    `Duplicate entry '<dramaId>-<epNo>'`：MySQL 在一条 UPDATE 内部
        //    是**逐行**检查唯一索引的，把第 1 集改成 2 时第 2 集还占着 2。
        //    「一条 CASE 写完」必须配一次前置偏移。
        //
        //    代价只有一条语句（所有行同增一个常量，目标区间与源区间不重叠，
        //    所以这一步本身不会撞唯一键）。
        await tx.dramaEpisode.updateMany({
          where: { dramaId },
          data: { epNo: { increment: EPNO_OFFSET } },
        });

        // ③ 按目标顺序**一条 SQL 写完**。
        //
        // ⚠️ **不能像早期实现那样「先整体偏移 + 再逐个写回」。**
        //    `ep_no` 上有 `UNIQUE(drama_id, ep_no)`，N 条独立的 UPDATE
        //    每条都在移动唯一索引里的条目 —— 两个并发事务若以**不同的用户顺序**
        //    写回，就会以相反顺序加索引锁 → 死锁。
        //    实测 5 并发 × 3 轮，15 次里 10~11 次直接 `90002` + HTTP 500。
        //
        //    改成「一次偏移 + 一条 CASE」之后：
        //    · 从 N+1 条语句降到 **2 条** —— 每条都是对全集的一次性操作，
        //      锁的获取顺序由 MySQL 按索引决定，不再依赖用户给的顺序
        //    · 100 集从 101 次往返降到 2 次
        //    （剩下的死锁概率由外层 `retryOnConflict` 兜底 —— 它现在
        //      也认 `P2034` 写冲突）
        //    用 `Prisma.sql` 的片段拼接而不是拼字符串 —— 值与占位符
        //    由 Prisma 一一绑定，读代码的人也不会误以为这里有注入面
        const cases = Prisma.join(
          orderedIds.map(
            (epId, i) => Prisma.sql`WHEN ${epId} THEN ${i + 1}`,
          ),
          ' ',
        );
        //    ⚠️⚠️ **这里刻意 *不* 刷 `updated_at`。**
        //       它是原生 SQL，Prisma 的 `@updatedAt` 不会生效，DDL 也没有
        //       `ON UPDATE CURRENT_TIMESTAMP` —— 看起来像「漏了」，
        //       但补上会**弄坏队列**：
        //
        //       队列的「已等待 X 小时」正是取 PENDING 集的 `updated_at`
        //       （`b04-audit` 6.6，按它升序 = 先提交的先审）。重排若能刷新它，
        //       一个等待中的待审集会被重置成「刚提交」，**掉到队尾**。
        //
        //       对照：`admin-audit.service.ts` 的 `review` 也用了原生 SQL，
        //       但那里**必须**手写 `updated_at = NOW(3)` —— 因为状态派生的
        //       分支④按它挑「最近一条驳回理由」。两处要求相反，别互相抄。
        const affected = await tx.$executeRaw(
          Prisma.sql`
            UPDATE drama_episode
               SET ep_no = CASE id ${cases} END
             WHERE drama_id = ${dramaId}
               AND id IN (${Prisma.join(orderedIds)})
          `,
        );
        // ⚠️ 受影响行数必须等于集数 —— 少一行说明有 id 不属于本剧
        //    （上面的排列校验与这里之间隔着 await，纵深防御）
        if (affected !== orderedIds.length) {
          throw new BizException(EC.DRAMA_STATE_FORBIDS_OPERATION);
        }

        // ④ **重跑 `isFree` 同步** —— `epNo` 全变了，免费窗口必须跟着移
        await this.syncFreeFlags(tx, dramaId, drama.freeEpisodeCount);

        // ⑤ ⚠️ **`allowPublish: false`** —— `epNo` 与剧状态无关，
        //    重排不该产生任何发布副作用
        await this.dramaStatus.recompute(tx, dramaId, { allowPublish: false });
      }),
    );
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

  /**
   * 上下架的审计日志。
   *
   * ⚠️ **动作名按方向分两个**（`DRAMA_ONLINE` / `DRAMA_OFFLINE`），
   * 而不是一个 `DRAMA_SHELF` —— `s00-common` §6.4 的高危操作清单里
   * 登记的就是这两个名字。合成一个的话，按登记名去检索审计**一条都查不到**，
   * 而这种可检索性正是它被列进高危清单的原因（下架会引发创作者申诉）。
   *
   * `detail` 带上**联动了多少个集**：只改剧不改集是曾经出过的严重漏洞
   * （下架后内容照播），记下这个数字，事后一眼能看出当时联动生效没有。
   */
  private async writeShelfLog(
    tx: Tx,
    admin: CurrentAdminEntity,
    dramaId: number,
    direction: 'ONLINE' | 'OFFLINE',
    affectedEpisodes: number,
  ): Promise<void> {
    await tx.adminOperationLog.create({
      data: {
        adminUserId: admin.id,
        action: direction === 'ONLINE' ? 'DRAMA_ONLINE' : 'DRAMA_OFFLINE',
        targetType: 'drama',
        targetId: dramaId,
        detail: { shelfStatus: direction, affectedEpisodes },
      },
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
    vipDiscount: d.vipDiscount,
    vipFreeEpisodeCount: d.vipFreeEpisodeCount,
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
