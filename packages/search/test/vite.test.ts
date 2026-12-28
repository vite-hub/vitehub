import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { searchErrors } from "../src/errors.ts"
import { discoverSearchIndexes, hubSearch, renderSearchInstall, renderSearchTypes, searchMigrations } from "../src/vite.ts"

import type { UserConfig } from "vite"

const roots: string[] = []

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-search-vite-"))
  roots.push(root)
  for (const [path, source] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true })
    await writeFile(join(root, path), source)
  }
  return root
}

const definition = "export default {}\n"

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

describe("hubSearch", () => {
  it("finds one index per file of server/search/ and refuses bad and repeated names", async () => {
    const root = await project({ "server/search/posts.ts": definition, "server/search/help-pages.ts": definition, "layer/search/notes.ts": definition })
    expect(discoverSearchIndexes(root, ["server", "layer"]).map(index => index.name)).toEqual(["help-pages", "notes", "posts"])

    const bad = await project({ "server/search/Posts.ts": definition })
    expect(() => discoverSearchIndexes(bad)).toThrow(/lowercase letters, digits, and dashes/)
    const repeated = await project({ "server/search/posts.ts": definition, "layer/search/posts.ts": definition })
    expect(() => discoverSearchIndexes(repeated, ["server", "layer"])).toThrow(/Two files define the search index "posts"/)
  })

  it("installs the indexes with the Database and types them with its dialect", () => {
    const indexes = [{ name: "help-pages", file: "/app/server/search/help-pages.ts" }, { name: "posts", file: "/app/server/search/posts.ts" }]
    expect(renderSearchInstall(indexes, { databases: "db", operations: "ops", runtime: "rt", types: "types" })).toBe([
      "import { installSearch } from \"rt\"",
      "import { useDatabase } from \"db\"",
      "import index0 from \"/app/server/search/help-pages.ts\"",
      "import index1 from \"/app/server/search/posts.ts\"",
      "",
      "installSearch({",
      "  indexes: { \"help-pages\": index0, \"posts\": index1 },",
      "  useDatabase: () => useDatabase().db,",
      "})",
      "",
    ].join("\n"))
    const types = renderSearchTypes("/app/.vitehub/search.d.ts", indexes, "postgresql", "vite-hub/search")
    expect(types).toContain("dialect: \"pg\"")
    expect(types).toContain("\"posts\": typeof import(\"../server/search/posts\").default")
  })

  it("contributes the migrations to the Database and writes the types file", async () => {
    const root = await project({ "server/search/posts.ts": definition })
    const plugin = hubSearch({ database: true })
    expect(await plugin.vitehub.databases({ projectRoot: root, rootDir: root })).toEqual([{ migrations: searchMigrations, name: "search", reason: expect.any(String) }])
    await expect(readFile(join(root, ".vitehub/search.d.ts"), "utf8")).resolves.toContain("dialect: \"sqlite\"")
    expect(await hubSearch({ database: false }).vitehub.databases({ projectRoot: root, rootDir: root })).toEqual([])
  })

  it("finds the indexes in the server directories that the Database gives", async () => {
    const root = await project({ "app/server/search/posts.ts": definition })
    const contributions = await hubSearch({ database: true }).vitehub.databases({ projectRoot: root, rootDir: root, serverDirs: ["app/server"] })
    expect(contributions).toEqual([{ migrations: searchMigrations, name: "search", reason: expect.any(String) }])
  })

  it("does not write the generated files of a dev server again, also from a CLI run", async () => {
    const root = await project({ "server/search/posts.ts": definition })
    const plugin = hubSearch({ database: true })
    const run = (plugin.config as { handler: (config: UserConfig, env: { command: "build" | "serve", mode: string }) => Promise<void> }).handler
    const generate = async (command: "build" | "serve") => {
      await run({ root }, { command, mode: "development" })
      await plugin.vitehub.databases({ projectRoot: root, rootDir: root })
    }
    await generate("serve")
    const files = [".vitehub/search.d.ts", ".vitehub/nitro/search/install.mjs", ".vitehub/nitro/search/plugin.mjs"].map(file => join(root, file))
    const past = new Date("2026-01-01T00:00:00Z")
    await Promise.all(files.map(file => utimes(file, past, past)))
    await generate("build")
    expect(await Promise.all(files.map(async file => (await stat(file)).mtimeMs))).toEqual(files.map(() => past.getTime()))
  })

  it("stops the build when the app has an index and no Database", async () => {
    const root = await project({ "server/search/posts.ts": definition })
    const config: UserConfig = { root }
    const handler = hubSearch({ database: false }).config
    const run = (handler as { handler: (config: UserConfig, env: { command: "build", mode: string }) => Promise<void> }).handler
    await expect(run(config, { command: "build", mode: "production" })).rejects.toThrow(searchErrors.SEARCH_DATABASE_OFF().message)
  })
})
