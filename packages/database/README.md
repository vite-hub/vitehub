# @vite-hub/database

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Drizzle" src="https://img.shields.io/static/v1?label=Drizzle&amp;message=schema&amp;color=blue">
  <img alt="Vite" src="https://img.shields.io/static/v1?label=Vite&amp;message=discovery&amp;color=blue">
</p>

`@vite-hub/database` turns a colocated Drizzle schema into a generated `useDatabase()` lookup for server code.

## Install

```sh
pnpm add vite-hub @vite-hub/database drizzle-orm@1.0.0-rc.6
pnpm add -D drizzle-kit@1.0.0-rc.6
```

## Minimal API

```ts
// src/database.ts
import { defineDatabase } from "@vite-hub/database"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export default defineDatabase({
  schema: {
    notes: sqliteTable("notes", {
      id: integer("id").primaryKey({ autoIncrement: true }),
      title: text("title").notNull(),
    }),
  },
})
```

```ts
// server/api/notes.get.ts
import { useDatabase } from "@vite-hub/database"
import { defineEventHandler } from "nitro/h3"

export default defineEventHandler(() => {
  const { db, schema } = useDatabase("default")
  return db.select().from(schema.notes)
})
```

```ts
// vite.config.ts
import { vitehub } from "vite-hub"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [vitehub({ database: true })],
})
```

`@vite-hub/database/vite` exports `hubDatabase()`, the plugin that `vitehub({ database })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

Cloudflare D1 binds at most 100 parameters in one statement. `chunkParameters(values, { per, reserved, limit })` from `@vite-hub/database` splits values into arrays that fit one statement each: `per` is the parameters of one value (a Drizzle table counts its columns, for a multi-row insert), `reserved` the other parameters of the statement, and `limit` defaults to 100. It throws `DATABASE_CHUNK_VALUE_TOO_LARGE` when one value does not fit, and `DATABASE_CHUNK_INVALID_COUNT` when a count is not a whole number in range. A query to D1, through the binding or D1 HTTP, rejects with `DATABASE_D1_TOO_MANY_PARAMETERS` above 100 bound parameters, `DATABASE_D1_STATEMENT_TOO_LONG` above 100,000 bytes of SQL, and `DATABASE_D1_VALUE_TOO_LARGE` for a bound string or BLOB above 2,000,000 bytes ([D1 limits](https://developers.cloudflare.com/d1/platform/limits/)). When the build targets Cloudflare, `vite dev` runs the same checks on the local SQLite that stands in for D1.

The table shorthand covers inserts binding at most one parameter per column. The helper does not inspect row contents or SQL defaults. For SQL expressions with more bindings, supply a numeric `per` covering the maximum bindings of a whole row, including defaults: a one-column row containing `` sql`${first} || ${second}` `` needs `{ per: 2 }`.

```ts fragment
for (const chunk of chunkParameters(ids, { reserved: 1 })) {
  await db.delete(schema.files).where(and(eq(schema.files.ownerId, ownerId), inArray(schema.files.id, chunk)))
}
```

`withIdempotency(key, fn, { ttl, timeout, database })` from `@vite-hub/database` takes `ttl` and `timeout` as durations such as `"1d"` or `"5m"`. A number returns `RUNTIME_DURATION_INVALID`. It runs `fn` once for each key, such as a webhook delivery id or a queue message id, on every instance of the app. A repeat gets the stored JSON result without running `fn`, and a repeat while the first call runs gets `DATABASE_IDEMPOTENCY_IN_PROGRESS` in the `[error, data]` tuple. When `fn` throws, the key is free again. The keys live in the table `vitehub_idempotency_keys` of the Database, which the first call creates.

```ts fragment
const [error] = await withIdempotency(`rsvp-confirmation:${rsvpId}`, () => sendConfirmation(rsvpId))
if (error) return // Another delivery of this job is sending the mail.
```

`useLeases({ database })` from `@vite-hub/database` returns the leases of the app, in the table `vitehub_leases` of the default or only Database, which the first call creates. One server at a time holds a key. `acquire(key, { ttl, owner })` takes `ttl` as a duration such as `"1m"`. `get(key)`, `lease.renew()`, and `lease.release()` return `[error, data]`. It runs on every Database driver, D1 included: each operation is one SQL statement.

```ts fragment
const [error, lease] = await useLeases().acquire('sync:stripe-payouts', { ttl: '1m' })
if (error) throw error
if (lease) {
  try { await syncPayouts() }
  finally { await lease.release() }
}
```

`useScheduleStorage()` from `@vite-hub/database/schedule-storage` is the storage that Schedule runs use on Cloudflare. It keeps rows in the table `vitehub_schedule_kv` of the default or only Database, which the first call creates. The Schedule package calls it. You do not need to call it.

`useDatabaseRateLimit()` from `@vite-hub/database` counts fixed-window request budgets in the table `vitehub_rate_limit` of the default or only Database, which the first call creates. Every instance shares the counts, including each Cloudflare Worker isolate. It has the shape of `checkRateLimit()`: `const [error] = await useDatabaseRateLimit()(request, "signup", { key: address, limit: 5, window: "1m" })`, and a refused request has `error.code` `RATE_LIMIT_LIMITED` with `retryAfter` in `error.data`. Forms uses it when the app has a Database.

`afterCommit(tx, hook)` from `@vite-hub/database` runs `hook` after the outermost transaction of `tx` commits, and `await db.transaction()` resolves after the hooks. A rollback drops the hooks. A hook of a nested transaction runs when the outermost one commits. Outside an open ViteHub transaction it throws `DATABASE_AFTER_COMMIT_NO_TRANSACTION` or `DATABASE_TRANSACTION_ENDED`. A failed hook does not undo the commit: the call logs the error and does not reject.

`useOutbox()` from `@vite-hub/database` is the transactional outbox of the Default Database, in the table `vitehub_outbox`, which the first call creates. Queue uses it for `send(payload, { transaction: tx })` on drivers that keep jobs outside the Database. See the Queue README. You do not need to call it.

`vite-hub/events` saves typed app events in this outbox. Each file in `server/events/` is one listener, named by its file, and the default export is `on(eventName, handler)`. `emit(name, data, { transaction: tx })` saves one delivery per listener in the transaction, and `stageEvent()` gives the statements for `db.batch()` on D1. Each listener runs after the commit and retries alone. Enable Schedule for automatic recovery. Declare app events on the `HubEvents` interface of `vite-hub/events`. See [Database events](https://vitehub.dev/docs/database/events).

Queue names cannot contain a colon. To share the outbox with Queue, give your topics a prefix such as `events:notify`. The namespace is the part before the first colon. Pass `{ namespace: "events" }` to `claim()` and `list()`, or as the second argument to `retry()` and `prune()`. Without a namespace these methods see only topics without a colon. This also applies to a lookup by ID.

The built-in Forms, Comments and Auth stores can save an event in the outbox of a named ViteHub Database with the row that caused it. The first use of each source in a process needs the Default Database to register the source name. After the commit, Events transfers the event to the Default Database with the original ID, time and listeners. A sweep resumes interrupted transfers.

Events reserves the `vitehub-events`, `vitehub-event-keys`, `vitehub-event-sources` and `vitehub-event-relay` outbox namespaces. Use another namespace for custom outbox topics.

`joinTransaction(db, tx)` throws unless `tx` is an open transaction of `db`, or one nested in it: `DATABASE_AFTER_COMMIT_NO_TRANSACTION`, `DATABASE_TRANSACTION_ENDED`, or `DATABASE_AFTER_COMMIT_WRONG_DATABASE`. A primitive that writes in the transaction of the caller, such as Daemon state, calls it first.

## Vite Integration

`db.batch()` works on every driver: local SQLite, libSQL, D1, D1 HTTP, PGlite, and Postgres.
The batch executes atomically. Postgres and PGlite run it in one transaction. Use conditional statements in a batch when a
change must compare and update shared state without an interactive transaction.

For a plain Drizzle database from `drizzle-orm/node-sqlite` or `drizzle-orm/better-sqlite3`, use `withSqliteBatch` from `@vite-hub/database`.
It adds `batch()` to the same database. Pass query builders such as `db.insert(notes).values(note)` and `db.select().from(notes)`.
On these drivers, `db.run()`, `db.all()`, and `db.get()` execute immediately. The batch opens its own transaction, so it rejects inside an open transaction. The databases from `useDatabase()` already have `batch()`.

```ts
import { withSqliteBatch } from "@vite-hub/database"
import { drizzle } from "drizzle-orm/node-sqlite"

const db = withSqliteBatch(drizzle(":memory:"))
```

`useDatabase(name).capabilities` tells what the active driver supports: `batch`, `replicas`, and `transaction`. Each `false` flag has a reason. D1 and D1 HTTP have no interactive transaction, so `db.transaction()` there rejects with `DATABASE_OPERATION_UNSUPPORTED`, with `driver`, `operation`, and `reason`, and does not run the callback. Use `db.batch()` on D1. The local SQLite stand-in for D1 (`localLimits: "d1"`) rejects it too. `@vite-hub/database/capabilities` exports the capabilities of each driver, which `vitehub inspect capabilities database` prints.

```ts
// server/api/notes/seed.post.ts
import { useDatabase } from "@vite-hub/database"
import { defineEventHandler } from "nitro/h3"

export default defineEventHandler(async () => {
  const { db, schema } = useDatabase("default")
  await db.batch([
    db.insert(schema.notes).values({ title: "First note" }),
    db.insert(schema.notes).values({ title: "Second note" }),
  ])
})
```

A list that the handler builds works too. Type it with Drizzle's `BatchItem<"sqlite">`, or `BatchItem<"pg">` on Postgres. An empty list runs nothing and resolves `[]`. D1 rejects an empty batch, so ViteHub does not send it.

```ts
// server/api/notes/import.post.ts
import type { BatchItem } from "drizzle-orm/batch"
import { useDatabase } from "@vite-hub/database"
import { defineEventHandler, readBody } from "nitro/h3"

export default defineEventHandler(async (event) => {
  const { db, schema } = useDatabase("default")
  const { titles } = await readBody<{ titles: string[] }>(event) ?? { titles: [] }
  const writes: BatchItem<"sqlite">[] = []
  for (const title of titles) writes.push(db.insert(schema.notes).values({ title }))
  await db.batch(writes)
})
```

Each Database is `server/databases/<name>.ts`, or `server/databases/<name>/index.ts` when it has other files such as schema modules. `server/databases/default.ts` is the default database, and every other Definition sets the same `name` option. Its migrations are in `server/databases/<name>/migrations/`. The Vite forms `src/database.ts` and `src/<name>.database.ts` also work, but `src/database.ts` cannot be used beside named databases. Vite discovers those files, writes generated Drizzle artifacts, and lets server handlers import `@vite-hub/database`. Without a Definition, the Vite integration uses one empty default Database (from the package's internal default Definition module) with `database.connection` and migrations in `server/databases/default/migrations`. Pass `implicitDefault: true` to `resolveDBViteConfig()`, `discoverDatabaseDefinitions()`, or `inspectDatabaseDefinitions()` to resolve it the same way.

`db`, `schema`, and `useDatabase()` from `@vite-hub/database` read the Databases that the Vite integration generates for server code that Nitro builds. Nitro is the only host output. In plain `node`, outside Vite, `db` throws `DATABASE_DISABLED` and `useDatabase()` throws `DATABASE_NOT_FOUND`.

Application code calls `useDatabase()` with the discovered name. Use `default` for a Default Database. Without a name, `useDatabase()` returns the Default Database or the only Named Database. It throws `DATABASE_NAME_REQUIRED` when the app has several Named Databases, and `DATABASE_NOT_FOUND` for a name that has no Definition. Both errors list the Database names. It returns `{ db, schema, relations }`. Query `useDatabase(name).db`. `defineDatabase()` returns only the Definition, not a Drizzle database, because only the generated database has the merged relations and the migrations folder of the build.

Pass `relations` from Drizzle's `defineRelations(schema, r => ({ ... }))` to `defineDatabase()` to read related rows with `db.query.<table>.findMany({ with })`. The result of `with` is typed. Without `relations`, ViteHub uses `defineRelations(schema)`: every table, with no relations. A relation to a table that the merged database does not hold, or that holds another object for a table of the database, fails with `DATABASE_INVALID_RELATIONS`. For a table that a plugin adds, such as an Auth table, pass the table that the plugin exports.

In a Nuxt application, ViteHub also discovers Definitions in each layer's server directory. Definitions with the same name merge their tables into one database and one set of migrations in the application. The application Definition takes precedence over layer tables. Relations merge like tables: the relations of one table merge across layers, and the application wins a relation name. When the application sets `connection` or `cloudflare`, it replaces all layer options and must also set each option that a layer sets.

When the Nitro Vite plugin builds with a Cloudflare host, the Vite integration merges each resolved D1 binding into `nitro.cloudflare.wrangler.d1_databases` and copies the Definition's migration SQL to `.output/server/.vitehub/database/migrations/<binding>`. A Definition's binding replaces a Nitro binding with the same name.

A production build bundles libSQL only when a Database can reach a remote libSQL server: a `libsql:`, `http(s):`, or `ws(s):` connection URL, a URL from the environment, or a Definition that the build cannot read. A Cloudflare build whose Databases use D1 bindings or D1 over HTTP, or a Nuxt build with only D1-over-HTTP Databases, ships no libSQL client and no SQLite WASM. There, a Database without its D1 binding fails with `DATABASE_MISSING_CONNECTION`. Development and Node builds keep local SQLite.

## Migrations

`vitehub database generate` writes Drizzle migrations beside the Definition, one `<YYYYMMDDHHmmss>_<name>/migration.sql` folder each, as Drizzle Kit 1.0 does. Convert a `meta/_journal.json` folder from Drizzle Kit 0.x, or a folder of hand-written `.sql` files, such as Wrangler or NuxtHub files, once with `vitehub database up`. It runs `drizzle-kit up` on a complete 0.x folder, and moves other flat files to folders that keep their file names. Until then, `vitehub database generate`, `vitehub database migrate`, `migrateOnStart`, and test mode fail with `DATABASE_MIGRATIONS_OLD_LAYOUT`. For Cloudflare D1, commit the `d1-migrations.json` that keeps the Wrangler file name of each folder. When a change can be a rename, Drizzle Kit asks in a terminal. Without a terminal, or with `CI` set, `vitehub database generate` never asks: it fails with `DATABASE_GENERATE_AMBIGUOUS_CHANGE` and exit code 2, and prints one `--hints` command per answer. `--hints <json>` and `--hints-file <file>` give the answers ahead of time. `vitehub database migrate` applies the pending ones with Drizzle Kit. For D1 HTTP it applies them itself with Wrangler's migrations table (`cloudflare.migrationsTable`, default `d1_migrations`), so `wrangler d1 migrations apply` and `vitehub database migrate` agree on what is applied. Each file and its ledger row go in one request. Kit runs from the Database project root, including when Nuxt uses `app/` as its Vite root. The CLI resolves Kit from the application or the installed `vite-hub` facade, so it does not depend on an application binary on `PATH`.

For hand-written files, `up` records the schema from replaying the SQL on a temporary database, not from the current Definitions: SQLite for SQLite and D1, PGlite for Postgres. Postgres needs `@electric-sql/pglite` in the project for this. On Postgres, constraint and index names that Postgres or Drizzle Kit generated stay generated in the snapshot, so `generate` does not rename them. A Postgres file whose first line is `-- vitehub:no-transaction` replays statement by statement, outside a transaction, and keeps that line. `up` leaves the folder unchanged if the SQL cannot replay or the file order would change a journal timestamp. D1 HTTP can migrate flat SQL without conversion.

Connection URLs and tokens can use string literals or runtime environment declarations, including module-level variables initialized with those values. The generated Kit config reads environment values at invocation time and uses the Turso dialect for remote or authenticated libSQL. The migration check uses the same connection values. Local migration creates the database's parent directory after the check; generation and `--dry-run` do not create the database file.

```sh
pnpm vitehub database migrate --dry-run         # print pending migrations and their SQL, change nothing
pnpm vitehub database migrate                   # refuse pending migrations that lose data
pnpm vitehub database migrate --allow-data-loss # apply them, and skip the check
```

When a Database declares tables and its migrations folder is missing or empty, `vitehub database migrate` and `vitehub database reset` change nothing and fail with `DATABASE_MIGRATIONS_MISSING`. Run `vitehub database generate` first. A Database without tables and without migrations stays a no-op.

Before it applies anything, `vitehub database migrate` reads Drizzle's migrations table (`__drizzle_migrations`) of each database, or Wrangler's table for D1 HTTP, to find the pending migrations. It refuses `DROP TABLE`, `DROP SCHEMA`, a column drop with `ALTER TABLE`, `TRUNCATE`, `DELETE` without `WHERE`, and a SQLite table rebuild that does not copy every column of the previous Drizzle snapshot. It reports them with `DATABASE_MIGRATION_DATA_LOSS` and exits with code 1. The check skips a table that an earlier pending migration of the same run created or dropped, because the table has no rows from before the run, for example a create and a drop on a new database. A table that gets rows from an older table, like a SQLite rebuild of an existing table, stays in the check. For PostgreSQL, a table name without a schema, as Drizzle Kit writes it, counts until the run drops or renames that table, or runs a statement that can change the search path: `SET`, `RESET`, `SELECT`, `DO`, `CALL`, a schema statement, or `CREATE TEMP TABLE`. A schema-qualified name has no such limit. `TRUNCATE` needs `ONLY` on every target without `CASCADE`. After a SQLite temporary table is created, subsequent losses stay in the check because unqualified names can switch between temporary and permanent tables. `--dry-run` also exits with code 1 in that case, so CI can run it as a check.

The check connects to the migration target: the local SQLite file, remote libSQL, D1 HTTP with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (or the object-form `cloudflare.http` proxy's resolved `url` and `authToken`), or Postgres with the `postgres` package. When it cannot read the migrations table, it fails with `DATABASE_MIGRATION_CHECK_FAILED` and does not guess. The check also reads the migrations tables of other tools on SQLite, libSQL, and D1 HTTP: NuxtHub's `_hub_migrations`, Wrangler's `d1_migrations`, `cloudflare.migrationsTable`, and Drizzle's `__drizzle_migrations`. A migration that one of them lists is applied, by its Wrangler file name, that name without `.sql` (NuxtHub), its folder name, the old flat file name that its folder keeps (`20261027095547_0000_init` for `0000_init.sql`), or, in Drizzle's table, the SQL hash of a renamed folder. `--dry-run` prints them as `Applied before`. `vitehub database migrate` first records them in the table that it uses, Drizzle's for SQLite and libSQL and Wrangler's for D1 HTTP, and does not run them again. A table name that now has another number fails the check. Postgres and PGlite read Drizzle's table first. If it does not list every migration, they check `_hub_migrations` only in the first active schema in the session's `search_path` and in `migrationsSchema`; they stop if a history row matches more than one migration. A migration that `_hub_migrations` lists gets its row in Drizzle's table, in the same locked transaction, and does not run again. `--dry-run` prints these as `Applied before`, and names that match no folder as `Not in the migrations folder`. Those names do not block. `migrateOnStart` on SQLite reads only Drizzle's table. `migrateOnStart` on D1 HTTP reads the same tables as this check. Wrangler applies the migrations of a native D1 binding, so that path has no check.

The CLI and startup refuse a legacy ledger upgrade when overlapping timestamp or hash updates would assign different folder names to one row. Drizzle Kit can replay applied SQL in that case. Verify and repair the ledger upgrade on a database copy before retrying.

`vitehub database export` writes a SQL dump of each database without a build. It reads the local SQLite file by default. `--remote` reads remote libSQL, Cloudflare D1 through the D1 export API (like `wrangler d1 export --remote`), an object-form `cloudflare.http` proxy, or Postgres through `pg_dump`. `--stage <name>` loads that mode's Vite env files, `--database <name>` picks one database, and `--output <file>` sets the file. SQLite-family dumps use Wrangler's format, so `wrangler d1 execute --file` and `sqlite3` can restore them. Failures print `DATABASE_EXPORT_FAILED`.

`vitehub seed` runs the seed file of each database: `seed.ts` beside its migrations folder, such as `server/databases/default/seed.ts`. The default export gets `{ db, schema }`; type it with `satisfies DatabaseSeed<"name">`. It writes the local database by default and needs `--remote` for any other, with the same `--stage` and `--database` flags as export. It refuses a database with pending migrations (`DATABASE_SEED_PENDING_MIGRATIONS`). A missing file prints `DATABASE_SEED_NOT_FOUND`, and other failures `DATABASE_SEED_FAILED`. ViteHub does not bundle `drizzle-seed`; install it and call it inside the seed file for fake data.

`vitehub database sql "<query>"` runs SQL on one database and prints the rows of each statement as a table. Without a query, it reads stdin. `--json` prints `{ columns, rows, rowsAffected }` for each statement. `vitehub database drop` drops every table and view of one database, and the migrations table, in one transaction. It asks first, and needs `--yes` without a terminal. `vitehub database reset` drops the same way, then applies the migrations of that database again. They use the local SQLite file or PGlite folder by default, and need `--remote` for any other database. They take `--stage` and `--database` like `export`. Failures print `DATABASE_SQL_FAILED`, `DATABASE_DROP_FAILED`, or `DATABASE_DROP_NOT_CONFIRMED`.

Local SQLite, libSQL, and object-form D1 proxy exports reject contentless FTS5 tables (`content=''`) to avoid losing their search indexes. Use a SQLite backup that preserves FTS shadow tables for these databases.

Object-form D1 proxies read tables without a usable rowid pagination key in one query to avoid skipping or duplicating rows during concurrent writes. If the query exceeds the proxy's response limit, the export fails without publishing a dump; use the native D1 export API instead. A native D1 binding with a configured remote libSQL `connection.url` exports libSQL instead.

```sh
pnpm vitehub database export                             # local SQLite to .vitehub/exports/database/
pnpm vitehub database export --remote --stage production # the deployed database
```

A self-hosted Node build applies migrations itself when the server starts. The build writes each database's migrations into the server output, and a Nitro plugin that Nitro loads before the server listens applies them. Postgres databases and local SQLite files migrate on start by default when the build's host is Node. A SQLite URL from the environment is checked when the server starts: a local file migrates, and remote libSQL is skipped. Cloudflare and Vercel builds do not migrate on start by default. `migrateOnStart: true` also migrates D1 over HTTP and fails the build on other hosts, and `migrateOnStart: false` turns it off. `vite dev` and `nuxt dev` also apply the pending migrations of local SQLite files and PGlite when they start. When the app sets `migrateOnStart` to `true` or an object, they migrate Postgres servers too, under the same lock. A failed migration in development is logged, and the server keeps running. SQLite and Postgres apply all pending migrations in one transaction per database, with Drizzle 1.0's ledger: a migration folder is pending when the `name` column does not list it. A Drizzle Kit 0.x ledger gets `name` first, as Drizzle 1.0 adds it. On Postgres and PGlite, a migration that NuxtHub's `_hub_migrations` lists gets its row in Drizzle's ledger and does not run again, as with `vitehub database migrate`. D1 over HTTP uses Wrangler's migrations table, like `vitehub database migrate`. Each file and its ledger row are applied together, so earlier files stay applied if a later file fails. A file that drops a table that an earlier pending file creates goes in one request with that file. Several servers with the same migration history can start together on D1 without a lock: the ledger's `name` is unique, so D1 rolls back the copy of a migration that a second server sends, and that server finds the row and goes on. Use one migration owner per D1 ledger. Startup refuses data loss unless `migrateOnStart: { allowDataLoss: true }` or the server starts with `VITEHUB_DATABASE_ALLOW_DATA_LOSS=1`. `allowDataLoss` also takes a list of migration folder names, and the variable takes a comma-separated list: a listed migration may lose data, and any other migration that loses data still stops the start. The variable accepts the loss for one start of a built server, such as a container. A failed migration stops the server, with `DATABASE_MIGRATION_FAILED` for Postgres.

`migrateOnStart: { backup: true }` copies each local SQLite file with `VACUUM INTO` before the server applies its pending migrations, and only when one is pending and the database is not empty. The copies go to `backups/` beside the file, as `<file name>-<UTC time>-before-<last pending migration><extension>`, and the 3 newest copies of each file stay. `{ keep, dir }` changes the count and the folder; a relative `dir` starts at the working directory. A failed copy stops the start before any migration with `DATABASE_MIGRATION_BACKUP_FAILED`. Postgres, D1 over HTTP, remote libSQL, and in-memory databases fail the build, or the start for an environment URL, with `DATABASE_MIGRATION_BACKUP_UNSUPPORTED`. `ensureMigrations()` makes the same copy.

On Postgres, the transaction first takes the advisory lock `pg_try_advisory_xact_lock(hashtext('vitehub:migrations'))` and keeps it until the commit. Several instances can start together: one migrates, and the others try again every 500 ms, then find nothing pending. They do not block in a transaction, so a `CREATE INDEX CONCURRENTLY` of the first instance does not deadlock with them. `vitehub database migrate` applies Postgres migrations with the same migrator and lock, not with Drizzle Kit. A Postgres Database on PGlite uses the same migrator and ledger rows. Definitions on one Postgres database, as the server reports it (`current_database()` and the server start time in Unix seconds, the same for every session), share its ledger and, by default, migrate in one transaction. The ledger is in the schema `drizzle`, or in `migrationsSchema`.

A Postgres migration file whose first line is `-- vitehub:no-transaction` runs outside the transaction, one statement at a time, for `CREATE INDEX CONCURRENTLY`, `VACUUM`, and other statements that Postgres refuses in a transaction (`25001`). The run then keeps one connection with the session-level lock `pg_try_advisory_lock` on the same key, commits the other files around it in transactions, and records the marked file after its last statement. It needs a session connection, not a transaction-mode pooler such as PgBouncer. A failed statement keeps the statements before it and throws `DATABASE_MIGRATION_PARTLY_APPLIED` with the invalid indexes that the file left, so write the statements with `IF NOT EXISTS`. While the index of a named `CREATE INDEX CONCURRENTLY` stays invalid, the next run throws the same code. A file that ends inside its own `BEGIN` also throws it, and ViteHub rolls that transaction back. A failed write to the migrations table after the last statement throws the same code. Without the marker, such a statement throws `DATABASE_MIGRATION_FAILED`, and its fix names the marker. `--dry-run` marks the file `(outside a transaction, one statement at a time)`. To use a new enum value in the next pending migration, mark the file that adds it so it commits first. SQLite, libSQL, and D1 ignore the marker.

With `migrateOnStart: true`, another host and remote libSQL fail with `DATABASE_MIGRATE_ON_START_UNSUPPORTED`. Definitions sharing a SQLite file or a Postgres database must not have one folder name with different SQL; otherwise startup refuses all changes with that error. SQLite has no lock across processes: run one server process per database file.

The runtime opens a local `file:` database with a busy timeout of 5 seconds. When another process holds the SQLite lock, a statement waits for it and does not fail at once with `SQLITE_BUSY`. Without that wait, `@libsql/client` 0.18 can lose writes that it reported as done. This wait blocks the server thread with native SQLite, so keep writes on a shared file short.

In one process, writes and transactions take turns in a queue for the file. An operation that does not get its turn within 5 seconds fails with `SQLITE_BUSY` without blocking the server thread. A write on `db` inside a `db.transaction()` callback on the same file throws `DATABASE_WRITE_INSIDE_TRANSACTION` instead of waiting for its own transaction. Statements on `tx` and ordinary reads on `db` skip the queue. In a WebContainer, use `tx` for reads inside the callback too: the SQLite WASM driver can make a read on `db` wait for the transaction to end.

A Cloudflare Worker cannot migrate D1 when it starts. With `migrateOnDeploy: true`, a Cloudflare build puts `npx wrangler d1 migrations apply <binding> --remote --config <wrangler.json> && ` before the deploy command in `nitro.json`, once for each D1 binding whose migrations it copies into the server output. `vitehub deploy` supports the generated `npx wrangler deploy --config ...` command and its migration steps, not arbitrary commands. It applies the pending migrations without a prompt and stops before deploy if a migration fails. `vitehub deploy --preview` and `--temporary` apply none.

`nitro deploy --prebuilt` uses `commands.deploy` from the loaded Nitro config (the preset's command by default), not from `nitro.json`. Workers Builds runs the deploy command set on the Worker. Put the migrate steps before the deploy for either path. For Workers Builds, the D1 databases must already exist, the build token needs D1 Write, and the migration and deploy commands must use the same Wrangler environment.

Without `migrateOnDeploy`, `vitehub deploy` reads the migrations table of each D1 binding and stops with `SETUP_DEPLOY_D1_MIGRATIONS_PENDING` when the build has a migration that the table does not list. The default Nitro prebuilt deploy command and a plain `wrangler deploy` do not apply migrations or warn about pending ones. Another host, D1 over HTTP, PGlite, and SQLite on Vercel fail the build with `DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED` when `migrateOnDeploy` is on.

For Postgres on Cloudflare and Vercel, `migrateOnDeploy: true` applies the pending migrations after a deploy build compiles, with the migrator and lock of `vitehub database migrate`. A deploy build is the build of `vitehub deploy` without `--preview` or `--temporary` (it sets `VITEHUB_MIGRATE_ON_DEPLOY=1`), or a Vercel build with `VERCEL_ENV=production`. The migration URL is `connection.url` or the PG* variables of the build environment. Without one, the build stops with `DATABASE_MIGRATE_ON_DEPLOY_URL_MISSING` before any migration. Other builds, Workers Builds, and `vitehub deploy --no-build` apply none.

`ensureMigrations(name?)` from `@vite-hub/database` applies the same migrations from server code, for example a Nitro task, a Nitro plugin, or an app test. It runs the start path, with the Postgres lock, once for each Database in the process: parallel calls and later calls share the run, and the start plugin shares it too. A failed run is forgotten, so the next call tries again. A new run waits for the run before it, so Definitions that share a SQLite file apply each migration once. It works in a build with `migrateOnStart: false`. A Cloudflare or Vercel build ships no migrations, and the call rejects with `DATABASE_MIGRATE_ON_START_UNSUPPORTED`. In app tests, it skips SQLite Databases, which already have their migrations.

## Contributed tables

Packages can add Drizzle tables to an application's Database from their own Vite plugin with `vitehub.databases`. Each entry has the shared contribution shape `{ name, definition: { module, export }, reason? }`, where `export` holds an object of tables. Database entries can also set `database` and `dialect`. `tables`, such as `{ historyRefs: "history_refs" }`, lists every table of the export with its SQL name, so the build does not load the module, or drizzle-orm, while it resolves the Vite config. Without `database`, the tables go to the default or only Database:

```ts
const plugin = {
  name: "my-package/vite",
  vitehub: {
    databases: () => [{
      name: "history",
      definition: { module: "my-package/schema", export: "historySchema" },
      reason: "Stores Workspace history.",
    }],
  },
}
```

A Nuxt module adds the same plugin to `nuxt.options.vite.plugins` during setup.

A table contribution can check the tables that the app supplies with `validateAppTables(columns)`. During generation, Database passes a map from each app schema key to its Drizzle column keys after it merges the layers. Throw a diagnostic if a required column is missing.

A package that keeps data in a Database with its own SQL, and has no Drizzle tables, contributes an entry without `definition`: `{ name, reason?, database?, dialect? }`. ViteHub checks its target and dialect as for tables, and `vitehub inspect` lists it as `Used by`.

A package can also contribute a whole Database with `{ name, definition, reason? }`, where `definition` is the absolute path of a module that default exports `defineDatabase({ schema })`. Use it for a named Database that the package owns. For the default Database, read [The default Database](#the-default-database). The contributed Database behaves like one in `server/databases/`, keeps its migrations where that Definition would (`server/databases/default/migrations/` for `default`), and shows `Contributed by`, `Reason`, and `Migrations` in `vitehub inspect`. A name that the application already defines fails with `DATABASE_DUPLICATE_DEFINITION`.

Contributed tables are in the generated Drizzle schema, so `vitehub database generate` writes their migrations. They are also in `useDatabase(name).schema`, the generated types, `vitehub inspect`, and the Console. A table contribution can set `relations` to the name of an export of `definition.module` that holds `defineRelationsPart()` of its tables. The target Database merges them before the relations of its Definition. A contribution name, key, or SQL table name used twice fails with `DATABASE_DUPLICATE_TABLE`. A missing or ambiguous target fails with `DATABASE_INVALID_CONTRIBUTION_TARGET` and lists the Database names. `resolveDefaultDatabase(names)` from `@vite-hub/database/config` returns the same default or only Database.

### Contributed SQL migrations

A table contribution or a use without tables can set `migrations` to the absolute path of a folder of `.sql` files. `vitehub database generate` adds each file that the target Database does not have yet to its migrations folder, as `<timestamp>_<name>_<file>/migration.sql`, after the migrations it generates and in file name order. A Postgres file that only has `CREATE EXTENSION` statements, and `CREATE SCHEMA` for them, goes before the generated migrations, so a contributed table can use a type such as `vector`. Commit the folders. Every migration path (`vitehub database migrate`, D1, migrate on start, app tests) then applies them once, and a later generate finds them and adds nothing. A file named `<name>.<dialect>.sql` applies only to a Database of that dialect. ViteHub puts a `--> statement-breakpoint` between statements at the semicolons outside quotes and comments, and copies a file that already has breakpoints as written. `vitehub inspect` shows a `Contributed migrations` field with the files that still need a generate. A production build fails with `DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED` when contributed SQL is missing or generated migration history lacks a contributed table or column. If a migration folder lacks `migration.sql`, restore the file. When custom or hand-written SQL leaves the schema unknown, the check follows ordinary `CREATE TABLE`, `ALTER TABLE … RENAME TO`, and `DROP TABLE` statements in migration order. It reads folders on all targets and flat SQL files on D1. It does not check columns or evaluate dynamic SQL in this case.

### The default Database

A package that needs a Database does not add one. It contributes its tables, or a use without tables, and leaves `database` unset (or sets `"default"`). When the app has no Database Definition, the Database integration adds the implicit `default` Database once, for all of them, in Vite and in Nuxt:

- It has no tables of its own, keeps migrations in `server/databases/default/migrations/`, and uses the `dialect` of the contributions for it (SQLite when none sets one). Two different dialects fail with `DATABASE_INVALID_CONTRIBUTION_TARGET`.
- `vitehub inspect definitions --kind database` shows `Definition: Implicit` with the plugins that need it, and each contribution with its `reason`.
- `database: { dialect: "postgresql" }` makes it a Postgres Database without a Definition file, such as for an app with an empty schema and hand-written SQL migrations. The same option takes `driver` (`postgres-js`, `supabase`, `drizzle-postgres`, `node-postgres`, or `pglite`), `migrationsSchema`, `connection` (`url`, `max`, `replicas`), and `cloudflare` (`hyperdriveId`, `binding`). ViteHub writes a Definition with these values to `.vitehub/`, so the CLI, inspection, and provisioning read it like a Definition file. A `driver` other than a Postgres driver with `dialect: "postgresql"` fails with `DATABASE_INVALID_DRIVER`.
- When the app adds `server/databases/default.ts`, the tables move to it and keep the same migrations directory. The Definition replaces the Postgres `database` options.
- Several Database Definitions without one named `default` are ambiguous for a contribution without `database`, and fail with `DATABASE_INVALID_CONTRIBUTION_TARGET` with the names to choose from.

The CMS preset, Comments, Connections, and Auth's `authDatabase()` use this rule.

## Remote D1 development

`vite dev` uses local SQLite by default. Set `remote: true` on a Database Definition to query its real D1 database during development. Writes then change real data.

```ts fragment
export default defineDatabase({
  cloudflare: {
    databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID,
  },
  remote: true,
  schema,
})
```

`remote: true` uses the D1 HTTP path of `cloudflare.http: true`: Cloudflare's API with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. It applies even when a local D1 binding exists. The first query prints `Database "<name>" is remote` with the database id, and `vitehub inspect definitions --kind database` shows `Development: Remote`. Builds ignore `remote`, so the build output does not change. `vitehub database migrate` follows `cloudflare.http`, not `remote`.

`cloudflare.http` also makes `vite dev` remote, so in development it is an alias of `remote: true`. `true` uses Cloudflare's API; an object selects an authenticated D1-compatible proxy. Unlike `remote`, it also selects D1 over HTTP in hosted output without a binding, such as Vercel. `remote: false` with `cloudflare.http` fails with `DATABASE_REMOTE_CONFLICT`. `remote` is not a Postgres option.

Set `cloudflare.readReplication: true` (or `readReplication: true` on a D1 integration) to read from D1 read replicas. Each request gets one D1 session. A request with a method other than GET, HEAD, or OPTIONS starts on the primary database and returns a `vitehub-d1-bookmark-<binding>` cookie, so the same client reads its own writes next. A GET, HEAD, or OPTIONS request, such as an OAuth callback, returns the cookie when its session may have written. Work outside a request uses the primary database. `vitehub provision run` turns on replication for the database: the one with the set `cloudflare.databaseId`, else the one with `databaseName`. Its plan shows an `update` action when an existing database does not replicate yet. A set `cloudflare.databaseId` is never created or looked up by name, and provisioning records no id for it. D1 over HTTP and SQLite ignore the option.

Remote access is explicit. Local development uses SQLite unless the Definition sets `remote: true`, or the Definition or its integration configures `cloudflare.http`. Cloudflare output prefers a matching D1 binding.

A Definition inherits the integration resource when it omits both `databaseId` and `databaseName`. Setting either selects its own resource, so it inherits no integration database ID, name, or preview ID. Other D1 settings still inherit their defaults. HTTP proxy URLs and tokens inherit by field. Both must be available after inheritance for HTTP access to work.

A literal resource field that reads an Env value remains owned when that value is absent. It can use its own provisioned ID, but it does not fall back to the integration resource.

Native D1 output requires a Cloudflare block that ViteHub can read as a literal. An identifier, top-level spread, or other opaque resource expression fails the provider build when no D1 HTTP or remote libSQL connection is known. This rule also applies when the evaluated block would inherit the integration resource. Use a literal block for native output, or configure HTTP or libSQL access.

Keep an explicit `cloudflare` property in the Definition when its value is opaque. If the whole Definition hides that property in an identifier or spread, set `database: { driver: 'cloudflare' }` in `vitehub()` to declare D1 intent. Without that declaration, a wholly hidden Definition does not project native D1 output. Opaque local SQLite Definitions remain supported.

An owned native resource must resolve a nonblank database name at build time. Its ID comes from `databaseId` or its own provisioned ID. Without one, the build writes the binding without `database_id`, and `vitehub deploy` provisions the database before the build. Use D1 HTTP or remote libSQL access when the resource values become available only at runtime.

Named Definitions without an explicit binding use their per-name binding, such as `DB_ANALYTICS`. A default Definition retains the integration binding. Named Definitions can inherit the integration resource through different binding names. Generated native D1 bindings must have unique names, including bindings for identical resources. Set distinct `cloudflare.binding` values when explicit bindings or normalized names collide.

An opaque Definition that selects its own resource uses remote HTTP or libSQL access. It does not use a native binding, including an explicit binding that matches the integration resource.

Provisioned IDs remain fallbacks for runtime Env values in direct Vite and Nuxt output. A value supplied at runtime takes precedence. An opaque Definition that selects its own resource does not receive the integration resource's provisioned ID. Provision state is read from the Vite root even when `projectRoot` sets another root for Definitions and generated files.

A Definition connects only where `connection` says. Without it, the local runtime uses the local SQLite file and warns once with `DATABASE_URL_VARIABLE_IGNORED` when `TURSO_DATABASE_URL`, `LIBSQL_URL`, or a libSQL `DATABASE_URL` is set. Write `connection: { url: process.env.TURSO_DATABASE_URL }` to use it.

When a libSQL connection URL or auth token changes at runtime, the next database
access creates a client with the new credentials and closes the previous client.
Credential refresh is therefore a lifecycle boundary: await outstanding database
work before changing the credential, because libSQL closes can abort operations
that are still in flight.

## Postgres

Set `dialect: "postgresql"`, declare tables with `drizzle-orm/pg-core`, and install `postgres` in the app.

```ts
// server/databases/default.ts
import { defineDatabase } from "@vite-hub/database"
import { pgTable, serial, text } from "drizzle-orm/pg-core"

export default defineDatabase({
  dialect: "postgresql",
  cloudflare: { hyperdriveId: process.env.CLOUDFLARE_HYPERDRIVE_ID },
  connection: { url: process.env.DATABASE_URL },
  schema: {
    notes: pgTable("notes", {
      id: serial("id").primaryKey(),
      title: text("title").notNull(),
    }),
  },
})
```

ViteHub queries Postgres with postgres.js through Drizzle. A Cloudflare Hyperdrive binding (`HYPERDRIVE`, or `HYPERDRIVE_<NAME>` for a Named Database) takes precedence over `connection.url`. On Cloudflare Workers, each request gets its own client, because Workers cannot reuse a socket across requests. On other hosts, including `nuxt dev` with Cloudflare bindings, requests share a process pool. Hyperdrive uses a separate pool so a binding cannot close the configured connection. When a long-running Nitro Node or Bun server stops on `SIGTERM` or `SIGINT`, a Nitro plugin ends every pool of the process, read replicas and both drivers included, after the shutdown drains and the Nitro `close` hooks. It opens no client. Presets that use the `node-server`, `node-cluster`, or `bun` entry load it, including `render-com`. Development, prerender, and serverless builds do not load it. The client drops server notices, such as `relation already exists, skipping`, and prints each Postgres warning with `console.warn`. When `cloudflare.hyperdriveId` resolves at build time, Cloudflare output and Nitro Wrangler config get the `hyperdrive` binding.

`migrationsSchema: "app"` keeps Drizzle's migrations table in the schema `app` instead of `drizzle`, on Postgres and PGlite. On a Postgres server, ViteHub does not create that schema: create it first, or migrate and start fail with `DATABASE_MIGRATION_SCHEMA_MISSING`. On PGlite, ViteHub creates it after the pending migrations, in the same transaction, so a migration can create it. The generated Kit config gets `migrations: { schema }`, so `drizzle-kit migrate` uses the same table. The table in the schema is the only history: ViteHub never reads history from the table in `drizzle` and never writes to it. When the table in `drizzle` records a pending migration, by folder name and SQL hash, or by SQL hash and time, migrate, `--dry-run` and start fail with `DATABASE_MIGRATION_LEDGER_MISPLACED`, and the fix prints the SQL that copies those rows. A row there that lists a folder name with other SQL, or SQL under a name that no local folder has, stops that folder or a pending migration with that SQL hash, but the fix prints no row for it. A table in `drizzle` that the role cannot read does not block. Definitions on one Postgres database must set the same value, or they fail with `DATABASE_MIGRATION_SCHEMA_CONFLICT`. When the role cannot read the ledger's schema (no `USAGE`), or must create the ledger without `CREATE` on the database (for `drizzle`) or on the schema, migrate, `--dry-run`, and start fail with `DATABASE_MIGRATION_SCHEMA_DENIED` before any change. The fix prints the `GRANT` to run with `vitehub database sql`, or points to `migrationsSchema`. A SQLite Definition fails with `DATABASE_UNKNOWN_OPTION`. `vitehub database drop` keeps the schema on a Postgres server and drops it on PGlite.

Before changing the ledger schema of an existing database, verify which migrations this app has applied and copy only those rows to the new ledger before running migrations. Leave any shared ledger intact. The guard does not detect every missing history row, including rows in an unreadable ledger or in a previous custom schema.

`driver: "node-postgres"` uses `pg` and its Pool instead of postgres.js, with the same connection rules. Install `pg` in the app. The app loads only the drivers that its Definitions use, and `migrateOnStart` and `vitehub database migrate` use the Pool too.

`driver: "drizzle-postgres"` uses Drizzle's own driver from `drizzle-orm/postgres`, so the app needs no driver package. It is opt-in and runs on Node only: a Cloudflare build fails with `DATABASE_DRIVER_HOST_UNSUPPORTED` (drizzle-orm#6735). The build keeps the transport that a bundler drops (drizzle-orm#6715). KV, Agent State, and the Agent Invocation journal cannot use it and fail the build.

`connection.replicas` takes read replica URLs, like `[process.env.DATABASE_REPLICA_URL]`. ViteHub opens one client of the Definition's driver for each one and returns Drizzle's `withReplicas()` database. `db.$replica` reads from one replica, picked at random. Other queries, writes, and transactions use `connection.url`. Empty entries are skipped. A Hyperdrive binding and PGlite ignore the replicas, and then `db.$replica` is `db`. Inspection shows their number, not their URLs.

`connection.max` caps connections in each query pool, for postgres.js and node-postgres. It defaults to 10, and each replica pool gets the same limit. Dedicated listeners and separate service pools do not count toward it. Inside a Cloudflare request, each query pool keeps its limit of 5. A value outside the whole-number range of 1 to 4,294,967,295 fails with `DATABASE_INVALID_POOL_SIZE`.

Outside a Cloudflare request, when `connection.url` is not set or its environment variable is empty, postgres.js reads the standard PG* environment variables: `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` (or `PGUSERNAME`), and `PGPASSWORD`. Use them for container deploys that give discrete credentials instead of a URL. A URL always takes precedence. Vercel Functions read them too. Workers ignore PG* variables.

`tx.$query(text, params)` runs one SQL statement with positional `$1`, `$2` parameters on the transaction of `db.transaction()` and returns its rows as objects. It works on postgres.js, node-postgres, Drizzle's Postgres driver, and PGlite, and a nested `tx.transaction()` has it too. It is not named `query`, because Drizzle keeps `tx.query` for its relational API. It rejects with `DATABASE_TRANSACTION_ENDED` after the callback ends. The Queue postgres provider uses it to save a job in the transaction. `db.$query(text, params)` runs one statement the same way on the primary database, outside a transaction. SQLite, libSQL, and D1 have `db.$query()` and `tx.$query()` too, with `?` parameters, but D1 has no `db.transaction()`, so it has no `tx.$query()`. `isDatabaseTransaction(value, dialect?)` tells a `tx` from the root `db`. `$query<Row>()` types the rows as `Row[]` without a check. `DatabaseTransaction<"name">` is the type of `tx` on a registered Database, and `DatabaseTransaction` is the one of the default Database.

`db.transaction()` on Postgres runs the callback again, up to 3 more times with a short random wait, when the transaction fails with `40001` (serialization failure) or `40P01` (deadlock), in the error or in its `cause` chain. The callback can run more than once, so keep side effects that are not safe to repeat outside it. Only the outermost transaction retries, never a nested savepoint, and a committed transaction never runs again. This applies to Postgres only, not to SQLite, libSQL, or D1.

`getPostgresConnectionUrl(name = "default")` from `@vite-hub/database/postgres` returns the URL that a Postgres Database connects to outside a request: the Hyperdrive binding, then `connection.url`. It returns `undefined` for a Database that is not Postgres, or that connects through PG* variables, throws `DATABASE_MISSING_CONNECTION` when a Postgres Database has no connection, and opens no client. Workflow uses it so that OpenWorkflow keeps its runs in the same database.

`vitehub database generate` writes Drizzle Kit migrations with `dialect: "postgresql"`. `vitehub database migrate` checks every destination before it opens a database. If a declared `connection.url` is empty, set its environment variable, `PGHOST`, or `PGDATABASE`. Otherwise the command fails with `DATABASE_MISSING_CONNECTION`, including with `--dry-run` or `--allow-data-loss`. Use `--local` to require SQLite files or PGlite and `--remote` to require servers or D1 HTTP. Neither flag changes the destination. Query a Postgres Definition through `useDatabase()`; `defineDatabase()` returns only the Definition.

Use [Supabase Postgres](https://vitehub.dev/docs/guides/supabase) with `database: { dialect: "postgresql", driver: "supabase" }`. It uses postgres.js and requires `SUPABASE_DB_URL` or an explicit `connection.url` outside Hyperdrive. Use a direct or session pooler URL for migrations.

Without a `driver`, a Hyperdrive binding, a declared URL, and PG* variables, `vite dev`, `nuxt dev`, app tests, and `vitehub database migrate` run a Postgres Database on [PGlite](https://pglite.dev), a Postgres in the Node process. `vitehub database migrate` prints a line when it does so. `driver: "postgres-js"`, `driver: "drizzle-postgres"`, and `driver: "node-postgres"` turn this fallback off: they fail with `DATABASE_MISSING_CONNECTION` instead. Install `@electric-sql/pglite` in the app; ViteHub loads it only then. The data is in `.vitehub/data/database/pglite`, or `.vitehub/data/database/<name>.pglite` for a Named Database, and app tests get an in-memory PGlite with the migrations. App tests use that in-memory PGlite for every Postgres Database, also with a URL, PG* variables, or a `driver`, so a test never connects to a Postgres server. PGlite opens its folder in one process, so stop the dev server before `vitehub database migrate`. `driver: "pglite"` uses PGlite there even with a URL, and a production build with it fails with `DATABASE_PGLITE_IN_BUILD`. Production output never includes PGlite.

`vitehub database migrate` uses the Database Definition for PGlite and rejects `--config`. To use a separate Drizzle Kit config, run `drizzle-kit migrate --config <file>` directly. For every Postgres Database, on a server or on PGlite, ViteHub checks branched snapshots with `drizzle-kit check` before running any migrations. A linear snapshot chain or SQL-only migrations do not need Drizzle Kit.

## Request stats

With the evlog Nitro module registered, each request's wide event gets `database: { calls, ms, maxConcurrent }`: the calls to any database (a batch is one call), the milliseconds with at least one call in flight, and the most calls in flight at once. A Nitro middleware (`runtime/request-stats`) gives each request its own count, and each driver client (D1 binding, D1 over HTTP, libSQL, postgres.js) reports its calls to it. `db.$client` stays the app's own client (the request's D1 session under read replication), and calls made directly on it are not counted. Calls after the response are not counted, and without evlog nothing is measured. See [Server API](https://vitehub.dev/docs/database/server-api#see-database-work-on-each-request).

## Nuxt D1 host wiring

Nuxt apps can declare one D1 database resource in `vite-hub/nuxt` and let it wire framework consumers and Cloudflare output.

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt", "@nuxt/content"],
  vitehub: {
    host: "cloudflare",
    database: {
      driver: "cloudflare",
      databaseName: "app-content",
    },
  },
})
```

`driver` takes only `"cloudflare"` unless `dialect` is `"postgresql"`; an unsupported driver fails with `DATABASE_UNKNOWN_DRIVER`. Run `vitehub provision run --host cloudflare` once to create or resolve the database and write its non-secret id to `.vitehub/provision.json`. `vite-hub/nuxt` reads that state, configures Nuxt Content, merges the D1 binding into `nitro.cloudflare.wrangler.d1_databases`, and stages discovered migrations. Without `databaseId` or provision state, the build writes the binding with `database_name` only, and `vitehub deploy` provisions the database before it builds. A matching binding with a `database_name` that is already in Nitro Wrangler config is kept.

A Definition that owns a different D1 resource must use a binding that differs from the Nuxt host's `vitehub.database.binding`. Nuxt rejects native bindings that would point Content and the Definition at different resources through the same binding. One Definition with statically fixed database ID and name values that match the host can share that binding. Generated binding names must remain distinct between Definitions. Env declarations require a distinct binding, including declarations with a provisioned default.

Off Cloudflare, a production build gives Nuxt Content the default Database when the app sets no `content.database`: Postgres with `connection.url` becomes `{ type: "postgresql" }`, and a remote or env libSQL URL becomes `{ type: "libsql" }`. Env values stay empty in the build, and a generated Nitro plugin reads them when the server starts. See [Nuxt Content](https://vitehub.dev/docs/database/hosts#nuxt-content).

`@vite-hub/database/nuxt` is internal. `vite-hub/nuxt` loads it, and it can change in any release. Do not add it to Nuxt `modules`.

Built on [Drizzle ORM](https://orm.drizzle.team/), [Drizzle Kit](https://orm.drizzle.team/docs/kit-overview), [libSQL](https://www.npmjs.com/package/%40libsql/client), [postgres.js](https://github.com/porsager/postgres), and Cloudflare [D1](https://developers.cloudflare.com/d1/) and [Hyperdrive](https://developers.cloudflare.com/hyperdrive/) bindings when deployed to Cloudflare.

Learn more at [vitehub.dev](https://vitehub.dev).
