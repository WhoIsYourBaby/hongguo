/**
 * 限流阈值。**可通过环境变量覆盖** ——
 *
 * - e2e 测试需要放宽（否则注册接口 5 次/小时会让测试无法重复运行）
 * - staging / 压测也常需要临时调整，改配置比改代码重新发布快
 *
 * ⚠️ 这些值在**模块加载时**读取一次，所以必须在进程启动前设好环境变量。
 */
function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isNaN(n) ? fallback : n;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export interface ThrottleRule {
  limit: number;
  ttl: number;
}

export const THROTTLE = {
  /** 注册：同 IP 每小时 5 次。**账号密码注册没有验证码，是刷号重灾区** */
  REGISTER: {
    limit: envInt('THROTTLE_REGISTER_LIMIT', 5),
    ttl: HOUR,
  },

  /** C 端登录：同 IP 每分钟 10 次，防撞库 */
  LOGIN: {
    limit: envInt('THROTTLE_LOGIN_LIMIT', 10),
    ttl: MINUTE,
  },

  /**
   * 续签：同 IP 每分钟 20 次。
   *
   * ⚠️ 必须限流。该接口是 `@Public()` 且**接受已过期 7 天内的 token**，
   *    不限流等于给了一条「永不掉线」的免费无限续期通道 ——
   *    泄漏的 token 可以被无限接力，`ses` 声明的 30 天绝对上限也形同虚设。
   *    阈值比登录宽松（客户端可能并发刷新），但必须有界。
   */
  REFRESH: {
    limit: envInt('THROTTLE_REFRESH_LIMIT', 20),
    ttl: MINUTE,
  },

  /** B 端登录：同样防撞库。**不做账号锁定** —— 那会被用来锁死正常账号 */
  ADMIN_LOGIN: {
    limit: envInt('THROTTLE_ADMIN_LOGIN_LIMIT', 10),
    ttl: MINUTE,
  },

  /** 搜索：最容易被遍历的接口。主要防客户端 bug 打满数据库，不是防攻击 */
  SEARCH: {
    limit: envInt('THROTTLE_SEARCH_LIMIT', 30),
    ttl: MINUTE,
  },

  /**
   * 意见反馈：**IP 级**兜底，防「多账号轮着刷」。
   *
   * ⚠️ 与业务级的 `20205`（同用户 60 秒冷静期）**是两个层次**，别互相替代：
   * 业务级管单账号频率（能给出「请稍后再试」的友好文案），
   * 这一条管跨账号刷（只能给通用的 `20006`/429）。
   */
  FEEDBACK: {
    limit: envInt('THROTTLE_FEEDBACK_LIMIT', 10),
    ttl: MINUTE,
  },

  /**
   * 官网 Android 下载：每次请求都会打 fir 换短期直链，防刷。
   * 同 IP 每分钟 30 次足够真人扫码 / 连点。
   */
  ANDROID_DOWNLOAD: {
    limit: envInt('THROTTLE_ANDROID_DOWNLOAD_LIMIT', 30),
    ttl: MINUTE,
  },
} satisfies Record<string, ThrottleRule>;
