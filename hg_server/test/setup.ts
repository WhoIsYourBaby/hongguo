/**
 * 测试环境的全局初始化。**顺序不能变**。
 */

// ① 必须先加载 .env ——
//    `common/throttle.ts` 在**模块加载时**读取限流阈值，
//    e2e 配置里的 env 覆盖要生效，dotenv 必须先跑完。
import 'dotenv/config';

// ② reflect-metadata 必须在任何用到装饰器的模块之前加载 ——
//    class-validator / class-transformer 的 @Type() 依赖它读元数据，
//    而单元测试不经过 NestJS 启动流程，得自己引入。
import 'reflect-metadata';
