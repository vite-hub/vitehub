CREATE TABLE `console_member_apps` (
	`team_id` text NOT NULL,
	`user_id` text NOT NULL,
	`project_ids` text NOT NULL,
	CONSTRAINT `console_member_apps_pk` PRIMARY KEY(`team_id`, `user_id`),
	CONSTRAINT `fk_console_member_apps_team_id_organization_id_fk` FOREIGN KEY (`team_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_console_member_apps_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
