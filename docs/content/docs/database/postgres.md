---
title: Postgres databases
description: Define Postgres databases with postgres.js, node-postgres, custom migration schemas, read replicas, and local PGlite.
navigation.title: Postgres
navigation.order: 10
icon: i-lucide-database
---

## Define a Postgres database

Set `dialect: 'postgresql'`, use `drizzle-orm/pg-core`, and install [`postgres`](https://github.com/porsager/postgres):

```bash
pnpm add postgres
```

```ts [server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'

export default defineDatabase({
  dialect: 'postgresql',
  cloudflare: { hyperdriveId: process.env.CLOUDFLARE_HYPERDRIVE_ID },
  connection: { url: process.env.DATABASE_URL },
  schema: {
    notes: pgTable('notes', {
      id: serial('id').primaryKey(),
      title: text('title').notNull(),
    }),
  },
})
```

| Option | Type | Description |
| --- | --- | --- |
| `connection.url` | `DatabaseConfigValue` | Postgres URL for the app and the CLI. |
| `connection.replicas` | `DatabaseConfigValue[]` | Read replica URLs. |
| `connection.max` | `number` | Connection limit for each query pool. Defaults to 10. |
| `cloudflare.binding` | `string` | Hyperdrive binding. Defaults to `HYPERDRIVE` or `HYPERDRIVE_<NAME>`. |
| `cloudflare.hyperdriveId` | `DatabaseConfigValue` | Hyperdrive config id. A build-time value adds the Wrangler binding. |
| `driver` | `'postgres-js' \| 'drizzle-postgres' \| 'node-postgres' \| 'pglite'` | The client. Defaults to postgres.js, with a PGlite fallback in development. |
| `migrationsSchema` | `string` | Schema of the migrations table. Defaults to `drizzle`. |

| Driver | Package | `db.$client` |
| --- | --- | --- |
| none | `postgres` | The postgres.js `sql` function. In development, PGlite when no connection is set. |
| `'postgres-js'` | `postgres` | The postgres.js `sql` function. No PGlite fallback. |
| `'node-postgres'` | `pg` | A `pg` Pool. |
| [`'drizzle-postgres'`](#use-drizzles-postgres-driver) | `drizzle-orm` | A `Pool` from `drizzle-orm/postgres/client`. |
| `'pglite'` | `@electric-sql/pglite` | PGlite, also when a URL is set. Production builds fail. |

The generated types give `db.$client` the type shown for the selected driver. You do not need `pg` to use postgres.js. In development, when the app can load `@electric-sql/pglite`, the type also allows for PGlite with every `driver`, because app tests run every Postgres Definition on PGlite. Without PGlite, it allows for a PGlite fallback only when the Definition sets no `driver` and the connection can be absent. A production build keeps the type of the selected driver. A Postgres [`DatabaseSeed`](/docs/database/manage-data#seed-data) gets an `unknown` `$client` because the seed target selects the client separately from the server driver.

Other options, such as `remote` or `cloudflare.databaseId`, fail with `DATABASE_UNKNOWN_OPTION`.

ViteHub connects in this order:

1. The Hyperdrive binding, inside a Cloudflare request.
2. `connection.url`.
3. `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD`.
4. PGlite in development, when the Definition sets no `driver`. In production, or with `driver: 'postgres-js'`, `'drizzle-postgres'`, or `'node-postgres'`, the first query fails with `DATABASE_MISSING_CONNECTION`.

The client drops server notices and prints warnings with `console.warn`. Read [Hosts](/docs/database/hosts#use-postgres) for each host.

### Use node-postgres

Set `driver: 'node-postgres'` and install `pg` and its TypeScript declarations:

```bash
pnpm add pg
pnpm add -D @types/pg
```

```ts [server/databases/default.ts] fragment
export default defineDatabase({
  dialect: 'postgresql',
  driver: 'node-postgres',
  connection: { url: process.env.DATABASE_URL },
  schema,
})
```

- The connection order does not change, but it has no PGlite fallback.
- When connected through `pg`, `db.$client` is a Pool. Each Cloudflare request gets its own Pool with at most 5 connections.
- The app loads only the drivers that its Definitions use.
- Migrations use `pg` with the same advisory lock.
- A failed idle connection prints an error and does not stop the process.

> [!NOTE]
> On Cloudflare Workers, `pg` with Hyperdrive needs `nodejs_compat`.

### Use Drizzle's Postgres driver

Set `driver: 'drizzle-postgres'` to use the driver that ships in `drizzle-orm/postgres`. The app needs no other driver package:

```ts [server/databases/default.ts] fragment
export default defineDatabase({
  dialect: 'postgresql',
  driver: 'drizzle-postgres',
  connection: { url: process.env.DATABASE_URL },
  schema,
})
```

The driver is opt-in while it has open issues upstream. postgres.js stays the default ([#5885](https://github.com/vite-hub/vitehub/issues/5885)).

- It needs `drizzle-orm` 1.0.0-rc.6 or later.
- It runs on Node. A Cloudflare build fails with [`DATABASE_DRIVER_HOST_UNSUPPORTED`](/docs/database/diagnostics/database_driver_host_unsupported), because the driver cannot connect from Workers yet ([drizzle-orm#6735](https://github.com/drizzle-team/drizzle-orm/issues/6735)).
- A bundler drops the Node transport of the driver, and the first query fails with `no transport` ([drizzle-orm#6715](https://github.com/drizzle-team/drizzle-orm/issues/6715)). ViteHub keeps it in the server bundle. When you bundle `drizzle-orm/postgres` without ViteHub, keep the side effects of `drizzle-orm/postgres/client/dist/node.js` and `dist/index.js`.
- It connects with `connection.url`, then the PG* variables. It has no PGlite fallback: without either, development and `vitehub database migrate` fail with `DATABASE_MISSING_CONNECTION`.
- TLS follows postgres.js: a nonempty `sslmode` in the URL takes precedence over `ssl`, then `PGSSL` is the fallback. If a URL key appears more than once, its last value wins. Use `sslmode=disable` or `ssl=false` in the URL to turn TLS off. `require` encrypts without a certificate check. Other nonempty values, such as `verify-full`, check the certificate. `sslrootcert=system` forces that check. Drizzle has no plaintext fallback, so `prefer` and `allow` act as `require`.
- `migrateOnStart` and `vitehub database migrate` use the driver too, with the same advisory lock. A migration file can hold more than one statement.
- Request stats do not count its queries.

Some features need a postgres.js, `pg`, or PGlite client:

- `vitehub database sql`, `drop`, `reset`, and `vitehub seed` open a postgres.js client, so they need `postgres` installed.
- KV infers no `database` store on this Database. A store with `driver: 'database'` on it fails the build with [`KV_DATABASE_UNAVAILABLE`](/docs/kv/diagnostics/kv_database_unavailable).
- Agent State and the Agent Invocation journal fail the build with [`AGENT_STATE_POSTGRES_DRIVER_UNSUPPORTED`](/docs/agents/diagnostics/agent_state_postgres_driver_unsupported) and [`AGENT_INVOCATIONS_POSTGRES_DRIVER_UNSUPPORTED`](/docs/agents/diagnostics/agent_invocations_postgres_driver_unsupported) when they would use this Database. Keep Agent State in libSQL with `VITEHUB_AGENT_STATE_URL`.
- Realtime does not use this Database as its bus. Set `REALTIME_POSTGRES_URL` for a Postgres bus.
- Queue opens its own postgres.js client on the Database URL, so it needs `postgres` installed.

### Limit the connections

Each query pool opens at most 10 connections by default. Set `connection.max` to change that limit, for example on a small Postgres plan:

```ts [server/databases/default.ts] fragment
export default defineDatabase({
  dialect: 'postgresql',
  connection: { url: process.env.DATABASE_URL, max: 3 },
  schema,
})
```

- It works with postgres.js and with `driver: 'node-postgres'`.
- Five server processes with `max: 3` can open up to 15 pooled connections to `connection.url`. Dedicated listeners and separate service pools do not count toward that limit.
- Each replica in `connection.replicas` gets its own query pool with the same limit.
- Inside a Cloudflare request, each query pool keeps its limit of 5 regardless of this setting. Hyperdrive pools connections to the origin database.
- A value outside the whole-number range of 1 to 4,294,967,295 fails with [`DATABASE_INVALID_POOL_SIZE`](/docs/database/diagnostics/database_invalid_pool_size). The upper bound comes from the array used by postgres.js, not from your database. Choose a size your database can support.

### Keep the migrations table in a schema

ViteHub creates the `drizzle` schema for the migrations table. That needs `CREATE` on the database, else migrate fails with [`DATABASE_MIGRATION_SCHEMA_DENIED`](/docs/database/diagnostics/database_migration_schema_denied). To use your own schema, set `migrationsSchema`:

```ts [server/databases/default.ts] fragment
export default defineDatabase({
  dialect: 'postgresql',
  migrationsSchema: 'app',
  schema,
})
```

- ViteHub keeps `__drizzle_migrations` in `app` and creates no `drizzle` schema.
- On a Postgres server, create the schema first with `vitehub database sql --remote 'CREATE SCHEMA "app"'`. Else migrate fails with [`DATABASE_MIGRATION_SCHEMA_MISSING`](/docs/database/diagnostics/database_migration_schema_missing).
- PGlite creates the schema after the pending migrations, so a migration can run `CREATE SCHEMA "app"` itself. Before a pending `-- vitehub:no-transaction` file, it creates it first, so use `CREATE SCHEMA IF NOT EXISTS "app"` in that file and every later one.
- The generated Kit config gets `migrations: { schema: "app" }`. ViteHub also reads NuxtHub's `_hub_migrations` in that schema.
- The table in `app` is the only history. When the `drizzle` table records a pending migration, migrate fails with [`DATABASE_MIGRATION_LEDGER_MISPLACED`](/docs/database/diagnostics/database_migration_ledger_misplaced) before any change. The fix prints the SQL that copies those rows.

Definitions that share a Postgres database need the same `migrationsSchema`, else they fail with `DATABASE_MIGRATION_SCHEMA_CONFLICT`. A SQLite Definition with `migrationsSchema` fails with `DATABASE_UNKNOWN_OPTION`.

> [!WARNING]
> Before you move an existing ledger, copy only the rows of migrations that this app applied. Leave shared ledgers intact. An unreadable `drizzle` table, a ledger in an earlier custom schema, or a passing dry run does not prove a migration never ran. ViteHub runs the migration when it cannot read the old table.

### Read from replicas

Set `connection.replicas` to get Drizzle's [`withReplicas()`](https://orm.drizzle.team/docs/read-replicas) database:

```ts [server/databases/replicas.ts]
import { defineDatabase } from 'vite-hub/database'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'

export default defineDatabase({
  name: 'replicas',
  dialect: 'postgresql',
  connection: {
    url: process.env.DATABASE_URL,
    replicas: [process.env.DATABASE_REPLICA_1_URL, process.env.DATABASE_REPLICA_2_URL],
  },
  schema: {
    notes: pgTable('notes', {
      id: integer('id').primaryKey(),
      title: text('title').notNull(),
    }),
  },
})
```

```ts [server/api/notes.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'

export default defineEventHandler(() => {
  const { db, schema } = useDatabase('replicas')
  return db.$replica.select().from(schema.notes)
})
```

- `db.$replica` reads from a random replica. Writes and transactions go to `connection.url`. Replicas can lag, so read your own writes from `db`.
- An empty entry is skipped.
- Without replicas, `db.$replica` is `db`. Hyperdrive and PGlite ignore replicas, and Hyperdrive prints one warning.
- The CLI and migrations use `connection.url` only. `vitehub inspect definitions` shows the replica count.

### Run SQL with positional parameters

`db.$query(text, params)` runs one SQL statement on the primary database, outside a transaction, and returns its rows as objects. `tx.$query(text, params)` does the same on the transaction of `db.transaction()`. Write the parameters as `$1`, `$2`, and pass them in the array. Use it for SQL that the Drizzle builder cannot express, or for code that already holds the SQL text. It works on postgres.js, node-postgres, Drizzle's Postgres driver, and PGlite, and it rolls back with the transaction.

```ts [server/api/notes.post.ts]
import { defineEventHandler, HTTPError, readBody } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'

export default defineEventHandler(async (event) => {
  const { db } = useDatabase('replicas')
  const body = await readBody<{ title?: unknown }>(event)
  const title = body?.title
  if (typeof title !== 'string') throw new HTTPError({ status: 400, statusText: 'A title is required.' })
  return await db.transaction(async tx => tx.$query<{ id: number, title: string }>('insert into notes (title) values ($1) returning id, title', [title]))
})
```

`$query<Row>()` types the rows as `Row[]`. ViteHub does not check that the SQL returns these columns. Without `Row`, each row is a `Record<string, unknown>`.

Name the type of `tx` with `DatabaseTransaction<'name'>` from `vite-hub/database`, or `DatabaseTransaction` for the default Database. A function that takes it can run in `db.transaction()` and in a nested `tx.transaction()`:

```ts [server/utils/notes.ts]
import type { DatabaseTransaction } from 'vite-hub/database'

export async function addNote(tx: DatabaseTransaction<'replicas'>, title: string) {
  const [note] = await tx.$query<{ id: number }>('insert into notes (title) values ($1) returning id', [title])
  return note
}
```

- `db.$query()` takes a connection from the pool of the driver for each call. It ignores `connection.replicas`.
- SQLite, libSQL, and D1 have `$query()` too, with `?` parameters. See [Run SQL with positional parameters](/docs/database/server-api#run-sql-with-positional-parameters).
- The name is `$query`, not `query`: Drizzle keeps `tx.query` for its relational API, such as `tx.query.notes.findMany()`.
- A nested `tx.transaction()` has `$query` too.
- Await it inside the callback. After the callback ends, `$query` rejects with [`DATABASE_TRANSACTION_ENDED`](/docs/database/diagnostics/database_transaction_ended).
- The [Queue](/docs/queue/server-api) postgres provider uses it to save a job in your transaction. It checks the `tx` with `isDatabaseTransaction(tx, 'postgresql')`, so the root `db` and a SQLite `tx` reject.

### Retry a transaction after a serialization failure

`db.transaction()` on Postgres runs the transaction again when it fails with `40001` (serialization failure) or `40P01` (deadlock). The error or any error in its `cause` chain can carry the code. ViteHub retries up to 3 times, with a short random wait, and then throws the last error. This happens at `REPEATABLE READ` and above, for example when two transactions insert the same new key with `on conflict do nothing`.

> [!WARNING]
> The callback can run more than once. Keep side effects, such as sending an email or calling an API, outside it, or make them safe to repeat.

- Only the outermost transaction retries. A nested `tx.transaction()` savepoint does not, because the outer transaction must start again.
- A transaction that has committed never runs again.

### Run Postgres locally with PGlite

[PGlite](https://pglite.dev) is Postgres in the Node process:

```bash pm
pnpm add -D @electric-sql/pglite
```

Leave `driver`, `DATABASE_URL` and `PG*` unset on your computer. Development then runs on PGlite, and production uses `DATABASE_URL`.

- The data goes in `.vitehub/data/database/pglite`, or `.vitehub/data/database/<name>.pglite` for a named database.
- The CLI and `vitehub inspect definitions` use the same folder.
- App tests with `vite-hub/test` get an empty in-memory PGlite with the Definition's migrations applied, again after each reset. This is true for every Postgres Definition, also with a URL or a `driver`. See [Testing](/docs/development/testing#test-a-postgres-database).
- With the fallback, `db.$client` is a PGlite instance. Use Drizzle queries with either client. For driver methods, narrow the client first with `typeof client === 'function'`, which is true for postgres.js.
- Development can use PGlite when `DATABASE_URL` is unset. If the Definition declares that URL, `vitehub database migrate` requires a value, `PGHOST`, or `PGDATABASE`. Omit the URL declaration or set `driver: 'pglite'` to migrate PGlite.
- `driver: 'postgres-js'`, `driver: 'drizzle-postgres'`, and `driver: 'node-postgres'` turn the fallback off. A missing or misspelled `DATABASE_URL` then fails with `DATABASE_MISSING_CONNECTION`, in development and in the CLI, and never migrates a local folder. Use `driver: 'postgres-js'` to keep postgres.js and its Cloudflare support.

> [!NOTE]
> PGlite opens its folder in one process only. Stop the dev server before you migrate.

To use PGlite also when a URL is set, set `driver: 'pglite'`:

```ts [server/databases/default.ts] fragment
export default defineDatabase({
  dialect: 'postgresql',
  driver: 'pglite',
  schema,
})
```

A production build with `driver: 'pglite'` fails with [`DATABASE_PGLITE_IN_BUILD`](/docs/database/limits-and-errors#database_pglite_in_build). Without a connection, production fails with `DATABASE_MISSING_CONNECTION`.

::card-group
:::card{title="Configure" icon="i-lucide-settings" to="/docs/database/configure"}
Define default and named databases.
:::

:::card{title="Migrations" icon="i-lucide-git-branch" to="/docs/database/migrations"}
Generate and apply migrations.
:::

:::card{title="Hosts" icon="i-lucide-cloud-cog" to="/docs/database/hosts"}
Connect Postgres on each host.
:::
::
