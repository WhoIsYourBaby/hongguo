import { Injectable, Logger } from '@nestjs/common';

import { isVip } from '../../../common/access/can-play.js';
import { SensitiveWordService } from '../../../common/config/sensitive-word.service.js';
import { EC } from '../../../common/constants/error-code.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { pageResult, type PageQueryDto } from '../../../common/dto/pagination.dto.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { FeedbackStatus } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type {
  CreateFeedbackDto,
  DeviceReportDto,
  UpdateProfileDto,
} from './dto/account.dto.js';
import {
  feedbackImageAllowedHosts,
  feedbackImageProblems,
} from './feedback-image.js';

/** 昵称长度上限（契约：1–20 字符） */
export const NICKNAME_MAX_LENGTH = 20;

/**
 * 反馈提交冷却窗口（同一用户）。
 *
 * ⚠️ **契约没有给数值**（`docs/c02-account.md` 只在错误码表里写了「反馈提交过于频繁」），
 * 所以这里取一个保守值并在报告里上报、等产品定。改动只需要动这一个常量。
 */
export const FEEDBACK_COOLDOWN_MS = 60 * 1000;

/**
 * `GET /api/user/account/profile` 的响应体。
 *
 * ⚠️ 字段与顺序**照 `hg_app/lib/core/network/models/profile_models.dart` 的
 * `UserProfile` 对齐**（契约 §二的示例同形），B4 个人中心直接解析：
 * `id / username / nickname / avatar / isVip / vipExpireAt /
 *  coinBalance / favoriteCount / historyCount / createdAt`。
 * **不含 `passwordHash`**（select 里根本没有它）。
 */
export interface ProfileVo {
  id: number;
  username: string;
  nickname: string;
  /** 本期恒为 `null`（头像不做，列保留，见契约 5.1） */
  avatar: string | null;
  /** **服务端派生**：`vipExpireAt > now`。客户端不要自己算（时钟可能不准） */
  isVip: boolean;
  vipExpireAt: Date | null;
  /** 金币余额（`coin_account.balance`；无账户行时 0） */
  coinBalance: number;
  /** 收藏数（`user_favorite` 计数） */
  favoriteCount: number;
  /** 观看历史条数（`play_history` 计数；每剧一行，所以是「看过的剧数」） */
  historyCount: number;
  createdAt: Date;
}

/** `GET /api/user/account/feedback` 的元素 */
export interface FeedbackVo {
  id: number;
  content: string;
  images: string[];
  contact: string | null;
  status: FeedbackStatus;
  reply: string | null;
  createdAt: Date;
}

/**
 * C 端账号资料（`c02-account`）。前缀 `/api/user/account`。
 *
 * ## 聚合查询为什么直接查表（契约 §四）
 *
 * `profile` 要跨 `coin_account` / `user_favorite` / `play_history` 三个**别的模块**的表。
 * 契约明确要求**不要注入 `TradeService` / `InteractionService`** —— 那会让 account
 * 变成依赖枢纽、早晚演成循环依赖。`PrismaService` 是 `@Global()` 的，直接查表即可：
 * **数据归数据、逻辑归逻辑**；跨模块**写**操作才需要注入对方的 Service
 * （本模块的写操作只有 `user.nickname` / `user_device` / `feedback`，都在自己职责内）。
 *
 * ## 查询代价（`getProfile`）
 *
 * 一次 `user.findUnique` + `select`：`coinAccount`（to-one，JOIN 进主查询）与
 * `_count.favorites` / `_count.playHistories`（各一条 GROUP BY 计数）。
 * 实测 SQL 条数写在交付报告里（用 `prisma.$on('query')` 量的，不是估的）。
 * 个人中心只有一屏、接口不是高频路径，这个代价可接受；真正的 N+1 风险在
 * 「列表里逐条查 profile」，本模块没有这种用法。
 */
@Injectable()
export class UserAccountService {
  private readonly logger = new Logger(UserAccountService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sensitiveWords: SensitiveWordService,
  ) {}

  // ────────────────────────── 个人资料 ──────────────────────────

  async getProfile(userId: number): Promise<ProfileVo> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        nickname: true,
        avatar: true,
        vipExpireAt: true,
        createdAt: true,
        // to-one 关系：JOIN 进同一条查询，不额外发一条 SQL
        coinAccount: { select: { balance: true } },
        // 计数：Prisma 各发一条聚合查询
        _count: { select: { favorites: true, playHistories: true } },
      },
    });

    // token 有效但用户已不存在（被清理 / 数据不一致）→ 与 token 失效同语义，
    // 让客户端去重新登录，而不是给一个 500
    if (!user) throw new BizException(EC.UNAUTHORIZED);

    return {
      id: user.id,
      username: user.username,
      nickname: user.nickname,
      avatar: user.avatar,
      isVip: isVip(user),
      vipExpireAt: user.vipExpireAt,
      coinBalance: user.coinAccount?.balance ?? 0,
      favoriteCount: user._count.favorites,
      historyCount: user._count.playHistories,
      createdAt: user.createdAt,
    };
  }

  /**
   * 改昵称。**头像本期不做**（契约 5.1）。
   *
   * 契约给了「忽略 avatar」或「报 `20203`」两个选项，这里选**显式拒绝**：
   * 静默忽略会让客户端以为头像保存成功（B4 的表单会显示刚选的新头像），
   * 而 `whitelist: true` 又恰好会把未声明的字段悄悄剥掉 —— 两者叠加就是
   * 一个「永远不生效但不报错」的功能。显式拒绝至少是可诊断的。
   */
  async updateProfile(
    userId: number,
    dto: UpdateProfileDto,
  ): Promise<ProfileVo> {
    if (dto.avatar !== undefined) {
      throw new BizException(EC.AVATAR_NOT_AVAILABLE);
    }

    const nickname = dto.nickname.trim();
    // 按**码点**算长度：`'👍'.length === 2`，用 `.length` 会把 20 个 emoji 判成 40 字符
    const length = [...nickname].length;
    if (length < 1 || length > NICKNAME_MAX_LENGTH) {
      throw new BizException(EC.NICKNAME_LENGTH);
    }

    // 昵称对外可见 → 走敏感词库（`BLOCK` 级直接拒绝，与 c06 评论同源）
    if (await this.sensitiveWords.isBlocked(nickname)) {
      throw new BizException(EC.NICKNAME_SENSITIVE);
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: { nickname },
      select: { id: true },
    });

    // 返回改完后的完整资料：与 `GET` 同一个函数，避免两处字段漂移
    return this.getProfile(userId);
  }

  // ────────────────────────── 设备上报 ──────────────────────────

  /**
   * 设备上报（**幂等**，契约 5.2）。
   *
   * 同一用户同一设备每次启动都会上报，靠 `UNIQUE(userId, deviceId)` 做 upsert：
   * 重复上报既不报错也不重复插行。
   *
   * ⚠️ `update` 分支里 `model` / `pushToken` 直接传 DTO 的可选值 ——
   * Prisma 对 `undefined` 的处理是「**不改这一列**」，所以老客户端某次没带
   * `pushToken` 不会把它清空（清空会让推送静默失效，很难排查）。
   */
  async reportDevice(
    userId: number,
    dto: DeviceReportDto,
  ): Promise<{ ok: boolean }> {
    await this.prisma.userDevice.upsert({
      where: {
        userId_deviceId: { userId, deviceId: dto.deviceId },
      },
      update: {
        platform: dto.platform,
        model: dto.model,
        pushToken: dto.pushToken,
      },
      create: {
        userId,
        deviceId: dto.deviceId,
        platform: dto.platform,
        model: dto.model ?? null,
        pushToken: dto.pushToken ?? null,
      },
    });
    return { ok: true };
  }

  // ────────────────────────── 意见反馈 ──────────────────────────

  /**
   * 提交反馈。
   *
   * 三道校验的顺序是刻意的：**先内容 → 再图片 → 最后频率**。
   * 频率检查要读一次库，放在最后能让「内容为空」这类最常见的错误不碰数据库；
   * 图片校验是纯计算（不查库）。
   */
  async submitFeedback(
    userId: number,
    dto: CreateFeedbackDto,
  ): Promise<{ id: number; createdAt: Date }> {
    const content = dto.content.trim();
    if (content.length === 0) {
      throw new BizException(EC.FEEDBACK_EMPTY);
    }

    // ⚠️ 归属前缀校验（S2-2 硬验收 #2）：只判「是不是 URL」会被塞站外地址 /
    //    别人的图，见 `feedback-image.ts` 的对照表
    const images = dto.images ?? [];
    const problems = feedbackImageProblems(
      images,
      userId,
      feedbackImageAllowedHosts(),
    );
    if (Object.keys(problems).length > 0) {
      // `20206 FEEDBACK_IMAGE_INVALID`（c02 区间内，Lead 按上报补的码）。
      // ⚠️ 不复用 `10001`：那个码在 DTO 校验失败时是 HTTP 400、Service 里抛是 HTTP 200，
      //    按状态码分派的客户端会走错分支（`error-code.ts:143` 的注释）。
      // 「超过 3 张」与「跨用户 / 站外 / 非 URL」都走这个码 —— 对客户端是同一件事：
      // 图片不可用，请重新上传到自己的目录。
      // 仍带上与 `ValidationPipe` 同形状的**字段级 data**，前端能定位到第几张图。
      throw new BizException(EC.FEEDBACK_IMAGE_INVALID, undefined, problems);
    }

    const last = await this.prisma.feedback.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (
      last &&
      Date.now() - last.createdAt.getTime() < FEEDBACK_COOLDOWN_MS
    ) {
      throw new BizException(EC.FEEDBACK_TOO_FREQUENT);
    }

    return this.prisma.feedback.create({
      data: {
        userId,
        content,
        // 没图就留 NULL，不存 `[]`（与契约「images 是 Json?」一致）
        ...(images.length > 0
          ? { images: images as Prisma.InputJsonValue }
          : {}),
        contact: dto.contact?.trim() || null,
      },
      select: { id: true, createdAt: true },
    });
  }

  /** 我的反馈记录（页码分页，`createdAt DESC`）。**只查自己的**。 */
  async listFeedback(
    userId: number,
    query: PageQueryDto,
  ): Promise<PageResult<FeedbackVo>> {
    const where = { userId };
    // 加 `id desc` 兜住「同一毫秒两条」的分页错位（createdAt 精度只到秒的场景）
    const orderBy = [{ createdAt: 'desc' }, { id: 'desc' }] as const;

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.feedback.findMany({
        where,
        orderBy: [...orderBy],
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.feedback.count({ where }),
    ]);

    return pageResult(rows.map(toFeedbackVo), total, query);
  }
}

/** `feedback.images`（`Json?`）→ `string[]`（脏数据不炸页面） */
function toFeedbackVo(row: {
  id: number;
  content: string;
  images: Prisma.JsonValue | null;
  contact: string | null;
  status: FeedbackStatus;
  reply: string | null;
  createdAt: Date;
}): FeedbackVo {
  const raw = row.images;
  const images = Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === 'string')
    : [];

  return {
    id: row.id,
    content: row.content,
    images,
    contact: row.contact,
    status: row.status,
    reply: row.reply,
    createdAt: row.createdAt,
  };
}
