---
title: Add a search index
description: Add a full-text search index to a table of a ViteHub app, write its text with each row, and search it from a route with the app's access rule.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Add a search index to a `posts` table, write its text with each post, and search it from a route that shows only published posts. You need a ViteHub app (see [Installation](/docs/getting-started/installation)). Run all commands from the app root.

::tutorial-step{title="Add Search"}
## Add Search

Run `vitehub add search`:

```bash [commands/add]
pnpm vitehub add search
```

It installs `@vite-hub/search` and the Database packages (`@vite-hub/database`, `drizzle-orm`, and `drizzle-kit`), edits no config file, and creates a starter `server/search/posts.ts`. It does not create a Database schema file.

::

::tutorial-step{title="Define the table and index"}
## Define the table and index

Create `server/databases/default.ts` with a `posts` table (or add `posts` to your existing `schema`). Its `id` is text, because the index keeps ids as text:

```ts [server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export default defineDatabase({
  schema: {
    posts: sqliteTable('posts', {
      id: text('id').primaryKey(),
      title: text('title').notNull(),
      body: text('body').notNull(),
      published: integer('published', { mode: 'boolean' }).notNull().default(false),
    }),
  },
})
```

Update `server/search/posts.ts`, which `vitehub add search` created, to index `title` and `body` and read rows from `posts`. The file name is the index name, and this file turns on Search and the default Database:

```ts [server/search/posts.ts]
import { asc, gt } from 'drizzle-orm'
import { useDatabase } from 'vite-hub/database'
import { defineSearch } from 'vite-hub/search'

export default defineSearch({
  fields: ['title', 'body'],
  rows: ({ after, limit }) => {
    const { db, schema } = useDatabase('default')
    return db.select({ id: schema.posts.id, title: schema.posts.title, body: schema.posts.body })
      .from(schema.posts)
      .where(after ? gt(schema.posts.id, after) : undefined)
      .orderBy(asc(schema.posts.id))
      .limit(limit)
  },
})
```

- `fields` lists the text of each row, most important first. A word in `title` counts more than a word in `body`.
- `rows()` reads the rows again, page by page, when you rebuild the index.

Generate and apply the migration for `posts` and the Search tables:

```bash [commands/migrate]
pnpm vitehub database generate
pnpm vitehub database migrate
```

`generate` writes SQL migrations under `server/databases/default/migrations/`, and `migrate` applies them to the local SQLite file.

::

::tutorial-step{title="Write the text with the post"}
## Write the text with the post

Create `server/api/posts.post.ts` and run `put()` in the same batch as the insert. When the batch fails, the index has no entry for the post:

```ts [server/api/posts.post.ts]
import { defineEventHandler, HTTPError, readBody } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'
import { useSearch } from 'vite-hub/search'

export default defineEventHandler(async (event) => {
  const post = await readBody<{ id: string, title: string, body: string, published: boolean }>(event)
  if (!post) throw new HTTPError({ status: 400, message: 'Send the post as JSON.' })
  const { db, schema } = useDatabase('default')
  await db.batch([
    db.insert(schema.posts).values(post),
    ...useSearch('posts').put({ id: post.id, title: post.title, body: post.body }),
  ])
  return { id: post.id }
})
```

`put()` writes all fields of the entry and replaces the text of a row that the index already has. To delete a post, run `remove()` in the same batch:

```ts fragment
await db.batch([
  db.delete(schema.posts).where(eq(schema.posts.id, id)),
  ...useSearch('posts').remove(id),
])
```

::

::tutorial-step{title="Search in your query"}
## Search in your query

Create `server/api/search.get.ts`. `match()` returns a subquery with `id`, `score`, and `snippet`. Join it to the table, and keep your own rule in the same query:

```ts [server/api/search.get.ts]
import { desc, eq } from 'drizzle-orm'
import { defineEventHandler, getQuery } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'
import { useSearch } from 'vite-hub/search'

export default defineEventHandler(async (event) => {
  const { db, schema } = useDatabase('default')
  const match = useSearch('posts').match(String(getQuery(event).q ?? ''))
  return await db.select({ id: schema.posts.id, title: schema.posts.title, snippet: match.snippet })
    .from(schema.posts)
    .innerJoin(match, eq(match.id, schema.posts.id))
    .where(eq(schema.posts.published, true))
    .orderBy(desc(match.score))
    .limit(20)
})
```

A post that is not published never comes back, even when its words match.

::

::tutorial-step{title="Create posts and test search"}
## Create posts and test search

Start the dev server:

```bash [commands/start]
pnpm dev
```

Leave it running. In a second terminal, create a published post and an unpublished draft:

```bash [commands/create-posts]
curl -s -X POST http://localhost:3000/api/posts \
  -H 'content-type: application/json' \
  -d '{"id":"1","title":"Block editor","body":"Write posts with blocks.","published":true}'

curl -s -X POST http://localhost:3000/api/posts \
  -H 'content-type: application/json' \
  -d '{"id":"2","title":"Block editor draft","body":"Not published yet.","published":false}'
```

Each request returns its id (`{"id":"1"}` and `{"id":"2"}`).

Search through your route. The last word can be the start of a word, so `block edi` finds "Block editor":

```bash [commands/search]
curl -s 'http://localhost:3000/api/search?q=block%20edi'
```

Only the published post comes back, because the route filters out unpublished rows:

```json [output/search.json]
[{"id":"1","title":"Block editor","snippet":"Block editor"}]
```

Each matched word in `snippet` sits between two private characters (`\uE000` and `\uE001`). Use [`snippetParts()`](/docs/search/configure#search-in-your-query) to split them into plain text and matches for rendering.

Now check the index directly with `search-index test`:

```bash [commands/test]
pnpm vitehub search-index test posts "block edi"
```

You get both posts:

```text [output/test.txt]
ID  SCORE       SNIPPET
1   0.00000200  [Block] [editor]
2   0.00000200  [Block] [editor] draft
```

`test` shows the best rows of the index for the query, with no access rule. Your route applies the rule.

If your table already had posts before you added the index, or rows changed without `put()`, fill the index with `rebuild`:

```bash [commands/rebuild]
pnpm vitehub search-index rebuild posts
```

It prints the final counts, such as `Rebuilt posts: read 2 rows, added 0, updated 0, removed 0.`.

::

## Next

- [Configure fields, writes, and rebuilds](/docs/search/configure)
- [Read the server API](/docs/search/server-api)
