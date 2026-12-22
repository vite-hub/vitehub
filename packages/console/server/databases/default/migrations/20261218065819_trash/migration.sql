CREATE TABLE `console_archived_teams` (
	`team_id` text PRIMARY KEY,
	`archived_at` integer NOT NULL,
	`archived_by` text NOT NULL,
	CONSTRAINT `fk_console_archived_teams_team_id_organization_id_fk` FOREIGN KEY (`team_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `console_projects` ADD `archived_at` integer;--> statement-breakpoint
ALTER TABLE `console_projects` ADD `archived_by` text;