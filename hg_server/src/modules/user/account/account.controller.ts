import { Body, Controller, Get, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import type { CurrentUserEntity } from '../../../common/auth/current-actor.js';
import { CurrentUser } from '../../../common/decorators/auth.decorators.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { PageQueryDto } from '../../../common/dto/pagination.dto.js';
import { THROTTLE } from '../../../common/throttle.js';
import {
  CreateFeedbackDto,
  DeviceReportDto,
  UpdateProfileDto,
} from './dto/account.dto.js';
import {
  UserAccountService,
  type FeedbackVo,
  type ProfileVo,
} from './account.service.js';

/**
 * C 端账号资料（`c02-account`）。前缀 `/api/user/account`。
 *
 * **5 个接口全部需要登录** —— 这里没有 `@Public()` / `@OptionalAuth()`：
 * 资料、设备、反馈都是本人数据，`UserAuthGuard` 缺 token 直接 `20003`。
 *
 * 控制器只做参数透传，业务判定全在 `UserAccountService`
 * （头像 `20203`、昵称 `20201/20202`、反馈 `20204/20205`、图片归属前缀）。
 */
@Controller('user/account')
export class UserAccountController {
  constructor(private readonly account: UserAccountService) {}

  /**
   * 完整个人资料。
   *
   * `isVip` 是**服务端派生**（`vipExpireAt > now`）—— 客户端不要自己拿
   * `vipExpireAt` 判断（设备时钟可能不准）。
   */
  @Get('profile')
  profile(@CurrentUser() user: CurrentUserEntity): Promise<ProfileVo> {
    return this.account.getProfile(user.id);
  }

  /** 修改昵称（**头像本期不做**：请求体里出现 `avatar` → `20203`） */
  @Put('profile')
  updateProfile(
    @CurrentUser() user: CurrentUserEntity,
    @Body() dto: UpdateProfileDto,
  ): Promise<ProfileVo> {
    return this.account.updateProfile(user.id, dto);
  }

  /** 设备上报（**幂等**：同一 `deviceId` 连报多次只留 1 行） */
  @Post('devices')
  reportDevice(
    @CurrentUser() user: CurrentUserEntity,
    @Body() dto: DeviceReportDto,
  ): Promise<{ ok: boolean }> {
    return this.account.reportDevice(user.id, dto);
  }

  /**
   * 提交意见反馈（内容必填；图片走 `feedback/{userId}/` 归属校验）。
   *
   * ⚠️ **两层限流，别互相替代**（`common/throttle.ts` 的注释）：
   * - IP 级（本装饰器，10 次/分）→ 拦**跨账号**刷，只能给 HTTP 429；
   * - 业务级（`20205`，同一用户 60 秒）→ 管**单账号**频率，能给出友好文案。
   */
  @Throttle({ default: THROTTLE.FEEDBACK })
  @Post('feedback')
  createFeedback(
    @CurrentUser() user: CurrentUserEntity,
    @Body() dto: CreateFeedbackDto,
  ): Promise<{ id: number; createdAt: Date }> {
    return this.account.submitFeedback(user.id, dto);
  }

  /** 我的反馈记录（页码分页 `{list,total,page,pageSize}`，无 `totalPages`） */
  @Get('feedback')
  listFeedback(
    @CurrentUser() user: CurrentUserEntity,
    @Query() query: PageQueryDto,
  ): Promise<PageResult<FeedbackVo>> {
    return this.account.listFeedback(user.id, query);
  }
}
