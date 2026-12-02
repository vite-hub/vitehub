import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { afterEach, describe, expect, it, vi } from "vitest"
import { resolveConfig } from "vite"

import { setResolvedFeatureOptions } from "@vite-hub/internal/build/vite"

import { vitehub } from "../src/index.ts"
import { runCli } from "./support/content-cms.ts"

import type { PluginOption } from "vite"

const roots: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function project(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-d1-default-"))
  roots.push(root)
  await Promise.all(Object.entries({
    "package.json": JSON.stringify({ name: "ocean-app", private: true, type: "module" }),
    "src/server.ts": "export default { fetch: () => new Response('ok') }\n",
    ...files,
  }).map(async ([file, content]) => {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), content)
  }))
  return root
}

async function plannedD1(root: string, plugins: PluginOption[]) {
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    return Response.json({ result: new URL(url).pathname.endsWith("/r2/buckets") ? { buckets: [] } : [], success: true })
  })
  process.env.CLOUDFLARE_ACCOUNT_ID = "account"
  process.env.CLOUDFLARE_API_TOKEN = "token"
  try {
    const result = await runCli(root, plugins, ["provision", "run", "--host", "cloudflare", "--dry-run", "--json"])
    expect(result.stderr).toBe("")
    expect(result.exitCode).toBe(0)
    const plan = JSON.parse(result.stdout) as { actions?: Array<{ kind: string, name: string }> }
    return (plan.actions ?? []).filter(action => action.kind === "cloudflare-d1").map(action => action.name)
  }
  finally {
    delete process.env.CLOUDFLARE_ACCOUNT_ID
    delete process.env.CLOUDFLARE_API_TOKEN
  }
}

const sqliteDefinition = "import { defineDatabase } from 'vite-hub/database'\nexport default defineDatabase({ schema: {} })\n"

async function build(root: string, plugins: PluginOption[], nitroOptions = {}) {
  const { createBuilder } = await import("vite")
  const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => PluginOption }
  const builder = await createBuilder({ root, plugins: [plugins, nitro()], nitro: nitroOptions, logLevel: "silent" })
  await builder.buildApp()
  return JSON.parse(await readFile(join(root, ".output/server/wrangler.json"), "utf8")) as { d1_databases: Array<{ binding: string, database_name: string, database_id?: string, migrations_dir: string, migrations_table?: string }> }
}

describe("Cloudflare Database without a D1 name", () => {
  it("provisions a D1 database named after the app", async () => {
    const root = await project({ "server/databases/default.ts": sqliteDefinition })
    expect(await plannedD1(root, vitehub({ host: "cloudflare", env: false, database: true }))).toEqual(["ocean-app-db"])
  }, 60_000)

  it("uses the vitehub name when it is set", async () => {
    const root = await project({ "server/databases/default.ts": sqliteDefinition })
    expect(await plannedD1(root, vitehub({ host: "cloudflare", env: false, name: "Shop", database: true }))).toEqual(["shop-db"])
  }, 60_000)

  it.each([
    [undefined, "shop-live-db"],
    ["shop-original", "shop-original-db"],
  ])("uses the linked scope when the app was renamed (resource scope: %s)", async (resourceScope, databaseName) => {
    const root = await project({
      ".vitehub/link.json": JSON.stringify({ schemaVersion: 2, targets: { cloudflare: { project: { name: "shop-live" }, resourceScope } } }),
      "server/databases/default.ts": sqliteDefinition,
    })
    expect(await plannedD1(root, vitehub({ host: "cloudflare", env: false, name: "shop-renamed", database: true }))).toEqual([databaseName])
  }, 60_000)

  it("keeps a complete inline Wrangler binding in discovery and output", async () => {
    const existing = { binding: "DB", database_name: "live-db", database_id: "existing-id" }
    const nitro = { cloudflare: { wrangler: { d1_databases: [existing] } } }
    const root = await project({ "server/databases/default.ts": sqliteDefinition, ".vitehub/provision.json": JSON.stringify({ cloudflare: { d1: { default: "stale-id" } } }) })
    const plugins = () => vitehub({ host: "cloudflare", env: false, database: true })
    expect(await plannedD1(root, [{ name: "existing-d1", config: () => ({ nitro }) }, ...plugins()])).toEqual([])
    expect((await build(root, plugins(), nitro)).d1_databases).toEqual([expect.objectContaining(existing)])
  }, 60_000)

  it("keeps Definition libSQL and gives shared D1 migrations distinct ledgers", async () => {
    const first = "CREATE TABLE customers (id INTEGER);"
    const second = "CREATE TABLE orders (id INTEGER);"
    const root = await project({
      ".vitehub/provision.json": JSON.stringify({ cloudflare: { d1: { customers: "shared-id", orders: "shared-id", remote: "stale-id" } } }),
      "server/databases/customers.ts": sqliteDefinition.replace("schema:", "name: 'customers', schema:"),
      "server/databases/customers/migrations/0000_init.sql": first,
      "server/databases/orders.ts": sqliteDefinition.replace("schema:", "name: 'orders', schema:"),
      "server/databases/orders/migrations/0000_init.sql": second,
      "server/databases/remote.ts": "import { defineDatabase } from 'vite-hub/database'\nexport default defineDatabase({ name: 'remote', connection: { url: 'libsql://example.com' }, schema: {} })\n",
    })
    const plugins = () => vitehub({ host: "cloudflare", env: false, database: true })
    expect(await plannedD1(root, plugins())).toEqual(["ocean-app-db"])
    const { d1_databases: bindings } = await build(root, plugins())
    expect(bindings.map(binding => [binding.binding, binding.database_id])).toEqual([["DB_CUSTOMERS", "shared-id"], ["DB_ORDERS", "shared-id"]])
    const database = new DatabaseSync(":memory:")
    try {
      const applied = new Set<string>()
      for (const binding of bindings) {
        const history = binding.migrations_table ?? "d1_migrations"
        if (applied.has(history)) continue
        database.exec(await readFile(join(root, ".output/server", binding.migrations_dir, "0000_init.sql"), "utf8"))
        applied.add(history)
      }
      expect(database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all()).toEqual([{ name: "customers" }, { name: "orders" }])
    }
    finally {
      database.close()
    }
  }, 60_000)

  it("writes the resolved D1 binding into the Vite Agent journal", async () => {
    const root = await project({
      ".vitehub/provision.json": JSON.stringify({ cloudflare: { d1: { default: "d1-id" } } }),
      "server/databases/default.ts": sqliteDefinition,
    })
    await resolveConfig({ root, plugins: vitehub({ host: "cloudflare", env: false, agent: true, database: { migrateOnDeploy: true } }), logLevel: "silent" }, "build")
    await expect(readFile(join(root, ".vitehub/nitro/agent/invocations.mjs"), "utf8")).resolves.toContain('d1: { binding: "DB",')
  }, 60_000)

  it("names the D1 database of the Database Nuxt module options", async () => {
    const root = await project({ "server/databases/default.ts": sqliteDefinition })
    const nuxtDatabase = { name: "nuxt-database", config: (config: object) => setResolvedFeatureOptions(config, "database", { driver: "cloudflare", nuxtHostResource: true, projectRoot: root }) }
    expect(await plannedD1(root, [nuxtDatabase, ...vitehub({ host: "cloudflare", env: false, database: true })])).toEqual(["ocean-app-db"])
  }, 60_000)

  it("keeps the D1 database that the options or the Definition name", async () => {
    const root = await project({ "server/databases/default.ts": sqliteDefinition })
    expect(await plannedD1(root, vitehub({ host: "cloudflare", env: false, database: { driver: "cloudflare", databaseName: "shop-data" } }))).toEqual(["shop-data"])
    const named = await project({
      "server/databases/default.ts": "import { defineDatabase } from 'vite-hub/database'\nexport default defineDatabase({ cloudflare: { databaseName: 'own-db' }, schema: {} })\n",
    })
    expect(await plannedD1(named, vitehub({ host: "cloudflare", env: false, database: true }))).toEqual(["own-db"])
  }, 60_000)

  it("adds no D1 database for a libSQL connection or Postgres Definitions", async () => {
    const libsql = await project({ "server/databases/default.ts": sqliteDefinition })
    expect(await plannedD1(libsql, vitehub({ host: "cloudflare", env: false, database: { connection: { url: "libsql://shop.turso.io" } } }))).toEqual([])
    const postgres = await project({
      "server/databases/default.ts": "import { defineDatabase } from 'vite-hub/database'\nexport default defineDatabase({ dialect: 'postgresql', schema: {} })\n",
    })
    expect(await plannedD1(postgres, vitehub({ host: "cloudflare", env: false, database: {} }))).toEqual([])
  }, 60_000)
})
