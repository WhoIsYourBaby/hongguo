import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import {
  CommentStatus,
  ReportStatus,
  ReportTargetType,
  SensitiveWordLevel,
} from '../../../../generated/prisma/enums.js';

/**
 * `b07-interaction` 的请求体 / 查询串。
 *
 * ⚠️ **只做「形状」校验，所有业务判定留在 Service** —— 与 `b03-content`
 * 的 dto 注释同一条规则：
 *
 * - `action` 是否**适用于**被举报目标的类型（`HIDE_COMMENT` 用在 `DRAMA` 上）
 * - `ADMIN` 能不能用 `OFFLINE_DRAMA`（仅超管）
 * - 目标评论当前状态允不允许这次转移（`DELETED` 不能「隐藏」）
 *
 * 这些都要先读一次库才知道答案。写进 DTO 会被 `ValidationPipe` 拦成通用的
 * `10001`（HTTP 400），请求根本到不了 Service，客户端拿不到 `21403` 这类具体原因。
 */

// ────────────────────────── 评论 ──────────────────────────

/** 评论列表查询（按剧 / 集 / 用户 / 状态筛选） */
export class ListAdminCommentsDto extends PageQueryDto {
  /** 剧维度筛选（`comment` 表没有 `dramaId`，Service 用 `episode.dramaId` 关联） */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  dramaId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  episodeId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  userId?: number;

  /** ⚠️ 与 C 端不同 —— 后台**要能看到** `HIDDEN` / `DELETED`（证据链） */
  @IsOptional()
  @IsEnum(CommentStatus)
  status?: CommentStatus;
}

/**
 * 隐藏 / 恢复。
 *
 * **只有两个方向**（契约 5.3）：
 * `HIDDEN` = 隐藏（`NORMAL → HIDDEN`，计数 -1），`NORMAL` = 恢复
 * （`HIDDEN|DELETED → NORMAL`，计数 +1）。
 *
 * ⚠️ 不收 `DELETED` —— 删除走 `DELETE /comments/:id`（软删）。
 *    「把一条已隐藏的评论标成已删除」是 Service 内部的一条独立转移
 *    （delta 为 **0**，见契约 5.2 的 delta 表），不能从请求体外部触发。
 */
export class UpdateCommentStatusDto {
  @IsIn([CommentStatus.NORMAL, CommentStatus.HIDDEN])
  status!: CommentStatus;
}

// ────────────────────────── 举报 ──────────────────────────

/** 举报队列查询 */
export class ListReportsDto extends PageQueryDto {
  @IsOptional()
  @IsEnum(ReportStatus)
  status?: ReportStatus;

  @IsOptional()
  @IsEnum(ReportTargetType)
  targetType?: ReportTargetType;
}

/**
 * 全部可选处置动作（契约 §二的 action 矩阵）。
 *
 * ⚠️ **枚举值一个都不能删** —— `EPISODE` 已无 C 端入口，但历史数据与
 * 其它受理渠道仍会产生 `EPISODE` 举报，`OFFLINE_EPISODE` 必须保留。
 */
export const REPORT_ACTIONS = [
  'HIDE_COMMENT',
  'DELETE_COMMENT',
  'OFFLINE_DRAMA',
  'OFFLINE_EPISODE',
  'REJECT',
] as const;

export type ReportAction = (typeof REPORT_ACTIONS)[number];

/**
 * 处理举报。
 *
 * `remark` **必填且非空**（`trim()` 后不能为空）—— 契约 5.4：
 * `handlerId` / `handleRemark` / `handledAt` 三者都不得为空。
 * 举报处置是最容易产生纠纷的环节，「为什么这么处理」必须能追溯。
 */
export class HandleReportDto {
  @IsIn(REPORT_ACTIONS)
  action!: ReportAction;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(512, { message: '处置备注最长 512 字' })
  @MinLength(1, { message: '处置备注不能为空' })
  remark!: string;
}

// ────────────────────────── 屏蔽词库 ──────────────────────────

/** 词库列表查询（分页 / 搜索） */
export class ListSensitiveWordsDto extends PageQueryDto {
  /** 对 `word` 模糊匹配 */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  keyword?: string;

  @IsOptional()
  @IsEnum(SensitiveWordLevel)
  level?: SensitiveWordLevel;
}

/**
 * 批量分隔符：**中英文逗号 / 换行 / 分号 / 顿号** 都认。
 *
 * 运营的清单从 Excel、微信、记事本里复制出来的分隔符五花八门，
 * 只认英文逗号会把整份清单变成「一个超长的词」。
 */
const WORD_SEPARATORS = /[,\n\r;；、，]+/;

/** 把 `string | string[]` 归一成「去空白、去空项」的词数组 */
function normalizeWords(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      out.push(String(item));
      continue;
    }
    for (const part of item.split(WORD_SEPARATORS)) {
      const word = part.trim();
      if (word !== '') out.push(word);
    }
  }
  return out;
}

/**
 * 新增屏蔽词（**批量**）。
 *
 * `words` 同时接受数组与「逗号 / 换行分隔的一整段文本」——
 * 运营通常是把一份几百词的清单直接粘进输入框（契约 5.8）。
 *
 * 重复词**不是错误**：`createMany({ skipDuplicates: true })` 插入，
 * 响应给 `{ inserted, skipped }`。所以本 DTO **不会**抛 `21404`
 * （「屏蔽词已存在」）—— 批量导入里重复是常态，见 5.8。
 */
export class CreateSensitiveWordsDto {
  @Transform(({ value }) => normalizeWords(value))
  @IsArray({ message: 'words 需要是数组或逗号/换行分隔的字符串' })
  @IsString({ each: true })
  @MaxLength(64, { each: true, message: '单个屏蔽词最长 64 字' })
  words!: string[];

  /** 缺省 `REPLACE`（契约 5.9：短词默认替换而不是拒绝，减少误伤） */
  @IsOptional()
  @IsEnum(SensitiveWordLevel)
  level?: SensitiveWordLevel;
}
