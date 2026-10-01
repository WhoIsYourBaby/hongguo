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
 * ⚠️ **用 `node:crypto` 的 `createHash`**，不要引入 `md5` / `crypto-js` 之类的包。
 *
 * ⚠️ **有效期不在这里控制** —— 见 `signCdnUrl` 里 `t` 的说明：
 * 它由 CDN 控制台的「有效时间」决定，代码里没有 ttl 参数。
 */

function md5(s: string): string {
  return createHash('md5').update(s).digest('hex');
}

/**
 * 把一个桶内 key 签成可公开访问的 CDN 地址。
 *
 * @param cdnBase CDN 域名（`CDN_BASE`），**不带尾斜杠、不带路径**
 * @param authKey CDN 鉴权密钥（`CDN_AUTH_KEY`）
 * @param key     桶内相对路径，如 `hls/12/88/1790.../seg_0000.ts`
 * @param nowMs   当前时刻（毫秒），**注入是为了可测**
 *
 * ```ts
 * signCdnUrl('https://cdn.example.com', 'k', 'a/b.ts', 1_700_000_000_000)
 * // → https://cdn.example.com/a/b.ts?sign=<md5>&t=1700000000
 * ```
 */
export function signCdnUrl(
  cdnBase: string,
  authKey: string,
  key: string,
  nowMs: number = Date.now(),
): string {
  // ⚠️ **TypeD 的 `uri` 必须以 `/` 开头**（不含域名）。
  //    少了这个斜杠，签名与 CDN 侧算出来的对不上 → 403
  const uri = `/${key}`;

  // ⚠️⚠️ **`t` 是「生成鉴权 URL 的时刻」，不是过期时刻。**
  //
  //    腾讯云官方定义：**失效时间 = `t` + 控制台配置的「有效时间」**，
  //    节点侧的判定是 `t + 有效时间 < 现在` → 403。
  //
  //    写成 `t = now + ttl` 是一个**静默的错误**：它不会造成 403
  //    （`t` 永远在未来，只会更晚失效），只会让每个地址的实际可用窗口
  //    变成「控制台有效时间 + ttl」—— 若控制台配 7200、代码再加 7200，
  //    承诺的「2 小时后失效」实际是 **4 小时**。而没有任何测试能发现它：
  //    签名公式的形状是对的，自洽。
  //
  //    ⚠️ **有效期由运维在 CDN 控制台的「鉴权配置 → 有效时间」里设定，
  //    代码管不着** —— 这是腾讯云的设计，不要在代码里再叠一层。
  //    控制台填 0 表示「时间戳到达即刻过期」，那时 `t` 才等价于过期时刻。
  const t = Math.floor(nowMs / 1000);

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
  // ⚠️ **只去掉尾斜杠是不够的** —— `CDN_BASE=https://cdn.example.com/static`
  //    拼出来是 `.../static/hls/...`，而签名用的是 `/hls/...` → **每个切片 403**。
  //    生产断言只查「非空」（`bootstrap.ts`），查不出这种形态。
  //    这里再做一道：CDN 域名**不该带路径**，带了就直接拒绝。
  const base = cdnBase.replace(/\/+$/, '');
  if (base !== '' && new URL(base).pathname !== '/') {
    throw new Error(
      `CDN_BASE 不能带路径（实际为 "${cdnBase}"）—— 签名用的 uri 是从桶根算的，` +
        '带路径会让每个切片请求 403。请把它改成纯域名，如 https://cdn.example.com',
    );
  }
  return (key: string) => signCdnUrl(base, authKey, key, nowMs());
}
