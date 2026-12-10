-- DropForeignKey
ALTER TABLE `transcode_job` DROP FOREIGN KEY `transcode_job_episode_id_fkey`;

-- AlterTable
ALTER TABLE `drama_episode` DROP COLUMN `transcode_status`,
    ADD COLUMN `media_status` ENUM('PENDING', 'UPLOADING', 'READY', 'INVALID') NOT NULL DEFAULT 'PENDING',
    ADD COLUMN `segment_count` INTEGER NOT NULL DEFAULT 0;

-- DropTable
DROP TABLE `transcode_job`;
