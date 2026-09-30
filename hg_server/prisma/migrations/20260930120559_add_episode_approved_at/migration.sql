-- AlterTable
ALTER TABLE `drama_episode` ADD COLUMN `approved_at` DATETIME(3) NULL;

-- 回填（当前库为空，是 no-op；为将来在任何已有数据的库上应用而写）
--
-- ⚠️ 这是**近似值**：`approved_at` 的语义是「首次审核通过的时间」，
-- 而回填用的是 `updated_at`。对已过审的集来说两者通常相等（最后一次改动
-- 就是那次通过），但**不保证** —— 集过审后若又被改过（如被举报下架置
-- `audit_status = 'REJECTED'`），`updated_at` 会晚于真实通过时间。
--
-- 之所以接受这个近似：`approved_at` 的唯一用途是「这一集播出过吗」这个
-- 布尔判断（删除保护），时间精度不影响结论。
UPDATE `drama_episode`
   SET `approved_at` = `updated_at`
 WHERE `audit_status` = 'APPROVED'
   AND `approved_at` IS NULL;
