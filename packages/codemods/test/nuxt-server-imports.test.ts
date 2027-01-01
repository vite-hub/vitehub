import { describe, expect, it } from "vitest"

import { runCodemod } from "../src/index.ts"
import { nuxtServerImports } from "../src/nuxt-server-imports/index.ts"
import { dryRun, expectFixtureSnapshot } from "./support/codemod.ts"
import { createApp as makeApp } from "./support/temp.ts"

const config = "export default defineNuxtConfig({ modules: [\"vite-hub/nuxt\"] })\n"

function createApp(files: Record<string, string>) {
  return makeApp({ "nuxt.config.ts": config, ...files })
}

async function migrate(files: Record<string, string>) {
  return dryRun("nuxt-server-imports", await createApp(files))
}

describe("nuxt-server-imports", () => {
  it("imports the ViteHub helpers of an app", async () => {
    const run = await expectFixtureSnapshot("nuxt-server-imports", "nuxt-server-imports", { versionPlaceholder: false })
    expect(run.result.edits.map(edit => edit.path)).not.toContain("server/schedules/cleanup.ts")
    expect(run.result.edits.map(edit => edit.path)).not.toContain("server/routes/shadow.ts")
  })

  it.each([
    ["npm:nuxt-nightly@5x", true],
    ["^4.7.0", false],
  ])("names the Nitro helpers that Nuxt stops auto-importing on nuxt %s: %s", async (nuxt, named) => {
    const { run } = await migrate({
      "package.json": JSON.stringify({ dependencies: { nitro: "^3.0.261103-rc", nuxt, "vite-hub": "^0.0.0" } }),
      "server/api/a.ts": "export default defineEventHandler(() => kv.get(\"a\"))\n",
    })
    expect(run.result.edits.map(edit => edit.path)).toEqual(["server/api/a.ts"])
    expect(run.result.notes.some(note => note.includes("Nuxt 5 also stops auto-importing the Nitro and H3 helpers"))).toBe(named)
  })

  it("names the first file that needs an import", async () => {
    const cwd = await createApp({ "server/api/a.ts": "export default { fetch: () => kv.get(\"a\") }\n" })
    expect(await nuxtServerImports.detect({ cwd })).toEqual({ reason: "server/api/a.ts uses kv without an import, and Nuxt server auto-imports are off" })
  })

  it.each([
    "experimental: { nitroAutoImports: true }",
    "nitroLegacy: true",
    "nitroLegacy: { imports: true }",
    "nitroLegacy: {}",
  ])("leaves the app when nuxt.config sets %s", async (option) => {
    const cwd = await createApp({
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], ${option} })\n`,
      "server/api/a.ts": "export default { fetch: () => kv.get(\"a\") }\n",
    })
    expect(await nuxtServerImports.detect({ cwd })).toBeUndefined()
    expect((await runCodemod("nuxt-server-imports", { cwd, dryRun: true })).result.edits).toEqual([])
  })

  it("reports an indeterminate effective setting instead of treating it as on", async () => {
    const { cwd, run } = await migrate({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['vite-hub/nuxt'], experimental: { nitroAutoImports: process.env.AUTO === '1' } })\n",
      "server/api/a.ts": "export const store = kv\n",
    })
    expect(run.result.edits).toEqual([])
    expect(run.result.followUps[0]?.message).toContain("could not be determined statically")
    expect(await nuxtServerImports.detect({ cwd })).toBeDefined()
  })

  it.each([
    "experimental: { nitroAutoImports: false }",
    "nitroLegacy: false",
    "nitroLegacy: { imports: false }",
  ])("imports the helpers when nuxt.config sets %s", async (option) => {
    const { after } = await migrate({
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], ${option} })\n`,
      "server/api/a.ts": "export default { fetch: () => kv.get(\"a\") }\n",
    })
    expect(after("server/api/a.ts")).toBe("import { kv } from \"vite-hub/kv\"\n\nexport default { fetch: () => kv.get(\"a\") }\n")
  })

  it("finds the module when nuxt.config imports it", async () => {
    const { after } = await migrate({
      "nuxt.config.ts": "import viteHub from \"vite-hub/nuxt\"\nexport default defineNuxtConfig({ modules: [[viteHub, { kv: true }]] })\n",
      "server/api/a.ts": "export default { fetch: () => kv.get(\"a\") }\n",
    })
    expect(after("server/api/a.ts")).toContain("import { kv } from \"vite-hub/kv\"")
  })

  it("leaves a Nuxt app without ViteHub", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({})\n",
      "server/api/a.ts": "export default { fetch: () => kv.get(\"a\") }\n",
    })
    expect(await nuxtServerImports.detect({ cwd })).toBeUndefined()
  })

  it("leaves a file that imports every helper it reads", async () => {
    const cwd = await createApp({ "server/api/a.ts": "import { kv } from \"vite-hub/kv\"\nexport default { fetch: () => kv.get(\"a\") }\n" })
    expect(await nuxtServerImports.detect({ cwd })).toBeUndefined()
  })

  it("does not import a name that the app gives from nitro.imports", async () => {
    const cwd = await createApp({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: [\"vite-hub/nuxt\"], nitro: { imports: { imports: [{ name: \"kv\", from: \"~/lib/kv\" }] } } })\n",
      "server/api/a.ts": "export default { fetch: () => kv.get(\"a\") }\n",
    })
    expect(await nuxtServerImports.detect({ cwd })).toBeUndefined()
    const run = await runCodemod("nuxt-server-imports", { cwd, dryRun: true })
    expect(run.result.edits).toEqual([])
    expect(run.result.notes).toContain("nuxt.config.ts nitro.imports.imports gives `kv`, and Nuxt still auto-imports it, so 1 file(s) keep the app's `kv`. Import ViteHub's from \"vite-hub/kv\" where you need it.")
  })

  it("keeps type positions and value uses apart", async () => {
    const { after } = await migrate({
      "server/api/a.ts": "type Row = schema.Users\nconst store: typeof kv = useStore()\nexport default { fetch: () => store as Row }\n",
    })
    expect(after("server/api/a.ts")).toBe("import { kv } from \"vite-hub/kv\"\n\ntype Row = schema.Users\nconst store: typeof kv = useStore()\nexport default { fetch: () => store as Row }\n")
  })

  it("adds a new import next to a type import of the same entry", async () => {
    const { after } = await migrate({
      "server/api/a.ts": "import type { QueueJob } from \"vite-hub/queue\"\nexport default { fetch: (job: QueueJob) => useQueue(\"a\").send(job) }\n",
    })
    expect(after("server/api/a.ts")).toBe("import type { QueueJob } from \"vite-hub/queue\"\nimport { useQueue } from \"vite-hub/queue\"\nexport default { fetch: (job: QueueJob) => useQueue(\"a\").send(job) }\n")
  })

  it("puts the import below a shebang", async () => {
    const { after } = await migrate({ "server/tasks/run.mjs": "#!/usr/bin/env node\nawait useQueue(\"a\").send({})\n" })
    expect(after("server/tasks/run.mjs")).toBe("#!/usr/bin/env node\nimport { useQueue } from \"vite-hub/queue\"\n\nawait useQueue(\"a\").send({})\n")
  })

  it("follows serverDir", async () => {
    const { after } = await migrate({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: [\"vite-hub/nuxt\"], serverDir: \"api-server\" })\n",
      "api-server/routes/a.ts": "export default { fetch: () => kv.get(\"a\") }\n",
      "server/api/b.ts": "export default { fetch: () => kv.get(\"b\") }\n",
    })
    expect(after("api-server/routes/a.ts")).toContain("import { kv } from \"vite-hub/kv\"")
    expect(after("server/api/b.ts")).toBeUndefined()
  })

  it("follows a layer's serverDir and preserves its barrel exports across the app", async () => {
    const route = "export const store = db\n"
    const { run, after } = await migrate({
      "layers/site/nuxt.config.ts": "export default defineNuxtConfig({ serverDir: 'backend' })\n",
      "layers/site/backend/api/rows.ts": "export const rows = kv\n",
      "layers/site/backend/utils/index.ts": "export * from '../lib/store.js'\n",
      "layers/site/backend/lib/store.ts": "export const { db } = { db: new Map() }\n",
      "server/api/rows.ts": route,
    })
    expect(after("layers/site/backend/api/rows.ts")).toContain("vite-hub/kv")
    expect(after("server/api/rows.ts")).toBeUndefined()
    expect(run.result.notes.join("\n")).toContain("layers/site/backend/utils/index.ts gives `db`")
  })

  it.each(["imports: { autoImport: false }", "nitro: { imports: false }", "nitro: { imports: { autoImport: false } }"])("honors %s even when a layer enables presets", async (option) => {
    const files = {
      "layers/site/nuxt.config.ts": "export default defineNuxtConfig({ experimental: { nitroAutoImports: true } })\n",
      "server/utils/kv.ts": "export const kv = new Map()\n",
      "server/api/rows.ts": "export const rows = kv\n",
    }
    expect((await migrate(files)).after("server/api/rows.ts")).toBeUndefined()
    const { after, run } = await migrate({ ...files, "nuxt.config.ts": `export default defineNuxtConfig({ modules: ['vite-hub/nuxt'], ${option} })\n` })
    expect(after("server/api/rows.ts")).toContain("vite-hub/kv")
    expect(run.result.notes).toEqual([])
  })

  it("does not import value namespaces or namespace re-export aliases", async () => {
    const { run } = await migrate({
      "server/api/rows.ts": "namespace schema { export const users = [] }\nexport const users = schema.users\nexport * as db from './tables'\n",
    })
    expect(run.result.edits).toEqual([])
  })

  it("recognizes app bindings from server types, custom shared dirs, Nitro dirs and presets", async () => {
    const { run } = await migrate({
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['vite-hub/nuxt'], dir: { shared: 'common' }, nitro: { imports: { dirs: ['custom'], presets: [{ from: './auth', imports: [['getAuth', 'useAuth']] }] } } })\n",
      "server/types/values.ts": "export enum db { Active }\n",
      "common/utils/exports.ts": "export * as schema from './tables'\n",
      "common/utils/tables.ts": "export const users = []\n",
      "custom/store.ts": "export const kv = new Map()\n",
      "server/api/rows.ts": "export const values = [db, schema, kv, useAuth, blob]\n",
    })
    expect(run.result.edits.map(edit => edit.after)).toEqual(["import { blob } from \"vite-hub/blob\"\n\nexport const values = [db, schema, kv, useAuth, blob]\n"])
    expect(run.result.notes).toHaveLength(4)
  })

  it("reports an unresolved utility barrel rather than replacing an unknown binding", async () => {
    const { run } = await migrate({
      "server/utils/index.ts": "export * from 'app-store'\n",
      "server/api/rows.ts": "export const store = kv\n",
    })
    expect(run.result.edits).toEqual([])
    expect(run.result.followUps).toEqual([expect.objectContaining({ file: "server/api/rows.ts", message: expect.stringContaining("app-store") })])
  })

  it("reports a file that does not parse", async () => {
    const { run } = await migrate({ "server/api/a.ts": "export default { fetch: () => kv.get(\"a\" }\n" })
    expect(run.result.followUps).toEqual([expect.objectContaining({ file: "server/api/a.ts" })])
  })

  it("scans shared branches of a cyclic barrel graph once per entry point", async () => {
    const files: Record<string, string> = {
      "server/utils/index.ts": "export * from '../lib/0'\n",
      "server/lib/30.ts": "export * from './0'\nexport const kv = new Map()\n",
      "server/lib/31.ts": "export const blob = {}\n",
      "server/api/a.ts": "export const stores = [kv, blob]\n",
    }
    for (let index = 0; index < 30; index++) {
      files[`server/lib/${index}.ts`] = `export * from './${index + 1}'\nexport * from './${index + 2}'\n`
    }
    const { run } = await migrate(files)
    expect(run.result.edits).toEqual([])
    expect(run.result.followUps).toEqual([])
  })

  it("skips declaration files, keeps barrel extension precedence, and handles cyclic barrels", async () => {
    const { run: dtsOnly } = await migrate({
      "server/utils/index.ts": "export * from '../lib/types-only'\n",
      "server/lib/types-only.d.ts": "export declare const kv: unknown\n",
      "server/api/a.ts": "export const store = kv\n",
    })
    expect(dtsOnly.result.edits).toEqual([])
    expect(dtsOnly.result.followUps).toEqual([expect.objectContaining({ file: "server/api/a.ts", message: expect.stringContaining("types-only") })])

    const { run: precedence, after } = await migrate({
      "server/utils/a-barrel.ts": "export * from '../lib/store'\nexport * from '../lib/exact.js'\nexport * from '../lib/cycle-a'\n",
      "server/utils/z-dup.ts": "export const kv = new Map()\n",
      "server/lib/store.d.ts": "export declare const blob: unknown\n",
      "server/lib/store.ts": "export const kv = new Map()\n",
      "server/lib/store.js": "export const db = new Map()\n",
      "server/lib/exact.js": "export const schema = {}\n",
      "server/lib/exact.ts": "export const blob = {}\n",
      "server/lib/cycle-a.ts": "export * from './cycle-b'\nexport const useQueue = () => {}\n",
      "server/lib/cycle-b.ts": "export * from './cycle-a'\nexport const useWorkflow = () => {}\n",
      "server/api/a.ts": "export const all = [kv, db, schema, blob, useQueue, useWorkflow]\n",
    })
    expect(after("server/api/a.ts")).toContain('import { blob } from "vite-hub/blob"')
    expect(after("server/api/a.ts")).toContain('import { db } from "vite-hub/database"')
    expect(after("server/api/a.ts")).not.toContain("vite-hub/kv")
    expect(after("server/api/a.ts")).not.toContain("vite-hub/queue")
    expect(after("server/api/a.ts")).not.toContain("vite-hub/workflow")
    expect(precedence.result.notes.join("\n")).toContain("server/utils/a-barrel.ts gives `kv`")
  })
})
