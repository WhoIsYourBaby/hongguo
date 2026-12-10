/**
 * 首次部署 / 空库时创建超级管理员。**只创建，不覆盖**。
 *
 * - `pnpm seed` 只灌参考数据，不再创建任何账号；
 * - 密码只能从 CLI 或环境变量注入，仓库里不留默认值；
 * - 默认 dry-run，必须显式 `--apply` 才写；
 * - 已存在同名账号时不做任何修改（重置密码请用 `restore-super-admin.ts`）。
 *
 * 用法：
 *   npx tsx scripts/bootstrap-super-admin.ts
 *   BOOTSTRAP_SUPER_ADMIN_PASSWORD='<强密码>' npx tsx scripts/bootstrap-super-admin.ts --apply
 *   npx tsx scripts/bootstrap-super-admin.ts --apply --password='<强密码>'
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';

import {
  BCRYPT_ROUNDS,
  checkPassword,
  passwordProblemMessage,
} from '../src/common/constants/password-policy.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createPrismaAdapter } from '../src/prisma/prisma.adapter.js';

const prisma = new PrismaClient({ adapter: createPrismaAdapter() });

/** 用户名不是秘密；密码必须外部注入 */
const DEFAULT_USERNAME = 'superadmin';

function readArg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const username =
    readArg('username') ??
    process.env['BOOTSTRAP_SUPER_ADMIN_USERNAME'] ??
    DEFAULT_USERNAME;
  const password =
    readArg('password') ?? process.env['BOOTSTRAP_SUPER_ADMIN_PASSWORD'] ?? '';

  console.log(
    `\n=== 初始化超管账号（${apply ? '⚠️ APPLY 模式' : 'DRY-RUN 模式'}）===\n`,
  );
  console.log(`目标账号：${username}`);

  const existing = await prisma.adminUser.findUnique({
    where: { username },
    select: {
      id: true,
      role: true,
      status: true,
      passwordChangedAt: true,
    },
  });

  if (existing) {
    console.log(
      `  = 已存在（id=${existing.id} role=${existing.role} status=${existing.status}），` +
        '不修改任何字段。',
    );
    console.log('    如需重置密码，请使用 scripts/restore-super-admin.ts。');
    return;
  }

  console.log(
    '  [CREATE] 将创建 SUPER_ADMIN 账号，password_changed_at = NULL（首登强制改密）',
  );

  if (!apply) {
    console.log('\n✓ DRY-RUN 结束，未写入任何数据。');
    console.log(
      '  确认目标库后执行：BOOTSTRAP_SUPER_ADMIN_PASSWORD=<强密码> npx tsx scripts/bootstrap-super-admin.ts --apply\n',
    );
    return;
  }

  if (!password) {
    console.error(
      '\n✗ APPLY 模式必须提供密码：--password=<新密码> 或 BOOTSTRAP_SUPER_ADMIN_PASSWORD。',
    );
    process.exitCode = 1;
    return;
  }

  const problem = checkPassword(password);
  if (problem) {
    console.error(`\n✗ 密码强度不足：${passwordProblemMessage(problem)}。`);
    process.exitCode = 1;
    return;
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const created = await prisma.adminUser.create({
    data: {
      username,
      passwordHash,
      nickname: '超级管理员',
      role: 'SUPER_ADMIN',
      status: 'ACTIVE',
      passwordChangedAt: null,
      remark: '系统初始化创建',
    },
    select: { id: true },
  });

  console.log(`\n✓ 已创建超管 id=${created.id}。`);
  console.log('  请首次登录后立即修改密码。\n');
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
