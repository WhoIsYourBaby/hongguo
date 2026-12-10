import {
  Body,
  Controller,
  Get,
  HttpCode,
  Ip,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import type { CurrentAdminEntity } from '../../../common/auth/current-actor.js';
import { CurrentAdmin } from '../../../common/decorators/auth.decorators.js';
import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import {
  StorageStatusService,
  type StorageCheckVo,
  type StorageInfoVo,
} from '../../../common/storage/storage-status.service.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminSystemService,
  type ConfigItemVo,
  type ConfigUpdateVo,
  type OperationLogVo,
  type RebuildCountsVo,
  type StatsOverviewVo,
  type TopListVo,
  type TrendPointVo,
} from './admin-system.service.js';
import {
  ListOperationLogsDto,
  RebuildCountsDto,
  StatsTopDto,
  StatsTrendDto,
  UpdateConfigDto,
} from './dto/admin-system.dto.js';

/**
 * 系统与看板。前缀 `/api/admin/system`（契约 `docs/b08-system.md`）。
 *
 * ## 权限：**逐方法**标 `@RequireRole`（本模块是少数不能挂类级的模块）
 *
 * `RolesGuard` 是 **fail-open** 的 —— 没有 `@RequireRole` 元数据就放行。
 * 本模块三种受众混在一起，无法用类级装饰器表达：
 *
 * | 路由 | 角色 |
 * |---|---|
 * | `GET /configs`、`PUT /configs/:key` | 仅 `SUPER_ADMIN` |
 * | `GET /logs` | 仅 `SUPER_ADMIN`（审计凭证） |
 * | `POST /stats/rebuild-counts` | 仅 `SUPER_ADMIN`（能改全站数据） |
 * | `GET /storage`、`POST /storage/check` | 仅 `SUPER_ADMIN` |
 * | `GET /stats/overview` / `trend` / `top` | 三角色，**数据范围由 Service 按角色收敛** |
 *
 * ⚠️ 逐方法标注意味着「**漏一个就 opens 一个**」—— 例如漏了 `logs` 的
 * 装饰器，任何登录的管理员都能翻审计日志（其中含操作人 IP 与变更前后值）。
 * 所以 `admin-system.controller.spec.ts` 有一条断言**逐个 handler 检查
 * `@RequireRole` 元数据是否齐全且角色正确**，不靠记性。
 *
 * ## ⚠️ 写操作**不标** `@LogAction`
 *
 * 改配置与重算都要写**变更前后**（`s00-common` 6.3 第三条：拦截器只有请求体，
 * 拿不到变更前的值），所以日志由 Service 写。若这里再标 `@LogAction`，
 * 一次操作会落两行（一行没有 before/after、也没有业务含义）。
 * IP 由 `@Ip()` 显式传进 Service —— 服务端自己写的日志同样要能追溯到人。
 */
@Controller('admin/system')
export class AdminSystemController {
  constructor(
    private readonly system: AdminSystemService,
    private readonly storage: StorageStatusService,
  ) {}

  // ────────────────────────── 系统配置 ──────────────────────────

  /** 配置列表（`CONFIG_SCHEMA` 全项 + 库里未登记的遗留项） */
  @Get('configs')
  @RequireRole(AdminRole.SUPER_ADMIN)
  listConfigs(): Promise<ConfigItemVo[]> {
    return this.system.listConfigs();
  }

  /**
   * 修改单项配置。取值按 `CONFIG_SCHEMA` 校验（越界 / 非法 → `21501`），
   * 落库后立即失效缓存（5 秒内生效，见 `SysConfigService.invalidate`）。
   */
  @Put('configs/:key')
  @RequireRole(AdminRole.SUPER_ADMIN)
  updateConfig(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Param('key') key: string,
    @Body() dto: UpdateConfigDto,
    @Ip() ip: string,
  ): Promise<ConfigUpdateVo> {
    return this.system.updateConfig(admin, key, dto, ip ?? null);
  }

  // ────────────────────────── 对象存储 ──────────────────────────

  /**
   * 当前生效的对象存储配置（**只读**）。
   *
   * ⚠️ **不回显任何密钥值**：`credentialIdFingerprint` 取自 **ID**
   * （`COS_SECRET_ID` / `AWS_ACCESS_KEY_ID`）的末 4 位，密钥本身只回
   * `secretConfigured` 布尔 —— 见 `storage-profile.ts` 的 `fingerprintOf`。
   *
   * ⚠️ 同步返回（只读环境变量，不碰网络），所以不声明为 `Promise`。
   */
  @Get('storage')
  @RequireRole(AdminRole.SUPER_ADMIN)
  getStorage(): StorageInfoVo {
    return this.storage.info();
  }

  /**
   * 连通性自检：`put → head → get → delete` 一个探针对象。
   *
   * ⚠️ **无请求体**：自检的永远是**当前生效配置**。P3 才会加「用候选配置试一次」
   *    （那时给本方法补可选的 `@Body()`，对现有调用方是兼容扩展）。
   *
   * ⚠️ `@HttpCode(200)`：业务响应恒为 200，显式声明是为了不让 Nest 的
   *    `POST → 201` 默认值随版本变化（与 `rebuildCounts` 同一理由）。
   *
   * ⚠️ **不标 `@LogAction`** —— 本模块的规矩是「写操作由 Service 落带
   *    before/after 的日志」，而自检不改任何业务状态（探针对象随即删除）。
   */
  @Post('storage/check')
  @HttpCode(200)
  @RequireRole(AdminRole.SUPER_ADMIN)
  checkStorage(): Promise<StorageCheckVo> {
    return this.storage.check();
  }

  // ────────────────────────── 操作日志 ──────────────────────────

  /**
   * 日志查询。**只读**：本模块不提供任何删除 / 修改 / 清空的方法
   * （5.3 —— 能删日志的审计等于没有审计）。
   */
  @Get('logs')
  @RequireRole(AdminRole.SUPER_ADMIN)
  listLogs(
    @Query() query: ListOperationLogsDto,
  ): Promise<PageResult<OperationLogVo>> {
    return this.system.listLogs(query);
  }

  // ────────────────────────── 数据看板 ──────────────────────────

  /** 核心指标卡片。三角色**返回范围不同**（无权看的字段是 `null`，不是 0） */
  @Get('stats/overview')
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR)
  overview(
    @CurrentAdmin() admin: CurrentAdminEntity,
  ): Promise<StatsOverviewVo> {
    return this.system.getOverview(admin);
  }

  /** 趋势曲线（按上海日分桶、缺失日期补 0）。`?metric=play&days=30` */
  @Get('stats/trend')
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR)
  trend(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Query() query: StatsTrendDto,
  ): Promise<TrendPointVo[]> {
    return this.system.getTrend(admin, query);
  }

  /** Top 榜单。`?metric=play&limit=10` */
  @Get('stats/top')
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR)
  top(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Query() query: StatsTopDto,
  ): Promise<TopListVo> {
    return this.system.getTop(admin, query);
  }

  /**
   * 冗余计数重算（兜底对账）。**`POST` 而非 `GET`** —— 它是有副作用的写操作。
   *
   * ⚠️ `@HttpCode(200)`：业务响应恒为 200（由 `ResponseInterceptor` 统一收口），
   * 显式声明是为了不让 Nest 的 `POST → 201` 默认值随版本变化。
   */
  @Post('stats/rebuild-counts')
  @HttpCode(200)
  @RequireRole(AdminRole.SUPER_ADMIN)
  rebuildCounts(
    @CurrentAdmin() admin: CurrentAdminEntity,
    @Body() dto: RebuildCountsDto,
    @Ip() ip: string,
  ): Promise<RebuildCountsVo> {
    return this.system.rebuildCounts(admin, dto, ip ?? null);
  }
}
