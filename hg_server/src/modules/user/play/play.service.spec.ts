import { JwtService } from '@nestjs/jwt';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import type { PlaylistJwtPayload } from '../../../common/auth/jwt-payload.js';
import type { JwtKeyService } from '../../../common/auth/jwt-key.service.js';
import type { CosService } from '../../../common/storage/cos.service.js';
import { CursorQueryDto } from '../../../common/dto/pagination.dto.js';
import type { DramaEpisode } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { UserPlayService, type PlayUser } from './play.service.js';
import type { ReportHistoryDto } from './dto/play.dto.js';

/** 与源码里的 TTL 对应 —— 断言 `expiresAt` 时用 */
const SECRET = 'unit-test-playlist-secret';
const PUBLIC_BASE = 'https://api.test.local';
const CDN_BASE = 'https://cdn.test.local';
const CDN_KEY = 'test-cdn-auth-key';

/**
 * ⚠️ **必须在构造 Service 之前设** —— `PUBLIC_BASE_URL` 与 CDN 配置
 * 在构造函数里读（`buildSliceSigner` 按配置选签名方式）。
 */
process.env['PUBLIC_BASE_URL'] = PUBLIC_BASE;
process.env['CDN_BASE'] = CDN_BASE;
process.env['CDN_AUTH_KEY'] = CDN_KEY;

const M3U8_ENCRYPTED = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-PLAYLIST-TYPE:VOD',
  '#EXT-X-KEY:METHOD=AES-128,URI="{KEY_URI}",IV=0x00112233445566778899aabbccddeeff',
  '#EXTINF:6.000,',
  'seg_0000.ts',
  '#EXTINF:6.000,',
  'seg_0001.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

const M3U8_PLAIN = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-PLAYLIST-TYPE:VOD',
  '#EXTINF:6.000,',
  'seg_0000.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

const KEY_BYTES = Buffer.from('0123456789abcdef', 'utf8'); // 恰好 16 字节

/**
 * 夹具形状 = `assertPlayable` 的返回。
 *
 * ⚠️ 该查询带 `include: { drama: { select: { episodePriceCoin, vipDiscount,
 *    vipFreeEpisodeCount } } }` —— 闸门要从 `ep.drama` 取剧级定价，
 *    夹具漏了 `drama` 会让 `vipCoinPrice` 得到 `NaN`。
 */
type EpisodeRow = DramaEpisode & {
  drama: {
    episodePriceCoin: number;
    vipDiscount: number;
    vipFreeEpisodeCount: number;
  };
};

function episode(over: Partial<EpisodeRow> = {}): EpisodeRow {
  return {
    id: 11,
    dramaId: 12,
    epNo: 1,
    title: null,
    durationMs: 88_000,
    videoUrl: 'hls/12/11/1790/index.m3u8',
    hlsKey: null,
    videoSize: null,
    segmentCount: 2,
    cover: null,
    mediaStatus: 'READY',
    isFree: true,
    auditStatus: 'APPROVED',
    auditRemark: null,
    approvedAt: null,
    shelfStatus: 'ONLINE',
    likeCount: 0,
    commentCount: 0,
    playCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    // 0 折 = 会员免费 —— 保持既有「会员通看」断言的语义不变
    // vipFreeEpisodeCount=0 = 关闭 VIP 窗口（存量剧默认值）
    drama: { episodePriceCoin: 38, vipDiscount: 0, vipFreeEpisodeCount: 0 },
    ...over,
  } as unknown as EpisodeRow;
}

interface Fakes {
  dramaEpisodeFindFirst: ReturnType<typeof vi.fn>;
  dramaFindUnique: ReturnType<typeof vi.fn>;
  vipPlanFindFirst: ReturnType<typeof vi.fn>;
  userFindUnique: ReturnType<typeof vi.fn>;
  unlockFindMany: ReturnType<typeof vi.fn>;
  historyUpsert: ReturnType<typeof vi.fn>;
  historyFindMany: ReturnType<typeof vi.fn>;
  historyDeleteMany: ReturnType<typeof vi.fn>;
  transaction: ReturnType<typeof vi.fn>;
  getObject: ReturnType<typeof vi.fn>;
}

function makeService(opts: {
  episode?: EpisodeRow | null;
  drama?: {
    title: string;
    episodePriceCoin: number;
    vipDiscount: number;
    vipFreeEpisodeCount: number;
  } | null;
  vipPlan?: Record<string, unknown> | null;
  user?: { id: number; vipExpireAt: Date | null } | null;
  unlocked?: number[];
  historyRows?: unknown[];
  raw?: string | null;
} = {}) {
  const fakes: Fakes = {
    dramaEpisodeFindFirst: vi.fn(async () => opts.episode ?? null),
    dramaFindUnique: vi.fn(
      async () =>
        opts.drama ?? {
          title: '逆袭人生',
          episodePriceCoin: 38,
          vipDiscount: 0,
          vipFreeEpisodeCount: 0,
        },
    ),
    vipPlanFindFirst: vi.fn(
      async () =>
        opts.vipPlan ?? {
          id: 1,
          name: '会员月卡',
          days: 30,
          priceCents: 10_000,
        },
    ),
    userFindUnique: vi.fn(
      async () => opts.user ?? { id: 7, vipExpireAt: null },
    ),
    unlockFindMany: vi.fn(async () =>
      (opts.unlocked ?? []).map((episodeId) => ({ episodeId })),
    ),
    historyUpsert: vi.fn(async () => ({})),
    historyFindMany: vi.fn(async () => opts.historyRows ?? []),
    historyDeleteMany: vi.fn(async () => ({ count: 0 })),
    transaction: vi.fn(async () => []),
    getObject: vi.fn(async () =>
      Buffer.from(opts.raw ?? M3U8_ENCRYPTED, 'utf8'),
    ),
  };

  const prisma = {
    dramaEpisode: {
      findFirst: fakes.dramaEpisodeFindFirst,
      update: vi.fn(() => 'ep-update'),
    },
    drama: {
      findUnique: fakes.dramaFindUnique,
      update: vi.fn(() => 'drama-update'),
    },
    vipPlan: { findFirst: fakes.vipPlanFindFirst },
    user: { findUnique: fakes.userFindUnique },
    coinAccount: { findUnique: vi.fn(async () => ({ balance: 600 })) },
    episodeUnlock: { findMany: fakes.unlockFindMany },
    playHistory: {
      upsert: fakes.historyUpsert,
      findMany: fakes.historyFindMany,
      deleteMany: fakes.historyDeleteMany,
    },
    $transaction: fakes.transaction,
  };

  const jwt = new JwtService();
  const keys = { playlistSecret: SECRET } as unknown as JwtKeyService;
  const cos = { getObject: fakes.getObject } as unknown as CosService;

  const service = new UserPlayService(
    prisma as unknown as PrismaService,
    jwt,
    keys,
    cos,
  );
  return { service, jwt, fakes };
}

/** 用**正确的**密钥签一个 playlist token */
async function signToken(
  jwt: JwtService,
  payload: Partial<PlaylistJwtPayload> & { eid: number; uid: number },
  secret = SECRET,
): Promise<string> {
  return jwt.signAsync(
    { type: 'playlist', ...payload } as PlaylistJwtPayload,
    { secret, expiresIn: '2h' },
  );
}

async function expectBiz(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(BizException);
  await promise.catch((e: BizException) => expect(e.code).toBe(code));
}

function reportDto(over: Partial<ReportHistoryDto> = {}): ReportHistoryDto {
  return {
    dramaId: 12,
    episodeId: 11,
    progressMs: 42_000,
    durationMs: 88_000,
    ...over,
  };
}

/** 等 fire-and-forget 的 `incrementPlayCount` 跑完 */
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('UserPlayService · assertPlayable（状态校验，经播放凭证暴露）', () => {
  it('集不存在 / 未上线 / 未过审 / 剧被下架 → 20801', async () => {
    const { service } = makeService({ episode: null });
    await expectBiz(service.issuePlayback(null, 11), EC.PLAY_NOT_AVAILABLE);
  });

  it('切片未就绪（mediaStatus≠READY）→ 20802', async () => {
    const { service } = makeService({
      episode: episode({ mediaStatus: 'PENDING' }),
    });
    await expectBiz(service.issuePlayback(null, 11), EC.PLAY_MEDIA_NOT_READY);
  });

  it('缺 videoUrl → 20802（不能签出 null?sign= 这种垃圾地址）', async () => {
    const { service } = makeService({ episode: episode({ videoUrl: null }) });
    await expectBiz(service.issuePlayback(null, 11), EC.PLAY_MEDIA_NOT_READY);
  });

  it('⚠️ 剧级状态必须一起校验（`where.drama` 里带两列）', async () => {
    const { service, fakes } = makeService({ episode: episode() });
    await service.issuePlayback(null, 11);

    const first = fakes.dramaEpisodeFindFirst.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
    };
    expect(first.where).toMatchObject({
      id: 11,
      shelfStatus: 'ONLINE',
      auditStatus: 'APPROVED',
      drama: { shelfStatus: 'ONLINE', auditStatus: 'APPROVED' },
    });
    // ⚠️ mediaStatus **不能**进 where，否则 20802 永远抛不出来
    expect(first.where['mediaStatus']).toBeUndefined();
  });
});

describe('UserPlayService.issuePlayback · 付费闸门', () => {
  it('免费集 + 未登录 → canPlay:true，uid=0 参与签名，paywall 显式 null', async () => {
    const { service, jwt, fakes } = makeService({
      episode: episode({ isFree: true }),
    });

    const vo = await service.issuePlayback(null, 11);

    expect(vo.canPlay).toBe(true);
    expect(vo.playUrl).toMatch(
      /^https:\/\/api\.test\.local\/api\/user\/play\/playlist\/11\?token=/,
    );
    expect(vo.expiresAt).not.toBeNull();
    expect(new Date(vo.expiresAt as string).getTime()).toBeGreaterThan(Date.now());
    // 可播时 paywall **显式给 null**，不省略字段
    expect(vo.paywall).toBeNull();
    expect(vo.episodeId).toBe(11);
    expect(vo.epNo).toBe(1);
    expect(vo.durationMs).toBe(88_000);

    const token = new URL(vo.playUrl as string).searchParams.get('token') as string;
    const payload = await jwt.verifyAsync<PlaylistJwtPayload>(token, {
      secret: SECRET,
    });
    expect(payload).toMatchObject({ type: 'playlist', eid: 11, uid: 0 });

    // 未登录不查解锁表
    expect(fakes.unlockFindMany).not.toHaveBeenCalled();
  });

  it('付费集 + 未登录 → code:0 语义下的 canPlay:false + paywall（**不是错误码**）', async () => {
    const { service } = makeService({
      episode: episode({ isFree: false }),
    });

    const vo = await service.issuePlayback(null, 11);

    expect(vo.canPlay).toBe(false);
    expect(vo.playUrl).toBeNull();
    expect(vo.expiresAt).toBeNull();
    expect(vo.paywall).toEqual({
      dramaId: 12,
      dramaTitle: '逆袭人生',
      // 非会员实付 = 原价
      priceCoin: 38,
      originalPriceCoin: 38,
      // 会员价照给（开通引导用）；默认夹具 vipDiscount=0 ⇒ 会员免费
      vipPriceCoin: 0,
      vipDiscount: 0,
      // 匿名 ⇒ 不是会员 ⇒ 客户端展示「开通会员」入口
      isVip: false,
      coinBalance: 0, // 未登录按 0
      vipPlan: { id: 1, name: '会员月卡', days: 30, priceCents: 10_000 },
    });
  });

  it('⚠️ 会员付费墙：priceCoin 是折后价，originalPriceCoin 是原价', async () => {
    const user: PlayUser = {
      id: 7,
      vipExpireAt: new Date(Date.now() + 86_400_000),
    };
    const { service } = makeService({
      episode: episode({
        isFree: false,
        drama: { episodePriceCoin: 38, vipDiscount: 9, vipFreeEpisodeCount: 0 },
      }),
      drama: { title: '逆袭人生', episodePriceCoin: 38, vipDiscount: 9, vipFreeEpisodeCount: 0 },
    });

    const vo = await service.issuePlayback(user, 11);

    expect(vo.canPlay).toBe(false);
    expect(vo.paywall).toMatchObject({
      priceCoin: 34, // floor(38 × 9 / 10) = 34.2 → 34
      originalPriceCoin: 38,
      vipPriceCoin: 34,
      vipDiscount: 9,
      // ⚠️ 会员撞墙是**正常状态**（折后价 > 0）—— 客户端据此隐藏「开通会员」入口
      isVip: true,
    });
  });

  it('⚠️ 非会员付费墙：priceCoin 是原价，同时给出会员价用于开通引导', async () => {
    const { service } = makeService({
      episode: episode({
        isFree: false,
        drama: { episodePriceCoin: 38, vipDiscount: 9, vipFreeEpisodeCount: 0 },
      }),
      drama: { title: '逆袭人生', episodePriceCoin: 38, vipDiscount: 9, vipFreeEpisodeCount: 0 },
    });

    const vo = await service.issuePlayback(null, 11);

    expect(vo.paywall).toMatchObject({
      priceCoin: 38,
      originalPriceCoin: 38,
      vipPriceCoin: 34,
      isVip: false, // 非会员 ⇒ 展示「会员价 Y」引导
    });
  });

  it('付费集 + 未登录：`nextEpisodeId` 与能否播放无关，照常给', async () => {
    const { service, fakes } = makeService({
      episode: episode({ isFree: false }),
    });
    fakes.dramaEpisodeFindFirst
      .mockResolvedValueOnce(episode({ isFree: false })) // assertPlayable
      .mockResolvedValueOnce({ id: 99 }); // nextEpisodeId

    const vo = await service.issuePlayback(null, 11);
    expect(vo.canPlay).toBe(false);
    expect(vo.nextEpisodeId).toBe(99);
  });

  it('`nextEpisodeId` 只算已上线 + 已过审的集（epNo 升序取第一条）', async () => {
    const { service, fakes } = makeService({ episode: episode() });
    await service.issuePlayback(null, 11);

    const nextCall = fakes.dramaEpisodeFindFirst.mock.calls[1]?.[0] as {
      where: Record<string, unknown>;
      orderBy: Record<string, unknown>;
    };
    expect(nextCall.where).toMatchObject({
      dramaId: 12,
      epNo: { gt: 1 },
      shelfStatus: 'ONLINE',
      auditStatus: 'APPROVED',
    });
    expect(nextCall.orderBy).toEqual({ epNo: 'asc' });
  });

  it('最后一集 → nextEpisodeId:null（客户端据此显示「已看完」）', async () => {
    const { service, fakes } = makeService({ episode: episode() });
    fakes.dramaEpisodeFindFirst
      .mockResolvedValueOnce(episode())
      .mockResolvedValueOnce(null);
    const vo = await service.issuePlayback(null, 11);
    expect(vo.nextEpisodeId).toBeNull();
  });

  it('VIP 有效 → canPlay:true（且**绝不**写 episode_unlock）', async () => {
    const user: PlayUser = {
      id: 7,
      vipExpireAt: new Date(Date.now() + 86_400_000),
    };
    const { service, fakes } = makeService({
      episode: episode({ isFree: false }),
    });

    const vo = await service.issuePlayback(user, 11);

    expect(vo.canPlay).toBe(true);
    expect(vo.playUrl).not.toBeNull();
    expect(vo.paywall).toBeNull();
    // 解锁表只被「读」过一次
    expect(fakes.unlockFindMany).toHaveBeenCalledTimes(1);
  });

  it('VIP 已过期 → canPlay:false（实时比对 vipExpireAt，不看历史）', async () => {
    const user: PlayUser = {
      id: 7,
      vipExpireAt: new Date(Date.now() - 1_000),
    };
    const { service } = makeService({ episode: episode({ isFree: false }) });

    const vo = await service.issuePlayback(user, 11);
    expect(vo.canPlay).toBe(false);
    expect(vo.paywall?.coinBalance).toBe(600); // 登录取余额，引导充值
  });

  it('持金币解锁 → canPlay:true，且余额进 paywall 之外不影响判定', async () => {
    const { service } = makeService({
      episode: episode({ isFree: false }),
      unlocked: [11],
    });

    const vo = await service.issuePlayback({ id: 7, vipExpireAt: null }, 11);
    expect(vo.canPlay).toBe(true);
  });

  it('⚠️ VIP 免费窗口内（epNo 3 ≤ vipFreeEpisodeCount 4）→ canPlay:true，paywall null', async () => {
    // 10 折 = 会员无折扣：只有「VIP 免费窗口」能放行，证明新规则真的生效了
    const { service } = makeService({
      episode: episode({
        isFree: false,
        epNo: 3,
        drama: {
          episodePriceCoin: 88,
          vipDiscount: 10,
          vipFreeEpisodeCount: 4,
        },
      }),
    });

    const vo = await service.issuePlayback(
      { id: 7, vipExpireAt: new Date(Date.now() + 86_400_000) },
      11,
    );

    expect(vo.canPlay).toBe(true);
    expect(vo.playUrl).not.toBeNull();
    expect(vo.paywall).toBeNull();
  });

  it('⚠️ VIP 免费窗口外（epNo 5 > 4）→ 会员也撞付费墙（10 折，无会员价优惠）', async () => {
    const { service } = makeService({
      episode: episode({
        isFree: false,
        epNo: 5,
        drama: {
          episodePriceCoin: 88,
          vipDiscount: 10,
          vipFreeEpisodeCount: 4,
        },
      }),
      drama: {
        title: '逆袭人生',
        episodePriceCoin: 88,
        vipDiscount: 10,
        vipFreeEpisodeCount: 4,
      },
    });

    const vo = await service.issuePlayback(
      { id: 7, vipExpireAt: new Date(Date.now() + 86_400_000) },
      11,
    );

    expect(vo.canPlay).toBe(false);
    expect(vo.paywall).toMatchObject({ priceCoin: 88, isVip: true });
  });

  it('⚠️ 非会员在窗口内**不**放行（窗口只对有效 VIP 生效）', async () => {
    const { service } = makeService({
      episode: episode({
        isFree: false,
        epNo: 3,
        drama: {
          episodePriceCoin: 88,
          vipDiscount: 10,
          vipFreeEpisodeCount: 4,
        },
      }),
    });

    const vo = await service.issuePlayback(null, 11);
    expect(vo.canPlay).toBe(false);
  });

  it('⚠️ 闸门查询必须带回 `vipFreeEpisodeCount`（漏了窗口就永远判不出来）', async () => {
    const { service, fakes } = makeService({ episode: episode() });
    await service.issuePlayback(null, 11);
    const args = fakes.dramaEpisodeFindFirst.mock.calls[0]?.[0] as {
      include: { drama: { select: Record<string, boolean> } };
    };
    expect(args.include.drama.select).toEqual({
      episodePriceCoin: true,
      vipDiscount: true,
      vipFreeEpisodeCount: true,
    });
  });

  it('⚠️ 付费墙查询也必须带回 `vipFreeEpisodeCount`（`DramaPricing` 必填）', async () => {
    const { service, fakes } = makeService({
      episode: episode({ isFree: false }),
    });
    await service.issuePlayback(null, 11);
    const args = fakes.dramaFindUnique.mock.calls[0]?.[0] as {
      select: Record<string, boolean>;
    };
    expect(args.select).toEqual({
      title: true,
      episodePriceCoin: true,
      vipDiscount: true,
      vipFreeEpisodeCount: true,
    });
  });

  it('解锁的是**别的集** → 仍然付费墙（Set.has 不是「有记录就放行」）', async () => {
    const { service } = makeService({
      episode: episode({ isFree: false }),
      unlocked: [99],
    });
    const vo = await service.issuePlayback({ id: 7, vipExpireAt: null }, 11);
    expect(vo.canPlay).toBe(false);
  });

  it('无可用会员套餐 → vipPlan **显式 null**（不省略字段）', async () => {
    const { service, fakes } = makeService({
      episode: episode({ isFree: false }),
    });
    fakes.vipPlanFindFirst.mockResolvedValue(null);

    const vo = await service.issuePlayback(null, 11);
    expect(vo.paywall).toHaveProperty('vipPlan');
    expect(vo.paywall?.vipPlan).toBeNull();
  });
});

describe('UserPlayService.issuePlayback · playCount', () => {
  it('可播时 fire-and-forget 累加（不阻塞返回值）', async () => {
    const { service, fakes } = makeService({ episode: episode() });
    await service.issuePlayback(null, 11);
    await flush();
    expect(fakes.transaction).toHaveBeenCalledTimes(1);
  });

  it('同一 user+episode 一小时内只计一次', async () => {
    const { service, fakes } = makeService({ episode: episode() });
    await service.issuePlayback(null, 11);
    await flush();
    await service.issuePlayback(null, 11);
    await flush();
    expect(fakes.transaction).toHaveBeenCalledTimes(1);
  });

  it('付费墙不计数（没有发生播放）', async () => {
    const { service, fakes } = makeService({
      episode: episode({ isFree: false }),
    });
    await service.issuePlayback(null, 11);
    await flush();
    expect(fakes.transaction).not.toHaveBeenCalled();
  });
});

describe('UserPlayService.verifyPlayToken（经 playlist / key 暴露）', () => {
  it('缺 token → 20804（播放列表）', async () => {
    const { service } = makeService();
    await expectBiz(service.servePlaylist(11, undefined), EC.PLAY_TOKEN_INVALID);
  });

  it('token 无效（别的密钥签的）→ 20804，**不是 500/90001**', async () => {
    const { service } = makeService();
    const bad = await signToken(new JwtService(), { eid: 11, uid: 0 }, 'other-secret');
    await expectBiz(service.servePlaylist(11, bad), EC.PLAY_TOKEN_INVALID);
  });

  it('已经过期的 token → 20804', async () => {
    const { service, jwt } = makeService();
    const expired = await jwt.signAsync(
      { type: 'playlist', eid: 11, uid: 0 } as PlaylistJwtPayload,
      { secret: SECRET, expiresIn: '-1s' },
    );
    await expectBiz(service.servePlaylist(11, expired), EC.PLAY_TOKEN_INVALID);
  });

  it('type 不是 playlist → 20804（第二道防线）', async () => {
    const { service, jwt } = makeService();
    const wrong = await jwt.signAsync(
      { type: 'preview', eid: 11, uid: 0, aid: 1 } as unknown as PlaylistJwtPayload,
      { secret: SECRET },
    );
    await expectBiz(service.servePlaylist(11, wrong), EC.PLAY_TOKEN_INVALID);
  });

  it('⚠️ 规则 1：token.eid ≠ 路径 id → 20804（拿免费集 token 取付费集）', async () => {
    const { service, jwt } = makeService();
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    await expectBiz(service.servePlaylist(22, token), EC.PLAY_TOKEN_INVALID);
  });

  it('密钥端点缺 token → 20805（与播放列表的码分开）', async () => {
    const { service } = makeService();
    await expectBiz(service.getKey(11, undefined), EC.KEY_TOKEN_INVALID);
  });

  it('密钥端点 eid 不匹配 → 20805', async () => {
    const { service, jwt } = makeService({ episode: episode({ hlsKey: KEY_BYTES }) });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    await expectBiz(service.getKey(22, token), EC.KEY_TOKEN_INVALID);
  });
});

describe('UserPlayService.servePlaylist · 改写与重校验', () => {
  it('⚠️ 规则 2：token 有效期内 VIP 到期 → 重跑闸门后 20801', async () => {
    const { service, jwt } = makeService({
      episode: episode({ isFree: false }),
      user: { id: 7, vipExpireAt: new Date(Date.now() - 1_000) },
    });
    // token 里记的是 uid=7（签发时还是 VIP），有效期 2 小时
    const token = await signToken(jwt, { eid: 11, uid: 7 });
    await expectBiz(service.servePlaylist(11, token), EC.PLAY_NOT_AVAILABLE);
  });

  it('⚠️ VIP 免费窗口内重校验放行（放行了才下发 m3u8）', async () => {
    const { service, jwt } = makeService({
      episode: episode({
        isFree: false,
        epNo: 3,
        drama: {
          episodePriceCoin: 88,
          vipDiscount: 10,
          vipFreeEpisodeCount: 4,
        },
      }),
      user: { id: 7, vipExpireAt: new Date(Date.now() + 86_400_000) },
      raw: M3U8_PLAIN,
    });
    const token = await signToken(jwt, { eid: 11, uid: 7 });

    const out = await service.servePlaylist(11, token);
    expect(out.startsWith('#EXTM3U')).toBe(true);
  });

  it('⚠️ VIP 免费窗口外重校验 → 20801（token 有效但不能白看）', async () => {
    const { service, jwt } = makeService({
      episode: episode({
        isFree: false,
        epNo: 5,
        drama: {
          episodePriceCoin: 88,
          vipDiscount: 10,
          vipFreeEpisodeCount: 4,
        },
      }),
      user: { id: 7, vipExpireAt: new Date(Date.now() + 86_400_000) },
    });
    const token = await signToken(jwt, { eid: 11, uid: 7 });

    await expectBiz(service.servePlaylist(11, token), EC.PLAY_NOT_AVAILABLE);
  });

  it('uid=0 时**不查库**（约定值不是真实 userId）', async () => {
    const { service, jwt, fakes } = makeService({
      episode: episode(),
      raw: M3U8_PLAIN,
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    await service.servePlaylist(11, token);
    expect(fakes.userFindUnique).not.toHaveBeenCalled();
  });

  it('已删除的用户按未登录处理（findUnique → null，不是 500）', async () => {
    const { service, jwt, fakes } = makeService({
      episode: episode(),
      raw: M3U8_PLAIN,
    });
    fakes.userFindUnique.mockResolvedValue(null);
    const token = await signToken(jwt, { eid: 11, uid: 7 });
    const out = await service.servePlaylist(11, token);
    expect(out.startsWith('#EXTM3U')).toBe(true);
  });

  it('加密集：切片行改写成 CDN 签名绝对 URL，且**每行不同**', async () => {
    const { service, jwt } = makeService({
      episode: episode({ hlsKey: KEY_BYTES }),
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    const out = await service.servePlaylist(11, token);

    expect(out).toContain(
      `${CDN_BASE}/hls/12/11/1790/seg_0000.ts?sign=`,
    );
    expect(out).toContain(
      `${CDN_BASE}/hls/12/11/1790/seg_0001.ts?sign=`,
    );
    // 相对路径不该残留（否则播放器解析出来不带签名 → 403）
    expect(out).not.toMatch(/^seg_000\d\.ts$/m);

    const segs = out.split('\n').filter((l) => l.includes('.ts?'));
    expect(segs).toHaveLength(2);
    expect(new Set(segs).size, '每行切片必须是各自不同的地址').toBe(2);
  });

  it('加密集：密钥行替换成 `KEY_ENDPOINT/{eid}?token=`，不含 `{`', async () => {
    const { service, jwt } = makeService({
      episode: episode({ hlsKey: KEY_BYTES }),
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    const out = await service.servePlaylist(11, token);

    expect(out).not.toContain('{KEY_URI}');
    expect(out).not.toContain('{');
    expect(out).toMatch(
      /#EXT-X-KEY:METHOD=AES-128,URI="https:\/\/api\.test\.local\/api\/user\/play\/key\/11\?token=/,
    );

    // 密钥 token 与播放列表 token **同构**：eid / uid 一致
    const keyLine = out.split('\n').find((l) => l.startsWith('#EXT-X-KEY')) as string;
    const keyToken = /token=([^"]+)/.exec(keyLine)?.[1] as string;
    const payload = await jwt.verifyAsync<PlaylistJwtPayload>(keyToken, {
      secret: SECRET,
    });
    expect(payload).toMatchObject({ type: 'playlist', eid: 11, uid: 0 });
  });

  it('未加密集：没有 EXT-X-KEY 行，也不去签密钥 token', async () => {
    const { service, jwt, fakes } = makeService({
      episode: episode(),
      raw: M3U8_PLAIN,
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    const out = await service.servePlaylist(11, token);

    expect(out).not.toContain('#EXT-X-KEY');
    expect(out).toContain('seg_0000.ts?sign=');
    // 只读了一次 m3u8
    expect(fakes.getObject).toHaveBeenCalledTimes(1);
  });

  it('⚠️ 密钥行是写死的绝对地址（旧版工具）→ 20807，**不是静默下发**', async () => {
    const raw = M3U8_ENCRYPTED.replace(
      'URI="{KEY_URI}"',
      'URI="https://old-cdn.example.com/keys/11.key"',
    );
    const { service, jwt } = makeService({
      episode: episode({ hlsKey: KEY_BYTES }),
      raw,
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    await expectBiz(service.servePlaylist(11, token), EC.PLAYLIST_REWRITE_FAILED);
  });

  it('产物含密钥行但 hlsKey 为空（数据不一致）→ 20807', async () => {
    const { service, jwt } = makeService({
      episode: episode({ hlsKey: null }),
      raw: M3U8_ENCRYPTED,
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    await expectBiz(service.servePlaylist(11, token), EC.PLAYLIST_REWRITE_FAILED);
  });

  it('切片名含 `../`（越界尝试）→ 20807', async () => {
    const { service, jwt } = makeService({
      episode: episode(),
      raw: M3U8_PLAIN.replace('seg_0000.ts', '../../secret.ts'),
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    await expectBiz(service.servePlaylist(11, token), EC.PLAYLIST_REWRITE_FAILED);
  });

  it('从 COS 读的是 `videoUrl`，且切片目录取自它的 dirname', async () => {
    const { service, jwt, fakes } = makeService({
      episode: episode(),
      raw: M3U8_PLAIN,
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    await service.servePlaylist(11, token);
    expect(fakes.getObject).toHaveBeenCalledWith('hls/12/11/1790/index.m3u8');
  });
});

describe('UserPlayService.getKey', () => {
  it('加密集 → 恰好 16 字节的 Buffer（内容与库里一致）', async () => {
    const { service, jwt } = makeService({
      episode: episode({ hlsKey: KEY_BYTES }),
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    const buf = await service.getKey(11, token);

    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBe(16);
    expect(buf.equals(KEY_BYTES)).toBe(true);
  });

  it('Prisma 返回 `Uint8Array` 时也要 `Buffer.from()`（否则 Express 会 JSON 化）', async () => {
    const { service, jwt } = makeService({
      episode: episode({
        hlsKey: new Uint8Array(KEY_BYTES) as unknown as DramaEpisode['hlsKey'],
      }),
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    const buf = await service.getKey(11, token);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBe(16);
  });

  it('未加密（hlsKey IS NULL）→ 20806', async () => {
    const { service, jwt } = makeService({ episode: episode({ hlsKey: null }) });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    await expectBiz(service.getKey(11, token), EC.NOT_ENCRYPTED);
  });

  it('⚠️ 密钥长度异常 → 抛裸 Error（500），**不是业务码**', async () => {
    const { service, jwt } = makeService({
      episode: episode({ hlsKey: Buffer.from('short', 'utf8') }),
    });
    const token = await signToken(jwt, { eid: 11, uid: 0 });

    await expect(service.getKey(11, token)).rejects.toThrow(/密钥长度异常/);
    await service.getKey(11, token).catch((e: unknown) => {
      expect(e).not.toBeInstanceOf(BizException);
    });
  });

  it('⚠️ 集被删/下架 → 20801（不是 findUniqueOrThrow 的 P2025 → 500）', async () => {
    const { service, jwt } = makeService({ episode: null });
    const token = await signToken(jwt, { eid: 11, uid: 0 });
    await expectBiz(service.getKey(11, token), EC.PLAY_NOT_AVAILABLE);
  });
});

describe('UserPlayService.reportHistory', () => {
  it('每剧一条：upsert 的唯一键是 (userId, dramaId)', async () => {
    const { service, fakes } = makeService({ episode: episode() });
    await service.reportHistory(7, reportDto());

    expect(fakes.historyUpsert).toHaveBeenCalledWith({
      where: { userId_dramaId: { userId: 7, dramaId: 12 } },
      update: { episodeId: 11, progressMs: 42_000, durationMs: 88_000 },
      create: {
        userId: 7,
        dramaId: 12,
        episodeId: 11,
        progressMs: 42_000,
        durationMs: 88_000,
      },
    });
  });

  it('⚠️ `episodeId` 不属于 `dramaId` → 10001（不查库前先校验跨字段）', async () => {
    const { service, fakes } = makeService({ episode: null });
    await expectBiz(service.reportHistory(7, reportDto()), EC.INVALID_PARAM);
    expect(fakes.historyUpsert).not.toHaveBeenCalled();
  });

  it('`progressMs > durationMs` → 10001', async () => {
    const { service, fakes } = makeService({ episode: episode() });
    await expectBiz(
      service.reportHistory(7, reportDto({ progressMs: 90_000, durationMs: 88_000 })),
      EC.INVALID_PARAM,
    );
    expect(fakes.historyUpsert).not.toHaveBeenCalled();
  });

  it('⚠️ 节流：3 秒内重复上报**直接成功但不落库**', async () => {
    const { service, fakes } = makeService({ episode: episode() });
    const dto = reportDto();

    for (let i = 0; i < 10; i++) {
      await expect(service.reportHistory(7, dto)).resolves.toEqual({ ok: true });
    }
    expect(fakes.historyUpsert).toHaveBeenCalledTimes(1);
  });

  it('节流按 (userId, dramaId) 分桶 —— 换一部剧仍然落库', async () => {
    const { service, fakes } = makeService({ episode: episode() });
    await service.reportHistory(7, reportDto());
    await service.reportHistory(7, reportDto({ dramaId: 13, episodeId: 11 }));
    expect(fakes.historyUpsert).toHaveBeenCalledTimes(2);
  });

  it('相邻的两次**间隔 > 3 秒**才落库（用假时钟推进）', async () => {
    vi.useFakeTimers();
    try {
      const { service, fakes } = makeService({ episode: episode() });
      await service.reportHistory(7, reportDto());
      vi.advanceTimersByTime(3_001);
      await service.reportHistory(7, reportDto());
      expect(fakes.historyUpsert).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('⚠️ 不校验「当前是否可播」（下架中也要能记录进度）', async () => {
    // assertPlayable 会返回 20801；上报接口**不能**调它 → findFirst 只被
    // 用来校验归属，且返回 null 时抛的是 10001 而不是 20801
    const { service } = makeService({ episode: null });
    await expectBiz(service.reportHistory(7, reportDto()), EC.INVALID_PARAM);
  });
});

describe('UserPlayService.listHistory', () => {
  function row(id: number, updatedAt: Date, over: Record<string, unknown> = {}) {
    return {
      id,
      userId: 7,
      dramaId: 12,
      episodeId: 11,
      progressMs: 42_000,
      durationMs: 88_000,
      updatedAt,
      drama: { title: '逆袭人生', cover: 'cover/1/a.jpg' },
      episode: { epNo: 3 },
      ...over,
    };
  }

  it('⚠️ 顶层字段是 `list`（不是 `items`），且 nextCursor/hasMore 同时给', async () => {
    const t = new Date('2026-09-29T10:00:00.000Z');
    const { service, fakes } = makeService({
      historyRows: [row(3, t), row(2, t), row(1, t)],
    });

    const query = new CursorQueryDto();
    query.limit = 2;
    const out = await service.listHistory(7, query);

    expect(out.list).toHaveLength(2);
    expect(out.hasMore).toBe(true);
    expect(out.nextCursor).not.toBeNull();
    expect(out.list[0]).toMatchObject({
      dramaId: 12,
      dramaTitle: '逆袭人生',
      episodeId: 11,
      epNo: 3,
      progressMs: 42_000,
      durationMs: 88_000,
    });
    expect(out.list[0]?.updatedAt).toBeInstanceOf(Date);
    // 只多取一条用于判 hasMore
    const call = fakes.historyFindMany.mock.calls[0]?.[0] as { take: number };
    expect(call.take).toBe(3);
  });

  it('最后一页 → nextCursor:null、hasMore:false', async () => {
    const { service } = makeService({
      historyRows: [row(1, new Date('2026-09-29T10:00:00.000Z'))],
    });
    const query = new CursorQueryDto();
    query.limit = 2;
    const out = await service.listHistory(7, query);

    expect(out.list).toHaveLength(1);
    expect(out.nextCursor).toBeNull();
    expect(out.hasMore).toBe(false);
  });

  it('游标是 keyset：`(updatedAt, id)` 双列，避免同毫秒漏行/重复', async () => {
    const t = new Date('2026-09-29T10:00:00.000Z');
    const { service, fakes } = makeService({ historyRows: [] });
    const query = new CursorQueryDto();
    query.limit = 2;
    query.cursor = Buffer.from(
      JSON.stringify({ updatedAt: t.toISOString(), id: 42 }),
      'utf8',
    ).toString('base64url');

    await service.listHistory(7, query);

    const call = fakes.historyFindMany.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
      orderBy: unknown;
    };
    expect(call.where['userId']).toBe(7);
    expect(call.where['OR']).toEqual([
      { updatedAt: { lt: t } },
      { updatedAt: t, id: { lt: 42 } },
    ]);
    expect(call.orderBy).toEqual([{ updatedAt: 'desc' }, { id: 'desc' }]);
  });

  it('非法游标 → 当作第一页（本模块没有「游标非法」错误码）', async () => {
    const { service, fakes } = makeService({ historyRows: [] });
    const query = new CursorQueryDto();
    query.cursor = 'not-base64-json';
    await expect(service.listHistory(7, query)).resolves.toBeTruthy();
    const call = fakes.historyFindMany.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
    };
    expect(call.where['OR']).toBeUndefined();
  });

  it('封面转绝对 URL（同 c03）；空封面给 null', async () => {
    const { service } = makeService({
      historyRows: [
        row(2, new Date('2026-09-29T10:00:00.000Z')),
        row(1, new Date('2026-09-29T09:00:00.000Z'), {
          drama: { title: '无封面', cover: '' },
        }),
      ],
    });
    const query = new CursorQueryDto();
    query.limit = 20;
    const out = await service.listHistory(7, query);

    expect(out.list[0]?.cover).toMatch(
      /^https:\/\/cdn\.test\.local\/cover\/1\/a\.jpg\?sign=[0-9a-f]{32}&t=\d+$/,
    );
    expect(out.list[1]?.cover).toBeNull();
  });
});

describe('UserPlayService · 删除历史', () => {
  it('删单条：`where` 必须带 userId（只按 dramaId 会删掉所有人）', async () => {
    const { service, fakes } = makeService();
    await expect(service.deleteHistory(7, 12)).resolves.toEqual({ ok: true });
    expect(fakes.historyDeleteMany).toHaveBeenCalledWith({
      where: { userId: 7, dramaId: 12 },
    });
  });

  it('幂等：不存在也返回成功', async () => {
    const { service, fakes } = makeService();
    fakes.historyDeleteMany.mockResolvedValue({ count: 0 });
    await expect(service.deleteHistory(7, 999)).resolves.toEqual({ ok: true });
  });

  it('清空：`where` 只带 userId', async () => {
    const { service, fakes } = makeService();
    await expect(service.clearHistory(7)).resolves.toEqual({ ok: true });
    expect(fakes.historyDeleteMany).toHaveBeenCalledWith({ where: { userId: 7 } });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
