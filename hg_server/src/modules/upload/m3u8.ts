import { BizException } from '../../common/exceptions/biz.exception.js';
import { EC } from '../../common/constants/error-code.js';

/**
 * HLS 播放列表解析与校验。**纯函数，不碰数据库也不碰网络**。
 *
 * 拆出来是因为这里的每一条规则都在 `s01-upload` §6.4 的校验清单里，
 * 而清单里那些最容易漏的（绝对路径、缺 ENDLIST、IV 归一化）
 * 恰恰都是"拿真实产物跑一遍才发现"的类型 —— 能单测就一定要能单测。
 */

export interface ParsedM3u8 {
  /** 切片文件名。**已校验为纯文件名**（不含 `/`），不是原样返回 */
  segmentNames: string[];
  /** 由 `#EXTINF` 累加得出 */
  durationMs: number;
  /** `#EXT-X-KEY` 行的 `URI` 属性值，**已去掉引号**。没有该行时为 null */
  keyUri: string | null;
  /** `#EXT-X-KEY` 行的 `IV` 属性值，**原样**（可能带 `0x` 前缀）。没有该行时为 null */
  keyIv: string | null;
  /** 是否存在 `#EXT-X-KEY` 行。**加密与否以它为准，不以请求体为准** */
  hasKeyLine: boolean;
}

/** HLS 的密钥占位符。`c05-play` 下发时替换它（见 `s01-upload` 3.4.2） */
export const KEY_URI_PLACEHOLDER = '{KEY_URI}';

/**
 * 解析并校验播放列表。
 *
 * 走到这里说明文件内容已经在手上了，所以校验 3、5、6、7、8 都在本函数内完成，
 * 失败直接抛对应的业务码。**校验 9–11 不在这里** —— 它们要么依赖请求体
 * （有没有提交密钥、提交的 ivHex 是什么），要么必须「先确认有 EXT-X-KEY 行」
 * 才有意义，放在 service 里判更清楚。
 */
export function parseM3u8(content: string): ParsedM3u8 {
  // ⚠️ **三种行尾都要切**：`\n` / `\r\n` / **裸 `\r`**。
  //    工具在 Windows 上跑过（`hls_tool` 是桌面程序）。只写 `\r?\n` 的话，
  //    一份**纯裸 CR** 的播放列表会被当成一整行 —— 它 trim 之后恰好长得像
  //    `#EXTM3U…#EXT-X-ENDLIST`，于是 `#EXTM3U` 首行断言通过、
  //    `segmentNames` 却是空的（见下方"空清单"那条），静默产出一个
  //    「时长为 0 或异常、切片为空」的产物。
  const lines = content.split(/\r\n|\r|\n/).map((l) => l.trim());

  const firstNonEmpty = lines.find((l) => l !== '');
  if (firstNonEmpty !== '#EXTM3U') {
    throw new BizException(EC.M3U8_INVALID);
  }

  const segmentNames: string[] = [];
  const absolutePaths: string[] = [];
  let durationMs = 0;
  let extinfCount = 0;
  let keyUri: string | null = null;
  let keyIv: string | null = null;
  let hasKeyLine = false;
  let hasVod = false;
  let hasEndList = false;

  for (const line of lines) {
    if (line === '') continue;

    if (line.startsWith('#EXTINF:')) {
      extinfCount++;
      const raw = line.slice('#EXTINF:'.length).split(',')[0] ?? '';
      const sec = Number.parseFloat(raw);
      // ⚠️ **任何一个 `#EXTINF` 解析不出来就整体拒收，不能跳过它继续累加。**
      //    跳过是"算错了但不吭声"：100 段里坏 1 段就少 6 秒，`durationMs`
      //    照常非零、校验 8 照常通过，落库的时长比真实值小且没有任何信号。
      //    （只判 `durationMs === 0` 只能拦住"全部坏掉"这一种。）
      if (!Number.isFinite(sec) || sec <= 0) {
        throw new BizException(
          EC.M3U8_NO_DURATION,
          `无法解析 #EXTINF 的时长："${line}"`,
        );
      }
      durationMs += Math.round(sec * 1000);
      continue;
    }

    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributeList(line.slice('#EXT-X-KEY:'.length));

      // ⚠️ `METHOD=NONE` 按 RFC 8216 是**取消加密**，不是"用了一个空密钥"。
      //    把它当成有密钥会让未加密的产物被判 `10416`（缺密钥材料），
      //    而真正的原因在客户端看来完全对不上。
      //
      // ⚠️ **缺 `METHOD` 属性时按"加密"处理（fail-closed）。** RFC 8216 里
      //    METHOD 是必填的，缺失属于畸形产物；此时要求密钥材料的方向是安全的
      //    （误报 `10416` 会让上传者去改产物），反过来的话加密集会被静默存成
      //    未加密（`hlsKey = null`），到播放时才发现。有测试钉住这个方向。
      const method = (attrs['METHOD'] ?? '').toUpperCase();
      if (method === 'NONE') continue;

      // ⚠️ **出现第二条有效密钥行 → 拒收。**
      //    本模块只存**一条**密钥（`drama_episode.hlsKey` 是单值列），
      //    而 `c05-play` 会对 m3u8 里**每一行** `EXT-X-KEY` 做替换 ——
      //    于是第二行及之后的切片会拿到第一把密钥 + 错的 IV，**静默乱码**。
      //    密钥轮换产物本期不支持，宁可在上传时拒掉。
      if (hasKeyLine) {
        throw new BizException(
          EC.M3U8_INVALID,
          '播放列表里出现了多条 EXT-X-KEY（密钥轮换产物本期不支持）',
        );
      }

      hasKeyLine = true;
      keyUri = attrs['URI'] ?? null;
      keyIv = attrs['IV'] ?? null;
      continue;
    }

    if (line === '#EXT-X-PLAYLIST-TYPE:VOD') {
      hasVod = true;
      continue;
    }

    if (line === '#EXT-X-ENDLIST') {
      hasEndList = true;
      continue;
    }

    if (line.startsWith('#')) continue;

    // 非 `#` 开头的非空行 = 切片 URI
    // ⚠️ **反斜杠也要拒** —— Windows 上传端的 `webkitRelativePath` 用的是
    //    `sub\seg1.ts`，它不含 `/`，只判 `/` 会把它当成合法切片名放过去
    if (line.includes('/') || line.includes('\\')) {
      absolutePaths.push(line);
      continue;
    }
    segmentNames.push(line);
  }

  // ⚠️ 先报绝对路径再报其它 —— 它的成因是「工具写错了」，
  //    而缺 ENDLIST 的成因可能是「上传的文件被截断」。两种处置方式不同，
  //    报错顺序会影响排查方向。
  if (absolutePaths.length > 0) {
    throw new BizException(EC.M3U8_SEGMENT_PATH_NOT_RELATIVE, undefined, {
      // 让客户端能直接看出是哪几行 —— 只报一行样例在切片多时不够用
      invalid: absolutePaths.slice(0, 20),
      total: absolutePaths.length,
    });
  }

  if (!hasVod) throw new BizException(EC.M3U8_NOT_VOD);
  if (!hasEndList) throw new BizException(EC.M3U8_NO_ENDLIST);

  // ⚠️ 两个条件都要判：只有 `#EXTINF` 但时长算出来是 0（如 `#EXTINF:0.000,`）
  //    同样是坏产物，而它会让 `durationMs = 0` 落库、播放器进度条全空
  if (extinfCount === 0 || durationMs === 0) {
    throw new BizException(EC.M3U8_NO_DURATION);
  }

  // ⚠️ **一个切片都不引用的播放列表是坏产物，必须拒。**
  //    不加这条的话，一份「只有 #EXTM3U / PLAYLIST-TYPE / 一条 EXTINF /
  //    ENDLIST、没有任何切片行」的 m3u8 能完整通过全部校验并置 READY，
  //    而 `segmentCount = 0` —— 播放器拿到空清单直接报错，
  //    服务端却认为一切正常。
  if (segmentNames.length === 0) {
    throw new BizException(
      EC.M3U8_INVALID,
      '播放列表没有引用任何切片',
    );
  }

  return { segmentNames, durationMs, keyUri, keyIv, hasKeyLine };
}

/**
 * 解析 `ATTR=VALUE,ATTR="VALUE"` 形式的属性列表。
 *
 * ⚠️ **不能简单 `split(',')`** —— 值里可以带逗号（绝对地址的 query 串常见，
 * 如 `...?sign=ab,cd`）。朴素切分会把一条属性切成两半，
 * `URI` 只拿到前半段，于是「URI 不是占位符」这条校验会对着一个被截断的
 * 字符串下结论。这里按引号状态切。
 */
function parseAttributeList(input: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;

  while (i < input.length) {
    // 跳过前导逗号与空白
    while (i < input.length && (input[i] === ',' || input[i] === ' ')) i++;
    if (i >= input.length) break;

    const eq = input.indexOf('=', i);
    if (eq === -1) break;
    const name = input.slice(i, eq).trim();
    i = eq + 1;

    let value: string;
    if (input[i] === '"') {
      const end = input.indexOf('"', i + 1);
      // 引号没闭合：把剩下的都当作值，交给上层判非法
      if (end === -1) {
        value = input.slice(i + 1);
        i = input.length;
      } else {
        value = input.slice(i + 1, end);
        i = end + 1;
      }
    } else {
      const next = input.indexOf(',', i);
      if (next === -1) {
        value = input.slice(i);
        i = input.length;
      } else {
        value = input.slice(i, next);
        i = next;
      }
    }

    if (name !== '') {
      // ⚠️ **同名属性出现第二次 → 直接拒**，不能让后写的覆盖前面的。
      //    否则 `URI="{KEY_URI}",URI="http://evil/x.key"` 里生效的是**后者**，
      //    而校验 10「URI 必须是占位符」只会看到最后一个值 ——
      //    把占位符放在前面、真地址放在后面就能过校验，
      //    再由 `c05-play` 原样下发那个真地址。RFC 8216 未定义重复属性语义，
      //    拒收是唯一不会猜错的选择。
      if (name in out) {
        throw new BizException(
          EC.M3U8_INVALID,
          `EXT-X-KEY 的属性 ${name} 出现了多次`,
        );
      }
      out[name] = value.trim();
    }
  }

  return out;
}

/**
 * 归一化 IV 后比较。
 *
 * ⚠️ **两边格式天然不同，天真实现会永远失败**：
 * m3u8 里是 `IV=0x<32 位小写 hex>`（`0x` 由 ffmpeg 自动加），
 * 而工具提交的 `ivHex` 是 **32 位裸 hex、无前缀**。
 * 直接 `'0xa485…' === 'a485…'` 恒为 false。
 *
 * 规则：剥 `0x` 前缀 + 转小写，然后**长度必须都是 32** ——
 * 只比相等不比长度的话，`IV=0x00` 与提交的 `00` 会被判为一致。
 */
export function normalizeIv(iv: string): string {
  const bare = iv.replace(/^0[xX]/, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(bare)) {
    throw new BizException(
      EC.KEY_IV_MISMATCH,
      `IV 格式非法：期望 32 位十六进制（可带 0x 前缀），实际 "${iv}"`,
    );
  }
  return bare;
}

/**
 * 解析并校验提交的 `keyBase64`（校验 13）。
 *
 * ⚠️ **不能省。** 3.4.5 只定义了「字段缺失」的两种情形（10416 / 10417），
 * 但「字段在、内容非法」是另一回事。不在这里拦的话，非法密钥会被原样写进
 * `drama_episode.hls_key`，直到**播放时**才在密钥端点炸出一个非业务码的 500。
 *
 * 用的是**标准 base64**（不是 base64url），且必须带 `=` padding ——
 * 与上传端从 `<videoId>.key` 读出字节后的编码约定一致
 * （`hg_admin/src/utils/hls-key.ts` 的 `keyBytesToBase64`）。
 * `Buffer.from(x, 'base64')` 对非法输入
 * **不抛错**（它会静默丢弃无法识别的字符），所以必须先做字符集与长度校验，
 * 否则 `"@@@@"` 会被安静地解成一个空 buffer。
 */
export function parseKeyBase64(keyBase64: string): Uint8Array<ArrayBuffer> {
  const normalized = keyBase64.trim();

  // 标准 base64 的字符集；base64url 的 `-` `_` 在这里是有意拒绝的 ——
  // 接受两种编码会让"同一个密钥有两种合法写法"进入数据库
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    throw new BizException(
      EC.KEY_MATERIAL_INVALID,
      '密钥材料非法：不是标准 base64（只接受 A-Za-z0-9+/ 与结尾的 =）',
    );
  }

  const buf = Buffer.from(normalized, 'base64');
  if (buf.length !== 16) {
    throw new BizException(
      EC.KEY_MATERIAL_INVALID,
      `密钥材料非法：解码后应为 16 字节，实际 ${buf.length} 字节`,
    );
  }

  // ⚠️ 必须**复制**进一个独立的 `ArrayBuffer`，不能直接 return `buf`：
  //   `Buffer.from` 的返回类型是 `Uint8Array<ArrayBufferLike>` ——
  //   Buffer 的底层池可能是 `SharedArrayBuffer`，而 Prisma 的 Bytes 列要求
  //   `Uint8Array<ArrayBuffer>`，类型上不兼容。
  //   复制同时也切断了与 Buffer 池的共享视图，落库的字节不会被后续复用的池改写。
  return new Uint8Array(buf);
}
