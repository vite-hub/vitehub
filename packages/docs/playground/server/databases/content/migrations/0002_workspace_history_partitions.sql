CREATE TABLE `workspace_history_partitions` (
	`parent` text NOT NULL,
	`partition` text NOT NULL,
	`workspace` text NOT NULL,
	PRIMARY KEY(`parent`, `partition`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_history_partitions_workspace_unique` ON `workspace_history_partitions` (`workspace`);