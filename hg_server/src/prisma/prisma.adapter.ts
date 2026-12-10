import { PrismaMariaDb } from '@prisma/adapter-mariadb';

/**
 * Prisma 7 起，客户端不再内置查询引擎，必须显式提供 driver adapter。
 * MySQL 走 MariaDB 驱动（协议兼容），连接串格式形如：
 *   mysql://user:password@host:3306/dbname
 *
 * PrismaService 与 prisma/seed.ts 共用此工厂，避免两处各写一份。
 */
export function createPrismaAdapter(
  url: string | undefined = process.env['DATABASE_URL'],
): PrismaMariaDb {
  if (!url) {
    throw new Error(
      'DATABASE_URL 未配置。请复制 .env.example 为 .env 并填入 MySQL 连接串。',
    );
  }

  return new PrismaMariaDb(url);
}
