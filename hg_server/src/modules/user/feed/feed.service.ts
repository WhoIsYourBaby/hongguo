import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import {
  cursorResult,
  type CursorResult,
  type CursorQueryDto,
} from '../../../common/dto/pagination.dto.js';
import { buildSliceSigner } from '../../../common/play/slice-url.js';
import { CosService } from '../../../common/storage/cos.service.js';
import {
  AuditStatus,
  ShelfStatus,
  type FinishStatus,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import {
  buildCandidatePool,
  FEED_POOL_TTL_MS,
  rankForUser,
  type FeedCandidate,
  type FeedWatchState,
  type ScoredDrama,
} from './feed-score.js';
import {
  encodeFeedCursor,
  parseFeedCursor,
  sliceFeedPage,
} from './feed-page.js';

/**
 * 推荐流条目（`docs/c04-feed.md:22-32` 的响应契约）。
 *
 * ⚠️ **绝不返回 `videoUrl`** —— feed 只下发剧的元信息，播放凭证由客户端
 * 对「当前可视 + 后 2 条」单独调 `c05-play`（`c04-feed.md:82-89`）。
 *
 * ⚠️ `cover` 是**带签名的绝对 URL**，不是桶内 key：桶是私有读写，
 * 直接吐 `cover/162/xxx.jpg` 客户端会全部裂图。口径与 `c05-play` 完全一致
 * （`play.service.ts` 的 `sliceSigner`）。
 */
export interface FeedItemVo {
  id: number;
  title: string;
  /** 带签名的绝对 URL；库内为空串时给 `null`（§8.1 空值一律 null） */
  cover: string | null;
  categoryName: string | null;
  totalEpisodes: number;
  freeEpisodeCount: number;
  finishStatus: FinishStatus;
  /** 看过 → 续播集 id；没看过 → null（`c04-feed.md:27`） */
  resumeEpisodeId: number | null;
  /** 看过 → 该集进度毫秒；没看过 → null */
  resumeProgressMs: number | null;
  /**
   * 首集 id（「无观看记录时从第 1 集起播」用）—— 与 `resumeEpisodeId` 并列。
   *
   * ⚠️ 没有它，客户端只能对每条再打一次 `c03` 详情（`episodes[0].id`），
   *    推荐流「当前 + 后 2 条」的预取就变成**每屏 3 次额外请求**（首页 N+1）。
   *    本字段在**候选池构建时**由一次嵌套 select 取到，响应阶段零额外查询。
   *
   * 口径与 c03 详情**逐字一致**：`shelfStatus = ONLINE`、`epNo` 升序的第一条 ——
   * 两边给出同一个集 id，客户端无论走哪条路都得到同一集。
   * 该剧当前没有 `ONLINE` 的集 → `null`。
   */
  firstEpisodeId: number | null;
  /**
   * 剧简介（首页信息区「简介摘要（可展开）」用）。
   *
   * ⚠️ 它来自**候选池那次 SELECT 的同一行**（多取一列），所以**不增加查询**；
   *    App 因此不需要为简介再打一次 c03 详情。
   * 库内为空 + 没有简介 → `null`（客户端据此决定要不要渲染简介块与「展开简介」）。
   * 与 c03 详情的同名字段**同源**（同一列），取值必然一致。
   */
  description: string | null;
  /** 曝光埋点用。**首版只透传、不上报**（`feed_home.yaml` D15） */
  reason: string;
}

/**
 * `reason` 的两个取值 —— 用文档里出现过的**字面量**，不另造枚举：
 * - `热门`：`c04-feed.md:29` 的响应示例
 * - `随机推荐`：`c04-feed.md:211` 的 filler
 */
const REASON_HOT = '热门';
const REASON_RANDOM = '随机推荐';

/**
 * c04-feed · 推荐流（`GET /api/user/feed`）。
 *
 * 关键实现要点（`docs/c04-feed.md`）：
 * - **返回「剧」不是「集」**（5.2）
 * - 游标在**内存候选池**上做，不是数据库游标（5.4）
 * - 已看过**降权不排除**（5.5）；filler **绝不进游标**（5.4）
 * - 池耗尽如实 `hasMore:false`，**不做循环推荐**（5.4 / 5.7）
 *
 * ⚠️ **候选池刷新用的是 `setInterval`，不是 `@nestjs/schedule`**：
 *    `src/app.module.ts` 目前**没有注册 `ScheduleModule`**（`s00-common.md` 第十节
 *    也标注了这一点），而 `app.module.ts` 是 Lead 独占文件 —— 用 `@Cron` 会
 *    **静默不执行**，5 分钟刷新与启动预构建都会落空。`setInterval` 完全落在本模块
 *    写域内，行为等价，且 `onModuleDestroy` 里清理。
 */
@Injectable()
export class FeedService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FeedService.name);

  /** 已按 `baseScore` 降序排好的候选池（进程内缓存，MVP 不引 Redis，`c04-feed.md:194`） */
  private pool: ScoredDrama[] = [];

  /** 池构建完成时刻；`0` = 从未构建成功 */
  private poolBuiltAt = 0;

  /** 并发去重：同一时刻只跑一次构建 */
  private refreshing: Promise<void> | null = null;

  private timer: NodeJS.Timeout | null = null;

  /**
   * 桶内 key → 可访问的绝对地址签名器（CDN TypeD / COS 预签名按配置自动选）。
   *
   * ⚠️ **只在输出层用**（`toItemVo`）—— **绝不把签名结果放进候选池**：
   *    COS 预签名的有效期是 7200s，而池的生命周期是 5 分钟；
   *    池里的 URL 越旧越接近失效，用户会刷到一堆过期封面。
   */
  private readonly sliceSigner: (key: string) => string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cos: CosService,
  ) {
    // 口径与 `c05-play` 完全一致：`common/play/slice-url.ts` 的 buildSliceSigner，
    // 以回调注入 COS 预签名（`common/play` 是纯逻辑，不拖 Nest DI / COS SDK 进来）
    this.sliceSigner = buildSliceSigner({
      cosPresign: (key) => this.cos.getSignedUrl(key),
    }).signer;
  }

  /**
   * ⚠️ **必须在应用启动时先构建一次候选池**（`c04-feed.md:197`），
   * 否则冷启动的头几个请求会全表扫描。
   *
   * 构建失败**不拒绝启动**：auth 等模块仍可用，且首个请求与下一次定时刷新都会重试
   * （`poolBuiltAt` 保持 0 → `getPool()` 会再次触发）。
   */
  async onModuleInit(): Promise<void> {
    await this.refreshPool().catch((error: unknown) => {
      this.logger.error(
        `候选池首次构建失败，首个请求或下次定时刷新时会重试：${describeError(error)}`,
      );
    });

    this.timer = setInterval(() => {
      void this.refreshPool().catch((error: unknown) => {
        this.logger.error(`候选池定时刷新失败：${describeError(error)}`);
      });
    }, FEED_POOL_TTL_MS);
    // 不因为这个定时器把进程钉住（HTTP server 自己会保持事件循环）
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * 取一页推荐流。
   *
   * @param user `@OptionalAuth()` 注入；匿名时为 `null`（走无个性化排序）
   */
  async getFeed(
    user: CurrentUserEntity | null,
    query: CursorQueryDto,
  ): Promise<CursorResult<FeedItemVo>> {
    // 先解析游标：非法输入直接 20701，不白查一次库
    const cursorId = parseFeedCursor(query.cursor);

    const watchByDrama = await this.loadWatchState(user);
    const pool = await this.getPool();

    // 用户维惩罚只在内存里套用（共享池不能带某个用户的历史）
    const ranked = rankForUser(pool, watchByDrama);
    const page = sliceFeedPage(ranked, cursorId, query.limit);

    const list = page.items.map((drama, index) =>
      this.toItemVo(
        drama,
        watchByDrama.get(drama.id) ?? null,
        index >= page.fromPoolCount,
      ),
    );

    // `hasMore` 由游标唯一决定，不另算一套（`c04-feed.md:167`）
    return cursorResult(
      list,
      page.nextCursorId === null ? null : encodeFeedCursor(page.nextCursorId),
    );
  }

  /** 候选池：过期或从未构建 → 重建后再取 */
  private async getPool(): Promise<ScoredDrama[]> {
    if (this.poolBuiltAt === 0 || Date.now() - this.poolBuiltAt >= FEED_POOL_TTL_MS) {
      await this.refreshPool();
    }
    return this.pool;
  }

  private refreshPool(): Promise<void> {
    // `??=` 保证并发请求只触发一次构建
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    const pool = await this.buildPool();
    this.pool = pool;
    this.poolBuiltAt = Date.now();
    this.logger.log(`候选池已刷新：${pool.length} 部可见剧`);
  }

  /**
   * 全量取可见剧 → 内存打分 → 截 Top 500。
   *
   * 可见性口径与 c03 一致：`APPROVED` + `ONLINE`（`09-agent-team-plan.md` §三 冻结口径）。
   * 打分只能在内存里做（`drama` 表没有 `score` 列），所以候选集必须先取出来 ——
   * 冷启动期内容库只有几十到几百部，这一步不在请求路径上（池缓存 + 5 分钟刷新）。
   *
   * ⚠️ **首集 id 也在这里取**（嵌套 select，Prisma 对整批剧发一条 `IN (...)` 查询）——
   *    这是「不在响应阶段逐条 join」的关键：池构建只发生在启动与每 5 分钟，
   *    每屏请求因此**零额外查询**（`docs/c04-feed.md` §5.9）。
   */
  private async buildPool(): Promise<ScoredDrama[]> {
    const rows = await this.prisma.drama.findMany({
      where: {
        auditStatus: AuditStatus.APPROVED,
        shelfStatus: ShelfStatus.ONLINE,
      },
      select: {
        id: true,
        title: true,
        cover: true,
        totalEpisodes: true,
        freeEpisodeCount: true,
        finishStatus: true,
        // 简介：**同一行上的标量列** —— 同一个 SELECT 多取一列，查询数不变。
        // 首页信息区按规格必须显示「简介摘要（可展开）」；若让 App 为它单打一次 c03 详情，
        // 就把 firstEpisodeId 换来的「零额外查询」收益吃掉了（§5.9）。
        description: true,
        playCount: true,
        favoriteCount: true,
        sort: true,
        publishedAt: true,
        category: { select: { name: true } },
        // 首集：口径必须与 c03 详情（`content.service.ts` 的 `getDrama`）**逐字一致**，
        // 否则「feed 的 firstEpisodeId」与「详情页的 episodes[0].id」会指向不同的集。
        // 两处都是：`shelfStatus = ONLINE` + `epNo` 升序 + 取第一条（**刻意不过滤 auditStatus**，
        // 与 c03 相同；能不能播由 c05 的凭证接口把关）。
        episodes: {
          where: { shelfStatus: ShelfStatus.ONLINE },
          orderBy: { epNo: 'asc' },
          take: 1,
          select: { id: true },
        },
      },
    });

    const candidates: FeedCandidate[] = rows.map((row) => ({
      id: row.id,
      title: row.title,
      // ⚠️ 池里存的是**桶内原始 key**，不是签名后的 URL（签名只在 `toItemVo` 输出层做）。
      //    池的生命周期 5 分钟，而 COS 预签名 7200s 就过期 —— 缓存签名会让池越旧越接近失效。
      cover: row.cover,
      categoryName: row.category?.name ?? null,
      totalEpisodes: row.totalEpisodes,
      freeEpisodeCount: row.freeEpisodeCount,
      finishStatus: row.finishStatus,
      playCount: row.playCount,
      favoriteCount: row.favoriteCount,
      sort: row.sort,
      publishedAt: row.publishedAt,
      firstEpisodeId: row.episodes[0]?.id ?? null,
      // 简介与其它标量列同一批读出；库内空串按契约统一给 null（§8.1 空值一律 null）
      description: row.description || null,
    }));

    return buildCandidatePool(candidates, new Date());
  }

  /**
   * 该用户在各剧上的观看进度。未登录**不查库**，直接空表
   * （`c04-feed.md:183`：未登录用户没有历史，走无个性化排序）。
   */
  private async loadWatchState(
    user: CurrentUserEntity | null,
  ): Promise<Map<number, FeedWatchState>> {
    if (!user) return new Map();

    const rows = await this.prisma.playHistory.findMany({
      where: { userId: user.id },
      select: {
        dramaId: true,
        episodeId: true,
        progressMs: true,
        durationMs: true,
      },
    });

    return new Map(
      rows.map((row) => [
        row.dramaId,
        {
          episodeId: row.episodeId,
          progressMs: row.progressMs,
          durationMs: row.durationMs,
        },
      ]),
    );
  }

  private toItemVo(
    drama: ScoredDrama,
    watch: FeedWatchState | null,
    filler: boolean,
  ): FeedItemVo {
    return {
      id: drama.id,
      title: drama.title,
      // ⚠️ **每次请求现签** —— 池里挂的只有桶内原始 key。
      //    口径同 `play.service.ts:444`：库内空串 → `null`（§8.1），绝不吐未签名的裸 key
      cover: drama.cover === '' ? null : this.sliceSigner(drama.cover),
      categoryName: drama.categoryName,
      totalEpisodes: drama.totalEpisodes,
      freeEpisodeCount: drama.freeEpisodeCount,
      finishStatus: drama.finishStatus,
      // 只有真看过（有 play_history 行）才给续播位置，其余一律 null
      resumeEpisodeId: watch?.episodeId ?? null,
      resumeProgressMs: watch?.progressMs ?? null,
      // 首集 id 直接取池里已算好的值 —— **响应阶段不查库、不 join**（§5.9）
      firstEpisodeId: drama.firstEpisodeId,
      // 简介同样来自池（同一个 SELECT 多取的一列），响应阶段零查询
      description: drama.description,
      reason: filler ? REASON_RANDOM : REASON_HOT,
    };
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
