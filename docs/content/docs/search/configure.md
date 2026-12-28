---
title: Configure Search
description: Define an index, write its text with each row, search inside your own query, and rebuild an index while the app writes.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-settings
---

## Define an index

Each file of `server/search/` default-exports one `defineSearch()`. The file name is the index name: `server/search/posts.ts` is the index `posts`. A name has lowercase letters, digits, and dashes.

```ts [server/search/posts.ts] fragment
import { defineSearch } from 'vite-hub/search'

export default defineSearch({
  fields: ['title', 'body'],
  rows: ({ after, limit }) => readPosts(after, limit),
})
```

| Option | What it does |
| --- | --- |
| `fields` | One to four field names, most important first. A word in the first field counts the most in `score`. |
| `rows({ after, limit })` | The rows in id order: the rows after the row whose id is `after`, at most `limit` of them. `after` is `undefined` for the first page. A rebuild reads it. |

A wrong field list, a field named `id`, or a missing `rows` stops the build with [`SEARCH_DEFINITION_INVALID`](/docs/search/diagnostics/search_definition_invalid). An app with `server/search/` and `database: false` stops with [`SEARCH_DATABASE_OFF`](/docs/search/diagnostics/search_database_off).

## Write the text with the row

`put()` and `remove()` run nothing. They return Drizzle statements. Put them in the same `db.batch()` as the change of the row, so the row and its text change together, or not at all:

```ts fragment
const index = useSearch('posts')

await db.batch([
  db.update(schema.posts).set({ title }).where(eq(schema.posts.id, id)),
  ...index.put({ id, title, body }),
])

await db.batch([
  db.delete(schema.posts).where(inArray(schema.posts.id, ids)),
  ...index.remove(ids),
])
```

- `put()` takes `id` as a string and the text of each field. A field that is missing or `null` has no text. Because `put()` writes all the fields of the entry, leaving out a field of an existing entry clears its old text, so pass every field even when only one changed.
- `remove()` takes one id or a list. An id that the index does not have is not an error.
- In a transaction, pass it: `index.put(row, { transaction: tx })`, then await each statement in the transaction.

## Search in your query

`match(query)` is a subquery with three columns. Join it to your table on `id`:

```ts fragment
const match = useSearch('posts').match(query)

const rows = await db.select({ id: schema.posts.id, title: schema.posts.title, snippet: match.snippet })
  .from(schema.posts)
  .innerJoin(match, eq(match.id, schema.posts.id))
  .where(eq(schema.posts.published, true))
  .orderBy(desc(match.score))
  .limit(20)
```

| Column | What it has |
| --- | --- |
| `id` | The id of the row, as `put()` stored it. |
| `score` | How well the row matches. Higher is better. Compare scores of one query only. |
| `snippet` | A short part of the text around the matched words. On Postgres, it comes from the first field that has all the words, else from the first field that has one of them. |

The index keeps each `id` as text. If the `id` of your table is a number, give `put()` and `rows()` the id as a string, such as `String(post.id)`. On Postgres, also compare the id as text in the join:

```ts fragment
.innerJoin(match, eq(match.id, sql`${schema.posts.id}::text`))
```

There is no search function that runs without your query. The `where` of your query is the access rule: a row that it excludes never comes back.

In the snippet, each matched word is between two private characters. `snippetParts()` splits the snippet, so you render the matched words without HTML from the text:

```vue
<script setup lang="ts">
import { snippetParts } from 'vite-hub/search'

defineProps<{ snippet: string }>()
</script>

<template>
  <p>
    <template v-for="(part, index) in snippetParts(snippet)" :key="index">
      <mark v-if="part.match">{{ part.text }}</mark>
      <template v-else>{{ part.text }}</template>
    </template>
  </p>
</template>
```

## How words match

A word is a run of letters and digits. Search matches the start of words, not the middle:

| Query | Finds "Block editor" | Why |
| --- | --- | --- |
| `block editor` | Yes | Each word is a word of the text. |
| `block edi` | Yes | The last word can be the start of a word. |
| `Éditor` | Yes | Case and the accents of Latin letters do not count. |
| `edi block` | No | Only the last word can be the start of a word. |
| `ditor` | No | Search does not match the middle of a word. |
| `title:block` | No | `title` is a word of the query, not a field name. |

A row matches when it has all the words of the query, in any field and in any order. Symbols do not count: `c++` searches for `c`, `e-mail` for `e` and `mail`, and `#42` for `42`. As the last word, `c` is the start of a word, so `c++` also finds "coffee". A query uses its first ten words. A query without letters or digits, such as `""` or `"++"`, gives no rows.

Only Latin letters lose their accents: `e` finds "é" and `l` does not find "ł". In other scripts, a mark is part of the word, so `иод` does not find "йод" and `カイド` does not find "ガイド". Text in NFC and NFD finds the same rows.

SQLite, libSQL, and D1 use FTS5 with the `unicode61 remove_diacritics 2` tokenizer. Postgres uses `tsvector` with the `simple` configuration, and ViteHub folds the words the same way first. For most text, both read the same words, so a query finds the same rows on each Database. Some characters and very long words split differently; [Limits](/docs/search/limits-and-errors#limits) lists them. The order can differ: SQLite counts how often a word is in a field more than Postgres does.

## Rebuild an index

Run a rebuild after you add an index to a table that has rows, after you change `fields`, or after rows changed without `put()`:

```bash
pnpm vitehub search-index rebuild posts
```

The rebuild reads `rows()` page by page. It adds rows that the index does not have, replaces text that differs from `rows()`, and removes entries whose id `rows()` no longer gives. The app can write during the rebuild. Before it adds or replaces text, the rebuild reads the page again, and updates the entry only if no `put()` wrote it since that read, so a `put()` during the rebuild keeps its newer text.

One call writes at most five pages of 200 rows or removes at most 2,500 old entries, and returns `next` while work remains. It can run `rows()` up to ten times, because it reads a page again before it adds or replaces text. The CLI and the Console **Rebuild** button call again until it is done, and the CLI prints the final counts. Callers of `search-index.rebuild` over MCP must pass `next` as `cursor`, and callers of `rebuildSearch(name, cursor)` from `vite-hub/search/runtime` must pass `next` as the second argument, until `next` is absent. A `next` works only for the index that returned it: another index refuses it with [`SEARCH_CURSOR_INVALID`](/docs/search/diagnostics/search_cursor_invalid).
