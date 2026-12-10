/**
 * S0-1 一次性脚本：恢复超管的可用凭据。
 *
 * 背景（为什么需要它）——`prisma/seed.ts` 里的初始密码曾失效过：
 *   1. seed 建超管时 `password_changed_at = NULL`；
 *   2. 服务端把 `NULL` 当「还在用初始密码」→ 首次登录强制改密（`admin-auth.service.ts`）；
 *   3. 有人在 2026-10-02 完成了那次改密，库里 `password_changed_at` 已是该日期；
 *   4. seed 对**已存在**的超管「刻意不更新任何字段」→ 重跑 seed 恢复不了。
 *
 * 另两条路也都走不通：
 *   - `PUT /api/admin/auth/password` 要求 `oldPassword`，只能改当前登录者自己的密码 → 死循环；
 *   - `PUT /api/admin/account/admins/:id/password` 同样受类级 `SUPER_ADMIN` 守卫 → 仍需超管会话。
 *
 * ⚠️ **本脚本写生产远程库。**
 *   - **默认 dry-run**：只 SELECT 并打印将要变更的内容，不做任何写入；
 *   - 必须显式 `--apply` 才会 UPDATE；
 *   - 密码只从命令行 / 环境变量取，**绝不写进仓库**。
 *
 * 用法：
 *   npx tsx scripts/restore-super-admin.ts                    # dry-run，只看
 *   npx tsx scripts/restore-super-admin.ts --apply --password='xxx'
 *   NEW_SUPER_ADMIN_PASSWORD='xxx' npx tsx scripts/restore-super-admin.ts --apply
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

/** 与 `bootstrap-super-admin.ts` 保持一致（用户名不是秘密） */
const SUPER_ADMIN_USERNAME = 'superadmin';

function readArg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const password =
    readArg('password') ?? process.env['NEW_SUPER_ADMIN_PASSWORD'] ?? '';

  console.log(
    `\n=== S0-1 恢复超管凭据（${apply ? '⚠️ APPLY 模式' : 'DRY-RUN 模式'}）===\n`,
  );

  // ① 预览：只读。打印前先确认确实是目标账号
  const target = await prisma.adminUser.findUnique({
    where: { username: SUPER_ADMIN_USERNAME },
    select: {
      id: true,
      username: true,
      nickname: true,
      role: true,
      status: true,
      passwordChangedAt: true,
      lastLoginAt: true,
      createdAt: true,
    },
  });

  if (!target) {
    console.error(
      `✗ 找不到超管 ${SUPER_ADMIN_USERNAME} —— 先跑 \`npm run seed\` 再回来。`,
    );
    process.exitCode = 1;
    return;
  }

  console.log('将要变更的账号（仅此一行）：');
  console.table({
    id: target.id,
    username: target.username,
    nickname: target.nickname,
    role: target.role,
    status: target.status,
    passwordChangedAt: target.passwordChangedAt?.toISOString() ?? 'NULL',
    lastLoginAt: target.lastLoginAt?.toISOString() ?? '（从未登录过）',
    createdAt: target.createdAt.toISOString(),
  });

  console.log('\n变更内容：');
  console.log('  · password_hash      → bcrypt(新密码, 10)');
  console.log('  · password_changed_at → NULL（保持「首登强制改密」语义）');
  console.log('  · 其余字段（role/status/nickname）一律不动');

  // ② 安全闸门：非超管拒绝动（防止用户名被改成别的角色）
  if (target.role !== 'SUPER_ADMIN') {
    console.error(
      `\n✗ 拒绝执行：该账号 role=${target.role}，不是 SUPER_ADMIN。`,
    );
    process.exitCode = 1;
    return;
  }

  if (!apply) {
    console.log('\n✓ DRY-RUN 结束，未写入任何数据。');
    console.log(
      '  确认无误后执行：npx tsx scripts/restore-super-admin.ts --apply --password=<新密码>\n',
    );
    return;
  }

  // ③ 写入分支的校验
  if (!password) {
    console.error(
      '\n✗ APPLY 模式必须提供密码：--password=<新密码> 或 NEW_SUPER_ADMIN_PASSWORD。',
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
  const result = await prisma.adminUser.updateMany({
    where: { username: SUPER_ADMIN_USERNAME },
    // 刻意只写这两列：保护 role/status/nickname 不被脚本顺带改坏
    data: { passwordHash, passwordChangedAt: null },
  });

  console.log(`\n✓ 更新行数 = ${result.count}（必须为 1）`);
  if (result.count !== 1) {
    console.error('✗ 影响行数不是 1，请手工核查！');
    process.exitCode = 1;
    return;
  }

  console.log('\n下一步验证：');
  console.log('  1) POST /api/admin/auth/login 用新密码登录；');
  console.log(
    '  2) 首次登录会强制改密（password_changed_at 已置 NULL），这是**预期行为**；',
  );
  console.log(
    '  3) 改密后用新密码调用 PUT /api/admin/content/dramas/4485/shelf（目标值 ONLINE，幂等）。\n',
  );
}

main()
  .catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
