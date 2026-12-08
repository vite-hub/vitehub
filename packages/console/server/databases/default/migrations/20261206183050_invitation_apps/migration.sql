CREATE TABLE `console_invitation_apps` (
	`invitation_id` text PRIMARY KEY,
	`project_ids` text NOT NULL,
	CONSTRAINT `fk_console_invitation_apps_invitation_id_invitation_id_fk` FOREIGN KEY (`invitation_id`) REFERENCES `invitation`(`id`) ON DELETE CASCADE
);
