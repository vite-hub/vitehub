-- One FTS5 table holds the text of every index. `idx` is the index name; it is not tokenized.
CREATE VIRTUAL TABLE `vitehub_search` USING fts5(`idx` UNINDEXED, `f0`, `f1`, `f2`, `f3`, tokenize = 'unicode61 remove_diacritics 2 categories ''L* N* Co M*''');
-- Maps each (index, id) to the rowid of its FTS5 row. AUTOINCREMENT never gives a rowid two times. `seen` is the number
-- of the last rebuild that found the id in rows().
CREATE TABLE `vitehub_search_rows` (`row` integer PRIMARY KEY AUTOINCREMENT, `idx` text NOT NULL, `id` text NOT NULL, `seen` integer NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX `vitehub_search_rows_idx_id` ON `vitehub_search_rows` (`idx`, `id`);
CREATE INDEX IF NOT EXISTS `vitehub_search_rows_idx_seen_row` ON `vitehub_search_rows` (`idx`, `seen`, `row`);
