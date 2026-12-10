-- AlterTable
-- 剧级三档定价：VIP 免费截止集数（默认 0 = 关闭，存量剧行为不变）。
--
-- ⚠️ 本文件是**手写**的：远端数据库当时不可连，无法用
--    `prisma migrate diff --from-config-datasource` 生成。
--    写法对齐 `20261012160000_add_drama_vip_discount`，仅一条 ALTER TABLE。
ALTER TABLE `drama` ADD COLUMN `vip_free_episode_count` INTEGER NOT NULL DEFAULT 0;
