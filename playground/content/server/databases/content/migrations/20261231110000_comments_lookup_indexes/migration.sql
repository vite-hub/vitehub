CREATE INDEX `vitehub_comment_threads_resolved_by` ON `vitehub_comment_threads` (`id`,`resolved_by`) WHERE resolved_by IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `vitehub_comment_messages_created` ON `vitehub_comment_messages` (`created_at`,`id`);
