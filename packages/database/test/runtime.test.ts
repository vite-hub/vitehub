import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { promisify } from "node:util"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { defineRelations, eq, sql } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { setActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { build } from "esbuild"

import { defaultDatabaseNotConfiguredError } from "../src/runtime/agent.ts"

const defaultSchema = {
  notes: sqliteTable("notes", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
  }),
}

const analyticsSchema = {
  analyticsEvents: sqliteTable("analytics_events", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
  }),
}

const runtimeState = {
  analyticsDbPath: "",
  dbPath: "",
}

const execFileAsync = promisify(execFile)

it("identifies a missing generated default database", () => {
  expect(defaultDatabaseNotConfiguredError()).toMatchObject({
    code: "DATABASE_NOT_FOUND",
    message: "The database \"default\" is not configured.",
  })
})

function createFakeD1Binding() {
  return {
    batch: async () => [],
    prepare() {
      return {
        bind() {
          return {
            all: async () => ({ results: [] }),
            raw: async () => [],
            run: async () => ({}),
          }
        },
      }
    },
  }
}

async function createHostedAnalyticsDb(http: true | { authToken: string, url: string } = true) {
  const { createHostedDrizzleDb } = await import("../src/runtime/hosted.ts")
  const db = createHostedDrizzleDb({
    cloudflare: {
      binding: "DB_ANALYTICS",
      databaseId: "analytics-d1-id",
      http,
      migrationsDir: "server/databases/analytics/migrations",
    },
    dialect: "sqlite",
    generatedSchemaFile: ".vitehub/database/schema/analytics.ts",
    migrationsDir: "server/databases/analytics/migrations",
    mode: "named",
    name: "analytics",
    orm: "drizzle",
  }, defineRelations(analyticsSchema))
  return { db }
}

async function createLocalAnalyticsDb(http: true | { authToken: string, url: string } = true) {
  const { createDefinitionRuntime } = await import("../src/runtime/definition-local.ts")
  const db = createDefinitionRuntime({
    cloudflare: {
      binding: "DB_ANALYTICS",
      databaseId: "analytics-d1-id",
      http,
    },
    name: "analytics",
    relations: defineRelations(analyticsSchema),
    schema: analyticsSchema,
  })
  return { db }
}

function createD1Response(...rows: unknown[][][]) {
  return new Response(JSON.stringify({
    result: rows.map(resultRows => ({ results: { rows: resultRows }, success: true })),
    success: true,
  }), {
    headers: { "Content-Type": "application/json" },
    status: 200,
  })
}

function expectD1HttpRequest(
  [url, request]: [Parameters<typeof fetch>[0], Parameters<typeof fetch>[1]?],
  options: { authToken: string, table: string, url: string },
) {
  expect(url).toBe(options.url)
  expect(request?.headers).toMatchObject({ Authorization: `Bearer ${options.authToken}` })
  expect(JSON.parse(String(request?.body))).toMatchObject({ params: [], sql: expect.stringContaining(options.table) })
}

;(vi.mock as any)("#vitehub/database/schema", () => ({
  ...defaultSchema,
  default: defaultSchema,
}), { virtual: true })

function createRuntimeDatabaseEntries() {
  return {
    analytics: {
      config: {
        cloudflare: {
          binding: "DB_ANALYTICS",
        },
        connection: {
          get url() {
            return runtimeState.analyticsDbPath || undefined
          },
        },
        dialect: "sqlite",
        generatedSchemaFile: ".vitehub/database/schema/analytics.ts",
        migrationsDir: "src/database/analytics/migrations",
        mode: "named",
        name: "analytics",
        orm: "drizzle",
      },
      schema: analyticsSchema,
    },
    default: {
      config: {
        connection: {
          get url() {
            return runtimeState.dbPath
          },
        },
        dialect: "sqlite",
        generatedSchemaFile: ".vitehub/database/schema/default.ts",
        migrationsDir: "src/database/migrations",
        mode: "default",
        name: "default",
        orm: "drizzle",
      },
      schema: defaultSchema,
    },
  }
}

let runtimeDatabaseEntriesFactory: () => Record<string, unknown> = createRuntimeDatabaseEntries

beforeEach(() => {
  runtimeDatabaseEntriesFactory = createRuntimeDatabaseEntries
  ;(vi.doMock as any)("#vitehub/database/databases", () => ({
    default: runtimeDatabaseEntriesFactory(),
  }), { virtual: true })
})

let tempDir = ""

afterEach(async () => {
  runtimeState.analyticsDbPath = ""
  runtimeState.dbPath = ""
  setActiveCloudflareEnv(undefined)
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
  if (tempDir) {
    await rm(tempDir, { force: true, recursive: true })
    tempDir = ""
  }
})

describe("drizzle runtime", () => {
  it("returns no Postgres URL for SQLite or D1 without resolving their connections", async () => {
    const { getPostgresConnectionUrl } = await import("../src/postgres.ts")
    expect(getPostgresConnectionUrl()).toBeUndefined()
    expect(getPostgresConnectionUrl("analytics")).toBeUndefined()
  })

  it("loads the published root accessors without a Vite virtual module", async () => {
    const script = [
      'const { db, schema, useDatabase } = await import("@vite-hub/database")',
      'const { databases } = await import("@vite-hub/database/runtime/registry")',
      'try { useDatabase("default"); throw new Error("expected useDatabase to throw") } catch (error) { if (error.code !== "DATABASE_NOT_FOUND") throw error }',
      'try { useDatabase("missing"); throw new Error("expected useDatabase to throw") } catch (error) { if (error.code !== "DATABASE_NOT_FOUND") throw error }',
      'if (JSON.stringify(schema) !== "{}") throw new Error("expected empty schema fallback")',
      'if (JSON.stringify(databases.default.schema) !== "{}") throw new Error("expected empty default database schema")',
      'try {',
      "  db.run",
      '}',
      'catch (error) {',
      '  if (error.code === "DATABASE_DISABLED") process.exit(0)',
      "  throw error",
      '}',
      'throw new Error("expected missing database proxy to throw")',
    ].join("\n")

    await expect(execFileAsync(process.execPath, ["--input-type=module", "-e", script], { cwd: process.cwd() })).resolves.toBeDefined()
  })

  it("provides a default fallback entry when the virtual database registry is empty", async () => {
    runtimeDatabaseEntriesFactory = () => ({})
    vi.resetModules()

    const { getRuntimeDatabases } = await import("../src/runtime/drizzle-runtime.ts")
    const { databases } = getRuntimeDatabases()

    expect(databases.default.schema).toEqual({})
    expect(() => databases.default.db.run).toThrow(expect.objectContaining({ code: "DATABASE_DISABLED" }))
  })

  it("returns the only Database from useDatabase() without a name", async () => {
    const { analytics } = createRuntimeDatabaseEntries()
    runtimeDatabaseEntriesFactory = () => ({ analytics })
    vi.resetModules()

    const { databases, useDatabase } = await import("../src/runtime/registry.ts")

    expect((useDatabase as (name?: string) => unknown)()).toBe(databases.analytics)
    expect(() => (useDatabase as (name?: string) => unknown)("default")).toThrow(expect.objectContaining({
      code: "DATABASE_NOT_FOUND",
      why: "The database \"default\" is not configured. Database Definitions: \"analytics\".",
    }))
  })

  it("asks for a name when several Databases have no default", async () => {
    const { analytics } = createRuntimeDatabaseEntries()
    runtimeDatabaseEntriesFactory = () => ({ reports: analytics, analytics })
    vi.resetModules()

    const { useDatabase } = await import("../src/runtime/registry.ts")

    expect(() => (useDatabase as (name?: string) => unknown)()).toThrow(expect.objectContaining({
      code: "DATABASE_NAME_REQUIRED",
      fix: "Pass the database name, for example `useDatabase(\"analytics\")`.",
      why: "`useDatabase()` without a name returns the default or only database, but the app has several and none is named \"default\": \"analytics\", \"reports\".",
    }))
  })

  it("throws DATABASE_NOT_FOUND from useDatabase() when the app has no Database", async () => {
    runtimeDatabaseEntriesFactory = () => ({})
    vi.resetModules()

    const { useDatabase } = await import("../src/runtime/registry.ts")

    expect(() => (useDatabase as (name?: string) => unknown)()).toThrow(expect.objectContaining({
      code: "DATABASE_NOT_FOUND",
      why: "The database \"default\" is not configured. Database Definitions: none.",
    }))
  })

  it("keeps db as the default database alias and serves named schemas independently", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "vitehub-db-runtime-"))
    runtimeState.dbPath = `file:${join(tempDir, "db.sqlite")}`
    runtimeState.analyticsDbPath = `file:${join(tempDir, "analytics.sqlite")}`
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const { databases, useDatabase } = await import("../src/runtime/registry.ts")

    expect((useDatabase as (name?: string) => unknown)("analytics")).toBe(databases.analytics)
    expect((useDatabase as (name?: string) => unknown)()).toBe(databases.default)
    expect(() => (useDatabase as (name?: string) => unknown)("toString")).toThrow(expect.objectContaining({
      code: "DATABASE_NOT_FOUND",
      why: "The database \"toString\" is not configured. Database Definitions: \"analytics\", \"default\".",
    }))

    await databases.default.db.run(sql`
      create table if not exists notes (
        id integer primary key autoincrement,
        title text not null
      )
    `)
    await databases.analytics.db.run(sql`
      create table if not exists analytics_events (
        id integer primary key autoincrement,
        name text not null
      )
    `)

    await databases.default.db.insert(defaultSchema.notes).values({ title: "runtime note" })
    await databases.analytics.db.insert(analyticsSchema.analyticsEvents).values({ name: "page-view" })

    expect(await databases.default.db.select().from(defaultSchema.notes)).toEqual([{ id: 1, title: "runtime note" }])
    expect(await databases.analytics.db.select().from(analyticsSchema.analyticsEvents)).toEqual([{ id: 1, name: "page-view" }])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("exposes guarded raw SQL handles for hosted Agents", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "vitehub-db-agent-runtime-"))
    runtimeState.dbPath = `file:${join(tempDir, "db.sqlite")}`
    runtimeState.analyticsDbPath = `file:${join(tempDir, "analytics.sqlite")}`

    const { agentDb } = await import("../src/runtime/registry.ts")

    await agentDb.exec("create table notes (id integer primary key, title text not null)")
    await agentDb.exec("insert into notes (id, title) values (1, 'agent note')")
    await expect(agentDb.query("select id, title from notes")).resolves.toEqual([{ id: 1, title: "agent note" }])
    await expect(agentDb.schema()).resolves.toEqual([
      expect.objectContaining({ name: "notes", type: "table" }),
    ])

    const analytics = agentDb.database("analytics")
    await analytics.exec("create table analytics_events (id integer primary key, name text not null)")
    await analytics.exec("insert into analytics_events (id, name) values (1, 'page-view')")
    await expect(analytics.query("select id, name from analytics_events")).resolves.toEqual([{ id: 1, name: "page-view" }])
    expect(() => agentDb.database("missing")).toThrow('The database "missing" is not configured.')
    expect(() => agentDb.database("toString")).toThrow('The database "toString" is not configured.')
  })

  it("queries configured Cloudflare D1 over HTTP from the generated local runtime", async () => {
    runtimeDatabaseEntriesFactory = () => ({
      analytics: {
        config: {
          cloudflare: {
            binding: "DB_ANALYTICS",
            databaseId: "analytics-d1-id",
            http: {
              authToken: "proxy-token",
              url: "https://d1.example.com/raw",
            },
            migrationsDir: "src/database/analytics/migrations",
          },
          dialect: "sqlite",
          generatedSchemaFile: ".vitehub/database/schema/analytics.ts",
          migrationsDir: "src/database/analytics/migrations",
          mode: "named",
          name: "analytics",
          orm: "drizzle",
        },
        schema: analyticsSchema,
      },
    })
    vi.resetModules()
    const fetchMock = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => createD1Response([[1, "page-view"]]))
    vi.stubGlobal("fetch", fetchMock)

    const { databases } = (await import("../src/runtime/drizzle-runtime.ts")).getRuntimeDatabases()
    await expect(databases.analytics.db.select().from(analyticsSchema.analyticsEvents)).resolves.toEqual([{ id: 1, name: "page-view" }])

    expect(fetchMock).toHaveBeenCalledOnce()
    expectD1HttpRequest(fetchMock.mock.calls[0]!, {
      authToken: "proxy-token",
      table: "analytics_events",
      url: "https://d1.example.com/raw",
    })
  })

  it("prefers an active Cloudflare D1 binding over the configured fallback URL", async () => {
    runtimeState.analyticsDbPath = "file:.data/analytics.sqlite"
    const binding = createFakeD1Binding()
    setActiveCloudflareEnv({ DB_ANALYTICS: binding })

    const { databases } = (await import("../src/runtime/drizzle-runtime.ts")).getRuntimeDatabases()

    expect((databases.analytics.db as { $client?: unknown }).$client).toBe(binding)
  })

  it("returns the active D1 binding of a Database from useDatabaseBinding()", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "vitehub-db-binding-"))
    runtimeState.dbPath = `file:${join(tempDir, "db.sqlite")}`
    const binding = createFakeD1Binding()
    setActiveCloudflareEnv({ DB_ANALYTICS: binding })

    const { useDatabaseBinding } = await import("../src/cloudflare.ts")
    const lookup = useDatabaseBinding as (name: string) => unknown

    expect(lookup("analytics")).toBe(binding)
    expect(() => lookup("default")).toThrow(expect.objectContaining({ code: "DATABASE_NO_D1_BINDING" }))
    expect(() => lookup("missing")).toThrow(expect.objectContaining({ code: "DATABASE_NOT_FOUND" }))
    expect(() => lookup("toString")).toThrow(expect.objectContaining({ code: "DATABASE_NOT_FOUND" }))
    setActiveCloudflareEnv(undefined)
    expect(() => lookup("analytics")).toThrow(expect.objectContaining({ code: "DATABASE_MISSING_CONNECTION" }))
  })

  it("throws when a named database has neither an active binding nor a fallback URL", async () => {
    const { databases } = (await import("../src/runtime/drizzle-runtime.ts")).getRuntimeDatabases()

    expect(() => databases.analytics.db.run).toThrow("The database \"analytics\" has no connection. It needs a Cloudflare D1 binding or `connection.url`.")
  })
})

describe("database definition runtime", () => {
  it("opens a local database for a Definition", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "vitehub-db-definition-"))
    const { defineDatabase } = await import("../src/definition.ts")
    const { createDefinitionRuntime } = await import("../src/runtime/definition-local.ts")
    const definition = defineDatabase({
      connection: { url: `file:${join(tempDir, "definition.sqlite")}` },
      schema: defaultSchema,
    })
    const database = createDefinitionRuntime(definition)

    await database.run(sql`
      create table notes (
        id integer primary key autoincrement,
        title text not null
      )
    `)
    await database.insert(defaultSchema.notes).values({ title: "definition note" })

    expect(definition.name).toBe("default")
    expect(definition.schema).toBe(defaultSchema)
    expect(await database.select().from(defaultSchema.notes)).toEqual([{ id: 1, title: "definition note" }])
  })

  it("queries configured Cloudflare D1 over HTTP from a local definition", async () => {
    const fetchMock = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => createD1Response([[1, "page-view"]]))
    vi.stubGlobal("fetch", fetchMock)

    const { db } = await createLocalAnalyticsDb({
      authToken: "proxy-token",
      url: "https://d1.example.com/raw",
    })
    await expect(db.select().from(analyticsSchema.analyticsEvents)).resolves.toEqual([{ id: 1, name: "page-view" }])

    expect(fetchMock).toHaveBeenCalledOnce()
    expectD1HttpRequest(fetchMock.mock.calls[0]!, {
      authToken: "proxy-token",
      table: "analytics_events",
      url: "https://d1.example.com/raw",
    })
  })

  it("inherits remote D1 settings when a local definition supplies a partial Cloudflare config", async () => {
    const fetchMock = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => createD1Response([[1, "page-view"]]))
    vi.stubGlobal("fetch", fetchMock)

    const { createDefinitionRuntime } = await import("../src/runtime/definition-local.ts")
    const db = createDefinitionRuntime({
      cloudflare: { binding: "ANALYTICS_DB" },
      name: "analytics",
      relations: defineRelations(analyticsSchema),
      schema: analyticsSchema,
    }, {
      cloudflare: {
        binding: "DEFAULT_DB",
        databaseId: "analytics-d1-id",
        http: { authToken: "proxy-token", url: "https://d1.example.com/raw" },
      },
    })

    await expect(db.select().from(analyticsSchema.analyticsEvents)).resolves.toEqual([{ id: 1, name: "page-view" }])
    expect(fetchMock).toHaveBeenCalledOnce()
    expectD1HttpRequest(fetchMock.mock.calls[0]!, {
      authToken: "proxy-token",
      table: "analytics_events",
      url: "https://d1.example.com/raw",
    })
  })

  it("requires a database id when local D1 HTTP is selected", async () => {
    const { createDefinitionRuntime } = await import("../src/runtime/definition-local.ts")
    const db = createDefinitionRuntime({
      cloudflare: {
        http: {
          authToken: "proxy-token",
          url: "https://d1.example.com/raw",
        },
      },
      connection: { url: "file:.data/analytics.sqlite" },
      name: "analytics",
      relations: defineRelations(analyticsSchema),
      schema: analyticsSchema,
    })

    expect(() => db.run).toThrow("The database \"analytics\" uses D1 HTTP and needs `cloudflare.databaseId` at runtime.")
  })

  it("accepts normalized nested database names", async () => {
    const { defineDatabase } = await import("../src/definition.ts")
    const database = defineDatabase({
      name: "billing/archive",
      schema: {},
    })

    expect(database.name).toBe("billing/archive")

    const { runtimeConfig } = await import("../src/runtime/definition-config.ts")
    expect(runtimeConfig(database).connection?.url).toBe("file:.vitehub/data/database/billing/archive.sqlite.db")
  })

  it("rejects a local fallback when a hosted SQLite URL resolves at runtime", async () => {
    const { createDefinitionRuntime } = await import("../src/runtime/definition-hosted.ts")
    const definition = { name: "analytics", relations: defineRelations(analyticsSchema), schema: analyticsSchema }
    const database = createDefinitionRuntime(definition, { connection: { url: "file:.data/local.db" } })
    expect(() => Reflect.get(database, "$client")).toThrow(expect.objectContaining({ code: "DATABASE_MISSING_CONNECTION" }))
    const remote = createDefinitionRuntime(definition, { connection: { url: "libsql://database.example" } })
    expect(Reflect.get(remote, "$client")).toBeDefined()
  })

  it("uses the definition's active Cloudflare binding in hosted mode", async () => {
    const binding = createFakeD1Binding()
    setActiveCloudflareEnv({ DB_ANALYTICS: binding })

    const { createDefinitionRuntime } = await import("../src/runtime/definition-hosted.ts")
    const database = createDefinitionRuntime({
      cloudflare: { binding: "DB_ANALYTICS" },
      name: "analytics",
      relations: defineRelations(analyticsSchema),
      schema: analyticsSchema,
    })

    expect((database as { $client?: unknown }).$client).toBe(binding)
  })

  it("bundles the hosted definition runtime without Node filesystem imports", async () => {
    const result = await build({
      bundle: true,
      conditions: ["vitehub-hosted", "workerd", "worker", "browser", "default"],
      external: ["node:async_hooks"],
      format: "esm",
      platform: "neutral",
      stdin: {
        contents: 'import { defineDatabase } from "@vite-hub/database"; import { createDefinitionRuntime } from "#vitehub/database/definition-runtime"; export const database = createDefinitionRuntime(defineDatabase({ schema: {} }))',
        resolveDir: join(import.meta.dirname, ".."),
        sourcefile: "hosted-database-definition.ts",
      },
      write: false,
    })
    const output = result.outputFiles[0]!.text

    expect(output).toContain("a Cloudflare D1 binding, D1 HTTP configuration, or a remote libSQL URL")
    expect(output).not.toContain("node:fs")
    expect(output).not.toContain("node:path")
  })

  it("reads omitted definition options without opening the hosted database", async () => {
    const script = [
      "import { defineDatabase } from './dist/index.js'",
      "const database = defineDatabase({ cloudflare: { binding: 'DB' }, schema: {} })",
      "if (database.connection !== undefined) throw new Error('Expected an omitted connection')",
    ].join(";")

    await expect(execFileAsync(process.execPath, [
      "--conditions=vitehub-hosted",
      "--input-type=module",
      "-e",
      script,
    ], { cwd: process.cwd() })).resolves.toBeDefined()
  })
})

describe("hosted drizzle runtime", () => {
  it("defers hosted URL validation until the database is used", async () => {
    const { createHostedDrizzleDb } = await import("../src/runtime/hosted.ts")

    const db = createHostedDrizzleDb({
      connection: {
        url: "file:.data/database.sqlite",
      },
      dialect: "sqlite",
      generatedSchemaFile: ".vitehub/database/schema/default.ts",
      migrationsDir: "src/database/migrations",
      mode: "default",
      name: "default",
      orm: "drizzle",
    }, defineRelations(defaultSchema))

    expect(() => db.run).toThrow("The database \"default\" has no connection. It needs an active Cloudflare D1 binding, `cloudflare.http` with `cloudflare.databaseId`, or a remote libSQL URL")
  })

  it("rejects non-libsql remote schemes in hosted mode", async () => {
    const { createHostedDrizzleDb } = await import("../src/runtime/hosted.ts")

    const db = createHostedDrizzleDb({
      connection: {
        url: "postgres://database.example.com/app",
      },
      dialect: "sqlite",
      generatedSchemaFile: ".vitehub/database/schema/default.ts",
      migrationsDir: "src/database/migrations",
      mode: "default",
      name: "default",
      orm: "drizzle",
    }, defineRelations(defaultSchema))

    expect(() => db.run).toThrow("The database \"default\" has no connection. It needs an active Cloudflare D1 binding, `cloudflare.http` with `cloudflare.databaseId`, or a remote libSQL URL")
  })

  it("uses the active Cloudflare binding when hosted outputs run on Cloudflare", async () => {
    const binding = createFakeD1Binding()
    setActiveCloudflareEnv({ DB_ANALYTICS: binding })

    const { createHostedDrizzleDb } = await import("../src/runtime/hosted.ts")
    const db = createHostedDrizzleDb({
      cloudflare: {
        binding: "DB_ANALYTICS",
        databaseId: "analytics-d1-id",
        http: true,
        migrationsDir: "src/database/analytics/migrations",
      },
      dialect: "sqlite",
      generatedSchemaFile: ".vitehub/database/schema/analytics.ts",
      migrationsDir: "src/database/analytics/migrations",
      mode: "named",
      name: "analytics",
      orm: "drizzle",
    }, defineRelations(analyticsSchema))

    expect((db as { $client?: unknown }).$client).toBe(binding)
  })

  it("queries configured Cloudflare D1 over authenticated HTTP", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account-id")
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "api-token")
    const fetchMock = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => createD1Response([[1, "page-view"]]))
    vi.stubGlobal("fetch", fetchMock)

    const { db } = await createHostedAnalyticsDb()
    await expect(db.select().from(analyticsSchema.analyticsEvents)).resolves.toEqual([{ id: 1, name: "page-view" }])
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, request] = fetchMock.mock.calls[0]!
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/account-id/d1/database/analytics-d1-id/raw")
    expect(request).toMatchObject({
      headers: {
        Authorization: "Bearer api-token",
        "Content-Type": "application/json",
      },
      method: "POST",
    })
    expect(JSON.parse(String(request?.body))).toMatchObject({ params: [], sql: expect.stringContaining("analytics_events") })
  })

  it("maps all, get, and run results through the D1 raw transport", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account-id")
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "api-token")
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createD1Response([[1, "page-view"]]))
      .mockResolvedValueOnce(createD1Response([[2, "download"]]))
      .mockResolvedValueOnce(createD1Response([]))
    vi.stubGlobal("fetch", fetchMock)

    const { db } = await createHostedAnalyticsDb()
    await expect(db.select().from(analyticsSchema.analyticsEvents)).resolves.toEqual([{ id: 1, name: "page-view" }])
    await expect(db.select().from(analyticsSchema.analyticsEvents).where(eq(analyticsSchema.analyticsEvents.id, 2)).get()).resolves.toEqual({ id: 2, name: "download" })
    await expect(db.insert(analyticsSchema.analyticsEvents).values({ name: "signup" }).run()).resolves.toEqual({ rows: [] })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("uses an explicitly configured authenticated D1 proxy", async () => {
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cloudflare-token-must-not-be-used")
    const fetchMock = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => createD1Response([[1, "page-view"]]))
    vi.stubGlobal("fetch", fetchMock)

    const { db } = await createHostedAnalyticsDb({
      authToken: "proxy-token",
      url: "https://d1.example.com/raw",
    })
    await db.select().from(analyticsSchema.analyticsEvents)

    const [url, request] = fetchMock.mock.calls[0]!
    expect(url).toBe("https://d1.example.com/raw")
    expect(request?.headers).toMatchObject({ Authorization: "Bearer proxy-token" })
    expect(JSON.stringify(request)).not.toContain("cloudflare-token-must-not-be-used")
  })

  it("preserves a configured libSQL fallback when D1 HTTP is not selected", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const { createHostedDrizzleDb } = await import("../src/runtime/hosted.ts")
    const db = createHostedDrizzleDb({
      cloudflare: {
        binding: "DB_ANALYTICS",
        databaseId: "analytics-d1-id",
        migrationsDir: "server/databases/analytics/migrations",
      },
      connection: { url: "libsql://analytics.example.turso.io" },
      dialect: "sqlite",
      generatedSchemaFile: ".vitehub/database/schema/analytics.ts",
      migrationsDir: "server/databases/analytics/migrations",
      mode: "named",
      name: "analytics",
      orm: "drizzle",
    }, defineRelations(analyticsSchema))

    expect((db as { $client?: unknown }).$client).toBeDefined()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("sends Drizzle batches through one Cloudflare D1 request", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account-id")
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "api-token")
    const fetchMock = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => createD1Response([[1, "first"]], [[2, "second"]]))
    vi.stubGlobal("fetch", fetchMock)

    const { db } = await createHostedAnalyticsDb()
    const batchDb = db as unknown as { batch: (queries: unknown[]) => Promise<unknown[]> }
    await expect(batchDb.batch([
      db.select().from(analyticsSchema.analyticsEvents).where(eq(analyticsSchema.analyticsEvents.id, 1)),
      db.select().from(analyticsSchema.analyticsEvents).where(eq(analyticsSchema.analyticsEvents.id, 2)),
    ])).resolves.toEqual([
      [{ id: 1, name: "first" }],
      [{ id: 2, name: "second" }],
    ])
    const [, request] = fetchMock.mock.calls[0]!
    expect(JSON.parse(String(request?.body))).toMatchObject({
      batch: [
        { params: [1], sql: expect.stringContaining("analytics_events") },
        { params: [2], sql: expect.stringContaining("analytics_events") },
      ],
    })
  })

  it("requires Cloudflare API credentials before D1 HTTP access", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "")
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "")
    const { db } = await createHostedAnalyticsDb()
    expect(() => db.run).toThrow("The database \"analytics\" uses D1 HTTP and needs the `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` environment variables at runtime.")
  })

  it("requires both configured proxy values without falling back to Cloudflare credentials", async () => {
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cloudflare-token")
    const { db } = await createHostedAnalyticsDb({ authToken: "", url: "https://d1.example.com/raw" })
    expect(() => db.run).toThrow("needs `cloudflare.http.url` and `cloudflare.http.authToken` at runtime")
  })

  it("rejects malformed and failed D1 responses without exposing credentials", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account-id")
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "secret-api-token")
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("not json", { status: 502 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        errors: [{ message: "permission denied" }],
        success: false,
      }), { headers: { "Content-Type": "application/json" }, status: 403 }))
    vi.stubGlobal("fetch", fetchMock)

    const { db } = await createHostedAnalyticsDb()
    const malformedError = await db.select().from(analyticsSchema.analyticsEvents).then(() => undefined, error => error)
    const deniedError = await db.select().from(analyticsSchema.analyticsEvents).then(() => undefined, error => error)
    expect(malformedError).toMatchObject({
      cause: { message: "Cloudflare D1 request failed with HTTP 502." },
    })
    expect(deniedError).toMatchObject({
      cause: { message: "Cloudflare D1 request failed with HTTP 403: permission denied" },
    })
    expect(JSON.stringify([malformedError, deniedError])).not.toContain("secret-api-token")
  })

  it("rejects per-query errors and mismatched D1 batch results", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account-id")
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "api-token")
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        result: [
          { results: { rows: [[1, "first"]] }, success: true },
          { errors: [{ message: "second query failed" }], success: false },
        ],
        success: true,
      }), { headers: { "Content-Type": "application/json" }, status: 200 }))
      .mockResolvedValueOnce(createD1Response([[1, "only-result"]]))
    vi.stubGlobal("fetch", fetchMock)

    const { db } = await createHostedAnalyticsDb()
    const batch = () => (db as unknown as { batch: (queries: unknown[]) => Promise<unknown[]> }).batch([
      db.select().from(analyticsSchema.analyticsEvents).where(eq(analyticsSchema.analyticsEvents.id, 1)),
      db.select().from(analyticsSchema.analyticsEvents).where(eq(analyticsSchema.analyticsEvents.id, 2)),
    ])
    await expect(batch()).rejects.toThrow("Cloudflare D1 query 2 failed with HTTP 200: second query failed")
    await expect(batch()).rejects.toThrow("Cloudflare D1 returned an invalid response shape")
  })

  it.each([
    { label: "missing results", result: { success: true } },
    { label: "missing rows", result: { success: true, results: {} } },
  ])("accepts successful rowless D1 writes with $label", async ({ result }) => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account-id")
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "api-token")
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ result: [result], success: true }), {
      headers: { "Content-Type": "application/json" },
      status: 200,
    })))

    const { db } = await createHostedAnalyticsDb()
    await expect(db.insert(analyticsSchema.analyticsEvents).values({ name: "signup" }).run()).resolves.toEqual({ rows: [] })
  })

  it.each([
    { expected: { code: "DATABASE_D1_REQUEST_FAILED", message: "Cloudflare D1 query 1 failed with HTTP 200." }, label: "missing results", result: { success: true } },
    { expected: { code: "DATABASE_D1_REQUEST_FAILED", message: "Cloudflare D1 query 1 failed with HTTP 200." }, label: "missing rows", result: { success: true, results: {} } },
    { expected: { code: "DATABASE_D1_INVALID_RESPONSE" }, label: "non-array rows", result: { results: { rows: { id: 1 } }, success: true } },
  ])("rejects successful D1 row responses with $label", async ({ expected, result }) => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account-id")
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "api-token")
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ result: [result], success: true }), {
      headers: { "Content-Type": "application/json" },
      status: 200,
    })))

    const { db } = await createHostedAnalyticsDb()
    const error = await db.select().from(analyticsSchema.analyticsEvents).then(() => undefined, error => error)
    expect(error).toMatchObject({ cause: expected })
  })
})
