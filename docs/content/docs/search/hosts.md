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
| SQLite, libSQL, D1 | FTS5 table with `unicode61 remove_diacritics 2` | Apply the Search migration to the deployed Database. |
| Postgres | `tsvector` column with a GIN index, `simple` configuration | Apply the Search migration. The migration creates a PL/pgSQL function. |

`vitehub database export` works on D1 with the Search tables. Cloudflare's own export refuses virtual tables, so ViteHub writes the dump of a Database with FTS5 tables itself.
