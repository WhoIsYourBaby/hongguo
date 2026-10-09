import { Transform } from 'class-transformer';
import { IsDate, IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

import { PageQueryDto } from '../../../../common/dto/pagination.dto.js';
import { OrderStatus, PayChannel } from '../../../../generated/prisma/enums.js';

/**
 * 订单查询入参（`docs/b06-trade.md` §5.3）。
 *
 * 筛选维度**一个都不能少**：`status` / `payChannel` / `orderNo`（精确）/
 * `userKeyword`（用户名或昵称）/ `startDate` + `endDate`。
 *
 * ⚠️ **分页字段是 `page`，不是 `currentPage`** —— 用通用 `PageQueryDto`
 * （09 §S5-1 判据 ④ 专门点了这一条）。
 *
 * ⚠️ **业务判定不写在 DTO 里** —— 写进来的校验会被 `ValidationPipe`
 * 拦成通用的 `10001`（HTTP 400）。本模块没有需要查库的筛选
 * （`orderNo` 查不到只是空列表，不是错误），所以这里只做「形态」校验。
 */

/**
 * 空串 / 纯空白 → `undefined`。
 *
 * ⚠️ 契约的示例请求就是 `?status=PAID&payChannel=MOCK&startDate=&endDate=&page=1`
 * （`b06-trade.md:37`）—— **空值必须当作「未选择」**，不能当成非法入参：
 * 后台表格没选日期时前端往往就发空串，若让 `@IsDate()` 拦成 `10001`，
 * 运营会看到「日期格式错误」而实际什么都没填。
 */
const BlankToUndefined = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  });

/**
 * 日期区间端点。同样容忍空串，且**非法值原样返回**交给 `@IsDate()`，
 * 这样报错信息里能带上字段名（`validationExceptionFactory` 会把字段树拍平）。
 */
const ToOptionalDate = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null) return undefined;
    if (value instanceof Date) return value;
    if (typeof value === 'string' && value.trim() === '') return undefined;
    const parsed = new Date(String(value));
    return Number.isNaN(parsed.getTime()) ? value : parsed;
  });

export class ListTradeOrdersDto extends PageQueryDto {
  /** `CREATED` / `PAID` / `CANCELLED` */
  @IsOptional()
  @BlankToUndefined()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  /**
   * MVP 全是 `MOCK`。**mock 期间务必支持它** —— 接真支付后，
   * 需要能一键排除所有 mock 订单来核对真实收入（§5.3）。
   */
  @IsOptional()
  @BlankToUndefined()
  @IsEnum(PayChannel)
  payChannel?: PayChannel;

  /** **精确**查询（客诉时最常用），不是模糊匹配 */
  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(64)
  orderNo?: string;

  /** 下单人的**用户名或昵称**，模糊匹配 */
  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(64)
  userKeyword?: string;

  /** 按 `createdAt` 区间（**列表筛选**口径，不是 `paidAt`） */
  @IsOptional()
  @ToOptionalDate()
  @IsDate()
  startDate?: Date;

  @IsOptional()
  @ToOptionalDate()
  @IsDate()
  endDate?: Date;
}

/**
 * `/stats` 入参。**只有日期区间** —— 收入概览不接受其它筛选维度（§5.4）。
 *
 * ⚠️ 与列表不同，本接口的**订单口径按 `paidAt`**、金币消耗口径按
 * `coin_ledger.createdAt`（见 `AdminTradeOrderService.getStats`）。
 */
export class TradeStatsQueryDto {
  @IsOptional()
  @ToOptionalDate()
  @IsDate()
  startDate?: Date;

  @IsOptional()
  @ToOptionalDate()
  @IsDate()
  endDate?: Date;
}
