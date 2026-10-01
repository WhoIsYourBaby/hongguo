import { createHash } from 'node:crypto';

/**
 * 腾讯云 CDN **TypeD** 鉴权签名。
 *
 * 官方公式是 `md5(pkey + uri + timestamp)`，**URL 只带 `sign` 和 `t` 两个参数**。
 *
 * ⚠️ **`rand` 与 `uid` 是 TypeA 的参数，TypeD 没有。**
 * 早期草稿写的是 `md5(SECRET + uri + t + rand + uid)` 并拼上 `?rand=&uid=` ——
 * 那是一个既不是 TypeD 也不是 TypeA 的杂交版，照抄会导致**每个切片请求 403**。
 *
 * ⚠️ **`t` 是过期时刻，不是当前时刻**（`floor(now/1000) + ttl`）——
 * 写成当前时间的话链接**一签发就已过期**，播放器立刻 403。
 *
 * ⚠️ **用 `node:crypto` 的 `createHash`**，不要引入 `md5` / `crypto-js` 之类的包。
 */

/** 默认有效期 2 小时（与 CDN 控制台的配置保持一致） */
export const DEFAULT_CDN_TTL_SECONDS = 7200;

function md5(s: string): string {
  return createHash('md5').update(s).digest('hex');
}

/**
 * 把一个桶内 key 签成可公开访问的 CDN 地址。
 *
 * @param cdnBase    CDN 域名（`CDN_BASE`），**不带尾斜杠**
 * @param authKey    CDN 鉴权密钥（`CDN_AUTH_KEY`）
 * @param key        桶内相对路径，如 `hls/12/88/1790.../seg_0000.ts`
 * @param ttlSeconds 有效期；传 0 表示「不设过期」是不可能的 —— 见下
 * @param nowMs      当前时刻（毫秒），**注入是为了可测**
 *
 * ```ts
 * signCdnUrl('https://cdn.example.com', 'k', 'a/b.ts', 7200, 1_700_000_000_000)
 * // → https://cdn.example.com/a/b.ts?sign=<md5>&t=1700007200
 * ```
 */
export function signCdnUrl(
  cdnBase: string,
  authKey: string,
  key: string,
  ttlSeconds: number = DEFAULT_CDN_TTL_SECONDS,
  nowMs: number = Date.now(),
): string {
  // ⚠️ **TypeD 的 `uri` 必须以 `/` 开头**（不含域名）。
  //    少了这个斜杠，签名与 CDN 侧算出来的对不上 → 403
  const uri = `/${key}`;
  const t = Math.floor(nowMs / 1000) + ttlSeconds;

  // ⚠️ **三部分直接拼接、无分隔符**（不是 `a:b:c`，也不是 query 串）
  const sign = md5(`${authKey}${uri}${t}`);

  return `${cdnBase}${uri}?sign=${sign}&t=${t}`;
}

/**
 * 从环境变量造一个「key → CDN 地址」的签名器，供 `rewritePlaylist` 的
 * `signUrl` 依赖使用。
 *
 * ⚠️ **`cdnBase` 要去掉尾斜杠**：环境变量里写了 `https://cdn.example.com/`
 * 的话，拼出来会是 `https://cdn.example.com//hls/...` —— 双斜杠会让
 * 签名与实际请求的 uri 不一致。生产断言只查「非空」，查不出这个。
 */
export function buildCdnSigner(
  cdnBase: string,
  authKey: string,
  nowMs: () => number = Date.now,
): (key: string) => string {
  const base = cdnBase.replace(/\/+$/, '');
  return (key: string) => signCdnUrl(base, authKey, key, DEFAULT_CDN_TTL_SECONDS, nowMs());
}
