/**
 * 恢复 `hg_admin` 端到端测试的**夹具账号**（`tests/e2e/README.md` 第 112–113 行登记的那两个）。
 *
 * ⚠️ 为什么要单独有这个脚本：
 *   `hg_admin` 的 e2e **不自己创建**这两个账号，只切它们的启用/禁用状态
 *   （`audit.mjs` 调 `setAccountStatus`，`preview.mjs` 直接登录）。所以它们一旦不在，
 *   那三套 e2e 会在登录那一步全挂 —— 而报错是「账号或密码错误」，看不出是夹具缺失。
 *
 *   2026-10-09 的教训：清理「残留测试账号」时按「库里没有外键引用」判断，
 *   把 `PermTest_331244` / `AuditTest_621971` 一起删了 —— **引用检查漏了 e2e 这一侧**。
 *   同类清理请照 `cleanup-e2e-leftovers.ts` 的纪律：**窄前缀 + 只匹配已知 spec 的命名**，
 *   并且先 grep 一遍 `tests/e2e/` 的默认账号再动手。
 *
 * ⚠️ 本脚本**直接写 `admin_user`**（bcrypt + `passwordChangedAt`），不是走接口：
 *   重建账号的接口 `POST /api/admin/account/admins` 是**超管专属**，而夹具要在
 *   「没有可用超管」时也能恢复。
 *
 * 默认 dry-run；`--apply` 才写。
 *
 * 用法：
 *   npx tsx scripts/restore-e2e-fixture-admins.ts
 *   npx tsx scripts/restore-e2e-fixture-admins.ts --apply
 */
import 'dotenv/config';

import bcrypt from 'bcryptjs';

import { BCRYPT_ROUNDS } from '../src/common/constants/password-policy.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import type { AdminRole } from '../src/generated/prisma/enums.js';
import { createPrismaAdapter } from '../src/prisma/prisma.adapter.js';

const prisma = new PrismaClient({ adapter: createPrismaAdapter() });
const APPLY = process.argv.includes('--apply');

/** 与 `hg_admin/tests/e2e/lib.mjs:55-59` 的默认值逐字一致（也可用 HG_* 环境变量覆盖） */
const FIXTURES: Array<{ username: string; role: AdminRole; password: string; nickname: string }> = [
  {
    username: process.env.HG_CREATOR_USER ?? 'PermTest_331244',
    role: 'CREATOR',
    password: process.env.HG_CREATOR_PASS ?? 'Test12345',
    nickname: 'e2e 夹具 · 创作者',
  },
  {
    username: process.env.HG_AUDITOR_USER ?? 'AuditTest_621971',
    role: 'ADMIN',
    password: process.env.HG_AUDITOR_PASS ?? 'Test12345',
    nickname: 'e2e 夹具 · 审核员',
  },
];

async function main() {
  console.log(`\n=== 恢复 hg_admin e2e 夹具账号（${APPLY ? 'APPLY' : 'DRY-RUN'}）===\n`);
  for (const f of FIXTURES) {
    const existing = await prisma.adminUser.findUnique({
      where: { username: f.username },
      select: { id: true, role: true, status: true },
    });
    if (existing) {
      console.log(
        `  [SKIP] ${f.username} 已存在（id=${existing.id} role=${existing.role} status=${existing.status}）—— 不动它，避免覆盖别人改过的口令`,
      );
      continue;
    }
    console.log(`  [${APPLY ? 'CREATE' : 'PLAN'}] ${f.username}  role=${f.role}  nickname=${f.nickname}`);
    if (!APPLY) continue;
    const passwordHash = await bcrypt.hash(f.password, BCRYPT_ROUNDS);
    const created = await prisma.adminUser.create({
      data: {
        username: f.username,
        passwordHash,
        nickname: f.nickname,
        role: f.role,
        status: 'ACTIVE',
        // 夹具不是「初始密码待改」场景：置为已改，避免 mustChangePassword 干扰 e2e 断言
        passwordChangedAt: new Date(),
      },
      select: { id: true },
    });
    console.log(`           → created id=${created.id}`);
  }
  console.log(APPLY ? '\n✓ 完成。' : '\n(dry-run 结束；加 --apply 才写)');
}

await main().finally(() => prisma.$disconnect());
