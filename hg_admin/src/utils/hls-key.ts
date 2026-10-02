/**
 * 切片密钥材料的**本地读取**（上传切片走「路径 A」，见
 * `hg_server/docs/s01-upload.md` §3.4.5）。
 *
 * 密钥材料的唯一来源是**创作者本机**：16 字节裸密钥在切片目录里的
 * `<videoId>.key`，IV 在 `index.m3u8` 的 `#EXT-X-KEY` 行上。
 * 浏览器读不到任意路径，但这**两个文件都随「选择切片目录」到了手里** ——
 * 读出来放进 `complete` 的 `key` 对象即可，不需要让用户再单独选一份
 * 兄弟文件（`*.manifest.json`，已弃用：密钥改落切片目录后它是冗余载体）。
 *
 * ## ⚠️ 编码规范必须与 `hg_server` 逐条对齐（否则报码很吓人）
 *
 * - `keyBase64`：**标准 base64、带 `=` padding、解码后恰好 16 字节**，
 *   否则 `10421`（`upload.service.ts` 的 `parseKeyBase64`）。
 * - `ivHex`：**32 位小写裸 hex、无 `0x` 前缀**（与 m3u8 里的 IV 对账，
 *   服务端做归一化后比较；不一致报 `10419`）。
 * - 「加不加密」的判据两端必须一致（`10416` / `10417` 那条「⇔」）。
 *   服务端的规则见 `hg_server/src/modules/upload/m3u8.ts`：
 *   **大小写敏感的** `#EXT-X-KEY:` 行；`METHOD=NONE` 不算密钥行；
 *   缺 `METHOD` 按加密处理（fail-closed）。本文件逐条镜像它。
 */

/** AES-128 密钥长度。ffmpeg 侧长度不对时不报错、直接按分片序号派生 IV（静默乱码） */
export const KEY_BYTES = 16;

/**
 * 取 `#EXT-X-KEY` 行里的属性值（容 `引号` / 裸值两种写法，
 * 与 `hg_server` 的 `parseAttributeList` 同语义的简化版）。
 *
 * ⚠️ **属性名大小写敏感**（正则不带 `i`），与服务端的精确匹配
 * （`attrs['METHOD']` / `attrs['IV']`）对齐：`method=none` 这类小写写法
 * 两边都**取不到值**，于是都落到「缺 METHOD → 按加密」的 fail-closed 方向。
 * 放宽任何一侧都会让「加不加密」判反（`10416` / `10417` 的错配）。
 * 值的大小写**不**敏感：`METHOD` 的值比 `NONE` 时 toUpperCase、IV 归一化。
 */
function attrOf(line: string, name: string): string | null {
  const m = line.match(new RegExp(`\\b${name}=(?:"([^"]*)"|([^,]*))`));
  if (!m) return null;
  return (m[1] ?? m[2] ?? "").trim();
}

/**
 * 找**第一条有效密钥行**（去掉首尾空白后 `startsWith("#EXT-X-KEY:")`，
 * `METHOD=NONE` 跳过、缺 `METHOD` 视为有效）。
 *
 * ⚠️ 大小写敏感是**故意的** —— 服务端的 `line.startsWith('#EXT-X-KEY:')`
 * 就是大小写敏感的，这里放宽会让「客户端以为加密、服务端以为没加密」
 * 的错配重新出现。
 */
function findKeyLine(playlistText: string): string | null {
  for (const line of playlistText.split(/\r\n|\r|\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("#EXT-X-KEY:")) continue;
    if ((attrOf(trimmed, "METHOD") ?? "").toUpperCase() === "NONE") continue;
    return trimmed;
  }
  return null;
}

/**
 * 本地 m3u8 是不是**加密产物** —— 判据与服务端逐条对齐
 * （`METHOD=NONE` 不算；缺 `METHOD` 按加密处理，fail-closed）。
 */
export function isEncryptedPlaylist(playlistText: string): boolean {
  return findKeyLine(playlistText) !== null;
}

/**
 * 取密钥行的 `IV` 属性，归一化成 32 位小写裸 hex（无 `0x`）。
 * 没有密钥行 / 没有 IV / 格式非法 → `null`（调用方给可读报错，别静默）。
 */
export function parseIvHex(playlistText: string): string | null {
  const line = findKeyLine(playlistText);
  if (!line) return null;
  const raw = attrOf(line, "IV");
  if (!raw) return null;
  const bare = raw.replace(/^0[xX]/, "").toLowerCase();
  return /^[0-9a-f]{32}$/.test(bare) ? bare : null;
}

/** 16 字节裸密钥 → 标准 base64（带 `=` padding）。长度校验由调用方做 */
export function keyBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** `<videoId>.key` → `videoId`（仅作溯源，不参与寻址） */
export function videoIdOfKeyName(fileName: string): string {
  return fileName.replace(/\.key$/i, "");
}
