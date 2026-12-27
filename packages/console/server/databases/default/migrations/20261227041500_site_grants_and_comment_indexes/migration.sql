CREATE INDEX `vitehub_comment_threads_updated` ON `vitehub_comment_threads` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_scope_updated` ON `vitehub_comment_threads` (`scope`,`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_subject_updated` ON `vitehub_comment_threads` (`subject_kind`,`subject_id`,`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_scope_subject_updated` ON `vitehub_comment_threads` (`scope`,`subject_kind`,`subject_id`,`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_author_updated` ON `vitehub_comment_threads` (`author_id`,`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `vitehub_comment_messages_author_created` ON `vitehub_comment_messages` (`author_id`,`created_at`,`id`);
--> statement-breakpoint
CREATE INDEX `console_site_grants_link_idx` ON `console_site_grants` (`link_id`);
--> statement-breakpoint
CREATE INDEX `console_comment_threads_updated` ON `console_comment_threads` (`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `console_comment_threads_scope_updated` ON `console_comment_threads` (`scope`,`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `console_comment_threads_subject_updated` ON `console_comment_threads` (`subject_kind`,`subject_id`,`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `console_comment_threads_scope_subject_updated` ON `console_comment_threads` (`scope`,`subject_kind`,`subject_id`,`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `console_comment_threads_author_updated` ON `console_comment_threads` (`author_id`,`updated_at`,`id`);
--> statement-breakpoint
CREATE INDEX `console_comment_messages_author_created` ON `console_comment_messages` (`author_id`,`created_at`,`id`);
