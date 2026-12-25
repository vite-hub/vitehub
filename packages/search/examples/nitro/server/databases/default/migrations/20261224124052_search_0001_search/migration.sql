CREATE VIRTUAL TABLE `vitehub_search` USING fts5(`idx` UNINDEXED, `f0`, `f1`, `f2`, `f3`, tokenize = 'unicode61 remove_diacritics 2 categories ''L* N* Co M*''');
--> statement-breakpoint
CREATE TABLE `vitehub_search_rows` (`row` integer PRIMARY KEY AUTOINCREMENT, `idx` text NOT NULL, `id` text NOT NULL, `seen` integer NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE UNIQUE INDEX `vitehub_search_rows_idx_id` ON `vitehub_search_rows` (`idx`, `id`);
