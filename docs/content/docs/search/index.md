---
title: Search
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Full-text search over the rows of your own Database tables. Find rows by the start of their words, with no case and no Latin accents, inside your own query and access rule.
navigation.order: 1
icon: i-lucide-search
---

::product-hero{install="vitehub add search" headline="Find your own rows by their words." tagline="Define an index in one file. Write it with the row. Join `match()` in your query."}
  :landing-demo{name="search"}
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

## What you get

- [One file per index](/docs/search/configure#define-an-index): `server/search/<name>.ts` names the fields and how to read the rows again.
- [Writes in your batch](/docs/search/configure#write-the-text-with-the-row): `put()` and `remove()` join the row's `db.batch()`, so a failed batch leaves no index entry.
- [Your access rule](/docs/search/configure#search-in-your-query): join the `match()` subquery to your table and keep your own `where`.
- [Words, not characters](/docs/search/configure#how-words-match): a query finds the start of words, with no case and no Latin accents.
- [Rebuild with no downtime](/docs/search/configure#rebuild-an-index): `vitehub search-index rebuild` adds missing rows and replaces changed text while the app writes.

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
