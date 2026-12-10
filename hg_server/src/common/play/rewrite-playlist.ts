/**
 * HLS 播放列表改写 —— **`b04-audit` 与 `c05-play` 共用的纯函数**。
 *
 * ## 为什么在 `common/` 而不是 `c05-play` 里
 *
 * 早期设计是「`c05-play` 导出 public 的 `rewritePlaylist`，`b04-audit` 注入调用」。
 * 那解不开，因为**施工顺序是 b04 在 c05 之前**（`00-OVERVIEW.md`）——
 * 「反向依赖 + 逆序施工」，两者不可能同时成立。
 *
 * 下沉到这里、且把依赖全部参数化之后：两个模块各传各的 `signUrl` / `keyUri`，
 * **同一个函数、各传各的依赖**。b04 的 `keyUri` 指向自己的
 * `/api/admin/audit/key/:id`（它**不能**复用 c05 的密钥端点 —— 那边要求
 * 集 `APPROVED + ONLINE`，而待审集必然不满足），c05 指向 `KEY_ENDPOINT`。
 *
 * ⚠️ **不要在依赖里读模块常量**（CDN 配置、`KEY_ENDPOINT` …）——
 * 那样两个模块又绑死了，等于把「谁导出谁」的问题换个地方重演。
 *
 * ## 它解决的是什么问题
 *
 * `videoUrl` 存的是**私有桶的相对路径**，且 m3u8 里的切片行是**相对路径、
 * 不带签名**。即便拼上 CDN 域名，播放器去取 `seg_0000.ts` 也是 403。
 * 所以服务端把整个 m3u8 读出来、逐行改写成带签名的绝对地址再下发。
 * **服务端只代理几 KB 的播放列表，完全不碰视频流。**
 */

/**
 * 改写失败。
 *
 * ⚠️ **纯函数不抛业务码** —— 它不知道调用方是 b04 还是 c05，
 * 硬编码任何一个模块的错误码都会污染另一个的错误处理表
 * （`error-code.ts` 反复申明「每个模块独占 100 个码值」）。
 * 调用方 `catch` 之后转成自己的码。
 */
export class PlaylistRewriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaylistRewriteError';
  }
}

export interface RewriteDeps {
  /**
   * 桶内 key → 可公开访问的地址（CDN 签名）。
   *
   * ⚠️ 调用方必须自己把 `dir` 拼上（见下面切片行分支的说明）。
   */
  signUrl: (key: string) => string;

  /**
   * 该集的密钥端点地址；**返回 `null` 表示这一集没加密**
   * （产物里不该有 `#EXT-X-KEY` 行）。
   *
   * ⚠️ 两个模块**必须各传各的端点**，不能让 c05 的密钥端点接受
   * b04 的 preview token —— 那等于在 c05 的合规闸门上开一个口子。
   */
  keyUri: (episodeId: number) => string | null;
}

/** `s01-upload` 的加密产物写的字面量占位符（见 `s01-upload` 6.12） */
const KEY_URI_PLACEHOLDER = 'URI="{KEY_URI}"';

/**
 * 把一段原始 m3u8 改写成「切片带签名、密钥指向端点」的版本。
 *
 * @param raw          `index.m3u8` 的原始内容
 * @param dir          切片所在目录（如 `hls/12/88/1790000000000`），
 *                     取自 `path.dirname(episode.videoUrl)`
 * @param episodeId    仅用于错误信息；端点地址由 `deps.keyUri` 决定
 * @param deps        两个外部依赖，见 `RewriteDeps`
 */
export function rewritePlaylist(
  raw: string,
  dir: string,
  episodeId: number,
  deps: RewriteDeps,
): string {
  // ⚠️ **token / 端点地址必须在循环外算好。**
  //
  //    下面的改写用同步的 `.map()`。把 `await` 塞进回调会让回调变成 async，
  //    于是 `map` 返回的是 `Promise<string>[]` 而不是 `string[]`，
  //    `join` 出来是 "[object Promise]..." —— 一个很隐蔽的坏法
  //    （产物看起来"有内容"，但每一行都是废的）。
  const uri = deps.keyUri(episodeId);

  const out = raw
    .split('\n')
    .map((line) => {
      const l = line.trim();

      // ── 密钥行必须**最先**处理 ──
      //
      // ⚠️ 它不能被下面「其余标签原样保留」那一支接住：`#EXT-X-KEY` 也是
      //    `#` 开头。早期草稿就是那样，结果是**占位符永远不会被替换**，
      //    播放器拿到字面量 `{KEY_URI}` 后立刻失败。
      if (l.startsWith('#EXT-X-KEY')) {
        if (uri === null) {
          // 没加密却出现了密钥行 —— 产物与 `hlsKey` 对不上，
          // 属于数据不一致，宁可炸出来也不要下发一个取不到密钥的列表
          throw new PlaylistRewriteError(
            `产物含密钥行但该集没有密钥: episode=${episodeId}`,
          );
        }

        const replaced = l.replace(KEY_URI_PLACEHOLDER, `URI="${uri}"`);

        // ⚠️ **必须断言「替换确实发生了」。**
        //
        //    若工具写的是绝对地址（占位符没写上，例如用了旧版工具），
        //    `replace` 是一次 no-op，产物里也就**没有 `{`**，
        //    下面那条兜底检查会**静默通过**，那个旧地址被原样下发给播放器
        //    —— 表现为「取密钥失败」，排查时完全看不出是改写层的问题。
        //    （实测过：把占位符换成 `https://old-cdn.example.com/...`
        //      后，`{` 检查不抛异常。）
        if (replaced === l) {
          throw new PlaylistRewriteError(
            `密钥行未改写（URI 不是占位符）: episode=${episodeId}`,
          );
        }
        return replaced;
      }

      // 其余标签与空行原样保留
      if (l === '' || l.startsWith('#')) return line;

      // ── 切片行 → 带签名的 CDN 绝对 URL ──
      //
      // ⚠️ **切片名必须自己校验形态。** 这一行来自**客户端上传的 m3u8**，
      //    而它会被拼进签名 URL —— 不校验的话，一个含 `../` 的切片名
      //    可能让签名越过 `dir` 指向别人的目录。
      //
      //    `parseM3u8` 已经拒了 `/` 与 `\`（见 `m3u8.ts`），但那是**另一条**
      //    路径上的守卫；这里是个**纯函数、可被单独调用**，不能假设上游永远
      //    记得替它把关。零成本，加上。
      //
      //    ⚠️ 拒绝而不是清洗：清洗会静默改变客户端提交的内容，
      //    而这里根本没有「合法的需要清洗的名称」——工具产出的一律是
      //    `seg_%04d.ts` 这种纯文件名。
      if (l.includes('..') || l.includes('/') || l.includes('\\') || l.includes(':')) {
        throw new PlaylistRewriteError(
          `切片名形态非法（不得含路径分隔符或冒号）: episode=${episodeId} name=${l}`,
        );
      }

      // ⚠️ **必须带上 `dir`。** 早期草稿写成 `signUrl('/')`，那会让
      //    **每一行都指向同一个地址**（且该地址不存在）——
      //    产物"看起来有内容"，但每一行都是废的。
      return deps.signUrl(`${dir}/${l}`);
    })
    .join('\n');

  // 兜底：漏替换会表现为「播放器拿到 `{KEY_URI}` 后立刻失败」。
  // 与其让用户报障，不如在服务端就炸出来。
  //
  // ⚠️ 这条是**兜底、不是充分条件**：它只能抓住「占位符原样残留」，
  //    抓不住「密钥行是绝对地址所以根本没被替换」（那种产物里没有 `{`）。
  //    后者的守卫在上面密钥行分支的 `replaced === l` 断言。**两者互补，缺一不可。**
  if (out.includes('{')) {
    throw new PlaylistRewriteError(
      `播放列表改写不完整（仍有未替换的占位符）: episode=${episodeId}`,
    );
  }

  return out;
}
