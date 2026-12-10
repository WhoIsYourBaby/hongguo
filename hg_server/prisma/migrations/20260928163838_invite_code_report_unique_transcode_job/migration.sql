-- AlterTable
ALTER TABLE `user` ADD COLUMN `invite_code` VARCHAR(16) NULL,
    ADD COLUMN `invited_by` INTEGER NULL;

-- CreateTable
CREATE TABLE `transcode_job` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `episode_id` INTEGER NOT NULL,
    `source_key` VARCHAR(512) NOT NULL,
    `output_prefix` VARCHAR(512) NULL,
    `status` ENUM('PENDING', 'PROCESSING', 'SUCCESS', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `progress` INTEGER NOT NULL DEFAULT 0,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `error_message` TEXT NULL,
    `worker_id` VARCHAR(64) NULL,
    `started_at` DATETIME(3) NULL,
    `finished_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `transcode_job_status_created_at_idx`(`status`, `created_at`),
    INDEX `transcode_job_episode_id_idx`(`episode_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `report_reporter_id_target_type_target_id_key` ON `report`(`reporter_id`, `target_type`, `target_id`);

-- CreateIndex
CREATE UNIQUE INDEX `user_invite_code_key` ON `user`(`invite_code`);

-- AddForeignKey
ALTER TABLE `transcode_job` ADD CONSTRAINT `transcode_job_episode_id_fkey` FOREIGN KEY (`episode_id`) REFERENCES `drama_episode`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
