import { Injectable, Logger } from '@nestjs/common';
import type { JwtSignOptions } from '@nestjs/jwt';

import { allowsDevFallback, readAppEnv, type AppEnv } from '../env.js';

/** 开发环境的兜底密钥。**只在 `NODE_ENV=development` 下允许使用** */
const DEV_FALLBACK = 'dev-only-insecure-secret';

/** `ms` 库的时长字符串（`'7d'` / `'12h'`）。`@nestjs/jwt` 的 `expiresIn` 要这个类型 */
type ExpiresIn = JwtSignOptions['expiresIn'];

/**
 * 集中管理各用途的 JWT 密钥。**启动时校验，缺密钥就拒绝启动**。
 *
 * ⚠️ 兜底密钥只在 `NODE_ENV === 'development'` 时可用。
 *    `test` / `staging` / `production` 都必须显式配置 ——
 *    否则漏设 NODE_ENV 的部署会带着公开密钥上线，任何人都能伪造超管 token。
 */
@Injectable()
export class JwtKeyService {
  private readonly logger = new Logger(JwtKeyService.name);
  private readonly appEnv: AppEnv;

  /** C 端令牌密钥 */
  readonly userSecret: string;
  /** B 端令牌密钥。**必须与 userSecret 不同** */
  readonly adminSecret: string;
  /** 播放列表 token 密钥（`c05-play`）。与上面两个都不同 */
  readonly playlistSecret: string;
  /** 令牌有效期，如 `7d` */
  readonly expiresIn: ExpiresIn;

  constructor() {
    this.appEnv = readAppEnv();
    const allowFallback = allowsDevFallback(this.appEnv);

    this.userSecret = this.read('JWT_SECRET_C', allowFallback);
    this.adminSecret = this.read('JWT_SECRET_B', allowFallback);
    this.playlistSecret = this.read('PLAYLIST_SECRET', allowFallback);

    // 环境变量是 string，而 expiresIn 要的是 `ms` 的模板字面量类型 —— 这里断言一次
    this.expiresIn = (process.env['JWT_EXPIRES_IN'] ??
      '7d') as unknown as ExpiresIn;

    this.assertDistinct(!allowFallback);
  }

  private read(name: string, allowFallback: boolean): string {
    const v = process.env[name];
    if (v && v.length > 0) return v;

    if (!allowFallback) {
      throw new Error(
        `缺少环境变量 ${name}（当前 NODE_ENV=${this.appEnv}）。\n` +
          '只有 development 允许使用开发兜底密钥；其余环境必须显式配置。',
      );
    }

    this.logger.warn(`环境变量 ${name} 未配置，使用开发兜底密钥`);
    return `${DEV_FALLBACK}-${name}`;
  }

  /**
   * 三个密钥必须互不相同 ——
   * 否则 C 端令牌能打后台接口、播放列表 token 能当登录凭证用。
   */
  private assertDistinct(strict: boolean): void {
    const entries = [
      ['JWT_SECRET_C', this.userSecret],
      ['JWT_SECRET_B', this.adminSecret],
      ['PLAYLIST_SECRET', this.playlistSecret],
    ] as const;

    const seen = new Map<string, string>();
    for (const [name, value] of entries) {
      const dup = seen.get(value);
      if (!dup) {
        seen.set(value, name);
        continue;
      }

      const msg = `${name} 与 ${dup} 的取值相同，必须配置为不同的密钥`;
      if (strict) throw new Error(msg);
      this.logger.warn(msg);
    }
  }
}
