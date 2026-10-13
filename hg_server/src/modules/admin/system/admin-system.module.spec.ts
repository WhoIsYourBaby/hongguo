import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { CommonModule } from '../../../common/common.module.js';
import { SysConfigService } from '../../../common/config/sys-config.service.js';
import { PrismaModule } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AdminSystemController } from './admin-system.controller.js';
import { AdminSystemModule } from './admin-system.module.js';
import { AdminSystemService } from './admin-system.service.js';

/**
 * `AdminSystemModule` 的**装配冒烟测试**（不连库）。
 *
 * ⚠️ 为什么单写一条：e2e（唯一能真启动应用的测试）**不在 `pnpm test` 里**，
 * 而「controller / service 忘了挂进模块」或「忘了依赖 `@Global` 的
 * `CommonModule`」的后果是 `Nest can't resolve dependencies` —— 整个后台
 * **起不来**级别。`SysConfigService` 是全局的，但它 `onModuleInit` 会查库，
 * 所以这里用替身喂一个空配置表。
 */
describe('AdminSystemModule · 装配', () => {
  it('能装配出 controller / service，并复用全局的 SysConfigService', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, AdminSystemModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        sysConfig: { findMany: async () => [] },
      })
      .compile();

    expect(moduleRef.get(AdminSystemController)).toBeInstanceOf(
      AdminSystemController,
    );

    const service = moduleRef.get(AdminSystemService);
    expect(service).toBeInstanceOf(AdminSystemService);
    // 共享的配置服务必须真的注入进去了（不是各自 new 一个）
    expect(moduleRef.get(SysConfigService)).toBeInstanceOf(SysConfigService);

    await moduleRef.close();
  });
});
