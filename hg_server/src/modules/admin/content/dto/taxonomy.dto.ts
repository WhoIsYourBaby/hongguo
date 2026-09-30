import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { IsOptionalButNotNull } from '../../../../common/dto/optional.decorator.js';
import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import { EnabledStatus } from '../../../../generated/prisma/enums.js';

/**
 * 名称归一：去首尾空白，**在 `@Length` 之前**执行。
 *
 * ⚠️ 少了它，`'   '`（三个空格）能通过 `@Length(1, 32)`（它数的是字符数），
 * 存进库后在 C 端就是一个**看不见、点不中**的分类项。
 *
 * ⚠️ 也是为了让「查重」和「入库」用同一把尺子 —— MySQL 的 `VARCHAR`
 * 比较是 **PAD SPACE** 的（`'甜宠'` 与 `'甜宠 '` 相等），而 JS 里不等。
 * 两边先归一，才不会出现「查重放过、插入撞 unique」。
 */
const Trim = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/**
 * 分类 / 标签的请求体。
 *
 * ⚠️ **本文件里所有「业务」判定一律不写在 DTO 里** —— 与 `content.dto.ts` 同一条规则：
 * 写进 DTO 的校验会被 `ValidationPipe` 拦成通用的 `10001`（HTTP 400），
 * 请求根本到不了 Service，客户端拿不到具体原因。
 *
 * 所以「重名」（`20419`）、「被引用不能删」（`20408`）、「不存在」（`20418`）
 * 全部由 Service 判并抛。
 *
 * ---
 *
 * ## ⚠️ `status` 是**软下线**，不是可有可无的装饰
 *
 * 分类 / 标签一旦被剧引用就**永远删不掉**（`20408`）—— 因为已上线剧的
 * `categoryId` 不可编辑（见 `b03-content` §5.1 的字段可编辑性矩阵），
 * 那些引用**不会随时间消失**。
 *
 * 于是 `status = DISABLED` 就成了**唯一**能让一个分类从 C 端消失的手段：
 * 删不掉 → 那就禁用。少了它，运营面对一个用过的分类将无路可走。
 *
 * 这是 `EnabledStatus` 这个枚举存在的理由，也是它必须出现在写接口里的原因。
 *
 * ⚠️ **两个角色的 `sort` 方向不同，别抄错**（见 `admin-taxonomy.service.ts` 的列表排序）：
 * 本表的 `sort` 是**展示位**（升序，小的在前，与 `seed.ts` 的 都市=0 一致）；
 * 而 `drama.sort` 是**推荐加权**（降序，大的在前）。**同名不同向。**
 */
export class CreateCategoryDto {
  @Trim()
  @IsString()
  @Length(1, 32, { message: '分类名称长度需在 1–32 字符之间' })
  name!: string;

  /** 图标：桶内相对路径或外链。**不做存在性校验**（没有分类图标的上传通道） */
  @IsOptional()
  @IsString()
  @MaxLength(512)
  icon?: string;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort?: number;

  @IsOptionalButNotNull()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;
}

/** 编辑分类。**部分更新** —— 只传要改的字段 */
export class UpdateCategoryDto {
  @IsOptionalButNotNull()
  @Trim()
  @IsString()
  @Length(1, 32, { message: '分类名称长度需在 1–32 字符之间' })
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  icon?: string;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort?: number;

  @IsOptionalButNotNull()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;
}

export class CreateTagDto {
  @Trim()
  @IsString()
  @Length(1, 32, { message: '标签名称长度需在 1–32 字符之间' })
  name!: string;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort?: number;

  @IsOptionalButNotNull()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;
}

export class UpdateTagDto {
  @IsOptionalButNotNull()
  @Trim()
  @IsString()
  @Length(1, 32, { message: '标签名称长度需在 1–32 字符之间' })
  name?: string;

  @IsOptionalButNotNull()
  @IsInt()
  @Min(-9999)
  @Max(9999)
  sort?: number;

  @IsOptionalButNotNull()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;
}

/**
 * 分类 / 标签列表查询。
 *
 * ⚠️ **不带 `status` 过滤时返回全部**（含 `DISABLED`）——
 * 这是管理端，运营要能看到并重新启用被禁用的项。
 * C 端的口径（只返回 `ENABLED`）在 `c03-content` 侧，不在本模块。
 */
export class ListTaxonomyDto extends PageQueryDto {
  /** 对 `name` 模糊匹配 */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  keyword?: string;

  @IsOptional()
  @IsEnum(EnabledStatus)
  status?: EnabledStatus;
}
