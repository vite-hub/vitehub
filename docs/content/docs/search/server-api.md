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

Both return a list of Drizzle statements and run nothing. Run them in the same `db.batch()` as the row write, or pass `{ transaction: tx }` to build them on a transaction. `put()` writes all fields of the entry, so a missing or `null` field clears its old text. A row with an `id` that is not a non-empty string, or a field that is not a string, `null`, or `undefined`, throws [`SEARCH_ROW_INVALID`](/docs/search/diagnostics/search_row_invalid).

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
| `search-index.rebuild` | `vitehub search-index rebuild <index>` | Adds missing rows, replaces changed text, and removes old entries. |
| `search-index.test` | `vitehub search-index test <index> <query> [--limit <n>]` | Shows the best rows of the index for a query (1 to 100, default 10), with their score and snippet. |

The Console **Search** view lists indexes and runs **Rebuild**. The app's MCP server exposes all three operations. `search-index.rebuild` and `rebuildSearch(name, cursor)` from `vite-hub/search/runtime` run in bounded calls that return `next`; see [Rebuild an index](/docs/search/configure#rebuild-an-index). `search-index.test` applies no access rule: it is for the operator, not for users. The commands are `search-index`, because `vitehub search` searches Agent invocations.
