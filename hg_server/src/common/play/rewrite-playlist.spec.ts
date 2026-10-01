import { describe, expect, it, vi } from 'vitest';

import {
  PlaylistRewriteError,
  rewritePlaylist,
  type RewriteDeps,
} from './rewrite-playlist.js';

/**
 * `rewritePlaylist` 单测。
 *
 * ⚠️ **这里每一条「⚠️」用例都对应一个真实踩过的坑**（记录在 `c05-play.md` §5.3
 * 的「两处修正」与「一处加固」）—— 它们共同的特点是：**产物看起来有内容，
 * 但每一行都是废的**，或者**静默下发一个错的地址**。端到端要看到播放器黑屏
 * 才发现，而那时完全看不出是改写层的问题。
 *
 * 这个函数现在被 `b04-audit`（审核预览）与 `c05-play`（正常播放）共用，
 * 所以它错一次是两个模块一起错。
 */

const DIR = 'hls/12/88/1790000000000';
const EPISODE_ID = 88;

/** 默认依赖：签名可预测、密钥端点固定 */
function deps(
  over: Partial<RewriteDeps> = {},
): RewriteDeps & { signUrl: ReturnType<typeof vi.fn> } {
  const signUrl = vi.fn((key: string) => `https://cdn.example.com/${key}?sign=abc`);
  return {
    signUrl,
    keyUri: () => `https://api.example.com/audit/key/${EPISODE_ID}?token=t`,
    ...over,
  } as RewriteDeps & { signUrl: ReturnType<typeof vi.fn> };
}

/** 一份未加密的产物 */
function plainPlaylist(): string {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXTINF:6.000,',
    'seg_0000.ts',
    '#EXTINF:6.000,',
    'seg_0001.ts',
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');
}

/** 一份加密的产物（占位符是 s01-upload 契约里写死的形态） */
function encryptedPlaylist(): string {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-KEY:METHOD=AES-128,URI="{KEY_URI}",IV=0x00112233445566778899aabbccddeeff',
    '#EXTINF:6.000,',
    'seg_0000.ts',
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');
}

describe('rewritePlaylist（b04 与 c05 共用）', () => {
  describe('切片行', () => {
    it('相对路径 → 带签名的绝对地址', () => {
      const d = deps();
      const out = rewritePlaylist(plainPlaylist(), DIR, EPISODE_ID, d);

      expect(out).toContain('https://cdn.example.com/hls/12/88/1790000000000/seg_0000.ts?sign=abc');
      expect(out).toContain('https://cdn.example.com/hls/12/88/1790000000000/seg_0001.ts?sign=abc');
    });

    it('⚠️ **每一行都带自己的文件名**，不是同一个地址', () => {
      // 早期草稿写成 `signUrl('/')` —— 那会让**每一行都指向同一个地址**
      // （且该地址不存在）。产物"看起来有内容"，但每一行都是废的
      const d = deps();
      rewritePlaylist(plainPlaylist(), DIR, EPISODE_ID, d);

      const keys = d.signUrl.mock.calls.map((c) => c[0] as string);
      expect(keys).toEqual([
        `${DIR}/seg_0000.ts`,
        `${DIR}/seg_0001.ts`,
      ]);
      expect(new Set(keys).size, '两个切片必须是两个不同的 key').toBe(2);
    });

    it('⚠️ key 里**必须带目录**（漏了 dir 会指向桶根）', () => {
      const d = deps();
      rewritePlaylist(plainPlaylist(), DIR, EPISODE_ID, d);

      for (const [key] of d.signUrl.mock.calls) {
        expect(key as string).toMatch(/^hls\/12\/88\/\d+\/seg_\d+\.ts$/);
      }
    });
  });

  describe('标签与空行', () => {
    it('其他 `#` 标签原样保留（不打乱 m3u8 结构）', () => {
      const out = rewritePlaylist(plainPlaylist(), DIR, EPISODE_ID, deps());

      expect(out).toContain('#EXTM3U');
      expect(out).toContain('#EXT-X-VERSION:3');
      expect(out).toContain('#EXT-X-TARGETDURATION:6');
      expect(out).toContain('#EXT-X-PLAYLIST-TYPE:VOD');
      expect(out).toContain('#EXT-X-ENDLIST');
      expect(out).toContain('#EXTINF:6.000,');
    });

    it('空行原样保留', () => {
      const out = rewritePlaylist(plainPlaylist(), DIR, EPISODE_ID, deps());
      expect(out.endsWith('\n')).toBe(true);
    });

    it('行序不变（只在原地替换内容）', () => {
      const out = rewritePlaylist(plainPlaylist(), DIR, EPISODE_ID, deps());
      expect(out.split('\n').length).toBe(plainPlaylist().split('\n').length);
    });
  });

  describe('⚠️ 密钥行（加密产物）', () => {
    it('占位符被替换成 keyUri 给的地址', () => {
      const out = rewritePlaylist(encryptedPlaylist(), DIR, EPISODE_ID, deps());

      expect(out).toContain(
        `URI="https://api.example.com/audit/key/${EPISODE_ID}?token=t"`,
      );
      expect(out).not.toContain('{KEY_URI}');
    });

    it('⚠️ **密钥行不能被「其余标签原样保留」那一支接住**', () => {
      // 早期草稿的 bug：`if (!l || l.startsWith('#')) return line;` 写在密钥行
      // 处理**之前**，而 `#EXT-X-KEY` 也是 `#` 开头 —— 结果是
      // **占位符永远不会被替换**，播放器拿到字面量后立刻失败
      const out = rewritePlaylist(encryptedPlaylist(), DIR, EPISODE_ID, deps());
      expect(out).toContain('#EXT-X-KEY:');
      expect(out, '占位符必须已被替换').not.toContain('{KEY_URI}');
    });

    it('METHOD / IV 等其他属性原样保留', () => {
      const out = rewritePlaylist(encryptedPlaylist(), DIR, EPISODE_ID, deps());
      expect(out).toContain('METHOD=AES-128');
      expect(out).toContain('IV=0x00112233445566778899aabbccddeeff');
    });

    it('⚠️ **URI 不是占位符时抛错**（不是静默下发旧地址）', () => {
      // ⚠️ 这条是「加固」那一条。实测：把占位符换成写死的绝对地址后，
      //    下面那条 `{` 兜底检查**不抛异常**，旧地址被原样下发 ——
      //    表现为"取密钥失败"，排查时完全看不出是改写层的问题。
      //    所以要靠这里这条 `replaced === l` 断言抓。
      const hardcoded = encryptedPlaylist().replace(
        'URI="{KEY_URI}"',
        'URI="https://old-cdn.example.com/key"',
      );

      expect(() =>
        rewritePlaylist(hardcoded, DIR, EPISODE_ID, deps()),
      ).toThrow(PlaylistRewriteError);
    });

    it('⚠️ 产物含密钥行、但该集**没有密钥** → 抛错（数据不一致）', () => {
      // `keyUri` 返回 null 表示没加密，而产物里有 `#EXT-X-KEY` ——
      // 两者对不上，宁可炸也不要下发一个取不到密钥的列表
      expect(() =>
        rewritePlaylist(encryptedPlaylist(), DIR, EPISODE_ID, deps({ keyUri: () => null })),
      ).toThrow(PlaylistRewriteError);
    });

    it('未加密的产物配 `keyUri → null` → 正常（不误报）', () => {
      const out = rewritePlaylist(
        plainPlaylist(),
        DIR,
        EPISODE_ID,
        deps({ keyUri: () => null }),
      );
      expect(out).toContain('seg_0000.ts?sign=abc');
    });
  });

  describe('⚠️ 兜底：产物里仍有 `{`', () => {
    it('占位符原样残留 → 抛错', () => {
      // 构造一个"密钥行被替换了、但别处还有 `{`"的产物 ——
      // 真实场景是工具把占位符写进了别的地方
      const weird = plainPlaylist().replace('#EXTM3U', '#EXTM3U\n#EXT-X-FOO:{KEY_URI}');
      expect(() => rewritePlaylist(weird, DIR, EPISODE_ID, deps())).toThrow(
        PlaylistRewriteError,
      );
    });

    it('⚠️ 抛的是 `PlaylistRewriteError`，**不是**业务码', () => {
      // 纯函数不知道调用方是 b04 还是 c05，硬编码任何一个模块的错误码
      // 都会污染另一个的错误处理表。调用方 catch 后转成自己的码
      const weird = plainPlaylist() + '{';
      const err = (() => {
        try {
          rewritePlaylist(weird, DIR, EPISODE_ID, deps());
          return null;
        } catch (e) {
          return e;
        }
      })();

      expect(err).toBeInstanceOf(PlaylistRewriteError);
      expect(err, '不能带业务码字段').not.toHaveProperty('code');
    });
  });

  describe('与调用方的契约', () => {
    it('`keyUri` 只被调用一次（不在循环里重复算）', () => {
      // ⚠️ 循环里 `await` 会让 `.map()` 的回调变成 async，
      //    于是 `join` 出来是 "[object Promise]..." —— 一个很隐蔽的坏法。
      //    这条钉住「依赖在进循环之前就解析好了」
      const keyUri = vi.fn(() => 'https://api.example.com/key');
      rewritePlaylist(encryptedPlaylist(), DIR, EPISODE_ID, deps({ keyUri }));

      expect(keyUri).toHaveBeenCalledTimes(1);
      expect(keyUri).toHaveBeenCalledWith(EPISODE_ID);
    });

    it('未加密时 `signUrl` 仍然工作（两条依赖互不影响）', () => {
      const d = deps({ keyUri: () => null });
      const out = rewritePlaylist(plainPlaylist(), DIR, EPISODE_ID, d);
      expect(d.signUrl).toHaveBeenCalledTimes(2);
      expect(out).toContain('?sign=abc');
    });
  });

describe('⚠️ 切片名形态校验（纯函数不能假设上游替它把关）', () => {
  const deps = { signUrl: (k: string) => `https://cdn/${k}`, keyUri: () => null };
  const playlist = (name: string) =>
    ['#EXTM3U', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXTINF:6.000,', name, '#EXT-X-ENDLIST'].join('\n');

  it('纯文件名照常放行', () => {
    expect(rewritePlaylist(playlist('seg_0000.ts'), 'hls/1/2/v', 88, deps)).toContain(
      'https://cdn/hls/1/2/v/seg_0000.ts',
    );
  });

  it('❗含 `../` → 抛错（否则签名可能越过 dir）', () => {
    expect(() => rewritePlaylist(playlist('../../../etc/passwd'), 'hls/1/2/v', 88, deps)).toThrow(
      PlaylistRewriteError,
    );
  });

  it('❗含 `/` 或 `\\` 或 `:` → 抛错', () => {
    for (const bad of ['sub/seg.ts', 'a\\b.ts', 'http://evil/x.ts']) {
      expect(() => rewritePlaylist(playlist(bad), 'hls/1/2/v', 88, deps), bad).toThrow(
        PlaylistRewriteError,
      );
    }
  });
});
});
