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
 * 三条最容易写错（都在 `c05-play.md` 有记录）：
 *
 * 1. `t` 是**过期时刻**（`now + ttl`），不是当前时刻 ——
 *    写成当前时间的话链接**一签发就已过期**
 * 2. `uri` 必须以 `/` 开头且**不含域名**
 * 3. 三部分是**直接拼接、无分隔符**，且**没有 `rand` / `uid`**
 *    （那是 TypeA 的参数，混进来就成了「既不是 TypeD 也不是 TypeA」的杂交版）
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
    const url = signCdnUrl(BASE, AUTH, KEY, 7200, NOW);
    expect(url).toMatch(
      new RegExp(`^${BASE}/${KEY}\\?sign=[0-9a-f]{32}&t=\\d+$`),
    );
  });

  it('⚠️ **`uri` 以 `/` 开头、不含域名**', () => {
    const url = signCdnUrl(BASE, AUTH, KEY, 7200, NOW);
    const sign = md5(`${AUTH}/${KEY}${Math.floor(NOW / 1000) + 7200}`);
    expect(url).toContain(`sign=${sign}`);
  });

  it('⚠️ **`t` 是过期时刻（now + ttl），不是当前时刻**', () => {
    // 写成当前时间的话链接**一签发就已过期**
    const url = signCdnUrl(BASE, AUTH, KEY, 7200, NOW);
    const expected = Math.floor(NOW / 1000) + 7200;
    expect(url).toContain(`t=${expected}`);
    expect(url).not.toContain(`t=${Math.floor(NOW / 1000)}&`);
  });

  it('⚠️ **三部分直接拼接，无分隔符、无 `rand`/`uid`**', () => {
    // `rand` 与 `uid` 是 TypeA 的参数。混进来会得到一个
    // 「既不是 TypeD 也不是 TypeA」的杂交版 → 每个请求 403
    const t = Math.floor(NOW / 1000) + 7200;
    const url = signCdnUrl(BASE, AUTH, KEY, 7200, NOW);

    const withSeparators = md5(`${AUTH}:${'/' + KEY}:${t}`);
    const typeA = md5(`${AUTH}${'/' + KEY}${t}randuid`);
    expect(url).not.toContain(withSeparators);
    expect(url).not.toContain(typeA);
    expect(url, 'URL 里不该出现 rand / uid').not.toMatch(/[?&](rand|uid)=/);
  });

  it('key 不同 → 签名不同（防「所有切片同一个地址」）', () => {
    const a = signCdnUrl(BASE, AUTH, 'dir/seg_0000.ts', 7200, NOW);
    const b = signCdnUrl(BASE, AUTH, 'dir/seg_0001.ts', 7200, NOW);
    expect(a).not.toBe(b);
  });

  it('鉴权密钥不同 → 签名不同', () => {
    const a = signCdnUrl(BASE, 'key-a', KEY, 7200, NOW);
    const b = signCdnUrl(BASE, 'key-b', KEY, 7200, NOW);
    expect(a).not.toBe(b);
  });

  it('默认有效期 2 小时', () => {
    const url = signCdnUrl(BASE, AUTH, KEY, undefined, NOW);
    expect(url).toContain(`t=${Math.floor(NOW / 1000) + 7200}`);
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

  it('与 `signCdnUrl` 结果一致', () => {
    const sign = buildCdnSigner(BASE, AUTH, () => NOW);
    expect(sign(KEY)).toBe(signCdnUrl(BASE, AUTH, KEY, 7200, NOW));
  });

  it('每次调用重新取时刻（长驻进程里 `t` 会推进）', () => {
    let now = NOW;
    const sign = buildCdnSigner(BASE, AUTH, () => now);
    const first = sign(KEY);
    now += 3_600_000;
    expect(sign(KEY)).not.toBe(first);
  });
});
