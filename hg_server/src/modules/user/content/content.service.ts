import { Injectable } from '@nestjs/common';

import { canPlay, vipCoinPrice } from '../../../common/access/can-play.js';
import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import { EC } from '../../../common/constants/error-code.js';
import {
  pageResult,
  MAX_PAGE_SIZE,
  type PageResult,
} from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { buildSliceSigner } from '../../../common/play/slice-url.js';
import { CosService } from '../../../common/storage/cos.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { FinishStatus } from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type {
  DramaSort,
  ListDramasDto,
  RankingType,
} from './dto/content.dto.js';

/**
 * 可见性口径 —— **c03 的全部读接口都必须带上它**（`docs/c03-content.md` §5.3）。
 *
 * ⚠️ 漏写的后果是「未过审 / 已下架的内容直接暴露给 C 端用户」，
 *    属于重大事故。所以它不是散落在各处的字面量，而是这一处辅助函数
 *    （每次返回新对象，避免被调用方就地改动后污染其他接口）。
 */
export function whereVisible(): Prisma.DramaWhereInput {
  return {
    auditStatus: 'APPROVED',
    shelfStatus: 'ONLINE',
  };
}

/**
 * `/dramas?sort=` 的三个口径 —— **S0-3b 已定稿**（`docs/c03-content.md` §2.2）。
 *
 * ⚠️ 与榜单口径**共用同一份定义**（§5.5）：`hot` / `newest` 必须与
 *    `/rankings?type=hot|newest` 逐字一致，否则会出现「榜单第 1 名
 *    与最热列表第 1 名不是同一部剧」。
 *
 * ⚠️ **不要照抄后台的 `sort DESC, createdAt DESC`** —— 后台关心「最近建的行」，
 *    C 端用 `publishedAt` 做次级键（`createdAt` 是建草稿的时间，会把
 *    「3 个月前建、今天才上线」的剧埋掉）。§2.2 有完整理由。
 *
 * ⚠️ 每个取值都以 `id DESC` 兜底：`playCount` 相同的剧很多，没有确定性
 *    兜底键时 MySQL 行序不稳定，**翻页会重复 / 漏项**。
 */
const DRAMA_ORDER_BY: Record<
  DramaSort,
  Prisma.DramaOrderByWithRelationInput[]
> = {
  default: [{ sort: 'desc' }, { publishedAt: 'desc' }, { id: 'desc' }],
  hot: [{ playCount: 'desc' }, { id: 'desc' }],
  newest: [{ publishedAt: 'desc' }, { id: 'desc' }],
};

/** 榜单排序口径（`docs/c03-content.md` §5.5）。`rising` 见 `risingVelocity` */
const RANKING_ORDER_BY: Record<
  Exclude<RankingType, 'rising'>,
  Prisma.DramaOrderByWithRelationInput[]
> = {
  hot: [{ playCount: 'desc' }, { id: 'desc' }],
  newest: [{ publishedAt: 'desc' }, { id: 'desc' }],
  finished: [{ playCount: 'desc' }, { id: 'desc' }],
};

/** 榜单缓存 TTL（5 分钟）。榜单数据变化慢，见 §5.5 */
export const RANKING_CACHE_TTL_MS = 5 * 60 * 1000;

/** 日期毫秒数 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** 剧卡片所需的列（`list[]` 与榜单元素共用同一个模型） */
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

/**
 * 剧卡片 VO —— `/dramas` 的 `list[]` 与 `/rankings` 的元素**逐个字段相同**。
 *
 * ⚠️ 字段的唯一事实来源是 `prisma/schema.prisma`（§2.1）。**没有依据的字段
 *    一个都不要加**：这里既没有 `videoUrl`（§5.1），也没有单集定价
 *    （定价只在剧详情返回，见 App 契约 `content_drama_list.yaml`）。
 */
export interface DramaCardVo {
  id: number;
  title: string;
  /** **带签名的绝对 URL**（`buildSliceSigner`）；库里没有封面（`''`）时为 `null` */
  cover: string | null;
  description: string | null;
  categoryName: string | null;
  totalEpisodes: number;
  freeEpisodeCount: number;
  playCount: number;
  favoriteCount: number;
  likeCount: number;
  finishStatus: FinishStatus;
}

/** `category.id / name / icon / sort`。**不含 `status`** —— 只查 ENABLED，返回它没有信息量 */
export interface CategoryVo {
  id: number;
  name: string;
  icon: string | null;
  sort: number;
}

/** `tag.id / name / sort`。⚠️ `tag` 表**没有 `icon` 列**，不要返回它、也不要 `null` 占位 */
export interface TagVo {
  id: number;
  name: string;
  sort: number;
}

export interface DramaTagVo {
  id: number;
  name: string;
}

export interface DramaEpisodeVo {
  id: number;
  epNo: number;
  title: string | null;
  durationMs: number;
  isFree: boolean;
  likeCount: number;
  commentCount: number;
  /**
   * 当前用户**是否点过赞**这一集。
   *
   * ⚠️ **未登录为 `null`（不是 `false`）** —— 与 `isFavorite` **同一口径**。
   *    客户端据此区分「没登录」与「没点赞」，不得把 `null` 当成「未点赞」渲染。
   *
   * ## 为什么必须有这个字段
   *
   * 点赞是**集维度**（`user_like`），而**写接口只在动作之后才回 `liked`** ——
   * 于是播放页刷新后**拿不到点赞态的初值**：用户明明赞过，图标却显示未选中，
   * 想取消要点两下（点一下拿到 `liked:true` 变实心、再点一下才取消）。
   * 详情里的剧集列表是**唯一**能在「动作发生之前」给出初值的地方，
   * 与 `DramaDetailVo.favoriteCount` 为收藏动作提供初值是同一个道理。
   *
   * ⚠️ `likeCount` 是**所有人可见的社会证明**，本字段是**当前用户的私有状态** ——
   *    两个字段不要合并（同 `favoriteCount` / `isFavorite` 的关系）。
   */
  isLiked: boolean | null;
  /** 服务端判定的可播状态（`canPlay` 纯函数），前端据此显示锁图标 */
  canPlay: boolean;
}

export interface DramaDetailVo {
  id: number;
  title: string;
  /** **带签名的绝对 URL**（与列表 / 榜单 / play 观看历史同一口径）；`''` → `null` */
  cover: string | null;
  description: string | null;
  categoryId: number | null;
  categoryName: string | null;
  tags: DramaTagVo[];
  totalEpisodes: number;
  freeEpisodeCount: number;
  episodePriceCoin: number;
  /**
   * 会员折扣（折，0–10）：`0` = 会员免费看该剧，`10` = 会员无优惠。
   *
   * 折扣是**剧级单一字段**（整剧统一，与 `episodePriceCoin` 同组同锁）。
   */
  vipDiscount: number;
  /**
   * VIP 免费截止集数：有效 VIP 且 `epNo <= 本值` 的付费集对会员免费。
   *
   * `0` = 关闭该功能（存量剧默认 0）。与 `episodePriceCoin` / `vipDiscount`
   * 同属钱组、同组同锁（`publishedAt` 非空后不可改）。
   *
   * ⚠️ 客户端据此渲染「会员免费」标记；**不要**把它与 `freeEpisodeCount` 合并 ——
   *    免费集是 `epNo <= freeEpisodeCount`（所有人可看），窗口是
   *    `epNo <= vipFreeEpisodeCount`（仅有效 VIP），两个字段的受众不同。
   */
  vipFreeEpisodeCount: number;
  /**
   * 会员折后单价（**金币，服务端已按 `floor` 取整**）。
   *
   * ⚠️ 与 `episodePriceCoin` 的分工：后者是**原价**（所有人看的价），
   *    这个才是会员实付价；未登录 / 非会员仍按 `episodePriceCoin` 付费。
   * ⚠️ 客户端**只展示**这个字段，**不得自己乘折扣**（`vipDiscount` 只用于文案）。
   */
  vipPriceCoin: number;
  finishStatus: FinishStatus;
  playCount: number;
  /**
   * **整剧的收藏总数**（`drama.favorite_count`）—— 与列表卡片
   * `DramaCardVo.favoriteCount` **同源同值**。
   *
   * ⚠️ 与 `isFavorite` **是两个字段，不要合并**：这个所有人看得见（社会证明），
   *    那个是「当前用户收没收藏」。详情页在**收藏动作发生之前**也要显示数字，
   *    而 `c06` 的收藏接口只在动作之后才回 `favoriteCount` —— 初始值只能来自这里。
   *
   * ⚠️ **恒为整数、无 `null`**（`isFavorite` 才有 `null` 语义；把它的 `null`
   *    当成 0 渲染会把「没登录」显示成「0 人收藏」）。
   */
  favoriteCount: number;
  /** 未登录为 `null`（**不是 `false`**）—— 客户端不得当成「未收藏」 */
  isFavorite: boolean | null;
  creatorName: string;
  resumeEpisodeId: number | null;
  resumeProgressMs: number | null;
  episodes: DramaEpisodeVo[];
}

/**
 * 「飙升」用的近似日均播放量（`docs/c03-content.md` §5.5 的唯一算法定义）。
 *
 * ⚠️ 口径是**历史日均**（`playCount / max(1, daysSince(publishedAt))`），
 *    **不是近 7 天增量** —— 当前 schema 没有播放明细表。一部上线 100 天、
 *    总播放 10 万的老剧（日均 1000）会排在「上线 3 天、总播放 2000」
 *    （日均 667）的新剧前面，即使后者正在快速起量。文案不得暗示实时飙升。
 *
 * `publishedAt` 为 null（理论上不该出现在可见剧上）时返回 0 —— 没有发布日期
 * 就无从谈"日均"，当作不飙升，而不是当成"刚刚上线"霸榜。
 */
export function risingVelocity(
  playCount: number,
  publishedAt: Date | null,
  now: number = Date.now(),
): number {
  if (!publishedAt) return 0;
  const days = Math.max(1, (now - publishedAt.getTime()) / DAY_MS);
  return playCount / days;
}

/** 桶内 cover key → 可访问的绝对 URL；(rawCover) => string | null */
export type CoverSigner = (rawCover: string) => string | null;

/**
 * `cover` 由**库内相对 key** 变成**可访问的绝对 URL**。
 *
 * ⚠️ 契约（`docs/c03-content.md:35,44,88,93` 四处示例）要求
 *    `"cover": "https://..."`，而库里的值是 `cover/162/xxx.jpg`（桶内相对路径），
 *    **桶是私有读写** —— 直接吐 key 会让 App 的封面全部裂图。
 *
 * ⚠️ 空值（`''`）→ `null`，**不要给客户端空字符串** —— 空串在客户端会被当成
 *    「有个地址但加载失败」，而 `null` 才能渲染占位图。口径与
 *    `play.service.ts` 的观看历史 `cover` **完全一致**。
 */
export function toCoverUrl(
  rawCover: string | null,
  signer: (key: string) => string,
): string | null {
  if (rawCover === null || rawCover === '') return null;
  return signer(rawCover);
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

/** 卡片与榜单都需要的 category 关联（**用 include 避免 N+1**，见 §5.7） */
const CARD_INCLUDE = { category: { select: { name: true } } } as const;

/**
 * C 端内容查询（`c03-content`）。前缀 `/api/user/content`。
 *
 * ⚠️ **本模块绝不返回 `videoUrl`**（§5.1）：裸 m3u8 地址会被盗刷 CDN；
 *    播放地址只能从 `c05-play` 拿（那里做付费闸门 + 签名 + 短时效）。
 *    代码复审时全文搜 `videoUrl`，确认它不出现在本模块的任何 `select` 里。
 */
@Injectable()
export class ContentService {
  /**
   * 榜单缓存：`type → { createdAt, rows }`。
   *
   * 进程内 Map 即可 —— MVP 单实例，榜单 5 分钟内不变是**契约允许**的行为
   * （§2.1：「短时间内重复请求结果可以不变（不是 bug）」）。
   * 多实例时各缓存各的，最坏也只是不同实例的结果差 5 分钟，不影响正确性。
   */
  private readonly rankingCache = new Map<
    RankingType,
    { createdAt: number; rows: DramaCardVo[] }
  >();

  /**
   * 封面签名器。口径与 `play.service.ts` **完全一致** ——
   * 同一个 `buildSliceSigner`：配了 `CDN_BASE + CDN_AUTH_KEY` 走 CDN TypeD 签名，
   * 否则走 **COS 预签名**（`c03` 与 `c05` 的封面必须是同一个地址形态，
   * 否则同一部剧在剧场页和观看历史里的封面会一个能看一个裂）。
   */
  private readonly sliceSigner: (key: string) => string;

  /** `cover` 出口的唯一入口：空值 → null，非空 → 带签名的绝对 URL */
  private readonly coverUrl: CoverSigner = (rawCover) =>
    toCoverUrl(rawCover, this.sliceSigner);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cos: CosService,
  ) {
    this.sliceSigner = buildSliceSigner({
      // ⚠️ 以回调注入 —— `common/play` 是纯逻辑，不该把 COS SDK 拖进去
      cosPresign: (key) => this.cos.getSignedUrl(key),
    }).signer;
  }

  // ────────────────────────── 分类 / 标签 ──────────────────────────

  /**
   * `GET /categories` —— 公开、无请求参数、**不分页，裸数组**。
   *
   * 只查 `status = ENABLED`，排序 `sort ASC, id ASC`（与后台同口径）。
   * 分类为空时返回 `[]`。
   */
  async listCategories(): Promise<CategoryVo[]> {
    const rows = await this.prisma.category.findMany({
      where: { status: 'ENABLED' },
      orderBy: [{ sort: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, icon: true, sort: true },
    });
    // 显式挑字段而不直接 return rows —— 将来加列时不会「自动」泄漏到 C 端
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      icon: c.icon,
      sort: c.sort,
    }));
  }

  /**
   * `GET /tags` —— 公开、无请求参数、**不分页，裸数组**。
   *
   * ⚠️ **`tag` 表没有 `icon` 列**（只有 `category` 有）。
   *    不要返回 `icon`，也不要返回 `null` 占位 —— 「没有这个字段」和
   *    「这个字段是 null」对客户端是两件事（后者会被渲染成空图标位）。
   */
  async listTags(): Promise<TagVo[]> {
    const rows = await this.prisma.tag.findMany({
      where: { status: 'ENABLED' },
      orderBy: [{ sort: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, sort: true },
    });
    return rows.map((t) => ({ id: t.id, name: t.name, sort: t.sort }));
  }

  // ────────────────────────── 剧列表 ──────────────────────────

  /**
   * `GET /dramas` —— 可选登录；分类 / 标签筛选 + `sort` + 页码分页。
   *
   * 参数**正交**：先过滤 → 再排序 → 最后分页（§2.2）。
   * 响应 `{ list, total, page, pageSize }` —— **无 `totalPages`**。
   *
   * `count` 与 `findMany` 并发发出；`categoryName` 用 `include` 取，
   * 一次查询拿全，避免 N+1（§5.7）。
   */
  async listDramas(query: ListDramasDto): Promise<PageResult<DramaCardVo>> {
    const where: Prisma.DramaWhereInput = {
      ...whereVisible(),
      ...(query.categoryId !== undefined
        ? { categoryId: query.categoryId }
        : {}),
      // 标签是剧-标签多对多，按 tagId 过滤走关系条件（不是 drama 表上的列）
      ...(query.tagId !== undefined
        ? { tags: { some: { tagId: query.tagId } } }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.drama.findMany({
        where,
        orderBy: DRAMA_ORDER_BY[query.sort ?? 'default'],
        skip: query.skip,
        take: query.take,
        include: CARD_INCLUDE,
      }),
      this.prisma.drama.count({ where }),
    ]);

    return pageResult(
      rows.map((row) => toCardVo(row, this.coverUrl)),
      total,
      query,
    );
  }

  // ────────────────────────── 剧详情 ──────────────────────────

  /**
   * `GET /dramas/:id` —— 可选登录；含剧集列表与逐集可播状态。
   *
   * ⚠️ 不存在 / 未过审 / 已下架**统一 `20601`**，不区分 —— 否则可被用来
   *    探测未发布内容（§六）。
   *
   * ⚠️ `totalEpisodes` **可能大于** `episodes.length`：增量集在过审前是
   *    `OFFLINE`，不出现在数组里。**不要"顺手"把数组补齐到 `totalEpisodes`**
   *    —— 那样会给不存在的集渲染出可点击的宫格（App 契约明确要求用数组长度）。
   */
  async getDrama(
    user: CurrentUserEntity | null,
    id: number,
  ): Promise<DramaDetailVo> {
    const drama = await this.prisma.drama.findFirst({
      where: { id, ...whereVisible() },
      include: {
        category: { select: { name: true } },
        creator: { select: { nickname: true } },
        tags: { include: { tag: { select: { id: true, name: true } } } },
      },
    });

    if (!drama) throw new BizException(EC.DRAMA_NOT_AVAILABLE);

    // ⚠️ 闸门要用剧级定价（会员折扣）—— 详情查询是 `include`，整行都在手上，不必再查库
    const pricing = {
      episodePriceCoin: drama.episodePriceCoin,
      vipDiscount: drama.vipDiscount,
      // VIP 免费窗口：0 = 关闭，逐字回落旧行为
      vipFreeEpisodeCount: drama.vipFreeEpisodeCount,
    };

    const [episodes, favorite, unlockRows, history, likeRows] = await Promise.all([
      // ⚠️ 只给 ONLINE 的集 —— 未过审的新集不展示（§5.4）
      // ⚠️ select 里**没有** videoUrl / hlsKey / videoSize（§5.1）
      this.prisma.dramaEpisode.findMany({
        where: { dramaId: id, shelfStatus: 'ONLINE' },
        orderBy: { epNo: 'asc' },
        select: {
          id: true,
          epNo: true,
          title: true,
          durationMs: true,
          isFree: true,
          likeCount: true,
          commentCount: true,
        },
      }),
      user
        ? this.prisma.userFavorite.findUnique({
            where: { userId_dramaId: { userId: user.id, dramaId: id } },
            select: { id: true },
          })
        : Promise.resolve(null),
      // 一次查出该用户在此剧的全部解锁记录，装进 Set 逐集判定 —— **不在循环里查库**（§5.2）
      user
        ? this.prisma.episodeUnlock.findMany({
            where: { userId: user.id, dramaId: id },
            select: { episodeId: true },
          })
        : Promise.resolve([]),
      user
        ? this.prisma.playHistory.findUnique({
            where: { userId_dramaId: { userId: user.id, dramaId: id } },
            select: { episodeId: true, progressMs: true },
          })
        : Promise.resolve(null),
      // 该用户在此剧点过赞的集 —— 一次查全装 Set，**不在循环里查库**（同 `unlockRows`）。
      // ⚠️ `user_like` **没有** `dramaId` 列，所以走 `episode` 关系过滤（不像
      //    `episode_unlock` 那样能直接按 `dramaId` 查）。
      user
        ? this.prisma.userLike.findMany({
            where: { userId: user.id, episode: { dramaId: id } },
            select: { episodeId: true },
          })
        : Promise.resolve([]),
    ]);

    const unlockedEpisodeIds = new Set(unlockRows.map((u) => u.episodeId));
    const likedEpisodeIds = new Set(likeRows.map((l) => l.episodeId));
    const now = new Date();

    return {
      id: drama.id,
      title: drama.title,
      cover: this.coverUrl(drama.cover),
      description: drama.description,
      categoryId: drama.categoryId,
      categoryName: drama.category?.name ?? null,
      tags: drama.tags.map((t) => ({ id: t.tag.id, name: t.tag.name })),
      totalEpisodes: drama.totalEpisodes,
      freeEpisodeCount: drama.freeEpisodeCount,
      episodePriceCoin: drama.episodePriceCoin,
      vipDiscount: drama.vipDiscount,
      vipFreeEpisodeCount: drama.vipFreeEpisodeCount,
      // ⚠️ 价格由服务端算好下发，客户端不得自己乘折扣
      vipPriceCoin: vipCoinPrice(pricing),
      finishStatus: drama.finishStatus,
      playCount: drama.playCount,
      // ⚠️ `findFirst` 用的是 `include`（不是 `select`），所以整行标量都在手上，
      //    无需为此改查询 —— 只需要把它放进 VO
      favoriteCount: drama.favoriteCount,
      // 未登录是 null（不是 false）—— 客户端据此区分「没登录」与「没收藏」
      isFavorite: user ? favorite !== null : null,
      creatorName: drama.creator.nickname,
      resumeEpisodeId: history?.episodeId ?? null,
      resumeProgressMs: history?.progressMs ?? null,
      // 逐集状态实时判定，**不缓存** —— VIP 到期 / 刚解锁必须立刻反映（§七）
      episodes: episodes.map((ep) => ({
        id: ep.id,
        epNo: ep.epNo,
        title: ep.title,
        durationMs: ep.durationMs,
        isFree: ep.isFree,
        likeCount: ep.likeCount,
        commentCount: ep.commentCount,
        // 未登录是 null（不是 false）—— 客户端据此区分「没登录」与「没点赞」
        isLiked: user ? likedEpisodeIds.has(ep.id) : null,
        canPlay: canPlay(user, ep, unlockedEpisodeIds, pricing, now),
      })),
    };
  }

  // ────────────────────────── 榜单 ──────────────────────────

  /**
   * `GET /rankings` —— 公开、**不分页（裸数组）**、**不返回 `rank`**。
   *
   * 名次由客户端按数组下标派生，服务端不承诺该字段（§2.1）。
   * 结果有 5 分钟缓存 —— 短时间重复请求不变是契约允许的，不是 bug。
   */
  async listRankings(type: RankingType, limit: number): Promise<DramaCardVo[]> {
    const safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_SIZE);
    const rows = await this.loadRanking(type);
    return rows.slice(0, safeLimit);
  }

  /** 带 5 分钟缓存地取某个榜单的**全量前 100 名**，`limit` 只做切片 */
  private async loadRanking(type: RankingType): Promise<DramaCardVo[]> {
    const cached = this.rankingCache.get(type);
    if (cached && Date.now() - cached.createdAt < RANKING_CACHE_TTL_MS) {
      return cached.rows;
    }

    const rows = await this.queryRanking(type);
    this.rankingCache.set(type, { createdAt: Date.now(), rows });
    return rows;
  }

  private async queryRanking(type: RankingType): Promise<DramaCardVo[]> {
    if (type === 'rising') {
      // ⚠️ `velocity` 是 playCount 与 publishedAt 的派生量，MySQL 侧没有这一列，
      //    也没有函数索引 —— Prisma 无法 ORDER BY 表达式。所以取全量可见剧
      //    在内存里算。榜单有 5 分钟缓存兜着，且 MVP 数据量有限；
      //    精确化要等 `drama_play_daily` 汇总表（M2，见 §5.5）。
      const all = await this.prisma.drama.findMany({
        where: whereVisible(),
        include: CARD_INCLUDE,
        // 取数顺序不影响结果（下面重排），加 id 只是让这次查询本身确定
        orderBy: [{ id: 'asc' }],
      });

      const now = Date.now();
      return all
        .map((row) => ({
          vo: toCardVo(row, this.coverUrl),
          velocity: risingVelocity(row.playCount, row.publishedAt, now),
        }))
        // 并列时 `id DESC` 兜底，保证两次请求的次序一致（同 §2.2 的理由）
        .sort((a, b) => b.velocity - a.velocity || b.vo.id - a.vo.id)
        .slice(0, MAX_PAGE_SIZE)
        .map((x) => x.vo);
    }

    const rows = await this.prisma.drama.findMany({
      where:
        type === 'finished'
          ? { ...whereVisible(), finishStatus: 'FINISHED' }
          : whereVisible(),
      orderBy: RANKING_ORDER_BY[type],
      take: MAX_PAGE_SIZE,
      include: CARD_INCLUDE,
    });

    return rows.map((row) => toCardVo(row, this.coverUrl));
  }
}
