---
title: Quotas hosts
description: Run Quotas on every host with a ViteHub Database, and see how reserve stays atomic on SQLite, libSQL, D1, and Postgres.
navigation.title: Hosts
navigation.order: 5
icon: i-lucide-cloud-cog
---

Quotas keeps its counters and holds in the default Database of the app. It runs on every host where that Database runs: Cloudflare Workers, Vercel, Netlify, Deno, Node, Docker, and `vite dev`.

## Database per dialect

| Dialect | Reserve | Commit with your writes |
| --- | --- | --- |
| SQLite, libSQL, D1 | One batch that removes the expired holds of the subject and inserts the hold only when each meter stays in its limit. | `db.batch()` runs your writes and the hold statements in one transaction. |
| Postgres | Its own READ COMMITTED transaction that locks the subject with `pg_advisory_xact_lock`. It never joins a transaction of the caller. | `db.batch()` runs your writes and the hold statements in one transaction. |

## Production checks

- [Apply the migration to the deployed database](/docs/database/migrations#migrate-when-you-deploy) before the app takes traffic. A missing table fails with [`QUOTAS_DATABASE_FAILED`](/docs/quotas/limits-and-errors#errors).
- On Postgres, every instance must use the same database, so the advisory lock covers all of them.
