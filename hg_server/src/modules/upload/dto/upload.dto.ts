import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

/**
 * 上传模块的请求体。
 *
 * ⚠️ **本文件里的 DTO 一律只做「形态」校验，不做「业务」校验。**
 *
 * `scene` 是否合法、`contentType` / `size` 是否允许，全都由 Service 判并抛
 * `10403` / `10401` / `10402`。写进 DTO 的 `@IsIn` 会被 `ValidationPipe`
 * 拦成通用的 `10001`（HTTP 400），**请求根本到不了 Service**，
 * 客户端拿不到具体原因。这与 `b02-account` 的 `role` 是同一条规则。
 */

/** `POST /admin/upload/episode/init` */
export class InitEpisodeUploadDto {
  /**
   * ⚠️ **本接口不创建剧集记录**，只对**已存在**的集签发凭证。
   * 建行是 `b03-content` 的 `POST /dramas/:id/episodes` 的职责 ——
   * 两个入口都建行会撞 `UNIQUE(dramaId, epNo)`。见 `s01-upload` 6.11。
   */
  @IsInt()
  @Min(1)
  episodeId!: number;
}

/**
 * 密钥材料（`s01-upload` 3.4.3）。
 *
 * ⚠️ **三个字段都只校验形态**，内容合法性（base64 能否解开、是不是 16 字节、
 * IV 与 m3u8 是否一致）由 Service 判，且必须判 —— 见 `complete` 的校验 11/13。
 */
export class KeyMaterialDto {
  /**
   * 工具侧 `manifest.json` 里的 `videoId`。
   * **仅作溯源，不参与任何寻址** —— 密钥存在 `drama_episode.hls_key` 列里，
   * COS 上既没有也永远不会有 `keys/` 前缀（见 `s01-upload` 0.1、6.12）。
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  videoId?: string;

  /**
   * 16 字节裸密钥的标准 base64（带 `=` padding）。**不是 base64url**。
   *
   * ⚠️ **这里必须是 `@IsOptional()`，不能只是不加 `@MinLength`。**
   *
   * 只去掉 `@MinLength` 只能修好**空串**这一种输入；报告里那个真实输入是
   * **字段整段缺失**（上传端取密钥失败时漏掉整个字段，而不是给个空串），
   * 而 `@IsString()` 对 `undefined` 依然失败 —— 于是仍然被
   * `ValidationPipe` 拦成通用的 `10001`，而不是文档规定的 `10416`。
   *
   * 缺失的语义由 `resolveKeyMaterial` 判：**缺失 = 没提供密钥材料**，
   * 加密产物报 `10416`、未加密产物放行（见 3.4.5 的表格）。
   * `@MaxLength` 保留：那是防超长入参的，与"内容是否合法"无关。
   */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  keyBase64?: string;

  /**
   * 32 位小写裸 hex，**无 `0x` 前缀**。与 m3u8 里的 `IV=0x…` 比较时会归一化。
   *
   * 同样 `@IsOptional()` —— 缺 IV 时由校验 11 报 `10419`（「归一化后不是
   * 32 位 hex」），而不是被管道拦成 `10001`。
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ivHex?: string;
}

/** `POST /admin/upload/episode/complete` */
export class CompleteEpisodeUploadDto {
  /**
   * `init` 返回的 token，**服务端从这里取前缀**，不接受客户端直接传路径。
   *
   * 让客户端传 prefix 等于让它指定「去校验哪个目录」，
   * 配合 `ListObjects` 就变成了任意前缀探测。见 `s01-upload` 6.4.1。
   */
  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  uploadToken!: string;

  /**
   * 加密产物必填，未加密产物**必须不传**。
   *
   * ⚠️ 这条「⇔」由 Service 按 **m3u8 里有没有 `EXT-X-KEY`** 判定，
   * 不是按这里有没有传判定 —— 两者不一致时分别报 `10416` / `10417`。
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => KeyMaterialDto)
  key?: KeyMaterialDto;
}

/**
 * `POST /admin/upload/episode/sign`。
 *
 * ⚠️ **要报文件清单，不是报前缀** —— 预签名 URL 绑定到**单个对象**，
 * 服务端必须先知道要签哪些 key。这也正是 `*.key` 那道服务端闸的落点：
 * 客户端报了密钥文件就**拿不到 URL**（`10420`）。
 */
export class SignEpisodeFilesDto {
  /** `init` 返回的 token。**服务端从它取前缀**，不接受客户端传路径（同 6.4.1） */
  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  uploadToken!: string;

  /**
   * 要上传的文件清单。
   *
   * ⚠️ **只做形态校验** —— 「是不是 `.key`」「有没有路径分隔符」「后缀允不允许」
   * 全在 Service 判（`10420` / `10401`）。写进 DTO 会被 `ValidationPipe`
   * 拦成通用的 `10001`（HTTP 400），客户端拿不到具体原因。
   */
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => UploadFileDto)
  files!: UploadFileDto[];
}

export class UploadFileDto {
  /** 文件名（**不含路径**）。服务端会拼上前缀构成完整 key */
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name!: string;

  /** 客户端**申报**的字节数。声明式校验，服务端看不到字节 */
  @IsInt()
  @Min(0)
  size!: number;
}

/** `POST /admin/upload/sign` 与 `POST /user/upload/sign`。**两端同形** */
export class SignUploadDto {
  /** 场景名。合法性由 Service 判（`10403`），见文件头说明 */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  scene!: string;

  /**
   * 客户端**申报**的 MIME 类型。
   * ⚠️ 服务端看不到字节，这条只能防"老实客户端的笔误"。见 §四。
   */
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  contentType!: string;

  /** 客户端**申报**的字节数。同上，是声明式校验 */
  @IsInt()
  @Min(0)
  size!: number;
}
