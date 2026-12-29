---
title: Database
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Define SQL tables in TypeScript and query them from your server routes with typed results.
navigation.order: 1
icon: i-lucide-database
---

::product-hero{install="vitehub add database" headline="Define SQL tables in TypeScript, query anywhere." tagline="Declare Drizzle tables with `defineDatabase()` and query via `useDatabase()` from `vite-hub/database`."}
  :landing-demo{name="database"}
::

## How it works

::how-it-works
### [Define a table](/docs/database/configure#define-a-database)

ViteHub writes each migration from this file. Commit both.

```ts [server/databases/default.ts] {1} fragment
notes: sqliteTable('notes', {
  id: integer('id').primaryKey(),
  title: text('title').notNull(),
}),
```

| Command | Result |
| --- | --- |
| `vitehub database generate` | Writes `migration.sql` |
| `vitehub database migrate` | Creates the `notes` table |
| `migrate`, when the SQL drops a column | `DATABASE_MIGRATION_DATA_LOSS` |

### [Insert a row](/docs/database/server-api#use-it-at-runtime)

`db` is the Drizzle client. The schema gives the row its type.

```ts [server/api/notes.post.ts] {4-6} fragment
const body = await readValidatedBody(event, v.object({ title: v.string() }))
const { db, schema } = useDatabase('default')
const [note] = await db
  .insert(schema.notes)
  .values({ title: body.title })
  .returning()
return note
```

| Body | Answer |
| --- | --- |
| `{ "title": "Buy milk" }` | `200` `{ "id": 1, "title": "Buy milk" }` |
| `{}` | `400`, no row |
::

## Use it when

| You need | Use |
| --- | --- |
| SQL tables, joins, transactions, or migrations | Database |
| Small values read by key | [KV](/docs/kv) |
| Offline browser tables that sync with the server | [Sync](/docs/sync) |
| Binary files, uploads, or images | [Blob](/docs/blob) |

## Hosts

::support-matrix{rows="database"}
::

[Compare Database hosts](/docs/database/hosts).

## Limits

- Wrangler applies D1 binding migrations without the data-loss check of `vitehub database migrate`.
- Cloudflare D1: 100 bound parameters per query, 100,000-byte SQL statements, and 2,000,000-byte bound values or rows.
- PGlite runs only in dev and tests. Production builds reject `driver: 'pglite'` with `DATABASE_PGLITE_IN_BUILD`.
- `useDatabase()` returns a Drizzle client, so query failures reject instead of returning `[error, data]`.

See [Limits and errors](/docs/database/limits-and-errors).

## Next

- [Save a row](/docs/database/get-started)
- [Read the server API](/docs/database/server-api)
- [Seed, query, and reset data](/docs/database/manage-data)

::agent-only
Import `defineDatabase` and `useDatabase` from `vite-hub/database`. Enable with `vitehub add database` (`database: true` in `vitehub()`).

Define tables in `server/databases/default.ts` or named files `server/databases/<name>.ts`. Do not import generated database definitions or provider bindings into application code. Keep migrations and transaction boundaries with the Database owner.

For Postgres, set `dialect: 'postgresql'`. ViteHub connects with postgres.js, or with `pg` when the Definition sets `driver: 'node-postgres'`. For direct Postgres connections, put read replica URLs in `connection.replicas` and read from them with `db.$replica`; writes and reads of your own writes use `db`. Hyperdrive and PGlite ignore these URLs, so `db.$replica` queries the same database as `db`. On a D1 binding, use `readReplication: true` instead. Split large `inArray()` or bulk inserts with `chunkParameters()` to stay under D1's 100-parameter limit.

Key error codes: `DATABASE_D1_TOO_MANY_PARAMETERS`, `DATABASE_D1_STATEMENT_TOO_LONG`, `DATABASE_D1_VALUE_TOO_LARGE`, `DATABASE_MISSING_CONNECTION`, `DATABASE_MIGRATION_DATA_LOSS`, `DATABASE_PGLITE_IN_BUILD`.

For starting rows, write `server/databases/<name>/seed.ts` and run `vitehub seed database`. Inspect data with `vitehub database sql "<query>"`. Each CLI command touches only the local database unless you pass `--remote`.

Prove a migration, a typed read, a write, and a restart or remote-host read.
::
