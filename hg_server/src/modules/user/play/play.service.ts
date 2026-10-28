import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { posix } from 'node:path';

import {
  canPlay,
  coinPriceForUser,
  isVip,
  vipCoinPrice,
} from '../../../common/access/can-play.js';
import { JwtKeyService } from '../../../common/auth/jwt-key.service.js';
import type { PlaylistJwtPayload } from '../../../common/auth/jwt-payload.js';
import { EC } from '../../../common/constants/error-code.js';
import {
  cursorResult,
  decodeCursor,
  encodeCursor,
  type CursorQueryDto,
  type CursorResult,
} from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import {
  PlaylistRewriteError,
  rewritePlaylist,
} from '../../../common/play/rewrite-playlist.js';
import { buildSliceSigner } from '../../../common/play/slice-url.js';
import { CosService } from '../../../common/storage/cos.service.js';
import type { DramaEpisode } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { ReportHistoryDto } from './dto/play.dto.js';

/**
 * 播放接口需要的用户字段。
 *
 * ⚠️ 刻意用**窄结构类型**而不是 `CurrentUserEntity`：
 *    本模块只用到 `id`（组装闸门与历史）与 `vipExpireAt`（VIP 判定），
 *    用全字段实体类型会把「守卫注入了什么」和「这里真需要什么」绑死。
 *    `CurrentUserEntity` 结构上满足它，控制器直接传即可。
 */
export interface PlayUser {
  id: number;
  vipExpireAt: Date | null;
}

/** `assertPlayable` 的返回：集本身够用，但闸门还需要**剧级定价**（会员折扣在这里） */
type PlayableEpisode = DramaEpisode & {
  drama: {
    episodePriceCoin: number;
    vipDiscount: number;
    /** VIP 免费截止集数：0 = 关闭功能 */
    vipFreeEpisodeCount: number;
  };
};

/** 播放凭证 TTL。与 CDN 签名、播放列表 token、密钥 token **三者一致**（2 小时） */
const PLAY_TOKEN_TTL_SECONDS = 2 * 60 * 60;
const PLAY_TOKEN_TTL_MS = PLAY_TOKEN_TTL_SECONDS * 1000;

/** 进度上报的服务端节流窗口（`c05-play` 5.5） */
const HISTORY_THROTTLE_MS = 3_000;

/** `playCount` 去重窗口（`c05-play` 5.7） */
const PLAY_COUNT_TTL_MS = 60 * 60 * 1000;

/** 两张内存 Map 的清理阈值 —— 超过就清掉最旧的一半 */
const MAP_SWEEP_THRESHOLD = 100_000;

/**
 * 清掉最旧的一半。
 *
 * ⚠️ **放在类外面（模块级函数）**，供 5.5 的 `lastWrite` 与 5.7 的 `countedAt`
 * 共用 —— 同一份清理策略写两遍必然漂移（`c05-play` 5.7 末）。
 */
function sweepOldestHalf(map: Map<string, number>): void {
  const entries = [...map.entries()].sort((a, b) => a[1] - b[1]); // 按时间升序
  for (const [k] of entries.slice(0, entries.length >> 1)) map.delete(k);
}

/** 付费墙（`c05-play` 2 的响应契约）。**不是错误码** —— 它随 `code: 0` 一起返回 */
export interface PaywallVo {
  dramaId: number;
  dramaTitle: string;
  /** **当前用户的实付单价**（金币）：会员 = 折后价，非会员 = 原价 */
  priceCoin: number;
  /** 剧的原价（金币），用于「原价 Y」对比展示 */
  originalPriceCoin: number;
  /** 会员折后单价（金币，已取整）—— **无论当前用户是不是会员都给**，用于开通引导 */
  vipPriceCoin: number;
  /** 会员折扣（折，0–10） */
  vipDiscount: number;
  /**
   * 请求者当前**是否是有效会员** —— 与放行判定用的是同一个 `isVip(user)`。
   *
   * ⚠️ 客户端**必须**用它决定要不要展示「开通会员」入口：剧级会员折扣上线后，
   *    **会员撞到付费墙是正常状态**（折后价 > 0 时会员也得自己买这一集），
   *    此时再推「开通会员」就是错的（用户点进去只会看到「续费」，回来照样被拦）。
   */
  isVip: boolean;
  /** 余额不足时前端引导充值；未登录按 0 */
  coinBalance: number;
  /** 无可用套餐时显式 `null`，**不能省略字段**（`s00` 8.1） */
  vipPlan: {
    id: number;
    name: string;
    days: number;
    priceCents: number;
  } | null;
}

/** 播放凭证响应（`c05-play` 2） */
export interface PlayCredentialVo {
  episodeId: number;
  epNo: number;
  durationMs: number;
  /** 指向**本服务的播放列表接口**，不是 CDN 地址 */
  playUrl: string | null;
  expiresAt: string | null;
  canPlay: boolean;
  /** 该剧中 `epNo` 更大、且已上线的最近一集；最后一集为 `null` */
  nextEpisodeId: number | null;
  /** 可播时也**显式给 `null`**（`s00` 8.1：空值不省略字段） */
  paywall: PaywallVo | null;
}

/** 观看历史列表项（`c05-play` 5.6） */
export interface PlayHistoryVo {
  dramaId: number;
  dramaTitle: string;
  /** 绝对 URL（同 `c03`）；封面为空时给 `null` */
  cover: string | null;
  episodeId: number;
  epNo: number;
  progressMs: number;
  durationMs: number;
  updatedAt: Date;
}

/**
 * 播放 + 付费闸门（`c05-play`）。
 *
 * ---
 *
 * ## 三条最容易写错的规则（照 `docs/c05-play.md` 逐条实现）
 *
 * ### 1. 闸门顺序：**先状态（`assertPlayable`）后付费（`canPlay`）**
 *
 *    两件事分开：`assertPlayable` 只管「集/剧是否可见、切片是否就绪」，
 *    付费判定交给共享纯函数 `common/access/can-play.ts`。
 *    **绝不自己重写一套解锁判定** —— VIP 靠实时校验、金币解锁靠表，
 *    这个区分全在纯函数里（5.2）。
 *
 * ### 2. VIP 观看**只读不写** `episode_unlock`
 *
 *    会员到期后还能看 = 白送，且上线后极难回滚。本模块对
 *    `episode_unlock` **只有 `findMany`**，任何 `create` 都是 bug。
 *
 * ### 3. 每次请求重跑闸门 + `token.eid` 必须等于路径 id
 *
 *    token 有 2 小时有效期，期间 VIP 可能到期、内容可能被下架。
 *    规则 1 防「拿 A 集的 token 取 B 集」，规则 2 防「凭证过期」——
 *    两者的对象都必须是**路径参数**。
 */
@Injectable()
export class UserPlayService {
  private readonly logger = new Logger(UserPlayService.name);

  /**
   * 本服务的公网基址。
   *
   * ⚠️ **不能用 `req.headers.host` 拼**：Host 头可伪造，
   * 且反向代理之后拿到的是内网地址（`s00` 11.2）。
   */
  private readonly publicBase: string;

  /** 写进 m3u8 密钥行的端点基址，由 `PUBLIC_BASE_URL` 派生（**不是**环境变量） */
  private readonly keyEndpoint: string;

  /**
   * 切片地址签名器（`rewritePlaylist` 的 `signUrl` 依赖）。
   *
   * ⚠️ **按配置自动选**：配了 `CDN_BASE + CDN_AUTH_KEY` 走 CDN TypeD 签名；
   * 没配走 **COS 预签名**（开发/演示不必为了跑通播放去配 CDN）。
   */
  private readonly sliceSigner: (key: string) => string;

  /** 进度上报节流：`userId:dramaId` → 上次落库时刻（`c05-play` 5.5） */
  private readonly lastWrite = new Map<string, number>();

  /** `playCount` 去重：`userId:episodeId` → 首次计数时刻（`c05-play` 5.7） */
  private readonly countedAt = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly keys: JwtKeyService,
    private readonly cos: CosService,
  ) {
    this.publicBase = (process.env['PUBLIC_BASE_URL'] ?? '').replace(/\/+$/, '');
    this.keyEndpoint = `${this.publicBase}/api/user/play/key`;
    this.sliceSigner = buildSliceSigner({
      // ⚠️ 以回调注入 —— `common/play` 是纯逻辑，不该把 COS SDK 拖进去
      cosPresign: (key) => this.cos.getSignedUrl(key),
    }).signer;
  }

  // ══════════════════════════ ① 获取播放凭证（付费闸门） ══════════════════════════

  /**
   * `GET /api/user/play/episodes/:id` —— **可选登录**。
   *
   * 未登录用户也要能看免费集（转化漏斗第一环），所以 `user` 可能为 `null`，
   * 此时 `uid = 0` 参与签名。
   *
   * ⚠️ **付费墙不是错误**：`canPlay: false` + `paywall{}` 随 `code: 0` 一起返回，
   *    用错误码会让 Flutter 端的异常处理流程变得别扭（见 2 末）。
   */
  async issuePlayback(
    user: PlayUser | null,
    episodeId: number,
  ): Promise<PlayCredentialVo> {
    const ep = await this.assertPlayable(episodeId);

    const uid = user?.id ?? 0;
    const unlockedIds = await this.loadUnlockedIds(user?.id ?? null);
    // ⚠️ `ep` 自带 `epNo`（VIP 免费窗口判定必需）与 `isFree`/`id`；剧级定价在 `ep.drama`
    const allowed = canPlay(user, ep, unlockedIds, ep.drama);

    // ⚠️ `nextEpisodeId` **与能否播放无关，照常给**（见 2 的计算规则）：
    //    只算已上线 + 已过审的集，最后一集给 `null`
    const next = await this.prisma.dramaEpisode.findFirst({
      where: {
        dramaId: ep.dramaId,
        epNo: { gt: ep.epNo },
        shelfStatus: 'ONLINE',
        auditStatus: 'APPROVED',
      },
      orderBy: { epNo: 'asc' },
      select: { id: true },
    });

    if (!allowed) {
      // 付费墙：正常业务状态，**不是错误码**
      return {
        episodeId: ep.id,
        epNo: ep.epNo,
        durationMs: ep.durationMs,
        playUrl: null,
        expiresAt: null,
        canPlay: false,
        nextEpisodeId: next?.id ?? null,
        paywall: await this.buildPaywall(ep.dramaId, user),
      };
    }

    const token = await this.signPlayToken(episodeId, uid);
    const expiresAt = new Date(Date.now() + PLAY_TOKEN_TTL_MS);

    // ⚠️ `playCount` 累加**不 await**：播放凭证接口是最高频的接口，
    //    任何额外写入都会拖慢首帧（`c05-play` 5.7）。失败只记日志。
    void this.incrementPlayCount(ep.dramaId, episodeId, uid).catch((e: unknown) =>
      this.logger.warn(`playCount 累加失败：episode=${episodeId} ${String(e)}`),
    );

    return {
      episodeId: ep.id,
      epNo: ep.epNo,
      durationMs: ep.durationMs,
      // ⚠️ 必须用 `PUBLIC_BASE_URL` 拼绝对地址，且指向**本服务**的播放列表接口
      playUrl: `${this.publicBase}/api/user/play/playlist/${episodeId}?token=${token}`,
      expiresAt: expiresAt.toISOString(),
      canPlay: true,
      nextEpisodeId: next?.id ?? null,
      paywall: null,
    };
  }

  // ══════════════════════════ ② 下发播放列表 ══════════════════════════

  /**
   * `GET /api/user/play/playlist/:episodeId?token=...`（`@Public()`）。
   *
   * 拿走查来的 `user` 重跑完整闸门 —— 见类头规则 3。
   */
  async servePlaylist(
    episodeId: number,
    token: string | undefined,
  ): Promise<string> {
    const payload = await this.verifyPlayToken(
      token,
      episodeId,
      EC.PLAY_TOKEN_INVALID,
    );

    // ⚠️ `uid === 0` 是「未登录」的约定值，**不能拿去查库**；
    //    用 `findUnique`（可能为 null）而不是 `findUniqueOrThrow`：
    //    用户已被删除时该按未登录处理，不是 500。
    //    回查而不是信任 token，是为了让 VIP 到期 / 下架立即生效。
    const user =
      payload.uid === 0
        ? null
        : await this.prisma.user.findUnique({
            where: { id: payload.uid },
            select: { id: true, vipExpireAt: true },
          });

    // 规则 2：`canPlay` 重校验一律以**路径参数的剧集**为准
    // ⚠️ `ep.epNo` 参与 VIP 免费窗口判定；`ep.drama` 是三档定价上下文
    const ep = await this.assertPlayable(episodeId);
    const unlockedIds = await this.loadUnlockedIds(user?.id ?? null);
    if (!canPlay(user, ep, unlockedIds, ep.drama)) {
      // 它只能返回 m3u8，没有表达「付费墙」的余地 → 抛错
      throw new BizException(EC.PLAY_NOT_AVAILABLE);
    }

    // `assertPlayable` 已保证 `videoUrl` 非空
    const videoUrl = ep.videoUrl as string;
    const raw = (await this.cos.getObject(videoUrl)).toString('utf8');
    const dir = posix.dirname(videoUrl);

    // ⚠️ token 在**循环外**签一次：改写用的是同步 `.map()`，
    //    把 await 塞进回调会让它变成 `Promise<string>[]`，
    //    join 出来是 "[object Promise]..."（一个很隐蔽的坏法）。
    //    这里在调 `rewritePlaylist` 之前算好，同一个道理。
    const keyToken =
      ep.hlsKey !== null ? await this.signPlayToken(episodeId, payload.uid) : null;

    try {
      return rewritePlaylist(raw, dir, episodeId, {
        signUrl: this.sliceSigner,
        keyUri: (eid) =>
          ep.hlsKey !== null && keyToken !== null
            ? `${this.keyEndpoint}/${eid}?token=${keyToken}`
            : null,
      });
    } catch (e) {
      // ⚠️ 纯函数抛的是 `PlaylistRewriteError`（它不能硬编码业务码，
      //    因为 b04 也在用同一个函数），在这里转成本模块的 `20807`
      if (e instanceof PlaylistRewriteError) {
        throw new BizException(EC.PLAYLIST_REWRITE_FAILED, e.message);
      }
      throw e;
    }
  }

  // ══════════════════════════ ③ 密钥端点 ══════════════════════════

  /**
   * `GET /api/user/play/key/:episodeId?token=...`（`@Public()`）。
   *
   * ⚠️ 返回 **16 字节裸密钥**。`Buffer.from()` 不能漏 —— Prisma 的 Bytes 列
   *    出来是 `Uint8Array`，不是 Buffer 实例，Express 会把它当对象
   *    JSON 序列化成 `{"0":18,...}`（"成功返回了但完全不能用"）。
   */
  async getKey(episodeId: number, token: string | undefined): Promise<Buffer> {
    // 验签 + type + eid 比对：与播放列表**共用** verifyPlayToken。
    // 返回值这里用不到 —— 密钥与该用户是谁无关，凭证有效即可下发。
    await this.verifyPlayToken(token, episodeId, EC.KEY_TOKEN_INVALID);

    // ⚠️ **必须重校验状态**：token 有效期 2 小时，远长于一次下架操作。
    //    不重校验的话，一集中途被下架后播放列表拿不到、密钥却还能拿到。
    //    顺带：findUniqueOrThrow 在剧集被删时抛 P2025 → 500，
    //    而这里应当是 20801。
    const ep = await this.assertPlayable(episodeId);

    // 「是否加密」由密钥派生；未加密的集没有 EXT-X-KEY 行，端点被请求时 20806
    const key = ep.hlsKey;
    if (key === null) throw new BizException(EC.NOT_ENCRYPTED);

    const buf = Buffer.from(key);
    // 密钥长度不对 = 服务端侧的数据损坏，客户端无能为力。
    // ⚠️ **刻意不用业务码**：报 500 让监控发现，比让播放器拿着解不开的
    //    密钥在客户端表现为「黑屏」要好。
    if (buf.length !== 16) {
      throw new Error(
        `密钥长度异常：episode=${episodeId} 期望 16 实际 ${buf.length}`,
      );
    }
    return buf;
  }

  // ══════════════════════════ ④ 观看进度 / 历史 ══════════════════════════

  /**
   * `POST /api/user/play/history` —— 上报观看进度（需登录）。
   *
   * ⚠️ **不校验「当前是否可播」**（见 5.6）：上报是记录既成事实。
   *    剧中途下架时若返回 `20801`，每 5 秒一次的上报会全部失败、进度丢失。
   */
  async reportHistory(
    userId: number,
    dto: ReportHistoryDto,
  ): Promise<{ ok: true }> {
    if (dto.progressMs > dto.durationMs) {
      throw new BizException(EC.INVALID_PARAM, 'progressMs 不能大于 durationMs');
    }

    // ⚠️ `episodeId` 与 `dramaId` 的匹配校验不能省：`play_history` 的唯一键是
    //    `(userId, dramaId)`，不校验就能写出「《A 剧》看到《B 剧》第 5 集」这种坏行
    const ep = await this.prisma.dramaEpisode.findFirst({
      where: { id: dto.episodeId, dramaId: dto.dramaId },
      select: { id: true },
    });
    if (!ep) {
      throw new BizException(EC.INVALID_PARAM, 'episodeId 不属于该剧');
    }

    // 节流：同一 (userId, dramaId) 距上次 < 3 秒 → 直接返回成功但不落库
    const key = `${userId}:${dto.dramaId}`;
    const now = Date.now();
    const prev = this.lastWrite.get(key);
    if (prev !== undefined && now - prev < HISTORY_THROTTLE_MS) {
      return { ok: true };
    }
    this.lastWrite.set(key, now);
    if (this.lastWrite.size > MAP_SWEEP_THRESHOLD) sweepOldestHalf(this.lastWrite);

    // 每剧一条：看到第 5 集时**更新**这一条，而不是插入新行（5.6）
    await this.prisma.playHistory.upsert({
      where: { userId_dramaId: { userId, dramaId: dto.dramaId } },
      update: {
        episodeId: dto.episodeId,
        progressMs: dto.progressMs,
        durationMs: dto.durationMs,
      },
      create: {
        userId,
        dramaId: dto.dramaId,
        episodeId: dto.episodeId,
        progressMs: dto.progressMs,
        durationMs: dto.durationMs,
      },
    });
    return { ok: true };
  }

  /**
   * `GET /api/user/play/history` —— 观看历史（游标分页，需登录）。
   *
   * ⚠️ 顶层字段是 **`list`** 不是 `items` —— 由 `cursorResult()` 产出，
   *    全项目 C 端列表接口统一这个形状（`s00` 8.2）。
   */
  async listHistory(
    userId: number,
    query: CursorQueryDto,
  ): Promise<CursorResult<PlayHistoryVo>> {
    const limit = query.limit;
    const cursor = this.parseHistoryCursor(query.cursor);

    const rows = await this.prisma.playHistory.findMany({
      where: cursor
        ? {
            userId,
            OR: [
              { updatedAt: { lt: cursor.updatedAt } },
              { updatedAt: cursor.updatedAt, id: { lt: cursor.id } },
            ],
          }
        : { userId },
      // ⚠️ `updatedAt` 可能撞车（同一毫秒的两条），必须用 `id` 做稳定次序，
      //    否则翻页会漏行或重复行
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: {
        drama: { select: { title: true, cover: true } },
        episode: { select: { epNo: true } },
      },
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    const list: PlayHistoryVo[] = page.map((r) => ({
      dramaId: r.dramaId,
      dramaTitle: r.drama.title,
      cover: r.drama.cover === '' ? null : this.sliceSigner(r.drama.cover),
      episodeId: r.episodeId,
      epNo: r.episode.epNo,
      progressMs: r.progressMs,
      durationMs: r.durationMs,
      updatedAt: r.updatedAt,
    }));

    const nextCursor =
      hasMore && last
        ? encodeCursor({
            updatedAt: last.updatedAt.toISOString(),
            id: last.id,
          })
        : null;

    return cursorResult(list, nextCursor);
  }

  /**
   * `DELETE /api/user/play/history/:dramaId` —— 删当前用户在该剧的记录。
   *
   * **幂等**：记录不存在也返回成功。`where` 里必须带 `userId` ——
   * 只按 `dramaId` 删会删掉所有人的记录。
   */
  async deleteHistory(userId: number, dramaId: number): Promise<{ ok: true }> {
    await this.prisma.playHistory.deleteMany({ where: { userId, dramaId } });
    return { ok: true };
  }

  /** `DELETE /api/user/play/history` —— 清空当前用户全部历史。同样带 `userId` */
  async clearHistory(userId: number): Promise<{ ok: true }> {
    await this.prisma.playHistory.deleteMany({ where: { userId } });
    return { ok: true };
  }

  // ══════════════════════════ 内部：状态校验 / 闸门参数 ══════════════════════════

  /**
   * **剧集级 + 剧级的两层状态校验**，外加切片就绪判断。
   *
   * ⚠️ **不含付费判定** —— 那件事由调用方用 `canPlay` 做。
   *    两个调用点对「不可付费」的处理完全不同（一个返回付费墙、一个抛错），
   *    揉不进同一个方法（`c05-play` 5.4）。
   *
   * **它不需要 `user` 参数**：状态校验与「谁在看」无关。
   *
   * | 情况 | 码 |
   * |---|---|
   * | 集不存在 / 未上线 / 未过审 / 剧被下架 | `20801` |
   * | 切片未就绪（`mediaStatus !== READY` 或缺 `videoUrl`） | `20802` |
   */
  private async assertPlayable(episodeId: number): Promise<PlayableEpisode> {
    // ⚠️ **分两步**：`mediaStatus` 若进 `where`，20802 就永远抛不出来
    //    （查不到只会归到 20801）
    const ep = await this.prisma.dramaEpisode.findFirst({
      where: {
        id: episodeId,
        // ── 剧集级 ──
        shelfStatus: 'ONLINE',
        auditStatus: 'APPROVED',
        // ── 剧级（双保险：防改库 / 将来新增下架路径忘了联动剧集）──
        drama: { shelfStatus: 'ONLINE', auditStatus: 'APPROVED' },
      },
      // ⚠️ 闸门要剧级定价，一次查回来 —— 别再单独查一次 drama（高频接口）
      include: {
        drama: {
          select: {
            episodePriceCoin: true,
            vipDiscount: true,
            vipFreeEpisodeCount: true,
          },
        },
      },
    });
    if (!ep) throw new BizException(EC.PLAY_NOT_AVAILABLE);

    // 单独判：客户端要能区分「内容不可用」与「视频还没传好」
    if (ep.mediaStatus !== 'READY' || !ep.videoUrl) {
      throw new BizException(EC.PLAY_MEDIA_NOT_READY);
    }
    return ep;
  }

  /**
   * 查当前用户已解锁的集 id。未登录返回空 Set。
   *
   * ⚠️ 返回 **`Set`** 而不是数组：`canPlay` 内部调 `.has()`
   *    （传数组会 `is not a function` → 500）。
   */
  private async loadUnlockedIds(userId: number | null): Promise<Set<number>> {
    if (userId === null) return new Set(); // 未登录没有解锁记录
    const rows = await this.prisma.episodeUnlock.findMany({
      where: { userId },
      select: { episodeId: true }, // 只取 id，别把整行拉回来
    });
    return new Set(rows.map((r) => r.episodeId));
  }

  /**
   * 组装付费墙。
   *
   * ⚠️ **只读，不写任何表** —— 尤其**绝不能**因为用户是 VIP 就往
   *    `episode_unlock` 写记录（见类头规则 2）。
   *
   * ⚠️ 收的是**整个 `user`**（不是 `userId`）：价格要按「当前用户是不是会员」
   *    分叉（会员给折后价、非会员给原价），只拿 id 还得再查一次 `vipExpireAt`。
   */
  private async buildPaywall(
    dramaId: number,
    user: PlayUser | null,
  ): Promise<PaywallVo> {
    const [drama, account, vipPlan] = await Promise.all([
      this.prisma.drama.findUnique({
        where: { id: dramaId },
        // 原价与折扣都要：前者给「原价 Y」，后者算会员价；
        // VIP 免费截止集数只是 `DramaPricing` 的必填上下文（付费墙 VO 不新增字段）
        select: {
          title: true,
          episodePriceCoin: true,
          vipDiscount: true,
          vipFreeEpisodeCount: true,
        },
      }),
      user === null
        ? Promise.resolve(null)
        : this.prisma.coinAccount.findUnique({
            where: { userId: user.id },
            select: { balance: true },
          }),
      // `status = ENABLED` 的第一条（按 sort 升序，同值的按 id）
      this.prisma.vipPlan.findFirst({
        where: { status: 'ENABLED' },
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, days: true, priceCents: true },
      }),
    ]);

    const pricing = {
      episodePriceCoin: drama?.episodePriceCoin ?? 0,
      // 剧不存在时兜底 0 折（会员免费），与「空值不抛错」的既有口径一致
      vipDiscount: drama?.vipDiscount ?? 0,
      // 0 = 关闭 VIP 免费窗口（仅为满足 `DramaPricing` 的必填约束，不参与价格计算）
      vipFreeEpisodeCount: drama?.vipFreeEpisodeCount ?? 0,
    };
    // ⚠️ 只判一次：`priceCoin` 与 `isVip` 必须同源，否则会出现
    //    「按折后价收钱、却说用户不是会员」这种自相矛盾的付费墙
    const member = isVip(user);

    return {
      dramaId,
      // `assertPlayable` 已 JOIN 过剧级状态，剧必然存在；这里兜底空串而不是抛错
      dramaTitle: drama?.title ?? '',
      // 当前用户实付价：会员按折后价，非会员按原价（**服务端算，客户端不乘折扣**）
      priceCoin: coinPriceForUser(pricing, member),
      originalPriceCoin: pricing.episodePriceCoin,
      vipPriceCoin: vipCoinPrice(pricing),
      vipDiscount: pricing.vipDiscount,
      isVip: member,
      coinBalance: account?.balance ?? 0,
      // 无可用套餐时显式 `null`（不省略字段，见 s00 8.1）
      vipPlan: vipPlan ?? null,
    };
  }

  // ══════════════════════════ 内部：token ══════════════════════════

  /**
   * 签发播放凭证。
   *
   * 播放列表 token 与密钥 token **是同一个东西**：同一个密钥、同样的载荷、
   * 同样的 TTL，只是用途不同（一个给 playlist 接口用，一个写进 m3u8 的密钥行）。
   *
   * ⚠️ 未登录时 `uid = 0`；密钥从 `JwtKeyService` 取，**不直接读
   *    `process.env.PLAYLIST_SECRET`**。
   */
  private async signPlayToken(
    episodeId: number,
    uid: number,
  ): Promise<string> {
    return this.jwt.signAsync(
      { type: 'playlist', eid: episodeId, uid } satisfies PlaylistJwtPayload,
      {
        secret: this.keys.playlistSecret,
        // '2h' 与 CDN 签名一致。⚠️ `sign(payload, options)` —— 第二参是
        // options 对象，不是密钥字符串（照 jsonwebtoken 的位置参数写会编译不过）
        expiresIn: `${PLAY_TOKEN_TTL_SECONDS}s`,
      },
    );
  }

  /**
   * 校验播放凭证：验签 → 查 type → 比对 eid。任一阶段失败都抛同一个码。
   *
   * ⚠️ **`verifyAsync` 必须包 try/catch**：token 缺失、过期、签名不对、
   *    格式非法时 jsonwebtoken 会抛 `JsonWebTokenError` / `TokenExpiredError`，
   *    不接就会冒到 `AllExceptionsFilter` 变成 **HTTP 500 + `90001`** ——
   *    而契约要求这些情况返回 `20804` / `20805`（HTTP 200）。
   *
   * 三个失败原因收敛到同一个码是刻意的：对客户端而言「凭证不可用」
   * 只有一种处理 —— 重新走 `/play/episodes/:id` 拿新的。
   *
   * @param code 播放列表传 `EC.PLAY_TOKEN_INVALID`，密钥端点传 `EC.KEY_TOKEN_INVALID`
   */
  private async verifyPlayToken(
    token: string | undefined,
    episodeId: number,
    code: number,
  ): Promise<PlaylistJwtPayload> {
    // 缺 token 是最常见的一种（播放器配错、直接 curl 路径）。
    // 不给它单独的错误码：客户端对它的处理与「token 过期」完全一样。
    if (!token) throw new BizException(code);

    let payload: PlaylistJwtPayload;
    try {
      payload = await this.jwt.verifyAsync<PlaylistJwtPayload>(token, {
        secret: this.keys.playlistSecret,
      });
    } catch {
      throw new BizException(code);
    }

    // `type` 是第二道防线：即使两个密钥被配成一样，type 不匹配也会被拒
    if (payload.type !== 'playlist') throw new BizException(code);
    // ⚠️ 规则 1：不比对 eid 的话，拿免费集的 token 能取任意付费集的播放列表
    if (payload.eid !== episodeId) throw new BizException(code);
    return payload;
  }

  // ══════════════════════════ 内部：playCount / 游标 ══════════════════════════

  /**
   * 累加 `playCount`。**调用方不要 await**（`c05-play` 5.7）。
   *
   * 去重：同一 `(userId, episodeId)` 一小时内只计一次。
   * 去重不追求精确 —— 进程重启后重新开始，可以接受：`playCount` 是
   * 展示用的热度指标，不是计费依据。
   */
  private async incrementPlayCount(
    dramaId: number,
    episodeId: number,
    userId: number,
  ): Promise<void> {
    if (!this.shouldCount(userId, episodeId)) return;

    // 原子的 increment：不是「先读再写」，并发下不会丢计数
    await this.prisma.$transaction([
      this.prisma.dramaEpisode.update({
        where: { id: episodeId },
        data: { playCount: { increment: 1 } },
      }),
      this.prisma.drama.update({
        where: { id: dramaId },
        data: { playCount: { increment: 1 } },
      }),
    ]);
  }

  private shouldCount(userId: number, episodeId: number): boolean {
    const key = `${userId}:${episodeId}`;
    const now = Date.now();
    const prev = this.countedAt.get(key);
    if (prev !== undefined && now - prev < PLAY_COUNT_TTL_MS) return false;

    this.countedAt.set(key, now);
    if (this.countedAt.size > MAP_SWEEP_THRESHOLD) sweepOldestHalf(this.countedAt);
    return true;
  }

  /**
   * 解析观看历史游标。
   *
   * 游标是**不透明**的 base64 串，客户端不得构造（`s00` 8.2）。
   * 解析不出来就当作第一页 —— 本模块的错误码表里没有「游标非法」
   * （那是 `c04-feed` 的 `20701`），静默回退不会让列表打不开。
   */
  private parseHistoryCursor(
    cursor: string | undefined,
  ): { updatedAt: Date; id: number } | null {
    if (!cursor) return null;
    const raw = decodeCursor(cursor);
    if (!raw) return null;

    const iso = raw['updatedAt'];
    const id = raw['id'];
    if (typeof iso !== 'string' || typeof id !== 'number' || !Number.isInteger(id)) {
      return null;
    }
    const updatedAt = new Date(iso);
    if (Number.isNaN(updatedAt.getTime())) return null;
    return { updatedAt, id };
  }
}
