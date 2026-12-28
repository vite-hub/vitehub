# @vite-hub/search

`@vite-hub/search` adds full-text search over the rows of the app's own Database tables. Each index is one `defineSearch()` file. Its text changes in the same batch as the row, and a Drizzle subquery keeps the app's access rule in the same query. In a ViteHub app, run `vitehub add search` to install the packages and create `server/search/posts.ts`. See the [Search docs](https://vitehub.dev/docs/search) for app setup and guides.

## Exports

| Entry | Purpose |
| --- | --- |
| `@vite-hub/search` | `defineSearch()`, `useSearch()`, `snippetParts()`, `searchErrors` |
| `@vite-hub/search/runtime` | `installSearch()`, `rebuildSearch()`, `listSearchIndexes()`, `testSearch()` |
| `@vite-hub/search/operations` | `searchOperations` for `search-index.list`, `search-index.rebuild`, and `search-index.test` |
| `@vite-hub/search/vite` | `hubSearch()`, which `vitehub()` adds for you, `discoverSearchIndexes()`, `usesSearch()`, `searchConsoleSection` |

## Define an index

```ts fragment
// server/search/posts.ts
import { asc, gt } from "drizzle-orm"
import { useDatabase } from "vite-hub/database"
import { defineSearch } from "vite-hub/search"

export default defineSearch({
  fields: ["title", "body"],
  rows: ({ after, limit }) => {
    const { db, schema } = useDatabase("default")
    return db.select({ id: schema.posts.id, title: schema.posts.title, body: schema.posts.body })
      .from(schema.posts)
      .where(after ? gt(schema.posts.id, after) : undefined)
      .orderBy(asc(schema.posts.id))
      .limit(limit)
  },
})
```

## Write and search

```ts fragment
import { useSearch } from "vite-hub/search"

const index = useSearch("posts")
await db.batch([db.insert(schema.posts).values(post), ...index.put({ id: post.id, title: post.title, body: post.body })])

const match = index.match("block edi")
const rows = await db.select({ title: schema.posts.title, snippet: match.snippet })
  .from(schema.posts)
  .innerJoin(match, eq(match.id, schema.posts.id))
  .where(eq(schema.posts.published, true))
  .orderBy(desc(match.score))
```

`put()` writes all fields of the entry, so leaving out a field or passing `null` clears its old text. Search matches the start of words, not the middle. The last word of a query can be the start of a word. Case and the accents of Latin letters do not count. SQLite, libSQL, and D1 use FTS5. Postgres uses `tsvector`.
