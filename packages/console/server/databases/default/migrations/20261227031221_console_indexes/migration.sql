CREATE INDEX `console_api_keys_team_idx` ON `console_api_keys` (`team_id`);--> statement-breakpoint
CREATE INDEX `console_comment_messages_author_created` ON `console_comment_messages` (`author_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `console_comment_sessions_grant_idx` ON `console_comment_sessions` (`grant_id`);--> statement-breakpoint
CREATE INDEX `console_comment_sessions_user_idx` ON `console_comment_sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `console_comment_threads_updated` ON `console_comment_threads` (`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `console_comment_threads_scope_updated` ON `console_comment_threads` (`scope`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `console_comment_threads_subject_updated` ON `console_comment_threads` (`subject_kind`,`subject_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `console_comment_threads_author_updated` ON `console_comment_threads` (`author_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `console_projects_public_key_idx` ON `console_projects` (`public_key`);--> statement-breakpoint
CREATE INDEX `console_projects_url_idx` ON `console_projects` (`url`);--> statement-breakpoint
CREATE INDEX `console_site_grants_link_idx` ON `console_site_grants` (`link_id`);--> statement-breakpoint
CREATE INDEX `console_site_grants_user_idx` ON `console_site_grants` (`user_id`);--> statement-breakpoint
CREATE INDEX `console_site_links_user_idx` ON `console_site_links` (`user_id`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_messages_author_created` ON `vitehub_comment_messages` (`author_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_updated` ON `vitehub_comment_threads` (`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_scope_updated` ON `vitehub_comment_threads` (`scope`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_subject_updated` ON `vitehub_comment_threads` (`subject_kind`,`subject_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_author_updated` ON `vitehub_comment_threads` (`author_id`,`updated_at`,`id`);