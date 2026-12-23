---
title: Search limits and errors
description: Which words a query finds, what a rebuild does during writes, and every SEARCH diagnostic code.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

## Limits

- Search matches the start of words, not the middle. `edi` finds "editor", `ditor` does not.
- Only the last word of a query can be the start of a word. The other words must be whole words.
- Symbols do not count, and a query uses its first ten words. A query without letters or digits gives no rows.
- There is no stemming and no synonyms: `post` finds "posts" as the start of a word, but `posts` does not find "post".
- Case and the accents of Latin letters do not count. In other scripts, such as Cyrillic, Greek, Japanese, Hindi, and Arabic, the marks are part of the word.
- An index has at most four fields. A word longer than 500 characters is not indexed.
- On Postgres, a `tsvector` holds at most 1,048,575 bytes. Each different word costs its UTF-8 bytes and 3 bytes more, and each place of a word costs 2 bytes, for at most 256 places of one word. `put()` indexes the words of an entry in order until this limit, so the row saves and the later words of a very long text are not found. The snippet reads the first 100,000 characters of each field. SQLite has no such limit.
- SQLite and Postgres can fold the case of a few letters differently, such as Cherokee and Georgian Mtavruli capitals, because the Unicode tables of FTS5 are older.
- `score` compares rows of one query. Do not compare scores of two queries, or of SQLite and Postgres. On SQLite, a row with a word many times in its last field can come before a row with the word once in its first field. On Postgres, the first field wins.
- A row that the app deletes during a rebuild, after the rebuild read its page, can stay in the index until the next rebuild. Your query joins the index to your table, so the row does not come back.
- On Postgres, a row that the app writes in a transaction that starts before a rebuild and ends after the rebuild read its page can lose its entry. The next rebuild adds it again.

## Handle errors

`put()`, `remove()`, and `match()` build statements and throw when their input is wrong. The Database errors come from your own `db.batch()` and query. The operations return `[error, data]`. Errors in `server/search/` stop the build.

## Diagnostics

| Code | When |
| --- | --- |
| [`SEARCH_DATABASE_FAILED`](/docs/search/diagnostics/search_database_failed) | The Database did not answer an operation, for example because the Search tables are missing. |
| [`SEARCH_DATABASE_OFF`](/docs/search/diagnostics/search_database_off) | The app has `server/search/` and `database: false`. |
| [`SEARCH_DEFINITION_INVALID`](/docs/search/diagnostics/search_definition_invalid) | A file of `server/search/` has a wrong name, field list, or `rows`. |
| [`SEARCH_INDEX_UNKNOWN`](/docs/search/diagnostics/search_index_unknown) | No index has this name. |
| [`SEARCH_NOT_INSTALLED`](/docs/search/diagnostics/search_not_installed) | Code calls Search before the app installs it. |
| [`SEARCH_ROW_INVALID`](/docs/search/diagnostics/search_row_invalid) | `put()`, `remove()`, or `match()` got a wrong id, field, or query. |
| [`SEARCH_ROWS_INVALID`](/docs/search/diagnostics/search_rows_invalid) | `rows()` failed, gave a row two times, or gave too many rows during a rebuild. |
