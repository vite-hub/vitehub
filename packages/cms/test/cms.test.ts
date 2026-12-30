import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { parseAst } from "vite"
import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { createBlobDatabaseWorkspaceStore } from "@vite-hub/workspace/blob-database"
import { registerWorkspace } from "@vite-hub/workspace/test"

import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"
import { defineContent } from "@vite-hub/content"
import { documents } from "@vite-hub/content/collections"
import { contentStoreDefaults } from "@vite-hub/content/store"

import { readCmsStoreUsage, renderCmsWorkspaceModule, resolveCmsStorePlan } from "../src/build.ts"
import { cmsStore, hubCms, usesCms } from "../src/vite.ts"

import type { ResolvedConfig } from "vite"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-cms-"))
  cleanup.push(() => rm(root, { force: true, recursive: true }))
  return root
}

async function writeProjectFile(root: string, path: string, contents: string): Promise<string> {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, contents)
  return file
}

const file = "/app/server/content.ts"
const read = (source: string) => readCmsStoreUsage(source, file, "/app", parseAst)

function errorOf(run: () => unknown): Error & { code?: string } {
  try {
    run()
  }
  catch (error) {
    return error as Error & { code?: string }
  }
  throw new Error("Expected an error.")
}


const contentImport = "import { defineContent } from 'vite-hub/content'"
const define = (options: string) => `${contentImport}\nexport default defineContent(${options})\n`

describe("reading the default store from server/content.ts", () => {
  it("returns nothing when the call has a workspace or no collections", () => {
    expect(read(define("{ workspace: 'site', collections: {} }"))).toBeUndefined()
    expect(read(define("{}"))).toBeUndefined()
    expect(read(define("{ ...{ route: false } }"))).toBeUndefined()
    expect(read("export default {}\n")).toBeUndefined()
  })

  it("reports a store choice hidden by a spread or computed key", () => {
    for (const options of ["{ ...shared }", "{ collections: {}, ...shared }", "{ store: {}, ...shared }", "{ collections: {}, [workspace]: 'site' }"]) {
      expect(() => read(define(options))).toThrow("After the last spread or computed key")
    }
  })

  it("reads defineContent only from vite-hub/content and @vite-hub/content", () => {
    const source = (module: string) => `import { defineContent } from '${module}'\nexport default defineContent({ collections: {} })\n`
    expect(read(source("vite-hub/content"))).toEqual({ file, options: {} })
    expect(read(source("@vite-hub/content"))).toEqual({ file, options: {} })
    expect(read(source("./content"))).toBeUndefined()
  })

  it("selects the store with collections alone and reads store options as string literals", () => {
    expect(read(define("{ collections: {} }"))).toEqual({ file, options: {} })
    expect(read(define("{ collections: {}, store: undefined }"))).toEqual({ file, options: {} })
    expect(read(define("{ collections: {}, workspace: undefined }"))).toEqual({ file, options: {} })
    expect(read(define("{ collections: {}, store: { database: 'content', 'blob': `media`, workspace: undefined } } satisfies object"))).toEqual({ file, options: { blob: "media", database: "content" } })
    expect(read(define("{ collections: {}, store: { workspace: 'site' } as const, authorize: () => true }"))).toEqual({ file, options: { workspace: "site" }, authorize: true })
    expect(read(define("{ authorize: cmsContentAuthorize, collections: {} }"))).toEqual({ file, options: {}, authorize: true })
    expect(read([
      contentImport,
      "const content = defineContent({ collections: {} })",
      "export { content as default }",
    ].join("\n"))).toEqual({ file, options: {} })
    expect(read([
      contentImport,
      "const content = defineContent({ collections: {} })",
      "export default content",
    ].join("\n"))).toEqual({ file, options: {} })
  })

  it("follows a relative content re-export to its definition", async () => {
    const root = await temporaryRoot()
    const contentFile = await writeProjectFile(root, "server/content.ts", "export { content as default } from './definition.ts'\n")
    await writeProjectFile(root, "server/definition.ts", [
      contentImport,
      "export const content = defineContent({ collections: {}, store: { workspace: 'site' } })",
    ].join("\n"))
    await expect(readFile(contentFile, "utf8")).resolves.toContain("export { content as default }")
    expect(readCmsStoreUsage(await readFile(contentFile, "utf8"), contentFile, root, parseAst))
      .toEqual({ file: join(root, "server/definition.ts"), options: { workspace: "site" } })
  })

  it("fails with CONTENT_EXTENDS_REMOVED when the call has extends", () => {
    for (const options of ["{ extends: cms }", "{ extends: [cms, { roles: true }], collections: {} }", "{ extends: cms, workspace: 'site' }"]) {
      const error = errorOf(() => read(define(options)))
      expect(error.code, options).toBe("CONTENT_EXTENDS_REMOVED")
      expect(error.message).toContain("defineContent({ extends }) was removed")
    }
  })

  it("explains store options that the build cannot read", () => {
    const store = (options: string) => errorOf(() => read(`${contentImport}\nconst name = 'x'\nconst o = {}\nexport default defineContent({ collections: {}, store: ${options} })`))
    expect(store("o").code).toBe("CONTENT_B0001")
    expect(store("o").message).toContain("\"server/content.ts\": store must be an object literal.")
    expect(store("{ database: name }").message).toContain("store option \"database\" must be a string literal")
    expect(store("{ speed: 'x' }").message)
      .toContain("unknown store option \"speed\". Use blob, database, workspace, type, repo, branch, draftBranch, root, publish.")
    expect(store("{ ...o }").message).toContain("store options must be plain properties with literal values")
  })
})

describe("resolving the default store resources", () => {
  const usage = { file, options: {} }
  const choices = (names: string[]) => ({
    names,
    resolveDefault(list: readonly string[]) {
      if (list.includes("default")) return { name: "default", reason: "default" as const, status: "resolved" as const }
      if (list.length === 1) return { name: list[0]!, reason: "only" as const, status: "resolved" as const }
      return list.length ? { names: [...list].sort(), status: "ambiguous" as const } : { status: "none" as const }
    },
  })

  it("uses the default or only Database, the default Blob store, and the content Workspace", () => {
    expect(resolveCmsStorePlan(usage, choices(["default", "audit"]), "/app")).toMatchObject({ blob: "default", database: "default", databaseReason: "default", workspace: "content" })
    expect(resolveCmsStorePlan(usage, choices(["history"]), "/app")).toMatchObject({ database: "history", databaseReason: "only" })
    expect(resolveCmsStorePlan({ file, options: { blob: "media", database: "audit", workspace: "site" } }, choices(["default", "audit"]), "/app"))
      .toMatchObject({ blob: "media", database: "audit", databaseReason: "option", workspace: "site" })
  })

  it("uses the implicit default Database when the app has none", () => {
    expect(resolveCmsStorePlan(usage, choices([]), "/app")).toMatchObject({ database: "default", databaseReason: "implicit" })
    expect(errorOf(() => resolveCmsStorePlan({ file, options: { database: "blog" } }, choices([]), "/app")).message)
      .toContain("option database is \"blog\", but no Database Definition has that name. Database Definitions: none.")
  })

  it("names the option to set when the Database is ambiguous or unknown", () => {
    const ambiguous = errorOf(() => resolveCmsStorePlan(usage, choices(["blog", "audit"]), "/app"))
    expect(ambiguous.code).toBe("CONTENT_B0002")
    expect(ambiguous.message).toBe("[vitehub] \"server/content.ts\" stores its collections in the default store: it needs one Database, but the app has several and none is named \"default\": \"audit\", \"blog\". Choose one with store: { database: \"audit\" }.")
    expect(errorOf(() => resolveCmsStorePlan({ file, options: { database: "blog" } }, choices(["default"]), "/app")).message)
      .toContain("option database is \"blog\", but no Database Definition has that name. Database Definitions: \"default\".")
  })

  it("renders a Workspace module that names its Blob store and Database", () => {
    const module = renderCmsWorkspaceModule({ ...usage, store: "blob-database", blob: "media", database: "audit", databaseReason: "option", workspace: "site" }, {
      blobDatabase: "vite-hub/workspace/blob-database",
      database: "vite-hub/database",
      workspace: "vite-hub/workspace",
    })
    expect(module).not.toContain("useDatabase")
    expect(module).toContain("blob: \"media\",")
    expect(module).toContain("database: \"audit\",")
    expect(module).toContain("workspace: \"site\",")
    expect(module).toContain("export const contentWorkspace = defineWorkspace({")
  })
})

describe("defineContent({ collections })", () => {
  async function historyWorkspace(name: string) {
    const root = await temporaryRoot()
    const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
    cleanup.push(() => client.close())
    const database = drizzle({ client: client })
    const migration = await readFile(new URL("../../workspace/test/fixtures/history.sql", import.meta.url), "utf8")
    for (const statement of migration.split(";").filter(statement => statement.trim())) await database.run(sql.raw(statement))
    const blob = createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") }))
    registerWorkspace(name, { store: createBlobDatabaseWorkspaceStore({ blob, database, workspace: name }) })
  }

  it("stores collections in the content Workspace", async () => {
    await historyWorkspace("content")
    const content = defineContent({
      collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string() } }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    await posts.save("hello", { data: { title: "Hello" }, body: "Hi\n" })
    await content.publish()
    expect(await posts.get("hello")).toMatchObject({ data: { title: "Hello" }, body: "Hi\n" })
  })

  it("uses the Workspace named in store", async () => {
    await historyWorkspace("pages")
    const content = defineContent({
      store: { workspace: "pages", database: "default" },
      collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string() } }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    await content.collection("pages").save("home", { data: { title: "Home" }, body: "" })
    expect(await content.collection("pages").status("home")).toMatchObject({ state: "draft" })
  })

  it("names how to install the default store when its Workspace is missing", async () => {
    const content = defineContent({
      store: { workspace: "not-registered" },
      collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string() } }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    await expect(content.collection("pages").list()).rejects.toMatchObject({ code: "CONTENT_COLLECTIONS_WORKSPACE_MISSING", message: expect.stringContaining("Install it, or set workspace") })
  })

  it("rejects extends, workspace with store, and store options that are not valid", () => {
    const collections = { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }
    // @ts-expect-error -- extends was removed.
    expect(errorOf(() => defineContent({ extends: {}, collections })).code).toBe("CONTENT_EXTENDS_REMOVED")
    expect(errorOf(() => defineContent({ store: {}, workspace: "site", collections })).code).toBe("CONTENT_STORE_WORKSPACE_CONFLICT")
    // @ts-expect-error -- `speed` is not a store option.
    expect(errorOf(() => defineContent({ store: { speed: "x" }, collections })).message).toContain("option \"speed\" is not a store option.")
    expect(errorOf(() => defineContent({ store: { workspace: "Bad name!" }, collections })).message).toContain("option \"workspace\" must be a name")
  })
})

describe("hubCms()", () => {
  async function project(content: string, databases: Record<string, string> = { "server/databases/default.ts": "export default {}\n" }) {
    const root = await temporaryRoot()
    await writeProjectFile(root, "server/content.ts", content)
    for (const [path, body] of Object.entries(databases)) await writeProjectFile(root, path, body)
    return root
  }
  const storeContent = "import { defineContent } from 'vite-hub/content'\nexport default defineContent({ collections: {} })\n"

  function resolvedConfig(root: string, plugins: Array<{ name: string, api?: unknown }>): ResolvedConfig {
    return { plugins, root } as unknown as ResolvedConfig
  }
  const blobPlugin = (blob: unknown) => ({ name: "@vite-hub/blob/vite", api: { getConfig: () => ({ blob }) } })

  it("contributes the Workspace module and the history tables", async () => {
    const root = await project(storeContent)
    const plugin = hubCms({ imports: { workspace: "vite-hub/workspace" } })
    const workspaces = await plugin.vitehub.workspaces({ projectRoot: root, root })
    const module = join(root, ".vitehub/content/workspace.mjs")
    expect(workspaces).toEqual([{ definition: { export: "contentWorkspace", module }, name: "content", reason: "Stores the documents of the Content default store." }])
    const generated = await readFile(module, "utf8")
    expect(generated).toContain("import { defineWorkspace } from \"vite-hub/workspace\"")
    expect(generated).toContain("blob: \"default\",")
    expect(generated).toContain("database: \"default\",")
    expect(await plugin.vitehub.databases({ projectRoot: root, root, rootDir: root })).toEqual([{ database: "default", definition: { export: "workspaceHistorySchema", module: "@vite-hub/workspace/blob-database" }, name: "content-history", reason: "Stores the history of Content documents." }, { database: "default", definition: { export: "contentSessionsSchema", module: "@vite-hub/content/database" }, name: "content-sessions", reason: "Stores presence and edit leases of Content documents." }])
  })

  it("contributes only its tables when the app has no Database Definition, so the Database primitive adds the default Database", async () => {
    const root = await project(storeContent, {})
    const plugin = hubCms()
    const tables = [
      { database: "default", definition: { export: "workspaceHistorySchema", module: "@vite-hub/workspace/blob-database" }, name: "content-history", reason: "Stores the history of Content documents." },
      { database: "default", definition: { export: "contentSessionsSchema", module: "@vite-hub/content/database" }, name: "content-sessions", reason: "Stores presence and edit leases of Content documents." },
    ]
    expect(await plugin.vitehub.databases({ projectRoot: root, root, rootDir: root })).toEqual(tables)
    await expect(readFile(join(root, ".vitehub/content/database.ts"))).rejects.toThrow()

    await writeProjectFile(root, "server/databases/default.ts", "export default defineDatabase({ schema: {} })\n")
    expect(await plugin.vitehub.databases({ projectRoot: root, root, rootDir: root })).toEqual(tables)
  })

  it("reads whether server/content.ts uses the default store without running it", async () => {
    expect(usesCms({ projectRoot: await project(storeContent, {}) })).toBe(true)
    expect(usesCms({ projectRoot: await project("export default defineContent({ collections: {}, workspace: 'site' })\n", {}) })).toBe(false)
    expect(usesCms({ projectRoot: await temporaryRoot() })).toBe(false)
    const custom = await temporaryRoot()
    await writeProjectFile(custom, "app/server/content.ts", storeContent)
    expect(usesCms({ projectRoot: custom, serverDirs: ["app/server"] })).toBe(true)
    expect(cmsStore({ projectRoot: custom, serverDirs: ["app/server"] })).toBe("blob-database")
    await writeProjectFile(custom, "app/server/content.ts", storeContent.replace("collections: {}", "collections: {}, store: { repo: 'owner/repo' }"))
    expect(cmsStore({ projectRoot: custom, serverDirs: ["app/server"] })).toBe("github")
  })

  it("contributes nothing and removes the generated module without the default store", async () => {
    const root = await project("export default {}\n")
    await writeProjectFile(root, ".vitehub/content/workspace.mjs", "stale")
    const plugin = hubCms()
    expect(await plugin.vitehub.workspaces({ projectRoot: root, root })).toEqual([])
    expect(await plugin.vitehub.databases({ projectRoot: root, root, rootDir: root })).toEqual([])
    await expect(readFile(join(root, ".vitehub/content/workspace.mjs"))).rejects.toThrow()
    await expect((plugin.configResolved as (config: ResolvedConfig) => Promise<void>)(resolvedConfig(root, []))).resolves.toBeUndefined()
  })

  it("requires Workspace, Database, and Blob, and the selected Blob store", async () => {
    const root = await project(storeContent)
    const plugin = hubCms()
    const configResolved = plugin.configResolved as (config: ResolvedConfig) => Promise<void>
    await expect(configResolved(resolvedConfig(root, [{ name: "@vite-hub/database/vite" }, blobPlugin(false)])))
      .rejects.toThrow("[vitehub] \"server/content.ts\" stores its collections in the default store: it needs workspace, blob enabled. Set vitehub({ workspace: true, blob: true }) in your Vite config.")
    await expect(configResolved(resolvedConfig(root, [{ name: "@vite-hub/workspace/vite" }, { name: "@vite-hub/database/vite" }, blobPlugin({ stores: { media: {} } })])))
      .rejects.toThrow("it stores files in Blob store \"default\", which is not configured. Blob stores: \"media\". Choose one with store: { blob: \"media\" } or add the store to vitehub({ blob }).")
    await expect(configResolved(resolvedConfig(root, [{ name: "@vite-hub/workspace/vite" }, { name: "@vite-hub/database/vite" }, blobPlugin({ store: {} })])))
      .resolves.toBeUndefined()
  })

  it("contributes vitehub cms roles and says what decides access", async () => {
    const enabled = [{ name: "@vite-hub/workspace/vite" }, { name: "@vite-hub/database/vite" }, blobPlugin({ store: {} })]
    const inspect = async (content: string) => {
      const root = await project(content)
      const plugin = hubCms()
      await (plugin.configResolved as (config: ResolvedConfig) => Promise<void>)(resolvedConfig(root, enabled))
      const inspection = plugin.vitehub.inspect as () => Promise<{ definitions: Array<{ kind: string, list: () => Array<{ fields: unknown[] }> }> } | undefined>
      const cli = plugin.vitehub.cli as () => Promise<{ namespaces: Array<{ name: string, features: Array<{ name: string }> }> } | undefined>
      const definitions = (await inspection())?.definitions ?? []
      return { cli: await cli(), fields: definitions.flatMap(definition => definition.list().map(entry => ({ kind: definition.kind, fields: entry.fields }))) }
    }
    const denied = await inspect(storeContent)
    expect(denied.cli?.namespaces).toMatchObject([{ name: "cms", features: [{ name: "roles" }] }])
    expect(denied.fields).toEqual([{ kind: "cms", fields: [
      { label: "Store", value: "blob-database" },
      { label: "Workspace", value: "content" },
      { label: "Access", value: "No policy (all actions denied)" },
      { label: "Tenants", value: "None" },
    ] }])
    const byId = await inspect(storeContent.replace("collections: {}", "collections: {}, tenants: true"))
    expect(byId.fields[0]?.fields).toContainEqual({ label: "Tenants", value: "By id, with content.tenant(id)" })
    const resolved = await inspect(storeContent.replace("collections: {}", "collections: {}, tenants: { resolve: ({ request }) => new URL(request.url).hostname }"))
    expect(resolved.fields[0]?.fields).toContainEqual({ label: "Tenants", value: "From each request, with tenants.resolve" })
    const own = await inspect(storeContent.replace("collections: {}", "collections: {}, authorize: cmsContentAuthorize"))
    expect(own.fields[0]?.fields).toContainEqual({ label: "Access", value: "The app's defineContent({ authorize })" })
    const undefinedPolicy = await inspect(storeContent.replace("collections: {}", "collections: {}, authorize: undefined"))
    expect(undefinedPolicy.fields[0]?.fields).toContainEqual({ label: "Access", value: "No policy (all actions denied)" })
    const parenthesizedUndefined = await inspect(storeContent.replace("collections: {}", "collections: {}, authorize: (undefined)"))
    expect(parenthesizedUndefined.fields[0]?.fields).toContainEqual({ label: "Access", value: "No policy (all actions denied)" })
    const voidPolicy = await inspect(storeContent.replace("collections: {}", "collections: {}, authorize: void 0"))
    expect(voidPolicy.fields[0]?.fields).toContainEqual({ label: "Access", value: "No policy (all actions denied)" })
    const spread = "const shared = { authorize: () => false }\n" + storeContent
    const spreadPolicy = await inspect(spread.replace("collections: {}", "collections: {}, ...shared, store: {}"))
    expect(spreadPolicy.fields[0]?.fields).toContainEqual({ label: "Access", value: "Indeterminate (object spread may supply authorize)" })
    expect(spreadPolicy.fields[0]?.fields).toContainEqual({ label: "Tenants", value: "Indeterminate (object spread may supply tenants)" })
    const overriddenSpread = await inspect(spread.replace("collections: {}", "collections: {}, ...shared, store: {}, authorize: undefined"))
    expect(overriddenSpread.fields[0]?.fields).toContainEqual({ label: "Access", value: "No policy (all actions denied)" })
    const plain = await inspect("import { defineContent } from 'vite-hub/content'\nexport default defineContent({ workspace: 'site' })\n")
    expect(plain.fields).toEqual([])
    expect(plain.cli?.namespaces[0]?.name).toBe("cms")
    const empty = hubCms()
    await (empty.configResolved as (config: ResolvedConfig) => Promise<void>)(resolvedConfig(await temporaryRoot(), []))
    expect(await (empty.vitehub.cli as () => Promise<unknown>)()).toBeUndefined()
  })

  it("skips its own plugin when vitehub() nests it in context.plugins", async () => {
    const root = await project("export default {}\n")
    const plugin = hubCms()
    const plugins = [[{ name: "@vite-hub/workspace/vite" }, plugin, { name: "@vite-hub/database/vite" }], false]
    expect(await plugin.vitehub.workspaces({ plugins, projectRoot: root, root })).toEqual([])
    expect(await plugin.vitehub.databases({ plugins, projectRoot: root, root, rootDir: root })).toEqual([])
  })

  it("fails discovery when the Database choice is ambiguous", async () => {
    const root = await project(storeContent, {
      "server/databases/blog/index.ts": "export default defineDatabase({ name: 'blog', schema: {} })\n",
      "server/databases/audit/index.ts": "export default defineDatabase({ name: 'audit', schema: {} })\n",
    })
    await expect(hubCms().vitehub.workspaces({ projectRoot: root, root }))
      .rejects.toThrow("Choose one with store: { database: \"audit\" }.")
  })

  it("detects a new Vite database in an existing source directory", async () => {
    const root = await project(storeContent, { "src/index.ts": "export {}" })
    const plugin = hubCms()
    const context = { projectRoot: root, root, rootDir: root }
    await plugin.vitehub.databases(context)
    await writeProjectFile(root, "src/database.ts", "export default defineDatabase({ dialect: 'postgresql', schema: {} })")
    expect(await plugin.vitehub.databases(context)).toContainEqual(expect.objectContaining({
      definition: { export: "workspaceHistorySchema", module: "@vite-hub/workspace/blob-database/postgres" },
    }))
  })

  it("checks a cached CMS plan without replacing the implicit PostgreSQL definition", async () => {
    const root = await project(storeContent, {})
    const file = await writeProjectFile(root, ".vitehub/database/definition/default.ts", "export default {}")
    const plugin = hubCms()
    const context = { database: { dialect: "postgresql", driver: "node-postgres" }, projectRoot: root, root, rootDir: root } as const
    const tables = await plugin.vitehub.databases(context)
    expect(await plugin.vitehub.databases(context)).toEqual(tables)
    await expect(readFile(file, "utf8")).resolves.toBe("export default {}")
  })

  it("updates the implicit database dialect when a plugin contributes a use", async () => {
    const root = await project(storeContent, {})
    const plugin = hubCms()
    const context = { projectRoot: root, root, rootDir: root }
    await plugin.vitehub.databases(context)
    const plugins = [{ name: "audit", vitehub: { databases: [{ dialect: "postgresql", name: "audit" }] } }]
    expect(await plugin.vitehub.databases({ ...context, plugins })).toContainEqual(expect.objectContaining({
      definition: { export: "workspaceHistorySchema", module: "@vite-hub/workspace/blob-database/postgres" },
    }))
  })

  it("memoizes resolved plans across hooks and invalidates on watcher change", async () => {
    const root = await project(storeContent)
    const plugin = hubCms()
    const plugins = [
      { name: "@vite-hub/workspace/vite" },
      { name: "@vite-hub/database/vite" },
      blobPlugin({ store: {} }),
    ]
    await plugin.vitehub.workspaces({ plugins, projectRoot: root, root })
    await plugin.vitehub.databases({ plugins, projectRoot: root, root, rootDir: root })
    await (plugin.configResolved as (config: ResolvedConfig) => Promise<void>)(resolvedConfig(root, plugins))

    const listeners = new Map<string, Array<(file: string) => void>>()
    let restarted = 0
    let resolveRestart: (() => void) | undefined
    const restartDone = new Promise<void>((resolve) => { resolveRestart = resolve })
    const server = {
      config: { logger: { error: () => {} }, plugins, root },
      restart: async () => {
        restarted++
        resolveRestart?.()
      },
      watcher: {
        on(event: string, listener: (file: string) => void) {
          const list = listeners.get(event) ?? []
          list.push(listener)
          listeners.set(event, list)
        },
      },
    }
    ;(plugin.configureServer as (srv: unknown) => void)(server)
    await new Promise(resolve => setTimeout(resolve, 20))

    const updated = "import { defineContent } from 'vite-hub/content'\nexport default defineContent({ collections: {}, store: { workspace: 'docs' } })\n"
    await writeProjectFile(root, "server/content.ts", updated)
    for (const listener of listeners.get("change") ?? []) listener(join(root, "server/content.ts"))
    await restartDone

    expect(restarted).toBe(1)
    const refreshed = await plugin.api.resolvePlan({ database: undefined, projectRoot: root })
    expect(refreshed?.workspace).toBe("docs")
  })
})

describe("the GitHub store", () => {
  const githubSource = (options: string) => [
    "import { defineContent } from 'vite-hub/content'",
    `export default defineContent({ collections: {}, store: { ${options} } })`,
  ].join("\n")
  const choices = (names: string[]) => ({
    names,
    resolveDefault(list: readonly string[]) {
      if (list.includes("default")) return { name: "default", reason: "default" as const, status: "resolved" as const }
      return list.length ? { names: [...list].sort(), status: "ambiguous" as const } : { status: "none" as const }
    },
  })
  const imports = { blobDatabase: "vite-hub/workspace/blob-database", database: "vite-hub/database", workspace: "vite-hub/workspace" }

  it("reads the GitHub options as string literals", () => {
    expect(readCmsStoreUsage(githubSource("type: 'github', repo: 'onmax/docs', branch: 'main', draftBranch: 'cms/drafts', root: 'content', publish: 'commit', database: 'default'"), file, "/app", parseAst))
      .toEqual({ file, options: { type: "github", repo: "onmax/docs", branch: "main", draftBranch: "cms/drafts", root: "content", publish: "commit", database: "default" } })
    expect(readCmsStoreUsage(githubSource("type: 'github', root: ''"), file, "/app", parseAst)).toEqual({ file, options: { type: "github", root: "" } })
  })

  it.each([
    ["type: 'git'", "option \"type\" must be \"blob-database\" or \"github\"."],
    ["type: 'github', repo: 'docs'", "option \"repo\" must be a repository in owner/name format."],
    ["type: 'github', branch: 'a b'", "option \"branch\" must be a branch name"],
    ["type: 'github', draftBranch: '/x'", "option \"draftBranch\" must be a branch name"],
    ["type: 'github', root: '../x'", "option \"root\" must be a folder inside the repository"],
    ["type: 'github', root: '/abs'", "option \"root\" must be a folder inside the repository"],
    ["type: 'github', publish: 'merge'", "option \"publish\" must be \"commit\" or \"pr\"."],
    ["type: 'github', branch: 'main', draftBranch: 'main'", "option \"draftBranch\" must differ from \"branch\"."],
    ["type: 'github', blob: 'media'", "option \"blob\" does not apply to the GitHub store"],
    ["type: 'blob-database', repo: 'onmax/docs'", "option \"repo\" only applies to the GitHub store. Remove type: \"blob-database\" to keep content in Git, or remove it."],
    ["root: 'content', publish: 'commit'", "options \"root\", \"publish\" only apply to the GitHub store. Set repo: \"owner/name\" to keep content in Git, or remove them."],
  ])("rejects %s with CONTENT_B0001", (options, message) => {
    const error = errorOf(() => readCmsStoreUsage(githubSource(options), file, "/app", parseAst))
    expect(error.code).toBe("CONTENT_B0001")
    expect(error.message).toContain(message)
  })

  it("selects the GitHub store with repo alone", () => {
    const usage = readCmsStoreUsage(githubSource("repo: 'onmax/docs', branch: 'master'"), file, "/app", parseAst)!
    expect(usage.options).toEqual({ repo: "onmax/docs", branch: "master" })
    expect(resolveCmsStorePlan(usage, choices([]), "/app")).toMatchObject({ store: "github", github: { repo: "onmax/docs", branch: "master", draftBranch: "vitehub/content", publish: "commit" } })
    expect(resolveCmsStorePlan({ file, options: {} }, choices([]), "/app")).toMatchObject({ store: "blob-database", blob: "default" })
  })

  it("reads publish: pr and plans it", () => {
    const usage = readCmsStoreUsage(githubSource("type: 'github', publish: 'pr'"), file, "/app", parseAst)!
    expect(usage.options).toEqual({ type: "github", publish: "pr" })
    expect(resolveCmsStorePlan(usage, choices([]), "/app").github).toMatchObject({ publish: "pr" })
  })

  it("plans the GitHub store with its defaults, a Database, and no Blob store", () => {
    const plan = resolveCmsStorePlan({ file, options: { type: "github", repo: "onmax/docs" } }, choices([]), "/app")
    expect(plan).toMatchObject({ store: "github", database: "default", databaseReason: "implicit", workspace: "content", github: { repo: "onmax/docs", branch: "main", draftBranch: "vitehub/content", root: "", publish: "commit" } })
    expect(plan.blob).toBeUndefined()
    expect(resolveCmsStorePlan({ file, options: {} }, choices([]), "/app")).toMatchObject({ store: "blob-database", blob: "default" })
    expect(errorOf(() => resolveCmsStorePlan({ file, options: { type: "github" } }, choices(["a", "b"]), "/app")).code).toBe("CONTENT_B0002")
  })

  it("renders a lazy GitHub Workspace module that denies writes outside the collections at the repository root", () => {
    const plan = resolveCmsStorePlan({ file, options: { type: "github", repo: "onmax/docs", draftBranch: "cms/drafts" } }, choices([]), "/app")
    const module = renderCmsWorkspaceModule(plan, imports)
    expect(module).toContain("try { database = useDatabase(\"default\").db }")
    expect(module).toContain("driver: \"github\",")
    expect(module).toContain("repo: \"onmax/docs\",")
    expect(module).toContain("root: \"\",")
    expect(module).toContain("refs: { published: \"main\", draft: \"cms/drafts\" },")
    expect(module).toContain("rules: { \"**\": { write: false } },")
    expect(module).not.toContain("token")
    expect(module).not.toContain("blob")
    const folder = renderCmsWorkspaceModule(resolveCmsStorePlan({ file, options: { type: "github", root: "content" } }, choices([]), "/app"), imports)
    expect(folder).toContain("root: \"content\",")
    expect(folder).toContain("rules: { \"**\": { write: false } },")
    expect(folder).not.toContain("repo:")
  })

  it("validates the options at runtime too", () => {
    const collections = { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }
    expect(errorOf(() => defineContent({ store: { repo: "docs" }, collections })).message).toContain("option \"repo\" must be a repository in owner/name format.")
    expect(errorOf(() => defineContent({ store: { type: "github", publish: "merge" as never }, collections })).message).toContain("option \"publish\" must be \"commit\" or \"pr\".")
    expect(errorOf(() => defineContent({ store: { type: "blob-database", repo: "onmax/docs" }, collections })).message).toContain("only applies to the GitHub store")
    expect(errorOf(() => defineContent({ store: { repo: "onmax/docs" }, collections, workspace: "x" })).code).toBe("CONTENT_STORE_WORKSPACE_CONFLICT")
    const content = defineContent({ store: { repo: "onmax/docs", root: "", workspace: "docs" }, collections, logger: false })
    expect(content).toBeDefined()
    content.dispose()
  })

  it("publishes with pull requests only on the GitHub store with publish: pr", () => {
    const privateBranches = ["vitehub/content"]
    expect(contentStoreDefaults({ type: "github", publish: "pr" })).toEqual({ workspace: "content", publish: "pr", privateBranches })
    expect(contentStoreDefaults({ type: "github" })).toEqual({ workspace: "content", privateBranches })
    expect(contentStoreDefaults({ repo: "onmax/docs", publish: "commit" })).toEqual({ workspace: "content", privateBranches })
  })

  it("keeps the draft branch of the GitHub store private for content.sources.allow()", () => {
    expect(contentStoreDefaults({ type: "github", draftBranch: "drafts/site" }).privateBranches).toEqual(["drafts/site"])
    expect(contentStoreDefaults({}).privateBranches).toEqual([])
  })

  it("contributes only the sessions table, and needs no Blob store", async () => {
    const root = await temporaryRoot()
    await writeProjectFile(root, "server/content.ts", githubSource("type: 'github', repo: 'onmax/docs'"))
    await writeProjectFile(root, "server/databases/default.ts", "export default {}\n")
    const plugin = hubCms()
    const workspaces = await plugin.vitehub.workspaces({ projectRoot: root, root })
    expect(workspaces).toMatchObject([{ name: "content", definition: { export: "contentWorkspace" } }])
    await expect(readFile(join(root, ".vitehub/content/workspace.mjs"), "utf8")).resolves.toContain("driver: \"github\"")
    expect(await plugin.vitehub.databases({ projectRoot: root, root, rootDir: root })).toEqual([{ database: "default", definition: { export: "contentSessionsSchema", module: "@vite-hub/content/database" }, name: "content-sessions", reason: "Stores presence and edit leases of Content documents." }])
    const configResolved = plugin.configResolved as (config: ResolvedConfig) => Promise<void>
    await expect(configResolved({ root, plugins: [{ name: "@vite-hub/workspace/vite" }, { name: "@vite-hub/database/vite" }] } as unknown as ResolvedConfig)).resolves.toBeUndefined()
    await expect(configResolved({ root, plugins: [{ name: "@vite-hub/database/vite" }] } as unknown as ResolvedConfig)).rejects.toThrow("it needs workspace enabled")
  })

  it("contributes only the Postgres sessions schema when the GitHub store selects a Postgres Database", async () => {
    const root = await temporaryRoot()
    await writeProjectFile(root, "server/content.ts", githubSource("type: 'github', repo: 'onmax/docs', database: 'editor'"))
    await writeProjectFile(root, "server/databases/default.ts", "export default defineDatabase({ schema: {} })\n")
    await writeProjectFile(root, "server/databases/editor.ts", "export default defineDatabase({ name: 'editor', dialect: 'postgresql', schema: {} })\n")

    expect(await hubCms().vitehub.databases({ projectRoot: root, root, rootDir: root })).toMatchObject([
      { database: "editor", definition: { export: "contentSessionsSchema", module: "@vite-hub/content/database/postgres" }, name: "content-sessions" },
    ])
  })
})
