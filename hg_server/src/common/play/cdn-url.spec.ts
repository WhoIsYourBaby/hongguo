import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { buildCdnSigner, signCdnUrl } from './cdn-url.js';

/**
 * CDN TypeD 签名单测。
 *
 * ⚠️ **这里钉住的是「公式的每一部分」**，因为算错任何一处的结果都一样：
 * **每个切片请求 403**，而 403 从客户端看起来与「文件不存在」没区别 ——
 * 排查时根本看不出是签名层的问题。
 *
 * 三条最容易写错：
 *
 * 1. **`t` 是「生成鉴权 URL 的时刻」，不是过期时刻**
 *    （官方定义：失效时间 = `t` + 控制台「有效时间」）
 * 2. `uri` 必须以 `/` 开头且**不含域名**
 * 3. 三部分是**直接拼接、无分隔符**，且**没有 `rand` / `uid`**
 *    （那是 TypeA 的参数，混进来就成了「既不是 TypeD 也不是 TypeA」的杂交版）
 *
 * ⚠️ 第 1 条的错误是**静默的**：`t` 写成未来时刻不会造成 403，
 * 只会让每个地址的实际可用窗口多出「控制台有效时间」那么多 ——
 * 签名公式的形状仍然自洽，所以**没有任何测试能发现它**。
 * 这条断言是唯一的守卫。
 */

const BASE = 'https://cdn.example.com';
const AUTH = 'test-auth-key';
const KEY = 'hls/12/88/1790000000000/seg_0000.ts';
/** 固定时刻，让签名可预测 */
const NOW = 1_700_000_000_000;

function md5(s: string): string {
  return createHash('md5').update(s).digest('hex');
}

describe('signCdnUrl（腾讯云 TypeD）', () => {
  it('形状：`{CDN_BASE}/{key}?sign=…&t=…`', () => {
    const url = signCdnUrl(BASE, AUTH, KEY, NOW);
    expect(url).toMatch(
      new RegExp(`^${BASE}/${KEY}\\?sign=[0-9a-f]{32}&t=\\d+$`),
    );
  });

  it('⚠️ **`uri` 以 `/` 开头、不含域名**', () => {
    const url = signCdnUrl(BASE, AUTH, KEY, NOW);
    const sign = md5(`${AUTH}/${KEY}${Math.floor(NOW / 1000)}`);
    expect(url).toContain(`sign=${sign}`);
  });

  it('⚠️⚠️ **`t` 是「生成时刻」，不是过期时刻**', () => {
    // ⚠️ 腾讯云官方定义：**失效时间 = `t` + 控制台配置的「有效时间」**。
    //    写成 `t = now + ttl` 不会造成 403（`t` 永远在未来，只会更晚失效），
    //    只会让实际可用窗口变成「控制台有效时间 + ttl」——
    //    若控制台配 7200、代码再加 7200，「2 小时后失效」实际是 4 小时。
    //    **签名形状仍然自洽，所以没有任何其他测试能发现它。**
    const url = signCdnUrl(BASE, AUTH, KEY, NOW);
    const expected = Math.floor(NOW / 1000);
    expect(url).toContain(`t=${expected}`);
    // 反例：写成未来时刻
    expect(url).not.toContain(`t=${expected + 7200}`);
  });

  it('⚠️ **三部分直接拼接，无分隔符、无 `rand`/`uid`**', () => {
    // `rand` 与 `uid` 是 TypeA 的参数。混进来会得到一个
    // 「既不是 TypeD 也不是 TypeA」的杂交版 → 每个请求 403
    const t = Math.floor(NOW / 1000);
    const url = signCdnUrl(BASE, AUTH, KEY, NOW);

    const withSeparators = md5(`${AUTH}:${'/' + KEY}:${t}`);
    const typeA = md5(`${AUTH}${'/' + KEY}${t}randuid`);
    expect(url).not.toContain(withSeparators);
    expect(url).not.toContain(typeA);
    expect(url, 'URL 里不该出现 rand / uid').not.toMatch(/[?&](rand|uid)=/);
  });

  it('key 不同 → 签名不同（防「所有切片同一个地址」）', () => {
    const a = signCdnUrl(BASE, AUTH, 'dir/seg_0000.ts', NOW);
    const b = signCdnUrl(BASE, AUTH, 'dir/seg_0001.ts', NOW);
    expect(a).not.toBe(b);
  });

  it('鉴权密钥不同 → 签名不同', () => {
    const a = signCdnUrl(BASE, 'key-a', KEY, NOW);
    const b = signCdnUrl(BASE, 'key-b', KEY, NOW);
    expect(a).not.toBe(b);
  });

  it('⚠️ **代码里没有 ttl 参数** —— 有效期只由 CDN 控制台决定', () => {
    // 加回 `ttlSeconds` 参数就会重新引入「有效期被叠加」的静默错误。
    // ⚠️ `fn.length` 数的是「**第一个带默认值的参数之前**」的个数 ——
    //    `signCdnUrl(cdnBase, authKey, key, nowMs = Date.now())` 得 3。
    //    所以 `ttlSeconds` 一旦插在 `nowMs` 前面，这里立刻变成 4
    expect(
      signCdnUrl.length,
      'signCdnUrl 的参数表变了（是不是又把 ttl 加回来了？）',
    ).toBe(3);
  });
});

describe('buildCdnSigner', () => {
  it('⚠️ **去掉 `CDN_BASE` 的尾斜杠**（否则双斜杠会让签名对不上）', () => {
    // 环境变量里写了 `https://cdn.example.com/` 的话，拼出来会是
    // `https://cdn.example.com//hls/...` —— 生产断言只查非空，查不出这个
    const trailing = buildCdnSigner(`${BASE}/`, AUTH, () => NOW);
    const plain = buildCdnSigner(BASE, AUTH, () => NOW);
    expect(trailing(KEY)).toBe(plain(KEY));
    expect(trailing(KEY)).not.toContain('//hls');
  });

  it('⚠️ **`CDN_BASE` 带路径时直接拒绝**（否则每个切片 403）', () => {
    // `CDN_BASE=https://cdn.example.com/static` 拼出 `.../static/hls/...`，
    // 而签名用的是 `/hls/...` —— 对不上，每个请求 403。
    // 生产断言只查「非空」，查不出这种形态
    expect(() => buildCdnSigner(`${BASE}/static`, AUTH, () => NOW)).toThrow(
      /不能带路径/,
    );
  });

  it('与 `signCdnUrl` 结果一致', () => {
    const sign = buildCdnSigner(BASE, AUTH, () => NOW);
    expect(sign(KEY)).toBe(signCdnUrl(BASE, AUTH, KEY, NOW));
  });

  it('每次调用重新取时刻（长驻进程里 `t` 会推进）', () => {
    let now = NOW;
    const sign = buildCdnSigner(BASE, AUTH, () => now);
    const first = sign(KEY);
    now += 3_600_000;
    expect(sign(KEY)).not.toBe(first);
  });
});
