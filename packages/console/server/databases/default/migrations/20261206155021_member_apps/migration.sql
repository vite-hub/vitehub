CREATE TABLE `console_member_apps` (
	`member_id` text NOT NULL,
	`project_ids` text NOT NULL,
	CONSTRAINT `console_member_apps_pk` PRIMARY KEY(`member_id`),
	CONSTRAINT `fk_console_member_apps_member_id_member_id_fk` FOREIGN KEY (`member_id`) REFERENCES `member`(`id`) ON DELETE CASCADE
);
