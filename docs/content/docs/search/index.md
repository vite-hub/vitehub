---
title: Search
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Search Database rows by word prefix without regard to case or Latin accents. Keep your access rule in the same query.
navigation.order: 1
icon: i-lucide-search
---

::product-hero{install="vitehub add search" headline="Search that obeys your where clause." tagline="Find rows by their words inside your own Database query, so your access rule always applies."}
  :landing-demo{name="search"}
::

## How it works

::how-it-works
### [Save the words too](/docs/search/configure#write-the-text-with-the-row)

One batch saves the post and its words, or neither.

```ts [server/api/posts.post.ts] {3} fragment
await db.batch([
  db.insert(schema.posts).values(post),
  ...useSearch('posts').put({ id: post.id, title: post.title, body: post.body }),
])
```

| Word in the index | Post ids |
| --- | --- |
| `block` | `p1`, `p2`, `p3` |
| `editor` | `p1`, `p2`, `p3` |
| `cafe` | `p4` |

### [Search in your query](/docs/search/configure#search-in-your-query)

`match()` finds the ids. Your `where` decides which rows come back.

```ts [server/api/search.get.ts] {5} fragment
const match = useSearch('posts').match(String(getQuery(event).q ?? ''))
return await db.select({ title: schema.posts.title, snippet: match.snippet })
  .from(schema.posts)
  .innerJoin(match, eq(match.id, schema.posts.id))
  .where(eq(schema.posts.published, true))
```

| Post | Matches `block edi` | Published | Returned |
| --- | --- | --- | --- |
| `p1` Block editor | Yes | Yes | Yes |
| `p2` Block editor 2.0 | Yes | No | No |
| `p3` Release notes | Yes | Yes | Yes |
| `p4` Café menu | No | Yes | No |
::

## Use it when

| You need | Use |
| --- | --- |
| A search box over your own tables, such as posts or notes | Search |
| Search inside your own query and access rule | Search |
| Search over Markdown documents of `content/` | [Content](/docs/content) |
| Find a row by a part in the middle of a word, such as `ditor` for "editor" | A `LIKE` query, not Search |

## Hosts

::support-matrix{rows="search,database"}
::

## Limits

- Search matches the start of words, not the middle. `edi` finds "editor", `ditor` does not.
- Symbols do not count. `c++` searches for `c`, and `#42` searches for `42`.
- A query without letters or digits gives no rows.

See [Limits and errors](/docs/search/limits-and-errors).

## Next

- [Add a search index](/docs/search/get-started)
- [Read the server API](/docs/search/server-api)

::agent-only
Use Search for full-text search over rows of the app's own Database tables. Do not use it for Content documents, and do not use it to find a part in the middle of a word.

Add Search with `vitehub add search`, which installs `@vite-hub/search` and the Database packages (`@vite-hub/database`, `drizzle-orm`, and `drizzle-kit`), edits no config file, and creates `server/search/posts.ts`. Put one `defineSearch({ fields, rows })` default export from `vite-hub/search` in `server/search/<name>.ts`. `fields` lists one to four field names, most important first. `rows({ after, limit })` returns the rows in id order, for a rebuild. Write the text in the same `db.batch()` as the row: `db.batch([insertRow, ...useSearch(name).put({ id, ...fields })])`, and `db.batch([deleteRow, ...useSearch(name).remove(id)])`. `put()` writes all fields of the entry, so leaving out a field or passing `null` clears its old text. To search, join the subquery `useSearch(name).match(query)` to the app's table on `id`, keep the app's `where`, and order by `desc(match.score)`. `match.snippet` marks each matched word; `snippetParts()` splits it. On Postgres, the snippet comes from the first field with all query words, else the first field with any of them. There is no search function without the app's query.

Apply the Search migration with `vitehub database generate` and `vitehub database migrate`. Fill an index from existing rows with `vitehub search-index rebuild <name>`, and check a query with `vitehub search-index test <name> <query>`. One rebuild call writes at most five pages of 200 rows or removes at most 2,500 old entries and returns `next`: the CLI and Console keep calling until it is done, while MCP callers of `search-index.rebuild` and callers of `rebuildSearch(name, cursor)` from `vite-hub/search/runtime` pass `next` as `cursor` themselves.
::
