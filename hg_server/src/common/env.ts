/**
 * 运行环境判定。**全项目唯一的 `NODE_ENV` 读取点。**
 *
 * ⚠️ 为什么要收口：
 *
 * 早期实现用 `process.env.NODE_ENV === 'production'` 作为唯一门控 ——
 * 那么 **NODE_ENV 漏设、留空、或拼成 `prod`/`staging` 时，
 * 所有生产断言全部跳过**，服务会带着「开发兜底密钥」正常启动。
 * 兜底密钥是硬编码在仓库里的公开值，任何人都能用它自签一个超管 token。
 * 这条路径是实测复现过的。
 *
 * 现在的规则：**必须显式设置**，取值必须来自白名单，否则拒绝启动。
 */

export const APP_ENVS = ['development', 'test', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

function isValidEnv(v: string): v is AppEnv {
  return (APP_ENVS as readonly string[]).includes(v);
}

/**
 * 读取并校验运行环境。
 *
 * - 未设置或为空 → **抛错**（不接受隐式默认值，那正是漏洞的来源）
 * - 取值不在白名单 → 抛错并列出合法值
 */
export function readAppEnv(env: NodeJS.ProcessEnv = process.env): AppEnv {
  const raw = env['NODE_ENV'];

  if (raw === undefined || raw.trim() === '') {
    throw new Error(
      `必须显式设置 NODE_ENV（允许：${APP_ENVS.join(' | ')}）。\n` +
        '静默使用默认值会让生产环境的全部安全断言失效 —— 这是刻意的设计。',
    );
  }

  if (!isValidEnv(raw)) {
    throw new Error(
      `NODE_ENV 取值非法：'${raw}'。允许：${APP_ENVS.join(' | ')}。\n` +
        '常见事故是把 production 拼成 prod、或误用 staging 而没配齐密钥。',
    );
  }

  return raw;
}

/** 是否生产环境。**只用于「要不要启用生产断言」，不用于「要不要用兜底值」** */
export function isProduction(env: AppEnv): boolean {
  return env === 'production';
}

/** 是否是允许使用开发兜底值的环境。**只有 development** */
export function allowsDevFallback(env: AppEnv): boolean {
  return env === 'development';
}
