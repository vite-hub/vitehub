import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { integer, pgTable } from "drizzle-orm/pg-core"
import { loadOptions } from "nitro/builder"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createRuntimeEnvConfigValue } from "../src/config-value.ts"
import { defineDatabase } from "../src/definition.ts"
import { closePostgresClients, createDriverPostgresDatabase } from "../src/runtime/postgres-database.ts"
import { hubDatabase as hubDatabaseVite } from "../src/vite.ts"
import { setupNuxtDatabase } from "./support/nuxt.ts"
import { packageRoot, tempDir, writeProjectFile } from "./support/temp.ts"
import { stubWorkerRuntime } from "./support/worker.ts"

import type { AnyRelations } from "drizzle-orm"
import type { PostgresDriverConnect, PostgresDrizzle } from "../src/runtime/postgres-database.ts"

const notes = pgTable("notes", { id: integer("id").primaryKey() })

afterEach(async () => {
  await closePostgresClients()
  vi.unstubAllEnvs()
})

function fakeDriver() {
  const opened: string[] = []
  const ended: string[] = []
  const connect: PostgresDriverConnect = <TRelations extends AnyRelations>({ url }: { url?: string }) => {
    opened.push(url ?? "env")
    const db = { $client: { url } } as unknown as PostgresDrizzle<TRelations>
    return { db, end: async () => { ended.push(url ?? "env") } }
  }
  return { connect, ended, opened }
}

describe("closePostgresClients", () => {
  it("ends each shared client once, read replicas included", async () => {
    const driver = fakeDriver()
    const primary = createDriverPostgresDatabase(driver.connect, defineDatabase({
      connection: { replicas: ["postgres://replica-1/app", "postgres://replica-2/app"], url: "postgres://primary/app" },
      dialect: "postgresql",
      schema: { notes },
    }), { binding: "HYPERDRIVE" })
    const named = createDriverPostgresDatabase(driver.connect, defineDatabase({
      connection: { url: "postgres://analytics/app" },
      dialect: "postgresql",
      name: "analytics",
      schema: { notes },
    }), { binding: "HYPERDRIVE" })
    Reflect.get(primary, "$client")
    Reflect.get(named, "$client")
    expect(driver.opened).toEqual(["postgres://primary/app", "postgres://replica-1/app", "postgres://replica-2/app", "postgres://analytics/app"])

    await Promise.all([closePostgresClients(), closePostgresClients()])
    await closePostgresClients()
    expect(driver.ended.sort()).toEqual(["postgres://analytics/app", "postgres://primary/app", "postgres://replica-1/app", "postgres://replica-2/app"])
  })

  it("shares the Node pool across development requests with Cloudflare bindings (#8464)", async () => {
    const driver = fakeDriver()
    const db = createDriverPostgresDatabase(driver.connect, defineDatabase({
      connection: { url: "postgres://primary/app" },
      dialect: "postgresql",
      schema: { notes },
    }), { binding: "HYPERDRIVE" })
    const request = () => runWithActiveCloudflareEnv({}, () => Reflect.get(db, "$client"))

    const bound = () => runWithActiveCloudflareEnv({ HYPERDRIVE: { connectionString: "postgres://hyperdrive/app" } }, () => Reflect.get(db, "$client"))
    const primary = request()
    const override = bound()
    expect(override).not.toBe(primary)
    expect(request()).toBe(primary)
    expect(bound()).toBe(override)
    expect(driver.opened).toEqual(["postgres://primary/app", "postgres://hyperdrive/app"])
    expect(driver.ended).toEqual([])
    await closePostgresClients()
    expect(driver.ended).toEqual(driver.opened)
  })

  it("opens no client for a Database that was never used, nor for a Cloudflare request", async () => {
    stubWorkerRuntime()
    const driver = fakeDriver()
    const db = createDriverPostgresDatabase(driver.connect, defineDatabase({
      connection: { url: "postgres://primary/app" },
      dialect: "postgresql",
      schema: { notes },
    }), { binding: "HYPERDRIVE" })
    runWithActiveCloudflareEnv({ HYPERDRIVE: { connectionString: "postgres://hyperdrive/app" } }, () => Reflect.get(db, "$client"))
    expect(driver.opened).toEqual(["postgres://hyperdrive/app"])

    await closePostgresClients()
    expect(driver.opened).toEqual(["postgres://hyperdrive/app"])
    expect(driver.ended).toEqual([])
  })

  it("waits for a client that a new URL replaced, and ends it once", async () => {
    const driver = fakeDriver()
    let finishFirst!: () => void
    const connect: PostgresDriverConnect = (options) => {
      const client = driver.connect(options)
      if (options.url !== "postgres://first/app") return client
      return { ...client, end: () => new Promise<void>(resolve => finishFirst = () => resolve(client.end() as undefined)) }
    }
    vi.stubEnv("SHUTDOWN_TEST_URL", "postgres://first/app")
    const db = createDriverPostgresDatabase(connect, defineDatabase({
      connection: { url: createRuntimeEnvConfigValue(["SHUTDOWN_TEST_URL"]) },
      dialect: "postgresql",
      schema: { notes },
    }), { binding: "HYPERDRIVE" })
    Reflect.get(db, "$client")
    vi.stubEnv("SHUTDOWN_TEST_URL", "postgres://second/app")
    Reflect.get(db, "$client")
    expect(driver.opened).toEqual(["postgres://first/app", "postgres://second/app"])

    let closed = false
    const closing = closePostgresClients().then(() => closed = true)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(driver.ended).toEqual(["postgres://second/app"])
    expect(closed).toBe(false)
    finishFirst()
    await closing
    expect(driver.ended.sort()).toEqual(["postgres://first/app", "postgres://second/app"])
  })
})

async function createPostgresProject() {
  const root = await tempDir(".vitest-postgres-shutdown-", packageRoot)
  await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}')
  await writeProjectFile(join(root, "server/databases/default.ts"), [
    'import { defineDatabase } from "@vite-hub/database"',
    'import { integer, pgTable } from "drizzle-orm/pg-core"',
    "export default defineDatabase({",
    '  connection: { url: process.env.SHUTDOWN_TEST_DATABASE_URL },',
    '  dialect: "postgresql",',
    '  schema: { notes: pgTable("notes", { id: integer("id").primaryKey() }) },',
    "})",
  ])
  return root
}

const isShutdownPlugin = (plugin: string) => /runtime[\\/]postgres-shutdown\.(?:js|ts)$/.test(plugin)

describe("the Postgres shutdown plugin", () => {
  it("is in long-running Node and Bun builds of the Vite integration only", async () => {
    const root = await createPostgresProject()
    const setup = async (preset: string, dev = false) => {
      const nitroOptions = await loadOptions({ compatibilityDate: "2026-10-01", dev, preset, rootDir: root })
      const plugin = hubDatabaseVite({ migrateOnStart: false })
      await (plugin.configResolved as (config: unknown) => Promise<void>)({ command: "build", plugins: [], root })
      plugin.nitro.setup({ hooks: { hook: () => {} }, options: nitroOptions })
      return nitroOptions.plugins.filter(isShutdownPlugin)
    }
    for (const preset of ["node-server", "render-com", "node-cluster", "bun"])
      expect(await setup(preset), preset).toHaveLength(1)
    expect(await setup("node-server", true)).toEqual([])
    for (const preset of ["nitro-prerender", "vercel", "netlify", "aws-lambda", "cloudflare-module"])
      expect(await setup(preset), preset).toEqual([])
  })

  it("is in Nuxt builds on the Node host, not in Nuxt builds for serverless hosts", async () => {
    const root = await createPostgresProject()
    const build = async (preset: string) => {
      const nuxt = await setupNuxtDatabase({ buildDir: join(root, ".nuxt"), dev: false, nitro: {}, rootDir: root }, { migrateOnStart: false })
      const config = await nuxt.runNitroConfig<Record<string, unknown> & { alias: Record<string, string>, plugins?: string[] }>({ alias: {} })
      const nitroOptions = await loadOptions({ compatibilityDate: "2026-10-01", plugins: config.plugins, preset, rootDir: root })
      for (const module of Array.isArray(config.modules) ? config.modules : []) {
        if (typeof module === "function") await module({ hooks: { hook: () => {} }, options: nitroOptions })
      }
      return (nitroOptions.plugins ?? []).filter(isShutdownPlugin)
    }
    expect(await build("node-server")).toHaveLength(1)
    expect(await build("render-com")).toHaveLength(1)
    expect(await build("nitro-prerender")).toEqual([])
    expect(await build("netlify")).toEqual([])
    expect(await build("aws-lambda")).toEqual([])
  })
})
