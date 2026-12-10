import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { CommonModule } from '../../../common/common.module.js';
import { CommentTransitionService } from '../../../common/comment/comment-transition.service.js';
import { SensitiveWordService } from '../../../common/config/sensitive-word.service.js';
import { PrismaModule } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AdminContentService } from '../content/admin-content.service.js';
import { AdminInteractionController } from './admin-interaction.controller.js';
import { AdminInteractionModule } from './admin-interaction.module.js';
import { AdminInteractionService } from './admin-interaction.service.js';

/**
 * `AdminInteractionModule` 的**装配冒烟测试**（不连库）。
 *
 * ⚠️ 为什么单写一条：`AdminInteractionModule` 的骨架由 Lead 落位、文件里有三个
 *    ⚠️ 注释强调「路径与类名是实现契约」，而 e2e（唯一能真启动应用的测试）**不在
 *    `npm test` 里**。一旦这里忘了把 controller/service 挂上、或忘了
 *    `imports: [AdminContentModule]`，`AdminInteractionService` 注入
 *    `AdminContentService` 会直接 `Nest can't resolve dependencies` ——
 *    那是个「整个后台起不来」级别的故障，不该只在 e2e 里才被发现。
 *
 * `PrismaService` 用替身（`sensitiveWord.findMany` 返回空词库），
 * 这样 `SensitiveWordService.onModuleInit` 也不会真的查库。
 */
describe('AdminInteractionModule · 装配', () => {
  it('能装配出 controller / service，并复用 b03 的 AdminContentService 与共享服务', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, AdminInteractionModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        sensitiveWord: { findMany: async () => [] },
      })
      .compile();

    expect(moduleRef.get(AdminInteractionController)).toBeInstanceOf(AdminInteractionController);

    const service = moduleRef.get(AdminInteractionService);
    expect(service).toBeInstanceOf(AdminInteractionService);
    // ⚠️ `OFFLINE_DRAMA` 复用 b03 的下架逻辑：这条依赖必须能解析出来
    expect(moduleRef.get(AdminContentService)).toBeInstanceOf(AdminContentService);
    expect(moduleRef.get(CommentTransitionService)).toBeInstanceOf(CommentTransitionService);
    expect(moduleRef.get(SensitiveWordService)).toBeInstanceOf(SensitiveWordService);

    // 生命周期钩子也不能炸（onModuleInit 会加载词库缓存）
    await moduleRef.init();
    await moduleRef.close();
  });
});
