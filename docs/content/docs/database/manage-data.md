---
title: Manage database data
description: Seed starting rows, export SQL dumps, run queries, and drop or reset tables from the CLI.
navigation.title: Manage data
navigation.order: 9
icon: i-lucide-terminal-square
---

## Seed data

A seed file writes starting rows. Put it beside the migrations folder of its database: `server/databases/default/seed.ts`, or `server/databases/<name>/seed.ts` with `DatabaseSeed<'<name>'>`. With `src/database.ts`, use `src/seed.ts`. The `.mts`, `.js`, and `.mjs` extensions also work.

```ts [server/databases/default/seed.ts] fragment
import type { DatabaseSeed } from 'vite-hub/database'

export default (async ({ db, schema }) => {
  await db.insert(schema.notes).values([{ id: 1, title: 'Welcome' }]).onConflictDoNothing()
}) satisfies DatabaseSeed
```

Migrate first, then seed:

```bash [Terminal]
pnpm vitehub database migrate
pnpm vitehub seed database
pnpm vitehub seed database --database analytics
pnpm vitehub seed database --remote --stage staging
```

- Without `--database`, each database with a seed file runs.
- The command writes only the local SQLite file or PGlite folder. D1, libSQL, and Postgres servers need `--remote`.
- An in-memory SQLite URL is refused. D1 needs `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`.
- Pending migrations stop the seed.
- The seed runs every time, with no transaction. For safe retries, use a stable value covered by a primary key or unique constraint with `.onConflictDoNothing()`. The example uses `id: 1` on an empty database and leaves that row unchanged on a retry. Use `db.transaction()` to keep all rows or none.

For fake data, call `seed(db, schema)` from [`drizzle-seed`](https://orm.drizzle.team/docs/seed-overview) in the seed file. `vitehub seed` alone also writes [KV seeds](/docs/kv/configure#seed-values) and [Blob seeds](/docs/blob/configure#seed-files). Read [the seed flags](/docs/cli/primitives#seed-data) and [seed errors](/docs/database/limits-and-errors#seed-errors).

## Export a database

`vitehub database export` writes a SQL dump of each database.

```bash [Terminal]
pnpm vitehub database export
pnpm vitehub database export --remote --stage production
pnpm vitehub database export --remote --database analytics --output backups/analytics.sql
```

| Database | Export |
| --- | --- |
| Local SQLite, or native D1 without `--remote` | Reads the file in one read transaction. |
| Remote libSQL | Reads `connection.url` in one read transaction. |
| Native D1 with `--remote`, or `cloudflare.http: true` | Calls the D1 export API with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. The export API refuses virtual tables, so when a migration creates one, such as the FTS5 table of [Search](/docs/search), ViteHub reads each table with the D1 query API. That dump is not one snapshot: stop writes during the export. For native D1 with a remote libSQL URL, uses libSQL instead. |
| Object-form `cloudflare.http` | Reads the tables through the proxy. |
| Postgres | Runs `pg_dump` from `PATH`, with the password in `PGPASSWORD`. |

The default file is `.vitehub/exports/database/<name>-<local|remote>-<time>.sql`. The command never replaces a file. `--output` writes one file, so it needs `--database` when the app has several. SQLite, libSQL, and D1 dumps use the `wrangler d1 export` format. Restore with `wrangler d1 execute <database> --remote --file <dump>` or `sqlite3 app.db < dump.sql`. A failure prints `DATABASE_EXPORT_FAILED` and removes the partial file.

Contentless FTS5 tables stop the export on SQLite, libSQL, and D1 proxies. A D1 proxy reads `WITHOUT ROWID` and virtual tables in one query, so a large table can fail. Read [the export flags](/docs/cli/primitives#export-a-database).

## Run SQL and drop tables

`sql` runs SQL on one database. `drop` removes every table. `reset` drops, then migrates.

```bash [Terminal]
pnpm vitehub database sql "select id, email from users limit 5"
pnpm vitehub database sql --json < report.sql
pnpm vitehub database drop --yes
pnpm vitehub database reset
```

These commands use the same target rules as `export`. Unlike `export`, `sql`, `drop`, and `reset` require `--database` when the app has several Definitions. `--stage` loads the Vite environment files for that mode.

Check the target before you run `drop` or `reset`: if a Definition has both a native D1 binding and a remote libSQL URL, `--remote` selects libSQL even though the deployed app uses the active D1 binding.

- `sql` reads the argument, or stdin. SQLite and D1 split statements at semicolons, so a trigger cannot run. Postgres gets one query.
- `drop` asks first. Without a terminal, it needs `--yes`, else it fails with `DATABASE_DROP_NOT_CONFIRMED`. It runs in one transaction.
- Failures print `DATABASE_SQL_FAILED` or `DATABASE_DROP_FAILED`. A missing local file is not created.
- `reset` reads the migrations folder before it drops and does not run seeds. If `--remote` selects native D1, use `drop --remote`, then `wrangler d1 migrations apply <name> --remote`.

| Database | `drop` removes |
| --- | --- |
| SQLite, libSQL, and D1 | Every table and view, with `__drizzle_migrations` or `d1_migrations`. Internal tables stay. |
| Postgres and PGlite | Objects that the user owns, the `drizzle` schema, and empty schemas except `public`. |

Read [the SQL flags](/docs/cli/primitives#run-sql-on-a-database).

::card-group
:::card{title="Configure" icon="i-lucide-settings" to="/docs/database/configure"}
Define default and named databases.
:::

:::card{title="Migrations" icon="i-lucide-git-branch" to="/docs/database/migrations"}
Generate and apply migrations.
:::

:::card{title="CLI" icon="i-lucide-terminal" to="/docs/cli/primitives"}
Read every flag of the Database commands.
:::
::
