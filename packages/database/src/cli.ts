import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire, findPackageJSON } from "node:module"
import { pathToFileURL } from "node:url"

import type { DatabaseOptions } from "./types.ts"
import type { ResolvedDBViteConfig, ResolvedDrizzleDatabaseConfig } from "./types.ts"
import { askOnTerminal } from "@vite-hub/internal/cli"
import type { ViteHubCliContributor as SharedViteHubCliContributor, ViteHubCliSeed, ViteHubCliSeedOptions } from "@vite-hub/internal/cli"
import type { AdoptedMigration, MigrationPlan, MigrationPlanResult } from "./internal/migration-plan.ts"
import type { SnapshotEntity } from "./internal/owned-tables.ts"

import { dirname, isAbsolute, join, relative, resolve } from "pathe"

import { formatInstallArgument, installSpecifier } from "@vite-hub/internal/features"
import { formatRuntimeDiagnosticError, isRuntimeDiagnostic } from "@vite-hub/runtime"
import { defineGrant } from "@vite-hub/runtime/internal/grant"
import { shellArgument } from "@vite-hub/internal/shell-quote"
import { loadAllEnv } from "@vite-hub/internal/vite-stage"
import { isRecord } from "@vite-hub/internal/object"

import { resolveConfigValue } from "./config-value.ts"
import { databaseErrorDiagnostics } from "./error-diagnostics.ts"
import { exportUsage, parseExportArgs, writeExportUsage } from "./internal/export-args.ts"
import { localPgliteDir, localSqliteUrl, resolveLocalSqlitePath } from "./runtime/local-path.ts"
import { readOldMigrationsLayout } from "./internal/migrations-layout.ts"
import { addStatementBreakpoints, isNoTransactionMigration, migrationParts, publicPostgresTablesCreatedBySql, splitSqlStatements } from "./internal/migration-sql.ts"
import { postgresSnapshotDeltas, selectKeptTables } from "./internal/owned-tables.ts"
import { parseDrizzleExplainOutput, parseDrizzleKitPackage, parseHintsJson, parsePartialSqliteSnapshot, parseSnapshotRecord, parseSqliteSnapshot, tryParseSqliteSnapshot } from "./internal/cli-schemas.ts"

import type { OldMigrationsLayout } from "./internal/migrations-layout.ts"

type ResolvedDBViteConfigProvider = (options: { strict: boolean }) => MaybePromise<ResolvedDBViteConfig | undefined>
type MaybePromise<T> = Promise<T> | T

interface ViteHubCliContext {
  cwd?: string
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
  rootDir: string
  spawn: (command: string, args: string[], options?: { cwd?: string, env?: NodeJS.ProcessEnv, stderr?: "inherit" | "pipe", stdin?: "ignore" | "inherit", stdout?: "inherit" | "pipe" }) => Promise<{ exitCode: number | null, stdout?: string }>
  stderr: { write: (chunk: string | Uint8Array) => unknown }
  stdout: { write: (chunk: string | Uint8Array) => unknown }
}

interface ViteHubCliContributor {
  namespaces: Array<{
    description?: string
    features: Array<{
      description?: string
      name: string
      run: (args: string[], context: ViteHubCliContext) => Promise<number | void> | number | void
      usage?: string
    }>
    name: string
  }>
  seeds?: ViteHubCliSeed[]
}

function writeGenerateUsage(context: ViteHubCliContext): void {
  context.stdout.write([
    `Usage: ${generateUsage}`,
    "",
    "Refreshes ViteHub database artifacts and generates Drizzle migrations.",
    "",
    "Options:",
    "  --name <name>      Custom migration name.",
    "  --custom           Generate an empty custom migration. Its snapshot is a copy",
    "                     of the previous one, for SQL that changes only data.",
    "  --schema-snapshot  With --custom, write the snapshot of the current Database",
    "                     Definitions instead, for SQL that changes the tables to them.",
    "  --hints <json>     Answer the rename or create questions of Drizzle Kit ahead of",
    "                     time, as a JSON array. --hints-file <file> reads it from a file.",
    "",
    "Without a terminal, or with CI set, it never asks. A question that has no hint fails",
    "with DATABASE_GENERATE_AMBIGUOUS_CHANGE and exit code 2.",
    "",
    "In a new table, a column such as customer_id beside a customers table needs a",
    "foreign key, or a comment on the column: // No foreign key: <reason>",
    "",
    "  -h, --help         Show this help.",
    "",
  ].join("\n"))
}

function writeMigrateUsage(context: ViteHubCliContext): void {
  context.stdout.write([
    "Usage: vitehub database migrate [--local | --remote] [--dry-run] [--allow-data-loss]",
    "",
    "Refreshes ViteHub database artifacts and applies pending Drizzle migrations.",
    "It first reads the applied migrations from the database. It refuses pending",
    "migrations that drop tables or columns or delete rows. D1 HTTP databases use",
    "Wrangler's migrations table, like `wrangler d1 migrations apply`. Postgres",
    "migrations hold the advisory lock that a server holds when it migrates on start.",
    "",
    "Options:",
    "  --local            Require local SQLite or PGlite for every database.",
    "  --remote           Require a server or D1 HTTP for every database.",
    "  --dry-run          Print the pending migrations and their SQL. Change nothing.",
    "  --allow-data-loss  Apply migrations that lose data. Skips the check.",
    "  -h, --help         Show this help.",
    "",
  ].join("\n"))
}

function writeUpUsage(context: ViteHubCliContext): void {
  context.stdout.write([
    `Usage: ${upUsage}`,
    "",
    "Converts migrations folders of Drizzle Kit 0.x, with `meta/_journal.json`, and",
    "folders of hand-written SQLite or D1 `.sql` files to the layout of Drizzle Kit 1.0: one",
    "`<timestamp>_<name>/migration.sql` folder per migration. A complete 0.x folder goes",
    "through `drizzle-kit up`. Folders that already use the 1.0 layout stay as they are. Applied",
    "migrations stay applied: `vitehub database migrate` and Wrangler keep their ledger rows.",
    "On SQLite, the snapshots record the unique indexes of 0.x `.unique()` columns as",
    "the UNIQUE constraints of the Definitions, so the next generate keeps the tables.",
    "",
    "Options:",
    "  -h, --help         Show this help.",
    "",
  ].join("\n"))
}

const upUsage = "vitehub database up"

const generateUsage = "vitehub database generate [--name <name>] [--custom [--schema-snapshot]] [--hints <json> | --hints-file <file>]"

function writeDiagnostic(context: ViteHubCliContext, error: unknown): void {
  context.stderr.write(`${formatRuntimeDiagnosticError(error)}\n`)
}

async function loadResolvedConfig(
  context: ViteHubCliContext,
  getConfig: ResolvedDBViteConfigProvider | undefined,
  database?: string,
): Promise<ResolvedDBViteConfig | undefined> {
  const config = await getConfig?.({ strict: false })
  if (!config?.databaseNames.length) {
    context.stderr.write("[vitehub] ViteHub has no resolved Database config. Run the command in a project that uses `hubDatabase()`.\n")
    return
  }
  if (database && (!Object.hasOwn(config.databases, database) || !config.databases[database])) {
    writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_NOT_FOUND({ database }))
    return
  }
  return config
}

async function withTempDatabaseDir<T>(projectRoot: string, prefix: string, run: (dir: string) => Promise<T>): Promise<T> {
  await mkdir(resolve(projectRoot, ".vitehub/database"), { recursive: true })
  const dir = await mkdtemp(resolve(projectRoot, `.vitehub/database/${prefix}`))
  try {
    return await run(dir)
  }
  finally {
    await rm(dir, { force: true, recursive: true })
  }
}

async function runExport(args: string[], context: ViteHubCliContext, getConfig?: ResolvedDBViteConfigProvider): Promise<number> {
  const parsed = parseExportArgs(args)
  if (typeof parsed === "string") {
    context.stderr.write(`[vitehub] ${parsed}\n`)
    writeExportUsage(context)
    return 1
  }
  const config = await loadResolvedConfig(context, getConfig, parsed.database)
  if (!config) return 1
  const names = parsed.database ? [parsed.database] : config.databaseNames
  if (parsed.output && names.length > 1) {
    context.stderr.write(`[vitehub] --output writes one database. Add --database <name> to pick one of: ${names.join(", ")}.\n`)
    return 1
  }
  const projectRoot = config.rootDir
  const cwd = context.cwd ?? process.cwd()
  let env = context.env ?? process.env
  if (parsed.stage) {
    const { loadEnv } = await import("vite")
    env = { ...loadAllEnv(loadEnv, parsed.stage, projectRoot), ...env }
  }
  const { describeExportTarget, exportDatabase } = await import("./internal/export.ts")
  const time = new Date().toISOString().replaceAll(":", "").replaceAll(".", "")
  for (const name of names) {
    const output = parsed.output
      ? resolve(cwd, parsed.output)
      : resolve(projectRoot, ".vitehub/exports/database", `${name}-${parsed.remote ? "remote" : "local"}-${time}.sql`)
    try {
      const target = await exportDatabase(config.databases[name]!, { env, fetch: context.fetch, output, projectRoot, remote: parsed.remote, spawn: context.spawn, timeoutMs: parsed.timeoutMs })
      context.stdout.write(`[vitehub] Database "${name}" (${describeExportTarget(target, projectRoot)}): exported to ${relative(cwd, output) || output}.\n`)
    }
    catch (error) {
      const problem = error instanceof Error ? error.message : String(error)
      const failure = databaseErrorDiagnostics.DATABASE_EXPORT_FAILED.is(error) ? error : databaseErrorDiagnostics.DATABASE_EXPORT_FAILED({ cause: error, database: name, problem })
      writeDiagnostic(context, failure)
      return 1
    }
  }
  return 0
}

async function runSeed(options: ViteHubCliSeedOptions, context: ViteHubCliContext, getConfig?: ResolvedDBViteConfigProvider, getAlias?: () => Record<string, string> | undefined): Promise<number | undefined> {
  const config = await loadResolvedConfig(context, getConfig, options.database)
  if (!config) return 1
  const projectRoot = config.rootDir
  const cwd = context.cwd ?? process.cwd()
  const { findSeedFile, seedDatabase } = await import("./internal/seed.ts")
  const seeds = (options.database ? [options.database] : config.databaseNames).map(name => ({ database: config.databases[name]!, ...findSeedFile(config.databases[name]!, projectRoot) }))
  if (!options.database && seeds.every(seed => !seed.exists)) return undefined
  const missing = options.database ? seeds.find(seed => !seed.exists) : undefined
  if (missing) {
    const file = relative(cwd, missing.file) || missing.file
    writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_SEED_NOT_FOUND({ database: missing.database.name, file }))
    return 1
  }
  for (const seed of seeds.filter(seed => seed.exists)) {
    try {
      const target = await seedDatabase(seed.database, seed.file, { alias: getAlias?.(), env: options.env, fetch: context.fetch, projectRoot, remote: options.remote })
      context.stdout.write(`[vitehub] Database "${seed.database.name}" (${target}): ran ${relative(cwd, seed.file) || seed.file}.\n`)
    }
    catch (error) {
      writeDiagnostic(context, error)
      return 1
    }
  }
  return 0
}

function writeTargetUsage(context: ViteHubCliContext, usage: string, summary: readonly string[], databaseOption: string, extraOption: string): void {
  context.stdout.write([
    `Usage: ${usage}`,
    "",
    ...summary,
    "",
    "Options:",
    "  --remote           Use the remote database, with the credentials of `vitehub database export --remote`.",
    "  --stage <name>     Load Vite env files for this mode. Variables from the current",
    "                     process take precedence.",
    `  --database <name>  ${databaseOption}`,
    extraOption,
    "  -h, --help         Show this help.",
    "",
  ].join("\n"))
}

const sqlUsage = "vitehub database sql [<query>] [--remote] [--stage <name>] [--database <name>] [--json]"
const dropUsage = "vitehub database drop [--remote] [--stage <name>] [--database <name>] [--yes]"
const resetUsage = "vitehub database reset [--remote] [--stage <name>] [--database <name>] [--yes]"

function writeSqlUsage(context: ViteHubCliContext): void {
  writeTargetUsage(
    context,
    sqlUsage,
    [
      "Runs SQL on a database and prints the rows of each statement as a table. Without",
      "<query>, it reads the SQL from stdin. Without `--remote`, it uses the local SQLite file",
      "or PGlite folder that `vitehub database migrate` uses.",
    ],
    "The database to use. Needed when the app has several.",
    "  --json             Print one JSON array with `{ columns, rows, rowsAffected }` for each statement.",
  )
}

function writeDropUsage(context: ViteHubCliContext): void {
  writeTargetUsage(
    context,
    dropUsage,
    [
      "Drops every table and view of a database, and the migrations table with them, in one",
      "transaction. Run `vitehub database migrate` to create the tables again. It asks before it",
      "drops. Without a terminal to ask, it needs `--yes`. Without `--remote`, it uses the local",
      "SQLite file or PGlite folder that `vitehub database migrate` uses.",
    ],
    "The database to drop. Needed when the app has several.",
    "  --yes              Drop without asking.",
  )
}

function writeResetUsage(context: ViteHubCliContext): void {
  writeTargetUsage(
    context,
    resetUsage,
    [
      "Drops every table and view of a database, like `vitehub database drop`, then applies all",
      "of its migrations again, like `vitehub database migrate`. It asks before it drops. Without",
      "a terminal to ask, it needs `--yes`. Without `--remote`, it uses the local SQLite file or",
      "PGlite folder that `vitehub database migrate` uses.",
    ],
    "The database to reset. Needed when the app has several.",
    "  --yes              Reset without asking.",
  )
}

/** Terminal input of `sql`, `drop`, and `reset`. Tests replace it. */
export interface DbCliIo {
  /** Asks whether `drop` or `reset` may drop the tables. Defaults to a prompt when stdin and stderr are terminals. */
  confirm?: (question: string) => Promise<boolean>
  /** Reads the SQL of `sql` when no argument has it. Defaults to stdin when stdin is not a terminal. */
  readStdin?: () => Promise<string | undefined>
}

interface TargetArgs {
  database?: string
  remote: boolean
  stage?: string
}

function parseTargetArgs(args: string[], flags: readonly string[]): (TargetArgs & { flags: Set<string>, positionals: string[] }) | string {
  const parsed: TargetArgs & { flags: Set<string>, positionals: string[] } = { flags: new Set(), positionals: [], remote: false }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (!/^--?[a-z]/i.test(arg)) {
      parsed.positionals.push(arg)
      continue
    }
    if (arg === "--remote") {
      parsed.remote = true
      continue
    }
    if (flags.includes(arg)) {
      parsed.flags.add(arg)
      continue
    }
    if (arg === "--force" && flags.includes("--yes")) return "--force is now --yes. Run the command again with --yes."
    const option = (["--database", "--stage"] as const).find(name => arg === name || arg.startsWith(`${name}=`))
    if (!option) return `Unknown option: ${arg}`
    const value = arg === option ? args[++index] : arg.slice(option.length + 1)
    if (!value || value.startsWith("-")) return `${option} requires a value.`
    parsed[option.slice(2) as "database" | "stage"] = value
  }
  return parsed
}

async function resolveCommandTarget(parsed: TargetArgs, context: ViteHubCliContext, getConfig?: ResolvedDBViteConfigProvider) {
  const config = await loadResolvedConfig(context, getConfig, parsed.database)
  if (!config) return
  if (!parsed.database && config.databaseNames.length > 1) {
    context.stderr.write(`[vitehub] The app has several databases. Add --database <name> to pick one of: ${config.databaseNames.join(", ")}.\n`)
    return
  }
  const database = config.databases[parsed.database ?? config.databaseNames[0]!]!
  let env = context.env ?? process.env
  if (parsed.stage) {
    const { loadEnv } = await import("vite")
    env = { ...loadEnv(parsed.stage, config.rootDir, ""), ...env }
  }
  return { config, database, env, projectRoot: config.rootDir }
}

async function readStdin(): Promise<string | undefined> {
  if (process.stdin.isTTY) return
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  return Buffer.concat(chunks).toString("utf8")
}

async function runSql(args: string[], context: ViteHubCliContext, getConfig: ResolvedDBViteConfigProvider | undefined, io: DbCliIo): Promise<number> {
  const parsed = parseTargetArgs(args, ["--json"])
  if (typeof parsed === "string" || parsed.positionals.length > 1) {
    context.stderr.write(`[vitehub] ${typeof parsed === "string" ? parsed : "Pass the SQL as one argument. Quote it, or pipe it on stdin."}\n`)
    writeSqlUsage(context)
    return 1
  }
  const query = parsed.positionals[0] ?? await (io.readStdin ?? readStdin)()
  if (!query?.trim()) {
    context.stderr.write("[vitehub] No SQL to run. Pass it as an argument, such as `vitehub database sql \"select 1\"`, or pipe it on stdin.\n")
    return 1
  }
  const resolved = await resolveCommandTarget(parsed, context, getConfig)
  if (!resolved) return 1
  const { database } = resolved
  const fail = (problem: string, cause?: unknown) => {
    writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_SQL_FAILED({ cause, database: database.name, problem }))
    return 1
  }
  const { formatSqlJson, formatSqlResult, openSqlConnection } = await import("./internal/sql.ts")
  let connection: import("./internal/sql.ts").SqlConnection | undefined
  try {
    const opened = await openSqlConnection(database, { env: resolved.env, fetch: context.fetch, projectRoot: resolved.projectRoot, remote: parsed.remote })
    if ("problem" in opened) return fail(opened.problem)
    if ("missing" in opened) return fail(`It uses ${opened.missing}, which does not exist. Run \`vitehub database migrate\` to create it.`)
    connection = opened.connection
    const results = await connection.run(query)
    if (parsed.flags.has("--json")) {
      context.stdout.write(formatSqlJson(results))
      return 0
    }
    context.stderr.write(`[vitehub] Database "${database.name}" (${connection.target}).\n`)
    context.stdout.write(results.map(formatSqlResult).join("\n"))
    return 0
  }
  catch (error) {
    return fail(error instanceof Error ? error.message : String(error), error)
  }
  finally {
    await connection?.close()
  }
}

async function resolveYesTarget(args: string[], writeUsage: (context: ViteHubCliContext) => void, context: ViteHubCliContext, getConfig: ResolvedDBViteConfigProvider | undefined) {
  const parsed = parseTargetArgs(args, ["--yes"])
  if (typeof parsed === "string" || parsed.positionals.length) {
    context.stderr.write(`[vitehub] ${typeof parsed === "string" ? parsed : `Unknown argument: ${parsed.positionals[0]}`}\n`)
    writeUsage(context)
    return
  }
  const resolved = await resolveCommandTarget(parsed, context, getConfig)
  return resolved ? { parsed, resolved } : undefined
}

async function runDrop(args: string[], context: ViteHubCliContext, getConfig: ResolvedDBViteConfigProvider | undefined, io: DbCliIo): Promise<number> {
  const target = await resolveYesTarget(args, writeDropUsage, context, getConfig)
  if (!target) return 1
  return await dropTables("drop", target.parsed, target.resolved, context, io)
}

async function runReset(args: string[], context: ViteHubCliContext, getConfig: ResolvedDBViteConfigProvider | undefined, io: DbCliIo, getAlias?: () => Record<string, string> | undefined): Promise<number> {
  const target = await resolveYesTarget(args, writeResetUsage, context, getConfig)
  if (!target) return 1
  const { parsed, resolved } = target
  const { config, database, env, projectRoot } = resolved
  const { resolveExportTarget } = await import("./internal/export.ts")
  if (parsed.remote && !database.cloudflare?.http && resolveExportTarget(database, { env, projectRoot, remote: true }).kind === "d1") {
    writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_DROP_FAILED({ command: "reset", database: database.name, problem: `\`vitehub database migrate\` does not apply migrations to the deployed D1 database of a binding. Run \`vitehub database drop --remote\`, then \`wrangler d1 migrations apply ${database.cloudflare?.databaseName ?? "<database>"} --remote\`.` }))
    return 1
  }
  return await runDrizzleKit("migrate", ["--allow-data-loss"], { ...context, env }, () => config, {
    database: database.name,
    drop: () => dropTables("reset", parsed, resolved, context, io),
  }, getAlias)
}

async function dropTables(
  command: "drop" | "reset",
  parsed: TargetArgs & { flags: Set<string> },
  resolved: NonNullable<Awaited<ReturnType<typeof resolveCommandTarget>>>,
  context: ViteHubCliContext,
  io: DbCliIo,
): Promise<number> {
  const { database } = resolved
  const fail = (problem: string, cause?: unknown) => {
    writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_DROP_FAILED({ cause, command, database: database.name, problem }))
    return 1
  }
  const { openSqlConnection, planDrop } = await import("./internal/sql.ts")
  let connection: import("./internal/sql.ts").SqlConnection | undefined
  try {
    const opened = await openSqlConnection(database, { env: resolved.env, fetch: context.fetch, projectRoot: resolved.projectRoot, remote: parsed.remote })
    if ("problem" in opened) return fail(opened.problem)
    if ("missing" in opened) {
      context.stdout.write(`[vitehub] Database "${database.name}" (${opened.missing}): it does not exist, so there is nothing to drop.\n`)
      return 0
    }
    connection = opened.connection
    const { resolveExportTarget } = await import("./internal/export.ts")
    const pglite = resolveExportTarget(database, { env: resolved.env, projectRoot: resolved.projectRoot, remote: parsed.remote }).kind === "pglite"
    const plan = await planDrop(connection, pglite ? undefined : database.migrationsSchema)
    if (!plan.statements.length) {
      context.stdout.write(`[vitehub] Database "${database.name}" (${connection.target}): it has no tables to drop.\n`)
      return 0
    }
    if (!parsed.flags.has("--yes")) {
      const objects = `${plan.objects.length} ${plan.objects.length === 1 ? "table or view" : "tables and views"}`
      const question = command === "drop"
        ? `Drop ${objects} of the database "${database.name}" (${connection.target})? All their data is lost. [y/N] `
        : `Drop ${objects} of the database "${database.name}" (${connection.target}) and apply its migrations again? All their data is lost. [y/N] `
      const confirm = io.confirm ?? (process.stdin.isTTY && process.stderr.isTTY ? askOnTerminal : undefined)
      if (!confirm || !await confirm(question)) {
        writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_DROP_NOT_CONFIRMED({ command, database: database.name }))
        return 1
      }
    }
    await connection.runInTransaction(plan.statements)
    context.stdout.write(`[vitehub] Database "${database.name}" (${connection.target}): dropped ${plan.objects.join(", ")}.\n`)
    return 0
  }
  catch (error) {
    return fail(error instanceof Error ? error.message : String(error), error)
  }
  finally {
    await connection?.close()
  }
}

const viteHubFlags = new Set(["--allow-data-loss", "--dry-run", "--local", "--remote", "--schema-snapshot"])

function forwardDrizzleArgs(args: string[]) {
  return args.filter(arg => arg !== "-h" && arg !== "--help" && !viteHubFlags.has(arg))
}

function toConfigPath(rootDir: string, file: string): string {
  return isAbsolute(file) ? relative(rootDir, file) || file : file
}

interface DrizzleKitInstall {
  bin: string
  version?: string
}

function resolveDrizzleKitBin(projectRoots: string[]): string | undefined {
  return resolveDrizzleKit(projectRoots)?.bin
}

function resolveDrizzleKit(projectRoots: string[]): DrizzleKitInstall | undefined {
  for (const projectRoot of projectRoots) {
    const drizzleKit = resolveDrizzleKitFromRoot(projectRoot)
    if (drizzleKit) return drizzleKit
  }
  for (const projectRoot of projectRoots) {
    let facadeManifest: string | undefined
    try {
      facadeManifest = resolvePackageManifest("vite-hub", projectRoot)
      if (facadeManifest) facadeManifest = realpathSync(facadeManifest)
    }
    catch {
      continue
    }
    const drizzleKit = facadeManifest && resolveDrizzleKitFromRoot(dirname(facadeManifest))
    if (drizzleKit) return drizzleKit
  }
  return undefined
}

function resolvePackageManifest(name: string, projectRoot: string): string | undefined {
  const base = pathToFileURL(resolve(projectRoot, "package.json"))
  try {
    return createRequire(base).resolve(`${name}/package.json`)
  }
  catch {
    return findPackageJSON(name, base)
  }
}

function resolveDrizzleKitFromRoot(projectRoot: string): DrizzleKitInstall | undefined {
  let packageJsonFile: string | undefined
  try {
    packageJsonFile = resolvePackageManifest("drizzle-kit", projectRoot)
  }
  catch {
    return
  }
  if (!packageJsonFile) return
  const { bin, version } = parseDrizzleKitPackage(readFileSync(packageJsonFile, "utf8"))
  const file = typeof bin === "string" ? bin : bin?.["drizzle-kit"]
  return file ? { bin: resolve(dirname(packageJsonFile), file), ...(version ? { version } : {}) } : undefined
}

interface DrizzleRun {
  configFile: string
  database: ResolvedDrizzleDatabaseConfig | undefined
}

const migrationTargets = defineGrant("vitehub.database.migrate", (runs: DrizzleRun[]) => runs)

async function checkMigrationTargets(config: ResolvedDBViteConfig | undefined, runs: DrizzleRun[], args: string[], context: ViteHubCliContext) {
  const { describeTarget, resolveMigrationTarget } = await import("./internal/migration-plan.ts")
  const env = context.env ?? process.env
  const projectRoot = config?.rootDir ?? context.rootDir
  const local = args.includes("--local")
  const remote = args.includes("--remote")
  const custom = args.some(arg => arg === "--config" || arg.startsWith("--config="))
  if (local && remote) {
    context.stderr.write("[vitehub] Choose either --local or --remote. Neither changes the configured destination.\n")
    return
  }
  if ((local || remote) && (custom || runs.some(run => !run.database))) {
    context.stderr.write("[vitehub] Cannot verify the migration destination. Use a Database Definition without --config.\n")
    return
  }
  const lines: string[] = []
  for (const { database } of runs) {
    if (!database) continue
    const file = config?.definitions?.find(definition => definition.name === database.name)?.handler
    let target: ReturnType<typeof resolveMigrationTarget>
    try {
      target = resolveMigrationTarget(database, { env, projectRoot }, file)
    }
    catch (error) {
      writeDiagnostic(context, error)
      return
    }
    if (!target) {
      if (!local && !remote) continue
      context.stderr.write(`[vitehub] Cannot verify the migration destination of "${database.name}". Use a file-backed SQLite URL.\n`)
      return
    }
    const label = describeTarget(target, projectRoot)
    const onDisk = target.kind === "local" || target.kind === "pglite"
    if ((local && !onDisk) || (remote && onDisk)) {
      context.stderr.write(`[vitehub] Database "${database.name}" uses ${label}, which conflicts with ${local ? "--local" : "--remote"}. No migrations ran.\n`)
      return
    }
    if (target.kind === "pglite" && custom) {
      context.stderr.write("[vitehub] `vitehub database migrate` does not support --config for PGlite. Set the migration options in the Database Definition, or run `drizzle-kit migrate --config <file>` directly.\n")
      return
    }
    if (target.kind === "pglite" && !database.driver) {
      lines.push(`[vitehub] Database "${database.name}": no connection found, so this migrates the local PGlite database at ${localPgliteDir(database.name)}. Set driver: 'postgres-js' to require a connection.\n`)
    }
    else if (!custom && !args.includes("--dry-run") && (target.kind !== "local" || local)) {
      lines.push(`[vitehub] Database "${database.name}" targets ${label}.\n`)
    }
  }
  return migrationTargets.issue(runs, { lines })
}

async function runDrizzleKit(
  feature: "generate" | "migrate",
  args: string[],
  context: ViteHubCliContext,
  getConfig?: ResolvedDBViteConfigProvider,
  reset?: { database: string, drop: () => Promise<number> },
  getAlias?: () => Record<string, string> | undefined,
): Promise<number> {
  const schemaSnapshot = feature === "generate" && args.includes("--schema-snapshot")
  if (schemaSnapshot && !args.includes("--custom")) {
    context.stderr.write("[vitehub] --schema-snapshot works only with --custom. A migration without --custom already writes the snapshot of the current Database Definitions.\n")
    return 1
  }
  const config = await getConfig?.({ strict: feature === "generate" })
  const only = reset?.database
  if (config && !writeOldLayoutDiagnostics(config, context, only, feature)) return 1
  const projectRoot = config?.rootDir ?? context.rootDir
  let runs = (config && config.databaseNames.length > 1
    ? config.databaseNames.map(name => ({ configFile: config.generatedDrizzleConfigFilesByDatabase[name]!, database: config.databases?.[name] }))
    : [{ configFile: config?.generatedDrizzleConfigFile ?? ".vitehub/database/drizzle.config.ts", database: config?.databases?.[config.databaseNames[0]!] }])
    .filter(run => !only || run.database?.name === only)

  if (feature === "migrate") {
    for (const run of runs) {
      if (!run.database || run.database.dialect !== "sqlite" || run.database.cloudflare?.http) continue
      const { database } = run
      run.database = { ...database, connection: {
        authToken: resolveConfigValue(database.connection?.authToken, context.env ?? process.env) || undefined,
        url: resolveConfigValue(database.connection?.url, context.env ?? process.env) || localSqliteUrl(database.name),
      } }
    }
    const grant = await checkMigrationTargets(config, runs, args, context)
    if (!grant) return 1
    runs = migrationTargets.consume(grant)
    const databases = runs.flatMap(run => run.database ?? [])
    if (config && !await checkMigrationFiles(config, databases, context, getAlias?.(), reset ? "reset" : "migrate")) return 1
    for (const line of grant.lines) context.stdout.write(line)
    for (const database of databases.filter(database => database.dialect === "postgresql")) {
      if (!await checkPostgresMigrationHistory(database, projectRoot, context)) return 1
    }
  }
  const dryRun = feature === "migrate" && args.includes("--dry-run")
  const allowDataLoss = args.includes("--allow-data-loss")
  const upToDate = new Map<ResolvedDrizzleDatabaseConfig, MigrationPlan>()
  if (feature === "migrate" && (dryRun || !allowDataLoss)) {
    const { readPostgresMigrationPlans } = await import("./internal/migration-plan.ts")
    const postgresPlans = await readPostgresMigrationPlans(runs.flatMap(({ database }) => database?.dialect === "postgresql"
      ? [{ ...database, migrationsDir: resolve(projectRoot, database.migrationsDir) }]
      : []), { env: context.env ?? process.env, projectRoot })
    const reported = new Set<unknown>()
    let exitCode = 0
    for (const { database } of runs) {
      const plan = database?.dialect === "postgresql" ? postgresPlans.get(database.name) : undefined
      if (plan?.[0]) {
        if (reported.has(plan[0])) continue
        reported.add(plan[0])
      }
      const check = await checkPendingMigrations(database, projectRoot, context, { allowDataLoss, dryRun }, plan)
      exitCode = Math.max(exitCode, check.exitCode)
      if (database && check.plan && !check.plan.pending.length && check.plan.applied) upToDate.set(database, check.plan)
    }
    if (dryRun) context.stdout.write("[vitehub] Dry run. No changes were made.\n")
    if (exitCode !== 0 || dryRun) return exitCode
  }
  const usesD1Http = (database: ResolvedDrizzleDatabaseConfig | undefined): database is ResolvedDrizzleDatabaseConfig =>
    feature === "migrate" && database !== undefined && isD1Http(database)
  const usesPostgres = (database: ResolvedDrizzleDatabaseConfig | undefined): database is ResolvedDrizzleDatabaseConfig =>
    feature === "migrate" && database?.dialect === "postgresql"
  const drizzleKitBin = runs.every(run => usesD1Http(run.database) || usesPostgres(run.database)) ? "" : resolveDrizzleKitBin([projectRoot, context.rootDir])
  if (drizzleKitBin === undefined) {
    context.stderr.write(`[vitehub] Cannot find drizzle-kit in the dependencies of ${projectRoot}. Install it, for example with \`pnpm add -D ${formatInstallArgument(installSpecifier("drizzle-kit"))}\`.\n`)
    return 1
  }
  if (reset) {
    const dropped = await reset.drop()
    if (dropped !== 0) return dropped
  }
  const generated: { database: ResolvedDrizzleDatabaseConfig, migrationsDir: string, destination: string, foldersBefore: string[] }[] = []
  const stagingDirs: string[] = []
  const published: string[] = []
  try {
    let postgresMigrated = false
    for (const run of runs) {
      const { configFile, database } = run
      if (usesD1Http(database)) {
        const result = await migrateD1Database(database, projectRoot, context)
        if (result !== 0) return result
        continue
      }
      if (usesPostgres(database)) {
        if (postgresMigrated) continue
        postgresMigrated = true
        const result = await migratePostgresDatabases(runs.map(run => run.database).filter(usesPostgres), projectRoot, context, allowDataLoss)
        if (result !== 0) return result
        continue
      }
      if (feature === "migrate" && run.database?.dialect === "sqlite") {
        const result = await adoptSqliteMigrations(run.database, projectRoot, context)
        if (result !== 0) return result
      }
      const plan = database && upToDate.get(database)
      if (plan) {
        writeMigrationPlan(plan, context)
        continue
      }
      if (feature === "migrate" && database) await ensureLocalDatabaseDirectory(database, projectRoot, context)
      if (feature === "migrate" && run.database?.dialect === "sqlite") {
        const result = await migrateSplitSqliteDatabase(run.database, args, context, { bin: drizzleKitBin, configFile: toConfigPath(projectRoot, configFile), projectRoot })
        if (result === 0) continue
        if (result !== undefined) return result
      }
      let migrationsDir = run.database?.migrationsDir ? resolve(projectRoot, run.database.migrationsDir) : undefined
      if (feature === "generate" && migrationsDir && run.database?.dialect === "sqlite" && await hasUnrecordedUniques(migrationsDir)) {
        await recordConvertedUniques(context, { bin: drizzleKitBin, configFile: resolve(projectRoot, configFile), database: run.database.name, migrationsDir, projectRoot })
      }
      if (feature === "generate" && migrationsDir && run.database?.dialect === "postgresql") {
        const tables = (config?.tableContributionsByDatabase[run.database.name] ?? []).flatMap(contribution => Object.values(contribution.tables ?? {}))
        if (!args.includes("--custom") && tables.length && !await checkPostgresContributedTableBaseline(context, drizzleKitBin, run.database.name, migrationsDir, tables)) return 1
        await markConvertedCasedUniques(context, run.database.name, migrationsDir)
      }
      const destination = migrationsDir
      const displayConfig = toConfigPath(projectRoot, configFile)
      const kit = { bin: drizzleKitBin, configFile: displayConfig, displayConfig, database: run.database?.name ?? "default", projectRoot }
      if (feature === "generate" && destination && config && !args.includes("--custom")) {
        const parent = resolve(projectRoot, ".vitehub/database")
        await mkdir(parent, { recursive: true })
        const stage = await mkdtemp(join(parent, "generate-"))
        stagingDirs.push(stage)
        migrationsDir = join(stage, "migrations")
        if (existsSync(destination)) await cp(destination, migrationsDir, { recursive: true })
        kit.configFile = join(stage, "drizzle.config.ts")
        await writeFile(kit.configFile, generationConfig(resolve(projectRoot, configFile), migrationsDir))
      }
      const foldersBefore = feature === "generate" && migrationsDir ? await listMigrationFolders(migrationsDir) : []
      const protectedResult = feature === "generate" && migrationsDir && !args.includes("--custom")
        ? await generateWithKeptTables(args, context, { ...kit, migrationsDir })
        : undefined
      const result = protectedResult ?? await runDrizzleKitWithConfig(feature, args, context, kit)
      if (result !== 0) return result
      if (feature === "generate" && migrationsDir) {
        const { orderGeneratedMigrations } = await import("./internal/contributed-migrations.ts")
        orderGeneratedMigrations(migrationsDir, foldersBefore)
      }
      if (schemaSnapshot) {
        if (!migrationsDir) {
          context.stderr.write("[vitehub] --schema-snapshot needs a resolved Database config. Run the command in a project that uses `hubDatabase()`.\n")
          return 1
        }
        const folder = (await listMigrationFolders(migrationsDir)).find(name => !foldersBefore.includes(name))
        const snapshot = await writeSchemaSnapshot(context, { bin: drizzleKitBin, configFile: resolve(projectRoot, configFile), folder, migrationsDir, projectRoot })
        if (snapshot !== 0) return snapshot
      }
      if (feature === "generate" && migrationsDir && destination && run.database) {
        generated.push({ database: run.database, migrationsDir, destination, foldersBefore })
        if (config && !args.includes("--custom")) {
          const candidates = (await listMigrationFolders(migrationsDir)).filter(name => !foldersBefore.includes(name)
            && existsSync(join(migrationsDir, name, "migration.sql")) && existsSync(join(migrationsDir, name, "snapshot.json")))
          if (candidates.length > 1) {
            writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_GENERATE_SNAPSHOT_FAILED({ problem: `Several migrations appeared in ${migrationsDir} during generation. Check them before continuing.` }))
            return 1
          }
          const [folder] = candidates
          if (!folder) continue
          const dir = join(migrationsDir, folder)
          if (!await checkNewTableForeignKeys(config, run.database, context, { alias: getAlias?.(), bin: drizzleKitBin, dir, migrationsDir })) return 1
        }
      }
    }
    for (const { database, migrationsDir, destination, foldersBefore } of generated) {
      await addContributedMigrations(config, database, migrationsDir, context, foldersBefore, destination)
      if (destination === migrationsDir) continue
      const additions = (await listMigrationFolders(migrationsDir)).filter(folder => !foldersBefore.includes(folder))
      if (!additions.length) continue
      const current = await listMigrationFolders(destination)
      if (current.length !== foldersBefore.length || current.some(folder => !foldersBefore.includes(folder))) {
        throw databaseErrorDiagnostics.DATABASE_GENERATE_SNAPSHOT_FAILED({ problem: `Migration folders changed in ${destination} during generation. Run generate again.` })
      }
      for (const folder of additions) {
        const target = join(destination, folder)
        await mkdir(destination, { recursive: true })
        await mkdir(target)
        published.push(target)
        const source = join(migrationsDir, folder)
        for (const entry of await readdir(source)) {
          await cp(join(source, entry), join(target, entry), { recursive: true, force: false, errorOnExist: true })
        }
      }
    }
  }
  catch (error) {
    await Promise.all(published.map(path => rm(path, { recursive: true, force: true })))
    throw error
  }
  finally {
    for (const path of stagingDirs) await rm(path, { recursive: true, force: true })
  }
  for (const { database, destination: migrationsDir } of generated) {
    if (database.dialect === "sqlite" && database.cloudflare) {
      const { recordD1MigrationNames } = await import("./internal/d1-migrations.ts")
      recordD1MigrationNames(migrationsDir)
    }
  }
  return 0
}

async function checkNewTableForeignKeys(config: ResolvedDBViteConfig, database: ResolvedDrizzleDatabaseConfig, context: ViteHubCliContext,
  { alias, bin, dir, migrationsDir }: { alias?: Record<string, string>, bin: string, dir: string, migrationsDir: string },
): Promise<boolean> {
  const { tablesCreatedBySql } = await import("./internal/migration-sql.ts")
  const newTables = tablesCreatedBySql(await readFile(join(dir, "migration.sql"), "utf8"), database.dialect)
  if (!newTables.length) return true
  const { findMissingForeignKeys } = await import("./internal/missing-foreign-keys.ts")
  const missing = findMissingForeignKeys({
    alias,
    ddl: await readMigrationDdl(bin, migrationsDir, join(dir, "snapshot.json")),
    newTables,
    configDir: dirname(config.generatedDrizzleConfigFile),
    schemaFiles: config.definitions.filter(definition => definition.name === database.name).flatMap(definition => definition.schemaSources.map(source => source.handler)),
  })
  if (!missing.length) return true
  writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_GENERATE_FOREIGN_KEY_MISSING({
    columns: missing.map(({ column, file, line, table, target }) => `${relative(config.rootDir, file)}:${line} ${table}.${column}, which looks like a link to ${target}`),
    database: database.name,
  }))
  return false
}

async function addContributedMigrations(config: ResolvedDBViteConfig | undefined, database: ResolvedDrizzleDatabaseConfig, migrationsDir: string, context: ViteHubCliContext, foldersBefore: readonly string[], destination: string): Promise<void> {
  const contributed = config?.migrationContributionsByDatabase?.[database.name] ?? []
  if (!config || !contributed.length) return
  const { describeContributedMigration, orderGeneratedMigrations, planContributedMigrations, writeExtensionMigrations, writeContributedMigrations } = await import("./internal/contributed-migrations.ts")
  const plan = planContributedMigrations(migrationsDir, contributed, database.dialect)
  const early = writeExtensionMigrations(migrationsDir, plan.pending, database.dialect, foldersBefore)
  if (early.length) orderGeneratedMigrations(migrationsDir, [...foldersBefore, ...early])
  const { pending } = early.length ? planContributedMigrations(migrationsDir, contributed, database.dialect) : plan
  const folders = writeContributedMigrations(migrationsDir, pending, database.dialect)
  for (const folder of [...early, ...folders]) {
    const migration = plan.pending.find(item => item.key === folder.slice(15))!
    context.stdout.write(`[vitehub] Database "${database.name}": added the migration ${relative(config.rootDir, join(destination, folder))} from ${describeContributedMigration(migration)}.\n`)
  }
}

function listOldLayoutFolders(config: ResolvedDBViteConfig) {
  const folders = new Map<string, { database: ResolvedDrizzleDatabaseConfig, layout: OldMigrationsLayout }>()
  for (const name of config.databaseNames) {
    const database = config.databases?.[name]
    if (!database) continue
    const dir = resolve(config.rootDir, database.migrationsDir)
    const layout = folders.has(dir) ? undefined : readOldMigrationsLayout(dir, { existsSync, readdirSync })
    if (layout) folders.set(dir, { database, layout })
  }
  return [...folders].map(([dir, folder]) => ({ ...folder, dir }))
}

async function listDeclaredTables(config: ResolvedDBViteConfig, database: ResolvedDrizzleDatabaseConfig, alias: Record<string, string> | undefined): Promise<string[]> {
  const { loadContributedDatabaseSchema, loadDefinitionSchemas } = await import("./internal/schema-tables.ts")
  const options = { alias, onFallback: () => {} }
  const schemas = await Promise.all([
    ...config.definitions.filter(definition => definition.name === database.name).map(definition => loadDefinitionSchemas(definition, options)),
    ...(config.tableContributionsByDatabase[database.name] ?? []).map(async contribution => [await loadContributedDatabaseSchema(contribution, config.generatedSchemaFilesByDatabase[database.name]!, options)]),
  ])
  return [...new Set(schemas.flat().flatMap(schema => schema.tableNames))]
}

async function checkMigrationFiles(config: ResolvedDBViteConfig, databases: ResolvedDrizzleDatabaseConfig[], context: ViteHubCliContext, alias: Record<string, string> | undefined, command: "migrate" | "reset"): Promise<boolean> {
  const { readMigrations } = await import("./internal/migration-journal.ts")
  let complete = true
  for (const database of databases) {
    const dir = resolve(config.rootDir, database.migrationsDir)
    try {
      const flat = isD1Http(database)
      const entries = readMigrations(dir, database.name, { flat })
      if (flat) {
        const { listD1Migrations } = await import("./internal/d1-migrations.ts")
        if (listD1Migrations(dir).length) continue
      }
      else if (entries.length) continue
    }
    catch (cause) {
      const problem = cause instanceof Error ? cause.message : String(cause)
      const diagnostic = isRuntimeDiagnostic(cause) ? cause : command === "reset"
        ? databaseErrorDiagnostics.DATABASE_DROP_FAILED({ cause, command, database: database.name, problem: `Its migrations cannot be read, so nothing was dropped. ${problem}` })
        : databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ cause, database: database.name, problem })
      writeDiagnostic(context, diagnostic)
      complete = false
      continue
    }
    const tables = await listDeclaredTables(config, database, alias)
    if (!tables.length) continue
    writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_MIGRATIONS_MISSING({ database: database.name, dir, tables }))
    complete = false
  }
  return complete
}

function isD1Http(database: ResolvedDrizzleDatabaseConfig): boolean {
  return database.dialect === "sqlite" && !!database.cloudflare?.http && database.cloudflare.databaseId !== undefined
}

function writeOldLayoutDiagnostics(config: ResolvedDBViteConfig, context: ViteHubCliContext, only?: string, feature?: "generate" | "migrate"): boolean {
  const folders = listOldLayoutFolders(config)
    .filter(({ database, layout }) => (!only || database.name === only) && !(feature === "migrate" && layout === "flat" && isD1Http(database)))
  for (const { database, dir, layout } of folders) {
    writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_MIGRATIONS_OLD_LAYOUT({ database: database.name, dir: relative(config.rootDir, dir) || dir, layout }))
  }
  return !folders.length
}

async function runUp(args: string[], context: ViteHubCliContext, getConfig?: ResolvedDBViteConfigProvider): Promise<number> {
  if (args.length) {
    context.stderr.write(`[vitehub] Unknown option: ${args[0]}\n`)
    writeUpUsage(context)
    return 1
  }
  const config = await loadResolvedConfig(context, getConfig)
  if (!config) return 1
  const projectRoot = config.rootDir
  const folders = listOldLayoutFolders(config)
  if (!folders.length) {
    context.stdout.write("[vitehub] Every migrations folder already uses the layout of Drizzle Kit 1.0.\n")
    return 0
  }
  const drizzleKit = resolveDrizzleKit([projectRoot, context.rootDir])
  if (!drizzleKit) {
    context.stderr.write(`[vitehub] Cannot find drizzle-kit in the dependencies of ${projectRoot}. Install it, for example with \`pnpm add -D ${formatInstallArgument(installSpecifier("drizzle-kit"))}\`.\n`)
    return 1
  }
  const major = Number.parseInt(drizzleKit.version ?? "", 10)
  if (!(major >= 1)) {
    context.stderr.write(`[vitehub] \`vitehub database up\` needs drizzle-kit 1.0, and ${projectRoot} has drizzle-kit ${drizzleKit.version ?? "of an unknown version"}. Install the version that ViteHub uses, for example with \`pnpm add -D drizzle-kit@1.0.0-rc.6\`, and run it again.\n`)
    return 1
  }
  const { bin } = drizzleKit
  const { canDrizzleKitConvert } = await import("./internal/d1-migrations.ts")
  for (const { database, dir, layout } of folders) {
    const folder = relative(projectRoot, dir) || dir
    const configFile = config.databaseNames.length > 1 ? config.generatedDrizzleConfigFilesByDatabase[database.name]! : config.generatedDrizzleConfigFile
    let complete: boolean
    try {
      complete = layout === "journal" && canDrizzleKitConvert(dir)
    }
    catch (error) {
      writeFlatConversionError(context, database.name, folder, error)
      return 1
    }
    if (!complete) {
      const result = await convertFlatMigrations(context, { bin, configFile: resolve(projectRoot, configFile), database, dir, projectRoot })
      if (result !== 0) return result
      continue
    }
    const dialect = database.dialect === "postgresql" ? "postgresql" : "sqlite"
    const result = await context.spawn(process.execPath, [bin, "up", "--dialect", dialect, "--out", dir], {
      cwd: projectRoot,
      env: context.env ?? process.env,
      stderr: "inherit",
      stdout: "inherit",
    })
    if (result.exitCode !== 0 || existsSync(join(dir, "meta", "_journal.json"))) {
      context.stderr.write(`[vitehub] drizzle-kit up could not convert ${folder} for the database "${database.name}" (exit code ${result.exitCode ?? 1}). See the drizzle-kit output above.\n`)
      return result.exitCode || 1
    }
    context.stdout.write(`[vitehub] Database "${database.name}": converted ${folder} to the layout of Drizzle Kit 1.0. Commit the new folders.\n`)
    if (dialect === "sqlite") {
      await recordConvertedUniques(context, { bin, configFile: resolve(projectRoot, configFile), database: database.name, migrationsDir: dir, projectRoot })
    }
    else {
      await markConvertedCasedUniques(context, database.name, dir)
    }
  }
  return 0
}

async function convertFlatMigrations(
  context: ViteHubCliContext,
  { bin, configFile, database, dir, projectRoot }: { bin: string, configFile: string, database: ResolvedDrizzleDatabaseConfig, dir: string, projectRoot: string },
): Promise<number> {
  const { d1MigrationNamesFile, planFlatMigrationFolders, readD1MigrationNames } = await import("./internal/d1-migrations.ts")
  const directory = relative(projectRoot, dir) || dir
  let moves: Array<{ file: string, folder: string, sql: string }>
  let snapshot: string
  let names: Record<string, string> | undefined
  try {
    if ((await listMigrationFolders(dir)).some(folder => /^\d{14}_/.test(folder) || existsSync(join(dir, folder, "migration.sql")))) {
      throw databaseErrorDiagnostics.DATABASE_MIGRATION_CONVERSION_FAILED({ problem: "The folder already contains migration folders. Move them out of the old migrations folder before converting it." })
    }
    moves = await Promise.all(planFlatMigrationFolders(dir).map(async move => ({ ...move, sql: addStatementBreakpoints(await readFile(join(dir, move.file), "utf8"), database.dialect) })))
    if (!moves.length) throw databaseErrorDiagnostics.DATABASE_MIGRATION_CONVERSION_FAILED({ problem: "There are no flat SQL files to convert." })
    if (database.cloudflare) {
      const recorded = readD1MigrationNames(dir)
      names = Object.fromEntries([...Object.entries(recorded), ...moves.map(move => [move.folder, move.file] as const)].sort(([a], [b]) => a.localeCompare(b)))
    }
    if (await readSchemaSnapshot(context, { bin, configFile, projectRoot }) === undefined) {
      throw databaseErrorDiagnostics.DATABASE_MIGRATION_CONVERSION_FAILED({ problem: "Drizzle Kit could not read the current Database Definitions. See the Drizzle Kit output above." })
    }
    snapshot = database.dialect === "postgresql"
      ? await readReplayedPostgresSnapshot(context, { bin, moves, projectRoot })
      : await readReplayedSqliteSnapshot(context, { bin, moves, projectRoot })
  }
  catch (error) {
    writeFlatConversionError(context, database.name, directory, error)
    return 1
  }
  for (const { file, folder, sql } of moves) {
    await mkdir(join(dir, folder))
    await writeFile(join(dir, folder, "migration.sql"), sql)
    await rm(join(dir, file))
  }
  await writeFile(join(dir, moves.at(-1)!.folder, "snapshot.json"), snapshot)
  await rm(join(dir, "meta"), { force: true, recursive: true })
  if (names) await writeFile(join(dir, d1MigrationNamesFile), `${JSON.stringify(names, null, 2)}\n`)
  context.stdout.write(`[vitehub] Database "${database.name}": converted ${moves.length} SQL ${moves.length === 1 ? "file" : "files"} in ${directory} to migration folders. Commit the new folders.\n`)
  return 0
}

function writeFlatConversionError(context: ViteHubCliContext, database: string, directory: string, error: unknown): void {
  const diagnostic = isRuntimeDiagnostic(error) ? error : databaseErrorDiagnostics.DATABASE_MIGRATION_CONVERSION_FAILED({
    cause: error,
    problem: error instanceof Error ? error.message : String(error),
  })
  context.stderr.write(`[vitehub] Database "${database}": ${directory} stays as it was.\n${formatRuntimeDiagnosticError(diagnostic)}\n`)
}

async function readReplayedSqliteSnapshot(
  context: ViteHubCliContext,
  { bin, moves, projectRoot }: { bin: string, moves: readonly { file: string, sql: string }[], projectRoot: string },
): Promise<string> {
  const { DatabaseSync, constants } = await import("node:sqlite")
  return await withTempDatabaseDir(projectRoot, "migration-replay-", async (dir) => {
    const dbFile = join(dir, "replay.sqlite")
    const database = new DatabaseSync(dbFile)
    try {
      database.setAuthorizer(action => action === constants.SQLITE_ATTACH ? constants.SQLITE_DENY : constants.SQLITE_OK)
      for (const { file, sql } of moves) {
        try {
          for (const statement of sql.split("--> statement-breakpoint")) database.exec(statement)
        }
        catch (error) {
          throw databaseErrorDiagnostics.DATABASE_MIGRATION_CONVERSION_FAILED({ cause: error, problem: `Could not replay ${file}: ${error instanceof Error ? error.message : String(error)}` })
        }
      }
    }
    finally {
      database.close()
    }
    const out = join(dir, "out")
    const result = await context.spawn(process.execPath, [bin, "pull", "--dialect", "sqlite", "--url", dbFile, "--out", out, "--init"], {
      cwd: projectRoot,
      env: withDrizzleKitErrorExit(context.env ?? process.env),
      stderr: "inherit",
      stdout: "pipe",
    })
    const generated = (await listMigrationFolders(out))[0]
    if (result.exitCode !== 0 || !generated) throw databaseErrorDiagnostics.DATABASE_MIGRATION_CONVERSION_FAILED({ problem: "Drizzle Kit could not write a snapshot of the replayed SQL." })
    return await readFile(join(out, generated, "snapshot.json"), "utf8")
  })
}

async function readReplayedPostgresSnapshot(
  context: ViteHubCliContext,
  { bin, moves, projectRoot }: { bin: string, moves: readonly { file: string, sql: string }[], projectRoot: string },
): Promise<string> {
  let PGlite: typeof import("@electric-sql/pglite").PGlite
  try {
    PGlite = (createRequire(join(projectRoot, "package.json"))("@electric-sql/pglite") as typeof import("@electric-sql/pglite")).PGlite
  }
  catch (error) {
    throw databaseErrorDiagnostics.DATABASE_MIGRATION_CONVERSION_FAILED({ cause: error, problem: "ViteHub replays Postgres SQL on PGlite to write the snapshot, but the project cannot load `@electric-sql/pglite`. Install it, for example with `pnpm add -D @electric-sql/pglite`." })
  }
  return await withTempDatabaseDir(projectRoot, "migration-replay-", async (dir) => {
    const history = moves.map(({ file, sql }) => ({ file, parts: migrationParts(sql, "postgresql"), noTransaction: isNoTransactionMigration(sql) }))
    const replay = async (database: InstanceType<typeof PGlite>, prefixLength = 0) => {
      let file = ""
      const apply = async (entry: typeof history[number], exec: (sql: string) => Promise<unknown>) => {
        file = entry.file
        for (const part of entry.parts) await exec(part)
      }
      try {
        for (let index = 0; index < history.length;) {
          const entry = history[index]!
          if (entry.noTransaction) {
            await apply(entry, part => database.exec(part))
            index++
            continue
          }
          await database.transaction(async (tx) => {
            do {
              await apply(history[index]!, part => tx.exec(part))
              index++
            } while (index < history.length && index !== prefixLength && !history[index]!.noTransaction)
          })
        }
      }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const enumHelp = (error as { code?: string })?.code === "55P04"
          ? " Commit the enum addition before using the new value: convert and apply the prefix through the enum addition first, then add the dependent migrations."
          : ""
        throw databaseErrorDiagnostics.DATABASE_MIGRATION_CONVERSION_FAILED({ cause: error, problem: `Could not replay ${file}: ${message}.${enumHelp}` })
      }
    }
    const dataDir = join(dir, "pglite")
    const database = new PGlite(dataDir)
    try {
      await replay(database)
    }
    finally {
      await database.close()
    }
    for (const [index, entry] of history.entries()) {
      if (index === 0 || entry.noTransaction || history[index - 1]!.noTransaction) continue
      const addsEnumValue = entry.parts.some(part => splitSqlStatements(part, "postgresql")
        .some(statement => /^ALTER\s+TYPE\s+[\s\S]+?\s+ADD\s+VALUE\b/i.test(statement)))
      if (!addsEnumValue) continue
      const upgrade = new PGlite()
      try {
        await replay(upgrade, index)
      }
      finally {
        await upgrade.close()
      }
    }
    const out = join(dir, "out")
    const result = await context.spawn(process.execPath, [bin, "pull", "--dialect", "postgresql", "--driver", "pglite", "--url", dataDir, "--out", out], {
      cwd: projectRoot,
      env: withDrizzleKitErrorExit(context.env ?? process.env),
      stderr: "inherit",
      stdout: "pipe",
    })
    const generated = (await listMigrationFolders(out))[0]
    if (result.exitCode !== 0 || !generated) throw databaseErrorDiagnostics.DATABASE_MIGRATION_CONVERSION_FAILED({ problem: "Drizzle Kit could not write a snapshot of the replayed SQL." })
    const { markGeneratedPostgresNames } = await import("./internal/snapshot-uniques.ts")
    const snapshot: unknown = JSON.parse(await readFile(join(out, generated, "snapshot.json"), "utf8"))
    markGeneratedPostgresNames(snapshot)
    return JSON.stringify(snapshot, null, 2)
  })
}

async function listMigrationFolders(migrationsDir: string): Promise<string[]> {
  return (await readdir(migrationsDir, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => entry.name)
}

async function hasLinearSnapshotHistory(dir: string): Promise<boolean> {
  const ids = new Set<string>()
  let parent = "00000000-0000-0000-0000-000000000000"
  ids.add(parent)
  for (const folder of (await listMigrationFolders(dir)).sort((a, b) => a.localeCompare(b))) {
    const file = join(dir, folder, "snapshot.json")
    if (!existsSync(file)) continue
    const snapshot: unknown = JSON.parse(await readFile(file, "utf8"))
    if (!isRecord(snapshot) || typeof snapshot.id !== "string" || ids.has(snapshot.id)
      || !Array.isArray(snapshot.prevIds) || snapshot.prevIds.length !== 1 || snapshot.prevIds[0] !== parent) return false
    ids.add(snapshot.id)
    parent = snapshot.id
  }
  return true
}

async function checkPostgresMigrationHistory(database: ResolvedDrizzleDatabaseConfig, projectRoot: string, context: ViteHubCliContext): Promise<boolean> {
  function fail(problem: string) {
    writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ database: database.name, problem }))
    return false
  }

  try {
    const dir = resolve(projectRoot, database.migrationsDir)
    if (await hasLinearSnapshotHistory(dir)) return true
    const bin = resolveDrizzleKitBin([projectRoot, context.rootDir])
    if (!bin) return fail("The migration snapshots do not form a single chain. Install a supported drizzle-kit to check the history before migrating.")
    const result = await context.spawn(process.execPath, [bin, "check", "--dialect", "postgresql", "--out", toConfigPath(projectRoot, dir)], {
      cwd: projectRoot,
      env: withDrizzleKitErrorExit(context.env ?? process.env),
      stderr: "inherit",
      stdout: "inherit",
    })
    if (result.exitCode === 0) return true
    return fail(`drizzle-kit check failed (exit code ${result.exitCode ?? 1}). See the drizzle-kit output above.`)
  }
  catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}

async function readSchemaSnapshot(
  context: ViteHubCliContext,
  { bin, configFile, projectRoot }: { bin: string, configFile: string, projectRoot: string },
): Promise<Record<string, unknown> | null | undefined> {
  return await withTempDatabaseDir(projectRoot, "schema-snapshot-", async (dir) => {
    const config = join(dir, "drizzle.config.ts")
    await writeFile(config, `import config from ${JSON.stringify(configFile)}\n\nexport default { ...config, out: ${JSON.stringify(join(dir, "out"))} }\n`)
    const result = await context.spawn(process.execPath, [bin, "generate", "--config", config], {
      cwd: projectRoot,
      env: withDrizzleKitErrorExit(context.env ?? process.env),
      stderr: "inherit",
      stdout: "pipe",
    })
    const generated = (await listMigrationFolders(join(dir, "out")))[0]
    if (result.exitCode !== 0) return undefined
    if (!generated) return null
    return parseSnapshotRecord(await readFile(join(dir, "out", generated, "snapshot.json"), "utf8"))
  })
}

async function writeSchemaSnapshot(
  context: ViteHubCliContext,
  { bin, configFile, folder, migrationsDir, projectRoot }: { bin: string, configFile: string, folder: string | undefined, migrationsDir: string, projectRoot: string },
): Promise<number> {
  const target = join(migrationsDir, folder ?? "", "snapshot.json")
  const current = folder ? await readSchemaSnapshot(context, { bin, configFile, projectRoot }) : undefined
  if (current === undefined || !folder) {
    context.stderr.write(`[vitehub] drizzle-kit could not write the snapshot of the current Database Definitions for ${relative(projectRoot, target)}. See the drizzle-kit output above.\n`)
    return 1
  }
  try {
    const copied = await readGenerationSnapshot(target)
    const ddl = current ? snapshotDdl(current) : []
    if (copied.type === "diff" && copied.dialect === "postgres") {
      const previous = await reconstructPostgresSnapshot(bin, migrationsDir, copied.id)
      await writeFile(target, JSON.stringify({ ...copied, deltas: postgresSnapshotDeltas(previous.ddl, ddl) }, null, 2))
    }
    else {
      await writeFile(target, JSON.stringify({ ...copied, ...current, id: copied.id, prevIds: copied.prevIds, ddl }, null, 2))
    }
    return 0
  }
  catch (error) {
    context.stderr.write(`[vitehub] Cannot refresh ${relative(projectRoot, target)}.\n${formatSnapshotFailure(error)}\n`)
    return 1
  }
}

const originSnapshotId = "00000000-0000-0000-0000-000000000000"

type GenerationSnapshot = Record<string, unknown> & { id: string, prevIds: string[] }

function formatSnapshotFailure(error: unknown): string {
  const diagnostic = isRuntimeDiagnostic(error) ? error : databaseErrorDiagnostics.DATABASE_GENERATE_SNAPSHOT_FAILED({
    cause: error,
    problem: error instanceof Error ? error.message : String(error),
  })
  return formatRuntimeDiagnosticError(diagnostic)
}

async function readGenerationSnapshot(file: string): Promise<GenerationSnapshot> {
  const snapshot: unknown = JSON.parse(await readFile(file, "utf8"))
  if (!isRecord(snapshot) || typeof snapshot.id !== "string" || !Array.isArray(snapshot.prevIds) || !snapshot.prevIds.every(id => typeof id === "string")) {
    throw databaseErrorDiagnostics.DATABASE_GENERATE_SNAPSHOT_FAILED({ problem: `Unsupported migration snapshot: ${file}` })
  }
  return { ...snapshot, id: snapshot.id, prevIds: snapshot.prevIds }
}

function snapshotDdl(snapshot: Record<string, unknown>): SnapshotEntity[] {
  if (!Array.isArray(snapshot.ddl)) throw databaseErrorDiagnostics.DATABASE_GENERATE_SNAPSHOT_FAILED({ problem: "Drizzle Kit did not return a full schema snapshot." })
  return snapshot.ddl as SnapshotEntity[]
}

async function reconstructPostgresSnapshot(bin: string, out: string, id: string) {
  const importer = createRequire(realpathSync(bin))
  const { reconstruct } = await import(pathToFileURL(importer.resolve("drizzle-kit/api-postgres")).href) as typeof import("drizzle-kit/api-postgres")
  const files = await Promise.all((await listMigrationFolders(out)).flatMap(folder => {
    const file = join(out, folder, "snapshot.json")
    return existsSync(file) ? [readGenerationSnapshot(file).then(snapshot => [folder, snapshot] as const)] : []
  }))
  return reconstruct(Object.fromEntries(files), id)
}

async function readMigrationDdl(bin: string, migrationsDir: string, file: string): Promise<readonly SnapshotEntity[]> {
  const snapshot = await readGenerationSnapshot(file)
  return snapshot.type === "diff" ? (await reconstructPostgresSnapshot(bin, migrationsDir, snapshot.id)).ddl : snapshotDdl(snapshot)
}

async function checkPostgresContributedTableBaseline(context: ViteHubCliContext, bin: string, database: string, migrationsDir: string, tables: string[]): Promise<boolean> {
  const declared = new Set(tables)
  const found = new Set<string>()
  let latestSnapshot: string | undefined
  try {
    for (const folder of (await listMigrationFolders(migrationsDir)).sort()) {
      const snapshot = join(migrationsDir, folder, "snapshot.json")
      if (existsSync(snapshot)) {
        latestSnapshot = snapshot
        continue
      }
      const file = join(migrationsDir, folder, "migration.sql")
      if (!existsSync(file)) continue
      for (const table of publicPostgresTablesCreatedBySql(await readFile(file, "utf8"))) {
        if (declared.has(table)) found.add(table)
      }
    }
    if (found.size && latestSnapshot) {
      for (const entity of await readMigrationDdl(bin, migrationsDir, latestSnapshot)) {
        if (entity.entityType === "tables" && entity.name && (!entity.schema || entity.schema === "public")) found.delete(entity.name)
      }
    }
    if (!found.size) return true
    context.stderr.write(`[vitehub] Database "${database}": SQL-only migrations create contributed tables not recorded in the schema snapshot: ${[...found].sort().join(", ")}. No migration was generated. Run \`vitehub database generate --custom --schema-snapshot --name baseline\`, then edit the baseline SQL so the full migration history matches the snapshot without recreating existing tables. Keep the existing migrations unchanged.\n`)
  }
  catch (error) {
    context.stderr.write(`${formatSnapshotFailure(error)}\n`)
  }
  return false
}

function generationConfig(configFile: string, out: string): string {
  return `import config from ${JSON.stringify(configFile)}\n\nexport default { ...config, out: ${JSON.stringify(out)} }\n`
}

async function generateWithKeptTables(
  args: string[],
  context: ViteHubCliContext,
  { bin, configFile, database, displayConfig, migrationsDir, projectRoot }: { bin: string, configFile: string, database: string, displayConfig: string, migrationsDir: string, projectRoot: string },
): Promise<number | undefined> {
  const folders = (await listMigrationFolders(migrationsDir)).filter(folder => existsSync(join(migrationsDir, folder, "snapshot.json"))).sort()
  const latest = folders.at(-1)
  if (!latest) return
  let dir: string | undefined
  try {
    const history = await Promise.all(folders.map(folder => readGenerationSnapshot(join(migrationsDir, folder, "snapshot.json"))))
    if (!history.some(snapshot => JSON.stringify(snapshot).includes("vitehub_"))) return
    await mkdir(resolve(projectRoot, ".vitehub/database"), { recursive: true })
    dir = await mkdtemp(resolve(projectRoot, ".vitehub/database/kept-tables-"))
    const historyDir = join(dir, "history")
    const diffDir = join(dir, "diff")
    const config = join(dir, "drizzle.config.ts")
    await cp(migrationsDir, historyDir, { recursive: true })
    await writeFile(config, generationConfig(resolve(projectRoot, configFile), historyDir))
    const result = await context.spawn(process.execPath, [bin, "generate", "--config", config, "--custom", "--name", "vitehub_predecessor"], {
      cwd: projectRoot,
      env: withDrizzleKitErrorExit(context.env ?? process.env),
      stderr: "inherit",
      stdout: "pipe",
    })
    const probe = (await listMigrationFolders(historyDir)).find(folder => folder.endsWith("_vitehub_predecessor") && !folders.includes(folder))
    if (result.exitCode !== 0 || !probe) throw databaseErrorDiagnostics.DATABASE_GENERATE_SNAPSHOT_FAILED({ problem: "Drizzle Kit could not read the effective migration history." })
    const parent = await readGenerationSnapshot(join(historyDir, probe, "snapshot.json"))
    const postgres = parent.dialect === "postgres" && parent.type === "diff"
    if (!postgres && parent.dialect !== "sqlite") throw databaseErrorDiagnostics.DATABASE_GENERATE_SNAPSHOT_FAILED({ problem: "Unsupported migration history format." })
    const previous = postgres ? (await reconstructPostgresSnapshot(bin, historyDir, parent.id)).ddl : snapshotDdl(parent)
    const current = await readSchemaSnapshot(context, { bin, configFile: resolve(projectRoot, configFile), projectRoot })
    if (current === undefined) throw databaseErrorDiagnostics.DATABASE_GENERATE_SNAPSHOT_FAILED({ problem: "Drizzle Kit could not read the current Database Definitions." })
    const kept = selectKeptTables(previous, current ? snapshotDdl(current) : [])
    if (!kept.length) return
    const protectedRows = new Set(kept)
    const ddl = previous.filter(entity => !protectedRows.has(entity))
    const root = { id: parent.id, prevIds: [originSnapshotId], version: parent.version, dialect: parent.dialect, ddl }
    const baseline = postgres ? { ...root, type: "base", footprints: [] } : { ...root, renames: [] }
    await mkdir(join(diffDir, latest), { recursive: true })
    await writeFile(join(diffDir, latest, "snapshot.json"), JSON.stringify(baseline, null, 2))
    await writeFile(config, generationConfig(resolve(projectRoot, configFile), diffDir))
    const exit = await runDrizzleKitWithConfig("generate", args, context, { bin, configFile: config, database, displayConfig, projectRoot })
    if (exit !== 0) return exit
    for (const folder of (await listMigrationFolders(diffDir)).filter(folder => folder !== latest)) {
      const file = join(diffDir, folder, "snapshot.json")
      const generated = await readGenerationSnapshot(file)
      if (generated.prevIds.length !== 1 || generated.prevIds[0] !== parent.id || (postgres && generated.type !== "diff")) {
        throw databaseErrorDiagnostics.DATABASE_GENERATE_SNAPSHOT_FAILED({ problem: "Drizzle Kit did not generate against the protected predecessor." })
      }
      const snapshot = { ...generated, prevIds: parent.prevIds, ...(!postgres && { ddl: [...snapshotDdl(generated), ...kept] }) }
      await writeFile(file, JSON.stringify(snapshot, null, 2))
      await cp(join(diffDir, folder), join(migrationsDir, folder), { recursive: true, force: false, errorOnExist: true })
    }
    const names = kept.flatMap(entity => entity.entityType === "tables" && entity.name ? [`"${entity.name}"`] : [])
    context.stdout.write(`[vitehub] Database "${database}": kept ${names.join(", ")} out of the schema diff because the Database Definitions do not declare ${names.length === 1 ? "it" : "them"}.\n`)
    return 0
  }
  catch (error) {
    context.stderr.write(`[vitehub] Database "${database}": cannot protect ViteHub tables.\n${formatSnapshotFailure(error)}\n`)
    return 1
  }
  finally {
    if (dir) await rm(dir, { force: true, recursive: true })
  }
}

async function markConvertedCasedUniques(context: ViteHubCliContext, database: string, migrationsDir: string): Promise<void> {
  const { markKit0CasedUniqueNames } = await import("./internal/snapshot-uniques.ts")
  const names = new Set<string>()
  for (const folder of await listMigrationFolders(migrationsDir)) {
    const file = join(migrationsDir, folder, "snapshot.json")
    if (!existsSync(file)) continue
    const snapshot: unknown = JSON.parse(await readFile(file, "utf8"))
    const marked = markKit0CasedUniqueNames(snapshot)
    if (!marked.length) continue
    for (const name of marked) names.add(name)
    await writeFile(file, JSON.stringify(snapshot, null, 2))
  }
  if (names.size) context.stdout.write(`[vitehub] Database "${database}": the snapshots mark ${names.size} unique constraint ${names.size === 1 ? "name" : "names"} of Drizzle Kit 0.x as generated, so \`generate\` does not rename ${names.size === 1 ? "it" : "them"}: ${[...names].join(", ")}. The database keeps the names.\n`)
}

async function hasUnrecordedUniques(migrationsDir: string): Promise<boolean> {
  const file = (await listMigrationFolders(migrationsDir)).sort().reverse().map(folder => join(migrationsDir, folder, "snapshot.json")).find(existsSync)
  if (!file) return false
  const snapshot = parsePartialSqliteSnapshot(await readFile(file, "utf8"))
  if (!Array.isArray(snapshot.ddl)) return false
  const { hasKit0UniqueIndexes } = await import("./internal/snapshot-uniques.ts")
  return hasKit0UniqueIndexes({ ddl: snapshot.ddl })
}

async function recordConvertedUniques(
  context: ViteHubCliContext,
  { bin, configFile, database, migrationsDir, projectRoot }: { bin: string, configFile: string, database: string, migrationsDir: string, projectRoot: string },
): Promise<void> {
  const schema = tryParseSqliteSnapshot(await readSchemaSnapshot(context, { bin, configFile, projectRoot }))
  if (!schema) {
    context.stderr.write(`[vitehub] Database "${database}": drizzle-kit could not read the current Database Definitions, so the converted snapshots keep each \`.unique()\` column of Drizzle Kit 0.x as a unique index. If the next \`vitehub database generate\` rebuilds tables only to add UNIQUE constraints, declare these columns with \`uniqueIndex()\` and the index names of the old migrations.\n`)
    return
  }
  const { recordUniqueIndexesAsConstraints } = await import("./internal/snapshot-uniques.ts")
  let replaced = 0
  for (const folder of await listMigrationFolders(migrationsDir)) {
    const file = join(migrationsDir, folder, "snapshot.json")
    if (!existsSync(file)) continue
    const snapshot = parseSqliteSnapshot(await readFile(file, "utf8"))
    const count = recordUniqueIndexesAsConstraints(snapshot, schema)
    if (!count) continue
    replaced = Math.max(replaced, count)
    await writeFile(file, JSON.stringify(snapshot, null, 2))
  }
  if (replaced) context.stdout.write(`[vitehub] Database "${database}": the snapshots record ${replaced} unique ${replaced === 1 ? "index" : "indexes"} of \`.unique()\` columns as UNIQUE constraints, as Drizzle Kit 1.0 declares them. The database keeps its indexes.\n`)
}

function writeMigrationPlan(plan: MigrationPlan, context: ViteHubCliContext) {
  const count = plan.pending.length
  const lines = [`[vitehub] Database "${plan.database}" (${plan.target}): ${count ? `${count} pending ${count === 1 ? "migration" : "migrations"}.` : "no pending migrations."}`]
  for (const from of new Set(plan.adopted.map(migration => migration.from))) {
    const names = plan.adopted.filter(migration => migration.from === from).map(migration => migration.name)
    lines.push(`  Applied before, as ${from} lists: ${names.join(", ")}`)
  }
  for (const from of new Set(plan.unmatched?.map(migration => migration.from))) {
    const names = plan.unmatched!.filter(migration => migration.from === from).map(migration => migration.name)
    lines.push(`  Not in the migrations folder, as ${from} lists: ${names.join(", ")}`)
  }
  for (const migration of plan.pending) {
    lines.push("", `  ${migration.name}${migration.noTransaction ? " (outside a transaction, one statement at a time)" : ""}`)
    for (const statement of migration.statements) lines.push(...statement.split("\n").map(line => `    ${line}`))
    for (const loss of migration.dataLoss) lines.push(`    ! Data loss: ${loss.reason}.`)
  }
  context.stdout.write(`${lines.join("\n")}\n`)
}

async function migrateSplitSqliteDatabase(
  database: ResolvedDrizzleDatabaseConfig,
  args: string[],
  context: ViteHubCliContext,
  { bin, configFile, projectRoot }: { bin: string, configFile: string, projectRoot: string },
): Promise<number | undefined> {
  const { migrateSplitSqlite } = await import("./internal/migration-plan.ts")
  const env = context.env ?? process.env
  try {
    return await migrateSplitSqlite(
      { ...database, migrationsDir: resolve(projectRoot, database.migrationsDir) },
      { env, projectRoot },
      async () => {
        const result = await context.spawn(process.execPath, [bin, "check", "--config", configFile, ...forwardDrizzleArgs(args)], {
          cwd: projectRoot,
          env: withDrizzleKitErrorExit(env),
          stderr: "inherit",
          stdout: "inherit",
        })
        if (result.exitCode === 0) return true
        context.stderr.write(`[vitehub] drizzle-kit check failed for ${configFile} (exit code ${result.exitCode ?? 1}). See the drizzle-kit output above.\n`)
        return false
      },
      name => context.stdout.write(`[vitehub] Database "${database.name}": applied ${name}.\n`),
    )
  }
  catch (error) {
    writeDiagnostic(context, error)
    return 1
  }
}

async function checkPendingMigrations(
  database: ResolvedDrizzleDatabaseConfig | undefined,
  projectRoot: string,
  context: ViteHubCliContext,
  { allowDataLoss, dryRun }: { allowDataLoss: boolean, dryRun: boolean },
  preparedPlan?: MigrationPlanResult,
): Promise<{ exitCode: number, plan?: MigrationPlan }> {
  const { readMigrationPlan } = await import("./internal/migration-plan.ts")
  const [error, plan] = preparedPlan ?? (database
    ? await readMigrationPlan({ ...database, migrationsDir: resolve(projectRoot, database.migrationsDir) }, { env: context.env ?? process.env, projectRoot })
    : [databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED({ database: "default", problem: "ViteHub has no resolved Database config. Run the command in a project that uses `hubDatabase()`." }), undefined])
  if (error) {
    writeDiagnostic(context, error)
    if (!dryRun && databaseErrorDiagnostics.DATABASE_MIGRATION_CHECK_FAILED.is(error)) context.stderr.write("[vitehub] To apply the migrations without the check, run `vitehub database migrate --allow-data-loss`.\n")
    return { exitCode: 1 }
  }
  if (dryRun) writeMigrationPlan(plan, context)
  const losses = plan.pending.flatMap(migration => migration.dataLoss.map(loss => `${migration.name}: ${loss.reason}: ${loss.statement}`))
  if (losses.length && !allowDataLoss) {
    writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_MIGRATION_DATA_LOSS({ database: plan.database, statements: losses }))
    return { exitCode: 1, plan }
  }
  return { exitCode: 0, plan }
}

async function migrateD1Database(database: ResolvedDrizzleDatabaseConfig, projectRoot: string, context: ViteHubCliContext): Promise<number> {
  const { migrateD1Http } = await import("./internal/migration-plan.ts")
  const problem = await migrateD1Http(
    { ...database, migrationsDir: resolve(projectRoot, database.migrationsDir) },
    { env: context.env ?? process.env, projectRoot },
    name => context.stdout.write(`[vitehub] Database "${database.name}": applied ${name}.\n`),
    migration => writeAdopted(database.name, migration, context),
  )
  if (problem) {
    context.stderr.write(isRuntimeDiagnostic(problem)
      ? `${formatRuntimeDiagnosticError(problem)}\n`
      : `[vitehub] D1 migration failed for the database "${database.name}". ${problem instanceof Error ? problem.message : String(problem)}\n`)
    return 1
  }
  context.stdout.write(`[vitehub] Database "${database.name}": D1 migrations are up to date.\n`)
  return 0
}

function writeAdopted(database: string, migration: AdoptedMigration, context: ViteHubCliContext) {
  context.stdout.write(`[vitehub] Database "${database}": recorded ${migration.name} as applied, as ${migration.from} lists it.\n`)
}

async function adoptSqliteMigrations(database: ResolvedDrizzleDatabaseConfig, projectRoot: string, context: ViteHubCliContext): Promise<number> {
  const { adoptSqliteMigrations: adopt } = await import("./internal/migration-plan.ts")
  const error = await adopt(
    { ...database, migrationsDir: resolve(projectRoot, database.migrationsDir) },
    { env: context.env ?? process.env, projectRoot },
    migration => writeAdopted(database.name, migration, context),
  )
  if (error) {
    writeDiagnostic(context, error)
    return 1
  }
  return 0
}

async function migratePostgresDatabases(databases: ResolvedDrizzleDatabaseConfig[], projectRoot: string, context: ViteHubCliContext, allowDataLoss: boolean): Promise<number> {
  const { migratePostgresDatabases: migrate } = await import("./internal/migration-plan.ts")
  const error = await migrate(
    databases.map(database => ({ ...database, migrationsDir: resolve(projectRoot, database.migrationsDir) })),
    { allowDataLoss, env: context.env ?? process.env, projectRoot },
    message => context.stdout.write(`${message}\n`),
  )
  if (error) {
    writeDiagnostic(context, error)
    return 1
  }
  for (const database of databases) context.stdout.write(`[vitehub] Database "${database.name}": migrations are up to date.\n`)
  return 0
}

async function ensureLocalDatabaseDirectory(database: ResolvedDrizzleDatabaseConfig, projectRoot: string, context: ViteHubCliContext) {
  const env = context.env ?? process.env
  if (database.dialect === "postgresql") return
  if (database.cloudflare?.http && database.cloudflare.databaseId) return
  const url = resolveConfigValue(database.connection?.url, env)
  if (!url || url === ":memory:" || /^(?:libsql:|https?:|wss?:)/i.test(url)) return
  const path = resolveLocalSqlitePath(url)
  if (!path || path === ":memory:") return
  await mkdir(dirname(resolve(projectRoot, path)), { recursive: true })
}

const drizzleKitFailOnLoggedError = [
  "const logError = console.error",
  "console.error = function (...args) {",
  "  if (args.some(arg => arg instanceof Error)) process.exitCode = 1",
  "  return logError.apply(this, args)",
  "}",
].join("\n")

function withDrizzleKitErrorExit(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const preload = `--import=data:text/javascript,${encodeURIComponent(drizzleKitFailOnLoggedError)}`
  return { ...env, NODE_OPTIONS: [env.NODE_OPTIONS, preload].filter(Boolean).join(" ") }
}

function generateCanAsk(env: NodeJS.ProcessEnv): boolean {
  if (env.CI && env.CI !== "0" && env.CI !== "false") return false
  return !!process.stdin.isTTY
}

function generateRetry(args: string[]): { command: string, hints: unknown[], hintsFile?: string } {
  const command = ["vitehub database generate"]
  let hints: unknown[] = []
  let hintsFile: string | undefined
  for (let index = 0; index < args.length; index++) {
    const [, option, inline] = /^(--hints(?:-file)?)(?:=(.*))?$/s.exec(args[index]!) ?? []
    if (!option) {
      command.push(shellArgument(args[index]!))
      continue
    }
    const value = inline ?? args[++index] ?? ""
    if (option === "--hints-file") hintsFile = value
    else hints = parseHintsJson(value)
  }
  return { command: command.join(" "), hints, ...(hintsFile ? { hintsFile } : {}) }
}

const drizzleKitMissingHintsExitCode = 2

async function readAmbiguousChanges(
  args: string[],
  context: ViteHubCliContext,
  { bin, configFile, projectRoot }: { bin: string, configFile: string, projectRoot: string },
): Promise<Array<{ entity: string[], kind: string }>> {
  const result = await context.spawn(process.execPath, [bin, "generate", "--config", configFile, ...forwardDrizzleArgs(args), "--explain", "--output", "json"], {
    cwd: projectRoot,
    env: context.env ?? process.env,
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
  })
  const line = result.stdout?.split("\n").findLast(line => line.startsWith("{"))
  if (!line) return []
  const output = parseDrizzleExplainOutput(line)
  return (output.unresolved ?? []).flatMap(item => item.type === "rename_or_create" && item.kind && item.entity ? [{ entity: item.entity, kind: item.kind }] : [])
}

async function runDrizzleKitWithConfig(
  feature: "generate" | "migrate",
  args: string[],
  context: ViteHubCliContext,
  { bin, configFile, database, displayConfig, projectRoot }: { bin: string, configFile: string, database: string, displayConfig: string, projectRoot: string },
): Promise<number> {
  const drizzleArgs = [
    bin,
    feature,
    "--config",
    configFile,
    ...forwardDrizzleArgs(args),
  ]
  const env = context.env ?? process.env
  const result = await context.spawn(process.execPath, drizzleArgs, {
    cwd: projectRoot,
    env: feature === "generate" ? withDrizzleKitErrorExit(env) : env,
    stderr: "inherit",
    ...(feature === "generate" && !generateCanAsk(env) ? { stdin: "ignore" as const } : {}),
    stdout: "inherit",
  })
  const exitCode = result.exitCode ?? 1
  if (feature === "generate" && exitCode === drizzleKitMissingHintsExitCode) {
    const changes = await readAmbiguousChanges(args, context, { bin, configFile, projectRoot })
    writeDiagnostic(context, databaseErrorDiagnostics.DATABASE_GENERATE_AMBIGUOUS_CHANGE({ changes, database, ...generateRetry(args) }))
    return exitCode
  }
  if (exitCode !== 0) {
    context.stderr.write(`[vitehub] drizzle-kit ${feature} failed for ${displayConfig} (exit code ${exitCode}). See the drizzle-kit output above.\n`)
  }
  return exitCode
}

export function createDbCliContributor(
  options?: false | Exclude<DatabaseOptions, false>["cli"],
  getConfig?: ResolvedDBViteConfigProvider,
  getAlias?: () => Record<string, string> | undefined,
  io: DbCliIo = {},
): ViteHubCliContributor | undefined {
  if (options === false) return

  const features: ViteHubCliContributor["namespaces"][number]["features"] = []
  const addFeature = (
    enabled: boolean,
    name: string,
    description: string,
    usage: string,
    writeUsage: (context: ViteHubCliContext) => void,
    run: (args: string[], context: ViteHubCliContext) => Promise<number>,
  ) => {
    if (!enabled) return
    features.push({
      description,
      name,
      run: async (args, context) => {
        if (args.includes("-h") || args.includes("--help")) {
          writeUsage(context)
          return 0
        }
        return await run(args, context)
      },
      usage,
    })
  }
  addFeature(options?.generate !== false, "generate", "Generate database migrations from Database Definitions.", generateUsage, writeGenerateUsage, (args, context) => runDrizzleKit("generate", args, context, getConfig, undefined, getAlias))
  addFeature(options?.migrate !== false, "migrate", "Apply database migrations. Refuses migrations that lose data.", "vitehub database migrate [--local | --remote] [--dry-run] [--allow-data-loss]", writeMigrateUsage, (args, context) => runDrizzleKit("migrate", args, context, getConfig, undefined, getAlias))
  addFeature(options?.up !== false, "up", "Convert migrations folders of Drizzle Kit 0.x to the Drizzle Kit 1.0 layout.", upUsage, writeUpUsage, (args, context) => runUp(args, context, getConfig))
  addFeature(options?.export !== false, "export", "Export databases to SQL dump files.", exportUsage, writeExportUsage, (args, context) => runExport(args, context, getConfig))
  addFeature(options?.sql !== false, "sql", "Run SQL on a database and print the rows.", sqlUsage, writeSqlUsage, (args, context) => runSql(args, context, getConfig, io))
  addFeature(options?.drop !== false, "drop", "Drop every table of a database, and its migrations table.", dropUsage, writeDropUsage, (args, context) => runDrop(args, context, getConfig, io))
  addFeature(options?.reset !== false, "reset", "Drop every table of a database, then apply its migrations again.", resetUsage, writeResetUsage, (args, context) => runReset(args, context, getConfig, io, getAlias))

  return {
    namespaces: [{
      description: "Database development workflows.",
      features,
      name: "database",
    }],
    ...(options?.seed === false
      ? {}
      : { seeds: [{ files: "server/databases/<name>/seed.ts", name: "database", run: async (seedOptions, context) => await runSeed(seedOptions, context, getConfig, getAlias) }] }),
  } satisfies SharedViteHubCliContributor
}
