// Lead 一次性清理：删除 B3 联调时 agent 自建的探针用户及其关联行。
//
// ⚠️ 默认 **dry-run**：只用 `count()` 预览，**绝不调用 deleteMany**；
//    加 `--apply` 才在**一个事务里**真删。
// ⚠️ 三道守卫，防止误删真实数据：
//   1. 只匹配 `username` 以 `b3probe` 开头的用户
//   2. 匹配到的用户数必须**恰好等于 1**，否则中止
//   3. apply 前把预览到的行数与事务内实际删除数逐个比对，不一致就整单回滚
//
// 用法：
//   npx tsx scripts/cleanup-b3-probe.ts            # 预览
//   npx tsx scripts/cleanup-b3-probe.ts --apply    # 执行
import 'dotenv/config';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createPrismaAdapter } from '../src/prisma/prisma.adapter.js';

const apply = process.argv.includes('--apply');
const prisma = new PrismaClient({ adapter: createPrismaAdapter() });

const PREFIX = 'b3probe';

const users = await prisma.user.findMany({
  where: { username: { startsWith: PREFIX } },
  select: { id: true, username: true },
});

console.log(`\n=== B3 探针用户清理（${apply ? 'APPLY · 真删' : 'DRY-RUN · 只预览'}）===\n`);

// 守卫 2：必须恰好 1 个
if (users.length !== 1) {
  throw new Error(
    `守卫中止：匹配到 ${users.length} 个 ${PREFIX}* 用户（预期恰好 1）。` +
      `为避免误删，请手工核对后再跑。`,
  );
}

const userId = users[0].id;
console.log(`  目标：id=${userId}  username=${users[0].username}\n`);

// 按外键顺序：先子表后主表。每项给「预览计数」与「删除」两个函数。
const plan = [
  { name: 'coin_ledger', count: () => prisma.coinLedger.count({ where: { userId } }), del: (tx: typeof prisma) => tx.coinLedger.deleteMany({ where: { userId } }) },
  { name: 'episode_unlock', count: () => prisma.episodeUnlock.count({ where: { userId } }), del: (tx: typeof prisma) => tx.episodeUnlock.deleteMany({ where: { userId } }) },
  { name: 'vip_order', count: () => prisma.vipOrder.count({ where: { userId } }), del: (tx: typeof prisma) => tx.vipOrder.deleteMany({ where: { userId } }) },
  { name: 'coin_order', count: () => prisma.coinOrder.count({ where: { userId } }), del: (tx: typeof prisma) => tx.coinOrder.deleteMany({ where: { userId } }) },
  { name: 'coin_account', count: () => prisma.coinAccount.count({ where: { userId } }), del: (tx: typeof prisma) => tx.coinAccount.deleteMany({ where: { userId } }) },
  { name: 'user_device', count: () => prisma.userDevice.count({ where: { userId } }), del: (tx: typeof prisma) => tx.userDevice.deleteMany({ where: { userId } }) },
  { name: 'user', count: () => prisma.user.count({ where: { id: userId } }), del: (tx: typeof prisma) => tx.user.deleteMany({ where: { id: userId } }) },
];

// 预览（**只读**，绝不 write）
const preview: Array<[string, number]> = [];
for (const step of plan) {
  preview.push([step.name, await step.count()]);
}
console.log('  预览（只读，库未被修改）：');
for (const [name, n] of preview) console.log(`    ${name.padEnd(16)} ${n} 行`);

if (!apply) {
  console.log('\n  （dry-run 结束：未写任何数据。确认无误后加 --apply 执行）\n');
  await prisma.$disconnect();
  process.exit(0);
}

// 执行：一个事务，逐个删并校验行数
console.log('\n  执行中…');
await prisma.$transaction(async (tx) => {
  for (let i = 0; i < plan.length; i++) {
    const step = plan[i];
    const expected = preview[i][1];
    const res = await step.del(tx as typeof prisma);
    if (res.count !== expected) {
      // 抛错 → 整单回滚，不会留下删一半的状态
      throw new Error(
        `守卫中止：${step.name} 预期删 ${expected} 行、实际 ${res.count} 行 → 回滚`,
      );
    }
    console.log(`    ✅ ${step.name.padEnd(16)} 已删 ${res.count} 行`);
  }
});

// 复核
const left = await prisma.user.count({ where: { username: { startsWith: PREFIX } } });
console.log(`\n  复核：剩余 ${PREFIX}* 用户 = ${left}（应为 0）`);
if (left !== 0) throw new Error('清理后仍有残留');

console.log('\n  ✅ 清理完成\n');
await prisma.$disconnect();
