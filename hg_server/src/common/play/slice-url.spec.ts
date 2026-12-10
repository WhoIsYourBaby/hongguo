import { describe, expect, it, vi } from 'vitest';

import { buildSliceSigner } from './slice-url.js';

/**
 * 「切片地址怎么签名」的**按配置自动选**。
 *
 * ⚠️ 这里守的是一件容易搞错的事：**`expiresInSeconds` 只对 COS 那条路生效**。
 *
 * | 走哪条 | 谁决定有效期 |
 * |---|---|
 * | CDN | **控制台的「有效时间」** —— 代码里的 `t` 只是生成时刻 |
 * | COS 预签名 | **代码**（`Expires` 算进签名里） |
 *
 * 配了 CDN 还以为传个 ttl 就控制了有效期，是这套设计里最容易犯的错。
 */

const ENV_NONE: NodeJS.ProcessEnv = {};
const ENV_CDN: NodeJS.ProcessEnv = {
  CDN_BASE: 'https://cdn.example.com',
  CDN_AUTH_KEY: 'cdn-key',
};

/** 一个可断言的 COS 预签名桩 */
function cosStub() {
  return vi.fn((key: string) => `https://bucket.cos.ap-shanghai.myqcloud.com/${key}?q-signature=abc`);
}

describe('buildSliceSigner', () => {
  it('⚠️ **配了 CDN 两项 → 走 CDN**', () => {
    const { signer, mode } = buildSliceSigner({
      cosPresign: cosStub(),
      env: ENV_CDN,
    });

    expect(mode).toBe('cdn');
    expect(signer('hls/1/2/seg_0000.ts')).toMatch(
      /^https:\/\/cdn\.example\.com\/hls\/1\/2\/seg_0000\.ts\?sign=[0-9a-f]{32}&t=\d+$/,
    );
  });

  it('⚠️ **没配 → 走 COS 预签名**（开发/演示不必为了跑通播放去配 CDN）', () => {
    const cos = cosStub();
    const { signer, mode } = buildSliceSigner({ cosPresign: cos, env: ENV_NONE });

    expect(mode).toBe('cos');
    signer('hls/1/2/seg_0000.ts');
    expect(cos).toHaveBeenCalledWith('hls/1/2/seg_0000.ts');
  });

  it('⚠️ **只配了一个也走 COS**（签名需要两个都在）', () => {
    for (const env of [
      { CDN_BASE: 'https://cdn.example.com' },
      { CDN_AUTH_KEY: 'cdn-key' },
    ]) {
      const { mode } = buildSliceSigner({ cosPresign: cosStub(), env });
      expect(mode, JSON.stringify(env)).toBe('cos');
    }
  });

  it('⚠️ **空白字符串不算「配了」**（要 `trim`）', () => {
    // `CDN_BASE="  "` 在 `!env[k]` 判空下能溜过去，然后拼出 `  /hls/...`
    const { mode } = buildSliceSigner({
      cosPresign: cosStub(),
      env: { CDN_BASE: '   ', CDN_AUTH_KEY: '  ' },
    });
    expect(mode).toBe('cos');
  });

  it('⚠️ **显式传参优先于 `process.env`**（便于测试与将来 c05 复用）', () => {
    const { mode } = buildSliceSigner({
      cdnBase: 'https://cdn.example.com',
      cdnAuthKey: 'k',
      cosPresign: cosStub(),
      env: ENV_NONE,
    });
    expect(mode).toBe('cdn');
  });

  it('⚠️ **COS 那条路的签名是同步的**（`rewritePlaylist` 的 `signUrl` 不能是 async）', () => {
    // `.map()` 的回调一旦变成 async，`join` 出来就是 "[object Promise]..."
    // —— 产物"看起来有内容"，但每一行都是废的
    const { signer } = buildSliceSigner({ cosPresign: cosStub(), env: ENV_NONE });
    const out = signer('k');
    expect(typeof out).toBe('string');
    expect(out).not.toContain('[object');
  });

  it('CDN 模式下**不会去调 COS**（两条路互斥）', () => {
    const cos = cosStub();
    const { signer } = buildSliceSigner({ cosPresign: cos, env: ENV_CDN });
    signer('k');
    expect(cos).not.toHaveBeenCalled();
  });
});
