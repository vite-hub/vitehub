import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { parse } from "@babel/parser"
import { subset } from "semver"
import { glob } from "tinyglobby"
import { afterAll, describe, expect, it } from "vitest"

import { formatMigrationReport, formatReport, runCodemod, runMigration } from "../src/index.ts"
import { codemodsRange, withVersionPlaceholder } from "./fixture-version.ts"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const databasePackage = JSON.parse(await readFile(join(packageRoot, "../database/package.json"), "utf8"))
const fixtures = join(packageRoot, "test/fixtures")
const scratch = join(packageRoot, ".tmp/nuxthub-test")

afterAll(() => rm(scratch, { recursive: true, force: true }))

async function app(name: string, files: Record<string, string>): Promise<string> {
  const directory = join(scratch, name)
  await rm(directory, { recursive: true, force: true })
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(directory, path, ".."), { recursive: true })
    await writeFile(join(directory, path), content)
  }
  return directory
}

describe.each([
  ["nuxthub-starter", "nuxt-hub/starter: database, KV, Blob, and cache with a Wrangler config"],
  ["nuxthub-chat", "nuxt-ui-templates/chat: database relations, hub:db:schema type imports, and Blob"],
  ["nuxthub-atinotes", "atinux/atinotes: KV on Cloudflare and a legacy hubBlob() call"],
  ["nuxthub-layer", "a Nuxt layer with @nuxthub/core as a peer dependency and no hub key: no edits"],
])("nuxthub with %s", (name, label) => {
  it(`migrates ${label}`, async () => {
    const input = join(fixtures, name, "input")
    const output = join(fixtures, name, "output")
    const run = await runCodemod("nuxthub", { cwd: input, dryRun: true })
    for (const edit of run.result.edits) {
      if (edit.before !== undefined) expect(edit.before).toBe(await readFile(join(input, edit.path), "utf8"))
      if (edit.after !== null) await expect(withVersionPlaceholder(edit.after)).toMatchFileSnapshot(join(output, edit.path))
    }
    const written = run.result.edits.filter(edit => edit.after !== null).map(edit => edit.path)
    expect((await glob(["**/*"], { cwd: output, dot: true })).filter(file => file !== "report.txt").sort()).toEqual(written.sort())
    await expect(formatReport(run)).toMatchFileSnapshot(join(output, "report.txt"))
  })
})

describe("nuxthub", () => {
  it("imports bare NuxtHub helpers from a custom serverDir without rewriting an app-owned KV", async () => {
    const route = "export const read = async () => await kv.get('a')\n"
    const cwd = await app("custom-server-bindings", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], serverDir: 'backend', hub: { kv: true, blob: true } })\n",
      "backend/utils/index.ts": "export * from '../lib/store'\n",
      "backend/lib/store.ts": "export const kv = new Map()\n",
      "backend/api/rows.ts": route,
      "backend/api/files.ts": "export const files = { blob }\n",
    })
    const { result } = await runCodemod("nuxthub", { cwd, dryRun: true })
    expect(result.edits.find(edit => edit.path === "backend/api/files.ts")?.after).toContain("vite-hub/blob")
    expect(result.edits.find(edit => edit.path === "backend/api/rows.ts")).toBeUndefined()
  })

  it("imports a NuxtHub KV used without a member expression", async () => {
    const cwd = await app("bare-kv", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { kv: true } })\n",
      "server/api/rows.ts": "export const store = kv\n",
    })
    const { result } = await runCodemod("nuxthub", { cwd, dryRun: true })
    expect(result.edits.find(edit => edit.path === "server/api/rows.ts")?.after).toContain("vite-hub/kv")
  })

  it.each([
    ["a dependency and no hub key", { dependencies: { "@nuxthub/core": "^0.10.0" } }, ""],
    ["a peer dependency and a dependency", { dependencies: { "@nuxthub/core": "^0.10.0" }, peerDependencies: { "@nuxthub/core": "^0.10.0" } }, ""],
    ["a peer dependency and a hub key", { peerDependencies: { "@nuxthub/core": "^0.10.0" } }, ", hub: { kv: true }"],
  ])("migrates an app with %s", async (_, manifest, hub) => {
    const cwd = await app("not-a-layer", {
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ['@nuxthub/core']${hub} })\n`,
      "package.json": JSON.stringify(manifest),
    })
    const { result } = await runCodemod("nuxthub", { cwd, dryRun: true })
    expect(result.edits.find(edit => edit.path === "nuxt.config.ts")?.after).toContain("vitehub")
  })

  it.each([
    ["$production", "$production: { hub: { kv: true } }", /\$production:\s*\{\s*vitehub:\s*\{\s*kv: true/],
    ["$env.staging", "$env: { staging: { hub: { kv: true } } }", /\$env:\s*\{\s*staging:\s*\{\s*vitehub:\s*\{\s*kv: true/],
  ])("migrates a peer-only app with hub under %s", async (_, scope, migrated) => {
    const cwd = await app("peer-env-app", {
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ['@nuxthub/core'], ${scope} })\n`,
      "package.json": JSON.stringify({ peerDependencies: { "@nuxthub/core": "^0.10.0" } }),
    })
    const { result } = await runCodemod("nuxthub", { cwd, dryRun: true })
    expect(result.edits.find(edit => edit.path === "nuxt.config.ts")?.after).toEqual(expect.stringMatching(migrated))
  })

  it.each([undefined, "^0.45.4", "^1.0.0-rc.4", "^1.0.0-rc.5", "1.0.0-rc.5", "^1.0.0"])("selects a supported Drizzle version from %s", async (version) => {
    const directory = await app(`drizzle-${version ?? "missing"}`, {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { db: 'sqlite' } })\n",
      "package.json": JSON.stringify({ dependencies: { "@nuxthub/core": "^0.10.0", ...(version ? { "drizzle-orm": version, "drizzle-kit": version } : {}) } }),
    })
    const run = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    const manifest = JSON.parse(run.result.edits.find(edit => edit.path === "package.json")?.after ?? "{}")
    for (const name of ["drizzle-orm", "drizzle-kit"] as const) {
      const selected = manifest.dependencies[name]
      expect(subset(selected, databasePackage.peerDependencies[name], { includePrerelease: true })).toBe(true)
      expect(selected).toBe(version === "1.0.0-rc.5" || version === "^1.0.0" ? version : "1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0")
    }
  })

  it("reports NuxtHub hooks in local modules and layers, studio external media, and packages that need NuxtHub", async () => {
    const hook = (name: string) => `export default defineNuxtModule({ setup(_, nuxt) { nuxt.hook('${name}', () => {}) } })\n`
    const directory = await app("module-follow-ups", {
      "nuxt.config.ts": "export default defineNuxtConfig({\n  modules: ['@nuxthub/core'],\n  extends: ['./base', 'github:org/remote-layer'],\n  hub: { db: 'sqlite' },\n  hooks: { 'hub:db:schema:extend': () => {} },\n  studio: { media: { external: true } },\n})\n",
      "package.json": JSON.stringify({ dependencies: { "@nuxthub/core": "^0.10.0", "@evlog/nuxthub": "^1.0.0", "uses-hub": "^1.0.0", "plain": "^1.0.0" } }, null, 2),
      "server/db/schema.ts": "export {}\n",
      "modules/history.ts": hook("hub:db:migrations:dirs"),
      "layers/reports/nuxt.config.ts": "export default defineNuxtConfig({ hooks: { [`hub:db:queries:paths`]: () => {} } })\n",
      "base/modules/nested/tables.mjs": hook("hub:db:schema:extend"),
      "server/utils/names.ts": "export const name = 'hub:db:schema:extend'\n",
      "node_modules/@evlog/nuxthub/package.json": JSON.stringify({ name: "@evlog/nuxthub", peerDependencies: { "@nuxthub/core": "^0.10.12" } }),
      "node_modules/@evlog/nuxthub/modules/x.ts": hook("hub:db:schema:extend"),
      "node_modules/uses-hub/package.json": JSON.stringify({ name: "uses-hub", dependencies: { "@nuxthub/core": "^0.10.12" } }),
      "node_modules/plain/package.json": JSON.stringify({ name: "plain", peerDependencies: { "@nuxthub/kv": "^1.0.0" } }),
    })
    const run = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    const followUps = run.result.followUps.filter(followUp => /NuxtHub's (?:hub:db|module APIs)/.test(followUp.message))
    expect(followUps.map(({ file, line, message }) => [file, line, message.slice(0, 40)])).toEqual([
      ["base/modules/nested/tables.mjs", 1, "NuxtHub's hub:db:schema:extend hook adds"],
      ["layers/reports/nuxt.config.ts", 1, "NuxtHub's hub:db:queries:paths hook adds"],
      ["modules/history.ts", 1, "NuxtHub's hub:db:migrations:dirs hook ad"],
      ["nuxt.config.ts", 5, "NuxtHub's hub:db:schema:extend hook adds"],
      ["nuxt.config.ts", 6, "nuxt-studio uploads external media only "],
      ["package.json", 4, "@evlog/nuxthub needs @nuxthub/core (peer"],
      ["package.json", 5, "uses-hub needs @nuxthub/core (dependency"],
    ])
    expect(followUps.find(followUp => followUp.file === "modules/history.ts")?.message).toContain("vitehub.dev/docs/database/layers-and-packages#contribute-tables-from-a-nuxt-module")
    expect(followUps.at(-1)?.message).toContain("vitehub.dev/docs/compare/nuxthub#modules-that-expect-nuxthub")
  })

  it("reports legacy Drizzle relations at the moved schema", async () => {
    const directory = await app("relations", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { db: 'sqlite' } })\n",
      "server/db/schema.ts": "import { relations as relate } from 'drizzle-orm'\nexport const usersRelations = relate(users, ({ many }) => ({ posts: many(posts) }))\n",
    })
    const run = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    expect(run.result.followUps).toContainEqual({
      file: "server/databases/default/schema.ts",
      line: 1,
      message: "Drizzle 1.0 replaces relations() with defineRelations(schema, r => ({ ... })). Rewrite these relations, pass the result as relations to defineDatabase() in server/databases/default/index.ts, and update db.query calls to Drizzle 1.0's relational query syntax.",
    })
  })

  it("keeps the Turso connection that NuxtHub read from env files", async () => {
    const files = {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { db: 'sqlite' } })\n",
      "server/db/schema.ts": "export const tables = {}\n",
    }
    const turso = await app("turso", { ...files, ".env": "TURSO_DATABASE_URL=libsql://app.turso.io\nexport TURSO_AUTH_TOKEN=secret\n" })
    const urlOnly = await app("turso-url-only", { ...files, ".env.production": "TURSO_DATABASE_URL=libsql://app.turso.io\n" })
    const definition = async (directory: string) => (await runCodemod("nuxthub", { cwd: directory, dryRun: true })).result.edits.find(edit => edit.path === "server/databases/default/index.ts")?.after

    expect(await definition(turso)).toBe([
      "import { defineDatabase } from \"vite-hub/database\"",
      "import * as schema from \"./schema\"",
      "",
      "export default defineDatabase({",
      "  connection: {",
      "    url: process.env.TURSO_DATABASE_URL || undefined,",
      "    authToken: process.env.TURSO_AUTH_TOKEN,",
      "  },",
      "  schema,",
      "})",
      "",
    ].join("\n"))
    expect(await definition(urlOnly)).not.toContain("connection")
  })

  it("runs through the migration and deletes the moved schema", async () => {
    const directory = join(scratch, "wizard")
    await rm(directory, { recursive: true, force: true })
    await cp(join(fixtures, "nuxthub-starter/input"), directory, { recursive: true })
    const migration = await runMigration({ cwd: directory })
    expect(migration.steps.map(step => [step.codemod.name, step.detection.reason, step.error])).toEqual([
      ["nuxthub", "nuxt.config.ts lists @nuxthub/core in modules", undefined],
    ])
    const files = await glob(["server/db/**", "server/databases/**"], { cwd: directory })
    expect(files.sort()).toEqual(["server/databases/default/index.ts", "server/databases/default/schema.ts"])
  })

  it("leaves no kv.keys() call after the migration", async () => {
    const directory = join(scratch, "keys")
    await rm(directory, { recursive: true, force: true })
    await cp(join(fixtures, "nuxthub-atinotes/input"), directory, { recursive: true })
    const migration = await runMigration({ cwd: directory })
    expect(migration.steps.map(step => [step.codemod.name, step.error])).toEqual([["nuxthub", undefined], ["kv-list-prefix", undefined]])
    expect(await readFile(join(directory, "server/api/pages.ts"), "utf8")).toBe([
      "import { kv } from 'vite-hub/kv'",
      "",
      "export default eventHandler(async () => {",
      "  const [error, { keys: result } = { keys: [] }] = await kv.list()",
      "  if (error) throw error",
      "  return result",
      "})",
      "",
    ].join("\n"))
  })

  it.each(["server/databases/default.ts", "server/databases/default/index.ts"])("preserves an existing default Database at %s", async (definition) => {
    const directory = await app(`existing-${definition.endsWith("index.ts") ? "folder" : "file"}`, {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { db: 'sqlite' } })\n",
      "server/db/schema.ts": "export const tables = {}\n",
      [definition]: "export default defineDatabase({ schema: {} })\n",
    })
    const run = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    expect(run.result.edits.some(edit => edit.path.startsWith("server/"))).toBe(false)
    expect(run.result.followUps).toContainEqual({ file: definition, message: `${definition} already exists, so the codemod did not move the schema in server/db/schema.ts. Add its tables to this Definition by hand.` })
  })

  it("moves hub under Nuxt environment keys to vitehub and names what it cannot move", async () => {
    const directory = await app("env-overrides", {
      "nuxt.config.ts": [
        "const shared = { kv: true }",
        "export default defineNuxtConfig({",
        "  modules: ['@nuxthub/core'],",
        "  hub: {",
        "    blob: true,",
        "    db: 'postgresql',",
        "  },",
        "  $production: {",
        "    hub: {",
        "      blob: {",
        "        driver: 'cloudflare-r2',",
        "        binding: 'BLOB',",
        "        bucketName: 'my-bucket',",
        "      },",
        "      db: {",
        "        dialect: 'postgresql',",
        "        connection: {",
        "          hyperdriveId: '00000000000000000000000000000000',",
        "        },",
        "      },",
        "    },",
        "  },",
        "  $development: { hub: { blob: false, kv: true, db: 'sqlite', dir: '.hub' } },",
        "  $test: { hub: shared },",
        "  $env: {",
        "    staging: { hub: { kv: true }, vitehub: { host: 'node' } },",
        "    preview: { hub: { db: true } },",
        "  },",
        "})",
        "",
      ].join("\n"),
      "package.json": JSON.stringify({ dependencies: { "@nuxthub/core": "^0.10.0", "nuxt": "npm:nuxt-nightly@5x" } }, null, 2),
    })
    const { result } = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    expect(result.edits.find(edit => edit.path === "nuxt.config.ts")?.after).toBe([
      "const shared = { kv: true }",
      "export default defineNuxtConfig({",
      "  modules: ['vite-hub/nuxt'],",
      "  vitehub: {",
      "    host: 'node',",
      "    database: true,",
      "    blob: true,",
      "  },",
      "  $production: {",
      "    vitehub: {",
      "      database: true,",
      "      blob: true,",
      "    },",
      "  },",
      "  $development: { vitehub: {",
      "    database: true,",
      "    kv: true,",
      "    blob: false",
      "  } },",
      "  $test: { hub: shared },",
      "  $env: {",
      "    staging: { hub: { kv: true }, vitehub: { host: 'node' } },",
      "    preview: { vitehub: {",
      "      database: true",
      "    } },",
      "  },",
      "})",
      "",
    ].join("\n"))
    expect(result.followUps.filter(followUp => followUp.file === "nuxt.config.ts" && followUp.message.startsWith("$")).map(followUp => [followUp.line, followUp.message])).toEqual([
      [12, "$production.hub.blob was { driver: 'cloudflare-r2', binding: 'BLOB', bucketName: 'my-bucket', }. The codemod set blob: true, which uses the default driver of the host. NuxtHub and ViteHub name drivers differently, so set the driver options under vitehub.blob by hand. See https://vitehub.dev/docs/blob."],
      [11, "$production.hub.db also set connection: { hyperdriveId: '00000000000000000000000000000000', }. ViteHub reads the connection, the Cloudflare binding, and the Drizzle options from server/databases/default/index.ts, which is the same in every environment. Move them there by hand. See https://vitehub.dev/docs/database/configure."],
      [15, "$development.hub.dir set the local data folder. ViteHub keeps local data in .vitehub/data/. Set dataDir under vitehub to keep another folder. The codemod dropped it."],
      [16, "$development.hub.db uses sqlite, but the codemod selected postgresql for the shared Database Definition (server/databases/default/index.ts). Set the dialect and the connection for $development there by hand before deploying. See https://vitehub.dev/docs/database/configure."],
      [20, "$test.hub is still in nuxt.config.ts, because it is an expression. ViteHub does not read it. Move its options to $test.vitehub by hand, as the codemod did for hub."],
      [22, "$env.staging.hub is still in nuxt.config.ts, because $env.staging has vitehub too. ViteHub does not read it. Move its options to $env.staging.vitehub by hand, as the codemod did for hub."],
    ])
    expect(JSON.parse(result.edits.find(edit => edit.path === "package.json")!.after!).dependencies).toHaveProperty("@vite-hub/kv")
  })

  it("reports dialect conflicts when the shared database is selected from an environment", async () => {
    const directory = await app("env-dialects", {
      "nuxt.config.ts": [
        "export default defineNuxtConfig({",
        "  modules: ['@nuxthub/core'],",
        "  $development: { hub: { db: 'sqlite' } },",
        "  $production: { hub: { db: 'postgresql' } },",
        "  $env: { preview: { hub: { db: 'postgresql' } } },",
        "})",
      ].join("\n"),
    })
    const { result } = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    const conflicts = result.followUps.filter(note => note.message.includes("selected sqlite"))
    expect(conflicts).toEqual([
      expect.objectContaining({ file: "nuxt.config.ts", line: 7, message: expect.stringContaining("$production.hub.db uses postgresql") }),
      expect.objectContaining({ file: "nuxt.config.ts", line: 10, message: expect.stringContaining("$env.preview.hub.db uses postgresql") }),
    ])
  })

  it("warns when environment KV may need Redis before deploying", async () => {
    const directory = await app("env-redis", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], $production: { hub: { kv: true } }, $test: { hub: { kv: false } } })\n",
      ".env": "REDIS_URL=redis://localhost:6379\n",
    })
    const { result } = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    const notes = result.followUps.filter(note => note.message.includes("REDIS_URL"))
    expect(notes).toEqual([expect.objectContaining({
      file: "nuxt.config.ts",
      line: expect.any(Number),
      message: expect.stringMatching(/\$production\.hub\.kv.*\.env.*REDIS_URL.*\$production\.vitehub\.kv.*driver: 'redis'/),
    })])
  })

  it("leaves opaque environment settings alone and reports where to check for legacy hub options", async () => {
    const directory = await app("opaque-env", {
      "nuxt.config.ts": [
        "const production = { hub: { kv: true } }",
        "const shared = { vitehub: { host: 'cloudflare' } }",
        "export default defineNuxtConfig({",
        "  modules: ['@nuxthub/core'],",
        "  $production: production,",
        "  $development: { ...shared, hub: { kv: true } },",
        "  $test: { [key]: shared, hub: { blob: true } },",
        "  $env: { staging: production, ...otherEnvironments, preview: { hub: { cache: true } } },",
        "})",
      ].join("\n"),
    })
    const { result } = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    const config = result.edits.find(edit => edit.path === "nuxt.config.ts")!.after!
    expect(config).toContain("$development: { ...shared, hub: { kv: true } }")
    expect(config).toContain("$test: { [key]: shared, hub: { blob: true } }")
    expect(config).toContain("preview: { vitehub: {")
    const notes = result.followUps.filter(note => note.file === "nuxt.config.ts" && note.message.startsWith("$"))
    expect(notes.map(note => [note.line, note.message.split(" ")[0]])).toEqual([
      [5, "$production"], [6, "$development.hub"], [7, "$test.hub"], [8, "$env.staging"], [8, "$env"],
    ])
  })

  it("reports an expression-valued $env map", async () => {
    const directory = await app("opaque-env-map", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], $env: environments })\n",
    })
    const { result } = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    expect(result.followUps).toContainEqual(expect.objectContaining({ file: "nuxt.config.ts", line: 3, message: expect.stringMatching(/^\$env .*hub/) }))
  })

  it("rewrites the statement and async return forms of KV and Blob calls", async () => {
    const directory = await app("calls", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { kv: true, blob: true } })\n",
      "server/api/demo.ts": [
        "import { kv as store } from '@nuxthub/kv'",
        "",
        "export default defineEventHandler(async () => {",
        "  const error = 1",
        "  const value = await store.get<string>('a');",
        "  let count = await store.get('count');",
        "  await store.set('a', value);",
        "  await blob.delete('x');",
        "  if (count) await store.del('a');",
        "  store.set('b', 1);",
        "  const keys = (await store.keys()).length;",
        "  await store.getItem('c');",
        "  return blob.del('x');",
        "})",
        "",
      ].join("\n"),
      "server/api/shadow.ts": "export default defineEventHandler(async () => {\n  const kv = new Map()\n  return kv.get('a')\n})\n",
      "server/utils/sync.ts": "import { kv } from 'hub:kv'\nexport function read() {\n  return kv.get('a')\n}\n",
    })
    const run = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    expect(run.result.edits.find(edit => edit.path === "server/api/demo.ts")?.after).toBe([
      "import { kv as store } from 'vite-hub/kv'",
      "import { blob } from 'vite-hub/blob'",
      "",
      "export default defineEventHandler(async () => {",
      "  const error = 1",
      "  const [kvError, value] = await store.get<string>('a');",
      "  if (kvError) throw kvError;",
      "  const [error2, result] = await store.get('count');",
      "  if (error2) throw error2;",
      "  let count = result;",
      "  const [error3] = await store.set('a', value);",
      "  if (error3) throw error3;",
      "  const [blobError] = await blob.delete('x');",
      "  if (blobError) throw blobError;",
      "  if (count) await store.delete('a');",
      "  store.set('b', 1);",
      "  const keys = (await store.keys()).length;",
      "  await store.getItem('c');",
      "  const [error4, blobResult] = await blob.delete('x');",
      "  if (error4) throw error4;",
      "  return blobResult;",
      "})",
      "",
    ].join("\n"))
    expect(run.result.edits.some(edit => edit.path === "server/api/shadow.ts")).toBe(false)
    expect(run.result.edits.find(edit => edit.path === "server/utils/sync.ts")?.after).toBe("import { kv } from 'vite-hub/kv'\nexport function read() {\n  return kv.get('a')\n}\n")
    expect(run.result.followUps.find(followUp => followUp.file === "server/utils/sync.ts")?.message).toMatch(/^kv\.get\(\) returns its result to the caller/)
    expect(run.result.followUps.filter(followUp => followUp.file === "server/api/demo.ts").map(followUp => [followUp.line, followUp.message.slice(0, 40)])).toMatchInlineSnapshot(`
      [
        [
          9,
          "store.delete() is used inside an express",
        ],
        [
          10,
          "store.set() is not awaited. In ViteHub a",
        ],
        [
          11,
          "ViteHub KV has no keys method. The kv-li",
        ],
        [
          11,
          "store.keys() is used inside an expressio",
        ],
        [
          12,
          "ViteHub KV has no getItem method. Rewrit",
        ],
      ]
    `)
  })

  it("adds nitro on Nuxt 4.7 and does not say that Nuxt turns server auto-imports off", async () => {
    const directory = await app("nuxt-4-7", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { kv: true } })\n",
      "package.json": JSON.stringify({ dependencies: { "@nuxthub/core": "^0.10.0", "nuxt": "^4.7.0" } }, null, 2),
    })
    const migration = await runMigration({ cwd: directory, dryRun: true })
    const manifest = JSON.parse(migration.edits.find(edit => edit.path === "package.json")?.after ?? "{}")
    expect(manifest.dependencies).toMatchObject({ nitro: "^3.0.261103-rc", nuxt: "^4.7.0" })
    const report = formatMigrationReport(migration)
    expect(report).toContain("The codemod imports them from vite-hub/* in each server file, so the files keep working on Nuxt 5")
    expect(report).not.toContain("Nuxt 5 turns server auto-imports off, so")
  })

  it("reports overrides that give every package h3 1", async () => {
    const directory = await app("overrides", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { kv: true } })\n",
      "package.json": JSON.stringify({ dependencies: { "@nuxthub/core": "^0.10.0", "nuxt": "npm:nuxt-nightly@5x" }, pnpm: { overrides: { h3: "^1.15.0" } }, resolutions: { "nuxt-csurf>h3": "1.15.11" } }, null, 2),
      "pnpm-workspace.yaml": "overrides:\n  'nuxt-csurf>h3': 1.15.11\n  h3: '1.15.11' # csurf\n",
    })
    const run = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    expect(run.result.followUps.filter(followUp => followUp.message.includes("h3 2")).map(followUp => [followUp.file, followUp.line, followUp.message.slice(0, 60)])).toEqual([
      ["pnpm-workspace.yaml", 3, "pnpm-workspace.yaml overrides h3 to 1.15.11 for every packag"],
      ["package.json", 8, "package.json pnpm.overrides sets h3 to ^1.15.0 for every pac"],
    ])
  })

  it("keeps NuxtHub's Redis KV with an explicit driver", async () => {
    const config = (kv: string) => `export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { kv: ${kv} } })\n`
    const migrate = async (name: string, files: Record<string, string>) => {
      const run = await runCodemod("nuxthub", { cwd: await app(name, files), dryRun: true })
      return { config: run.result.edits.find(edit => edit.path === "nuxt.config.ts")?.after, followUps: run.result.followUps.map(followUp => followUp.message) }
    }

    const redisUrl = await migrate("redis-url", { "nuxt.config.ts": config("true"), ".env": "REDIS_URL=redis://localhost:6379\n" })
    expect(redisUrl.config).toBe("export default defineNuxtConfig({ modules: ['vite-hub/nuxt'], vitehub: {\n  host: 'node',\n  kv: { driver: 'redis' }\n} })\n")
    expect(redisUrl.followUps).toContain(".env has REDIS_URL, so NuxtHub kept KV in Redis. ViteHub does not select Redis on its own, so the codemod set kv: { driver: 'redis' }. If that Redis belongs to another service, such as BullMQ, set kv: true.")
    expect(redisUrl.followUps.some(message => message.includes(".data/kv"))).toBe(false)

    expect((await migrate("kv-url", { "nuxt.config.ts": config("true"), ".env.production": "KV_URL=\"rediss://default:secret@example.com:6380\"\n" })).config).toContain("kv: { driver: 'redis', url: 'env:KV_URL' }")
    expect((await migrate("config-reference", { "nuxt.config.ts": `${config("true")}// queue: process.env.REDIS_URL\n` })).config).toContain("kv: { driver: 'redis' }")
    expect((await migrate("driver", { "nuxt.config.ts": config("{ driver: 'redis' }") })).config).toContain("kv: { driver: 'redis' }")

    expect((await migrate("upstash-first", { "nuxt.config.ts": config("true"), ".env": "REDIS_URL=redis://localhost:6379\nKV_REST_API_URL=https://example.upstash.io\nKV_REST_API_TOKEN=token\n" })).config).toContain("kv: true")
    expect((await migrate("plain-kv-url", { "nuxt.config.ts": config("true"), ".env": "KV_URL=redis://localhost:6379\n" })).config).toContain("kv: true")
    expect((await migrate("redis-cloudflare", { "nuxt.config.ts": config("true"), ".env": "REDIS_URL=redis://localhost:6379\n", "wrangler.jsonc": "{}" })).config).not.toContain("redis")
  })

  it("stops for MySQL and leaves the app unchanged", async () => {
    const directory = await app("mysql", { "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { db: 'mysql' } })\n" })
    await expect(runCodemod("nuxthub", { cwd: directory, dryRun: true })).rejects.toThrow("ViteHub does not support MySQL")
  })

  it.each([
    ["wrangler fallback", "'vite-hub/nuxt'", "", ""],
    ["inline preset", "['vite-hub/nuxt', { host: 'cloudflare' }]", "host: 'node'", "nitro: { preset: process.env.NITRO_PRESET },"],
  ])("keeps Cloudflare resources with %s when merging existing options", async (name, module, options, nitro) => {
    const directory = await app(name, {
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ['@nuxthub/core', ${module}], hub: { kv: true }, vitehub: { ${options} }, ${nitro} })\n`,
      "wrangler.jsonc": JSON.stringify({ kv_namespaces: [{ binding: "KV", id: "abcdef1234567890abcdef1234567890" }] }),
    })
    const run = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    const config = run.result.edits.find(edit => edit.path === "nuxt.config.ts")?.after
    expect(config).toContain("host: 'cloudflare'")
    expect(config).toContain("kv: { driver: 'cloudflare', binding: 'KV', namespaceId: 'abcdef1234567890abcdef1234567890' }")
    expect(run.result.followUps.some(followUp => followUp.message.includes("To keep this namespace"))).toBe(false)
  })

  it("maps driver options to follow-ups and merges into an existing vitehub key", async () => {
    const directory = await app("options", {
      "nuxt.config.ts": [
        "export default defineNuxtConfig({",
        "  modules: ['@nuxthub/core', 'vite-hub/nuxt'],",
        "  hub: {",
        "    db: { dialect: 'postgresql', driver: 'postgres-js' },",
        "    kv: { driver: 'upstash' },",
        "    dir: '.hub',",
        "  },",
        "  vitehub: {",
        "    host: 'vercel',",
        "  },",
        "})",
        "",
      ].join("\n"),
      "server/db/schema/users.ts": "import { pgTable, text } from 'drizzle-orm/pg-core'\nimport { slug } from '../../utils/slug'\n\nexport const users = pgTable('users', { id: text('id') })\n",
      "server/utils/slug.ts": "export const slug = 1\n",
      "server/utils/db.ts": "import { users } from '~~/server/db/schema'\nimport type { User } from '../db/schema/users'\n\nexport { users }\n",
      "package.json": `${JSON.stringify({ dependencies: { "@nuxthub/core": "^0.10.0", "drizzle-orm": "^0.44.0" } }, null, 2)}\n`,
    })
    const run = await runCodemod("nuxthub", { cwd: directory, dryRun: true })
    const after = (path: string) => run.result.edits.find(edit => edit.path === path)?.after
    expect(after("nuxt.config.ts")).toMatchInlineSnapshot(`
      "export default defineNuxtConfig({
        modules: ['vite-hub/nuxt'],
        vitehub: {
          host: 'vercel',
          database: true,
          kv: true,
        },
      })
      "
    `)
    expect(after("server/databases/default/schema/users.ts")).toContain("from '../../../utils/slug'")
    expect(after("server/databases/default/schema/index.ts")).toBe("export * from './users'\n")
    expect(after("server/databases/default/index.ts")).toContain("dialect: 'postgresql'")
    expect(after("server/utils/db.ts")).toBe("import { users } from '~~/server/databases/default/schema'\nimport type { User } from '../databases/default/schema/users'\n\nexport { users }\n")
    expect(JSON.parse(after("package.json") ?? "{}")).toEqual({ dependencies: { "@vite-hub/database": codemodsRange, "@vite-hub/kv": codemodsRange, "drizzle-kit": "1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0", "drizzle-orm": "1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0", "vite-hub": codemodsRange } })
    expect(run.result.followUps.filter(followUp => followUp.file === "nuxt.config.ts").map(followUp => followUp.message)).toMatchInlineSnapshot(`
      [
        "hub.db also set driver: 'postgres-js'. ViteHub reads the connection, the Cloudflare binding, and the Drizzle options from server/databases/default/index.ts. Move them there by hand. See https://vitehub.dev/docs/database/configure.",
        "hub.kv was { driver: 'upstash' }. The codemod set kv: true, which uses the default driver of the host. NuxtHub and ViteHub name drivers differently, so set the driver options under vitehub.kv by hand. See https://vitehub.dev/docs/kv.",
        "hub.dir set the local data folder. ViteHub keeps local data in .vitehub/data/. Set dataDir under vitehub to keep another folder. The codemod dropped it.",
      ]
    `)
  })

  describe("database gaps", () => {
    const nuxtConfig = (db: string) => `export default defineNuxtConfig({ modules: ['@nuxthub/core'], hub: { db: ${db} } })\n`
    const migrate = async (name: string, files: Record<string, string>) => (await runCodemod("nuxthub", { cwd: await app(name, files), dryRun: true })).result
    const definitionOf = (result: Awaited<ReturnType<typeof migrate>>) => result.edits.find(edit => edit.path === "server/databases/default/index.ts")?.after
    const messages = (result: Awaited<ReturnType<typeof migrate>>) => result.followUps.map(followUp => followUp.message)

    it("keeps explicit D1 HTTP configuration despite unused Turso templates", async () => {
      const result = await migrate("d1-turso-template", {
        "nuxt.config.ts": nuxtConfig("{ driver: 'd1-http', connection: { databaseId: 'production-d1-id' } }"),
        "server/db/schema.ts": "export {}\n",
        ".env.example": "TURSO_DATABASE_URL=\nTURSO_AUTH_TOKEN=\n",
      })
      expect(definitionOf(result)).toContain('databaseId: "production-d1-id"')
      expect(definitionOf(result)).toContain("http: true")
      expect(definitionOf(result)).not.toContain("TURSO_DATABASE_URL")
      expect(messages(result).join("\n")).toContain("CLOUDFLARE_API_TOKEN")
    })

    it.each(["layer", "existing", "collision"])("reports resource options when a %s prevents Definition generation", async (reason) => {
      for (const dialect of ["sqlite", "postgresql"]) {
        const result = await migrate(`skipped-${reason}-${dialect}`, {
          "nuxt.config.ts": nuxtConfig(dialect === "sqlite"
            ? "{ driver: 'd1-http', connection: { databaseId: 'existing-d1-id' } }"
            : "{ dialect: 'postgresql', connection: { hyperdriveId: 'existing-hyperdrive-id' } }"),
          [reason === "layer" ? "layers/base/server/db/schema.ts" : "server/db/schema.ts"]: "export {}\n",
          ...(reason === "existing" ? { "server/databases/default.ts": "export default {}\n" } : {}),
          ...(reason === "collision" ? { "server/databases/default/schema.ts": "export {}\n" } : {}),
        })
        expect(definitionOf(result)).toBeUndefined()
        const report = messages(result).join("\n")
        expect(report).toContain(dialect === "sqlite" ? 'databaseId: "existing-d1-id"' : 'cloudflare.hyperdriveId: "existing-hyperdrive-id"')
        expect(report).toContain(dialect === "sqlite" ? "CLOUDFLARE_API_TOKEN" : "POSTGRES")
        if (dialect === "sqlite") expect(report).toContain("http: true")
      }
    })

    it.each(["sqlite", "postgresql"])("preserves bracket environment references for %s", async (dialect) => {
      const result = await migrate(`bracket-${dialect}`, {
        "nuxt.config.ts": nuxtConfig(dialect === "sqlite"
          ? "{ driver: 'd1-http', connection: { databaseId: process.env['CF-D1-ID'] } }"
          : "{ dialect: 'postgresql', connection: { hyperdriveId: process.env['CF-HYPERDRIVE-ID'] } }"),
        "server/db/schema.ts": "export {}\n",
      })
      expect(definitionOf(result)).toContain(dialect === "sqlite" ? 'process.env["CF-D1-ID"]' : 'process.env["CF-HYPERDRIVE-ID"]')
    })

    it("keeps the Postgres URL variables and explains how to restore local PGlite", async () => {
      const result = await migrate("postgres-url", {
        "nuxt.config.ts": nuxtConfig("'postgresql'"),
        "server/db/schema.ts": "export const tables = {}\n",
      })
      expect(definitionOf(result)).toBe([
        "import { defineDatabase } from \"vite-hub/database\"",
        "import * as schema from \"./schema\"",
        "",
        "export default defineDatabase({",
        "  dialect: \"postgresql\",",
        "  connection: {",
        "    url: process.env.POSTGRES_URL || process.env.POSTGRESQL_URL || process.env.DATABASE_URL,",
        "  },",
        "  schema,",
        "})",
        "",
      ].join("\n"))
      expect(messages(result)).toContainEqual(expect.stringMatching(/pgDump.*_hub_migrations.*restore.*\.vitehub\/data\/database\/pglite/))
      expect(messages(result).join("\n")).not.toContain("sqlite.db")
      expect(messages(result)).toContainEqual(expect.stringContaining("migrateOnStart: false"))
    })

    it("carries a literal hub.db.migrationsSchema into the Definition", async () => {
      const result = await migrate("migrations-schema-literal", {
        "nuxt.config.ts": nuxtConfig("{ dialect: 'postgresql', migrationsSchema: 'app_migrations' }"),
        "server/db/schema.ts": "export const tables = {}\n",
      })
      expect(definitionOf(result)).toContain('  dialect: "postgresql",\n  migrationsSchema: "app_migrations",\n')
      expect(messages(result).join("\n")).not.toContain("hub.db also set")
    })

    it("reports an environment-backed migration schema instead of writing an invalid Definition", async () => {
      const result = await migrate("migrations-schema-env", {
        "nuxt.config.ts": nuxtConfig("{ dialect: 'postgresql', migrationsSchema: process.env.MIGRATIONS_SCHEMA, applyMigrationsDuringBuild: false }"),
        "server/db/schema.ts": "export const tables = {}\n",
      })
      expect(definitionOf(result)).not.toContain("migrationsSchema:")
      const report = messages(result).join("\n")
      expect(report).toMatch(/process\.env\.MIGRATIONS_SCHEMA.*string literal.*_hub_migrations/)
      expect(report).toContain("migrateOnStart: false")
    })

    it("keeps Postgres migration history and reports environment-specific migration options", async () => {
      const result = await migrate("postgres-environment-history", {
        "nuxt.config.ts": [
          "export default defineNuxtConfig({",
          "  modules: ['@nuxthub/core'],",
          "  hub: { db: { dialect: 'postgresql', migrationsSchema: 'local_history' } },",
          "  $production: { hub: { db: { migrationsSchema: 'production_history', migrationsDirs: ['server/db/prod/'] } } },",
          "})",
        ].join("\n"),
        "server/db/schema.ts": "export const tables = {}\n",
        "server/db/migrations/postgresql/0000_init.sql": "SELECT 1;\n",
      })
      expect(definitionOf(result)).toContain('migrationsSchema: "local_history"')
      expect(result.edits).toContainEqual(expect.objectContaining({ path: "server/databases/default/migrations/0000_init.sql", after: "SELECT 1;\n" }))
      expect(messages(result)).toEqual(expect.arrayContaining([
        expect.stringMatching(/\$production\.hub\.db\.migrationsSchema.*production_history.*_hub_migrations/),
        expect.stringMatching(/\$production\.hub\.db\.migrationsDirs.*server\/db\/prod\//),
        expect.stringMatching(/environment override.*replace true with \{ migrateOnStart: false \}/),
      ]))
    })

    it("keeps NuxtHub's Postgres migrations with the names that _hub_migrations lists", async () => {
      const result = await migrate("postgres-history", {
        "nuxt.config.ts": nuxtConfig("'postgresql'"),
        "server/db/schema.ts": "export const tables = {}\n",
        "server/db/migrations/postgresql/0000_init.sql": "CREATE TABLE \"users\" (\"id\" serial PRIMARY KEY);\n",
        "server/db/migrations/postgresql/meta/_journal.json": "{\"entries\":[]}\n",
        "server/db/migrations/0001_seed.postgresql.sql": "INSERT INTO users DEFAULT VALUES;\n",
        "server/db/migrations/0001_seed.sqlite.sql": "SELECT 1;\n",
        "server/db/migrations/0002_view.sql": "CREATE VIEW v AS SELECT 1;\n",
        "server/db/migrations/sqlite/0000_init.sql": "SELECT 1;\n",
      })
      const written = result.edits.filter(edit => edit.after !== null && edit.path.startsWith("server/databases/default/migrations/")).map(edit => edit.path).sort()
      expect(written).toEqual([
        "server/databases/default/migrations/0000_init.sql",
        "server/databases/default/migrations/0001_seed.sql",
        "server/databases/default/migrations/0002_view.sql",
        "server/databases/default/migrations/meta/_journal.json",
      ])
      expect(result.edits.filter(edit => edit.after === null).map(edit => edit.path)).not.toContain("server/db/migrations/sqlite/0000_init.sql")
      const report = messages(result).join("\n")
      expect(report).toContain("Keep NuxtHub's migration files")
      expect(report).toContain("vitehub database up")
      expect(report).toContain("reads NuxtHub's _hub_migrations")
      expect(report).not.toMatch(/generate --name baseline|IF NOT EXISTS/)
      expect(result.notes.join("\n")).not.toContain("baseline")

      const sqlite = await migrate("sqlite-history", {
        "nuxt.config.ts": nuxtConfig("'sqlite'"),
        "server/db/schema.ts": "export const tables = {}\n",
        "server/db/migrations/sqlite/0000_init.sql": "SELECT 1;\n",
        "wrangler.jsonc": "{ \"d1_databases\": [{ \"binding\": \"DB\", \"database_id\": \"d1-id\", \"migrations_table\": \"_hub_migrations\" }] }\n",
      })
      expect(sqlite.edits.map(edit => edit.path)).not.toContain("server/databases/default/migrations/0000_init.sql")
      expect(sqlite.edits.find(edit => edit.path === "wrangler.jsonc")?.after).not.toContain("_hub_migrations")
      expect(messages(sqlite).join("\n")).toContain("generate --name baseline")
    })

    it("does not assume Postgres history is empty when custom directories or layers provide it", async () => {
      const result = await migrate("postgres-custom-history", {
        "nuxt.config.ts": nuxtConfig("{ dialect: 'postgresql', migrationsDirs: ['server/db/custom-migrations/'] }"),
        "server/db/schema.ts": "export const tables = {}\n",
        "server/db/custom-migrations/0000_init.sql": "CREATE TABLE users (id serial PRIMARY KEY);\n",
        "layers/example/server/db/migrations/postgresql/0001_layer.sql": "SELECT 1;\n",
        "modules/history.ts": "export default defineNuxtModule(nuxt => nuxt.hook('hub:db:migrations:dirs', () => {}))\n",
      })
      expect(result.edits.filter(edit => edit.path.includes("migrations/")).map(edit => edit.path)).toEqual([])
      const report = [...messages(result), ...result.notes].join("\n")
      expect(report).toMatch(/migrationsDirs.*layers.*SQL.*journal/)
      expect(report).toContain("server/db/custom-migrations/")
      expect(report).toContain("ViteHub does not call this hook. Preserve the existing Postgres SQL")
      expect(report).not.toMatch(/database generate|Delete the old folder/)
    })

    it.each(["existing Definition", "populated target"])("preserves Postgres history with a %s", async (reason) => {
      const sql = "server/db/migrations/0000_init.postgresql.sql"
      const journal = "server/db/migrations/postgresql/meta/_journal.json"
      const snapshot = "server/db/migrations/postgresql/meta/0000_snapshot.json"
      const result = await migrate(`postgres-move-${reason}`, {
        "nuxt.config.ts": nuxtConfig("'postgresql'"),
        "server/db/schema.ts": "export const tables = {}\n",
        [sql]: "SELECT 1;\n",
        [journal]: "{}\n",
        [snapshot]: "{}\n",
        ...(reason === "existing Definition"
          ? { "server/databases/default/index.ts": "export default {}\n" }
          : { "server/databases/default/migrations/0000_init.sql": "SELECT 2;\n" }),
      })
      expect(result.edits.filter(edit => edit.path.includes("migrations/")).map(edit => edit.path)).toEqual([])
      const report = [...messages(result), ...result.notes].join("\n")
      for (const file of [sql, journal, snapshot]) expect(report).toContain(file)
      expect(report).toMatch(/without overwriting[\s\S]*database up[\s\S]*database migrate --dry-run/)
      expect(report).not.toMatch(/generate --name baseline|Delete the old folder/)
    })

    it("rewrites NuxtHub's no-transaction marker in the Postgres migrations it moves", async () => {
      const files = {
        "nuxt.config.ts": nuxtConfig("'postgresql'"),
        "server/db/migrations/postgresql/0003_index.sql": "-- nuxthub:no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS a ON t (a);\n",
        "server/db/migrations/postgresql/0004_index.sql": "\n-- add an index\n  -- nuxthub:no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS b ON t (b);\n",
        "server/db/migrations/postgresql/0005_plain.sql": "CREATE TABLE x (a int);\n-- nuxthub:no-transaction\n",
      }
      const result = await migrate("no-transaction", { ...files, "server/db/schema.ts": "export const tables = {}\n" })
      const moved = (name: string) => result.edits.find(edit => edit.path === `server/databases/default/migrations/${name}`)?.after
      expect(moved("0003_index.sql")).toBe("-- vitehub:no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS a ON t (a);\n")
      expect(moved("0004_index.sql")).toBe("-- vitehub:no-transaction\n\n-- add an index\nCREATE INDEX CONCURRENTLY IF NOT EXISTS b ON t (b);\n")
      expect(moved("0005_plain.sql")).toBe(files["server/db/migrations/postgresql/0005_plain.sql"])
      expect(messages(result)).toContainEqual(expect.stringContaining("with `-- vitehub:no-transaction` in server/databases/default/migrations/0003_index.sql, server/databases/default/migrations/0004_index.sql."))

      const kept = await migrate("no-transaction-kept", files)
      expect(kept.edits.map(edit => edit.path).filter(path => path.includes("migrations"))).toEqual([])
      expect(messages(kept)).toContainEqual(expect.stringContaining("with `-- vitehub:no-transaction` in server/db/migrations/postgresql/0003_index.sql, server/db/migrations/postgresql/0004_index.sql."))
    })

    it("moves the Hyperdrive id and the D1 HTTP driver to the Definition", async () => {
      const hyperdrive = await migrate("postgres-hyperdrive", {
        "nuxt.config.ts": nuxtConfig("{ dialect: 'postgresql', connection: { hyperdriveId: process.env.HYPERDRIVE_ID }, applyMigrationsDuringBuild: false }"),
        "server/db/schema.ts": "export const tables = {}\n",
      })
      expect(definitionOf(hyperdrive)).toContain("  cloudflare: {\n    hyperdriveId: process.env.HYPERDRIVE_ID,\n  },\n")
      expect(messages(hyperdrive)).toContainEqual(expect.stringContaining("NuxtHub named the Hyperdrive binding POSTGRES"))
      expect(messages(hyperdrive).join("\n")).not.toMatch(/hub\.db also set|migrations during the build/)

      const d1Http = await migrate("d1-http", {
        "nuxt.config.ts": nuxtConfig("{ dialect: 'sqlite', driver: 'd1-http' }"),
        "server/db/schema.ts": "export const tables = {}\n",
      })
      expect(definitionOf(d1Http)).toContain("  cloudflare: {\n    databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID,\n    http: true,\n  },\n")
      expect(messages(d1Http)).toContainEqual(expect.stringContaining("NUXT_HUB_CLOUDFLARE_ACCOUNT_ID to CLOUDFLARE_ACCOUNT_ID, NUXT_HUB_CLOUDFLARE_API_TOKEN to CLOUDFLARE_API_TOKEN, NUXT_HUB_CLOUDFLARE_DATABASE_ID to CLOUDFLARE_D1_DATABASE_ID"))
      expect(messages(d1Http).join("\n")).not.toContain("hub.db also set")
    })

    it("moves only the top-level schema files of the dialect, as NuxtHub reads them", async () => {
      const result = await migrate("dialect-folder", {
        "nuxt.config.ts": nuxtConfig("'postgresql'"),
        "server/db/schema/users.postgresql.ts": "export const users = 1\n",
        "server/db/schema/users.sqlite.ts": "export const users = 2\n",
        "server/db/schema/posts.ts": "import { helper } from './helpers/columns'\nexport const posts = helper\n",
        "server/db/schema/helpers/columns.ts": "export const helper = 3\n",
      })
      expect(result.edits.find(edit => edit.path === "server/databases/default/schema/index.ts")?.after).toBe("export * from './posts'\nexport * from './users.postgresql'\n")
      expect(result.edits.map(edit => edit.path)).not.toContain("server/databases/default/schema/users.sqlite.ts")
      expect(result.edits.map(edit => edit.path)).not.toContain("server/databases/default/schema/helpers/columns.ts")
      expect(result.edits.find(edit => edit.path === "server/databases/default/schema/posts.ts")?.after).toContain("from '../../../db/schema/helpers/columns'")
      expect(result.followUps).toContainEqual(expect.objectContaining({ file: "server/db/schema/users.sqlite.ts" }))
    })

    it("lists the schema files of local layers", async () => {
      const result = await migrate("layers", {
        "nuxt.config.ts": "export default defineNuxtConfig({ extends: ['./base', '@acme/layer'], modules: ['@nuxthub/core'], hub: { db: 'sqlite' } })\n",
        "server/db/schema.ts": "export const tables = {}\n",
        "layers/blog/server/db/schema.ts": "export const posts = 1\n",
        "layers/blog/server/db/schema.postgresql.ts": "export const posts = 2\n",
        "base/server/db/schema/users.ts": "export const users = 1\n",
        "layers/empty/nuxt.config.ts": "export default {}\n",
      })
      const layers = result.followUps.filter(followUp => followUp.message.startsWith("NuxtHub merged the schema of the layer"))
      expect(layers.map(followUp => [followUp.file, followUp.message.split(":")[1]?.split(". ")[0]])).toEqual([
        ["layers/blog/server/db/schema.ts", " layers/blog/server/db/schema.ts"],
        ["base/server/db/schema/users.ts", " base/server/db/schema/users.ts"],
      ])
      expect(layers[0]?.message).toContain("layers/blog/server/databases/default.ts")
    })

    it("reports the schema and the NuxtHub imports of a layer that extends names by package", async () => {
      const layer = {
        "package.json": JSON.stringify({ name: "@acme/layer", main: "./nuxt.config.ts" }),
        "nuxt.config.ts": "export default defineNuxtConfig({})\n",
        "server/db/schema.ts": "export const notes = 1\n",
        "server/api/notes.get.ts": "// The notes route.\nimport { db, schema } from '@nuxthub/db'\n",
      }
      const at = (directory: string) => Object.fromEntries(Object.entries(layer).map(([file, code]) => [`${directory}/${file}`, code]))
      const root = await app("package-layers", {
        "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
        "apps/web/nuxt.config.ts": "export default defineNuxtConfig({\n  extends: ['@acme/layer', ['@acme/installed', {}], '@acme/missing'],\n  modules: ['@nuxthub/core'],\n  hub: { db: 'sqlite' },\n})\n",
        "apps/web/package.json": JSON.stringify({ dependencies: { "@nuxthub/core": "0.10.13" } }),
        ...at("packages/layer"),
        ...Object.fromEntries(Object.entries(at("apps/web/node_modules/@acme/installed")).map(([file, code]) => [file, code.replace("@acme/layer", "@acme/installed")])),
      })
      const cwd = join(root, "apps/web")
      const expected = [
        ["../../packages/layer/server/db/schema.ts", undefined, "NuxtHub merged the schema of the layer @acme/layer"],
        ["../../packages/layer/server/api/notes.get.ts", 2, "The layer @acme/layer uses \"@nuxthub/db\" here"],
        ["node_modules/@acme/installed/server/db/schema.ts", undefined, "NuxtHub merged the schema of the layer @acme/installed"],
        ["node_modules/@acme/installed/server/api/notes.get.ts", 2, "The layer @acme/installed uses \"@nuxthub/db\" here"],
        ["nuxt.config.ts", 2, "The codemod could not find the layer @acme/missing on disk"],
      ]
      const found = (followUps: Array<{ file?: string, line?: number, message: string }>) => expected.map(([file, line, message]) => followUps.some(followUp => followUp.file === file && followUp.line === line && followUp.message.startsWith(String(message))))
      const { result } = await runCodemod("nuxthub", { cwd, dryRun: true })
      expect(found(result.followUps)).toEqual(expected.map(() => true))
      expect(result.followUps.find(followUp => followUp.file === expected[0]![0])?.message).toContain("../../packages/layer/server/databases/default.ts")
      const migration = await runMigration({ cwd, dryRun: true })
      expect(found(migration.steps.flatMap(step => step.result?.followUps ?? []))).toEqual(expected.map(() => true))
    })

    it("resolves conditional and extensionless package entries and reports inherited schemas", async () => {
      const cwd = await app("package-entries", {
        "package.json": JSON.stringify({ dependencies: { "@nuxthub/core": "0.10.13" } }),
        "nuxt.config.ts": "export default defineNuxtConfig({\n  extends: ['example-layer', 'example-layer/secondary', 'example-layer/missing'],\n  modules: ['@nuxthub/core'],\n})\n",
        "node_modules/example-layer/package.json": JSON.stringify({ exports: { ".": { import: "./dist/nuxt.config.mjs" }, "./secondary": "./secondary/config", "./missing": "./secondary/missing.mjs" } }),
        "node_modules/example-layer/dist/nuxt.config.mjs": "export default { hub: { db: 'sqlite' } }\n",
        "node_modules/example-layer/dist/server/db/schema.sqlite.ts": "export const notes = 1\n",
        "node_modules/example-layer/dist/server/api/notes.get.mjs": "import { db } from '@nuxthub/db'\n",
        "node_modules/example-layer/secondary/config": "export default {}\n",
        "node_modules/example-layer/secondary/server/db/schema.ts": "export const notes = 1\n",
      })
      const { result } = await runCodemod("nuxthub", { cwd, dryRun: true })
      expect(result.followUps.map(({ file }) => file)).toEqual(expect.arrayContaining([
        "node_modules/example-layer/dist/server/db/schema.sqlite.ts",
        "node_modules/example-layer/secondary/server/db/schema.ts",
      ]))
      expect(result.followUps).toContainEqual(expect.objectContaining({ file: "nuxt.config.ts", line: 2, message: expect.stringContaining("example-layer/missing") }))
      expect(result.followUps).toContainEqual(expect.objectContaining({ file: "node_modules/example-layer/dist/server/api/notes.get.mjs", line: 1, message: expect.stringContaining('@nuxthub/db') }))
      expect(result.followUps.some(({ message }) => message.includes("dialect and casing"))).toBe(true)
    })

    it("reports actual module references without rewriting a linked package layer below the app", async () => {
      const layerFile = "packages/layer/server/api/notes.get.ts"
      const cwd = await app("linked-layer", {
        "package.json": JSON.stringify({ dependencies: { "@nuxthub/core": "0.10.13" } }),
        "nuxt.config.ts": "export default defineNuxtConfig({ extends: [{ source: `example-layer` as const, options: {} }], modules: ['@nuxthub/core'], hub: { db: 'sqlite' } })\n",
        "packages/layer/package.json": JSON.stringify({ name: "example-layer", main: "./nuxt.config.ts" }),
        "packages/layer/nuxt.config.ts": "export default {}\n",
        [layerFile]: "// 'hub:comment'\nconst hook = 'hub:db:schema:extend'; import { db } from '@nuxthub/db'; export { kv } from 'hub:kv'\n",
        "packages/layer/app.vue": "<template>hub:not-an-import</template>\n<script setup lang=\"ts\">\nimport { db } from '@nuxthub/db'\n</script>\n",
        "server/api/app.get.ts": "import { db } from '@nuxthub/db'\n",
      })
      await mkdir(join(cwd, "node_modules"))
      await symlink(join(cwd, "packages/layer"), join(cwd, "node_modules/example-layer"), "junction")
      const { result } = await runCodemod("nuxthub", { cwd, dryRun: true })
      const migration = await runMigration({ cwd, dryRun: true })
      for (const run of [result, { edits: migration.edits, followUps: migration.steps.flatMap(step => step.result?.followUps ?? []) }]) {
        expect(run.edits.map(edit => edit.path)).not.toContain(layerFile)
        expect(run.edits.map(edit => edit.path)).toContain("server/api/app.get.ts")
        expect(run.followUps.filter(item => item.file?.startsWith("packages/layer/")).map(({ file, line, message }) => [file, line, /uses "([^"]+)"/.exec(message)?.[1]])).toEqual([
          ["packages/layer/app.vue", 3, "@nuxthub/db"],
          [layerFile, 2, "@nuxthub/db"],
          [layerFile, 2, "hub:kv"],
        ])
      }
    })

    it("finds the pnpm workspace root package before install", async () => {
      const root = await app("root-package-layer", {
        "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
        "package.json": JSON.stringify({ name: "root-layer" }),
        "nuxt.config.ts": "export default {}\n",
        "server/db/schema.ts": "export const notes = 1\n",
        "apps/web/package.json": JSON.stringify({ dependencies: { "@nuxthub/core": "0.10.13" } }),
        "apps/web/nuxt.config.ts": "export default defineNuxtConfig({ extends: ['root-layer' as const], modules: ['@nuxthub/core'], hub: { db: 'sqlite' } })\n",
      })
      const { result } = await runCodemod("nuxthub", { cwd: join(root, "apps/web"), dryRun: true })
      expect(result.followUps).toContainEqual(expect.objectContaining({ file: "../../server/db/schema.ts" }))
    })

    it("reports where callbacks and the Drizzle casing", async () => {
      const result = await migrate("query-callbacks", {
        "nuxt.config.ts": nuxtConfig("{ dialect: 'sqlite', casing: 'snake_case' }"),
        "server/db/schema.ts": "export const tables = {}\n",
        "server/api/users.get.ts": [
          "export default defineEventHandler(async () => {",
          "  const user = await db.query.users.findFirst({ where: (users, { eq }) => eq(users.id, 1) })",
          "  const posts = await db.query.posts.findMany({ orderBy: (posts, { desc }) => desc(posts.id) })",
          "  return db.query.users.findMany({ where: { id: 1 }, with: { posts: { where: function (posts, { eq }) { return eq(posts.id, 1) } } } })",
          "})",
          "",
        ].join("\n"),
      })
      expect(result.followUps.filter(followUp => followUp.message.includes("passes a function as where")).map(followUp => [followUp.file, followUp.line])).toEqual([
        ["server/api/users.get.ts", 2],
        ["server/api/users.get.ts", 4],
      ])
      expect(messages(result).join("\n")).not.toMatch(/hub\.db also set|hub\.db\.casing/)
    })

    it("moves hub.db.casing to each Postgres table, view, schema, and table creator", async () => {
      const result = await migrate("casing-postgres", {
        "nuxt.config.ts": nuxtConfig("{ dialect: 'postgresql', casing: 'snake_case' }"),
        "server/db/schema.ts": [
          "import { index, integer, pgMaterializedView, pgSchema, pgTable, pgTableCreator, pgView as view, text } from 'drizzle-orm/pg-core'",
          "import * as pg from 'drizzle-orm/pg-core'",
          "",
          "export const users = pgTable('users', {",
          "  id: integer().primaryKey(),",
          "  displayName: text().notNull(),",
          "  legacyId: text('legacyId'),",
          "}, table => [index('users_display_name_idx').on(table.displayName)])",
          "export const secrets = pgTable.withRLS('secrets', { ownerId: integer() })",
          "export const audit = pgSchema('audit')",
          "export const names = view('names').as(qb => qb.select({ displayName: users.displayName }).from(users))",
          "export const counts = pgMaterializedView('counts', { userCount: integer() }).existing()",
          "export const prefixed = pgTableCreator(name => `app_${name}`)",
          "export const notes = pg.pgTable('notes', { authorId: integer() })",
          "export const tables = { pgTable }",
          "",
        ].join("\n"),
      })
      expect(result.edits.find(edit => edit.path === "server/databases/default/schema.ts")?.after).toBe([
        "import { index, integer, snakeCase, pgTableCreator, text } from 'drizzle-orm/pg-core'",
        "import * as pg from 'drizzle-orm/pg-core'",
        "",
        "export const users = snakeCase.table('users', {",
        "  id: integer().primaryKey(),",
        "  displayName: text().notNull(),",
        "  legacyId: text('legacyId'),",
        "}, table => [index('users_display_name_idx').on(table.displayName)])",
        "export const secrets = snakeCase.table.withRLS('secrets', { ownerId: integer() })",
        "export const audit = snakeCase.schema('audit')",
        "export const names = snakeCase.view('names').as(qb => qb.select({ displayName: users.displayName }).from(users))",
        "export const counts = snakeCase.materializedView('counts', { userCount: integer() }).existing()",
        "export const prefixed = pgTableCreator(name => `app_${name}`, 'snake_case')",
        "export const notes = pg.snakeCase.table('notes', { authorId: integer() })",
        "export const tables = { pgTable: snakeCase.table }",
        "",
      ].join("\n"))
      expect(messages(result).join("\n")).not.toContain("hub.db.casing")
    })

    it("uses one collision-free helper and only rewrites Drizzle import bindings", async () => {
      const result = await migrate("casing-bindings", {
        "nuxt.config.ts": nuxtConfig("{ dialect: 'postgresql', casing: 'snake_case' }"),
        "server/db/schema.ts": [
          "import { pgTable, pgTableCreator, text } from 'drizzle-orm/pg-core'",
          "import { pgView } from 'drizzle-orm/pg-core'",
          "import * as pg from 'drizzle-orm/pg-core'",
          "export { pgTable }",
          "export const snakeCase = 1",
          "export const notes = pgTable('notes', { titleText: text() })",
          "export const views = pgView('views')",
          "export function local(pgTable: () => void, pgTableCreator: (name: string) => void, pg: { pgTable: () => void }) {",
          "  pgTable(); pgTableCreator('local'); pg.pgTable()",
          "}",
          "export function nested(drizzleSnakeCase: () => void) { return pgTable('more', {}) }",
        ].join("\n"),
      })
      const schema = result.edits.find(edit => edit.path === "server/databases/default/schema.ts")?.after ?? ""
      expect(() => parse(schema, { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
      expect(schema).toContain("export { pgTable }")
      expect(schema).toContain("snakeCase as drizzleSnakeCase2")
      expect(schema).toContain("notes = drizzleSnakeCase2.table('notes'")
      expect(schema).toContain("views = drizzleSnakeCase2.view('views')")
      expect(schema).toContain("pgTable(); pgTableCreator('local'); pg.pgTable()")
      expect(schema).toContain("return drizzleSnakeCase2.table('more', {})")
    })

    it.each([
      ["snake_case", "snakeCase", "caf_name"],
      ["camelCase", "camelCase", "cafName"],
    ])("rewrites the SQLite view alias with %s and flags unresolved builders and legacy column names", async (casing, helper, column) => {
      const result = await migrate("casing-manual", {
        "nuxt.config.ts": nuxtConfig(`{ casing: '${casing}' }`),
        "server/db/schema.ts": [
          "import { integer, view } from 'drizzle-orm/sqlite-core'",
          "import * as sqlite from 'drizzle-orm/sqlite-core'",
          "export { sqliteTable as table } from 'drizzle-orm/sqlite-core'",
          "export const counts = view('counts', { caféName: integer() }).existing()",
          "export const more = sqlite['sqliteTable']('more', {})",
          "export const { sqliteView } = sqlite",
        ].join("\n"),
      })
      const schema = result.edits.find(edit => edit.path === "server/databases/default/schema.ts")?.after
      expect(schema).toContain(`${helper}.view('counts', { caféName: integer() })`)
      expect(result.followUps).toEqual(expect.arrayContaining([3, 5, 6].map(at => expect.objectContaining({
        file: "server/databases/default/schema.ts",
        line: at,
        message: expect.stringContaining("The codemod cannot rewrite this reference."),
      }))))
      expect(result.followUps).toContainEqual(expect.objectContaining({
        file: "server/databases/default/schema.ts",
        line: 4,
        message: expect.stringContaining(`set its SQL name to "${column}"`),
      }))
    })

    it("moves camelCase to SQLite tables and lists what it cannot rewrite", async () => {
      const result = await migrate("casing-sqlite", {
        "nuxt.config.ts": nuxtConfig("{ casing: 'camelCase' }"),
        "server/db/schema.ts": [
          "import { camelCase, integer, sqliteTable } from \"drizzle-orm/sqlite-core\"",
          "import { shared } from \"../utils/shared\"",
          "",
          "export const notes = sqliteTable(\"notes\", { author_id: integer() })",
          "export { sqliteTable, shared }",
          "",
        ].join("\n"),
        "server/utils/shared.ts": "export const shared = 1\n",
        "layers/base/server/db/schema.ts": "export {}\n",
      })
      const schema = result.edits.find(edit => edit.path === "server/databases/default/schema.ts")?.after
      expect(schema).toContain("import { camelCase, integer, sqliteTable } from \"drizzle-orm/sqlite-core\"")
      expect(schema).toContain("export const notes = camelCase.table(\"notes\", { author_id: integer() })")
      expect(result.followUps.filter(followUp => followUp.message.includes("hub.db.casing")).map(({ file, line, message }) => [file, line, message.split(" hub.db.casing")[0]])).toEqual([
        ["server/databases/default/schema.ts", 2, "The codemod did not move server/utils/shared.ts. If it declares tables,"],
        ["server/databases/default/schema.ts", 5, "The codemod cannot rewrite this reference."],
        ["layers/base/server/db/schema.ts", undefined, "The codemod did not move the schema of the layer layers/base."],
      ])
      expect(messages(result)).toContainEqual(expect.stringContaining("declare its tables with camelCase.table() from drizzle-orm/sqlite-core"))
    })
  })
})
