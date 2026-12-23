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
- An index has at most four fields. On Postgres, a word longer than 500 characters is not indexed. SQLite indexes it, so only SQLite finds it by its start.
- On Postgres, a `tsvector` holds at most 1,048,575 bytes. Each different word costs its UTF-8 bytes and 3 bytes more, and each place of a word costs 2 bytes, for at most 256 places of one word. `put()` indexes the words of an entry in order until this limit, so the row saves and the later words of a very long text are not found. The snippet reads the first 100,000 characters of each field.
- On D1, a [table row holds at most 2,000,000 bytes](https://developers.cloudflare.com/d1/platform/limits/). The index keeps the fields of an entry in one row, so a larger text fails the app's batch. Text that is in your D1 table already fits. If you keep the text in another place, such as Blob, give `put()` only its start, for example the first 100,000 characters of each field. SQLite and libSQL allow 1,000,000,000 bytes by default.
- On D1, a rebuild runs in one Worker invocation, and an invocation can send [at most 50 queries on Workers Free and 1,000 on Workers Paid](https://developers.cloudflare.com/d1/platform/limits/). A `db.batch()` counts as one query, and each query or batch can run for at most 30 seconds. For each page of 200 rows, the rebuild sends about five queries: your `rows()` query, three reads of the index, and one batch. It reads `rows()` once more when a text changed, and once at the end, until `rows()` gives no rows. To remove old entries, it sends one more query for each 500 entries. If `rows()` sends one query, a rebuild fits about 1,800 rows on Workers Free and about 35,000 rows on Workers Paid. A larger table fails the rebuild when the Worker reaches the limit.
- SQLite and Postgres can fold the case of a few letters differently, such as Cherokee and Georgian Mtavruli capitals, because the Unicode tables of FTS5 are older. For the same reason, FTS5 reads some newer characters, such as the emoji 🧑, as part of a word: on SQLite, `hello🧑world` is one word, so `world` does not find it. On Postgres, it is two words.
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
