import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearActiveCloudflareEnv, runWithActiveCloudflareEnv, setActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { defineRelations } from "drizzle-orm"
import { pgTable, serial, text } from "drizzle-orm/pg-core"

import { defineDatabase } from "../src/definition.ts"
import { resolveDBViteConfig } from "../src/config.ts"
import { inspectDatabaseDefinitions } from "../src/inspect.ts"
import { mergeCloudflareHyperdriveBindings, resolveCloudflareD1Bindings, resolveCloudflareHyperdriveBindings } from "../src/internal/cloudflare.ts"
import { writeGeneratedDatabaseArtifacts } from "../src/internal/generated.ts"
import { supportsHostedDatabaseRuntime, writeHostedDatabaseRuntimeModules } from "../src/internal/vite-build.ts"
import { hubDatabase } from "../src/vite.ts"
import { createAgentDatabase } from "../src/runtime/agent.ts"

const driver = vi.hoisted(() => ({
  clients: [] as Array<{ args: unknown[], end: ReturnType<typeof vi.fn>, options: Record<string, unknown>, url: string | undefined }>,
}))

// postgres.js accepts `postgres(url, options)` or `postgres(options)`.
vi.mock("postgres", () => ({
  default: (...args: unknown[]) => {
    const url = typeof args[0] === "string" ? args[0] : undefined
    const options = (url ? args[1] : args[0]) as Record<string, unknown>
    const client = { args, end: vi.fn(async () => {}), options, url }
    driver.clients.push(client)
    return client
  },
}))

vi.mock("drizzle-orm/postgres-js", () => ({
  drizzle: (config: { client: unknown }) => ({
    $client: config.client,
    select() {
      return this.$client
    },
  }),
}))

const notes = pgTable("notes", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
})

const tempDirs: string[] = []

async function createTempProject() {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-db-postgres-"))
  tempDirs.push(rootDir)
  return rootDir
}

// Inside the repository, so a Definition can import `@vite-hub/database` and Drizzle when it loads.
async function createLoadableProject() {
  await mkdir(join(import.meta.dirname, "../../../.vitest-tmp"), { recursive: true })
  const rootDir = await mkdtemp(join(import.meta.dirname, "../../../.vitest-tmp/postgres-"))
  tempDirs.push(rootDir)
  return rootDir
}

async function writePostgresDefinition(rootDir: string, path: string, lines: string[]) {
  const file = join(rootDir, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, [
    "import { defineDatabase } from '@vite-hub/database'",
    "import { pgTable, text } from 'drizzle-orm/pg-core'",
    "const notes = pgTable('notes', { title: text('title') })",
    "export default defineDatabase({",
    ...lines,
    "  schema: { notes },",
    "})",
    "",
  ].join("\n"))
  return file
}

// The mocked Drizzle database exposes its mocked postgres.js client as `$client`.
function clientOf(db: object) {
  return Reflect.get(db, "$client")
}

async function loadPostgresRuntime() {
  return await import("../src/runtime/postgres.ts")
}

beforeEach(() => {
  driver.clients.length = 0
  clearActiveCloudflareEnv()
})

afterEach(async () => {
  clearActiveCloudflareEnv()
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

describe("Postgres Database Definitions", () => {
  it("returns a plain Postgres Definition", () => {
    const definition = defineDatabase({
      cloudflare: { hyperdriveId: "hyperdrive-id" },
      connection: { replicas: ["postgres://replica/app", process.env.VITEHUB_UNSET_REPLICA_URL], url: "postgres://localhost/app" },
      dialect: "postgresql",
      name: "app",
      schema: { notes },
    })

    expect(definition).toEqual({
      cloudflare: { hyperdriveId: "hyperdrive-id" },
      connection: { replicas: ["postgres://replica/app", undefined], url: "postgres://localhost/app" },
      dialect: "postgresql",
      name: "app",
      relations: defineRelations({ notes }),
      schema: { notes },
    })
  })

  it("rejects SQLite-only options and unknown dialects", () => {
    // @ts-expect-error D1 HTTP is a SQLite option.
    expect(() => defineDatabase({ cloudflare: { http: true }, dialect: "postgresql", schema: { notes } }))
      .toThrow(expect.objectContaining({ code: "DATABASE_UNKNOWN_OPTION", message: expect.stringContaining("cloudflare.http") }))
    // @ts-expect-error libSQL auth tokens are a SQLite option.
    expect(() => defineDatabase({ connection: { authToken: "token" }, dialect: "postgresql", schema: { notes } }))
      .toThrow(expect.objectContaining({ code: "DATABASE_UNKNOWN_OPTION", message: expect.stringContaining("connection.authToken") }))
    // @ts-expect-error MySQL is not a supported dialect.
    expect(() => defineDatabase({ dialect: "mysql", schema: { notes } }))
      .toThrow(expect.objectContaining({ code: "DATABASE_INVALID_DIALECT" }))
  })

  it("accepts `driver: \"pglite\"` and `driver: \"node-postgres\"` only on a Postgres Definition", () => {
    expect(defineDatabase({ dialect: "postgresql", driver: "pglite", schema: { notes } })).toMatchObject({ driver: "pglite" })
    expect(defineDatabase({ dialect: "postgresql", driver: "node-postgres", schema: { notes } })).toMatchObject({ driver: "node-postgres" })
    // @ts-expect-error postgres.js is the default, not a driver option.
    expect(() => defineDatabase({ dialect: "postgresql", driver: "postgres", schema: { notes } }))
      .toThrow(expect.objectContaining({ code: "DATABASE_INVALID_DRIVER" }))
    // @ts-expect-error A SQLite Definition has no driver option.
    expect(() => defineDatabase({ driver: "pglite", schema: {} }))
      .toThrow(expect.objectContaining({ code: "DATABASE_UNKNOWN_OPTION", message: expect.stringContaining("driver") }))
  })

  it.each([1, 3, 2 ** 32 - 1])("accepts %s as `connection.max`", (max) => {
    expect(defineDatabase({ connection: { max }, dialect: "postgresql", schema: { notes } })).toMatchObject({ connection: { max } })
  })

  it.each([0, -1, 2.5, Number.NaN, 2 ** 32, "3", 3n])("rejects %s as `connection.max` with a diagnostic", (max) => {
    expect(() => defineDatabase({ connection: { max: max as number }, dialect: "postgresql", schema: { notes } }))
      .toThrow(expect.objectContaining({ code: "DATABASE_INVALID_POOL_SIZE" }))
  })

  it("accepts `migrationsSchema` only on a Postgres Definition", () => {
    expect(defineDatabase({ dialect: "postgresql", migrationsSchema: "app", schema: { notes } })).toMatchObject({ migrationsSchema: "app" })
    expect(() => defineDatabase({ dialect: "postgresql", migrationsSchema: " ", schema: { notes } }))
      .toThrow(expect.objectContaining({ code: "DATABASE_INVALID_MIGRATIONS_SCHEMA" }))
    // @ts-expect-error Only Postgres keeps its ledger in a schema.
    expect(() => defineDatabase({ migrationsSchema: "app", schema: {} }))
      .toThrow(expect.objectContaining({ code: "DATABASE_UNKNOWN_OPTION", why: expect.stringContaining("with SQLite does not support `migrationsSchema`") }))
  })
})

describe("Postgres build configuration", () => {
  it("resolves Hyperdrive bindings and connection URLs without SQLite or D1 defaults", async () => {
    const rootDir = await createTempProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", [
      "  dialect: 'postgresql',",
      "  cloudflare: { hyperdriveId: process.env.CLOUDFLARE_HYPERDRIVE_ID || 'hyperdrive-id' },",
      "  connection: { url: process.env.DATABASE_URL },",
    ])

    const config = resolveDBViteConfig({
      binding: "CONTENT_DB",
      connection: { url: "libsql://integration.example" },
      databaseId: "d1-id",
      databaseName: "d1-name",
      driver: "cloudflare",
    }, rootDir)!

    expect(config.databases.default).toMatchObject({
      connection: { url: { kind: "env-variable", source: { kind: "env", name: "DATABASE_URL" } } },
      dialect: "postgresql",
      hyperdrive: {
        binding: "HYPERDRIVE",
        hyperdriveId: { default: "hyperdrive-id", kind: "env-variable", source: { kind: "env", name: "CLOUDFLARE_HYPERDRIVE_ID" } },
      },
    })
    expect(config.databases.default?.cloudflare).toBeUndefined()
    expect(config.definitionDefaults.cloudflareProjections.default).toBeUndefined()
    expect(resolveCloudflareD1Bindings(config).d1Databases).toEqual([])
    expect(resolveCloudflareHyperdriveBindings(config)).toEqual([{ binding: "HYPERDRIVE", id: "hyperdrive-id" }])
  })

  it("names Hyperdrive bindings per Named Database and rejects conflicting bindings", async () => {
    const rootDir = await createTempProject()
    await writePostgresDefinition(rootDir, "server/databases/analytics/index.ts", [
      "  name: 'analytics',",
      "  dialect: 'postgresql',",
      "  cloudflare: { hyperdriveId: 'analytics-id' },",
    ])
    await writePostgresDefinition(rootDir, "server/databases/billing/index.ts", [
      "  name: 'billing',",
      "  dialect: \"postgresql\",",
      "  cloudflare: { binding: 'HYPERDRIVE_ANALYTICS', hyperdriveId: 'billing-id' },",
    ])

    const config = resolveDBViteConfig(undefined, rootDir)!
    expect(config.databases.analytics?.hyperdrive?.binding).toBe("HYPERDRIVE_ANALYTICS")
    expect(() => resolveCloudflareHyperdriveBindings(config)).toThrow(expect.objectContaining({ code: "DATABASE_BINDING_CONFLICT" }))
  })

  it("requires a literal dialect", async () => {
    const rootDir = await createTempProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", ["  dialect: process.env.DATABASE_DIALECT,"])

    expect(() => resolveDBViteConfig(undefined, rootDir)).toThrow(expect.objectContaining({ code: "DATABASE_INVALID_DIALECT" }))
  })

  it("generates a postgresql Drizzle Kit config and a typed registry", async () => {
    const rootDir = await createLoadableProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", [
      "  dialect: 'postgresql',",
      "  connection: { url: process.env.DATABASE_URL },",
    ])
    const config = resolveDBViteConfig(undefined, rootDir)!

    await writeGeneratedDatabaseArtifacts(config)

    const drizzleConfig = await readFile(config.generatedDrizzleConfigFile, "utf8")
    expect(drizzleConfig).toContain("dialect: \"postgresql\"")
    expect(drizzleConfig).toContain("const url = (process.env[\"DATABASE_URL\"])?.trim()\n")
    expect(drizzleConfig).toContain("  ...(url ? { dbCredentials: { url } } : postgresEnv ? { dbCredentials: { host: process.env[\"PGHOST\"], database: process.env[\"PGDATABASE\"] } } : { driver: \"pglite\", dbCredentials: { url: \".vitehub/data/database/pglite\" } }),\n")
    expect(drizzleConfig).toContain("out: \"server/databases/default/migrations\"")
    await expect(readFile(config.generatedSchemaFilesByDatabase.default!, "utf8")).resolves.toContain("export { table_0 as notes }")
    const types = await readFile(join(rootDir, ".vitehub/types/database.d.ts"), "utf8")
    expect(types).toContain("dialect: \"postgresql\"")
  })

  it.each([
    [undefined, "import(\"postgres\").Sql"],
    ["node-postgres", "import(\"pg\").Pool"],
    ["pglite", "import(\"@electric-sql/pglite\").PGlite"],
  ])("types `db.$client` for the %s driver in the generated registry", async (driver, client) => {
    const rootDir = await createLoadableProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", [
      "  dialect: 'postgresql',",
      ...(driver ? [`  driver: '${driver}',`] : []),
    ])
    const config = resolveDBViteConfig(undefined, rootDir)!

    await writeGeneratedDatabaseArtifacts(config)

    const types = await readFile(join(rootDir, ".vitehub/types/database.d.ts"), "utf8")
    expect(types).toContain(`      client: ${client}\n      dialect: "postgresql"\n`)
  })

  it("gives Drizzle Kit the PG* environment variables, else the PGlite folder, when a Postgres Definition has no URL", async () => {
    const rootDir = await createLoadableProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", ["  dialect: 'postgresql',"])
    const config = resolveDBViteConfig(undefined, rootDir)!

    await writeGeneratedDatabaseArtifacts(config)

    const drizzleConfig = await readFile(config.generatedDrizzleConfigFile, "utf8")
    expect(drizzleConfig).toContain("  ...(postgresEnv ? { dbCredentials: { host: process.env[\"PGHOST\"], database: process.env[\"PGDATABASE\"] } } : { driver: \"pglite\", dbCredentials: { url: \".vitehub/data/database/pglite\" } }),\n")
  })

  it("gives Drizzle Kit the PG* environment variables, else the PGlite folder, for an empty literal URL", async () => {
    const rootDir = await createLoadableProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", [
      "  dialect: 'postgresql',",
      "  connection: { url: '   ' },",
    ])
    const config = resolveDBViteConfig(undefined, rootDir)!

    await writeGeneratedDatabaseArtifacts(config)

    const drizzleConfig = await readFile(config.generatedDrizzleConfigFile, "utf8")
    expect(drizzleConfig).toContain("  ...(postgresEnv ? { dbCredentials: { host: process.env[\"PGHOST\"], database: process.env[\"PGDATABASE\"] } } : { driver: \"pglite\", dbCredentials: { url: \".vitehub/data/database/pglite\" } }),\n")
  })

  it.each(["drizzle-postgres", "node-postgres"])("gives Drizzle Kit no PGlite folder for `driver: \"%s\"`, and inspection names the server", async (driver) => {
    const rootDir = await createLoadableProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", ["  dialect: 'postgresql',", `  driver: '${driver}',`])
    const config = resolveDBViteConfig(undefined, rootDir)!

    await writeGeneratedDatabaseArtifacts(config)

    const drizzleConfig = await readFile(config.generatedDrizzleConfigFile, "utf8")
    expect(drizzleConfig).toContain("  ...(postgresEnv ? { dbCredentials: { host: process.env[\"PGHOST\"], database: process.env[\"PGDATABASE\"] } } : {}),")
    expect((await inspectDatabaseDefinitions({ projectRoot: rootDir, rootDir }))[0]?.fields).toContainEqual({
      label: "Development",
      value: `A Postgres server, because the Definition sets \`driver: "${driver}"\`. It needs \`connection.url\` or the PG* variables.`,
    })
  })

  it("gives Drizzle Kit the PGlite folder for `driver: \"pglite\"`, even with a URL", async () => {
    const rootDir = await createLoadableProject()
    await writePostgresDefinition(rootDir, "server/databases/reports.ts", [
      "  name: 'reports',",
      "  dialect: 'postgresql',",
      "  driver: 'pglite',",
      "  connection: { url: process.env.DATABASE_URL },",
    ])
    const config = resolveDBViteConfig(undefined, rootDir)!

    await writeGeneratedDatabaseArtifacts(config)

    const drizzleConfig = await readFile(config.generatedDrizzleConfigFile, "utf8")
    expect(drizzleConfig).toContain("  ...{ driver: \"pglite\", dbCredentials: { url: \".vitehub/data/database/reports.pglite\" } },\n")
    expect(drizzleConfig).not.toContain("DATABASE_URL")
  })

  it("gives Drizzle Kit the `migrationsSchema` of the Definition", async () => {
    const rootDir = await createLoadableProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", ["  dialect: 'postgresql',", "  migrationsSchema: 'app',"])
    const config = resolveDBViteConfig(undefined, rootDir)!

    await writeGeneratedDatabaseArtifacts(config)

    expect(config.databases.default).toMatchObject({ migrationsSchema: "app" })
    expect(await readFile(config.generatedDrizzleConfigFile, "utf8")).toContain("  migrations: { schema: \"app\" },\n")
  })

  it("requires a literal `migrationsSchema`", async () => {
    const rootDir = await createTempProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", ["  dialect: 'postgresql',", "  migrationsSchema: process.env.SCHEMA,"])

    expect(() => resolveDBViteConfig(undefined, rootDir)).toThrow(expect.objectContaining({ code: "DATABASE_INVALID_MIGRATIONS_SCHEMA" }))
  })

  it("requires a literal `driver`", async () => {
    const rootDir = await createTempProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", ["  dialect: 'postgresql',", "  driver: process.env.DATABASE_DRIVER,"])

    expect(() => resolveDBViteConfig(undefined, rootDir)).toThrow(expect.objectContaining({ code: "DATABASE_INVALID_DRIVER" }))
  })

  it("keeps the libSQL runtime out of the Vite databases module of a Postgres-only app", async () => {
    const rootDir = await createLoadableProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", ["  dialect: 'postgresql',"])
    const plugin = hubDatabase()
    // SAFETY: These are Vite hook handlers returned by hubDatabase.
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root: rootDir })
    // SAFETY: These are Vite hook handlers returned by hubDatabase.
    const resolveId = (plugin.resolveId as { handler: (id: string) => string | undefined | Promise<string | undefined> }).handler
    // SAFETY: These are Vite hook handlers returned by hubDatabase.
    const load = (plugin.load as { handler: (id: string) => string | undefined | Promise<string | undefined> }).handler

    const code = await load((await resolveId("#vitehub/database/databases"))!)
    expect(code).toContain("runtime/postgres")
    // Contributed tables live in the generated schema, so the client gets that schema, not the Definition's own.
    expect(code).toContain("db: createPostgresDatabase({ ...definition_0, relations: relations_0, schema: schema_0 },")
    expect(code).not.toContain("runtime/hosted")
  })

  it("rejects a contribution with another dialect in Definition inspection, as the build does", async () => {
    const rootDir = await createTempProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", ["  dialect: 'postgresql',"])
    const plugins = [{ name: "history-owner/vite", vitehub: { databases: [{ definition: { module: "history-tables/schema" }, dialect: "sqlite", name: "history" }] } }]

    await expect(inspectDatabaseDefinitions({ plugins, projectRoot: rootDir, rootDir })).rejects.toMatchObject({
      code: "DATABASE_INVALID_CONTRIBUTION_TARGET",
      message: expect.stringContaining("use the \"sqlite\" dialect, but the Database \"default\" uses \"postgresql\""),
    })
  })

  it("lists the Postgres dialect in Definition inspection", async () => {
    const rootDir = await createTempProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", ["  dialect: 'postgresql',"])

    expect((await inspectDatabaseDefinitions({ projectRoot: rootDir, rootDir }))[0]?.fields).toEqual([
      { label: "Mode", value: "Default" },
      { label: "Dialect", value: "PostgreSQL" },
      { label: "Tables", value: "notes" },
      { label: "Development", value: "PGlite in `.vitehub/data/database/pglite` when there is no `connection.url` and no PG* variable." },
    ])
  })

  it("imports only node-postgres for `driver: \"node-postgres\"`, in hosted modules, the Vite module, and inspection", async () => {
    const rootDir = await createLoadableProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", [
      "  dialect: 'postgresql',",
      "  driver: 'node-postgres',",
      "  connection: { url: process.env.DATABASE_URL },",
    ])
    const config = resolveDBViteConfig(undefined, rootDir)!
    expect(config.databases.default).toMatchObject({ driver: "node-postgres" })
    const output = join(rootDir, ".vitehub/database")

    await writeHostedDatabaseRuntimeModules(output, config)
    for (const provider of ["cloudflare", "vercel"]) {
      const code = await readFile(join(output, `${provider}-runtime.mjs`), "utf8")
      expect(code).toContain("import { createNodePostgresDatabase } from")
      expect(code).toContain("runtime/node-postgres")
      expect(code).not.toMatch(/runtime\/postgres\.(?:js|ts)/)
      expect(code).toContain("db: createNodePostgresDatabase({ ...definition_0, relations: relations_0, schema: schema_0 },")
    }

    const plugin = hubDatabase()
    // SAFETY: These are Vite hook handlers returned by hubDatabase.
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root: rootDir })
    // SAFETY: These are Vite hook handlers returned by hubDatabase.
    const resolveId = (plugin.resolveId as { handler: (id: string) => string | undefined | Promise<string | undefined> }).handler
    // SAFETY: These are Vite hook handlers returned by hubDatabase.
    const load = (plugin.load as { handler: (id: string) => string | undefined | Promise<string | undefined> }).handler
    const code = await load((await resolveId("#vitehub/database/databases"))!)
    expect(code).toContain("runtime/node-postgres")
    expect(code).not.toMatch(/runtime\/postgres\.(?:js|ts)/)

    expect((await inspectDatabaseDefinitions({ projectRoot: rootDir, rootDir }))[0]?.fields).toContainEqual({ label: "Driver", value: "node-postgres. Queries use a `pg` Pool." })
  })

  it("lists the number of read replicas in Definition inspection, without their URLs", async () => {
    const rootDir = await createTempProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", [
      "  dialect: 'postgresql',",
      "  connection: { url: process.env.DATABASE_URL, replicas: [process.env.DATABASE_REPLICA_1, 'postgres://user:secret@replica/app'] },",
    ])
    await writePostgresDefinition(rootDir, "server/databases/analytics.ts", [
      "  name: 'analytics',",
      "  dialect: 'postgresql',",
      "  connection: { replicas: process.env.REPLICAS?.split(',') },",
    ])

    const definitions = await inspectDatabaseDefinitions({ projectRoot: rootDir, rootDir })
    const replicas = (name: string) => definitions.find(definition => definition.name === name)?.fields.find(field => field.label === "Read replicas")?.value
    expect(replicas("default")).toBe("2 URLs in `connection.replicas`. `db.$replica` reads from one of them. A Hyperdrive binding and PGlite ignore them.")
    expect(replicas("analytics")).toBe("Set in `connection.replicas`. `db.$replica` reads from one of them. A Hyperdrive binding and PGlite ignore them.")
    expect(JSON.stringify(definitions)).not.toContain("secret")
  })

  it.each([
    { name: "no connection", lines: [], providers: ["vercel"] },
    { name: "a connection URL", lines: ["  connection: { url: process.env.DATABASE_URL },"], providers: ["cloudflare", "vercel"] },
    { name: "a Hyperdrive ID", lines: ["  cloudflare: { hyperdriveId: 'hyperdrive-id' },"], providers: ["cloudflare", "vercel"] },
  ])("supports the hosted runtime on the expected hosts for a Postgres Database with $name", async ({ lines, providers }) => {
    const rootDir = await createTempProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", ["  dialect: 'postgresql',", ...lines])
    const config = resolveDBViteConfig(undefined, rootDir)!

    // A Vercel Function reads the PG* variables. A Worker does not, so Cloudflare needs Hyperdrive or a URL.
    expect((["cloudflare", "vercel"] as const).filter(provider => supportsHostedDatabaseRuntime(provider, config, {}))).toEqual(providers)
  })

  it("writes hosted runtime modules that create Postgres clients without the SQLite runtime", async () => {
    const rootDir = await createTempProject()
    await writePostgresDefinition(rootDir, "server/databases/default.ts", [
      "  dialect: 'postgresql',",
      "  cloudflare: { hyperdriveId: 'hyperdrive-id' },",
      "  connection: { url: process.env.DATABASE_URL },",
    ])
    const config = resolveDBViteConfig(undefined, rootDir)!
    const output = join(rootDir, ".vitehub/database")

    await writeHostedDatabaseRuntimeModules(output, config)

    for (const provider of ["cloudflare", "vercel"]) {
      const code = await readFile(join(output, `${provider}-runtime.mjs`), "utf8")
      expect(code).toContain("import { createPostgresDatabase } from")
      expect(code).toContain("runtime/postgres")
      expect(code).toContain("db: createPostgresDatabase({ ...definition_0, relations: relations_0, schema: schema_0 }, {\"binding\":\"HYPERDRIVE\",\"url\":{\"kind\":\"env-variable\"")
      expect(code).not.toContain("createHostedDrizzleDb")
      // The module stands in for `@vite-hub/database`, so it has the export that OpenWorkflow imports.
      expect(code).toContain("export function getPostgresConnectionUrl(name = \"default\") { return readPostgresConnectionUrl(databases, name) }")
      expect(code).toContain("runtime/postgres-connection")
    }
  })

  it("replaces generated Hyperdrive bindings in Wrangler config and keeps other bindings", () => {
    expect(mergeCloudflareHyperdriveBindings([
      { binding: "HYPERDRIVE", id: "stale-id" },
      { binding: "OTHER", id: "other-id" },
    ], [{ binding: "HYPERDRIVE", id: "hyperdrive-id" }])).toEqual([
      { binding: "OTHER", id: "other-id" },
      { binding: "HYPERDRIVE", id: "hyperdrive-id" },
    ])
  })
})

describe("Postgres runtime", () => {
  const definition = {
    dialect: "postgresql" as const,
    name: "default",
    relations: defineRelations({ notes }),
    schema: { notes },
  }

  it("tells another package its connection URL without opening a client", async () => {
    const { createPostgresDatabase } = await loadPostgresRuntime()
    const { postgresConnectionUrl } = await import("../src/runtime/postgres-connection.ts")
    const db = createPostgresDatabase(definition, { binding: "HYPERDRIVE", url: "postgres://fallback/app" })
    const read = Reflect.get(db, postgresConnectionUrl) as () => string | undefined

    expect(read()).toBe("postgres://fallback/app")
    expect(driver.clients).toHaveLength(0)
    expect(Reflect.get(createPostgresDatabase(definition, { binding: "HYPERDRIVE" }), postgresConnectionUrl)).toBeTypeOf("function")
  })

  it("reports a missing connection when another package reads its URL without opening a client", async () => {
    const { createPostgresDatabase } = await loadPostgresRuntime()
    const { readPostgresConnectionUrl } = await import("../src/runtime/postgres-connection.ts")
    const db = createPostgresDatabase(definition, { binding: "HYPERDRIVE" })

    expect(() => readPostgresConnectionUrl({ default: { db } }, "default")).toThrowError(expect.objectContaining({ code: "DATABASE_MISSING_CONNECTION" }))
    expect(driver.clients).toHaveLength(0)
  })

  it("creates one client per Cloudflare request from the Hyperdrive binding", async () => {
    const { createPostgresDatabase } = await loadPostgresRuntime()
    const db = createPostgresDatabase(definition, { binding: "HYPERDRIVE", url: "postgres://fallback/app" })
    const env = { HYPERDRIVE: { connectionString: "postgres://hyperdrive/app" } }

    const first = await runWithActiveCloudflareEnv(env, async () => {
      const client = clientOf(db)
      await Promise.resolve()
      expect(clientOf(db)).toBe(client)
      return client
    })
    const second = runWithActiveCloudflareEnv(env, () => clientOf(db))

    expect(first).not.toBe(second)
    expect(driver.clients).toHaveLength(2)
    expect(driver.clients[0]).toMatchObject({ options: { max: 5 }, url: "postgres://hyperdrive/app" })
    // Array columns need the type metadata that postgres.js discovers.
    expect(driver.clients[0]!.options).not.toHaveProperty("fetch_types")
    expect(driver.clients[0]!.end).not.toHaveBeenCalled()
  })

  it("drops server notices and keeps warnings, on every client", async () => {
    clearActiveCloudflareEnv()
    const { createPostgresDatabase } = await loadPostgresRuntime()
    const db = createPostgresDatabase(definition, { binding: "HYPERDRIVE", url: "postgres://app" })
    clientOf(db)
    await runWithActiveCloudflareEnv({ HYPERDRIVE: { connectionString: "postgres://hyperdrive/app" } }, () => clientOf(db))
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      for (const { options } of driver.clients) {
        const onnotice = options.onnotice as (notice: Record<string, string>) => void
        // postgres.js parses each notice into these fields. `severity` is not translated.
        onnotice({ code: "42P07", message: "relation \"kv\" already exists, skipping", severity: "NOTICE", severity_local: "NOTICE" })
        onnotice({ code: "01000", message: "disk almost full", severity: "WARNING", severity_local: "WARNUNG" })
      }
      expect(driver.clients).toHaveLength(2)
      expect(log).not.toHaveBeenCalled()
      expect(warn.mock.calls).toEqual([["[vitehub] Postgres warning: disk almost full"], ["[vitehub] Postgres warning: disk almost full"]])
    }
    finally {
      log.mockRestore()
      warn.mockRestore()
    }
  })

  it("keys requests by the installed env when the host cannot wrap the request", async () => {
    const { createPostgresDatabase } = await loadPostgresRuntime()
    const db = createPostgresDatabase(definition, { binding: "HYPERDRIVE" })
    const binding = { connectionString: "postgres://hyperdrive/app" }

    setActiveCloudflareEnv({ HYPERDRIVE: binding })
    const first = clientOf(db)
    expect(clientOf(db)).toBe(first)
    setActiveCloudflareEnv({ HYPERDRIVE: binding })

    expect(clientOf(db)).not.toBe(first)
  })

  it("shares one pool outside Cloudflare and replaces it when the URL changes", async () => {
    clearActiveCloudflareEnv()
    const { createPostgresDatabase } = await loadPostgresRuntime()
    vi.stubEnv("VITEHUB_TEST_DATABASE_URL", "postgres://first/app")
    try {
      const db = createPostgresDatabase({ ...definition, cloudflare: { binding: "APP_HYPERDRIVE" } }, {
        binding: "HYPERDRIVE",
        url: { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_DATABASE_URL" } },
      })

      expect(clientOf(db)).toBe(clientOf(db))
      expect(driver.clients).toEqual([expect.objectContaining({ options: { onnotice: expect.any(Function) }, url: "postgres://first/app" })])

      vi.stubEnv("VITEHUB_TEST_DATABASE_URL", "postgres://second/app")
      expect(clientOf(db)).toMatchObject({ url: "postgres://second/app" })
      expect(driver.clients[0]!.end).toHaveBeenCalledOnce()
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("prefers the Definition binding and URL over generated defaults", async () => {
    clearActiveCloudflareEnv()
    const { createPostgresDatabase } = await loadPostgresRuntime()
    const db = createPostgresDatabase({
      ...definition,
      cloudflare: { binding: "APP_HYPERDRIVE" },
      connection: { url: "postgres://definition/app" },
    }, { binding: "HYPERDRIVE", url: "postgres://generated/app" })

    expect(clientOf(db)).toMatchObject({ url: "postgres://definition/app" })
    runWithActiveCloudflareEnv({ APP_HYPERDRIVE: { connectionString: "postgres://hyperdrive/app" }, HYPERDRIVE: { connectionString: "postgres://other/app" } }, () => {
      expect(clientOf(db)).toMatchObject({ url: "postgres://hyperdrive/app" })
    })
  })

  describe("read replicas", () => {
    it("opens one client per replica URL, and `db.$replica` reads from one of them", async () => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      vi.stubEnv("VITEHUB_TEST_REPLICA_URL", "postgres://replica-b/app")
      try {
        const db = createPostgresDatabase({
          ...definition,
          connection: { replicas: ["postgres://replica-a/app", "", undefined, { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_REPLICA_URL" } }], url: "postgres://primary/app" },
        }, { binding: "HYPERDRIVE" })

        expect(clientOf(db)).toMatchObject({ url: "postgres://primary/app" })
        expect(driver.clients.map(client => client.url)).toEqual(["postgres://primary/app", "postgres://replica-a/app", "postgres://replica-b/app"])
        const replicaUrls = new Set<unknown>()
        for (let read = 0; read < 50; read++) replicaUrls.add(Reflect.get(clientOf(db.$replica), "url"))
        expect(replicaUrls).toEqual(new Set(["postgres://replica-a/app", "postgres://replica-b/app"]))
        // Writes and other queries stay on the primary.
        expect(Reflect.get(db.select() as object, "url")).toBe("postgres://primary/app")
        expect(driver.clients).toHaveLength(3)
      }
      finally {
        vi.unstubAllEnvs()
      }
    })

    it("replaces the pools and ends every client when a replica URL changes", async () => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      vi.stubEnv("VITEHUB_TEST_REPLICA_URL", "postgres://replica-1/app")
      try {
        const db = createPostgresDatabase({
          ...definition,
          connection: { replicas: [{ kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_REPLICA_URL" } }], url: "postgres://primary/app" },
        }, { binding: "HYPERDRIVE" })
        expect(clientOf(db.$replica)).toMatchObject({ url: "postgres://replica-1/app" })
        expect(driver.clients).toHaveLength(2)

        vi.stubEnv("VITEHUB_TEST_REPLICA_URL", "postgres://replica-2/app")
        expect(clientOf(db.$replica)).toMatchObject({ url: "postgres://replica-2/app" })
        expect(driver.clients.map(client => client.url)).toEqual(["postgres://primary/app", "postgres://replica-1/app", "postgres://primary/app", "postgres://replica-2/app"])
        expect(driver.clients[0]!.end).toHaveBeenCalledOnce()
        expect(driver.clients[1]!.end).toHaveBeenCalledOnce()
      }
      finally {
        vi.unstubAllEnvs()
      }
    })

    it("passes `connection.max` to the primary and to each replica client, and keeps five per Cloudflare request", async () => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      const db = createPostgresDatabase({ ...definition, connection: { max: 3, replicas: ["postgres://replica/app"], url: "postgres://primary/app" } }, { binding: "HYPERDRIVE" })

      clientOf(db)
      expect(driver.clients.map(({ options, url }) => ({ max: options.max, url }))).toEqual([
        { max: 3, url: "postgres://primary/app" },
        { max: 3, url: "postgres://replica/app" },
      ])
      runWithActiveCloudflareEnv({}, () => {
        expect(clientOf(db.$replica)).toMatchObject({ options: { max: 5 }, url: "postgres://replica/app" })
      })
    })

    it("opens replica clients per Cloudflare request without Hyperdrive", async () => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      const db = createPostgresDatabase({ ...definition, connection: { replicas: ["postgres://replica/app"], url: "postgres://primary/app" } }, { binding: "HYPERDRIVE" })

      runWithActiveCloudflareEnv({}, () => {
        expect(clientOf(db.$replica)).toMatchObject({ options: { max: 5 }, url: "postgres://replica/app" })
      })
      expect(driver.clients.map(client => client.url)).toEqual(["postgres://primary/app", "postgres://replica/app"])
    })

    it("skips the replicas under Hyperdrive, warns once, and `db.$replica` is the database", async () => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      const db = createPostgresDatabase({ ...definition, connection: { replicas: ["postgres://replica/app"], url: "postgres://primary/app" } }, { binding: "HYPERDRIVE" })
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
      try {
        const env = { HYPERDRIVE: { connectionString: "postgres://hyperdrive/app" } }
        runWithActiveCloudflareEnv(env, () => {
          expect(clientOf(db.$replica)).toMatchObject({ url: "postgres://hyperdrive/app" })
          expect(clientOf(db.$replica)).toBe(clientOf(db))
        })
        runWithActiveCloudflareEnv(env, () => clientOf(db))
        expect(driver.clients.map(client => client.url)).toEqual(["postgres://hyperdrive/app", "postgres://hyperdrive/app"])
        expect(warn.mock.calls).toEqual([["[vitehub] Database \"default\" uses the Hyperdrive binding \"HYPERDRIVE\", which has one origin, so it ignores `connection.replicas`. `db.$replica` queries the Hyperdrive origin."]])
      }
      finally {
        warn.mockRestore()
      }
    })

    it("gives `db.$replica` as the database itself without replicas", async () => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      const db = createPostgresDatabase({ ...definition, connection: { url: "postgres://primary/app" } }, { binding: "HYPERDRIVE" })

      expect(clientOf(db.$replica)).toBe(clientOf(db))
      expect(driver.clients).toHaveLength(1)
    })
  })

  describe("PG* environment variables", () => {
    const names = [
      "PGHOST",
      "PGPORT",
      "PGDATABASE",
      "PGUSERNAME",
      "PGUSER",
      "PGPASSWORD",
      "PGSSL",
      "PGSSLNEGOTIATION",
      "PGIDLE_TIMEOUT",
      "PGCONNECT_TIMEOUT",
      "PGMAX_LIFETIME",
      "PGMAX_PIPELINE",
      "PGBACKOFF",
      "PGKEEP_ALIVE",
      "PGPREPARE",
      "PGDEBUG",
      "PGFETCH_TYPES",
      "PGPUBLICATIONS",
      "PGAPPNAME",
      "PGTARGETSESSIONATTRS",
    ]

    beforeEach(() => {
      for (const name of names) vi.stubEnv(name, "")
    })

    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it.each(names)("lets postgres.js read %s when no connection URL is set", async (name) => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      vi.stubEnv(name, "5432")
      const db = createPostgresDatabase(definition, { binding: "HYPERDRIVE" })

      expect(clientOf(db)).toBe(clientOf(db))
      // Without a URL argument, postgres.js reads its own PG* environment fallback.
      expect(driver.clients.map(client => client.args)).toEqual([[{ onnotice: expect.any(Function) }]])
    })

    it("replaces the pool when the PG* environment changes", async () => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      vi.stubEnv("PGHOST", "first.internal")
      const db = createPostgresDatabase(definition, { binding: "HYPERDRIVE" })
      const first = clientOf(db)

      vi.stubEnv("PGHOST", "second.internal")
      expect(clientOf(db)).not.toBe(first)
      expect(driver.clients[0]!.end).toHaveBeenCalledOnce()
    })

    it("replaces the pool when a non-connection PG* setting changes", async () => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      vi.stubEnv("PGHOST", "same.internal")
      vi.stubEnv("PGAPPNAME", "first")
      const db = createPostgresDatabase(definition, { binding: "HYPERDRIVE" })
      const first = clientOf(db)

      vi.stubEnv("PGAPPNAME", "second")
      expect(clientOf(db)).not.toBe(first)
      expect(driver.clients[0]!.end).toHaveBeenCalledOnce()
    })

    it("keeps the connection URL ahead of PG* environment variables", async () => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      vi.stubEnv("PGHOST", "ignored.internal")
      const db = createPostgresDatabase(definition, { binding: "HYPERDRIVE", url: "postgres://generated/app" })

      expect(clientOf(db)).toMatchObject({ args: ["postgres://generated/app", {}] })
    })

    it("requires a connection when neither a URL nor PG* environment variables are set", async () => {
      const { createPostgresDatabase } = await loadPostgresRuntime()
      const db = createPostgresDatabase({ ...definition, name: "analytics" }, { binding: "HYPERDRIVE_ANALYTICS" })

      expect(() => db.select).toThrow(expect.objectContaining({
        code: "DATABASE_MISSING_CONNECTION",
        message: "The database \"analytics\" has no connection. It needs the Cloudflare Hyperdrive binding \"HYPERDRIVE_ANALYTICS\", `connection.url`, or PG* environment variables such as `PGHOST`.",
      }))
      expect(driver.clients).toEqual([])
    })

    it("ignores PG* environment variables inside a Cloudflare request", async () => {
      // The Workers build of postgres.js does not read process.env, so only Hyperdrive or a URL can connect.
      const { createPostgresDatabase } = await loadPostgresRuntime()
      vi.stubEnv("PGHOST", "db.internal")
      const db = createPostgresDatabase(definition, { binding: "HYPERDRIVE" })

      runWithActiveCloudflareEnv({}, () => {
        expect(() => db.select).toThrow(expect.objectContaining({
          code: "DATABASE_MISSING_CONNECTION",
          message: "The database \"default\" has no connection. It needs the Cloudflare Hyperdrive binding \"HYPERDRIVE\" or `connection.url`.",
        }))
      })
      expect(driver.clients).toEqual([])
    })
  })

  it("runs Agent statements through execute()", async () => {
    const execute = vi.fn(async () => [{ ok: true }])
    const agentDb = createAgentDatabase({ default: { db: { execute } } })

    await expect(agentDb.query("select 1")).resolves.toEqual([{ ok: true }])
    await agentDb.exec("delete from notes")
    await agentDb.schema()

    expect(execute).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(execute.mock.calls[2])).toContain("information_schema.columns")
  })
})
