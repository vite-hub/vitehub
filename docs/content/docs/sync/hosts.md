---
title: Sync hosts
description: Deploy ViteHub Sync on Cloudflare D1, Node with SQLite or libSQL, and serverless hosts, including live-stream and query budgets.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

Sync stores synced rows and change logs in a SQLite-dialect [Database](/docs/database) (local SQLite, hosted libSQL, or Cloudflare D1). Postgres is not supported yet.

## Host support

| Host | Database backend | Live stream behavior |
| --- | --- | --- |
| `vite dev` | Local SQLite in `.vitehub/data/database/` | Same-process pushes wake the live stream immediately. |
| Cloudflare | Cloudflare D1 | Enforces a 40-call Database budget per push and per live stream (under Workers Free's 50-call D1 limit). Closes live streams after 25 seconds so browsers open a fresh invocation. |
| Node and Docker | Local SQLite (single host; mount `.vitehub/data`) or hosted libSQL (multi-instance) | Same-process pushes wake streams immediately; other instances pick up changes on the 1-second change-log poll. |
| Vercel, Netlify, Deno | Hosted libSQL (or authenticated D1 HTTP) | Local SQLite is ephemeral on serverless hosts, so use hosted libSQL. Live streams end after 25 seconds and reconnect automatically. |

Add database indexes on every column in `subsets` so subset pulls stay fast on D1 and libSQL. See [Sync limits and errors](/docs/sync/limits-and-errors#limits), [Sync server API](/docs/sync/server-api), and [Database hosts](/docs/database/hosts) for D1 parameter and query budgets.
