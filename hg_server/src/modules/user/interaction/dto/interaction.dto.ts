import { IsEnum, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

import {
  CursorQueryDto,
  PageQueryDto,
} from '../../../../common/dto/pagination.dto.js';
import { ReportTargetType } from '../../../../generated/prisma/enums.js';

/**
 * c06-interaction 的请求体 / 查询参数。
 *
 * ⚠️ **业务判定一律不写进 DTO**（同 c05/c07）：评论为空（`20905`）、超长（`20906`）、
 * 命中敏感词（`20901`）、评论功能关闭（`20908`）、目标不可见（`20907`）、
 * 无权删除（`20902`）全部由 Service 判并抛 —— 写进 DTO 会被 `ValidationPipe`
 * 拦成通用的 `10001`（HTTP 400），客户端拿不到具体原因。
 *
 * ⚠️ 特别是**评论长度上限**：它读 `sys_config.comment_max_length`（可运营调整），
 *    所以不能写成 `@MaxLength(...)`；DTO 只校验「是字符串」。
 */

/** 收藏 / 点赞 / 是否已收藏 / 取消收藏共用的目标 id 参数 */
export class DramaIdDto {
  @IsInt({ message: 'dramaId 必须是整数' })
  @Min(1, { message: 'dramaId 必须为正整数' })
  dramaId!: number;
}

export class EpisodeIdDto {
  @IsInt({ message: 'episodeId 必须是整数' })
  @Min(1, { message: 'episodeId 必须为正整数' })
  episodeId!: number;
}

/** 我的收藏：页码型分页（`s00` 8.2 的列表型） */
export class ListFavoritesDto extends PageQueryDto {}

/**
 * 评论列表：**游标型**分页（`s00` 8.2 的信息流型）+ 必填 `episodeId`。
 *
 * 评论持续新增，页码分页会重复/漏行 → 用 `createdAt DESC, id DESC` 游标。
 */
export class ListCommentsDto extends CursorQueryDto {
  @IsInt({ message: 'episodeId 必须是整数' })
  @Min(1, { message: 'episodeId 必须为正整数' })
  episodeId!: number;
}

/** 发评论 */
export class CreateCommentDto {
  @IsInt({ message: 'episodeId 必须是整数' })
  @Min(1, { message: 'episodeId 必须为正整数' })
  episodeId!: number;

  /**
   * ⚠️ 只校验「是字符串」：空串 → `20905`、超长 → `20906`、命中 BLOCK 词 → `20901`
   *    都由 Service 判（理由见文件头）。
   */
  @IsString({ message: 'content 必须是字符串' })
  content!: string;

  /**
   * 父评论 id。
   *
   * ⚠️ **MVP 不落库**（`c06-interaction.md` §八：只做一级评论，前端不展示回复入口；
   * App 规格也写明「parentId 本期不发送」）。这里保留字段是为了契约形状，
   * 传了也不会写入 —— 详见 Service 的说明。
   */
  @IsOptional()
  @IsInt({ message: 'parentId 必须是整数' })
  @Min(1, { message: 'parentId 必须为正整数' })
  parentId?: number;
}

/** 举报 */
export class CreateReportDto {
  /** `COMMENT` / `DRAMA` / `EPISODE`（逐字来自 `ReportTargetType`） */
  @IsEnum(ReportTargetType, { message: 'targetType 取值非法' })
  targetType!: ReportTargetType;

  @IsInt({ message: 'targetId 必须是整数' })
  @Min(1, { message: 'targetId 必须为正整数' })
  targetId!: number;

  /** 举报原因（自由文本，`report.reason` 是 `VarChar(64)`） */
  @IsString({ message: 'reason 必须是字符串' })
  @MaxLength(64, { message: 'reason 最长 64 字符' })
  reason!: string;

  /** 补充说明（可空，`VarChar(512)`） */
  @IsOptional()
  @IsString({ message: 'description 必须是字符串' })
  @MaxLength(512, { message: 'description 最长 512 字符' })
  description?: string;
}
