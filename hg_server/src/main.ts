// ⚠️ 必须是**第一个** import —— 见下方说明
import 'dotenv/config';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module.js';
import { GLOBAL_PREFIX } from './common/auth/request-end.js';
import { assertProductionConfig, configureApp } from './bootstrap.js';

const logger = new Logger('Bootstrap');

async function bootstrap(): Promise<void> {
  assertProductionConfig();

  const app = await NestFactory.create(AppModule);
  configureApp(app);

  const port = Number.parseInt(process.env['PORT'] ?? '3200', 10);
  await app.listen(port);

  logger.log(`服务已启动：http://localhost:${port}/${GLOBAL_PREFIX}`);
  logger.log(`C 端接口前缀：/${GLOBAL_PREFIX}/user/*`);
  logger.log(`B 端接口前缀：/${GLOBAL_PREFIX}/admin/*`);
}

// ⚠️ 必须自己接住 —— `void bootstrap()` 的 promise 无人 await，
//    启动期异常（配置缺失、端口占用、数据库连不上）会变成
//    **unhandledRejection**：Node 默认打印后继续以 0 退出，
//    容器编排会以为「起过了又停了」而不是「起失败了」，反复重启却不告警。
bootstrap().catch((error: unknown) => {
  logger.error('启动失败，进程退出', error instanceof Error ? error.stack : error);
  process.exit(1);
});
