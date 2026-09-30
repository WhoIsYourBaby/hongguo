import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { LogAction } from '../../../common/decorators/log-action.decorator.js';
import { RequireRole } from '../../../common/decorators/require-role.decorator.js';
import type { PageResult } from '../../../common/dto/pagination.dto.js';
import { AdminRole } from '../../../generated/prisma/enums.js';
import {
  AdminTaxonomyService,
  type CategoryVo,
  type TagVo,
} from './admin-taxonomy.service.js';
import {
  CreateCategoryDto,
  CreateTagDto,
  ListTaxonomyDto,
  UpdateCategoryDto,
  UpdateTagDto,
} from './dto/taxonomy.dto.js';

/**
 * 分类 / 标签维护。前缀 `/api/admin/content`。
 *
 * ⚠️ **写接口给 `SUPER_ADMIN` + `ADMIN`，不含 `CREATOR`。**
 * 这两类是**纯运营配置**，不涉及内容生产，所以给了有审核权的 ADMIN ——
 * 它不破坏职责分离（ADMIN 改分类名不会让自己审的剧发生变化）。
 * 创作者只读（建剧时选分类），写一律 `20102`。
 *
 * ⚠️ **`RolesGuard` 是 fail-open 的**（没元数据就放行），所以每个写接口
 * 都必须逐个标 `@RequireRole`。e2e 有一条遍历全部写接口的断言守着它。
 */
@Controller('admin/content')
export class AdminTaxonomyController {
  constructor(private readonly taxonomy: AdminTaxonomyService) {}

  // ────────────────────────── 分类 ──────────────────────────

  /** 列表。**三个角色都可读** —— 创作者建剧时要选分类 */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR)
  @Get('categories')
  listCategories(@Query() query: ListTaxonomyDto): Promise<PageResult<CategoryVo>> {
    return this.taxonomy.listCategories(query);
  }

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'CREATE_CATEGORY', targetType: 'category' })
  @Post('categories')
  createCategory(@Body() dto: CreateCategoryDto): Promise<CategoryVo> {
    return this.taxonomy.createCategory(dto);
  }

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'UPDATE_CATEGORY', targetType: 'category' })
  @Put('categories/:id')
  updateCategory(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCategoryDto,
  ): Promise<CategoryVo> {
    return this.taxonomy.updateCategory(id, dto);
  }

  /**
   * 删除分类。被引用 → `20408`。
   *
   * ⚠️ **拒绝是有意为之**，不是「数据库不让删」的敷衍：`drama.category_id`
   * 是 `SET NULL`，数据库其实**允许**删并**静默清空**剧的分类。
   * 那些剧会因此提交不了审核（`20407`），而其中已上线过的连分类都改不了。
   *
   * 想让分类从 C 端消失请用 `PUT` 置 `status = DISABLED`。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'DELETE_CATEGORY', targetType: 'category' })
  @Delete('categories/:id')
  @HttpCode(200)
  async deleteCategory(@Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.taxonomy.deleteCategory(id);
  }

  // ────────────────────────── 标签 ──────────────────────────

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN, AdminRole.CREATOR)
  @Get('tags')
  listTags(@Query() query: ListTaxonomyDto): Promise<PageResult<TagVo>> {
    return this.taxonomy.listTags(query);
  }

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'CREATE_TAG', targetType: 'tag' })
  @Post('tags')
  createTag(@Body() dto: CreateTagDto): Promise<TagVo> {
    return this.taxonomy.createTag(dto);
  }

  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'UPDATE_TAG', targetType: 'tag' })
  @Put('tags/:id')
  updateTag(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateTagDto,
  ): Promise<TagVo> {
    return this.taxonomy.updateTag(id, dto);
  }

  /**
   * 删除标签。被引用 → `20408`。
   *
   * ⚠️ `drama_tag.tag_id` 是 `RESTRICT` —— 漏了校验的话数据库会抛
   * `P2003`，被压成 **`90002` + HTTP 500**，运营只会以为系统坏了。
   */
  @RequireRole(AdminRole.SUPER_ADMIN, AdminRole.ADMIN)
  @LogAction({ action: 'DELETE_TAG', targetType: 'tag' })
  @Delete('tags/:id')
  @HttpCode(200)
  async deleteTag(@Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.taxonomy.deleteTag(id);
  }
}
