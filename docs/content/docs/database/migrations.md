---
title: Database migrations
description: Generate, apply, and verify schema migrations across local dev, Node servers, and Cloudflare D1.
navigation.title: Migrations
navigation.order: 8
icon: i-lucide-history
---

## Apply migrations

`vitehub database generate` writes `migrations/<YYYYMMDDHHmmss>_<name>/` with `migration.sql` and `snapshot.json` next to each [Definition](/docs/database/configure#define-a-database), as Drizzle Kit 1.0 does. Each of your [named databases](/docs/database/configure#named-databases) has its own folder. A migration is pending when the `name` column of the migrations table does not list its folder.

```bash [commands/migrate]
pnpm vitehub database migrate --dry-run
pnpm vitehub database migrate
```

`migrate` checks the pending SQL, then applies it with Drizzle Kit. Postgres and [PGlite](/docs/database/postgres#run-postgres-locally-with-pglite) use the [startup](#migrate-when-the-server-starts) migrator, with Drizzle Kit's rows and the lock of a starting server.

- Run both from the Database project root, also when Nuxt uses `app/`. The CLI finds Drizzle Kit in your dependencies or in `vite-hub`.
- `--local` requires all destinations to be SQLite files or PGlite. `--remote` requires Postgres servers, libSQL servers, or D1 HTTP. These flags check the configured destinations. They never select another database or turn a D1 binding into a remote connection.
- If a Postgres Definition declares `connection.url` and it resolves to an empty value, set the variable or supply `PGHOST` or `PGDATABASE`. Otherwise the command stops before it opens any database, even with `--dry-run` or `--allow-data-loss`. For local PGlite, omit the connection and driver with no PG* variables set, or set `driver: 'pglite'`.
- URLs and tokens can be literals or runtime env declarations. Remote libSQL uses the Turso dialect.
- `generate` and `--dry-run` never create the database file.
- When a Definition declares tables and its folder has no migrations, `migrate` and `reset` change nothing and fail with `DATABASE_MIGRATIONS_MISSING`. Run `generate` first.
- A Drizzle Kit 0.x folder needs [`vitehub database up`](#upgrade-to-drizzle-10) once. A ledger row that would get two folder names stops the upgrade. Repair it on a copy first.

`--dry-run` prints the pending SQL. `migrate` refuses data loss with `DATABASE_MIGRATION_DATA_LOSS`, and `--dry-run` exits with code 1. Data loss is `DROP TABLE`, `DROP SCHEMA`, a column drop, `TRUNCATE`, `DELETE` without `WHERE`, or a SQLite rebuild that does not copy every column of the previous snapshot.

```txt
[vitehub] Database "default" (local SQLite .vitehub/data/database/sqlite.db): 1 pending migration.

  0001_drop_body
    ALTER TABLE `notes` DROP COLUMN `body`;
    ! Data loss: drops column "body" from "notes".
```

To accept it, back up and run `migrate --allow-data-loss`, which also skips the check.

::details{summary="Tables the data loss check skips"}
The check skips tables that an earlier migration in the run created or dropped, but not a SQLite rebuild. On Postgres, a name without a schema counts until the run drops or renames the table, or runs a statement that can change the search path, and `TRUNCATE` needs `ONLY` and no `CASCADE`. After a SQLite temporary table, later losses stay in the check.
::

| Database | The check reads |
| --- | --- |
| Local SQLite | The file, if it exists. |
| Remote libSQL | `connection.url` and `connection.authToken`. |
| D1 HTTP | `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, or the `url` and `authToken` of `cloudflare.http`. Without them, `DATABASE_MIGRATION_CHECK_FAILED`. |
| Postgres | `connection.url` or the PG* variables, with the `postgres` package. |

A native D1 binding uses `wrangler d1 migrations apply`, so no check runs.

D1 HTTP shares `cloudflare.migrationsTable`, default `d1_migrations`, with Wrangler. Each folder counts as `NNNN_<name>.sql`, the Drizzle Kit 0.x name. `d1-migrations.json` keeps these numbers, so commit it. A new folder takes the next number, even with an earlier timestamp. A moved number fails with `DATABASE_MIGRATION_CHECK_FAILED`. Each file and its row go in one request.

### Keep an existing migrations table

`migrate` reads tables that other tools wrote, such as NuxtHub's `_hub_migrations`, on SQLite, libSQL, D1 over HTTP, Postgres, and PGlite. Keep the files when you move them, for example to `server/databases/default/migrations/`. Convert them with `vitehub database up`, then check:

```bash [Terminal]
pnpm vitehub database migrate --dry-run
```

```txt
[vitehub] Database "default" (local SQLite .vitehub/data/database/sqlite.db): 1 pending migration.
  Applied before, as _hub_migrations lists: 20261101090000_init, 20261102090000_add_body

  20261103090000_add_tags
    ALTER TABLE `notes` ADD `tags` text;
[vitehub] Dry run. No changes were made.
```

A row matches a folder by:

- its Wrangler file name, such as `0000_init.sql`, or that name without `.sql` for NuxtHub
- its folder name, such as `20261101090000_init`
- the legacy file name the folder keeps, such as `0000_init.sql` for `20261027095547_0000_init`
- the SQL hash of a renamed folder in `__drizzle_migrations`
- in `_hub_migrations`, a NuxtHub name that the folder keeps: `20261027095547_bootstrap` matches `bootstrap`. On Postgres and PGlite, `20261027095547_0001_init.postgresql` matches `0001_init`. On SQLite, libSQL, and D1, `20261027095547_0001_init.sqlite` matches `0001_init`, and a `0001_init.sql` row that NuxtHub's Wrangler setup wrote matches as `0001_init`. These win over folder-order numbers.

ViteHub reads `_hub_migrations`, `d1_migrations`, `__drizzle_migrations`, and `cloudflare.migrationsTable`, and records matches in `__drizzle_migrations` or Wrangler's table. On Postgres, it reads `_hub_migrations` only in the first `search_path` schema and in [`migrationsSchema`](/docs/database/postgres#keep-the-migrations-table-in-a-schema).

- A row that matches several folders stops the check.
- When `cloudflare.migrationsTable` is `_hub_migrations`, ViteHub keeps writing Wrangler file names to that table and records their exact folder names separately. An older row such as `0001_init.sql` may still match different folders as a NuxtHub name and as a Wrangler name. The check stops unless every candidate is already confirmed; another alias alone does not resolve the ambiguity. Verify which SQL ran and rename the ambiguous row to its exact folder name before retrying.
- A renumbered name fails with `DATABASE_MIGRATION_CHECK_FAILED`. On Postgres, verify which SQL ran, then run the diagnostic's `UPDATE`.
- A name with no folder does not block. `--dry-run` lists it as `Not in the migrations folder`.

On SQLite, run `migrate` once before [startup migrations](#migrate-when-the-server-starts), which read only Drizzle's table there.

::details{summary="Baseline a NuxtHub database on a native D1 binding"}
1. Back up the database. Remove `migrations_table: "_hub_migrations"` from the Wrangler config.
2. Run `pnpm vitehub database generate --name baseline` into an empty `server/databases/default/migrations/`. Check the SQL against the schema, add `IF NOT EXISTS` to each `CREATE`, and keep `snapshot.json`.
3. Build. Check `database_id` and `migrations_dir` of the D1 entry in `.output/server/wrangler.json`. Run `pnpm wrangler d1 migrations list <database-name> --remote --config .output/server/wrangler.json`.
4. If the baseline is the only pending file, run `pnpm wrangler d1 migrations apply <database-name> --remote --config .output/server/wrangler.json`. Then commit the folder and `d1-migrations.json`.
::

### Rename a column or table

When a change drops a column or table and adds another, Drizzle Kit cannot tell a rename. A rename keeps the data. In a terminal, `generate` asks. With `CI` or no terminal, it writes nothing, exits with code 2, and prints one command per answer:

```txt
[DATABASE_GENERATE_AMBIGUOUS_CHANGE] The Definitions of the database "default" add a column or table and remove another one, and Drizzle Kit cannot tell whether the new one is a rename.
  column public.notes.content:
    rename: vitehub database generate --hints '[{"type":"rename","kind":"column","from":["public","notes","<old_name>"],"to":["public","notes","content"]}]'
    create: vitehub database generate --hints '[{"type":"create","kind":"column","entity":["public","notes","content"]}]'
```

This answer renames `body` to `content`:

```bash [commands/generate]
pnpm vitehub database generate --hints '[{"type":"rename","kind":"column","from":["public","notes","body"],"to":["public","notes","content"]}]'
```

`--hints` takes Drizzle Kit's hints array, and `--hints-file <file>` reads it from a file. SQLite ids also start with `public`. ViteHub never picks an answer.

### Link a new table

In a new table, a column such as `customer_id` beside a `customers` table needs a foreign key. Without one, `generate` writes no migration and exits with code 1:

```txt
[DATABASE_GENERATE_FOREIGN_KEY_MISSING] New tables of the database "default" have columns that are named like a link to another table and have no foreign key. `vitehub database generate` wrote no migration.
  - server/databases/default/index.ts:12 feedback.customer_id, which looks like a link to customers
```

Add `.references(() => customers.id)` to the column. If a row must outlive its parent, or the id comes from another service, write the reason in a comment on the column or on the line above it:

```ts [server/databases/default/index.ts]
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const customers = sqliteTable('customers', { id: text('id').primaryKey() })

export const feedback = sqliteTable('feedback', {
  id: text('id').primaryKey(),
  // No foreign key: feedback stays after its customer is deleted.
  customerId: text('customer_id').notNull(),
})
```

`generate` does not check tables of earlier migrations, tables that packages add, or an id whose name matches no table, such as `stripe_price_id`.

### Tables that ViteHub owns

ViteHub packages name their tables `vitehub_<name>`, and some create them with their own SQL, such as the threads of [Comments](/docs/comments/server-api). When the migration history has a `vitehub_` table that your Definitions do not declare, `generate` keeps it out of the diff: it writes no `DROP` or `ALTER` for it, and does not offer it as the old name of a rename. The migration history still records the table. To remove such a table, use `generate --custom --schema-snapshot`, then write the `DROP TABLE` in the migration. `--schema-snapshot` records the current Definitions without automatic table protection, so keep every table you intend to retain in those Definitions for this command.

If a Postgres SQL-only migration creates a contributed table, such as an Agent journal table, `generate` stops when the snapshot does not record that table. Run `vitehub database generate --custom --schema-snapshot --name baseline` to record the current Definitions. In the baseline SQL, add any tables, columns, or indexes that the existing migrations do not create. Do not recreate existing tables or edit applied migrations. Leave the baseline SQL empty only if the existing migrations already match the snapshot. Test the full history on a fresh Database before applying the baseline to an existing Database.

### Upgrade to Drizzle 1.0

Install `drizzle-orm@1.0.0-rc.6` and `drizzle-kit@1.0.0-rc.6`. Four things change:

- **Folders.** Flat `.sql` files and `meta/_journal.json` fail `generate`, `migrate`, `migrateOnStart` builds, and test mode with `DATABASE_MIGRATIONS_OLD_LAYOUT`. [D1 over HTTP](/docs/cli/primitives#manage-database-migrations) can still apply flat files.
- **Ledger.** The next `migrate` adds and fills the `name` column, so 0.x migrations do not run again. On D1, folders keep their Wrangler names.
- **Casing.** Drizzle 1.0 has no database `casing` option. Use [`snakeCase.table()`](/docs/database/configure#name-columns-in-snake_case).
- **Queries.** `db.query` uses relational queries v2, with object filters like `where: { id: 1 }`. Read [Query related tables](/docs/database/configure#query-related-tables).

Convert each folder once and commit the result:

```bash [Terminal]
pnpm vitehub database up
pnpm vitehub database migrate --dry-run
```

`up` runs `drizzle-kit up` with each Definition's dialect, removes `meta/`, and skips converted folders, so it can run again.

::details{summary="Hand-written SQL, enums, and unique indexes"}
Hand-written files, such as NuxtHub's `0000_init.sql`, also need `up`. It replays them on a temporary database and moves each to a folder like `20261029101500_0000_init/migration.sql`. Postgres replays on PGlite, so install `@electric-sql/pglite`. It keeps a `-- vitehub:no-transaction` line and generated names like `users_email_unique`. A failed replay leaves the folder as it was.

If a new enum value fails replay, apply through the enum addition first, then add the dependent migrations.

On SQLite, `up` records 0.x `.unique()` indexes as `UNIQUE` constraints, so `generate` does not rebuild tables. Commit the changed `snapshot.json` files.
::

## Migrate when the server starts

A Node server with only `.output` can apply pending migrations before its first request.

| Database | `vite dev`, `nuxt dev` | Default Node build | `migrateOnStart: true` |
| --- | --- | --- | --- |
| Postgres | PGlite only, and a server when the app sets `migrateOnStart` | Migrates | Migrates |
| Local SQLite `file:` URL | Migrates | Migrates | Migrates |
| SQLite URL from the environment | Migrates local files only | Migrates local files, skips remote libSQL | Migrates local files, fails for remote libSQL |
| D1 over HTTP | No | No | Migrates in `d1_migrations` |
| Remote libSQL | No | No | `DATABASE_MIGRATE_ON_START_UNSUPPORTED` |

On Node, the default migrates Postgres, including URLs from the environment, and local SQLite files. ViteHub selects a literal SQLite `file:` URL at build time. When a SQLite URL is known only at runtime, ViteHub checks it at startup and migrates only if it opens a local file. Set `true` to include D1 over HTTP; opting in also fails on remote libSQL with `DATABASE_MIGRATE_ON_START_UNSUPPORTED`. Set `false` to use only the CLI. On other hosts, `true` fails the build with the same diagnostic. Dev servers log failures and keep running. A dev server migrates a Postgres server only when the app sets `migrateOnStart` to `true` or an object, so the default never changes a shared database from a laptop.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { database: { migrateOnStart: true } },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ database: { migrateOnStart: true } })],
})
```
:::
::

The build bundles the migrations, and a Nitro plugin applies them before the server listens. Prerendering skips them. SQLite and Postgres use `__drizzle_migrations`. SQLite uses one transaction per database. Postgres does too unless a pending [migration marked `-- vitehub:no-transaction`](#run-a-postgres-migration-outside-a-transaction) splits the run into separate transactions. D1 over HTTP uses `d1_migrations` and `d1-migrations.json`, so commit it. A row with no folder fails with `DATABASE_MIGRATE_ON_START_UNSUPPORTED`.

A failure stops the server before it listens. On SQLite, or Postgres with no pending marked file, a failed transaction rolls back all pending migrations for that database. On Postgres with a pending marked file, previously committed batches and statements stay applied. On D1 over HTTP, use one migration owner per ledger. If a request fails, earlier requests and their rows stay applied. Data loss stops startup with `DATABASE_MIGRATION_DATA_LOSS`. Back up, then name the migrations that you reviewed, so any other migration that loses data still stops the server:

```ts
import type { DatabaseOptions } from '@vite-hub/database'

const database = {
  migrateOnStart: { allowDataLoss: ['20261204100915_drop_admin_plugin_columns'] },
} satisfies DatabaseOptions
```

If more than one Database ships the same folder name, a bare name approves none of them. Use `databaseName:folderName` to approve one, for example `default:20261204100915_drop_admin_plugin_columns`.
If colons in names make the qualified name ambiguous, it approves none of the matching migrations. Rename the Database or migration folder to remove the ambiguity.

`allowDataLoss: true` allows every pending migration. At run time, `VITEHUB_DATABASE_ALLOW_DATA_LOSS` adds to the list. It takes the same names, separated by commas, or `1` to allow every migration for that start:

```bash
docker run -e VITEHUB_DATABASE_ALLOW_DATA_LOSS=20261204100915_drop_admin_plugin_columns my-app
```

Remove the variable after that start, so a later data loss stops the server again.

From a task or a test, call [`ensureMigrations()`](/docs/database/server-api#apply-migrations-from-server-code).

### Back up SQLite before migrations

A wrong `UPDATE` does not roll back. Set `database: { migrateOnStart: { backup: true } }` to copy each local SQLite file first.

- The copy uses `VACUUM INTO` when a migration is pending.
- Its name is like `backups/app-2026-11-13T08-00-00-123Z-before-20261113080000_add_tags.sqlite`.
- `true` writes to `backups/` beside the file and keeps 3. `{ keep: 5, dir: '/var/backups/app' }` changes both, and a custom `dir` adds a path hash to the name. A relative `dir` starts at the server's working directory.
- A failed copy stops the server with `DATABASE_MIGRATION_BACKUP_FAILED`.
- Other databases fail with `DATABASE_MIGRATION_BACKUP_UNSUPPORTED`. Use their own tools, such as `pg_dump`.

To restore, stop the server, replace the file, and deploy the matching build.

### Several instances on Postgres

Each instance takes `pg_try_advisory_xact_lock(hashtext('vitehub:migrations'))` before it reads the ledger. The first one migrates. The others retry every 500 ms in short transactions, so `CREATE INDEX CONCURRENTLY` cannot deadlock them:

```txt
[vitehub] Database "default": another process is applying migrations. Waiting for it to finish.
```

`vitehub database migrate` holds the same lock. A 5s `lock_timeout` stops queued DDL from blocking reads. Query `pg_locks` to find the holder. Do not run `drizzle-kit migrate` while instances start.

::details{summary="Shared Postgres databases and read-only roles"}
Definitions on one database share a ledger, found by `current_database()` and server start time. They need the same `current_user` and `current_schemas(false)`, or they fail with `DATABASE_MIGRATE_ON_START_UNSUPPORTED`. Their migrations run in folder timestamp order, in one transaction unless a pending marked file splits the run. A folder name must keep its SQL across Definitions and after it is applied, else `DATABASE_MIGRATE_ON_START_UNSUPPORTED`.

A migrated database needs only `USAGE` on the schemas and `SELECT` on `drizzle.__drizzle_migrations`, or the table in `migrationsSchema`, at startup. Without `USAGE`, it fails with `DATABASE_MIGRATION_SCHEMA_DENIED`.
::

### Run a Postgres migration outside a transaction

`CREATE INDEX CONCURRENTLY`, `REINDEX CONCURRENTLY`, `DROP INDEX CONCURRENTLY`, `VACUUM`, and in-file `BEGIN`, `COMMIT`, or `ROLLBACK` fail in a transaction with error `25001`. Put them in their own file:

```sql [server/databases/default/migrations/20260102000000_posts_slug_index/migration.sql]
-- vitehub:no-transaction
CREATE INDEX CONCURRENTLY IF NOT EXISTS "posts_slug_idx" ON "posts" ("slug");
```

ViteHub runs it statement by statement and records it at the end. Without the marker, it fails with `DATABASE_MIGRATION_FAILED`.

- ViteHub commits the preceding batch before it runs a marked file. If a statement fails, committed statements stay applied, but ViteHub rolls back any transaction the file opened and did not commit. Retrying an unrecorded file starts at its first statement, so use `IF NOT EXISTS` where applicable.
- An invalid index or a failed record fails with `DATABASE_MIGRATION_PARTLY_APPLIED`. Drop each listed index with `DROP INDEX CONCURRENTLY IF EXISTS`.
- The run holds `pg_try_advisory_lock(...)` on one session connection, so use a direct connection or a session-mode pooler. It gets no 5s `lock_timeout`.
- Mark an `ALTER TYPE ... ADD VALUE` file so it commits first.
- SQLite, libSQL, and D1 ignore the marker.

### Several instances on D1 over HTTP

D1 applies each migration and its row in one atomic request, and the unique `name` makes a second sender roll back and continue. This is safe only when:

- Every server and deploy step has the same history, because D1 matches by file name.
- `name` keeps its `UNIQUE` constraint.
- A custom proxy runs each request as one transaction. If not, set `migrateOnStart: false` and run `migrate` with `cloudflare.http: true` before deploys.

### Several processes on SQLite

Definitions on one SQLite file share one transaction, in folder timestamp then name order. Duplicate names with different SQL fail with `DATABASE_MIGRATE_ON_START_UNSUPPORTED`.

> [!WARNING]
> SQLite has no cross-process lock here. Run one process per file, or migrate before you start several, such as with `node-cluster`.

## Migrate when you deploy

A Worker reads D1 through a binding, so it cannot migrate on start. Set `migrateOnDeploy: true` to migrate before code ships:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'cloudflare', database: { migrateOnDeploy: true } },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'cloudflare', database: { migrateOnDeploy: true } })],
})
```
:::
::

The build writes this deploy command to `.output/nitro.json`, one apply per D1 binding:

```bash [.output/nitro.json commands.deploy]
npx wrangler d1 migrations apply DB --remote --config ./server/wrangler.json && npx wrangler deploy --config ./server/wrangler.json
```

- **First deploy.** You can turn on `migrateOnDeploy` before the D1 database exists. `vitehub deploy` creates the database first, then the build adds the migration steps.
- `vitehub deploy` runs this shape only, never prompts, and stops if a migration fails. Without the option, it stops with [`SETUP_DEPLOY_D1_MIGRATIONS_PENDING`](/docs/cli/diagnostics/setup_deploy_d1_migrations_pending).
- `nitro deploy --prebuilt` and [Workers Builds](/docs/hosts/cloudflare#workers-builds) ignore `nitro.json`. Put the migrate steps first yourself.
- Wrangler records files in `d1_migrations`, which `migrate` reads too.
- A declined Wrangler prompt exits with success, so a chained deploy still runs.
- `--preview` and `--temporary` skip migrations.
- D1 over HTTP fails with `DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED`. `vitehub deploy` rejects a custom `nitro.commands.deploy` that does not match the generated shape.

### Postgres on Cloudflare and Vercel

With `migrateOnDeploy: true`, a deploy build applies the pending Postgres migrations after it compiles, before the host gets the code. It uses the migrator and the lock of `vitehub database migrate`. A deploy build is:

- the build of `vitehub deploy`. It sets `VITEHUB_MIGRATE_ON_DEPLOY=1`. For `--preview` and `--temporary`, it sets `0` to skip migrations even in a Vercel production job.
- a Vercel build with `VERCEL_ENV=production`. Preview builds apply none.

The migration URL is `connection.url` or the PG* variables of the build environment, as for `vitehub database migrate`. A Worker reads Postgres through Hyperdrive, so give the build a direct URL. Without one, the build stops with [`DATABASE_MIGRATE_ON_DEPLOY_URL_MISSING`](/docs/database/diagnostics/database_migrate_on_deploy_url_missing) before any migration. A failed migration stops the build with `DATABASE_MIGRATION_FAILED`, so nothing deploys. Set `VITEHUB_DATABASE_ALLOW_DATA_LOSS=1` to accept a migration that loses data.

Other builds apply none. For Workers Builds or `vitehub deploy --no-build`, run `vitehub database migrate` before the deploy.

For D1 and Postgres, old code serves the new tables until the deploy ends. Keep migrations backward compatible.

To fill a migrated database with starting rows, read [Seed data](/docs/database/manage-data#seed-data).

::card-group
:::card{title="Configure" icon="i-lucide-sliders-horizontal" to="/docs/database/configure"}
Define default and named databases.
:::

:::card{title="Manage data" icon="i-lucide-database" to="/docs/database/manage-data"}
Seed, export, and reset data.
:::

:::card{title="Postgres" icon="i-lucide-server" to="/docs/database/postgres"}
Connect Postgres, replicas, and PGlite.
:::

:::card{title="Limits and errors" icon="i-lucide-circle-alert" to="/docs/database/limits-and-errors"}
Read every Database error code.
:::
::

## Check what is applied

`vitehub database migrations` shows each migration of the app as `applied` or `pending` in the live database. It runs the read-only Console operation `databases.migrations`, so an Agent can call it through the Console MCP too. See [Check Database migrations](/docs/cli/primitives#check-database-migrations).

```bash [Terminal]
pnpm vitehub database migrations --url https://app.example.com
```

- It reads the migrations table of the database that the running app uses, such as `d1_migrations` or `__drizzle_migrations`. It creates and changes nothing.
- A pending migration lists detected `dataLoss` whether or not you approved it. `allowDataLoss` is `true` only for blanket approval; it does not report approvals for individual migrations.
- The build ships the migrations, so the app needs no migrations folder at run time. A build for a hosted provider ships the migration names and findings, and leaves out the D1 SQL text that only applying needs.
- The result is only as new as the deployed build. A migration file that you added after the last deploy is not listed.
