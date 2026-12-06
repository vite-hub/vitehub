import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"

import { afterEach, describe, expect, it, vi } from "vitest"

import { discoverDatabaseDefinitions, readDatabaseDefinitionReplicas, readStaticDatabaseSchema, resolveDBViteConfig } from "../src/config.ts"
import { createRuntimeEnvConfigValue, resolveConfigValue } from "../src/config-value.ts"
import { resolveCloudflareD1Bindings } from "../src/internal/cloudflare.ts"
import { resolveRuntimeCloudflareConfig } from "../src/internal/cloudflare-config.ts"
import { renderDatabaseConfigExpression } from "../src/internal/runtime-config-expression.ts"
import { runtimeConfig } from "../src/runtime/definition-config.ts"

const tempDirs: string[] = []

async function createTempProject() {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-db-config-"))
  tempDirs.push(rootDir)
  return rootDir
}

async function writeDefinition(rootDir: string, path: string, tables = "notes", options: { cloudflare?: string, connection?: string } = {}) {
  const file = join(rootDir, path)
  const name = /(?:^|\/)src\/(.+)\.database\./.exec(path)?.[1]
    ?? /(?:^|\/)server\/databases\/(.+?)(?:\/index)?\.(?:c|m)?[jt]s$/.exec(path)?.[1]
    ?? "default"
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, [
    "import { defineDatabase } from '@vite-hub/database'",
    "import { sqliteTable, text } from 'drizzle-orm/sqlite-core'",
    `const ${tables} = sqliteTable('${tables}', { title: text('title') })`,
    "export default defineDatabase({",
    `  name: ${JSON.stringify(name)},`,
    ...(options.cloudflare !== undefined ? ["  cloudflare: {", options.cloudflare, "  },"] : []),
    ...(options.connection ? ["  connection: {", options.connection, "  },"] : []),
    `  schema: { ${tables} },`,
    "})",
    "",
  ].join("\n"))
  return file
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

describe("discoverDatabaseDefinitions", () => {
  it("discovers the server default database definition", async () => {
    const rootDir = await createTempProject()
    const file = await writeDefinition(rootDir, "server/databases/default.ts")

    expect(discoverDatabaseDefinitions(rootDir)).toEqual([{
      handler: file,
      mode: "default",
      name: "default",
      schemaSources: [{ handler: file, tableNames: ["notes"] }],
      source: "server-databases",
      tableNames: ["notes"],
    }])
  })

  it("keeps an explicitly empty server directory list", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts")
    await writeDefinition(rootDir, "src/analytics.database.ts", "events")

    expect(discoverDatabaseDefinitions(rootDir, { serverDirs: [] }).map(definition => definition.name)).toEqual(["analytics"])
  })

  it("discovers named server database definitions", async () => {
    const rootDir = await createTempProject()
    const analytics = await writeDefinition(rootDir, "server/databases/analytics/index.ts", "events")
    const tenant = await writeDefinition(rootDir, "server/databases/tenant/index.ts", "accounts")

    expect(discoverDatabaseDefinitions(rootDir)).toEqual([
      expect.objectContaining({ handler: analytics, mode: "named", name: "analytics" }),
      expect.objectContaining({ handler: tenant, mode: "named", name: "tenant" }),
    ])
  })

  it("discovers nested named database definitions", async () => {
    const rootDir = await createTempProject()
    const archive = await writeDefinition(rootDir, "server/databases/billing/archive/index.ts", "invoices")

    expect(discoverDatabaseDefinitions(rootDir)).toEqual([
      expect.objectContaining({ handler: archive, mode: "named", name: "billing/archive" }),
    ])
  })

  it("rejects a definition name that does not match its discovered identity", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "server/databases/analytics/index.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "export default defineDatabase({ name: 'default', schema: {} })",
      "",
    ].join("\n"))

    expect(() => discoverDatabaseDefinitions(rootDir)).toThrow(expect.objectContaining({ code: "DATABASE_NAME_MISMATCH", why: expect.stringContaining('must set `name: "analytics"`') }))
  })

  it("decodes a static escaped Definition name", async () => {
    const rootDir = await createTempProject()
    const file = await writeDefinition(rootDir, "server/databases/alpha/index.ts")
    await writeFile(file, String.raw`export default defineDatabase({ name: '\u0061lpha', schema: {} })`)

    expect(discoverDatabaseDefinitions(rootDir)).toEqual([expect.objectContaining({ name: "alpha" })])
  })

  it("selects a parenthesized default-exported Definition over an earlier call", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "src/analytics.database.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "const decoy = defineDatabase({ name: 'wrong', schema: {} })",
      "export default (defineDatabase({ name: 'analytics', schema: {} }))",
      "",
    ].join("\n"))

    expect(discoverDatabaseDefinitions(rootDir)).toEqual([expect.objectContaining({ handler: file, name: "analytics" })])
  })

  it("selects an indirectly default-exported Definition over an earlier call", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "src/analytics.database.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "const decoy = defineDatabase({ name: 'wrong', schema: {} })",
      "const database = defineDatabase({ name: 'analytics', schema: {} })",
      "export default database",
      "",
    ].join("\n"))

    expect(discoverDatabaseDefinitions(rootDir)).toEqual([expect.objectContaining({ handler: file, name: "analytics" })])
  })

  it("selects the indirectly exported binding after an earlier shadowed declaration", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "src/analytics.database.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "{ const database = defineDatabase({ name: 'wrong', schema: {} }) }",
      "let database = defineDatabase({ name: 'analytics', schema: {} })",
      "export default database",
      "",
    ].join("\n"))

    expect(discoverDatabaseDefinitions(rootDir)).toEqual([expect.objectContaining({ handler: file, name: "analytics" })])
  })

  it("ignores export syntax inside comments when selecting the default Definition", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "src/analytics.database.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "const decoy = defineDatabase({ name: 'wrong', schema: {} })",
      "/* ; export default ( */",
      "defineDatabase({ name: 'middle', schema: {} })",
      "export default (defineDatabase({ name: 'analytics', schema: {} }))",
      "",
    ].join("\n"))

    expect(discoverDatabaseDefinitions(rootDir)).toEqual([expect.objectContaining({ handler: file, name: "analytics" })])
  })

  it("preserves prototype-named databases in resolved maps", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "src/__proto__.database.ts")

    const resolved = resolveDBViteConfig(undefined, rootDir)!

    expect(resolved.databaseNames).toEqual(["__proto__"])
    expect(Object.hasOwn(resolved.databases, "__proto__")).toBe(true)
    expect(resolved.databases["__proto__"]?.name).toBe("__proto__")
    expect(Object.hasOwn(resolved.definitionDefaults.cloudflareProjections, "__proto__")).toBe(true)
    expect(Object.hasOwn(resolved.generatedDrizzleConfigFilesByDatabase, "__proto__")).toBe(true)
    expect(Object.hasOwn(resolved.generatedSchemaFilesByDatabase, "__proto__")).toBe(true)
  })

  it("discovers Vite default and suffix database definitions", async () => {
    const rootDir = await createTempProject()
    const analytics = await writeDefinition(rootDir, "src/analytics.database.ts", "events")

    expect(discoverDatabaseDefinitions(rootDir)).toEqual([
      expect.objectContaining({ handler: analytics, mode: "named", name: "analytics", source: "vite-database-suffix" }),
    ])
  })

  it("reads static fallback table names from the exported database definition only", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "server/databases/default.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "import { sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      "const ignored = sqliteTable('ignored', { title: text('title') })",
      "const notes = sqliteTable('notes', { title: text('title') })",
      "const decoy = { schema: { ignored } }",
      "defineDatabase(decoy)",
      "export default defineDatabase({",
      "  schema: { notes },",
      "})",
      "",
    ].join("\n"))

    expect(readStaticDatabaseSchema(file)).toEqual({ complete: true, tableNames: ["notes"] })
  })

  it("discovers the default database beside named databases", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts")
    await writeDefinition(rootDir, "server/databases/analytics/index.ts", "events")

    expect(discoverDatabaseDefinitions(rootDir).map(definition => [definition.name, definition.mode])).toEqual([["analytics", "named"], ["default", "default"]])
    expect(resolveDBViteConfig(undefined, rootDir)?.databases).toMatchObject({
      analytics: { migrationsDir: "server/databases/analytics/migrations" },
      default: { migrationsDir: "server/databases/default/migrations" },
    })
  })

  it("rejects mixing src/database.ts with named databases", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "src/database.ts")
    await writeDefinition(rootDir, "server/databases/analytics/index.ts", "events")

    expect(() => discoverDatabaseDefinitions(rootDir)).toThrow(expect.objectContaining({ code: "DATABASE_MIXED_DEFINITIONS" }))
  })

  it("reads <name>.ts and <name>/index.ts, and keeps the other files of a Database folder out of discovery", async () => {
    const rootDir = await createTempProject()
    const main = await writeDefinition(rootDir, "server/databases/main.ts")
    const blog = await writeDefinition(rootDir, "server/databases/blog/index.ts", "posts")
    await writeFile(join(rootDir, "server/databases/blog/tables.ts"), "export const posts = {}\n")
    await mkdir(join(rootDir, "server/databases/main/migrations"), { recursive: true })
    await writeFile(join(rootDir, "server/databases/main/migrations/0000_init.sql"), "CREATE TABLE notes (title text);\n")

    expect(discoverDatabaseDefinitions(rootDir).map(definition => [definition.name, definition.handler])).toEqual([["blog", blog], ["main", main]])
    expect(resolveDBViteConfig(undefined, rootDir)?.databases.main?.migrationsDir).toBe("server/databases/main/migrations")
  })

  it.each([
    ["server/databases/config.ts", "`server/databases/default.ts` or `server/databases/default/index.ts`"],
    ["server/databases/analytics/config.ts", "`server/databases/analytics.ts` or `server/databases/analytics/index.ts`"],
  ])("names the new file when %s uses the former layout", async (path, form) => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, path)

    expect(() => discoverDatabaseDefinitions(rootDir)).toThrow(expect.objectContaining({ code: "DATABASE_LEGACY_CONFIG_FILE", message: expect.stringContaining(form) }))
  })
})

describe("resolveDBViteConfig", () => {
  it("returns undefined when no database definition exists", async () => {
    const rootDir = await createTempProject()

    expect(resolveDBViteConfig(undefined, rootDir)).toBeUndefined()
  })

  describe("implicit default Database", () => {
    it("resolves one empty default Database with the server/databases migrations directory", async () => {
      const rootDir = await createTempProject()

      const resolved = resolveDBViteConfig(undefined, rootDir, { implicitDefault: true })

      expect(resolved?.databaseNames).toEqual(["default"])
      expect(resolved?.definitions).toEqual([expect.objectContaining({ mode: "default", name: "default", source: "implicit-default", tableNames: [] })])
      expect(resolved?.definitions[0]?.handler).toMatch(/[\\/]runtime[\\/]default-database\.(?:js|ts)$/)
      expect(resolved?.databases.default).toMatchObject({
        connection: { url: "file:.vitehub/data/database/sqlite.db" },
        migrationsDir: "server/databases/default/migrations",
        mode: "default",
        name: "default",
      })
      expect(readStaticDatabaseSchema(resolved!.definitions[0]!.handler)).toEqual({ complete: true, tableNames: [] })
    })

    it("uses database.connection and the first server directory", async () => {
      const rootDir = await createTempProject()

      const resolved = resolveDBViteConfig({ connection: { url: "file:/data/database/sqlite.db" } }, rootDir, {
        implicitDefault: true,
        serverDirs: [join(rootDir, "app/server"), join(rootDir, "layer/server")],
      })

      expect(resolved?.databases.default?.connection?.url).toBe("file:/data/database/sqlite.db")
      expect(resolved?.databases.default?.migrationsDir).toBe("app/server/databases/default/migrations")
    })

    it("keeps the Definitions of an app that defines a Database", async () => {
      const rootDir = await createTempProject()
      const file = await writeDefinition(rootDir, "server/databases/default.ts")

      const resolved = resolveDBViteConfig(undefined, rootDir, { implicitDefault: true })

      expect(resolved?.definitions).toEqual([expect.objectContaining({ handler: file, source: "server-databases", tableNames: ["notes"] })])
      expect(resolved?.databases.default?.migrationsDir).toBe("server/databases/default/migrations")
    })

    it("expresses a Postgres default Database with the database option", async () => {
      const rootDir = await createTempProject()

      const resolved = resolveDBViteConfig({
        cloudflare: { binding: "DB_HYPERDRIVE", hyperdriveId: "hd-1" },
        connection: { max: 4, replicas: ["postgres://replica/app", undefined], url: "postgres://primary/app" },
        dialect: "postgresql",
        driver: "node-postgres",
        migrationsSchema: "app",
      }, rootDir, { implicitDefault: true })

      expect(resolved?.definitions).toEqual([expect.objectContaining({ mode: "default", name: "default", source: "implicit-default", tableNames: [] })])
      expect(resolved?.databases.default).toEqual(expect.objectContaining({
        connection: { url: "postgres://primary/app" },
        dialect: "postgresql",
        driver: "node-postgres",
        hyperdrive: { binding: "DB_HYPERDRIVE", hyperdriveId: "hd-1" },
        migrationsDir: "server/databases/default/migrations",
        migrationsSchema: "app",
      }))
      expect(readDatabaseDefinitionReplicas(resolved!.definitions[0]!.handler)).toBe(1)
      const loaded: unknown = await import(resolved!.definitions[0]!.handler)
      expect(loaded).toMatchObject({ default: {
        cloudflare: { binding: "DB_HYPERDRIVE", hyperdriveId: "hd-1" },
        connection: { max: 4, replicas: ["postgres://replica/app"], url: "postgres://primary/app" },
        dialect: "postgresql",
        driver: "node-postgres",
        migrationsSchema: "app",
        name: "default",
      } })
      expect(readStaticDatabaseSchema(resolved!.definitions[0]!.handler)).toEqual({ complete: true, tableNames: [] })
    })

    it("skips empty environment values in the generated Postgres Definition", async () => {
      const rootDir = await createTempProject()
      vi.stubEnv("VITEHUB_TEST_PRIMARY", "")
      vi.stubEnv("VITEHUB_TEST_SECONDARY", "postgres://secondary/app")
      try {
        const url = createRuntimeEnvConfigValue(["VITEHUB_TEST_PRIMARY", "VITEHUB_TEST_SECONDARY"])
        const resolved = resolveDBViteConfig({ dialect: "postgresql", connection: { url, replicas: [url] } }, rootDir, { implicitDefault: true })!
        const expected = resolveConfigValue(resolved.databases.default?.connection?.url)
        expect(expected).toBe("postgres://secondary/app")
        const loaded: unknown = await import(resolved.definitions[0]!.handler)
        expect(loaded).toMatchObject({ default: { connection: { url: expected, replicas: [expected] } } })
      }
      finally {
        vi.unstubAllEnvs()
      }
    })

    it("resolves a Postgres default Database that sets only the dialect", async () => {
      const rootDir = await createTempProject()

      const resolved = resolveDBViteConfig({ dialect: "postgresql" }, rootDir, { implicitDefault: true })

      expect(resolved?.databases.default).toEqual(expect.objectContaining({ dialect: "postgresql", migrationsDir: "server/databases/default/migrations" }))
      expect(resolved?.databases.default?.driver).toBeUndefined()
    })

    it("lets a Definition file replace the Postgres database option", async () => {
      const rootDir = await createTempProject()
      const file = await writeDefinition(rootDir, "server/databases/default.ts")

      const resolved = resolveDBViteConfig({ dialect: "postgresql", driver: "node-postgres", connection: { url: "postgres://primary/app" } }, rootDir, { implicitDefault: true })

      expect(resolved?.definitions).toEqual([expect.objectContaining({ handler: file, source: "server-databases" })])
      expect(resolved?.databases.default?.dialect).toBe("sqlite")
      expect(resolved?.databases.default?.connection?.url).toBe("file:.vitehub/data/database/sqlite.db")
      expect(resolved?.definitionDefaults.connection).toBeUndefined()
    })

    it("fails for a driver that the dialect does not have", async () => {
      const rootDir = await createTempProject()

      expect(() => resolveDBViteConfig({ dialect: "postgresql", driver: "cloudflare" } as never, rootDir, { implicitDefault: true })).toThrow(expect.objectContaining({ code: "DATABASE_INVALID_DRIVER" }))
      expect(() => resolveDBViteConfig({ driver: "node-postgres" } as never, rootDir, { implicitDefault: true })).toThrow(expect.objectContaining({ code: "DATABASE_UNKNOWN_DRIVER" }))
    })

    it("does not resolve a disabled database", async () => {
      const rootDir = await createTempProject()

      expect(resolveDBViteConfig(false, rootDir, { implicitDefault: true })).toBeUndefined()
      expect(discoverDatabaseDefinitions(rootDir)).toEqual([])
    })
  })

  it("resolves generated files, migrations, and local fallback connection", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts")

    const resolved = resolveDBViteConfig(undefined, rootDir)

    expect(resolved?.databaseNames).toEqual(["default"])
    expect(resolved?.databases.default).toMatchObject({
      connection: { url: "file:.vitehub/data/database/sqlite.db" },
      dialect: "sqlite",
      migrationsDir: "server/databases/default/migrations",
      mode: "default",
      name: "default",
      orm: "drizzle",
    })
    expect(resolved?.generatedDrizzleConfigFilesByDatabase.default).toBe(join(rootDir, ".vitehub/database/drizzle/default.config.ts"))
    expect(resolved?.generatedSchemaFilesByDatabase.default).toBe(join(rootDir, ".vitehub/database/schema/default.ts"))
    expect(resolved?.generatedDrizzleConfigFile).toBe(join(rootDir, ".vitehub/database/drizzle.config.ts"))
    expect(resolved?.definitionDefaults.cloudflareProjections.default?.resource).toBe("inherited")
  })

  it("records dynamic Definition Cloudflare configuration that cannot be resolved statically", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "server/databases/default.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "const cloudflare = { binding: 'APP_DB' }",
      "export default defineDatabase({ cloudflare, schema: {} })",
      "",
    ].join("\n"))

    const resolved = resolveDBViteConfig(undefined, rootDir)

    expect(resolved?.databases.default.cloudflare).toMatchObject({ binding: "DB" })
    expect(resolved?.definitionDefaults.cloudflareProjections.default?.resource).toBe("opaque")
  })

  it("projects dynamic read replication from an identifier-valued Cloudflare config", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "server/databases/default.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "const cloudflare = { readReplication: process.env.READ_REPLICATION === 'true' }",
      "export default defineDatabase({ cloudflare, schema: {} })",
      "",
    ].join("\n"))

    const resolved = resolveDBViteConfig(undefined, rootDir)

    expect(resolved?.definitionDefaults.cloudflareProjections.default).toMatchObject({
      readReplication: "opaque",
    })
  })

  it("does not treat an empty parsed Definition object as unresolvable Cloudflare configuration", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "server/databases/default.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "export default defineDatabase({})",
      "",
    ].join("\n"))

    expect(resolveDBViteConfig(undefined, rootDir)?.definitionDefaults.cloudflareProjections.default?.resource).toBe("inherited")
  })

  it("treats a literal undefined Definition Cloudflare value as omitted", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "server/databases/default.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "export default defineDatabase({ cloudflare: undefined, schema: {} })",
      "",
    ].join("\n"))

    expect(resolveDBViteConfig(undefined, rootDir)?.definitionDefaults.cloudflareProjections.default?.resource).toBe("inherited")
  })

  it.each([
    { literal: String.raw`'\t\n\r\v\f\x20\u0020\u{A0}'`, value: "\t\n\r\v\f  \u00A0" },
    { literal: String.raw`"\\t"`, value: String.raw`\t` },
    { literal: String.raw`'app\'"\\id'`, value: `app'"\\id` },
    { literal: String.raw`"\u{1F4BE}"`, value: "💾" },
    { literal: String.raw`'\uD83D\uDCBE'`, value: "💾" },
    { literal: String.raw`"\0"`, value: "\0" },
    { literal: String.raw`'\z'`, value: "z" },
    { literal: "'app\\\r\nid'", value: "appid" },
  ])("decodes the complete static resource literal $literal", async ({ literal, value }) => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts", "notes", { cloudflare: `databaseId: ${literal}, databaseName: 'application-db',` })
    const resolved = resolveDBViteConfig(undefined, rootDir)!

    expect(resolved.databases.default.cloudflare?.databaseId).toBe(value)
    expect(resolved.definitionDefaults.cloudflareProjections.default?.resource).toBe("configured")
    const bindings = resolveCloudflareD1Bindings(resolved).d1Databases
    expect(bindings).toMatchObject([{ binding: "DB", database_name: "application-db" }])
    if (value.trim()) expect(bindings[0]?.database_id).toBe(value)
    else expect(bindings[0]).not.toHaveProperty("database_id")
  })

  it.each([
    "'",
    String.raw`'application-id"`,
    String.raw`'application-id' + ''`,
    String.raw`'\u00GG'`,
    String.raw`'\u{110000}'`,
    String.raw`'\01'`,
    String.raw`"\8"`,
  ])("keeps an invalid or dynamic resource literal %s opaque", async (literal) => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts", "notes", { cloudflare: `databaseId: ${literal}, databaseName: 'application-db',` })

    expect(resolveDBViteConfig(undefined, rootDir)?.definitionDefaults.cloudflareProjections.default?.resource).toBe("opaque")
  })

  it.each([
    { expression: String.raw`process.env.VITEHUB_TEST_ESCAPED_D1_ID || '\x20'`, value: " " },
    { expression: String.raw`env({ source: env.source('VITEHUB_TEST_ESCAPED_D1_\u0049D'), default: "\t" })`, value: "\t" },
  ])("decodes escaped Env sources and defaults in $expression", async ({ expression, value }) => {
    const rootDir = await createTempProject()
    const originalId = process.env.VITEHUB_TEST_ESCAPED_D1_ID
    delete process.env.VITEHUB_TEST_ESCAPED_D1_ID
    try {
      await writeDefinition(rootDir, "server/databases/default.ts", "notes", { cloudflare: `databaseId: ${expression}, databaseName: 'application-db',` })
      const resolved = resolveDBViteConfig(undefined, rootDir)!
      const databaseId = resolved.databases.default.cloudflare?.databaseId

      expect(resolveConfigValue(databaseId)).toBe(value)
      expect(resolved.definitionDefaults.cloudflareProjections.default?.binding).toBe("DB")
      const bindings = resolveCloudflareD1Bindings(resolved).d1Databases
      expect(bindings).toMatchObject([{ binding: "DB", database_name: "application-db" }])
      expect(bindings[0]).not.toHaveProperty("database_id")
      process.env.VITEHUB_TEST_ESCAPED_D1_ID = "runtime-id"
      expect(resolveConfigValue(databaseId)).toBe("runtime-id")
    }
    finally {
      if (originalId === undefined) delete process.env.VITEHUB_TEST_ESCAPED_D1_ID
      else process.env.VITEHUB_TEST_ESCAPED_D1_ID = originalId
    }
  })

  it("recognizes a static computed Definition Cloudflare property", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "server/databases/default.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "const cloudflare = { binding: 'APP_DB' }",
      "export default defineDatabase({ ['cloudflare']: cloudflare, schema: {} })",
      "",
    ].join("\n"))

    expect(resolveDBViteConfig(undefined, rootDir)?.definitionDefaults.cloudflareProjections.default?.resource).toBe("opaque")
  })

  it.each(["1", "0x1", "0b1", "1e0", "1_000", "1n", "0x1n", "0b1n", "1_000n"])("retains bindings when a trailing numeric computed spread cannot override cloudflare (%s)", async (key) => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        `export default defineDatabase({ name: '${name}', cloudflare: { binding: 'DB_SHARED', ...{ [${key}]: true } }, schema: {} })`,
        "",
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).toThrow(expect.objectContaining({ code: "DATABASE_BINDING_CONFLICT" }))
  })

  it("recognizes a configured Definition Cloudflare property after an undefined one", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "server/databases/default.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "const cloudflare = { binding: 'APP_DB' }",
      "export default defineDatabase({ cloudflare: undefined, cloudflare, schema: {} })",
      "",
    ].join("\n"))

    expect(resolveDBViteConfig(undefined, rootDir)?.definitionDefaults.cloudflareProjections.default?.resource).toBe("opaque")
  })

  it("treats a final undefined Definition Cloudflare property as omitted", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "server/databases/default.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "const cloudflare = { binding: 'APP_DB' }",
      "export default defineDatabase({ cloudflare, cloudflare: undefined, schema: {} })",
      "",
    ].join("\n"))

    expect(resolveDBViteConfig(undefined, rootDir)?.definitionDefaults.cloudflareProjections.default?.resource).toBe("inherited")
  })

  it("resolves named database defaults from definition locations", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/analytics/index.ts", "events")

    const resolved = resolveDBViteConfig(undefined, rootDir)

    expect(resolved?.databases.analytics).toMatchObject({
      connection: { url: "file:.vitehub/data/database/analytics.sqlite.db" },
      migrationsDir: "server/databases/analytics/migrations",
      mode: "named",
    })
  })

  it("rejects named databases whose default D1 bindings collide", async () => {
    const rootDir = await createTempProject()
    const cloudflare = "    databaseId: 'database-id',\n    databaseName: 'database',"
    await writeDefinition(rootDir, "server/databases/foo-bar/index.ts", "events", { cloudflare })
    await writeDefinition(rootDir, "server/databases/foo_bar/index.ts", "accounts", { cloudflare })

    expect(() => resolveDBViteConfig(undefined, rootDir)).toThrow(expect.objectContaining({
      code: "DATABASE_BINDING_CONFLICT",
      message: expect.stringContaining('use the same Cloudflare D1 binding "DB_FOO_BAR"'),
    }))
  })

  it("does not compare PostgreSQL Definitions as native D1 bindings", async () => {
    const rootDir = await createTempProject()
    const postgresFile = join(rootDir, "server/databases/foo-bar/index.ts")
    await mkdir(dirname(postgresFile), { recursive: true })
    await writeFile(postgresFile, [
      "import { defineDatabase } from '@vite-hub/database'",
      "export default defineDatabase({ name: 'foo-bar', dialect: 'postgresql', connection: { url: 'postgres://localhost/db' }, cloudflare: { binding: 'DB_FOO_BAR' }, schema: {} })",
      "",
    ].join("\n"))
    await writeDefinition(rootDir, "server/databases/foo_bar/index.ts", "accounts")

    expect(() => resolveDBViteConfig(undefined, rootDir)).not.toThrow()
  })

  it("reads a Postgres URL from a chain of environment variables", async () => {
    const rootDir = await createTempProject()
    const file = join(rootDir, "server/databases/default/index.ts")
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, [
      "import { defineDatabase } from '@vite-hub/database'",
      "export default defineDatabase({ dialect: 'postgresql', connection: { url: process.env.POSTGRES_URL || process.env.POSTGRESQL_URL || process.env.DATABASE_URL }, schema: {} })",
      "",
    ].join("\n"))

    const url = resolveDBViteConfig(undefined, rootDir)!.databases.default!.connection?.url
    expect(resolveConfigValue(url, { DATABASE_URL: "postgres://third" })).toBe("postgres://third")
    expect(resolveConfigValue(url, { POSTGRESQL_URL: "postgres://second", DATABASE_URL: "postgres://third" })).toBe("postgres://second")
  })

  it.each(["reference", "spread"] as const)("does not check opaque %s resources as native D1 bindings", async (form) => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        `const cloudflare = { databaseId: '${name}-id', databaseName: '${name}-db', http: true }`,
        `export default defineDatabase({ name: '${name}', cloudflare: ${form === "reference" ? "cloudflare" : "{ ...cloudflare }"}, schema: {} })`,
      ].join("\n"))
    }

    const resolved = resolveDBViteConfig(undefined, rootDir)!
    for (const name of resolved.databaseNames) {
      expect(resolved.definitionDefaults.cloudflareProjections[name]?.resource).toBe("opaque")
      const definition = { cloudflare: { databaseId: `${name}-id`, databaseName: `${name}-db`, http: true as const }, name, schema: {} }
      expect(runtimeConfig(definition, resolved.definitionDefaults).cloudflare?.binding).toBeUndefined()
    }
  })

  it("checks opaque shorthand resource properties that resolve to undefined", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const databaseId = undefined",
        "const databaseName = undefined",
        "const cloudflare = { databaseId, databaseName, binding: 'DB_SHARED' }",
        `export default defineDatabase({ name: '${name}', cloudflare, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).toThrow(/DATABASE_BINDING_CONFLICT|same Cloudflare D1 binding/)
  })

  it("does not check opaque HTTP-only references as native D1 bindings", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const cloudflare = { http: true }",
        `export default defineDatabase({ name: '${name}', cloudflare, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).not.toThrow()
  })

  it("preserves HTTP-only state across repeated sibling spreads", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const http = { http: true }",
        "const first = { ...http }",
        "const second = { ...http }",
        `export default defineDatabase({ name: '${name}', cloudflare: { ...first, ...second, binding: 'DB_SHARED' }, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).not.toThrow()
  })

  it("treats static HTTP configuration objects as HTTP-only", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        `export default defineDatabase({ name: '${name}', cloudflare: { binding: 'DB_SHARED', http: { url: 'https://proxy.example' } }, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).not.toThrow()
  })

  it("allows reused bindings for D1 HTTP Definitions with native identifiers", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        `export default defineDatabase({ name: '${name}', cloudflare: { binding: 'DB_SHARED', databaseId: 'id-${name}', databaseName: '${name}', http: true }, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).not.toThrow()
  })

  it("preserves opaque resource ownership across spreads without resource keys", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const empty = {}",
        "const cloudflare = { databaseId: 'owned-id', databaseName: 'owned-db', binding: 'DB_SHARED', ...empty }",
        `export default defineDatabase({ name: '${name}', cloudflare, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).not.toThrow()
  })

  it("checks opaque HTTP configs when a later spread disables HTTP", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const native = { http: false }",
        "const cloudflare = { http: true, ...native }",
        `export default defineDatabase({ name: '${name}', cloudflare, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).toThrow(expect.objectContaining({ code: "DATABASE_BINDING_CONFLICT" }))
  })

  it("preserves opaque HTTP state across spreads without an HTTP key", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const empty = {}",
        "const cloudflare = { http: true, ...empty }",
        `export default defineDatabase({ name: '${name}', cloudflare, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).not.toThrow()
  })

  it("does not synthesize a native binding for unresolved opaque resources", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "declare const cloudflare: unknown",
        `export default defineDatabase({ name: '${name}', cloudflare, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).not.toThrow()
  })

  it.each(["reference", "spread"] as const)("checks opaque %s definitions that inherit native D1 resources", async (form) => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const cloudflare = { binding: 'DB_SHARED' }",
        `export default defineDatabase({ name: '${name}', cloudflare: ${form === "reference" ? "cloudflare" : "{ ...cloudflare }"}, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig({ driver: "cloudflare", binding: "DB_SHARED", databaseId: "id", databaseName: "name" }, rootDir))
      .toThrow(/DATABASE_BINDING_CONFLICT|same Cloudflare D1 binding/)
  })

  it("rejects the former \"d1\" driver of the Vite integration", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts")

    expect(() => resolveDBViteConfig({ driver: "d1" } as unknown as Parameters<typeof resolveDBViteConfig>[0], rootDir))
      .toThrow(expect.objectContaining({ code: "DATABASE_UNKNOWN_DRIVER", fix: expect.stringContaining("driver: \"cloudflare\"") }))
  })

  it("checks opaque explicit bindings without an integration binding", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const cloudflare = { binding: 'DB_SHARED', ...{} }",
        `export default defineDatabase({ name: '${name}', cloudflare, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig({ driver: "cloudflare", databaseId: "id", databaseName: "name" }, rootDir))
      .toThrow(/DATABASE_BINDING_CONFLICT|same Cloudflare D1 binding/)
  })

  it("unwraps chained parenthesized TypeScript assertions for opaque bindings", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const cloudflare = ({ binding: 'DB_SHARED' } as CloudflareD1Config | undefined) as CloudflareD1Config",
        `export default defineDatabase({ name: '${name}', cloudflare, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig({ driver: "cloudflare", databaseId: "id", databaseName: "name" }, rootDir))
      .toThrow(/DATABASE_BINDING_CONFLICT|same Cloudflare D1 binding/)
  })

  it("unwraps parenthesized satisfies expressions for opaque bindings", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const shared = ({ binding: 'DB_SHARED' } satisfies CloudflareD1Config)",
        `export default defineDatabase({ name: '${name}', cloudflare: shared, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig({ driver: "cloudflare", databaseId: "id", databaseName: "name" }, rootDir))
      .toThrow(/DATABASE_BINDING_CONFLICT|same Cloudflare D1 binding/)
  })

  it.each([
    "interface Marker { value: string }",
    "type Marker = { value: string }",
    "enum Marker { value }",
    "namespace Marker { export const value = 1 }",
    "declare const marker: string",
    "async function marker() {}",
    "export async function marker() {}",
    "abstract class Marker {}",
    "export abstract class Marker {}",
    "export { cloudflare }",
    "export * from './marker'",
  ])("stops opaque declarations before TypeScript declaration: %s", async (typescriptDeclaration) => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "const cloudflare = { binding: 'DB_SHARED' }",
        typescriptDeclaration,
        `export default defineDatabase({ name: '${name}', cloudflare, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig({ driver: "cloudflare", databaseId: "id", databaseName: "name" }, rootDir))
      .toThrow(/DATABASE_BINDING_CONFLICT|same Cloudflare D1 binding/)
  })

  it("ignores commented opaque declarations when checking ownership", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        "/* const cloudflare = { databaseId: 'commented-id', databaseName: 'commented-name' } */",
        "const cloudflare = { binding: 'DB_SHARED' }",
        `export default defineDatabase({ name: '${name}', cloudflare, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig({ driver: "cloudflare", binding: "DB_SHARED", databaseId: "id", databaseName: "name" }, rootDir))
      .toThrow(/DATABASE_BINDING_CONFLICT|same Cloudflare D1 binding/)
  })

  it("resolves exported opaque declarations", async () => {
    const rootDir = await createTempProject()
    for (const name of ["foo-bar", "foo_bar"]) {
      const file = join(rootDir, "server/databases", name, "index.ts")
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, [
        "import { defineDatabase } from '@vite-hub/database'",
        `export const cloudflare = { databaseId: '${name}-id', databaseName: '${name}-db' }`,
        `export default defineDatabase({ name: '${name}', cloudflare: { ...cloudflare }, schema: {} })`,
      ].join("\n"))
    }

    expect(() => resolveDBViteConfig(undefined, rootDir)).not.toThrow()
  })

  it("resolves default migrations from a forwarded server directory", async () => {
    const rootDir = await createTempProject()
    const serverDir = join(rootDir, "backend")
    await writeDefinition(rootDir, "backend/databases/default.ts")

    const resolved = resolveDBViteConfig(undefined, rootDir, { serverDirs: [serverDir] })

    expect(resolved?.databases.default.migrationsDir).toBe("backend/databases/default/migrations")
  })

  it("uses the integration connection when the definition does not select a host", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts")
    const originalAuthToken = process.env.TURSO_AUTH_TOKEN
    const originalUrl = process.env.TURSO_DATABASE_URL
    delete process.env.TURSO_AUTH_TOKEN
    delete process.env.TURSO_DATABASE_URL

    const connection = {
      authToken: {
        kind: "env-variable" as const,
        source: { kind: "env" as const, name: "TURSO_AUTH_TOKEN" },
      },
      url: {
        kind: "env-variable" as const,
        source: { kind: "env" as const, name: "TURSO_DATABASE_URL" },
      },
    }

    try {
      expect(resolveDBViteConfig({ connection }, rootDir)?.databases.default.connection).toEqual({ ...connection, url: { ...connection.url, default: "file:.vitehub/data/database/sqlite.db" } })
    }
    finally {
      if (typeof originalAuthToken === "undefined") delete process.env.TURSO_AUTH_TOKEN
      else process.env.TURSO_AUTH_TOKEN = originalAuthToken
      if (typeof originalUrl === "undefined") delete process.env.TURSO_DATABASE_URL
      else process.env.TURSO_DATABASE_URL = originalUrl
    }
  })

  it("lets a definition override the integration connection URL", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts", "notes", {
      connection: "    url: 'libsql://definition.example.turso.io',",
    })

    expect(resolveDBViteConfig({
      connection: {
        authToken: "integration-token",
        url: "libsql://integration.example.turso.io",
      },
    }, rootDir)?.databases.default.connection).toEqual({
      authToken: "integration-token",
      url: "libsql://definition.example.turso.io",
    })
  })

  it("preserves an unresolved definition URL over the integration connection", async () => {
    const rootDir = await createTempProject()
    const originalUrl = process.env.ANALYTICS_DATABASE_URL
    delete process.env.ANALYTICS_DATABASE_URL

    try {
      await writeDefinition(rootDir, "server/databases/default.ts", "notes", {
        connection: "    url: process.env.ANALYTICS_DATABASE_URL,",
      })

      expect(resolveDBViteConfig({
        connection: {
          authToken: "integration-token",
          url: "libsql://integration.example.turso.io",
        },
      }, rootDir)?.databases.default.connection).toEqual({
        authToken: "integration-token",
        url: {
          kind: "env-variable",
          source: { kind: "env", name: "ANALYTICS_DATABASE_URL" },
          default: "file:.vitehub/data/database/sqlite.db",
        },
      })
    }
    finally {
      if (typeof originalUrl === "undefined") delete process.env.ANALYTICS_DATABASE_URL
      else process.env.ANALYTICS_DATABASE_URL = originalUrl
    }
  })

  it("preserves an unresolved definition auth token for a remote URL", async () => {
    const rootDir = await createTempProject()
    const originalAuthToken = process.env.TURSO_AUTH_TOKEN
    delete process.env.TURSO_AUTH_TOKEN

    try {
      await writeDefinition(rootDir, "server/databases/default.ts", "notes", {
        connection: [
          "    authToken: process.env.TURSO_AUTH_TOKEN,",
          "    url: 'libsql://definition.example.turso.io',",
        ].join("\n"),
      })

      expect(resolveDBViteConfig(undefined, rootDir)?.databases.default.connection).toEqual({
        authToken: {
          kind: "env-variable",
          source: { kind: "env", name: "TURSO_AUTH_TOKEN" },
        },
        url: "libsql://definition.example.turso.io",
      })
    }
    finally {
      if (typeof originalAuthToken === "undefined") delete process.env.TURSO_AUTH_TOKEN
      else process.env.TURSO_AUTH_TOKEN = originalAuthToken
    }
  })

  it("retains env-only connection declarations when their values are unset", async () => {
    const rootDir = await createTempProject()
    const originalAuthToken = process.env.TURSO_AUTH_TOKEN
    const originalUrl = process.env.TURSO_DATABASE_URL
    delete process.env.TURSO_AUTH_TOKEN
    delete process.env.TURSO_DATABASE_URL

    try {
      await writeDefinition(rootDir, "server/databases/default.ts", "notes", {
        connection: [
          "    authToken: process.env.TURSO_AUTH_TOKEN,",
          "    url: process.env.TURSO_DATABASE_URL,",
        ].join("\n"),
      })

      const config = resolveDBViteConfig(undefined, rootDir)!
      const connection = config.databases.default.connection
      expect(connection).toEqual({
        authToken: { kind: "env-variable", source: { kind: "env", name: "TURSO_AUTH_TOKEN" } },
        url: { kind: "env-variable", source: { kind: "env", name: "TURSO_DATABASE_URL" }, default: "file:.vitehub/data/database/sqlite.db" },
      })
      const expression = renderDatabaseConfigExpression("default", config, "definition")
      const generated = new Function("definition", "resolveRuntimeCloudflareConfig", `return (${expression})`)(
        { connection: { url: undefined } }, resolveRuntimeCloudflareConfig,
      )
      expect(resolveConfigValue(generated.connection.url)).toBe("file:.vitehub/data/database/sqlite.db")
      expect(resolveConfigValue(connection?.url)).toBe("file:.vitehub/data/database/sqlite.db")
      process.env.TURSO_DATABASE_URL = "libsql://runtime.example.turso.io"
      expect(resolveConfigValue(connection?.url)).toBe("libsql://runtime.example.turso.io")
    }
    finally {
      if (typeof originalAuthToken === "undefined") delete process.env.TURSO_AUTH_TOKEN
      else process.env.TURSO_AUTH_TOKEN = originalAuthToken
      if (typeof originalUrl === "undefined") delete process.env.TURSO_DATABASE_URL
      else process.env.TURSO_DATABASE_URL = originalUrl
    }
  })

  it("applies Nuxt D1 options to definitions without Cloudflare settings", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts")

    const resolved = resolveDBViteConfig({
      driver: "cloudflare",
      databaseId: "remote-id",
      databaseName: "remote-name",
      cloudflare: { http: true },
    }, rootDir)

    expect(resolved?.databases.default.cloudflare).toMatchObject({
      databaseId: "remote-id",
      databaseName: "remote-name",
      http: true,
    })
  })

  it("uses Nuxt D1 values as fallbacks for partial Cloudflare definitions", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts", "notes", { cloudflare: "" })

    const resolved = resolveDBViteConfig({
      driver: "cloudflare",
      databaseId: "remote-id",
      databaseName: "remote-name",
      migrationsTable: "__nuxt_migrations",
      previewDatabaseId: "preview-id",
      cloudflare: { http: true },
    }, rootDir)

    expect(resolved?.databases.default.cloudflare).toMatchObject({
      databaseId: "remote-id",
      databaseName: "remote-name",
      http: true,
      migrationsTable: "__nuxt_migrations",
      previewDatabaseId: "preview-id",
    })
  })

  it.each([
    { access: "build", field: "databaseId" },
    { access: "build", field: "databaseName" },
    { access: "definition", field: "databaseId" },
    { access: "definition", field: "databaseName" },
    { access: "registry", field: "databaseId" },
    { access: "registry", field: "databaseName" },
  ] as const)("keeps a one-field $field resource separate from host identifiers in $access configuration", async ({ access, field }) => {
    const rootDir = await createTempProject()
    const resource = field === "databaseId" ? { databaseId: "application-id" } : { databaseName: "application-name" }
    await writeDefinition(rootDir, "server/databases/default.ts", "notes", { cloudflare: `${field}: ${JSON.stringify(resource[field])},` })
    const resolved = resolveDBViteConfig({
      binding: "HOST_DB",
      cloudflare: { http: true },
      databaseId: "host-id",
      databaseName: "host-name",
      driver: "cloudflare",
      previewDatabaseId: "host-preview-id",
    }, rootDir)!
    const definition = { cloudflare: resource, name: "default", schema: {} }
    const config = access === "build" ? resolved.databases.default
      : access === "definition" ? runtimeConfig(definition, resolved.definitionDefaults)
        : Function("definition", "resolveRuntimeCloudflareConfig", `return (${renderDatabaseConfigExpression("default", resolved, "definition")})`)(definition, resolveRuntimeCloudflareConfig)

    expect(config.cloudflare?.databaseId).toBe(resource.databaseId)
    expect(config.cloudflare?.databaseName).toBe(resource.databaseName)
    expect(config.cloudflare?.previewDatabaseId).toBeUndefined()
    if (access !== "build") expect(config.cloudflare?.binding).toBeUndefined()
  })

  it.each([
    { field: "databaseId", provisioned: false },
    { field: "databaseId", provisioned: true },
    { field: "databaseName", provisioned: false },
    { field: "databaseName", provisioned: true },
  ] as const)("preserves configured $field ownership when its runtime Env is absent with provisioned=$provisioned", async ({ field, provisioned }) => {
    const rootDir = await createTempProject()
    const originalValue = process.env.VITEHUB_TEST_OWNED_RESOURCE
    delete process.env.VITEHUB_TEST_OWNED_RESOURCE
    try {
      await writeDefinition(rootDir, "server/databases/default.ts", "notes", { cloudflare: `${field}: process.env.VITEHUB_TEST_OWNED_RESOURCE,` })
      if (provisioned) {
        await mkdir(join(rootDir, ".vitehub"), { recursive: true })
        await writeFile(join(rootDir, ".vitehub/provision.json"), JSON.stringify({ cloudflare: { d1: { default: "application-id" } } }))
      }
      const resolved = resolveDBViteConfig({
        binding: "HOST_DB", cloudflare: { http: true }, databaseId: "host-id", databaseName: "host-name", driver: "cloudflare", previewDatabaseId: "host-preview-id",
      }, rootDir)!
      expect(resolved.definitionDefaults.cloudflareProjections.default?.resource).toBe("configured")
      const expression = renderDatabaseConfigExpression("default", resolved, "definition")
      const configs = () => {
        const definition = { cloudflare: { [field]: process.env.VITEHUB_TEST_OWNED_RESOURCE }, name: "default", schema: {} }
        return [Function("definition", "resolveRuntimeCloudflareConfig", `return (${expression})`)(definition, resolveRuntimeCloudflareConfig), runtimeConfig(definition, resolved.definitionDefaults)]
      }
      for (const config of configs()) {
        expect(resolveConfigValue(config.cloudflare?.databaseId)).toBe(provisioned ? "application-id" : undefined)
        expect(resolveConfigValue(config.cloudflare?.databaseName)).toBeUndefined()
        expect(config.cloudflare?.previewDatabaseId).toBeUndefined()
        expect(config.cloudflare?.binding).toBeUndefined()
        expect(config.cloudflare?.http).toBe(true)
      }
      process.env.VITEHUB_TEST_OWNED_RESOURCE = "runtime-value"
      for (const config of configs()) {
        expect(resolveConfigValue(config.cloudflare?.[field])).toBe("runtime-value")
        expect(config.cloudflare?.previewDatabaseId).toBeUndefined()
      }
    }
    finally {
      if (originalValue === undefined) delete process.env.VITEHUB_TEST_OWNED_RESOURCE
      else process.env.VITEHUB_TEST_OWNED_RESOURCE = originalValue
    }
  })

  it("assigns per-name bindings to inherited D1 resources", async () => {
    const rootDir = await createTempProject()
    for (const name of ["alpha", "beta"]) await writeDefinition(rootDir, `server/databases/${name}/index.ts`)
    const resolved = resolveDBViteConfig({ binding: "HOST_DB", databaseId: "host-id", databaseName: "host-db", driver: "cloudflare" }, rootDir)!

    expect(resolveCloudflareD1Bindings(resolved).d1Databases).toMatchObject([
      { binding: "DB_ALPHA", database_id: "host-id", database_name: "host-db" },
      { binding: "DB_BETA", database_id: "host-id", database_name: "host-db" },
    ])
  })

  it("omits D1 HTTP Definitions from native Wrangler bindings", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/alpha/index.ts", "notes", { cloudflare: "http: true,\n    binding: 'SHARED',\n    databaseId: 'alpha-id',\n    databaseName: 'alpha'," })
    await writeDefinition(rootDir, "server/databases/beta/index.ts", "notes", { cloudflare: "http: true,\n    binding: 'SHARED',\n    databaseId: 'beta-id',\n    databaseName: 'beta'," })

    const resolved = resolveDBViteConfig(undefined, rootDir)!
    expect(resolveCloudflareD1Bindings(resolved).d1Databases).toEqual([])
  })

  it.each(["default", "alpha"] as const)("uses the inferred binding for inherited D1 HTTP with missing Env in %s direct and registry access", async (name) => {
    const rootDir = await createTempProject()
    const originalId = process.env.VITEHUB_TEST_INHERITED_D1_ID
    delete process.env.VITEHUB_TEST_INHERITED_D1_ID
    try {
      await writeDefinition(rootDir, name === "default" ? "server/databases/default.ts" : `server/databases/${name}/index.ts`)
      const resolved = resolveDBViteConfig({
        binding: "HOST_DB",
        cloudflare: { http: true },
        databaseId: { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_INHERITED_D1_ID" } },
        databaseName: "host-db",
        driver: "cloudflare",
      }, rootDir)!
      const definition = { name, schema: {} }
      const expression = renderDatabaseConfigExpression(name, resolved, "definition")
      const registry = Function("definition", "resolveRuntimeCloudflareConfig", `return (${expression})`)(definition, resolveRuntimeCloudflareConfig)
      const direct = runtimeConfig(definition, resolved.definitionDefaults)
      expect(resolved.definitionDefaults.cloudflareProjections[name]?.binding).toBeUndefined()
      for (const config of [registry, direct]) {
        expect(config.cloudflare?.binding).toBe(name === "default" ? "HOST_DB" : "DB_ALPHA")
        expect(config.cloudflare?.databaseName).toBe("host-db")
        expect(config.cloudflare?.http).toBe(true)
        expect(resolveConfigValue(config.cloudflare?.databaseId)).toBeUndefined()
      }
    }
    finally {
      if (originalId === undefined) delete process.env.VITEHUB_TEST_INHERITED_D1_ID
      else process.env.VITEHUB_TEST_INHERITED_D1_ID = originalId
    }
  })

  it("preserves D1 HTTP credentials for a one-field URL override", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts", "notes", { cloudflare: "http: { url: 'https://application-proxy.example/raw' }," })
    const resolved = resolveDBViteConfig({
      cloudflare: { http: { authToken: "host-token", url: "https://host-proxy.example/raw" } },
      databaseId: "host-id",
      databaseName: "host-name",
      driver: "cloudflare",
    }, rootDir)!
    const definition = { cloudflare: { http: { url: "https://application-proxy.example/raw" } }, name: "default", schema: {} }
    const expression = renderDatabaseConfigExpression("default", resolved, "definition")
    const registry = Function("definition", "resolveRuntimeCloudflareConfig", `return (${expression})`)(definition, resolveRuntimeCloudflareConfig)
    for (const config of [resolved.databases.default, runtimeConfig(definition, resolved.definitionDefaults), registry]) {
      expect(config.cloudflare?.http).toEqual({ authToken: "host-token", url: "https://application-proxy.example/raw" })
    }
  })

  it("uses the binding for a name-only Definition after its own resource is provisioned", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts", "notes", { cloudflare: "databaseName: 'application-name'," })
    const provisionState = { cloudflare: { d1: { default: "application-id" } } }
    await mkdir(join(rootDir, ".vitehub"), { recursive: true })
    await writeFile(join(rootDir, ".vitehub/provision.json"), JSON.stringify(provisionState))
    const resolved = resolveDBViteConfig({ binding: "HOST_DB", databaseId: "host-id", databaseName: "host-name", driver: "cloudflare" }, rootDir)!
    const definition = { cloudflare: { databaseName: "application-name" }, name: "default", schema: {} }
    const expression = renderDatabaseConfigExpression("default", resolved, "definition")
    const registry = Function("definition", "resolveRuntimeCloudflareConfig", `return (${expression})`)(definition, resolveRuntimeCloudflareConfig)

    expect(resolved.databases.default?.cloudflare?.databaseId).toBe("application-id")
    expect(resolveCloudflareD1Bindings(resolved, { provisionState }).d1Databases).toMatchObject([{
      binding: "HOST_DB", database_id: "application-id", database_name: "application-name",
    }])
    expect(runtimeConfig(definition, resolved.definitionDefaults).cloudflare?.binding).toBe("HOST_DB")
    expect(registry.cloudflare?.binding).toBe("HOST_DB")
  })

  it("preserves explicit D1 HTTP proxy declarations without resolving their secrets", async () => {
    const rootDir = await createTempProject()
    const originalToken = process.env.D1_HTTP_TOKEN
    const originalUrl = process.env.D1_HTTP_URL
    delete process.env.D1_HTTP_TOKEN
    delete process.env.D1_HTTP_URL

    try {
      await writeDefinition(rootDir, "server/databases/default.ts", "notes", {
        cloudflare: [
          "    databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID,",
          "    http: {",
          "      authToken: process.env.D1_HTTP_TOKEN,",
          "      url: process.env.D1_HTTP_URL,",
          "    },",
        ].join("\n"),
      })

      expect(resolveDBViteConfig(undefined, rootDir)?.databases.default.cloudflare).toMatchObject({
        http: {
          authToken: {
            kind: "env-variable",
            source: { kind: "env", name: "D1_HTTP_TOKEN" },
          },
          url: {
            kind: "env-variable",
            source: { kind: "env", name: "D1_HTTP_URL" },
          },
        },
      })
    }
    finally {
      if (typeof originalToken === "undefined") delete process.env.D1_HTTP_TOKEN
      else process.env.D1_HTTP_TOKEN = originalToken
      if (typeof originalUrl === "undefined") delete process.env.D1_HTTP_URL
      else process.env.D1_HTTP_URL = originalUrl
    }
  })

  it("preserves Runtime Env declarations for D1 HTTP proxy config", async () => {
    const rootDir = await createTempProject()
    await writeDefinition(rootDir, "server/databases/default.ts", "notes", {
      cloudflare: [
        "    databaseId: env({ source: env.source('CLOUDFLARE_D1_DATABASE_ID') }),",
        "    http: {",
        "      authToken: env({ secret: true, source: env.source('D1_HTTP_TOKEN') }),",
        "      url: env({ source: env.source(['D1_HTTP_URL', 'D1_PROXY_URL']) }),",
        "    },",
      ].join("\n"),
    })

    expect(resolveDBViteConfig(undefined, rootDir)?.databases.default.cloudflare).toMatchObject({
      databaseId: {
        kind: "env-variable",
        source: { kind: "env", name: "CLOUDFLARE_D1_DATABASE_ID" },
      },
      http: {
        authToken: {
          kind: "env-variable",
          source: { kind: "env", name: "D1_HTTP_TOKEN" },
        },
        url: {
          kind: "env-variable",
          source: { kind: "env", name: "D1_HTTP_URL", names: ["D1_HTTP_URL", "D1_PROXY_URL"] },
        },
      },
    })
  })
})
