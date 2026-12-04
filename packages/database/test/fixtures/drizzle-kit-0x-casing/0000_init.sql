CREATE TABLE `posts` (
	`id` integer PRIMARY KEY NOT NULL,
	`author_id` integer NOT NULL,
	`post_title` text,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `posts_author_idx` ON `posts` (`author_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`email_address` text NOT NULL,
	`legacyId` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_emailAddress_unique` ON `users` (`email_address`);