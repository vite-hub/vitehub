CREATE INDEX `console_api_keys_team_idx` ON `console_api_keys` (`team_id`);
--> statement-breakpoint
CREATE INDEX `console_comment_sessions_grant_idx` ON `console_comment_sessions` (`grant_id`);
--> statement-breakpoint
CREATE INDEX `console_comment_sessions_user_idx` ON `console_comment_sessions` (`user_id`);
--> statement-breakpoint
CREATE INDEX `console_projects_public_key_idx` ON `console_projects` (`public_key`);
--> statement-breakpoint
CREATE INDEX `console_projects_url_idx` ON `console_projects` (`url`);
--> statement-breakpoint
CREATE INDEX `console_site_grants_user_idx` ON `console_site_grants` (`user_id`);
--> statement-breakpoint
CREATE INDEX `console_site_links_user_idx` ON `console_site_links` (`user_id`);
