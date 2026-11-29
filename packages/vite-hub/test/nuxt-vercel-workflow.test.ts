import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { expect, it } from "vitest"

it("writes the native Vercel Workflow functions when Nuxt builds Nitro after Vite", async () => {
  const cache = resolve(import.meta.dirname, "../.cache")
  await mkdir(cache, { recursive: true })
  const root = await mkdtemp(join(cache, "nuxt-vercel-workflow-"))
  try {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ private: true, type: "module" }),
      "app.vue": "<template><div /></template>\n",
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: [\"vite-hub/nuxt\"], experimental: { nitroViteEnvironment: false }, vitehub: { host: \"vercel\", env: false, workflow: true } })\n",
      "server/realtime/room.ts": "import { defineRealtime } from \"vite-hub/realtime\"\n\nexport default defineRealtime({ access: \"public\", document: false })\n",
      "server/workflows/welcome/index.ts": [
        "import { defineWorkflow } from \"vite-hub/workflow\"",
        "",
        "async function greet(name: string) {",
        "  \"use step\"",
        "  return `Hello ${name}`",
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
    const nuxt = await loadNuxt({ cwd: root, overrides: { dev: false, logLevel: "silent" } })
    try {
      await build(nuxt)
    }
    finally {
      await nuxt.close()
    }
    const output = join(root, ".vercel", "output")
    expect(existsSync(join(output, "functions", ".well-known", "workflow", "v1", "flow.func", "index.mjs"))).toBe(true)
    expect(existsSync(join(output, "functions", "__server.func", "index.mjs"))).toBe(true)
    const config = JSON.parse(await readFile(join(output, "config.json"), "utf8")) as { routes: Array<{ src?: string, dest?: string }> }
    expect(config.routes.some(route => route.dest === "/__server")).toBe(true)
    expect(config.routes.filter(route => route.dest === "/.well-known/workflow/v1/webhook/[token]")).toHaveLength(1)
  }
  finally {
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 300_000)
