// Lead 一次性清理：删掉 e2e spec 因 afterAll 外键失败留下的自建数据。
//
// ⚠️ 默认 dry-run（只 count，不写库）；`--apply` 才在一个事务里真删。
// ⚠️ 守卫：只匹配**测试数据命名**，且删完必须残留为 0。
//
// 用法：npx tsx scripts/cleanup-e2e-leftovers.ts [--apply]
import 'dotenv/config';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createPrismaAdapter } from '../src/prisma/prisma.adapter.js';
import { assertTestDataAllowed } from './_test-data-guard.js';

const apply = process.argv.includes('--apply');
if (apply) assertTestDataAllowed('cleanup-e2e-leftovers');
const prisma = new PrismaClient({ adapter: createPrismaAdapter() });

// 只为这几个 spec 造过数据，命名可判别；**刻意不用「所有非 4485」这种宽条件**
// ⚠️ 标记**不要写死某一轮的后缀**（第一版写了 `muwhejs3`，结果下一轮的 `muwn5g71` 全漏了）。
//    search spec 的 4 部剧标题形如「搜测<sfx>」「搜测<sfx>甲」「乙搜测<sfx>」「丙剧<sfx>」——
//    注意「丙剧」不含「搜测」，必须单独列。
const DRAMA_TITLE_MARKERS = ['c06 e2e 临时剧', '搜测', '丙剧', 'E2E 剧'];
const USER_PREFIXES = ['c06_e2e_', 'search_e2e_', 'account_e2e_'];

const dramas = await prisma.drama.findMany({
  where: { OR: DRAMA_TITLE_MARKERS.map((m) => ({ title: { contains: m } })) },
  select: { id: true, title: true },
});
const users = await prisma.user.findMany({
  where: { OR: USER_PREFIXES.map((p) => ({ username: { startsWith: p } })) },
  select: { id: true, username: true },
});
const dramaIds = dramas.map((d) => d.id);
const userIds = users.map((u) => u.id);
const episodeIds = dramaIds.length
  ? (
      await prisma.dramaEpisode.findMany({
        where: { dramaId: { in: dramaIds } },
        select: { id: true },
      })
    ).map((e) => e.id)
  : [];

console.log(
  `\n=== e2e 残留清理（${apply ? 'APPLY · 真删' : 'DRY-RUN · 只预览'}）===\n`,
);
console.log(
  `  自建剧 ${dramas.length} 部: ${dramas.map((d) => d.id).join(', ')}`,
);
console.log(`  自建集 ${episodeIds.length} 个`);
console.log(
  `  自建用户 ${users.length} 个: ${users.map((u) => u.id).join(', ')}\n`,
);

// 守卫：不认识的格局就中止（防条件写错误删生产数据）
if (dramas.length === 0 && users.length === 0) {
  console.log('  没有残留，无需清理。\n');
  await prisma.$disconnect();
  process.exit(0);
}
if (dramaIds.includes(4485))
  throw new Error('守卫中止：命中生产剧 4485，条件写错了');
if (userIds.some((id) => [301, 302, 303].includes(id)))
  throw new Error('守卫中止：命中 fixture 用户，条件写错了');

const plan = [
  [
    'commentLike（按用户）',
    () => prisma.commentLike.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'commentLike（按集）',
    () =>
      prisma.commentLike.count({
        where: { comment: { episodeId: { in: episodeIds } } },
      }),
  ],
  [
    'comment（按用户）',
    () => prisma.comment.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'comment（按集）',
    () => prisma.comment.count({ where: { episodeId: { in: episodeIds } } }),
  ],
  [
    'userLike（按用户）',
    () => prisma.userLike.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'userLike（按集）',
    () => prisma.userLike.count({ where: { episodeId: { in: episodeIds } } }),
  ],
  [
    'userFavorite（按用户）',
    () => prisma.userFavorite.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'userFavorite（按剧）',
    () => prisma.userFavorite.count({ where: { dramaId: { in: dramaIds } } }),
  ],
  [
    'report',
    () => prisma.report.count({ where: { reporterId: { in: userIds } } }),
  ],
  [
    'coinLedger',
    () => prisma.coinLedger.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'episodeUnlock',
    () => prisma.episodeUnlock.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'vipOrder',
    () => prisma.vipOrder.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'coinOrder',
    () => prisma.coinOrder.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'coinAccount',
    () => prisma.coinAccount.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'userDevice',
    () => prisma.userDevice.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'searchHistory',
    () => prisma.searchHistory.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'playHistory',
    () => prisma.playHistory.count({ where: { userId: { in: userIds } } }),
  ],
  [
    'dramaEpisode',
    () => prisma.dramaEpisode.count({ where: { id: { in: episodeIds } } }),
  ],
  ['drama', () => prisma.drama.count({ where: { id: { in: dramaIds } } })],
  ['user', () => prisma.user.count({ where: { id: { in: userIds } } })],
] as const;

console.log('  预览（只读）:');
for (const [name, fn] of plan) {
  const n = await fn();
  if (n > 0) console.log(`    ${name.padEnd(28)} ${n}`);
}

if (!apply) {
  console.log('\n  （dry-run 结束：未写任何数据。确认后加 --apply）\n');
  await prisma.$disconnect();
  process.exit(0);
}

console.log('\n  执行中…');
await prisma.$transaction(async (tx) => {
  await tx.commentLike.deleteMany({ where: { userId: { in: userIds } } });
  await tx.commentLike.deleteMany({
    where: { comment: { episodeId: { in: episodeIds } } },
  });
  await tx.comment.deleteMany({ where: { userId: { in: userIds } } });
  await tx.comment.deleteMany({ where: { episodeId: { in: episodeIds } } });
  await tx.userLike.deleteMany({ where: { userId: { in: userIds } } });
  await tx.userLike.deleteMany({ where: { episodeId: { in: episodeIds } } });
  await tx.userFavorite.deleteMany({ where: { userId: { in: userIds } } });
  await tx.userFavorite.deleteMany({ where: { dramaId: { in: dramaIds } } });
  await tx.report.deleteMany({ where: { reporterId: { in: userIds } } });
  await tx.coinLedger.deleteMany({ where: { userId: { in: userIds } } });
  await tx.episodeUnlock.deleteMany({ where: { userId: { in: userIds } } });
  await tx.vipOrder.deleteMany({ where: { userId: { in: userIds } } });
  await tx.coinOrder.deleteMany({ where: { userId: { in: userIds } } });
  await tx.coinAccount.deleteMany({ where: { userId: { in: userIds } } });
  await tx.userDevice.deleteMany({ where: { userId: { in: userIds } } });
  await tx.searchHistory.deleteMany({ where: { userId: { in: userIds } } });
  await tx.playHistory.deleteMany({ where: { userId: { in: userIds } } });
  // ⚠️ 只有 `drama_tag` 是中间表；`category` 是 `drama.categoryId` 的 to-one 关系，
  //    **没有** `drama_category` 表（第一次写错表名，事务整体回滚了 —— 正好证明它是原子的）。
  await tx.$executeRawUnsafe(
    `DELETE FROM drama_tag WHERE drama_id IN (${dramaIds.join(',') || 0})`,
  );
  await tx.dramaEpisode.deleteMany({ where: { id: { in: episodeIds } } });
  await tx.drama.deleteMany({ where: { id: { in: dramaIds } } });
  await tx.user.deleteMany({ where: { id: { in: userIds } } });
});

// 复核
const leftDramas = await prisma.drama.count({
  where: { id: { in: dramaIds } },
});
const leftUsers = await prisma.user.count({ where: { id: { in: userIds } } });
const visible = await prisma.drama.count({
  where: { shelfStatus: 'ONLINE', auditStatus: 'APPROVED' },
});
console.log(`  复核：残留剧=${leftDramas} 残留用户=${leftUsers}（都应为 0）`);
console.log(`  现网可见剧数 = ${visible}（应回到 1）`);
if (leftDramas !== 0 || leftUsers !== 0) throw new Error('清理不彻底');
console.log('\n  ✅ 清理完成\n');

await prisma.$disconnect();
