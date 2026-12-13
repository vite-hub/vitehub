import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadConfigFromFile } from "vite"
import { describe, expect, it, vi } from "vitest"

import { discoverSync, hubSync, renderSyncHandler, renderSyncTypes } from "../src/vite.ts"

import type { UserConfig } from "vite"

vi.mock("vite", async importOriginal => {
  const vite = await importOriginal<typeof import("vite")>()
  return { ...vite, loadConfigFromFile: vi.fn(vite.loadConfigFromFile) }
})

function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "vitehub-sync-"))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const imports = { runtime: "vite-hub/sync/runtime", operations: "vite-hub/sync/operations", database: "vite-hub/sync/database", databases: "@vite-hub/database/runtime/registry", auth: "vite-hub/auth/server" }

async function configure(root: string, options: Parameters<typeof hubSync>[0] = {}) {
  const plugin = hubSync(options)
  const config: UserConfig = { root }
  const handler = plugin.config
  if (!handler || typeof handler !== "object") throw new TypeError("Expected a config hook object.")
  await handler.handler.call({} as never, config, { command: "build", mode: "production" })
  return { plugin, config }
}

describe("discoverSync", () => {
  it("finds server/sync/<name> files, sorted, without declarations", () => {
    const root = app({ "server/sync/todos.ts": "", "server/sync/shopping-list.mjs": "", "server/sync/types.d.ts": "", "server/sync/nested/x.ts": "" })
    expect(discoverSync(root).map(definition => definition.name)).toEqual(["shopping-list", "todos"])
    expect(discoverSync(app({}))).toEqual([])
  })

  it("skips declaration, test, and spec files, and uppercase extensions", () => {
    const root = app({ "server/sync/todos.ts": "", "server/sync/a.d.mts": "", "server/sync/todos.test.ts": "", "server/sync/todos.spec.mjs": "", "server/sync/Upper.TS": "" })
    expect(discoverSync(root).map(definition => definition.name)).toEqual(["todos"])
  })

  it("rejects names that are not a route segment, and duplicates", () => {
    expect(() => discoverSync(app({ "server/sync/My Todos.ts": "" }))).toThrow(expect.objectContaining({ code: "SYNC_INVALID_NAME" }))
    expect(() => discoverSync(app({ "server/sync/todos.ts": "", "server/sync/todos.mjs": "" }))).toThrow("Two files define the Sync name \"todos\"")
  })
})

describe("renderSyncHandler", () => {
  it("passes the default or only Database, and the session only with Auth", () => {
    const definitions = [{ name: "todos", file: "/app/server/sync/todos.ts" }]
    const bare = renderSyncHandler(definitions, { imports })
    expect(bare).toContain("import { useDatabase } from \"@vite-hub/database/runtime/registry\"")
    expect(bare).toContain("db: () => useDatabase().db")
    expect(bare).toContain("import sync0 from \"/app/server/sync/todos.ts\"")
    expect(bare).toContain("definitions: { \"todos\": sync0 }")
    expect(bare).not.toContain("useAuth")
    expect(renderSyncHandler(definitions, { imports, auth: true })).toContain("useAuth(request).api.getSession")
  })

  it("types useSync() names with the default export of each file", () => {
    expect(renderSyncTypes("/app/.vitehub/types/sync.d.ts", [{ name: "todos", file: "/app/server/sync/todos.ts" }])).toContain("\"todos\": typeof import(\"../../server/sync/todos\").default")
  })
})

describe("hubSync", () => {
  it("adds one eager Nitro handler, the types, and the tables", async () => {
    const root = app({ "server/sync/todos.ts": "export default {}\n" })
    const { plugin, config } = await configure(root)
    const nitro: unknown = Reflect.get(config, "nitro")
    expect(Reflect.get(Object(nitro), "handlers")).toEqual(expect.arrayContaining([{ handler: join(root, ".vitehub/nitro/sync/handler.mjs"), lazy: false, route: "/_vitehub/sync/**" }]))
    expect(readFileSync(join(root, ".vitehub/types/sync.d.ts"), "utf8")).toContain("interface ViteHubSyncMap")
    expect(await plugin.vitehub.databases({ projectRoot: root })).toEqual([expect.objectContaining({ dialect: "sqlite", name: "sync", tables: { syncChanges: "vitehub_sync_changes", syncColumns: "vitehub_sync_columns", syncMutations: "vitehub_sync_mutations", syncState: "vitehub_sync_state" } })])
  })

  it("does nothing without server/sync/, and removes old output", async () => {
    const root = app({ ".vitehub/nitro/sync/handler.mjs": "", ".vitehub/types/sync.d.ts": "" })
    const { plugin, config } = await configure(root)
    expect(Reflect.get(config, "nitro")).toBeUndefined()
    expect(existsSync(join(root, ".vitehub/nitro/sync"))).toBe(false)
    expect(existsSync(join(root, ".vitehub/types/sync.d.ts"))).toBe(false)
    expect(await plugin.vitehub.databases({ projectRoot: root })).toEqual([])
  })

  it("fails the build when the Database is off", async () => {
    const root = app({ "server/sync/todos.ts": "export default {}\n" })
    await expect(configure(root, { database: false })).rejects.toMatchObject({ code: "SYNC_NO_DATABASE" })
  })
})

it("contributes SQLite tables to every selected named Database", async () => {
  const root = app({
    "server/sync/a.ts": 'export default { options: { database: "other" } }',
    "server/sync/b.ts": 'export default { options: { database: "second" } }',
  })
  const contributions = await hubSync().vitehub.databases({ projectRoot: root })
  expect(contributions).toEqual([
    expect.objectContaining({ database: "other", dialect: "sqlite" }),
    expect.objectContaining({ database: "second", dialect: "sqlite" }),
  ])
})

it("loads each definition with Vite's log level at error, since a definition is not a Vite config", async () => {
  const root = app({ "server/sync/todos.ts": "export default { options: {} }" })
  vi.mocked(loadConfigFromFile).mockClear()
  await hubSync().vitehub.databases({ projectRoot: root })
  expect(vi.mocked(loadConfigFromFile).mock.calls.map(call => [call[1], call[3]])).toEqual([[join(root, "server/sync/todos.ts"), "error"]])
})

it("keeps the default contribution alongside a named Database", async () => {
  const root = app({
    "server/sync/a.ts": 'export default { options: {} }',
    "server/sync/b.ts": 'export default { options: { database: "other" } }',
  })
  const contributions = await hubSync().vitehub.databases({ projectRoot: root })
  expect(contributions).toEqual([
    expect.objectContaining({ dialect: "sqlite" }),
    expect.objectContaining({ database: "other", dialect: "sqlite" }),
  ])
  expect(contributions[0]).not.toHaveProperty("database")
})
