---
title: Add a search index
description: Add a full-text search index to a table of a ViteHub app, write its text with each row, and search it from a route with the app's access rule.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Add a search index to a `posts` table, write its text with each post, and search it from a route that shows only published posts. You need a ViteHub app with a [Database](/docs/database/get-started). Run all commands from the app root.

::tutorial-step{title="Install Search"}
## Install Search

Install Search and the Database packages:

```bash pm [commands/install]
pnpm add @vite-hub/search @vite-hub/database drizzle-orm@1.0.0-rc.6
pnpm add -D drizzle-kit@1.0.0-rc.6
```

::

::tutorial-step{title="Define the index"}
## Define the index

The examples use this table. Its `id` is text, because the index keeps ids as text:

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

Create `server/search/posts.ts`. The file name is the index name. This file turns on Search:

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

Write and apply the migration for the Search tables:

```bash
vitehub database generate
vitehub database migrate
```

::

::tutorial-step{title="Write the text with the post"}
## Write the text with the post

Run `put()` in the same batch as the insert. When the batch fails, the index has no entry for the post:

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

`put()` replaces the text of a row that the index already has. To delete a post, run `remove()` in the same batch:

```ts fragment
await db.batch([
  db.delete(schema.posts).where(eq(schema.posts.id, id)),
  ...useSearch('posts').remove(id),
])
```

::

::tutorial-step{title="Search in your query"}
## Search in your query

`match()` gives a subquery with `id`, `score`, and `snippet`. Join it to the table, and keep your own rule in the same query:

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

A post that is not published never comes back, also when its words match.

::

::tutorial-step{title="Fill the index and test it"}
## Fill the index and test it

Run the dev server. Add the posts that the table had before the index:

```bash
vitehub search-index rebuild posts
```

Then check a query. The last word can be the start of a word, so `block edi` finds "Block editor":

```bash
vitehub search-index test posts "block edi"
```

`test` shows the best rows of the index for the query, with no access rule. Your route applies the rule.

::

## Next

- [Configure fields, writes, and rebuilds](/docs/search/configure)
- [Read the server API](/docs/search/server-api)
