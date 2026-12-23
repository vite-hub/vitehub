---
title: Search server API
description: Write the text of rows, search inside your own Drizzle query, split snippets, and run the search-index operations.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code
---

## `useSearch()`

```ts
import { useSearch } from 'vite-hub/search'

const index = useSearch('posts')
```

Returns the index of `server/search/posts.ts`. The generated types know each index name and its fields. An unknown name throws [`SEARCH_INDEX_UNKNOWN`](/docs/search/diagnostics/search_index_unknown). Nuxt auto-imports `useSearch` in server code.

## `put()` and `remove()`

```ts fragment
await db.batch([insertPost, ...index.put({ id: '1', title: 'Block editor', body: 'Write long posts.' })])
await db.batch([deletePost, ...index.remove('1')])
```

Both return a list of Drizzle statements and run nothing. Run them in the same `db.batch()` as the change of the row. With `{ transaction: tx }`, they are built on that transaction. A row with an `id` that is not a string, or a field that is not a string, `null`, or `undefined`, throws [`SEARCH_ROW_INVALID`](/docs/search/diagnostics/search_row_invalid).

## `match()`

```ts fragment
const match = index.match('block edi')
```

A Drizzle subquery with `id`, `score`, and `snippet`. Join it to your table on `id` and order by `desc(match.score)`. See [Search in your query](/docs/search/configure#search-in-your-query).

## `snippetParts()`

```ts fragment
import { snippetParts } from 'vite-hub/search'

snippetParts(row.snippet)
// [{ text: 'Block', match: true }, { text: ' ', match: false }, { text: 'editor', match: true }, ...]
```

Splits a snippet into the matched words and the text between them.

## Operations

| Operation | CLI | What it does |
| --- | --- | --- |
| `search-index.list` | `vitehub search-index list` | Lists the indexes with their fields and the number of rows in each. |
| `search-index.rebuild` | `vitehub search-index rebuild <index>` | Adds the rows that the index does not have, replaces the text that changed, and removes the old ones. |
| `search-index.test` | `vitehub search-index test <index> <query> [--limit]` | Shows the best rows of the index for a query, with their score and snippet. |

The Console and the app's MCP server run the same operations. `search-index.test` has no access rule: it is for the operator, not for users. The commands are `search-index`, because `vitehub search` searches Agent invocations.

## Tables

On SQLite, libSQL, and D1, the text is in the FTS5 table `vitehub_search`, and `vitehub_search_rows` maps each index and id to its row. On Postgres, the text is in `vitehub_search`, with a GIN index on its `tsvector` column, and the function `vitehub_search_snippet` makes the snippets. Every index shares these tables. `vitehub database generate` adds the migration.
