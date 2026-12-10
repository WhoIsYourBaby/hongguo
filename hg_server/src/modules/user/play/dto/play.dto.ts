import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';

/**
 * 观看进度上报入参（`c05-play` 5.6）。
 *
 * ⚠️ **这里只做字段级形态校验**，跨字段的两条约束放在 Service：
 *   ① `episodeId` 必须**属于** `dramaId`（要查库）
 *   ② `progressMs <= durationMs`（跨字段）
 * 两条失败码都是 `10001`，见 `docs/c05-play.md` 5.6 的表格。
 *
 * ⚠️ **刻意不校验「当前是否可播」** —— 上报是记录既成事实，
 *    不是获取内容。用户正看着的时候剧被下架，若上报返回 `20801`，
 *    客户端每 5 秒一次的上报会全部失败、进度直接丢失（见 5.6 的说明）。
 */
export class ReportHistoryDto {
  @Type(() => Number)
  @IsInt({ message: 'dramaId 必须是整数' })
  @Min(1, { message: 'dramaId 必须为正整数' })
  dramaId!: number;

  @Type(() => Number)
  @IsInt({ message: 'episodeId 必须是整数' })
  @Min(1, { message: 'episodeId 必须为正整数' })
  episodeId!: number;

  @Type(() => Number)
  @IsInt({ message: 'progressMs 必须是整数' })
  @Min(0, { message: 'progressMs 不能为负' })
  progressMs!: number;

  /**
   * ⚠️ `durationMs > 0` 是硬要求：`0` 会让「看完」的判定
   * （`progressMs / durationMs > 0.9`，见 5.9）直接除零。
   */
  @Type(() => Number)
  @IsInt({ message: 'durationMs 必须是整数' })
  @Min(1, { message: 'durationMs 必须大于 0' })
  durationMs!: number;
}
