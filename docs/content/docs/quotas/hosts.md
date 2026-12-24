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
| SQLite, libSQL | One batch that frees keys of expired holds of the subject, deletes holds expired more than 24 hours ago, and inserts the hold only when each meter stays in its limit. | `db.batch()` with `hold.statements()`, or `db.transaction()` with `hold.statements({ transaction: tx })`. |
| Cloudflare D1 | Same atomic batch as SQLite. | `db.batch()` with `hold.statements()`. D1 has no multi-statement interactive transaction. |
| Postgres | Its own READ COMMITTED transaction that locks the subject with `pg_advisory_xact_lock`. Never joins a caller transaction. | `db.batch()` with `hold.statements()`, or `db.transaction()` with `hold.statements({ transaction: tx })`. |

## Production checks

- On `vite dev`, `nuxt dev`, and default Node builds with local SQLite or Postgres, pending migrations apply on start. On a deployed hosted database or Cloudflare D1, [apply the migration when you deploy](/docs/database/migrations#migrate-when-you-deploy) before the app takes traffic. A missing table fails with [`QUOTAS_DATABASE_FAILED`](/docs/quotas/diagnostics/quotas_database_failed).
- On Postgres, every instance must use the same database so the advisory lock covers all of them.
