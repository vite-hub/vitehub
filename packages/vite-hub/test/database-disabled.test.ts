import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { runViteHubCli } from "@vite-hub/cli"
import { hubDatabase } from "@vite-hub/database/vite"
import { build, resolveConfig, type InlineConfig, type Plugin, type PluginOption } from "vite"
import { afterEach, describe, expect, it, vi } from "vitest"

import { vitehub } from "../src/index.ts"

const roots: string[] = []
const enableExplicitly = "Set `database: true`, or remove `database: false` and use a Database Definition in `server/databases/`, to enable Database."

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function createProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(import.meta.dirname, ".database-disabled-"))
  roots.push(root)
  for (const [file, content] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true })
    await writeFile(join(root, file), content)
  }
  return root
}

const databaseDefinition = [
  `import { defineDatabase } from "vite-hub/database"`,
  `import { integer, sqliteTable } from "drizzle-orm/sqlite-core"`,
  `export default defineDatabase({ schema: { notes: sqliteTable("notes", { id: integer("id").primaryKey() }) } })`,
  "",
].join("\n")

const authDefinition = `import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"
export default defineAuth({ database: authDatabase() })`

function serverBuild(root: string, plugins: PluginOption[]): InlineConfig {
  return {
    appType: "custom",
    build: { outDir: "dist", rolldownOptions: { input: join(root, "src/server.ts") }, ssr: true, write: false },
    configFile: false,
    logLevel: "silent",
    plugins,
    root,
  }
}

async function runDb(root: string, plugins: PluginOption[], args: string[]) {
  let stderr = ""
  let stdout = ""
  const exitCode = await runViteHubCli({
    args,
    cwd: root,
    loadConfig: async (directory, command) => {
      const config = await resolveConfig(serverBuild(directory, plugins), command)
      const database = config.plugins.find(plugin => plugin.name === "@vite-hub/database/vite")
      const api = database?.api as ReturnType<typeof hubDatabase>["api"] | undefined
      await api?.refresh()
      return { ...config, vitehubConfigResolved: true }
    },
    stderr: { write: chunk => (stderr += String(chunk), true) },
    stdout: { write: chunk => (stdout += String(chunk), true) },
  })
  return { exitCode, stderr, stdout }
}

describe("vitehub() and the database option", () => {
  it.each(["vite-hub/database", "@vite-hub/database"])("fails the build when server code imports %s", async (specifier) => {
    const root = await createProject({
      "src/server.ts": `import { useDatabase } from ${JSON.stringify(specifier)}\nexport const notes = useDatabase("default")\n`,
    })

    await expect(build(serverBuild(root, vitehub({ host: "node", env: false }))))
      .rejects.toThrow(`Database is disabled but ${JSON.stringify(join(root, "src/server.ts"))} imports ${JSON.stringify(specifier)}. Add a Database Definition in \`server/databases/\`, or set \`database: true\` in vitehub(), to enable Database.`)
  })

  it("turns Database on from a Database Definition without the option", async () => {
    const root = await createProject({
      "package.json": "{}\n",
      "server/databases/default.ts": databaseDefinition,
      "src/server.ts": `import { useDatabase } from "vite-hub/database"\nexport const notes = useDatabase("default")\n`,
    })
    const plugins = vitehub({ host: "node", env: false })

    await expect(build(serverBuild(root, plugins))).resolves.toBeDefined()
    expect((await runDb(root, plugins, ["database", "--help"])).stdout).toContain("generate")
  }, 30_000)

  it("uses the Vite root and ignores seeds and migration sources", async () => {
    const root = await createProject({
      "package.json": "{}\n",
      "server/databases/default.ts": databaseDefinition,
      "app/server/databases/default/seed.ts": "export {}\n",
      "app/server/databases/default/migrations/old.ts": "export {}\n",
    })
    vi.spyOn(process, "cwd").mockReturnValue(root)
    const app = join(root, "app")
    const options = serverBuild(app, vitehub({ host: "node", env: false }))
    const owners = async () => (await resolveConfig(options, "build")).plugins.filter(plugin => plugin.name === "@vite-hub/database/vite")
    expect(await owners()).toHaveLength(0)
    await writeFile(join(app, "server/databases/default.ts"), databaseDefinition)
    const [owner] = await owners()
    const api = owner?.api as ReturnType<typeof hubDatabase>["api"] | undefined
    expect(api?.getConfig()?.definitions).toContainEqual(expect.objectContaining({ handler: join(app, "server/databases/default.ts"), tableNames: ["notes"] }))
  })

  it.each([
    ["app/server/auth.ts", false, "app"],
    ["app/server/auth.ts", true, "app"],
    ["server.auth.ts", false, "."],
  ])("uses %s for Auth activation, Database tables, and the disabled diagnostic (parent Auth: %s)", async (file, parentAuth, viteRoot) => {
    const root = await createProject({
      "package.json": "{}",
      ...parentAuth ? { "server/auth.ts": `import { defineAuth } from "vite-hub/auth"
export default defineAuth({ database: "memory" })` } : {},
      [file]: authDefinition,
    })
    vi.spyOn(process, "cwd").mockReturnValue(root)
    const app = join(root, viteRoot)
    const options = { host: "node", env: false } as const
    const config = await resolveConfig(serverBuild(app, vitehub(options)), "build")
    const database = config.plugins.find(plugin => plugin.name === "@vite-hub/database/vite")
    const api = database?.api as ReturnType<typeof hubDatabase>["api"] | undefined
    expect(api?.getConfig()?.tableContributionsByDatabase.default).toContainEqual(expect.objectContaining({ name: "auth" }))
    await expect(resolveConfig(serverBuild(app, vitehub({ ...options, database: false })), "build"))
      .rejects.toMatchObject({ code: "AUTH_DATABASE_DISABLED" })
  })

  it("keeps Database off with `database: false` and a Database Definition", async () => {
    const root = await createProject({
      "package.json": "{}\n",
      "server/databases/default.ts": databaseDefinition,
      "src/server.ts": `import { useDatabase } from "vite-hub/database"\nexport const notes = useDatabase("default")\n`,
    })
    vi.spyOn(process, "cwd").mockReturnValue(root)

    await expect(build(serverBuild(root, vitehub({ host: "node", database: false, env: false }))))
      .rejects.toThrow(`Database is disabled but ${JSON.stringify(join(root, "src/server.ts"))} imports "vite-hub/database". ${enableExplicitly}`)
  })

  it("builds the same import when Database is enabled", async () => {
    const root = await createProject({
      "server/databases/default.ts": databaseDefinition,
      "src/server.ts": `import { useDatabase } from "vite-hub/database"\nexport const notes = useDatabase("default")\n`,
    })

    await expect(build(serverBuild(root, vitehub({ host: "node", database: true, env: false })))).resolves.toBeDefined()
  }, 30_000)

  it.each<{ description: string, files: Record<string, string>, options: { database?: boolean } }>([
    { description: "a Database Definition", files: { "server/databases/default.ts": databaseDefinition }, options: {} },
    { description: "no Database Definition", files: {}, options: {} },
    { description: "`database: false`", files: {}, options: { database: false } },
    { description: "`database: true`", files: {}, options: { database: true } },
    { description: "an Auth Definition", files: { "server/auth.ts": authDefinition }, options: {} },
  ])("fails when hubDatabase() runs next to vitehub() with $description", async ({ files, options }) => {
    const root = await createProject({ "package.json": "{}\n", ...files })
    vi.spyOn(process, "cwd").mockReturnValue(root)
    const databasePlugin = hubDatabase() as unknown as Plugin
    const plugins = [vitehub({ host: "node", env: false, ...options }), databasePlugin]

    await expect(resolveConfig(serverBuild(root, plugins), "build")).rejects.toMatchObject({ code: "VITE_HUB_DATABASE_PLUGIN_CONFLICT" })
  })

  it("keeps the hubDatabase() that vitehub() creates", async () => {
    const root = await createProject({ "package.json": "{}\n", "server/databases/default.ts": databaseDefinition })
    vi.spyOn(process, "cwd").mockReturnValue(root)
    const config = await resolveConfig(serverBuild(root, vitehub({ host: "node", database: { cli: { generate: false } }, env: false })), "build")
    expect(config.plugins.filter(plugin => plugin.name === "@vite-hub/database/vite")).toHaveLength(1)
  })

  it.each(["serve", "build"] as const)("rejects promised Database owners before configResolved in %s", async (command) => {
    const root = await createProject({ "package.json": "{}\n" })
    vi.spyOn(process, "cwd").mockReturnValue(root)
    for (const nested of [false, true]) {
      const configResolved = vi.fn()
      const databasePlugin: Plugin = { ...hubDatabase() as unknown as Plugin, configResolved }
      const option: PluginOption = nested ? [false, [databasePlugin]] : databasePlugin
      const plugins = [vitehub({ host: "node", database: true, env: false }), Promise.resolve(option)]

      await expect(resolveConfig(serverBuild(root, plugins), command)).rejects.toMatchObject({ code: "VITE_HUB_DATABASE_PLUGIN_CONFLICT" })
      expect(configResolved).not.toHaveBeenCalled()
    }
  })

  it("ignores promised Database plugins inactive for the command or mode", async () => {
    const root = await createProject({ "package.json": "{}\n" })
    vi.spyOn(process, "cwd").mockReturnValue(root)
    const databasePlugin = hubDatabase() as unknown as Plugin
    const plugins: PluginOption[] = [
      vitehub({ host: "node", database: true, env: false }),
      Promise.resolve([
        { ...databasePlugin, apply: "serve" },
        { ...databasePlugin, apply: config => config.mode !== "production" },
      ]),
    ]

    const config = await resolveConfig({ ...serverBuild(root, plugins), mode: "production" }, "build")
    expect(config.plugins.filter(plugin => plugin.name === "@vite-hub/database/vite")).toHaveLength(1)
  })

  it("explains the db commands when `database: false` hides Database Definitions", async () => {
    const root = await createProject({ "server/databases/default.ts": databaseDefinition })
    vi.spyOn(process, "cwd").mockReturnValue(root)
    const plugins = vitehub({ host: "node", database: false, env: false })

    const help = await runDb(root, plugins, ["database", "--help"])
    expect(help.exitCode).toBe(0)
    expect(help.stdout).toContain(`Database is disabled. ${enableExplicitly}`)

    const generate = await runDb(root, plugins, ["database", "generate"])
    expect(generate.exitCode).toBe(1)
    expect(generate.stderr).toBe(`[vitehub] Database is disabled, so ViteHub ignores the discovered Database Definitions. ${enableExplicitly}\n`)
  })

  it("registers event commands and their dev server operations without a console option", async () => {
    const root = await createProject({ "package.json": "{}\n", "server/databases/default.ts": databaseDefinition })
    const plugins = vitehub({ host: "node", database: true, env: false })
    const result = await runDb(root, plugins, ["events", "retry", "--help"])

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("vitehub events retry <id>")
    const app = await readFile(join(root, ".vitehub/nitro/console/app-dev.mjs"), "utf8")
    expect(app).toContain("eventDeliveryOperations")
  })

  it("adds no database commands when the project defines no Database", async () => {
    const root = await createProject({ "src/server.ts": "export {}\n" })
    const result = await runDb(root, vitehub({ host: "node", env: false }), ["database", "--help"])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("Unknown ViteHub CLI namespace: database")
  })
})
