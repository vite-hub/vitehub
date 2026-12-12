DROP TABLE `console_mcp_connections`;--> statement-breakpoint
CREATE TABLE `console_mcp_connections` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`sealed` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_console_mcp_connections_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `console_mcp_connections_owner_idx` ON `console_mcp_connections` (`user_id`);
