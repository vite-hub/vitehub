---
title: Search limits and errors
description: Which words a query finds, Database limits, what a rebuild does during writes, and how to handle errors.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

## Limits

- Search matches the start of words, not the middle (`edi` finds "editor", `ditor` does not). Only the last query word is a prefix; earlier words must match whole words.
- Symbols split words and do not count. A query uses its first ten words, and a query without letters or digits gives no rows.
- There is no stemming and no synonyms: `post` finds "posts", but `posts` does not find "post".
- Case and Latin accents do not count. In other scripts (such as Cyrillic, Greek, Japanese, Hindi, and Arabic), marks stay part of the word.
- An index has at most four fields. On Postgres, words longer than 500 characters are not indexed; SQLite indexes them, so only SQLite finds them by prefix.
- On Postgres, a `tsvector` holds at most 1,048,575 bytes (each distinct word costs its UTF-8 bytes plus 3, and each position costs 2 bytes, up to 256 positions per word). `put()` stops indexing words past this limit so the row still saves. The snippet reads the first 100,000 characters of each field, taking the first field that has all the words, else the first that has one of them.
- On D1, a [table row holds at most 2,000,000 bytes](https://developers.cloudflare.com/d1/platform/limits/). The index stores all fields of an entry in one row, so larger text fails the batch (for external text such as Blob, pass only its start, such as the first 100,000 characters per field). SQLite and libSQL allow 1,000,000,000 bytes by default.
- On D1, a Worker invocation allows [1,000 queries on Workers Free and 10,000 on Workers Paid by default](https://developers.cloudflare.com/d1/platform/limits/) (a `db.batch()` counts as one query, with a 30-second limit per query). Because [rebuilds](/docs/search/configure#rebuild-an-index) run in bounded calls, tables of any size rebuild within that limit.
- SQLite FTS5 uses older Unicode tables than Postgres, so a few letters fold case differently (such as Cherokee and Georgian Mtavruli capitals) and some newer characters (such as 🧑) act as word characters (`hello🧑world` is one word on SQLite and two on Postgres).
- Compare `score` only within one query and one Database engine. On SQLite, repeated matches in a later field can outrank one match in the first field; on Postgres, the first field wins.
- A row deleted during a rebuild after its page was read can stay in the index until the next rebuild, but your join excludes it. On Postgres, a row written in a transaction that starts before a rebuild and commits after its page was read can miss the index until the next rebuild.

## Handle errors

`put()`, `remove()`, and `match()` build statements and throw on invalid input. Database errors come from your own `db.batch()` and query. Operations return `[error, data]`. Invalid files in `server/search/` stop the build.

## Diagnostics

See [Search diagnostics](/docs/search/diagnostics) for each error code and how to fix it.
