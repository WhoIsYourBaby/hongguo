import { describe, expect, it } from 'vitest';

import { BizException } from '../../common/exceptions/biz.exception.js';
import { EC } from '../../common/constants/error-code.js';
import {
  KEY_URI_PLACEHOLDER,
  normalizeIv,
  parseKeyBase64,
  parseM3u8,
} from './m3u8.js';

/** 校验通过时应当拿到的业务码；抛别的错就是测试写错了 */
function codeOf(fn: () => unknown): number | 'no-throw' {
  try {
    fn();
    return 'no-throw';
  } catch (e) {
    if (e instanceof BizException) return e.code;
    throw e;
  }
}

/** 一份最小的合法产物。各用例只改自己关心的那一行 */
function playlist(overrides: Partial<Record<string, string>> = {}): string {
  const lines = [
    overrides['head'] ?? '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:6',
    overrides['type'] ?? '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-MEDIA-SEQUENCE:0',
    overrides['key'] ?? null,
    '#EXTINF:6.000,',
    overrides['seg0'] ?? 'seg_0000.ts',
    '#EXTINF:6.000,',
    overrides['seg1'] ?? 'seg_0001.ts',
    overrides['end'] ?? '#EXT-X-ENDLIST',
  ];
  return lines.filter((l) => l !== null).join('\n') + '\n';
}

const KEY_LINE =
  `#EXT-X-KEY:METHOD=AES-128,URI="${KEY_URI_PLACEHOLDER}",IV=0xa485cc88cd0517dfd7181cb9ac6de2a5`;

describe('parseM3u8', () => {
  describe('正常产物', () => {
    it('解析切片名与时长', () => {
      const r = parseM3u8(playlist());
      expect(r.segmentNames).toEqual(['seg_0000.ts', 'seg_0001.ts']);
      expect(r.durationMs).toBe(12_000);
      expect(r.hasKeyLine).toBe(false);
    });

    it('未加密产物：keyUri / keyIv 都是 null', () => {
      const r = parseM3u8(playlist());
      expect(r.keyUri).toBeNull();
      expect(r.keyIv).toBeNull();
    });

    it('加密产物：取出 URI 与 IV（URI 已去引号）', () => {
      const r = parseM3u8(playlist({ key: KEY_LINE }));
      expect(r.hasKeyLine).toBe(true);
      // 去引号是必须的 —— 比对时用的是字面量 `{KEY_URI}`，带引号会永远不等
      expect(r.keyUri).toBe(KEY_URI_PLACEHOLDER);
      expect(r.keyIv).toBe('0xa485cc88cd0517dfd7181cb9ac6de2a5');
    });

    it('CRLF 换行也能解析（工具在 Windows 上跑）', () => {
      const r = parseM3u8(playlist().replace(/\n/g, '\r\n'));
      // 不处理 `\r` 的话 `#EXT-X-ENDLIST` 的全等判断会失败，
      // 而 `seg_0000.ts\r` 也不等于 COS 里的文件名 —— 两个都是静默错
      expect(r.segmentNames).toEqual(['seg_0000.ts', 'seg_0001.ts']);
    });

    it('EXTINF 带小数与标题也能累加', () => {
      const text = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXTINF:8.333,first segment',
        'seg_0000.ts',
        '#EXTINF:1.667,',
        'seg_0001.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      expect(parseM3u8(text).durationMs).toBe(10_000);
    });
  });

  describe('校验 3：不是 HLS 播放列表', () => {
    it('首行不是 #EXTM3U → 10407', () => {
      expect(codeOf(() => parseM3u8('hello world\n'))).toBe(EC.M3U8_INVALID);
    });

    it('BOM 开头的播放列表**能**正常解析（`trim()` 会剥掉 U+FEFF）', () => {
      // ⚠️ 这条断言的是一次**实测**行为，不是设计意图 ——
      //    写代码时我误以为 BOM 会被首行断言拦下，实测发现
      //    `String.trim()` 把 U+FEFF 当空白剥掉了，于是 BOM 产物照常通过。
      //    容忍它对上传侧更有利（Windows 工具容易写出带 BOM 的文件），
      //    所以保持现状，但把它钉成断言 —— 否则将来谁把 `trim()` 换成
      //    `trimStart()` 之外的别的写法，行为会静默改变。
      const withBom = '﻿' + playlist();
      expect(codeOf(() => parseM3u8(withBom))).toBe('no-throw');
      expect(parseM3u8(withBom).segmentNames).toEqual([
        'seg_0000.ts',
        'seg_0001.ts',
      ]);
    });
  });

  describe('校验 5：切片路径必须是纯文件名', () => {
    it('相对路径 out/seg_0000.ts → 10410', () => {
      const code = codeOf(() => parseM3u8(playlist({ seg0: 'out/seg_0000.ts' })));
      expect(code).toBe(EC.M3U8_SEGMENT_PATH_NOT_RELATIVE);
    });

    it('绝对路径 /Users/x/seg_0000.ts → 10410', () => {
      const code = codeOf(() =>
        parseM3u8(playlist({ seg0: '/Users/x/seg_0000.ts' })),
      );
      expect(code).toBe(EC.M3U8_SEGMENT_PATH_NOT_RELATIVE);
    });

    it('http 绝对地址 → 10410', () => {
      const code = codeOf(() =>
        parseM3u8(playlist({ seg1: 'https://cdn.example.com/a/seg_0001.ts' })),
      );
      expect(code).toBe(EC.M3U8_SEGMENT_PATH_NOT_RELATIVE);
    });

    it('报错时带 data.invalid，让客户端看得见是哪几行', () => {
      try {
        parseM3u8(playlist({ seg0: 'out/a.ts', seg1: 'out/b.ts' }));
        expect.unreachable('应当抛错');
      } catch (e) {
        expect((e as BizException).data).toEqual({
          invalid: ['out/a.ts', 'out/b.ts'],
          total: 2,
        });
      }
    });

    it('绝对路径优先于其它错误被报出（处置方向不同）', () => {
      // 同时缺 ENDLIST 与写了绝对路径 → 报 10410 而不是 10412
      const code = codeOf(() =>
        parseM3u8(playlist({ seg0: 'out/a.ts', end: '' })),
      );
      expect(code).toBe(EC.M3U8_SEGMENT_PATH_NOT_RELATIVE);
    });
  });

  describe('校验 6/7/8：结构完整性', () => {
    it('缺 #EXT-X-PLAYLIST-TYPE:VOD → 10411', () => {
      expect(codeOf(() => parseM3u8(playlist({ type: '' })))).toBe(
        EC.M3U8_NOT_VOD,
      );
    });

    it('PLAYLIST-TYPE 不是 VOD（如 EVENT）→ 10411', () => {
      expect(
        codeOf(() => parseM3u8(playlist({ type: '#EXT-X-PLAYLIST-TYPE:EVENT' }))),
      ).toBe(EC.M3U8_NOT_VOD);
    });

    it('缺 #EXT-X-ENDLIST → 10412', () => {
      expect(codeOf(() => parseM3u8(playlist({ end: '' })))).toBe(
        EC.M3U8_NO_ENDLIST,
      );
    });

    it('一个 #EXTINF 都没有 → 10413', () => {
      const text = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        'seg_0000.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      expect(codeOf(() => parseM3u8(text))).toBe(EC.M3U8_NO_DURATION);
    });

    it('⚠️ 有一条 #EXTINF 解析不出来 → 整体 10413，**不跳过它继续累加**', () => {
      // 跳过是"算错了但不吭声"：100 段里坏 1 段，durationMs 照常非零、
      // 这条校验照常通过，落库时长比真实值小且没有任何信号
      const text = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXTINF:6.000,',
        'seg_0000.ts',
        '#EXTINF:abc,',
        'seg_0001.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      expect(codeOf(() => parseM3u8(text))).toBe(EC.M3U8_NO_DURATION);
    });

    it('⚠️ 负时长 → 10413（`sec > 0` 这道守卫的变异杀手）', () => {
      // 把 `sec > 0` 改成 `sec >= 0` 时这条会红 —— 否则那道守卫删了都没人知道
      const text = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXTINF:-6.000,',
        'seg_0000.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      expect(codeOf(() => parseM3u8(text))).toBe(EC.M3U8_NO_DURATION);
    });

    it('#EXTINF 没有时长（只有冒号）→ 10413', () => {
      const text = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXTINF:',
        'seg_0000.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      expect(codeOf(() => parseM3u8(text))).toBe(EC.M3U8_NO_DURATION);
    });

    it('有 #EXTINF 但时长是 0 → 10413（`0` 会让进度条全空）', () => {
      const text = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXTINF:0.000,',
        'seg_0000.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      expect(codeOf(() => parseM3u8(text))).toBe(EC.M3U8_NO_DURATION);
    });
  });

  describe('⚠️ 空清单（L2）：一个切片都不引用', () => {
    it('有 VOD 有 ENDLIST 有 EXTINF 但没有切片行 → 10407', () => {
      // 完整通过 14 项校验并置 READY，而 segmentCount = 0 ——
      // 播放器拿到空清单直接报错，服务端却认为一切正常
      const text = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXTINF:6.000,',
        '#EXT-X-ENDLIST',
      ].join('\n');
      expect(codeOf(() => parseM3u8(text))).toBe(EC.M3U8_INVALID);
    });
  });

  describe('⚠️ 反斜杠路径（L3）', () => {
    it('`sub\\seg_0000.ts`（Windows 的 webkitRelativePath）→ 10410', () => {
      // 它不含 `/`，只判 `/` 会把它当成合法切片名放过去
      expect(
        codeOf(() => parseM3u8(playlist({ seg0: 'sub\\seg_0000.ts' }))),
      ).toBe(EC.M3U8_SEGMENT_PATH_NOT_RELATIVE);
    });
  });

  describe('⚠️ 裸 CR 行尾', () => {
    it('只含 \\r 的播放列表要按行切开（不能当成一整行）', () => {
      // split(/\r?\n/) 切不开裸 CR：整份文件变成一行，trim 之后恰好
      // 看起来像 "#EXTM3U…#EXT-X-ENDLIST"，首行断言通过、切片却是空的
      const r = parseM3u8(playlist().replace(/\n/g, '\r'));
      expect(r.segmentNames).toEqual(['seg_0000.ts', 'seg_0001.ts']);
      expect(r.durationMs).toBe(12_000);
    });
  });

  describe('EXT-X-KEY 属性解析', () => {
    it('值里的逗号不会被当成属性分隔符', () => {
      // 朴素 split(',') 会把 URI 截成前半段，于是「URI 不是占位符」这条
      // 校验会对着一个被截断的字符串下结论 —— 报出的原因就是错的
      const r = parseM3u8(
        playlist({
          key: '#EXT-X-KEY:METHOD=AES-128,URI="https://a.example.com/k?x=1,2",IV=0x00',
        }),
      );
      expect(r.keyUri).toBe('https://a.example.com/k?x=1,2');
    });

    it('无引号的 URI 也能取到', () => {
      const r = parseM3u8(playlist({ key: '#EXT-X-KEY:METHOD=AES-128,URI=abc' }));
      expect(r.keyUri).toBe('abc');
    });

    it('引号未闭合时不崩：把剩下的都当值，交给上层的占位符校验去拒', () => {
      // 用变量写，避免 `{` `}` 在字符串里被看错成配对的
      const unclosed = '#EXT-X-KEY:METHOD=AES-128,URI="oops-no-closing-quote';
      const r = parseM3u8(playlist({ key: unclosed }));
      expect(r.keyUri).toBe('oops-no-closing-quote');
    });

    it('⚠️ 同名属性出现两次 → 10407（L1：不能让后写的覆盖前面的）', () => {
      // `URI="{KEY_URI}",URI="http://evil/x.key"` 里生效的是**后者**，
      // 而校验 10 只看最后一个值 —— 把占位符放前面、真地址放后面就能过，
      // 再由 c05-play 原样下发那个真地址
      expect(
        codeOf(() =>
          parseM3u8(
            playlist({
              key: `#EXT-X-KEY:METHOD=AES-128,URI="${KEY_URI_PLACEHOLDER}",URI="http://evil/x.key",IV=0x${'a'.repeat(32)}`,
            }),
          ),
        ),
      ).toBe(EC.M3U8_INVALID);
    });

    it('⚠️ METHOD=NONE 视为**未加密**（RFC 8216：它是取消加密）', () => {
      const r = parseM3u8(
        playlist({
          key: `#EXT-X-KEY:METHOD=NONE,URI="${KEY_URI_PLACEHOLDER}"`,
        }),
      );
      // 当成"有密钥"的话，未加密的产物会被判 10416（缺密钥材料），
      // 而真正的原因在客户端看来完全对不上
      expect(r.hasKeyLine).toBe(false);
      expect(r.keyUri).toBeNull();
    });

    it('METHOD 小写 none 也认（大小写不敏感）', () => {
      const r = parseM3u8(playlist({ key: '#EXT-X-KEY:METHOD=none' }));
      expect(r.hasKeyLine).toBe(false);
    });

    it('⚠️ 缺 METHOD 属性 → 按**加密**处理（fail-closed）', () => {
      // ⚠️ 这条是 fail-closed 方向的变异杀手：把 `attrs['METHOD'] ?? ''`
      //    改成 `?? 'NONE'` 后本条会红。
      //    RFC 8216 里 METHOD 是必填的，缺失是畸形产物；此时要求密钥材料
      //    是安全的（上传者会去改产物）。反过来的话加密集会被静默存成
      //    未加密（hlsKey=null），到播放时才发现。
      const r = parseM3u8(
        playlist({ key: `#EXT-X-KEY:URI="${KEY_URI_PLACEHOLDER}",IV=0x${'a'.repeat(32)}` }),
      );
      expect(r.hasKeyLine).toBe(true);
      expect(r.keyUri).toBe(KEY_URI_PLACEHOLDER);
    });

    it('⚠️ 多条有效密钥行 → 10407（密钥轮换产物本期不支持）', () => {
      // 本模块只存一条密钥（hlsKey 是单值列），而 c05-play 会对**每一行**
      // EXT-X-KEY 做替换 —— 第二行及之后的切片会拿到第一把密钥 + 错的 IV，
      // 表现为**静默乱码**。宁可在上传时拒掉。
      expect(
        codeOf(() =>
          parseM3u8(
            playlist({
              key: `${KEY_LINE}\n#EXT-X-KEY:METHOD=AES-128,URI="${KEY_URI_PLACEHOLDER}",IV=0x${'b'.repeat(32)}`,
            }),
          ),
        ),
      ).toBe(EC.M3U8_INVALID);
    });

    it('⚠️ `METHOD=NONE` + 一条真密钥行 → **不算**多条（NONE 被跳过）', () => {
      const r = parseM3u8(
        playlist({
          key: `#EXT-X-KEY:METHOD=NONE\n${KEY_LINE}`,
        }),
      );
      expect(r.hasKeyLine).toBe(true);
      expect(r.keyUri).toBe(KEY_URI_PLACEHOLDER);
    });

    it('两条 METHOD=NONE → 仍未加密（都不算有效密钥行）', () => {
      const r = parseM3u8(
        playlist({ key: '#EXT-X-KEY:METHOD=NONE\n#EXT-X-KEY:METHOD=NONE' }),
      );
      expect(r.hasKeyLine).toBe(false);
    });
  });
});

describe('normalizeIv', () => {
  it('剥掉 0x 前缀并转小写', () => {
    expect(normalizeIv('0xA485CC88CD0517DFD7181CB9AC6DE2A5')).toBe(
      'a485cc88cd0517dfd7181cb9ac6de2a5',
    );
  });

  it('裸 hex 原样（工具侧 ivHex 就长这样）', () => {
    expect(normalizeIv('a485cc88cd0517dfd7181cb9ac6de2a5')).toBe(
      'a485cc88cd0517dfd7181cb9ac6de2a5',
    );
  });

  it('⚠️ 两边格式不同但语义相同 → 归一化后必须相等', () => {
    // 这正是"天真实现拿 '0xa485…' == 'a485…' 比会永远失败"的那个场景
    expect(normalizeIv('0xa485cc88cd0517dfd7181cb9ac6de2a5')).toBe(
      normalizeIv('a485cc88cd0517dfd7181cb9ac6de2a5'),
    );
  });

  it('⚠️ 长度不足却前缀相同 → 必须拒绝（只比相等不比长度会放过它）', () => {
    expect(codeOf(() => normalizeIv('0x00'))).toBe(EC.KEY_IV_MISMATCH);
    expect(codeOf(() => normalizeIv('00'))).toBe(EC.KEY_IV_MISMATCH);
  });

  it('长度超了也拒绝', () => {
    expect(codeOf(() => normalizeIv('a'.repeat(34)))).toBe(EC.KEY_IV_MISMATCH);
  });

  it('非十六进制字符 → 拒绝', () => {
    expect(codeOf(() => normalizeIv('z'.repeat(32)))).toBe(EC.KEY_IV_MISMATCH);
  });
});

describe('parseKeyBase64（校验 13）', () => {
  it('16 字节的标准 base64 通过', () => {
    const buf = parseKeyBase64('q0XO7Z2mJ4YQ0m8V0nq1aQ==');
    expect(buf.length).toBe(16);
    expect(Buffer.from(buf).toString('base64')).toBe('q0XO7Z2mJ4YQ0m8V0nq1aQ==');
  });

  it('解码后不是 16 字节 → 10421，且**文案里带实际长度**', () => {
    // 用 Buffer 现算，别手写 base64 —— 手写时极易把字节数数错，
    // 那样测的就不是"长度校验"而是"我算得对不对"
    const eightBytes = Buffer.from('12345678').toString('base64');
    expect(Buffer.from(eightBytes, 'base64').length).toBe(8);

    try {
      parseKeyBase64(eightBytes);
      expect.unreachable('应当抛错');
    } catch (e) {
      expect((e as BizException).code).toBe(EC.KEY_MATERIAL_INVALID);
      expect((e as BizException).message).toContain('16');
      expect((e as BizException).message).toContain('8');
    }
  });

  it('⚠️ 非法字符必须**显式**拒绝，不能依赖 Buffer.from 报错', () => {
    // Buffer.from('@@@@', 'base64') 不抛错，它静默丢掉无法识别的字符，
    // 于是会得到一个空 buffer。只判长度的话这里恰好能拦住，
    // 但 `'!!!!!!!!!!!!!!!!!!!!'`（24 个字符 → 18 字节）之类就未必了
    expect(codeOf(() => parseKeyBase64('@@@@'))).toBe(EC.KEY_MATERIAL_INVALID);
  });

  it('⚠️ 换行符被拒 —— 这是**字符集检查**的变异杀手', () => {
    // ⚠️ 单独用 '@@@@' 测不出字符集检查有没有生效：
    //    Buffer.from('@@@@','base64') 静默丢掉非法字符后恰好是 0 字节，
    //    被**长度**检查兜住了 —— 删掉字符集检查，'@@@@' 那条依然绿。
    //    这里构造一个"非法字符被丢掉后**恰好**剩 16 字节"的输入：
    //    22 个合法 base64 字符 + `=` + 换行 + `=`，解码器忽略换行后
    //    正好得到 16 字节。没有字符集检查的话它会**通过**。
    const withNewline = 'q0XO7Z2mJ4YQ0m8V0nq1aQ=\n=';
    expect(Buffer.from(withNewline, 'base64').length).toBe(16); // 前提成立
    expect(codeOf(() => parseKeyBase64(withNewline))).toBe(
      EC.KEY_MATERIAL_INVALID,
    );
  });

  it('⚠️ 空格同样被拒（同上的另一个变异杀手）', () => {
    const withSpace = 'q0XO7Z2mJ4YQ0m8V0nq1a Q==';
    expect(Buffer.from(withSpace, 'base64').length).toBe(16);
    expect(codeOf(() => parseKeyBase64(withSpace))).toBe(
      EC.KEY_MATERIAL_INVALID,
    );
  });

  it('base64url 的 - 与 _ 被拒（同一个密钥不该有两种合法写法）', () => {
    expect(codeOf(() => parseKeyBase64('q0XO7Z2mJ4YQ0m8V0nq1aQ__'))).toBe(
      EC.KEY_MATERIAL_INVALID,
    );
  });

  it('空串被拒', () => {
    expect(codeOf(() => parseKeyBase64(''))).toBe(EC.KEY_MATERIAL_INVALID);
  });

  it('返回的是独立的 ArrayBuffer 视图（不共享 Buffer 池）', () => {
    const a = parseKeyBase64('q0XO7Z2mJ4YQ0m8V0nq1aQ==');
    const b = parseKeyBase64('q0XO7Z2mJ4YQ0m8V0nq1aQ==');
    expect(a.buffer).not.toBe(b.buffer);
    expect(a.buffer).toBeInstanceOf(ArrayBuffer);
  });
});
