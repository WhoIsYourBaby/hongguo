import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '../generated/prisma/client.js';
import { createPrismaAdapter } from './prisma.adapter.js';

/**
 * Prisma 客户端封装。
 *
 * 事务统一用 this.$transaction()：金币扣费 + 解锁必须走事务，
 * 详见 WalletModule（并发重复解锁靠 EpisodeUnlock 的唯一索引兜底）。
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    // ⚠️ 事务超时默认值与 Prisma 原值保持一致（timeout 5s / maxWait 2s）；
    //    只有显式设置 `PRISMA_TX_TIMEOUT_MS` 时才放宽。它是**高延迟链路**的
    //    本地联调逃生口（如经隧道/代理连远端 MySQL，单次查询 RTT ~1s，
    //    5s 的多查询事务必然超时）。生产环境不要设置：长事务会长期占住连接。
    const rawTimeout = process.env['PRISMA_TX_TIMEOUT_MS'];
    const txTimeout = rawTimeout === undefined ? Number.NaN : Number.parseInt(rawTimeout, 10);
    super({
      adapter: createPrismaAdapter(),
      ...(Number.isFinite(txTimeout) && txTimeout > 0
        ? {
            transactionOptions: {
              timeout: txTimeout,
              maxWait: Math.min(txTimeout, 30_000),
            },
          }
        : {}),
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Prisma 已连接数据库');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Prisma 已断开数据库连接');
  }
}
