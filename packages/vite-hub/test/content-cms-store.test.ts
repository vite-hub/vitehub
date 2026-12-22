import { readFile, readdir, rm } from "node:fs/promises"
import { delimiter, join } from "node:path"
import { pathToFileURL } from "node:url"

import { build, createServer, resolveConfig, type PluginOption } from "vite"
import { describe, expect, it, vi } from "vitest"

import { vitehub } from "../src/index.ts"
import { contentDefinition, createProject, path, runCli, server, serverBuild, type RunResult } from "./support/content-cms.ts"

function project(extra: Record<string, string> = {}) {
  return createProject({
    "package.json": JSON.stringify({ name: "content-cms-fixture", private: true, type: "module" }),
    ".data/.keep": "",
    "server/databases/default.ts": [
      "import { defineDatabase } from 'vite-hub/database'",
      "export default defineDatabase({ connection: { url: 'file:<root>/.data/content.db' }, schema: {} })",
      "",
    ].join("\n"),
    "server/content.ts": contentDefinition,
    "src/server.ts": server,
    ...extra,
  })
}

function plugins(root: string, options: Record<string, unknown> = {}): PluginOption[] {
  return vitehub({
    host: "node",
    env: false,
    database: true,
    workspace: true,
    blob: { stores: { default: { driver: "fs", base: join(root, ".data/blob") } } },
    ...options,
  })
}

async function plannedCloudflareResources(root: string, pluginOptions: PluginOption[]) {
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    return Response.json({ result: new URL(url).pathname.endsWith("/r2/buckets") ? { buckets: [] } : [], success: true })
  })
  process.env.CLOUDFLARE_ACCOUNT_ID = "account"
  process.env.CLOUDFLARE_API_TOKEN = "token"
  try {
    const result = await runCli(root, pluginOptions, ["provision", "run", "--host", "cloudflare", "--dry-run", "--json"])
    expect(result.exitCode).toBe(0)
    const plan = JSON.parse(result.stdout) as { actions?: Array<{ kind: string, name: string }>, steps?: unknown }
    return plan
  }
  finally {
    delete process.env.CLOUDFLARE_ACCOUNT_ID
    delete process.env.CLOUDFLARE_API_TOKEN
  }
}

describe("Content default store on libSQL", () => {
  it("generates the store for a spread-in collection and uses it in dev and in a build", async () => {
    const root = await project({
      "server/content.ts": contentDefinition
        .replace("export default defineContent({", "const shared = {")
        .replace("})\n", "}\nexport default defineContent({ ...shared, workspace: undefined, store: { workspace: 'site' } })\n"),
    })
    const appPlugins = plugins(root)
    process.env.PATH = `${join(import.meta.dirname, "../node_modules/.bin")}${delimiter}${path}`

    const generate = await runCli(root, appPlugins, ["database", "generate"])
    expect(generate.stderr).toBe("")
    expect(generate.exitCode).toBe(0)
    const migrationsDir = join(root, "server/databases/default/migrations")
    const [migration] = await readdir(migrationsDir)
    expect(migration).toMatch(/^\d{14}_/)
    const sql = await readFile(join(migrationsDir, migration!, "migration.sql"), "utf8")
    expect(sql.match(/CREATE TABLE `\w+`/g)?.toSorted()).toEqual([
      "CREATE TABLE `vitehub_content_sessions`",
      "CREATE TABLE `workspace_history_metadata`",
      "CREATE TABLE `workspace_history_objects`",
      "CREATE TABLE `workspace_history_partitions`",
      "CREATE TABLE `workspace_history_refs`",
      "CREATE TABLE `workspace_history_revisions`",
      "CREATE TABLE `workspace_history_workspaces`",
    ])
    const migrate = await runCli(root, appPlugins, ["database", "migrate"])
    expect(migrate.stderr).toBe("")
    expect(migrate.exitCode).toBe(0)

    const dev = await createServer({ ...serverBuild(root, plugins(root)), server: { middlewareMode: true, watch: null } })
    try {
      const module = await dev.ssrLoadModule(join(root, "src/server.ts")) as { run: (id: string) => Promise<RunResult> }
      await expect(module.run("hello")).resolves.toEqual({
        after: { body: "# hello\n", data: { title: "Post hello" } },
        before: null,
        ids: ["hello"],
        published: [{ change: "add", collection: "posts", id: "hello" }],
      })
    }
    finally {
      await dev.close()
    }

    await build(serverBuild(root, plugins(root)))
    expect(await readFile(join(root, ".vitehub/vite-runtime/workspace/assets/registry.mjs"), "utf8")).toContain("[\"site\"]: createWorkspaceAssets(")
    const output = (await readdir(join(root, "dist"))).find(file => /^server\.m?js$/.test(file))!
    const built = await import(pathToFileURL(join(root, "dist", output)).href) as { run: (id: string) => Promise<RunResult> }
    const result = await built.run("second")
    expect(result.after).toEqual({ body: "# second\n", data: { title: "Post second" } })
    expect(result.ids).toEqual(["hello", "second"])
  }, 120_000)

  it("names the setting to change when a required feature is off", async () => {
    const root = await project()
    await expect(resolveConfig(serverBuild(root, plugins(root, { workspace: false })), "build"))
      .rejects.toThrow("stores its collections in the default store: it needs workspace enabled. Set vitehub({ workspace: true }) in your Vite config.")
    await expect(resolveConfig(serverBuild(root, plugins(root, { blob: false })), "build"))
      .rejects.toThrow("stores its collections in the default store: it needs blob enabled. Set vitehub({ blob: true }) in your Vite config.")
  }, 60_000)

  it("fails when the Database choice is ambiguous and names the store option", async () => {
    const root = await project({
      "server/databases/default.ts": "",
      "server/databases/blog/index.ts": "import { defineDatabase } from 'vite-hub/database'\nexport default defineDatabase({ name: 'blog', schema: {} })\n",
      "server/databases/audit/index.ts": "import { defineDatabase } from 'vite-hub/database'\nexport default defineDatabase({ name: 'audit', schema: {} })\n",
    })
    await rm(join(root, "server/databases/default.ts"))
    await expect(resolveConfig(serverBuild(root, plugins(root)), "build"))
      .rejects.toThrow("it needs one Database, but the app has several and none is named \"default\": \"audit\", \"blog\". Choose one with store: { database: \"audit\" }.")
  }, 60_000)
})

describe("Content default store with only server/content.ts", () => {
  it("plans the same Cloudflare resources as the explicit setup", async () => {
    const zeroConfig = await createProject({
      "package.json": JSON.stringify({ name: "content-cms-zero-config", private: true, type: "module" }),
      "server/content.ts": contentDefinition,
    })
    const explicit = await createProject({
      "package.json": JSON.stringify({ name: "content-cms-zero-config", private: true, type: "module" }),
      "server/content.ts": contentDefinition,
      "server/databases/default.ts": "import { defineDatabase } from 'vite-hub/database'\nexport default defineDatabase({ schema: {} })\n",
    })
    const zeroPlan = await plannedCloudflareResources(zeroConfig, vitehub({ host: "cloudflare", env: false }))
    const explicitPlan = await plannedCloudflareResources(explicit, vitehub({ host: "cloudflare", env: false, database: true, blob: true, workspace: true }))
    expect(zeroPlan).toEqual(explicitPlan)
    expect(zeroPlan.actions?.map(action => `${action.kind} ${action.name}`).toSorted()).toEqual(["cloudflare-d1 content-cms-zero-config-db", "cloudflare-r2-bucket content-cms-zero-config"])

    const d1Plan = await plannedCloudflareResources(zeroConfig, vitehub({ host: "cloudflare", env: false, database: { driver: "cloudflare", databaseName: "cms-db" } }))
    expect(d1Plan.actions?.map(action => `${action.kind} ${action.name}`).toSorted()).toEqual(["cloudflare-d1 cms-db", "cloudflare-r2-bucket content-cms-zero-config"])
  }, 60_000)

  it("keeps an explicitly disabled feature off and names it", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ name: "content-cms-zero-config", private: true, type: "module" }),
      "server/content.ts": contentDefinition,
    })
    await expect(resolveConfig(serverBuild(root, vitehub({ host: "node", env: false, workspace: false })), "build"))
      .rejects.toThrow("stores its collections in the default store: it needs workspace enabled. Set vitehub({ workspace: true }) in your Vite config.")
  }, 60_000)

  it("leaves apps without the default store unchanged", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ name: "content-plain", private: true, type: "module" }),
    })
    const config = await resolveConfig(serverBuild(root, vitehub({ host: "node", env: false })), "build")
    const names = config.plugins.map(plugin => plugin.name)
    expect(names).not.toContain("@vite-hub/database/vite")
    expect(names).not.toContain("@vite-hub/workspace/vite")
    expect(names).not.toContain("@vite-hub/blob/vite")
    expect(names).toContain("@vite-hub/content/vite")
    expect(names.filter(name => name === "@vite-hub/content/vite")).toHaveLength(1)
    expect(names.filter(name => name === "@vite-hub/cms/vite")).toHaveLength(1)
  }, 60_000)
})
