CREATE TABLE `vitehub_content_sessions` (
	`workspace` text NOT NULL,
	`collection` text NOT NULL,
	`document` text NOT NULL,
	`session` text NOT NULL,
	`user_id` text NOT NULL,
	`user_name` text,
	`user_image` text,
	`kind` text NOT NULL,
	`acquired_at` integer,
	`renewed_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`last_input_at` integer,
	CONSTRAINT `vitehub_content_sessions_pk` PRIMARY KEY(`workspace`, `collection`, `document`, `session`)
);
--> statement-breakpoint
CREATE TABLE `customers` (
	`id` text PRIMARY KEY,
	`email` text NOT NULL UNIQUE,
	`name` text NOT NULL,
	`company` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `feedback` (
	`id` text PRIMARY KEY,
	`customer_id` text NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`message` text NOT NULL,
	`topic` text DEFAULT 'question' NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`assignee_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vitehub_form_submissions` (
	`id` text PRIMARY KEY,
	`form` text NOT NULL,
	`data` text NOT NULL,
	`page` text,
	`anchor` text,
	`user` text,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vitehub_sync_changes` (
	`seq` integer PRIMARY KEY AUTOINCREMENT,
	`table_name` text NOT NULL,
	`key` text NOT NULL,
	`op` text NOT NULL,
	`row` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vitehub_sync_columns` (
	`table_name` text NOT NULL,
	`column` text NOT NULL,
	CONSTRAINT `vitehub_sync_columns_pk` PRIMARY KEY(`table_name`, `column`)
);
--> statement-breakpoint
CREATE TABLE `vitehub_sync_mutations` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`result` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vitehub_sync_state` (
	`table_name` text PRIMARY KEY,
	`floor` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vitehub_comment_counters` (
	`scope` text PRIMARY KEY,
	`next` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vitehub_comment_forge` (
	`id` text PRIMARY KEY,
	`thread_id` text,
	`repository` text NOT NULL,
	`pull_request` integer NOT NULL,
	`remote_id` text,
	`node_id` text,
	`url` text,
	`digest` text,
	`posted_as` text,
	`minimized` integer DEFAULT false NOT NULL,
	`error` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vitehub_comment_messages` (
	`id` text PRIMARY KEY,
	`thread_id` text NOT NULL,
	`body` text NOT NULL,
	`author_id` text NOT NULL,
	`author_name` text,
	`author_image` text,
	`actor` text,
	`mentions` text NOT NULL,
	`attachments` text NOT NULL,
	`created_at` integer NOT NULL,
	`edited_at` integer
);
--> statement-breakpoint
CREATE TABLE `vitehub_comment_threads` (
	`id` text PRIMARY KEY,
	`scope` text NOT NULL,
	`n` integer NOT NULL,
	`subject_kind` text NOT NULL,
	`subject_id` text NOT NULL,
	`anchor` text NOT NULL,
	`status` text NOT NULL,
	`resolved_by` text,
	`resolved_at` integer,
	`author_id` text NOT NULL,
	`author_name` text,
	`author_image` text,
	`actor` text,
	`metadata` text,
	`context` text,
	`revision` integer,
	`request_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vitehub_webhook_deliveries` (
	`id` text PRIMARY KEY,
	`webhook` text NOT NULL,
	`owner` text,
	`key` text,
	`event` text NOT NULL,
	`body` text NOT NULL,
	`revision` integer NOT NULL,
	`count` integer NOT NULL,
	`state` text NOT NULL,
	`attempts` integer NOT NULL,
	`last_status` integer,
	`last_error` text,
	`due_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`sent_at` integer
);
--> statement-breakpoint
CREATE TABLE `workspace_history_metadata` (
	`workspace` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	CONSTRAINT `workspace_history_metadata_pk` PRIMARY KEY(`workspace`, `key`)
);
--> statement-breakpoint
CREATE TABLE `workspace_history_objects` (
	`workspace` text NOT NULL,
	`digest` text NOT NULL,
	`size` integer NOT NULL,
	CONSTRAINT `workspace_history_objects_pk` PRIMARY KEY(`workspace`, `digest`)
);
--> statement-breakpoint
CREATE TABLE `workspace_history_refs` (
	`workspace` text NOT NULL,
	`ref` text NOT NULL,
	`head` text,
	`sequence` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `workspace_history_refs_pk` PRIMARY KEY(`workspace`, `ref`)
);
--> statement-breakpoint
CREATE TABLE `workspace_history_revisions` (
	`workspace` text NOT NULL,
	`id` text NOT NULL,
	`ref` text NOT NULL,
	`parent_id` text,
	`sequence` integer NOT NULL,
	`created_at` text NOT NULL,
	`message` text,
	`metadata` text,
	`files` integer NOT NULL,
	`bytes` integer NOT NULL,
	`entries` text NOT NULL,
	`committed` integer DEFAULT false NOT NULL,
	CONSTRAINT `workspace_history_revisions_pk` PRIMARY KEY(`workspace`, `id`)
);
--> statement-breakpoint
CREATE TABLE `workspace_history_workspaces` (
	`workspace` text PRIMARY KEY,
	`deleted` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `vitehub_content_sessions_expiry` ON `vitehub_content_sessions` (`workspace`,`expires_at`);--> statement-breakpoint
CREATE INDEX `feedback_customer_idx` ON `feedback` (`customer_id`);--> statement-breakpoint
CREATE INDEX `feedback_created_idx` ON `feedback` (`created_at`);--> statement-breakpoint
CREATE INDEX `vitehub_form_submissions_form` ON `vitehub_form_submissions` (`form`,`created_at`);--> statement-breakpoint
CREATE INDEX `vitehub_form_submissions_status` ON `vitehub_form_submissions` (`status`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `vitehub_sync_changes_put` ON `vitehub_sync_changes` (`table_name`,`key`) WHERE op = 'put';--> statement-breakpoint
CREATE INDEX `vitehub_sync_changes_seq` ON `vitehub_sync_changes` (`table_name`,`seq`);--> statement-breakpoint
CREATE INDEX `vitehub_sync_mutations_created` ON `vitehub_sync_mutations` (`created_at`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_forge_thread` ON `vitehub_comment_forge` (`thread_id`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_forge_pull_request` ON `vitehub_comment_forge` (`repository`,`pull_request`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_messages_thread` ON `vitehub_comment_messages` (`thread_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `vitehub_comment_threads_scope_n` ON `vitehub_comment_threads` (`scope`,`n`);--> statement-breakpoint
CREATE UNIQUE INDEX `vitehub_comment_threads_scope_request` ON `vitehub_comment_threads` (`scope`,`request_id`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_subject` ON `vitehub_comment_threads` (`subject_kind`,`subject_id`);--> statement-breakpoint
CREATE INDEX `vitehub_comment_threads_status` ON `vitehub_comment_threads` (`status`,`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `vitehub_webhook_deliveries_pending` ON `vitehub_webhook_deliveries` (`webhook`,`key`) WHERE state = 'pending';--> statement-breakpoint
CREATE INDEX `vitehub_webhook_deliveries_webhook` ON `vitehub_webhook_deliveries` (`webhook`,`created_at`);--> statement-breakpoint
CREATE INDEX `vitehub_webhook_deliveries_state` ON `vitehub_webhook_deliveries` (`state`,`due_at`);--> statement-breakpoint
CREATE INDEX `vitehub_webhook_deliveries_owner` ON `vitehub_webhook_deliveries` (`owner`,`created_at`,`id`) WHERE owner IS NOT NULL;--> statement-breakpoint
CREATE INDEX `workspace_history_timeline` ON `workspace_history_revisions` (`workspace`,`ref`,`committed`,`sequence`);