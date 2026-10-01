import {
  ArrayNotEmpty,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import { AuditStatus } from '../../../../generated/prisma/enums.js';

/**
 * 审核模块的请求体。
 *
 * ⚠️ **业务判定一律不写进 DTO**（同 `b03-content` / `b02-account`）：
 * 「驳回必须填理由」（`20501`）、「有切片未就绪」（`20504`）、
 * 「id 不存在」（`20505`）全部由 Service 判并抛。
 * 写进 DTO 会被 `ValidationPipe` 拦成通用的 `10001`（HTTP 400），
 * 请求根本到不了 Service，客户端拿不到具体原因。
 *
 * ⚠️ 特别是**「驳回时必须填理由」不能用 `@ValidateIf` 做** ——
 * 它依赖 `action` 的值，是业务规则，不是形状规则。
 */

/** 审核动作。**不是 Prisma 枚举** —— 它是接口层的语义，落到库上是 `APPROVED`/`REJECTED` */
export enum ReviewAction {
  APPROVE = 'approve',
  REJECT = 'reject',
}

/**
 * 唯一的写入口。
 *
 * ⚠️ **没有 `dramaId`** —— 审核单元是**剧集**。剧的状态由
 * `DramaStatusService.recompute()` 从集状态派生，客户端不指定。
 * 「整剧审核」只是「一次传该剧全部待审集的 id」，不是另一种流程。
 */
export class ReviewDto {
  /**
   * 要审的集。
   *
   * ⚠️ **Service 里会先去重**（`[...new Set(...)]`）——
   * `[1,1,2]` 不去重的话 `skipped` 会多算，前端提示「1 集已被他人处理」
   * 与事实不符（`b03` 的 `submitEpisodes` 同例）。
   */
  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  episodeIds!: number[];

  @IsEnum(ReviewAction)
  action!: ReviewAction;

  /** 驳回理由。**通过时忽略**；驳回时不填 → `20501` */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  remark?: string;
}

/** 队列的两种口径 */
export enum QueueLevel {
  /** 按**剧**聚合（列表页） */
  DRAMA = 'drama',
  /** 按**集**展开（明细） */
  EPISODE = 'episode',
}

/**
 * 队列查询。
 *
 * ⚠️ **`dramaId` 可选**，两种形态语义不同（见 `b04-audit` 6.4）：
 *
 * | `dramaId` | 场景 | 过滤 |
 * |---|---|---|
 * | 给了 | 审「首次上架」的剧 | 要求**剧**`auditStatus = PENDING` |
 * | 省略 | 全局的「待审新增集」 | 要求**剧**`ONLINE + APPROVED`（只看已上线剧的增量集） |
 *
 * ⚠️ 后者不能省掉剧级条件 —— 否则一部「未过审却被误操作上架」的剧，
 * 其增量集会混进队列，通过后集变 `ONLINE` 但 C 端的
 * `auditStatus = 'APPROVED'` 条件会把剧挡住 —— 用户看到一部
 * 「有集在架但打不开」的剧。
 */
export class QueueQueryDto extends PageQueryDto {
  @IsEnum(QueueLevel)
  level: QueueLevel = QueueLevel.DRAMA;

  @IsOptional()
  @IsInt()
  @Min(1)
  dramaId?: number;
}

// ────────────────────────── 批 3：详情 / 记录 / 重算 ──────────────────────────

/**
 * 重算剧状态（`b04-audit` 6.10）。
 *
 * ⚠️ **这不是审核动作，是修复接口** —— 用于「人工改库、脚本出错」之后
 * 把 `drama.auditStatus` 与集状态的一致性修回来。
 * 它写 `admin_operation_log` 但**不写** `drama_audit_log`
 * （后者记的是「谁审了什么」，这里没有审核发生）。
 */
export class RecomputeDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  dramaIds!: number[];
}

/** 审核记录查询 */
export class ListLogsDto extends PageQueryDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  dramaId?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  auditorId?: number;

  /** 只看「通过」或「驳回」 */
  @IsOptional()
  @IsEnum(AuditStatus)
  action?: AuditStatus;
}
