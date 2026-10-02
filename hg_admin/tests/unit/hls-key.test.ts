import { describe, expect, it } from "vitest";

import {
  KEY_BYTES,
  isEncryptedPlaylist,
  keyBytesToBase64,
  parseIvHex,
  videoIdOfKeyName
} from "@/utils/hls-key";

/**
 * 上传切片向导的密钥材料读取（「路径 A」：目录里的 `.key` + m3u8 里的 IV）。
 *
 * 这些函数是**与服务端的契约面**：编码错一点就是 `10419` / `10421`，
 * 判据偏一点就是 `10416` / `10417` 的错配。所以断言写成
 * 「与服务端 m3u8.ts / parseKeyBase64 同判据」的样子，别只测 happy path。
 */

const IV = "1a2b3c4d5e6f708192a3b4c5d6e7f809";
const KEY_LINE = `#EXT-X-KEY:METHOD=AES-128,URI="{KEY_URI}",IV=0x${IV}`;

describe("parseIvHex", () => {
  it("ffmpeg 风格（0x 前缀大写）→ 归一化成 32 位小写裸 hex", () => {
    const text = `#EXTM3U\n${KEY_LINE}\n#EXTINF:6.0,\nseg_0000.ts\n`;
    expect(parseIvHex(text)).toBe(IV);
  });

  it("容 0X / 带引号 / 裸 hex 三种写法", () => {
    expect(
      parseIvHex(`#EXT-X-KEY:METHOD=AES-128,IV=0X${IV.toUpperCase()}`)
    ).toBe(IV);
    expect(
      parseIvHex(`#EXT-X-KEY:METHOD=AES-128,IV="0x${IV.toUpperCase()}"`)
    ).toBe(IV);
    expect(parseIvHex(`#EXT-X-KEY:METHOD=AES-128,IV=${IV.toUpperCase()}`)).toBe(
      IV
    );
  });

  it("CRLF 行分隔同样能解析（Windows 侧产物的形态）", () => {
    const text = `#EXTM3U\r\n${KEY_LINE}\r\n#EXTINF:6.0,\r\nseg_0000.ts\r\n`;
    expect(parseIvHex(text)).toBe(IV);
  });

  it("没有 IV 属性 → null（调用方要给可读报错，不能静默）", () => {
    expect(parseIvHex(`#EXT-X-KEY:METHOD=AES-128,URI="{KEY_URI}"`)).toBeNull();
  });

  it("没有密钥行 → null", () => {
    expect(parseIvHex("#EXTM3U\n#EXTINF:6.0,\nseg_0000.ts\n")).toBeNull();
    expect(parseIvHex("")).toBeNull();
  });

  it("⚠️ 别的 tag 行上的 IV 不算 —— 只认 #EXT-X-KEY: 行", () => {
    expect(parseIvHex(`#EXT-X-FOO:IV=0x${IV}`)).toBeNull();
  });

  it("IV 长度不是 32 位 → null（与服务端 normalizeIv 同判据）", () => {
    expect(parseIvHex("#EXT-X-KEY:METHOD=AES-128,IV=0xabc")).toBeNull();
    expect(parseIvHex(`#EXT-X-KEY:METHOD=AES-128,IV=0x${IV}00`)).toBeNull();
  });

  it("⚠️ 密钥行**大小写敏感**（服务端 startsWith('#EXT-X-KEY:') 就是敏感的）", () => {
    expect(parseIvHex(`#ext-x-key:METHOD=AES-128,IV=0x${IV}`)).toBeNull();
  });

  it("⚠️ 属性名也**大小写敏感**：小写 `iv=` 取不到（服务端 attrs['IV'] 同样取不到 → 10419）", () => {
    expect(parseIvHex(`#EXT-X-KEY:METHOD=AES-128,iv=0x${IV}`)).toBeNull();
  });
});

describe("isEncryptedPlaylist —— 与服务端 m3u8.ts 逐条对齐", () => {
  it("有密钥行 → true", () => {
    expect(isEncryptedPlaylist(KEY_LINE)).toBe(true);
  });

  it("⚠️ METHOD=NONE 是「取消加密」，不算密钥行", () => {
    expect(
      isEncryptedPlaylist("#EXT-X-KEY:METHOD=NONE\n#EXTINF:6.0,\nseg.ts")
    ).toBe(false);
    // 连同后续的 NONE 行也不该把它当成加密
    expect(isEncryptedPlaylist(`#EXT-X-KEY:METHOD=NONE\n${KEY_LINE}`)).toBe(
      true
    );
  });

  it("⚠️ 缺 METHOD 按**加密**处理（fail-closed，与服务端同向）", () => {
    expect(isEncryptedPlaylist(`#EXT-X-KEY:URI="{KEY_URI}",IV=0x${IV}`)).toBe(
      true
    );
  });

  it("没有密钥行 → false", () => {
    expect(isEncryptedPlaylist("#EXTM3U\n#EXTINF:6.0,\nseg.ts")).toBe(false);
  });

  it("⚠️ 小写 #ext-x-key 不算（两边同为大小写敏感，宁可不一致地放过）", () => {
    expect(isEncryptedPlaylist(`#ext-x-key:METHOD=AES-128,IV=0x${IV}`)).toBe(
      false
    );
  });

  it("⚠️ 属性名大小写敏感：小写 `method=none` 取不到 → 按**加密**处理（与服务端同向）", () => {
    // 服务端 `attrs['METHOD']` 取不到 → '' ≠ 'NONE' → 计为密钥行（fail-closed）；
    // 放宽成大小写不敏感会让这里判成「未加密」，整集传完才吃 10416
    expect(isEncryptedPlaylist(`#EXT-X-KEY:method=none,URI="{KEY_URI}"`)).toBe(
      true
    );
  });
});

describe("keyBytesToBase64", () => {
  it("固定向量：0x00..0x0f → 带 padding 的标准 base64", () => {
    const bytes = Uint8Array.from({ length: 16 }, (_, i) => i);
    expect(keyBytesToBase64(bytes)).toBe("AAECAwQFBgcICQoLDA0ODw==");
  });

  it("全 0x00 / 全 0xff（padding 边界）", () => {
    expect(keyBytesToBase64(new Uint8Array(16))).toBe(
      "AAAAAAAAAAAAAAAAAAAAAA=="
    );
    expect(keyBytesToBase64(new Uint8Array(16).fill(0xff))).toBe(
      "/////////////////////w=="
    );
  });

  it("0x00..0xff 全值往返（不丢字节、不加字符）", () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    const decoded = atob(keyBytesToBase64(bytes));
    expect(decoded.length).toBe(256);
    expect([...decoded].map(c => c.charCodeAt(0))).toEqual([...bytes]);
  });

  it("KEY_BYTES 是 16（AES-128）", () => {
    expect(KEY_BYTES).toBe(16);
  });
});

describe("videoIdOfKeyName", () => {
  it("剥掉 .key（大小写都认）", () => {
    expect(videoIdOfKeyName("3f2a9c1e-0000.key")).toBe("3f2a9c1e-0000");
    expect(videoIdOfKeyName("ABC.KEY")).toBe("ABC");
  });

  it("没有后缀时不误伤", () => {
    expect(videoIdOfKeyName("plain")).toBe("plain");
    expect(videoIdOfKeyName("a.key.key")).toBe("a.key");
  });
});
