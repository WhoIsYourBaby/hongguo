/**
 * STS policy 的**纯函数**构造 —— 全项目唯一拼 policy 的地方。
 *
 * ⚠️ **为什么单独成文件**：policy 是一段字符串化的策略，拼错了既不编译报错、
 * 也不在签发时失败：`resource` 少一个 `*`、`uid/{appId}` 位置写错，结果都是
 * **客户端拿到凭证后每个请求都 403**，而服务端看起来一切正常。这类错误只能靠
 * 「把入参抓下来比对」的单测发现，所以构造逻辑必须能被**不启动 Nest** 地调用。
 *
 * ⚠️ **两朵云的 policy 形状不同，且不能互相污染**：
 * · COS 是小写 `version` / `statement` / `effect` / `action` / `resource` + `condition`；
 * · AWS 是大写 `Version` / `Statement` / `Effect` / `Action` / `Resource`，
 *   且**多一个字段就会被判 `MalformedPolicyDocument`**（见 `AWS_POLICY_CAPABILITY_NOTE`）。
 */

/**
 * 单个对象的大小上限（字节）—— 由 **policy 在 COS 侧强制**，不是声明式校验。
 *
 * 实测单片约 2.5 MB（6 秒 @720p），`index.m3u8` 的校验上限是 2 MB
 * （`upload.service.ts` 的 `MAX_PLAYLIST_BYTES`）。
 * 取 64 MB 是**留足余量的兜底**：它拦的不是正常产物，而是「拿凭证往桶里
 * 灌一个几十 GB 的对象」—— 那种情况会直接打爆存储成本，且客户端申报的
 * `size` 根本拦不住（服务端看不到字节）。
 *
 * ⚠️ **AWS 侧没有等价的条件键**（没有 `s3:content-length`），那一侧的缺口
 * 由 `AWS_POLICY_CAPABILITY_NOTE` 记录、由生命周期规则兜底 —— **直到改用
 * 预签名 POST**：那一侧的 `content-length-range` 条件重新拿到同一个上限
 * （见 `s3-post-policy.ts`），所以这个数字必须**只有这一份**（故导出）。
 */
export const MAX_OBJECT_BYTES = 64 * 1024 * 1024;

/**
 * 允许客户端对**上传目录**执行的动作。
 *
 * ## ⚠️ **只有 `PutObject` —— 三个 `Multipart*` 是刻意删掉的**
 *
 * 早先留着它们是因为「`cos-js-sdk-v5` 的大文件会自动走分片上传」。
 * 但分片会打开三条真实的口子：
 *
 * 1. **大小上限被绕过** —— `cos:content-length` 限的是**单次请求**，不是单个
 *    对象。分片下最多可拼出 `10000 × 64MB ≈ 640GB` 的对象，
 *    `MAX_OBJECT_BYTES` 形同虚设（那正是要防的成本攻击）。
 * 2. **`InitiateMultipartUpload` 同样接受 `x-cos-acl`** —— 而那条 condition
 *    是否对该动作求值**未经验证**，是唯一「动作被允许、条件是否生效存疑」的组合。
 * 3. **`UploadPartCopy`** 是另一条服务端复制路径，同样未被实测覆盖。
 *
 * 而这三个动作**本项目根本用不到**：实测单片约 2.5 MB、`index.m3u8` 上限
 * 2 MB —— 客户端用**单对象的 `putObject`** 即可（COS 简单 PUT 支持到 5 GB）。
 *
 * > ⚠️ **客户端必须用 `putObject`，不能用 `cos-js-sdk-v5` 的 `uploadFile`。**
 * > 后者默认 `SliceSize` 是 1 MB，会把每个切片都拆成分片上传 → 全部 403，
 * > 且报错是 `AccessDenied`、看起来像权限没配好。
 *
 * ## 另外三个「没有」同样是有意的
 *
 * - **没有 `GetObject`** —— 校验需要的 m3u8 由**服务端用自己的密钥**读。
 *   给客户端读权限，`x-cos-copy-source` 就能借签名者身份读任意对象。
 * - **没有 `DeleteObject`** —— 删除走服务端接口（`complete` 的校验 12 要删）。
 * - **没有 `ListBucket`** —— 列目录由服务端做。
 */
const COS_ALLOWED_ACTIONS = ['cos:PutObject'];

/**
 * S3 侧的能力缺口说明 —— **独立常量，不是 policy 的字段**。
 *
 * ⚠️ 这里的每个字都进不了 AWS 请求体：`buildAwsSessionPolicy()` 的返回值会被
 * `JSON.stringify` 后直接作为 `AssumeRoleCommand.Policy` 发出去，**多加一个字段
 * 就是一次 `MalformedPolicyDocument`**（而且只在创建者点上传时才暴露）。
 * 缺口本身必须被记录、也必须能被断言，所以它活在这个常量里。
 *
 * | 防护 | COS | S3 |
 * |---|---|---|
 * | 限定前缀只写 | ✅ `resource` 前缀 | ✅ ARN 前缀 |
 * | 拒写密钥类文件 | ✅ 后缀白名单 | ✅ ARN 通配符同样支持后缀 |
 * | **单对象 ≤ 64MB** | ✅ `cos:content-length` | ❌ **AWS IAM 没有 `s3:content-length`** |
 * | 禁改对象 ACL | ✅ `cos:x-cos-acl = private` | ✅ 桶默认 `Bucket owner enforced` 已禁用 ACL |
 */
export const AWS_POLICY_CAPABILITY_NOTE =
  'S3 侧无 s3:content-length 条件键：单对象大小上限由 S3 Lifecycle 规则承担成本兜底（见改造方案 D6 / P4-4）';

/**
 * 后缀白名单的校验 —— **两朵云共用**（`{base}*{条目}` 的拼法在两边同形）。
 *
 * ⚠️ 白名单条目是**原样**拼进 policy 的：空串会退化成裸 `{base}*`
 * （正是收窄掉的那个洞 —— 密钥类文件又能写进来了），含 `*` 或 `/` 的
 * 条目要么把白名单扩大化、要么拼出谁都匹配不上的策略（全 403）。
 * 两类都是调用方的编码错误：抛出去（500）比静默签一张过宽/全拒的
 * 凭证强 —— 后者的表现与本次修掉的故障同形，排查成本极高。
 */
function assertSuffixWhitelist(suffixes: readonly string[]): void {
  if (suffixes.length === 0) {
    throw new Error('后缀白名单不能为空：签一张什么都写不进去的凭证一定是编码错误');
  }
  for (const suffix of suffixes) {
    if (!suffix || suffix.includes('*') || suffix.includes('/')) {
      throw new Error(
        `非法的后缀白名单条目 ${JSON.stringify(suffix)}：不得为空、不得含 "*" 或 "/"`,
      );
    }
  }
}

/**
 * 把权限边界前缀规整成**以 `/` 结尾**的形式。
 *
 * ⚠️ 少一个结尾 `/` 会让拼出来的 resource 变成 `hls/12/88*`，而 `*` **跨 `/`**
 * （实测）—— 另一集目录 `hls/12/880/…` 会被一并放行。归属校验在服务端做，
 * 凭证却越了界；调用方忘了给结尾斜杠就这里补上。
 *
 * 空前缀会拼出谁都匹配不上的策略（该场景每次上传都 403，而策略看起来完全
 * 正确）—— 与本次修掉的其他守卫同一理由：静默失败换响亮失败。
 */
function normalizeResourcePrefix(declared: string): string {
  if (!declared) {
    throw new Error('prefix / resourcePrefix 不能为空：会签出一张全拒的凭证');
  }
  return declared.endsWith('/') ? declared : `${declared}/`;
}

export interface CosUploadPolicyContext {
  region: string;
  appId: string;
  bucket: string;
  /** 客户端真正写入的前缀；结尾 `/` 缺了会被自动补上 */
  resourcePrefix: string;
  /** 可写文件名的后缀白名单，每条被原样拼成 `{base}*{条目}` */
  suffixes: readonly string[];
}

/** 腾讯云 COS 的 policy 形状（小写键 + `condition`） */
export interface CosUploadPolicy {
  version: '2.0';
  statement: Array<{
    effect: 'allow';
    action: string[];
    resource: string[];
    condition: {
      numeric_less_than_equal: Record<string, number>;
      string_equal_if_exist: Record<string, string>;
    };
  }>;
}

/**
 * 构造 COS 侧的**限定前缀只写** policy。
 *
 * 从 `sts.service.ts` 的 `signUpload` **原样搬来**（资源拼装 + 三条 condition），
 * 行为必须逐字不变 —— `sts.service.spec.ts` 里既有用例钉的就是这些字符串。
 *
 * `resource` 的每条是 `{bucket}/{resourcePrefix}*{后缀}` 的形式 ——
 * `{base}` 后面的 `*` 是必须的，少了它只能写
 * `.../hls/12/88/1790000000000/` 这一个"对象"（一个目录名），
 * 而客户端要写的是它下面的文件。这个 `*` 漏掉的表现是所有上传都 403，
 * 但策略看起来完全正确。
 */
export function buildCosUploadPolicy(opts: CosUploadPolicyContext): CosUploadPolicy {
  const resourcePrefix = normalizeResourcePrefix(opts.resourcePrefix);
  assertSuffixWhitelist(opts.suffixes);

  const base = `qcs::cos:${opts.region}:uid/${opts.appId}:${opts.bucket}/${resourcePrefix}`;

  /**
   * ## ⚠️ 资源是**调用方给定的后缀白名单**，不是 `{prefix}*`
   *
   * 早先是 `{prefix}*` —— 那允许往目录里写**任何**文件名，包括
   * `<videoId>.key`（16 字节裸密钥）与 `*.manifest.json`（本地清单，
   * 旧版工具里还含 `keyBase64`）。服务端只能在 `complete` 时事后发现并
   * 删除（校验 12），而那条路径**作用域更窄**：凭证可写「整集」，
   * 校验 12 只列「当前版本目录」—— 传进同集**其它版本目录**的密钥，
   * 任何一次 `complete` 都不会列到它。
   *
   * 收窄成白名单之后，密钥类文件**根本写不进去**，不依赖任何事后清理。
   * 真桶实测（`hongguo` 桶，后缀为 `['.ts', 'index.m3u8']`）：
   *
   * | 目标 key | 结果 |
   * |---|---|
   * | `{版本目录}/seg_0000.ts` | 200 |
   * | `{版本目录}/index.m3u8` | 200 |
   * | **另一版本目录**的 `.ts`（重传要用） | 200 |
   * | `{版本目录}/evil.key` / `.manifest.json` / `movie.mp4` / `other.m3u8` | **403** |
   *
   * ⚠️ 白名单**按调用方给**（`suffixes`）：切片是 `.ts` + `index.m3u8`，
   * 图片场景是 `.jpg` / `.png` / `.webp`。它曾经写死成前一组，于是
   * 图片场景（`drama_cover` / `feedback_image`）签出来的凭证**一张图都
   * 传不上去**（每次上传都 403，而服务端看起来一切正常）—— 这正是
   * `suffixes` 必填、由调用方按场景决定的原因。
   *
   * ⚠️ `*` **会跨 `/`**（实测），所以子目录里的 `.ts` 也被放行 —— 可接受，
   * 校验 2 只认「直接子文件」，子目录里的切片不会污染清单。
   *
   * ⚠️ 同理 `*index.m3u8` 是**子串模式**：`evilindex.m3u8` 也会被放行。
   * 它不含密钥、也没有任何读取路径，可接受；要更紧可把条目换成
   * `/index.m3u8`，但那会让 6.2 的真桶实测表失效、需要重测（见 `s01-upload` 6.2）。
   *
   * ⚠️ 切片路径两个后缀缺一不可：只留 `*.ts` 会让 `index.m3u8` 传不上去。
   */
  const resource = opts.suffixes.map((suffix) => `${base}*${suffix}`);

  return {
    version: '2.0',
    statement: [
      {
        effect: 'allow',
        action: COS_ALLOWED_ACTIONS,
        resource,
        /**
         * ⚠️ **这三条 `condition` 是 policy 相对预签名 URL 的核心优势。**
         *
         * 预签名 URL 的签名只覆盖「方法 + key + 有效期」，**表达不了任何条件** ——
         * 这正是当初「换成预签名」那次改动丢掉的东西。有了它们：
         *
         * · `cos:content-length` —— **服务端硬限单个对象大小**。
         *   没有它，客户端申报的 `size` 只是声明，传多大都拦不住。
         * · `cos:x-cos-acl` —— 把对象 ACL **限制成 private**。
         *   没有它，持有凭证的人可以用 `x-cos-acl: public-read` 把对象
         *   改成公有读，**绕开「私有桶 + 签名」整个模型，而且过期也吊销不掉**。
         * · 五个 `cos:x-cos-grant-*` —— **禁止把权限授予他人**。
         *   语义同样是「可以不带，带了就必须是空串」。
         *
         * 写法与 `pindou_web/webserver` 的 `buildSingleObjectPutPolicy` 一致
         * （那边已上线验证过）。**改动这里要同步那段**。
         */
        condition: {
          numeric_less_than_equal: {
            'cos:content-length': MAX_OBJECT_BYTES,
          },
          // ⚠️ **必须是 `string_equal_if_exist`，不能用 `string_equal`。**
          //    两者语义不同，而 `string_equal` 会把**正常上传也堵死**：
          //      · `string_equal`        = 「必须带这个头，且等于该值」
          //      · `string_equal_if_exist` = 「可以不带；带了就必须等于该值」
          //    客户端（cos-js-sdk-v5）默认**不带** `x-cos-acl`，用前者会让
          //    每一次上传都 403 AccessDenied。**实测确认过**（真桶）：
          //      string_equal            → 普通 PUT 403
          //      string_equal_if_exist   → 普通 PUT 200，public-read 403 ✅
          string_equal_if_exist: {
            'cos:x-cos-acl': 'private',
            'cos:x-cos-grant-full-control': '',
            'cos:x-cos-grant-read': '',
            'cos:x-cos-grant-write': '',
            'cos:x-cos-grant-read-acp': '',
            'cos:x-cos-grant-write-acp': '',
          },
        },
      },
    ],
  };
}

export interface AwsSessionPolicyContext {
  bucket: string;
  /** 客户端真正写入的前缀；结尾 `/` 缺了会被自动补上 */
  resourcePrefix: string;
  /** 可写文件名的后缀白名单，每条被原样拼成 `{base}*{条目}` */
  suffixes: readonly string[];
}

/**
 * AWS Session Policy 的形状（大写键，**没有** `condition`）。
 *
 * ⚠️ 这个类型的字段**就是发给 AWS 的全部内容** —— 加字段 = 加一次
 * `MalformedPolicyDocument`（见 `AWS_POLICY_CAPABILITY_NOTE`）。
 */
export interface AwsSessionPolicy {
  Version: '2012-10-17';
  Statement: Array<{
    Effect: 'Allow' | 'Deny';
    Action: string[];
    Resource: string[];
  }>;
}

/**
 * 构造 AWS 侧的 Session Policy（`sts:AssumeRole` 的 `Policy` 入参）。
 *
 * ## 与 COS 侧逐条对齐的地方
 *
 * - **限定前缀只写** —— `arn:aws:s3:::{bucket}/{prefix}*{后缀}`，与 COS 的
 *   `resource` 同一形状；`*` 同样跨 `/`（S3 通配语义一致）。
 * - **拒写密钥类文件** —— ARN 通配符同样支持后缀白名单，所以
 *   `.key` / `.manifest.json` 这一侧也**根本写不进去**（与 COS 侧同一道闸）。
 *
 * ## ⚠️ 少掉的那一条（刻意的，不是漏了）
 *
 * **没有单对象大小上限** —— COS 侧靠 `cos:content-length` 条件键硬限 64MB，
 * 而 **AWS IAM 根本没有 `s3:content-length` 这个条件键**：任何「照着 COS 抄
 * 一条 condition」的写法都会让这次 `AssumeRole` 直接失败（`MalformedPolicyDocument`），
 * 而失败只在创建者点「上传」的那一刻暴露。
 *
 * 所以这一侧**不写 `Condition`**，缺口由 `AWS_POLICY_CAPABILITY_NOTE` 记录、
 * 由 S3 生命周期规则做成本兜底（见改造方案 D6 / P4）。
 *
 * ## ACL
 *
 * S3 新桶默认 `Bucket owner enforced`（ACL 已禁用），所以 COS 侧那五条
 * `x-cos-grant-*` 在这里没有对应物；但仍**显式 deny 掉 ACL 相关动作**，
 * 兜住「老桶没开 Bucket owner enforced」的情况。
 */
export function buildAwsSessionPolicy(opts: AwsSessionPolicyContext): AwsSessionPolicy {
  const resourcePrefix = normalizeResourcePrefix(opts.resourcePrefix);
  assertSuffixWhitelist(opts.suffixes);

  // 空桶名会拼出 `arn:aws:s3:::/hls/...` 这种看似合法、实际谁都匹配不上的
  // 资源 —— 与 COS 侧「没有桶名就拦下」同一理由：静默失败换响亮失败。
  if (!opts.bucket) {
    throw new Error('bucket 不能为空：会签出一张全拒的凭证');
  }

  const resources = opts.suffixes.map(
    (suffix) => `arn:aws:s3:::${opts.bucket}/${resourcePrefix}*${suffix}`,
  );

  return {
    Version: '2012-10-17',
    Statement: [
      {
        Effect: 'Allow',
        Action: ['s3:PutObject'],
        Resource: resources,
      },
      {
        // ⚠️ 只能 deny 到对象级动作上（session policy 给不了桶级权限）；
        //    这一条是「对象 ACL 不能被改成公有读」那道闸的 AWS 侧落点。
        Effect: 'Deny',
        Action: ['s3:PutObjectAcl', 's3:PutObjectVersionAcl'],
        Resource: resources,
      },
    ],
  };
}
