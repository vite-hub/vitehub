---
title: Search hosts
description: Run ViteHub Search on Cloudflare, Vercel, Netlify, Deno, and Node with the app's Database.
navigation.title: Hosts
navigation.order: 5
icon: i-lucide-cloud-cog
---

Search runs on every host that has a ViteHub [Database](/docs/database/hosts): Cloudflare Workers, Vercel, Netlify, Deno, Node or Docker, and `vite dev`. It adds no route and no other service.

| Database | Index | Host requirement |
| --- | --- | --- |
| SQLite, libSQL, D1 | FTS5 table with `unicode61 remove_diacritics 2`, marks kept in words | [Apply the Search migration](/docs/database/migrations#migrate-when-you-deploy) to the deployed Database. |
| Postgres | `tsvector` column with a GIN index, `simple` configuration | [Apply the Search migration](/docs/database/migrations#migrate-when-you-deploy). It creates a PL/pgSQL snippet function. |

`vitehub database export` works on D1 with the Search tables. Cloudflare's own export refuses virtual tables, so ViteHub reads each table, including `vitehub_search`, with the D1 query API and writes the dump itself. That dump is not one snapshot: a write during the export can be in one table and not in the other. Stop writes during the export, or run `vitehub search-index rebuild` after you restore the dump.
