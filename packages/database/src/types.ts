import type { AnyRelations, EmptyRelations, ExtractTablesFromSchema, ExtractTablesWithRelations } from "drizzle-orm"
import type { BatchItem, BatchResponse } from "drizzle-orm/batch"
import type { PgAsyncDatabase, PgAsyncTransaction, PgQueryResultHKT, PgTransactionConfig } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase, SQLiteAsyncTransaction, SQLiteTransactionConfig } from "drizzle-orm/sqlite-core"
import type { ResolvedDatabaseContribution, ResolvedDatabaseMigrations } from "./contributions.ts"

export type DatabaseDialect = "sqlite" | "postgresql"

export interface RuntimeEnvDeclarationLike {
  default?: unknown
  kind: "env-variable"
  source?: {
    kind: string
    name?: string
    names?: string[]
  }
}

export type DatabaseConfigValue = string | RuntimeEnvDeclarationLike

export interface CloudflareD1HttpConfig {
  authToken?: DatabaseConfigValue
  url?: DatabaseConfigValue
}

export interface CloudflareD1BindingConfig {
  binding?: string
  databaseId?: DatabaseConfigValue
  http?: true | CloudflareD1HttpConfig
  previewDatabaseId?: DatabaseConfigValue
  databaseName?: DatabaseConfigValue
  migrationsTable?: string
  /**
   * Read from D1 read replicas through the Sessions API. Each request gets one D1 session. A request with a method
   * other than GET, HEAD, or OPTIONS starts on the primary and returns a bookmark cookie, so the same client reads its
   * own writes next. A GET, HEAD, or OPTIONS request returns it when its session may have written. Only native D1
   * bindings use it. D1 over HTTP and SQLite ignore it.
   */
  readReplication?: boolean
}

export interface DatabaseConnectionConfig {
  authToken?: DatabaseConfigValue
  url?: DatabaseConfigValue
}

export interface DatabaseLocalRuntimeOptions {
  filename?: string
}

export interface DatabaseRuntimeD1Options {
  binding?: string
  databaseId?: DatabaseConfigValue
  databaseName?: DatabaseConfigValue
  cloudflare?: Pick<CloudflareD1BindingConfig, "http">
  driver: "cloudflare"
  local?: DatabaseLocalRuntimeOptions
  migrationsTable?: string
  previewDatabaseId?: DatabaseConfigValue
  /** Read from D1 read replicas. See `CloudflareD1BindingConfig.readReplication`. */
  readReplication?: boolean
}

export interface MigrationBackupOptions {
  /** The folder of the copies. A relative path starts at the server's working directory. Defaults to `backups` beside the database file. */
  dir?: string
  /** The number of copies to keep for each database file, including the new one. Defaults to 3. */
  keep?: number
}

export interface DatabaseIntegrationOptions {
  cli?: false | {
    drop?: false
    export?: false
    generate?: false
    migrate?: false
    reset?: false
    seed?: false
    sql?: false
    up?: false
  }
  /**
   * Applies pending migrations when a Node server build starts, before it handles requests. It uses the ledger and
   * data loss check of `vitehub database migrate`, and a failed migration stops the server.
   *
   * Unset, a Node build migrates its Postgres databases and the SQLite databases whose `connection.url` is a literal
   * `file:` URL, such as the default local file. Postgres migrations hold an advisory lock, so several instances can
   * start together; run one server process per SQLite file. `true` migrates every database. `false` turns it off.
   *
   * The development server also migrates its local databases, a SQLite file or PGlite, when it starts. When the app
   * sets `migrateOnStart`, `true` or an object, it migrates Postgres servers too. It logs a migration that fails or
   * loses data and keeps running. `false` turns this off too.
   */
  migrateOnStart?: boolean | {
    /**
     * Apply migrations that drop tables or columns or delete rows. `true` allows every pending migration. A list of
     * migration folder names allows only those migrations. Use `databaseName:folderName` if more than one Database
     * ships the same folder name. Any other migration that loses data still stops the start.
     * `VITEHUB_DATABASE_ALLOW_DATA_LOSS` adds names to the list, or `1` allows every migration.
     */
    allowDataLoss?: boolean | string[]
    /**
     * Copies each local SQLite file with `VACUUM INTO` before the server applies its pending migrations. A start with no
     * pending migration, or an empty database, makes no copy. A failed copy stops the start before any migration.
     * Postgres and remote libSQL fail with `DATABASE_MIGRATION_BACKUP_UNSUPPORTED`. `true` keeps the 3 newest copies in
     * a `backups` folder beside the database file.
     */
    backup?: boolean | MigrationBackupOptions
  }
  /**
   * Adds `wrangler d1 migrations apply <binding> --remote` steps before the deploy command in `nitro.json`.
   * For the generated `wrangler deploy --config` command, `vitehub deploy` applies these steps without a prompt and
   * stops before deploying if one fails. `nitro deploy --prebuilt` and Workers Builds do not use the saved command:
   * put the migration steps in their deploy command. For Postgres on Cloudflare and Vercel, a deploy build applies the
   * pending migrations after it compiles: the build of `vitehub deploy`, or a Vercel production build. The migration URL is
   * `connection.url` or the PG* variables of the build environment, and the build fails with
   * `DATABASE_MIGRATE_ON_DEPLOY_URL_MISSING` without one. The build fails with
   * `DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED` for another host, D1 over HTTP, or PGlite.
   */
  migrateOnDeploy?: boolean
  projectRoot?: string
}

/**
 * What the `database` option sets beyond the D1 options. `dialect: "postgresql"` describes the default Database of an
 * app with no Definition file, such as one with an empty schema and hand-written SQL migrations. A Database Definition
 * file replaces these Postgres options.
 */
export interface DatabaseDefaultOptions {
  /** `http` for D1. `binding` and `hyperdriveId` for Postgres. */
  cloudflare?: Pick<CloudflareD1BindingConfig, "http"> & CloudflareHyperdriveConfig
  /** `url` and `authToken` for libSQL. `url`, `max`, and `replicas` for Postgres. */
  connection?: DatabaseConnectionConfig & PostgresConnectionConfig
  dialect?: DatabaseDialect
  /** `cloudflare` selects D1 output. A Postgres driver needs `dialect: "postgresql"`. */
  driver?: "cloudflare" | PostgresDatabaseDriver
  /** Postgres only. The schema of the migration ledger. */
  migrationsSchema?: string
}

export type DatabaseNuxtIntegrationOptions = false | DatabaseIntegrationOptions & Omit<Partial<DatabaseRuntimeD1Options>, "cloudflare" | "driver"> & DatabaseDefaultOptions

export interface DatabaseDefinitionOptions<
  TSchema extends Record<string, unknown> = Record<string, unknown>,
  TRelations extends AnyRelations = SchemaRelations<TSchema>,
> {
  cloudflare?: CloudflareD1BindingConfig
  connection?: DatabaseConnectionConfig
  dialect?: "sqlite"
  /** Only Postgres keeps its migration ledger in a schema. */
  migrationsSchema?: never
  name?: string
  /**
   * Relations between tables, from Drizzle's `defineRelations(schema, r => ({ ... }))`. They type and run
   * `db.query.<table>.findMany({ with })`. Defaults to `defineRelations(schema)`: every table, with no relations.
   */
  relations?: TRelations
  /**
   * In `vite dev`, query the real D1 database over HTTP instead of local SQLite. Writes change real data. It uses the
   * D1 HTTP path of `cloudflare.http` with the same credentials, so `true` means `cloudflare.http: true` in development.
   * Builds ignore it.
   */
  remote?: boolean
  schema: TSchema
}

export interface CloudflareHyperdriveConfig {
  /** Hyperdrive binding. Defaults to `HYPERDRIVE` for a Default Database and `HYPERDRIVE_<NAME>` for a Named Database. */
  binding?: string
  /** Hyperdrive configuration id. ViteHub adds the binding to generated Wrangler config when it is set. */
  hyperdriveId?: DatabaseConfigValue
}

export interface PostgresConnectionConfig {
  /**
   * The connection limit for each Postgres query pool: one for `url` and one per replica.
   * A whole number from 1 to 4,294,967,295. Defaults to 10, or 5 inside a Cloudflare request regardless of this setting.
   * Applies to postgres.js and node-postgres. Dedicated listeners and separate service pools do not count toward it.
   */
  max?: number
  url?: DatabaseConfigValue
  /**
   * Read replica URLs, like `[process.env.DATABASE_REPLICA_URL]`. `db.$replica` sends a query to one of them, picked at
   * random. Other queries use `url`. Empty entries are skipped. A Hyperdrive binding and PGlite ignore them.
   */
  replicas?: Array<DatabaseConfigValue | undefined>
}

/**
 * The client of a Postgres Database. Without `driver`, ViteHub uses postgres.js, and a Database with no URL and no PG*
 * variables runs on PGlite in development and in the CLI.
 *
 * - `supabase` uses postgres.js with `SUPABASE_DB_URL` and no local fallback. Set `connection.url` to override it.
 * - `postgres-js` uses postgres.js with no PGlite fallback. With no URL and no PG* variables, development queries and
 *   `vitehub database migrate` fail with `DATABASE_MISSING_CONNECTION`. It works on Cloudflare, where postgres.js is
 *   the client. `db.$client` is the `sql` function of postgres.js.
 * - `drizzle-postgres` uses Drizzle's own driver from `drizzle-orm/postgres`, so the app needs no driver package.
 *   `db.$client` is its `Pool`. It runs on Node only: a Cloudflare build fails with it (drizzle-orm#6735). KV and
 *   Agent State or Agent Invocations on its Database fail the build, because they need a postgres.js, `pg`, or PGlite
 *   client.
 * - `node-postgres` uses the `pg` package and its `Pool`. Install `pg` in the app. `db.$client` is the Pool.
 * - `pglite` runs the Database on PGlite, a Postgres that runs in the Node process, in `vite dev`, app tests, and
 *   `vitehub database migrate`. It ignores `connection.url` and the PG* variables. A production build fails with it.
 */
export type PostgresDatabaseDriver = "drizzle-postgres" | "node-postgres" | "pglite" | "postgres-js" | "supabase"

export interface PostgresDatabaseDefinitionOptions<
  TSchema extends Record<string, unknown> = Record<string, unknown>,
  TRelations extends AnyRelations = SchemaRelations<TSchema>,
> {
  cloudflare?: CloudflareHyperdriveConfig
  connection?: PostgresConnectionConfig
  dialect: "postgresql"
  /**
   * Without it, a Database that has no URL or PG* variables runs on PGlite in development and in the CLI. With
   * `supabase`, `postgres-js`, `drizzle-postgres`, or `node-postgres`, it fails with `DATABASE_MISSING_CONNECTION` instead.
   */
  driver?: PostgresDatabaseDriver
  /**
   * The schema of Drizzle's migration ledger, `__drizzle_migrations`, instead of `drizzle`. ViteHub creates it only on PGlite.
   * NuxtHub's `_hub_migrations` in this schema counts too.
   */
  migrationsSchema?: string
  name?: string
  /** Relations between tables, from Drizzle's `defineRelations()`. See `DatabaseDefinitionOptions.relations`. */
  relations?: TRelations
  /** Only D1 has a remote development mode. */
  remote?: never
  schema: TSchema
}

export interface PostgresDatabaseDefinition<
  TSchema extends Record<string, unknown> = Record<string, unknown>,
  TRelations extends AnyRelations = SchemaRelations<TSchema>,
> {
  cloudflare?: CloudflareHyperdriveConfig
  connection?: PostgresConnectionConfig
  dialect: "postgresql"
  driver?: PostgresDatabaseDriver
  migrationsSchema?: string
  name: string
  relations: TRelations
  schema: TSchema
}

/**
 * The relations that ViteHub gives Drizzle for a schema, as `defineRelations(schema)` returns them: each table of the
 * schema, with no relations between tables. `db.query.<table>` reads one table.
 */
export type SchemaRelations<TSchema extends Record<string, unknown>> = ExtractTablesWithRelations<EmptyRelations, ExtractTablesFromSchema<TSchema>>

type RelationFields<TPart, TTable> = TTable extends keyof TPart ? TPart[TTable] extends { relations: infer TFields } ? TFields : {} : {}

type MergeRelationFields<TParts extends readonly unknown[], TTable> = TParts extends readonly [...infer TRest, infer TLast]
  ? Omit<MergeRelationFields<TRest, TTable>, keyof RelationFields<TLast, TTable>> & RelationFields<TLast, TTable>
  : {}

/**
 * The relations of a Database whose schema and relations come from several parts, such as Nuxt layers and contributed
 * tables. Every table of `TSchema` gets an entry. The relation fields of a table merge across `TParts`, lowest
 * precedence first, and a later part wins a field name. The generated `DatabaseRegistry` uses it.
 */
export type MergeDatabaseRelations<TSchema extends Record<string, unknown>, TParts extends readonly unknown[]> = {
  [TTable in keyof ExtractTablesFromSchema<TSchema>]: {
    table: ExtractTablesFromSchema<TSchema>[TTable]
    name: TTable & string
    relations: { [TField in keyof MergeRelationFields<TParts, TTable>]: MergeRelationFields<TParts, TTable>[TField] }
  }
}

/**
 * A Drizzle transaction of a ViteHub Postgres Database, with `$query()` for SQL that has positional parameters.
 * `$query()` is not `query`: Drizzle keeps `tx.query` for the relational API. Name the transaction of a registered
 * Database with `DatabaseTransaction<"name">`.
 */
export interface PostgresTransaction<TRelations extends AnyRelations = EmptyRelations> extends PgAsyncTransaction<PgQueryResultHKT, TRelations> {
  /** Runs `callback` in a savepoint of this transaction. */
  transaction<T>(callback: (tx: PostgresTransaction<TRelations>) => Promise<T>): Promise<T>
  /**
   * Runs one SQL statement with positional `$1`, `$2` parameters on this transaction and returns its rows as objects.
   * `Row` names the columns that the SQL selects; ViteHub does not check it. It works on postgres.js, node-postgres,
   * drizzle-postgres, and PGlite. After the callback ends, it rejects with `DATABASE_TRANSACTION_ENDED`.
   */
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The SQL text, not a schema, chooses the columns, so the caller names the row shape it selects.
  $query<Row extends object = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<Row[]>
}

export interface RuntimePostgresDatabase<
  TSchema extends Record<string, unknown>,
  TRelations extends AnyRelations = SchemaRelations<TSchema>,
  TClient = unknown,
> extends PgAsyncDatabase<PgQueryResultHKT, TRelations> {
  /** Runs `callback` in one transaction. It commits when `callback` resolves and rolls back when it throws. */
  transaction<T>(callback: (tx: PostgresTransaction<TRelations>) => Promise<T>, config?: PgTransactionConfig): Promise<T>
  /**
   * The client of the driver: the `sql` function of postgres.js, a `pg` Pool for `driver: "node-postgres"`, a Drizzle
   * Postgres Pool for `driver: "drizzle-postgres"`, or a PGlite instance for `driver: "pglite"`. In development, the
   * type also permits PGlite when the Definition sets no `driver` and the connection can be absent.
   */
  readonly $client: TClient
  /**
   * The database on one read replica of `connection.replicas`, picked at random for each read. It is the primary
   * database when there are no replicas, or when Hyperdrive or PGlite serves the database. Writes belong on `db`.
   */
  readonly $replica: PgAsyncDatabase<PgQueryResultHKT, TRelations>
  /**
   * Runs one SQL statement with positional `$1`, `$2` parameters on the primary database, outside a transaction, and
   * returns its rows as objects. It works on postgres.js, node-postgres, drizzle-postgres, and PGlite. Use `tx.$query()`
   * inside `db.transaction()`. `Row` names the columns that the SQL selects; ViteHub does not check it.
   */
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- Raw SQL has no schema, so the caller names the selected columns, as with a tagged SQL client.
  $query<Row extends object = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<Row[]>
  /** Run the queries in order as one transaction: all of them commit, or none. A literal list types each result. */
  batch<U extends BatchItem<"pg">, T extends Readonly<[U, ...U[]]>>(queries: T): Promise<BatchResponse<T>>
  /** Run a list of queries that the code builds. An empty list runs nothing and resolves `[]`. */
  batch(queries: readonly BatchItem<"pg">[]): Promise<unknown[]>
}

export interface DatabaseDefinition<
  TSchema extends Record<string, unknown> = Record<string, unknown>,
  TRelations extends AnyRelations = SchemaRelations<TSchema>,
> {
  cloudflare?: CloudflareD1BindingConfig
  connection?: DatabaseConnectionConfig
  name: string
  /** The relations of this Definition. The runtime merges them with the relations of Nuxt layers and contributed tables. */
  relations: TRelations
  remote?: boolean
  schema: TSchema
}

/**
 * A Drizzle transaction of a ViteHub SQLite or libSQL Database, with `$query()` for SQL that has positional `?`
 * parameters. Cloudflare D1 has no interactive transaction. Name the transaction of a registered Database with
 * `DatabaseTransaction<"name">`.
 */
export interface SqliteTransaction<TRelations extends AnyRelations = EmptyRelations> extends SQLiteAsyncTransaction<"async", unknown, TRelations> {
  /** Runs `callback` in a savepoint of this transaction. */
  transaction<T>(callback: (tx: SqliteTransaction<TRelations>) => Promise<T>): Promise<T>
  /**
   * Runs one SQL statement with positional `?` parameters on this transaction and returns its rows as objects. `Row`
   * names the columns that the SQL selects; ViteHub does not check it. After the callback ends, it rejects with
   * `DATABASE_TRANSACTION_ENDED`.
   */
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The SQL text, not a schema, chooses the columns, so the caller names the row shape it selects.
  $query<Row extends object = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<Row[]>
}

export interface RuntimeDrizzleDatabase<
  TSchema extends Record<string, unknown>,
  TRelations extends AnyRelations = SchemaRelations<TSchema>,
> extends SQLiteAsyncDatabase<"async", unknown, TRelations> {
  /**
   * Runs `callback` in one transaction. It commits when `callback` resolves and rolls back when it throws. On
   * Cloudflare D1 it rejects with `DATABASE_OPERATION_UNSUPPORTED`: use `db.batch([...])`.
   */
  transaction<T>(callback: (tx: SqliteTransaction<TRelations>) => Promise<T>, config?: SQLiteTransactionConfig): Promise<T>
  /**
   * Runs one SQL statement with positional `?` parameters and returns its rows as objects. It works on local SQLite,
   * libSQL, D1, and D1 over HTTP. Use `tx.$query()` inside `db.transaction()`. `Row` names the columns that the SQL
   * selects; ViteHub does not check it.
   */
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- Raw SQL has no schema, so the caller names the selected columns, as with a tagged SQL client.
  $query<Row extends object = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<Row[]>
  /** Execute an atomic batch on D1, D1 HTTP, or libSQL. A literal list types each result. */
  batch<U extends BatchItem<"sqlite">, T extends Readonly<[U, ...U[]]>>(queries: T): Promise<BatchResponse<T>>
  /** Execute a list of queries that the code builds. An empty list runs nothing and resolves `[]`. */
  batch(queries: readonly BatchItem<"sqlite">[]): Promise<unknown[]>
}

/** A module whose `schema` tables join a database. */
export interface DatabaseSchemaSource {
  /** Database Definition file. ViteHub reads tables from its default export's `schema`. */
  handler: string
  /** Table keys that ViteHub can read without running the module. */
  tableNames?: string[]
}

export interface DiscoveredDatabaseDefinition {
  /** Plugin that contributed this Definition, when it was not found in the app. */
  contributor?: string
  /** The Definition that supplies the database options. */
  handler: string
  /** Absolute migrations directory, when it is not `migrations/` beside the Definition. */
  migrationsDir?: string
  mode: "default" | "named"
  name: string
  /** Why the contributing plugin adds this Definition. */
  reason?: string
  /** Schema modules merged into this database, lowest precedence first. A later table key replaces an earlier one. */
  schemaSources: DatabaseSchemaSource[]
  source: string
  /** Table keys of all schema sources. */
  tableNames?: string[]
}

export interface ResolvedCloudflareD1BindingConfig {
  binding: string
  databaseId?: DatabaseConfigValue
  http?: true | CloudflareD1HttpConfig
  previewDatabaseId?: DatabaseConfigValue
  databaseName?: DatabaseConfigValue
  migrationsDir: string
  migrationsTable?: string
  readReplication?: boolean
}

export interface RuntimeDrizzleDatabaseConfig {
  cloudflare?: CloudflareD1BindingConfig
  connection?: DatabaseConnectionConfig
  /** Set by the dev server when the build targets Cloudflare: local SQLite then checks the D1 limits. */
  localLimits?: "d1"
  name: string
  /** Set only in `vite dev`: the database queries its real D1 database over HTTP, even when a local binding exists. */
  remote?: true
}

export interface CloudflareD1Projection {
  binding?: string
  defaultDatabaseName?: string
  externalBinding?: true
  provisionedId?: string
  /** A non-literal Definition value may enable read replication at runtime. */
  readReplication?: "opaque"
  resource: "configured" | "inherited" | "opaque"
}

export interface ResolvedCloudflareHyperdriveConfig {
  binding: string
  hyperdriveId?: DatabaseConfigValue
}

export interface ResolvedDrizzleDatabaseConfig extends RuntimeDrizzleDatabaseConfig {
  cloudflare?: ResolvedCloudflareD1BindingConfig
  dialect: DatabaseDialect
  /** Postgres Definitions only. */
  driver?: PostgresDatabaseDriver
  generatedSchemaFile: string
  /** Postgres Definitions only. */
  hyperdrive?: ResolvedCloudflareHyperdriveConfig
  migrationsDir: string
  /** Postgres Definitions only. */
  migrationsSchema?: string
  mode: "default" | "named"
  orm: "drizzle"
}

export interface ResolvedDBViteConfig {
  databaseNames: string[]
  databases: Record<string, ResolvedDrizzleDatabaseConfig>
  definitionDefaults: {
    cloudflare?: CloudflareD1BindingConfig
    cloudflareProjections: Record<string, CloudflareD1Projection>
    connection?: DatabaseConnectionConfig
  }
  definitions: DiscoveredDatabaseDefinition[]
  generatedDrizzleConfigFile: string
  generatedDrizzleConfigFilesByDatabase: Record<string, string>
  generatedSchemaFilesByDatabase: Record<string, string>
  rootDir: string
  /** Tables that Vite plugins contribute, by target Database name. */
  tableContributionsByDatabase: Record<string, ResolvedDatabaseContribution[]>
  /** Folders of `.sql` migrations that Vite plugins contribute, by target Database name. */
  migrationContributionsByDatabase: Record<string, ResolvedDatabaseMigrations[]>
}

export type DatabaseOptions = DatabaseNuxtIntegrationOptions

export type DatabaseBuildOptions = DatabaseOptions & (false | {
  defaultD1?: { name: string, externalBindings: string[] }
})

/** Options that only the Database Nuxt bridge sets on the Vite integration. */
export interface NuxtDatabaseViteOptions {
  nuxtHostResource?: true
  /** Server directories of the Nuxt application and its layers. They replace `<projectRoot>/server`. */
  nuxtServerDirs?: string[]
}
