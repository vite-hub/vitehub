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

## User reference

- [Database configuration](https://vitehub.dev/docs/database/configure) for Definitions, relations, named databases, Vite integration options, D1 resource inheritance, and `connectDatabase()`.
- [Database server API](https://vitehub.dev/docs/database/server-api) for `useDatabase()`, `db.batch()`, `db.$query()` / `tx.$query()`, `afterCommit()`, `capabilities`, `useDatabaseBinding()`, `chunkParameters()`, `withIdempotency()`, `useLeases()`, `ensureMigrations()`, and [request stats](https://vitehub.dev/docs/database/server-api#see-database-work-on-each-request).
- [Database migrations](https://vitehub.dev/docs/database/migrations) for `vitehub database generate`, its [check for missing foreign keys](https://vitehub.dev/docs/database/migrations#link-a-new-table), `migrate`, `up`, data-loss checks, `migrateOnStart`, SQLite backups, `-- vitehub:no-transaction`, and `migrateOnDeploy`.
- [Manage database data](https://vitehub.dev/docs/database/manage-data) for `vitehub seed`, `export`, `sql`, `drop`, and `reset`.
- [Database events](https://vitehub.dev/docs/database/events) for `vite-hub/events` (`on`, `emit`, `stageEvent`).
- [Layers and packages](https://vitehub.dev/docs/database/layers-and-packages) for Nuxt layer merging, `vitehub.databases` table/SQL/database contributions, and the implicit default Database.
- [Database hosts](https://vitehub.dev/docs/database/hosts) for local SQLite, remote D1 development, D1 over HTTP, D1 read replication, Vercel, and [Nuxt Content](https://vitehub.dev/docs/database/hosts#nuxt-content).
- [Database limits and errors](https://vitehub.dev/docs/database/limits-and-errors) for `DATABASE_*` error codes.

## Postgres

Set `dialect: "postgresql"`, declare tables with `drizzle-orm/pg-core`, and install `postgres` in the app. See [Postgres databases](https://vitehub.dev/docs/database/postgres) for the drivers `postgres-js`, `node-postgres`, and `drizzle-postgres`, plus `migrationsSchema`, `connection.replicas`, `connection.max`, `PG*` variables, `$query()`, transaction retries (`40001` / `40P01`), and local PGlite. `driver: "supabase"` reads `SUPABASE_DB_URL` ([Supabase guide](https://vitehub.dev/docs/guides/supabase)).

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

- **Read replicas**: `connection.replicas` takes read replica URLs such as `[process.env.DATABASE_REPLICA_URL]`, returning Drizzle's `withReplicas()` database (`db.$replica` reads from a random replica while writes and transactions use `connection.url`; Hyperdrive and PGlite ignore replicas so `db.$replica` is `db`, and inspection shows their count, not URLs).
- **Hyperdrive and shutdown**: A Cloudflare Hyperdrive binding (`HYPERDRIVE`, or `HYPERDRIVE_<NAME>`) takes precedence over `connection.url`. Each Cloudflare Workers request gets its own client. On other hosts, including `nuxt dev` with Cloudflare bindings, requests share a process pool, and Hyperdrive uses a separate pool so a binding cannot close the configured connection. When a long-running Nitro Node or Bun server stops on `SIGTERM` or `SIGINT`, a Nitro plugin ends every pool of the process (read replicas and both drivers included) after shutdown drains and Nitro `close` hooks without opening a client. Presets using `node-server`, `node-cluster`, or `bun` load it (including `render-com`); development, prerender, and serverless builds do not.
- **Cross-package URL helper**: `getPostgresConnectionUrl(name = "default")` from `@vite-hub/database/postgres` returns the URL outside a request (Hyperdrive binding, then `connection.url`), returns `undefined` for non-Postgres or `PG*`-only databases, throws `DATABASE_MISSING_CONNECTION` when a Postgres Database has no connection, and opens no client. Workflow uses it for OpenWorkflow storage.
- **PGlite and Drizzle Kit checks**: `vitehub database migrate` uses the Database Definition for PGlite and rejects `--config` (run `drizzle-kit migrate --config <file>` directly instead). For every Postgres Database, ViteHub checks branched snapshots with `drizzle-kit check` before applying migrations; linear snapshot chains and SQL-only migrations do not need Drizzle Kit. `vitehub database drop` keeps `migrationsSchema` on a Postgres server and drops it on PGlite.

## Contributor contracts and internal helpers

- **D1 limits**: A query to D1 (binding or D1 HTTP) rejects with `DATABASE_D1_TOO_MANY_PARAMETERS` above 100 bound parameters, `DATABASE_D1_STATEMENT_TOO_LONG` above 100,000 bytes of SQL, and `DATABASE_D1_VALUE_TOO_LARGE` for a bound string or BLOB above 2,000,000 bytes. When the build targets Cloudflare, `vite dev` runs the same checks on local SQLite (`localLimits: "d1"`).
- **Primitive storage helpers**:
  - `useScheduleStorage()` from `@vite-hub/database/schedule-storage` keeps Schedule runs in `vitehub_schedule_kv` on Cloudflare.
  - `useDatabaseRateLimit()` from `@vite-hub/database` counts fixed-window request budgets in `vitehub_rate_limit` with the `checkRateLimit()` shape (`RATE_LIMIT_LIMITED` with `retryAfter` in `error.data`); Forms uses it when the app has a Database.
  - `useOutbox()` manages `vitehub_outbox`. Queue names cannot contain a colon; share the outbox with a prefix such as `events:notify` and pass `{ namespace: "events" }` to `claim()`, `list()`, `retry()`, and `prune()` (without a namespace, those methods see only colon-free topics, including ID lookups). Events reserves `vitehub-events`, `vitehub-event-keys`, `vitehub-event-sources`, and `vitehub-event-relay`. Built-in Forms, Comments, and Auth stores can write an event to a named Database's outbox and transfer it to the Default Database after commit (first use per source needs the Default Database to register the source name).
  - `joinTransaction(db, tx)` throws `DATABASE_AFTER_COMMIT_NO_TRANSACTION`, `DATABASE_TRANSACTION_ENDED`, or `DATABASE_AFTER_COMMIT_WRONG_DATABASE` unless `tx` is an open transaction of `db` (or nested in it).
- **Chunk size**: `chunkParameters(rows, { per: table })` counts at most one parameter per column. For SQL expressions with more bindings, pass a numeric `per` that covers the maximum bindings of a whole row, including defaults: a row with `` sql`${first} || ${second}` `` needs `{ per: 2 }`.
- **Plain SQLite batch helper**: `withSqliteBatch(drizzle(":memory:"))` from `@vite-hub/database` adds atomic `batch()` to a plain Drizzle database from `drizzle-orm/node-sqlite` or `drizzle-orm/better-sqlite3`. It rejects inside an open transaction, and `db.run()`, `db.all()`, and `db.get()` still execute immediately.
- **SQLite queue and libSQL lifecycle**: In plain `node` outside Vite, `db` throws `DATABASE_DISABLED` and `useDatabase()` throws `DATABASE_NOT_FOUND`. A write on `db` inside a `db.transaction()` callback on the same local SQLite file throws `DATABASE_WRITE_INSIDE_TRANSACTION`. Local `file:` databases open with a 5-second busy timeout (required because `@libsql/client` 0.18 can otherwise lose writes it reported as done). Without `connection`, the local runtime warns once with `DATABASE_URL_VARIABLE_IGNORED` when `TURSO_DATABASE_URL`, `LIBSQL_URL`, or a libSQL `DATABASE_URL` is set. When a libSQL URL or auth token changes at runtime, the next access creates a new client and closes the previous one, so await in-flight work before rotating credentials.
- **Discovery, layers, and contributions**: Pass `implicitDefault: true` to `resolveDBViteConfig()`, `discoverDatabaseDefinitions()`, or `inspectDatabaseDefinitions()` to resolve the implicit empty default Database. In Nuxt layers, when the application sets `connection` or `cloudflare`, it replaces all layer options and must also set each option that a layer sets. A package can contribute a whole Database with `{ name, definition, reason? }` (shown as `Contributed by` in `vitehub inspect definitions`). A table contribution can implement `validateAppTables(columns)` to check merged app schema column keys during generation. Contributed SQL migration checks follow ordinary `CREATE TABLE`, `ALTER TABLE ... RENAME TO`, and `DROP TABLE` statements when custom SQL leaves the schema unknown (they do not check columns or dynamic SQL).
- **Non-interactive generate hints**: Without a terminal or with `CI` set, `vitehub database generate` never prompts on ambiguous renames; it exits with code 2 (`DATABASE_GENERATE_AMBIGUOUS_CHANGE`) and prints `--hints <json>` / `--hints-file <file>` commands.
- **Request stats middleware**: Nitro middleware `runtime/request-stats` tracks per-request counts across D1 binding, D1 HTTP, libSQL, and postgres.js.
- **Nuxt and opaque D1 wiring**: Keep an explicit `cloudflare` property when its value is opaque; if the whole Definition hides it in an identifier or spread, set `database: { driver: "cloudflare" }` in `vitehub()` so native D1 output is projected. A Definition that owns a different D1 resource must use a binding distinct from `vitehub.database.binding` (Nuxt rejects bindings that point Content and a Definition at different resources, and Env declarations require a distinct binding even with a provisioned default). `@vite-hub/database/nuxt` is internal; `vite-hub/nuxt` loads it and it can change in any release. Do not add it to Nuxt `modules`.

Built on [Drizzle ORM](https://orm.drizzle.team/), [Drizzle Kit](https://orm.drizzle.team/docs/kit-overview), [libSQL](https://www.npmjs.com/package/%40libsql/client), [postgres.js](https://github.com/porsager/postgres), and Cloudflare [D1](https://developers.cloudflare.com/d1/) and [Hyperdrive](https://developers.cloudflare.com/hyperdrive/) bindings when deployed to Cloudflare.

Learn more at [vitehub.dev](https://vitehub.dev).
