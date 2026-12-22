CREATE TABLE `workspace_history_partitions` (
	`parent` text NOT NULL,
	`partition` text NOT NULL,
	`workspace` text NOT NULL UNIQUE,
	CONSTRAINT `workspace_history_partitions_pk` PRIMARY KEY(`parent`, `partition`)
);
