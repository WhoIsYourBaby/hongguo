import { buildCdnSigner } from './cdn-url.js';

/**
 * 切片地址的签名方式 —— **按配置自动选**。
 *
 * 桶是**私有读写**（`s01-upload` 明确写了「绝不能开公有读，否则切片被白嫖」），
 * 所以切片地址**必须带某种签名**才取得到。有两条路：
 *
 * | 配置 | 走哪条 | 适用 |
 * |---|---|---|
 * | 配了 `CDN_BASE` + `CDN_AUTH_KEY` | **CDN TypeD 签名** | 生产 —— 有边缘缓存、带宽便宜 |
 * | 没配 | **COS 预签名 URL** | 开发 / 演示 —— 不必为了跑通播放去配 CDN |
 *
 * ⚠️ **两条路必须共用同一个 `signUrl` 抽象**（`rewritePlaylist` 的依赖之一），
 * 否则就是「两个模块各写一份」的老问题换了个地方重演。
 *
 * ⚠️ **有效期归属不同，这点最容易搞混**：
 *
 * | | 谁决定有效期 |
 * |---|---|
 * | CDN | **控制台的「有效时间」** —— 代码里的 `t` 只是生成时刻，管不着 |
 * | COS 预签名 | **代码**（`expiresInSeconds`）—— 过期时刻算进签名里 |
 *
 * 所以 `expiresInSeconds` **只对 COS 那条路生效**，不要在 CDN 模式下
 * 误以为传了它就控制了有效期。
 */
export interface SliceSignerConfig {
  /** `CDN_BASE`；空/未设 = 走 COS 预签名 */
  cdnBase?: string;
  /** `CDN_AUTH_KEY`；与 `cdnBase` 任一为空都走 COS */
  cdnAuthKey?: string;
  /**
   * COS 预签名实现（通常是 `CosService.getSignedUrl`）。
   *
   * ⚠️ 以回调注入而不是直接依赖 `CosService` —— 本文件是 `common/play`
   * 下的纯逻辑，不该把 Nest 的 DI 和 COS SDK 拖进来（`c05-play` 也要用）。
   */
  cosPresign: (key: string) => string;
  env?: NodeJS.ProcessEnv;
}

export type SliceSigner = (key: string) => string;

/**
 * 造一个「桶内 key → 可访问的切片地址」的签名器。
 *
 * ⚠️ **判断依据是「两个变量都非空」**，且要 `trim()`：
 * `CDN_BASE="  "` 这种写法在 `!env[k]` 判空下能溜过去，
 * 然后拼出一个 `  /hls/...` 的地址。生产断言用的也是 trim 口径。
 */
export function buildSliceSigner(cfg: SliceSignerConfig): {
  signer: SliceSigner;
  mode: 'cdn' | 'cos';
} {
  const env = cfg.env ?? process.env;
  const base = (cfg.cdnBase ?? env.CDN_BASE ?? '').trim();
  const key = (cfg.cdnAuthKey ?? env.CDN_AUTH_KEY ?? '').trim();

  if (base !== '' && key !== '') {
    return { signer: buildCdnSigner(base, key), mode: 'cdn' };
  }
  return { signer: cfg.cosPresign, mode: 'cos' };
}
