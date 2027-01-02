# Database (`packages/database`)

Read [README.md](README.md) for the purpose of this doc and its rules. Paths are relative to `packages/database/`.

## Invariants

**Local SQLite writes go through one queue for each file.** Open a local `file:` client only through the local client, which wraps it in `withSqliteWriteQueue` (`src/runtime/local-client.ts:42`), and run Drizzle on it with `withTransactionScopes` (`src/runtime/local-client.ts:50`). The native libSQL client is synchronous, so a write during another request's open transaction froze the server (#5997, `test/local-sqlite-write-queue.test.ts:44`). A write on `db` inside a `db.transaction()` callback fails with `DATABASE_WRITE_INSIDE_TRANSACTION` instead of a deadlock (`src/runtime/sqlite-write-queue.ts:35`, `test/local-sqlite-write-queue.test.ts:223`).

**A local libSQL file waits for the lock of another process.** The client gets a busy timeout of `localSqliteBusyTimeoutMs` unless the config sets `timeout` (`src/runtime/local-client.ts:18`, `:42`). Without it, SQLite returns `SQLITE_BUSY`, and libSQL drops writes that it reported as done (#4734, `test/local-sqlite-processes.test.ts:39`).

**libSQL loads on the first query.** `deferLibsqlClient` opens the client (`src/runtime/deferred-libsql-client.ts:8`, `src/runtime/local-client.ts:30`). Do not import `@libsql/client` statically from a runtime entry. A Worker that uses only a D1 binding loaded libSQL at startup (#3573, `test/libsql-startup.test.ts:57`).

**`src/runtime/wasm-sqlite-files.ts` imports nothing.** `migrate-on-start.ts` asks `isFileBackedWasmSqliteClient` there whether a client is local (`src/runtime/wasm-sqlite-files.ts:7`, `src/runtime/migrate-on-start.ts:399`). An import of `local-client.ts` puts the libSQL and WASM loaders in each Worker bundle (#5819).

**A set D1 `databaseId` is the identity.** Provisioning keys a Definition by its id first and never lists, finds, or creates it by name (`src/provision.ts:67`, `:123`, #5998, `test/provision.test.ts:278`). A name lookup made a second D1 database or pointed the app at the wrong one.

**`migrateOnDeploy` fails a build that has a D1 name and no id.** Only CLI discovery skips the check, so the first `vitehub deploy` can provision D1 before it migrates (`src/internal/migrate-on-deploy.ts:75-76`, #5617).

**`generate` keeps `vitehub_` tables that no Definition declares.** `selectKeptTables` removes them before Drizzle Kit runs and adds them back to the snapshot (`src/cli.ts:1292`, #6053, `test/cli.test.ts:268`). Drizzle Kit otherwise drops tables that other ViteHub packages or the app's SQL create, or offers them as the old name of a rename.

**`generate` asks about a link without a foreign key only in tables that it just created.** `findMissingForeignKeys` reports a column only when the source of the app declares its table and the name matches another table (`src/internal/missing-foreign-keys.ts:104`, `src/cli.ts:729`, `test/missing-foreign-keys.test.ts:52`). Tables of packages and of earlier migrations never fail `generate`, and `migrate` does not run the check.

**By default, a start migration may lose data only in a table of the same run.** `migrateOnStart: { allowDataLoss: true }` and `VITEHUB_DATABASE_ALLOW_DATA_LOSS=1` turn this check off. A list of migration folder names turns it off for those migrations only (`src/runtime/migrate-on-start.ts`, `allowsDataLoss`). Each data-loss check goes through `withoutNewTableDataLoss` (`src/internal/migration-sql.ts:545`, `src/runtime/migrate-on-start.ts:185`). It keeps the loss when a table with older rows refers to the new table with a foreign key or a trigger, because `ON DELETE CASCADE` deletes those rows (#5487, `test/migration-sql.test.ts:167`, `test/migrate-on-start.test.ts:765`).

**Split a migration with `migrationParts`.** It adds breakpoints on SQLite and drops parts that hold only comments (`src/internal/migration-sql.ts:71`, `:74`, `src/internal/migration-journal.ts:105`). libSQL `execute()` runs only the first statement of a hand-written file (#5102), and a chunk with only comments failed with `SQLITE_UNKNOWN_0` on start (#3959, `test/migrate-on-start.test.ts:449`).

**A Node start migrates runtime SQLite URLs only when the live client opens a local file.** The build picks candidates with `selectLocalStartDatabases` (`src/internal/migrate-on-start.ts:69`), and the server checks the client (`src/runtime/migrate-on-start.ts:399`). The build cannot tell `env({ default: "file:..." })` from a remote libSQL URL (#5819, `test/migrate-on-start.test.ts:1316`).

**Postgres clients close when a long-running server stops.** The shutdown plugin is only in Node and Bun server builds (`src/internal/vite-build.ts:237`, `src/runtime/postgres-shutdown.ts:11`, #5937, `test/postgres-shutdown.test.ts:129`). An idle connection kept the process alive after `SIGTERM`.

**Dev Postgres is created synchronously.** The Nuxt runtime evaluates the generated registry synchronously, so PGlite loads through `createRequire` and `withDevPglite`, not a top-level `await import()` (`src/runtime/pglite.ts:129`, `src/internal/runtime-config-expression.ts:95`, #5913, `test/nuxt-local-runtime.test.ts:183`).

**In Nuxt dev, the Node copy of this package gets the app's Databases.** Vite and Node each load a copy. The generated registry shares its Databases at startup (`src/nuxt.ts:623`, `src/runtime/use-database.ts:27`, `src/runtime/drizzle-runtime.ts:73`, #5517, `test/nuxt-local-runtime.test.ts:126`, `test/shared-runtime.test.ts:25`). Without it, `useDatabase()` in a Node-loaded package such as Agent finds no Database.

**`database.driver` accepts only `"cloudflare"`.** `assertDatabaseOptionsDriver` refuses other values in the Vite and the Nuxt entry (`src/config.ts:967`, `:987`, `src/nuxt.ts:679`, #4745, `test/config.test.ts:748`). The old `"d1"` value was ignored, and the build failed much later.

**An empty `db.batch([])` returns `[]` on D1.** D1 refuses an empty batch and libSQL accepts it, so a list that code builds failed only on D1 (`src/runtime/d1-limits.ts:48`, `src/runtime/d1-http.ts:124`, #4712, `test/d1-limits.test.ts:105`).

**Postgres clients print only warnings.** Pass `onnotice: printPostgresWarning` to each postgres.js client (`src/runtime/postgres.ts:16`, `src/runtime/postgres-database.ts:98`, #3907, `test/postgres.test.ts:513`). Each `CREATE ... IF NOT EXISTS` at boot printed a notice.

## Easy to break

- **Unique columns from 0.x.** Before `generate` on a SQLite folder, `hasUnrecordedUniques` finds unique indexes that Drizzle Kit 1.0 declares as constraints (`src/cli.ts:714`, `:1341`), and `database up` records them (`src/cli.ts:920`). Without this step, each `generate` rebuilds every table with a `.unique()` column (#4458, #4748, `test/cli-migrate.test.ts:234`).
- **Nitro module paths on Windows.** Write them with `writeNitroModule`, which returns forward slashes (`src/vite.ts:495`, `:498`, #6046). Nitro puts the path in an import string, where a backslash starts an escape.
- **The idempotency sweep.** `withIdempotency` runs the callback when the sweep of expired keys fails, and logs the failure (`src/runtime/idempotency.ts:95`, #5310, `test/idempotency.test.ts:209`).
- **Postgres on Vercel.** A Postgres Database without `connection.url` is valid, because postgres.js reads the `PG*` variables (`src/internal/vite-build.ts:184`, #4671). Check Vercel and Netlify connections in `assertServerlessDatabaseConnections`, which also runs for Vite builds and late Nitro presets (`src/internal/vite-build.ts:220`, #5770).

## Rejected designs

- **The busy timeout alone for local writes.** The wait blocks the calling thread, so it stays short and covers only locks of other processes. The write queue orders writes in one process (#4734, #5997).
- **D1 HTTP migrations through Drizzle Kit.** Drizzle Kit cannot write Wrangler's `d1_migrations` ledger, so ViteHub applies them (`src/cli.ts:687`, #3174).
- **A `--non-interactive` flag on `generate`.** `--yes` is the only flag that skips a question. Without a terminal or with `CI` set, `generate` does not ask (`src/cli.ts:1524`, `:1584`, #5026, `test/cli-migrate.test.ts:830`).
- **A top-level `await import()` of PGlite in the dev registry.** It broke the synchronous registry evaluation of the Nuxt runtime (#5913).

## Fast check

| Command (from the repository root) | Time |
| --- | --- |
| `corepack pnpm --dir packages/database run typecheck && corepack pnpm --dir packages/database exec vp test run test/config.test.ts test/migration-sql.test.ts test/local-sqlite-write-queue.test.ts test/d1-limits.test.ts` | About 6 s with a cached build (2 s + 4 s) |

Before you push, also run the package `test` script, as [CONTRIBUTING.md](../CONTRIBUTING.md) says.
