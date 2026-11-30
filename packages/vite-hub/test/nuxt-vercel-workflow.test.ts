import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { expect, it } from "vitest"

it.each([
  { builder: "the default Vite builder", experimental: {}, cacheHits: [false] },
  { builder: "the separate Nitro builder", experimental: { buildCache: true, nitroViteEnvironment: false }, cacheHits: [false, true] },
])("writes native Vercel Workflow functions with the app Database using $builder", async ({ experimental, cacheHits }) => {
  const cache = resolve(import.meta.dirname, "../.cache")
  await mkdir(cache, { recursive: true })
  const root = await mkdtemp(join(cache, "nuxt-vercel-workflow-"))
  try {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ private: true, type: "module" }),
      "app.vue": "<template><div /></template>\n",
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], experimental: ${JSON.stringify(experimental)}, vitehub: { host: "vercel", env: false, workflow: true } })\n`,
      "server/databases/default.ts": [
        "import { sqliteTable, text } from \"drizzle-orm/sqlite-core\"",
        "import { defineDatabase } from \"vite-hub/database\"",
        "",
        "export const notes = sqliteTable(\"vercel_workflow_notes\", { id: text(\"id\").primaryKey() })",
        "",
        "export default defineDatabase({ connection: { url: \"libsql://workflow.example.turso.io\" }, schema: { notes } })",
        "",
      ].join("\n"),
      "server/realtime/room.ts": "import { defineRealtime } from \"vite-hub/realtime\"\n\nexport default defineRealtime({ access: \"public\", document: false })\n",
      "server/workflows/welcome/index.ts": [
        "import { useDatabase } from \"vite-hub/database\"",
        "import { defineWorkflow } from \"vite-hub/workflow\"",
        "",
        "async function greet(name: string) {",
        "  \"use step\"",
        "  return `Hello ${name} from ${Object.keys(useDatabase().schema).join()}`",
        "}",
        "",
        "async function durableWelcome({ payload }: { payload: { name: string } }) {",
        "  \"use workflow\"",
        "  return { message: await greet(payload.name) }",
        "}",
        "",
        "export default defineWorkflow<{ name: string }>({",
        "  handler: async ({ payload }) => ({ message: `Hello ${payload.name}` }),",
        "  native: durableWelcome,",
        "})",
        "",
      ].join("\n"),
    }
    for (const [file, contents] of Object.entries(files)) {
      await mkdir(resolve(root, file, ".."), { recursive: true })
      await writeFile(join(root, file), contents)
    }
    const { build, loadNuxt } = await import("nuxt")
    const output = join(root, ".vercel", "output")
    for (const cacheHit of cacheHits) {
      let builtVue = false
      const nuxt = await loadNuxt({ cwd: root, overrides: { dev: false, logLevel: "silent" } })
      nuxt.hook("vite:extendConfig", () => { builtVue = true })
      try {
        await build(nuxt)
      }
      finally {
        await nuxt.close()
      }
      expect(builtVue).toBe(!cacheHit)
      expect(existsSync(join(output, "functions", "__server.func", "index.mjs"))).toBe(true)
      const flow = await readFile(join(output, "functions", ".well-known", "workflow", "v1", "flow.func", "index.mjs"), "utf8")
      expect(flow).toContain("vercel_workflow_notes")
      const config = JSON.parse(await readFile(join(output, "config.json"), "utf8")) as { routes: Array<{ src?: string, dest?: string }> }
      expect(config.routes.some(route => route.dest === "/__server")).toBe(true)
      expect(config.routes.filter(route => route.dest === "/.well-known/workflow/v1/webhook/[token]")).toHaveLength(1)
      await rm(output, { force: true, recursive: true })
    }
  }
  finally {
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 300_000)
