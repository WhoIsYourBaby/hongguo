import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';

import { PrismaService } from '../../../prisma/prisma.service.js';
import { BizException } from '../../../common/exceptions/biz.exception.js';
import { EC } from '../../../common/constants/error-code.js';
import {
  BCRYPT_ROUNDS,
  checkPassword,
  passwordProblemMessage,
} from '../../../common/constants/password-policy.js';
import { JwtKeyService } from '../../../common/auth/jwt-key.service.js';
import { SysConfigService } from '../../../common/config/sys-config.service.js';
import type { UserJwtPayload } from '../../../common/auth/jwt-payload.js';
import {
  isUniqueViolation,
  isUniqueViolationOn,
} from '../../../common/prisma-error.js';
import { generateInviteCode, isValidInviteCodeFormat } from './invite-code.js';
import type { DeviceDto, LoginDto, RegisterDto } from './dto/auth.dto.js';

/** 邀请码碰撞时的重试次数。31^6 ≈ 8.9 亿种组合，实际几乎不会碰撞 */
const INVITE_CODE_RETRIES = 5;

/** 续签宽限期：token 过期后这么久内仍可换新的 */
const REFRESH_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * ⚠️ **会话绝对上限**：无论怎么续签，从首次登录算起超过这个时长必须重新登录。
 *
 * 没有它的话，一个泄露的 token 可以每 ≤14 天刷一次、**永久维持** ——
 * 新 token 自身又享有 7 天有效期 + 7 天宽限，循环没有尽头。
 * 配合空实现的 `logout` 和无黑名单，受害者完全无法自救。
 */
const MAX_SESSION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 把 JWT 里的秒级时间戳声明转成毫秒，**非法值返回 `null`**。
 *
 * ⚠️ 不能只写 `(x ?? 0) * 1000`。payload 是 `jwt.verifyAsync` 解出来的
 * JSON，`ses: "abc"` 会算出 `NaN`，而 `NaN` 与任何数比较都是 `false` ——
 * `Date.now() - NaN > MAX_SESSION_MS` 为假，**30 天上限被静默绕过**。
 * 生产环境只有服务端能签出 token，但 `development` 下兜底密钥是公开的，
 * 而且这种写法一旦被抄到别处就是真漏洞。所以这里显式拒绝非有限数。
 */
function secondsToMs(value: unknown, claim: string): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    if (value !== undefined) {
      // 只在「有值但不合法」时记 —— 缺省是正常情况（老 token 没有 ses）
      Logger.warn(`JWT 声明 ${claim} 非法：${JSON.stringify(value)}`, 'UserAuthService');
    }
    return null;
  }
  return value * 1000;
}

/**
 * 用于时序侧信道防护的假哈希。
 *
 * 用户不存在时若直接返回，「用户不存在」会比「密码错误」快约 65ms
 * （跳过了一次 cost=10 的 bcrypt），攻击者可按耗时枚举账号。
 * 对假哈希跑一次 compare 把两条路径的耗时拉平。
 */
const DUMMY_HASH = bcrypt.hashSync('timing-attack-equalizer', BCRYPT_ROUNDS);

export interface UserVo {
  id: number;
  username: string;
  nickname: string;
  avatar: string | null;
  isVip: boolean;
  vipExpireAt: Date | null;
  inviteCode: string | null;
}

export interface AuthResult {
  token: string;
  user: UserVo;
}

/**
 * C 端认证。
 *
 * ⚠️ **只查 `user` 表** —— 后台登录走 `b01-auth`，两边不共用任何查询代码。
 */
@Injectable()
export class UserAuthService {
  private readonly logger = new Logger(UserAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly keys: JwtKeyService,
    private readonly config: SysConfigService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResult> {
    // 风控开关：刷号攻击时运营可一键关闭注册
    if (!(await this.config.get('register_enabled'))) {
      throw new BizException(EC.REGISTER_CLOSED);
    }

    this.assertPasswordStrength(dto.password);

    const invitedBy = await this.resolveInviter(dto.inviteCode);
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const nickname = dto.nickname?.trim() || defaultNickname();

    const user = await this.createUserWithRetry({
      username: dto.username,
      passwordHash,
      nickname,
      invitedBy,
    });

    return this.buildAuthResult(user);
  }

  async login(dto: LoginDto): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { username: dto.username },
    });

    if (!user) {
      // ⚠️ 必须跑一次假 compare —— 否则耗时差可被用来枚举账号
      await bcrypt.compare(dto.password, DUMMY_HASH);
      // 「用户不存在」与「密码错误」返回同一个码，避免被显式枚举
      throw new BizException(EC.BAD_CREDENTIALS);
    }

    const ok = await bcrypt.compare(dto.password, user.passwordHash);
    if (!ok) throw new BizException(EC.BAD_CREDENTIALS);

    if (user.status === 'DISABLED') throw new BizException(EC.USER_DISABLED);

    // 设备上报**不阻断登录** —— 见下方 reportDevice 的说明。
    // 与 lastLoginAt 一起并发发出，少一次串行等待
    await Promise.all([
      this.prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      }),
      this.reportDevice(user.id, dto.device),
    ]);

    return this.buildAuthResult(user);
  }

  /**
   * 登录时顺手记录设备（`docs/c01-auth.md` 三、数据表）。
   *
   * ⚠️ **失败只 warn，绝不抛** —— 设备信息是运营附加数据，
   *    让它把登录整个搞失败是把可用性押在非关键路径上。
   *    尤其 `deviceId` 由客户端提供，长度/字符不可控，写库失败很常见。
   *
   * 用 `UNIQUE(userId, deviceId)` 做 upsert —— 同一设备每次启动都会上报，
   * 幂等才不会把表撑爆（同 `c02-account` 的设备上报约定）。
   */
  private async reportDevice(
    userId: number,
    device: DeviceDto | undefined,
  ): Promise<void> {
    if (!device) return;
    const { deviceId, platform, model, pushToken } = device;
    try {
      await this.prisma.userDevice.upsert({
        where: { userId_deviceId: { userId, deviceId } },
        update: { platform, model, pushToken },
        create: { userId, deviceId, platform, model, pushToken },
      });
    } catch (error: unknown) {
      this.logger.warn(
        `设备上报失败（已忽略）userId=${userId} deviceId=${deviceId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * 续签：拿旧 token 换新的。
   *
   * 两道时间限制：
   *   1. 旧 token 过期不超过 7 天（宽限期）
   *   2. **会话总时长不超过 30 天**（绝对上限，`ses` 声明承载）
   *
   * 第 2 条是必须的 —— 只有第 1 条的话，每 ≤14 天刷一次即可永久维持。
   */
  async refresh(token: string): Promise<AuthResult> {
    let payload: UserJwtPayload;
    try {
      payload = await this.jwt.verifyAsync<UserJwtPayload>(token, {
        secret: this.keys.userSecret,
        ignoreExpiration: true,
      });
    } catch {
      throw new BizException(EC.UNAUTHORIZED);
    }

    if (payload.type !== 'user') throw new BizException(EC.UNAUTHORIZED);

    // ① 宽限期
    const expMs = secondsToMs(payload.exp, 'exp');
    if (expMs === null || Date.now() - expMs > REFRESH_GRACE_MS) {
      throw new BizException(EC.UNAUTHORIZED);
    }

    // ② 绝对上限。
    //    `ses` 是本项目签发的 token 自带的；`iat` 兼容 `ses` 上线**之前**
    //    已经发出去、还在有效期内的老 token。
    const sessionStartSec = secondsToMs(payload.ses, 'ses') !== null
      ? payload.ses
      : payload.iat;
    const sessionStartMs = secondsToMs(sessionStartSec, 'ses');
    if (sessionStartMs === null) {
      // 两者都没有、或不是合法的秒级时间戳 → 无法判定会话年龄。
      // **不能当成「刚登录」放行** —— 那正好给了一条绕过上限的构造路径。
      throw new BizException(EC.UNAUTHORIZED);
    }
    if (Date.now() - sessionStartMs > MAX_SESSION_MS) {
      throw new BizException(EC.UNAUTHORIZED, '登录已超过 30 天，请重新登录');
    }

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) throw new BizException(EC.UNAUTHORIZED);
    if (user.status === 'DISABLED') throw new BizException(EC.USER_DISABLED);

    // ⚠️ 必须把**解析出来的** `sessionStart` 带过去，不能只传 `payload.ses`。
    //    老 token 没有 `ses`，只传 `payload.ses` 会让 `buildAuthResult`
    //    走 `?? now` 把会话起点重置成当前时间 —— 于是每刷一次就重新计时，
    //    30 天上限对这些 token **完全失效**，恰恰是 `iat` 兜底想覆盖的那批。
    return this.buildAuthResult(user, sessionStartSec);
  }

  // ────────────────────────── 内部 ──────────────────────────

  /**
   * 密码强度校验。
   *
   * ⚠️ **不在 DTO 里做** —— 那会被 `ValidationPipe` 拦成通用的
   * `10001 请求参数不合法`，客户端拿不到「密码强度不足」的具体提示。
   * 契约要求 `20005`，见 `docs/c01-auth.md`。
   */
  private assertPasswordStrength(password: string): void {
    const problem = checkPassword(password);
    if (problem) {
      throw new BizException(EC.WEAK_PASSWORD, passwordProblemMessage(problem));
    }
  }

  /**
   * 注册要在一个事务里建两张表 —— 否则中途失败会留下
   * **没有钱包的孤儿用户**，后续下单直接崩。
   *
   * 邀请码碰撞时重开事务重试（`P2002` 会让当前事务作废，不能在同一事务里重插）。
   */
  private async createUserWithRetry(input: {
    username: string;
    passwordHash: string;
    nickname: string;
    invitedBy: number | null;
  }) {
    for (let attempt = 0; attempt < INVITE_CODE_RETRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const created = await tx.user.create({
            data: {
              username: input.username,
              passwordHash: input.passwordHash,
              nickname: input.nickname,
              inviteCode: generateInviteCode(),
              invitedBy: input.invitedBy,
            },
          });
          await tx.coinAccount.create({
            data: { userId: created.id, balance: 0 },
          });
          return created;
        });
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;

        // ⚠️ 用 uniqueConstraintOf 而不是直接读 meta.target ——
        //    Prisma 7 + driver adapter 的 meta 形状不同，见 utils 的说明
        // 用户名冲突不可重试 —— 必须转成业务错误，不能冒到全局过滤器
        if (isUniqueViolationOn(e, 'username')) {
          throw new BizException(EC.USERNAME_TAKEN);
        }
        // 邀请码碰撞：换一个再试
        if (!isUniqueViolationOn(e, 'invite_code')) throw e;
      }
    }
    throw new BizException(EC.INTERNAL_ERROR, '邀请码生成失败，请重试');
  }

  /** 解析邀请码 → 邀请人 id。无效时**拒绝注册**，不静默忽略 */
  private async resolveInviter(code?: string): Promise<number | null> {
    if (!code) return null;

    if (!isValidInviteCodeFormat(code)) {
      throw new BizException(EC.INVITE_CODE_INVALID);
    }

    const inviter = await this.prisma.user.findUnique({
      where: { inviteCode: code },
      select: { id: true },
    });
    if (!inviter) throw new BizException(EC.INVITE_CODE_INVALID);

    return inviter.id;
  }

  private async buildAuthResult(
    user: {
      id: number;
      username: string;
      nickname: string;
      avatar: string | null;
      vipExpireAt: Date | null;
      inviteCode: string | null;
    },
    /** 会话起点。续签时从旧 token 带过来；登录/注册时为新会话 */
    sessionStart?: number,
  ): Promise<AuthResult> {
    const ses = sessionStart ?? Math.floor(Date.now() / 1000);

    const token = await this.jwt.signAsync(
      { sub: user.id, type: 'user', ses } satisfies UserJwtPayload,
      { secret: this.keys.userSecret, expiresIn: this.keys.expiresIn },
    );

    return { token, user: toUserVo(user) };
  }
}

/** 转 VO。**绝不能把 passwordHash 带出去** */
export function toUserVo(user: {
  id: number;
  username: string;
  nickname: string;
  avatar: string | null;
  vipExpireAt: Date | null;
  inviteCode: string | null;
}): UserVo {
  return {
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    avatar: user.avatar,
    isVip: !!user.vipExpireAt && user.vipExpireAt > new Date(),
    vipExpireAt: user.vipExpireAt,
    inviteCode: user.inviteCode,
  };
}

function defaultNickname(): string {
  const n = Math.floor(1000 + Math.random() * 9000);
  return `用户${n}`;
}
