CREATE TABLE `console_api_key_projects` (
	`key_id` text NOT NULL,
	`project_id` text NOT NULL,
	CONSTRAINT `console_api_key_projects_pk` PRIMARY KEY(`key_id`, `project_id`),
	CONSTRAINT `fk_console_api_key_projects_key_id_console_api_keys_id_fk` FOREIGN KEY (`key_id`) REFERENCES `console_api_keys`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_console_api_key_projects_project_id_console_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `console_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `console_invitation_projects` (
	`invitation_id` text NOT NULL,
	`project_id` text NOT NULL,
	`sections` text,
	CONSTRAINT `console_invitation_projects_pk` PRIMARY KEY(`invitation_id`, `project_id`),
	CONSTRAINT `fk_console_invitation_projects_invitation_id_console_invitation_apps_invitation_id_fk` FOREIGN KEY (`invitation_id`) REFERENCES `console_invitation_apps`(`invitation_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_console_invitation_projects_project_id_console_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `console_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `console_member_projects` (
	`member_id` text NOT NULL,
	`project_id` text NOT NULL,
	`sections` text,
	CONSTRAINT `console_member_projects_pk` PRIMARY KEY(`member_id`, `project_id`),
	CONSTRAINT `fk_console_member_projects_member_id_console_member_apps_member_id_fk` FOREIGN KEY (`member_id`) REFERENCES `console_member_apps`(`member_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_console_member_projects_project_id_console_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `console_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `console_api_keys` ADD `all_projects` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `console_api_key_projects_project_idx` ON `console_api_key_projects` (`project_id`);--> statement-breakpoint
CREATE INDEX `console_comment_messages_created` ON `console_comment_messages` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `console_comment_messages_attachments` ON `console_comment_messages` (`id`,`thread_id`,`attachments`) WHERE attachments <> '[]';--> statement-breakpoint
CREATE INDEX `console_comment_threads_resolved_by` ON `console_comment_threads` (`id`,`resolved_by`) WHERE resolved_by IS NOT NULL;--> statement-breakpoint
CREATE INDEX `console_invitation_projects_project_idx` ON `console_invitation_projects` (`project_id`);--> statement-breakpoint
CREATE INDEX `console_member_projects_project_idx` ON `console_member_projects` (`project_id`);--> statement-breakpoint
CREATE INDEX `invitation_inviterId_idx` ON `invitation` (`inviter_id`);--> statement-breakpoint
CREATE INDEX `invitation_email_status_idx` ON `invitation` (`email`,`status`);--> statement-breakpoint
CREATE INDEX `member_userId_organizationId_idx` ON `member` (`user_id`,`organization_id`);--> statement-breakpoint
CREATE INDEX `oauthClient_createdAt_idx` ON `oauth_client` (`created_at`);--> statement-breakpoint
CREATE INDEX `oauthConsent_userId_clientId_idx` ON `oauth_consent` (`user_id`,`client_id`);--> statement-breakpoint
CREATE INDEX `session_expiresAt_idx` ON `session` (`expires_at`);--> statement-breakpoint
CREATE INDEX `user_createdAt_idx` ON `user` (`created_at`);--> statement-breakpoint
CREATE INDEX `verification_expiresAt_idx` ON `verification` (`expires_at`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_messages_created` ON `vitehub_comment_messages` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_messages_attachments` ON `vitehub_comment_messages` (`id`,`thread_id`,`attachments`) WHERE attachments <> '[]';--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_resolved_by` ON `vitehub_comment_threads` (`id`,`resolved_by`) WHERE resolved_by IS NOT NULL;--> statement-breakpoint
UPDATE `console_api_keys` SET `all_projects` = true WHERE `project_ids` IS NULL;--> statement-breakpoint
INSERT INTO `console_api_key_projects` (`key_id`, `project_id`)
SELECT DISTINCT `console_api_keys`.`id`, `console_projects`.`id`
FROM `console_api_keys`
JOIN json_each(`console_api_keys`.`project_ids`) AS `listed`
JOIN `console_projects` ON `console_projects`.`id` = `listed`.`value` AND `console_projects`.`team_id` = `console_api_keys`.`team_id`;--> statement-breakpoint
INSERT INTO `console_member_projects` (`member_id`, `project_id`, `sections`)
SELECT DISTINCT `console_member_apps`.`member_id`, `console_projects`.`id`, `limits`.`value`
FROM `console_member_apps`
JOIN `member` ON `member`.`id` = `console_member_apps`.`member_id`
JOIN json_each(`console_member_apps`.`project_ids`) AS `listed`
JOIN `console_projects` ON `console_projects`.`id` = `listed`.`value` AND `console_projects`.`team_id` = `member`.`organization_id`
LEFT JOIN json_each(`console_member_apps`.`project_sections`) AS `limits` ON `limits`.`key` = `console_projects`.`id`;--> statement-breakpoint
INSERT INTO `console_invitation_projects` (`invitation_id`, `project_id`, `sections`)
SELECT DISTINCT `console_invitation_apps`.`invitation_id`, `console_projects`.`id`, `limits`.`value`
FROM `console_invitation_apps`
JOIN `invitation` ON `invitation`.`id` = `console_invitation_apps`.`invitation_id`
JOIN json_each(`console_invitation_apps`.`project_ids`) AS `listed`
JOIN `console_projects` ON `console_projects`.`id` = `listed`.`value` AND `console_projects`.`team_id` = `invitation`.`organization_id`
LEFT JOIN json_each(`console_invitation_apps`.`project_sections`) AS `limits` ON `limits`.`key` = `console_projects`.`id`;--> statement-breakpoint
UPDATE `console_member_apps` SET `write_every_app` = NULL WHERE json_array_length(`project_ids`) > 0;--> statement-breakpoint
UPDATE `console_invitation_apps` SET `write_every_app` = NULL WHERE json_array_length(`project_ids`) > 0;--> statement-breakpoint
ALTER TABLE `console_api_keys` DROP COLUMN `project_ids`;--> statement-breakpoint
ALTER TABLE `console_invitation_apps` DROP COLUMN `project_ids`;--> statement-breakpoint
ALTER TABLE `console_invitation_apps` DROP COLUMN `project_sections`;--> statement-breakpoint
ALTER TABLE `console_member_apps` DROP COLUMN `project_ids`;--> statement-breakpoint
ALTER TABLE `console_member_apps` DROP COLUMN `project_sections`;