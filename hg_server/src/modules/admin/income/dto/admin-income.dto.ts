import { IsDate, IsOptional } from 'class-validator';

import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import { ToOptionalDate } from '../../../../common/dto/query-transforms.js';

/**
 * 创作者收入查询入参（`docs/b09-creator-income.md`）。
 *
 * ## ⚠️ 只有日期区间，没有别的筛选维度
 *
 * 本模块是**只读账目**：收入口径固定（金币解锁），维度固定（按剧聚合），
 * 所以入参只有 `startDate` / `endDate` + 分页。想看别的切片
 * （按用户、按集）属于新需求，先改文档再改代码。
 *
 * ## ⚠️ **没有 `creatorId` 参数，而且不能加**
 *
 * 「看谁的账」由**调用者的角色**决定（`AdminIncomeService.scopeWhere`）：
 * `CREATOR` 恒等于自己、`ADMIN` / 超管恒等于全站。一旦开了这个入参，
 * 创作者就能通过改 URL 看别人的收入 —— 归属隔离会从「结构保证」
 * 退化成「靠记得校验」。这与 `b03-content` 的 `scopeWhere` 是同一个口径。
 *
 * ⚠️ 日期端点的行为（空串当未选、`endDate` 含当天）在
 * `common/dto/query-transforms.ts`，**不要在本文件重建副本**。
 */
export class IncomeRangeDto {
  @IsOptional()
  @ToOptionalDate()
  @IsDate()
  startDate?: Date;

  @IsOptional()
  @ToOptionalDate()
  @IsDate()
  endDate?: Date;
}

/** `GET /dramas` 入参：区间 + 分页 */
export class ListIncomeDramasDto extends PageQueryDto {
  @IsOptional()
  @ToOptionalDate()
  @IsDate()
  startDate?: Date;

  @IsOptional()
  @ToOptionalDate()
  @IsDate()
  endDate?: Date;
}
