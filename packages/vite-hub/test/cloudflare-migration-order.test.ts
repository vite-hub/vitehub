import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { createBuilder } from "vite"
import { describe, expect, it } from "vitest"

import { vitehub } from "../src/index.ts"
import { createProject } from "./support/content-cms.ts"

const files = {
  "package.json": JSON.stringify({ name: "cloudflare-migration-order", private: true, type: "module" }),
  "server/routes/index.ts": "export default () => 'ok'\n",
  "server/workflows/review/index.ts": "import { defineWorkflow } from 'vite-hub/workflow'\nexport default defineWorkflow({ concurrency: 3, async run() { return 'reviewed' } })\n",
}

const realtime = { new_sqlite_classes: ["$DurableObject"], tag: "vitehub-realtime-v1" }
const workflow = { new_sqlite_classes: ["ViteHubWorkflowConcurrency"], tag: "vitehub-workflow-concurrency-v1" }
const rateLimit = { new_sqlite_classes: ["ViteHubRateLimit"], tag: "vitehub-rate-limit-v1" }

const daemon = "export default { async run({ signal }) { await new Promise(resolve => signal.addEventListener('abort', resolve)) } }\n"
const agent = "import { defineAgent } from 'vite-hub/agent'\nexport default defineAgent({ driver: { run: () => 'ok' } })\n"

async function build(project: Record<string, string> = {}, features: Record<string, boolean> = { rateLimit: true, realtime: true, workflow: true }, existing?: string) {
  const root = existing ?? await createProject({ ...files, ...project })
  if (existing) for (const [file, content] of Object.entries(project)) {
    await mkdir(join(root, file, ".."), { recursive: true })
    await writeFile(join(root, file), content)
  }
  const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => unknown }
  const builder = await createBuilder({ cacheDir: `${root}.vite-cache`, logLevel: "silent", plugins: [vitehub({ host: "cloudflare", ...features }), nitro()], root } as never)
  await builder.buildApp()
  return { root, wrangler: JSON.parse(await readFile(join(root, ".output/server/wrangler.json"), "utf8")) as Record<string, unknown> }
}

describe("Cloudflare Durable Object migrations", { timeout: 300_000 }, () => {
  it("keeps the Daemon migration in place when an Agent and a Rate Limit come later", { timeout: 900_000 }, async () => {
    const tags = (wrangler: Record<string, unknown>) => (wrangler.migrations as { tag: string }[]).map(migration => migration.tag)
    const first = await build({ "server/daemons/reader.ts": daemon }, { daemon: true, workflow: true })
    const later = await build({ "server/agents/helper.ts": agent }, { agent: true, daemon: true, rateLimit: true, workflow: true }, first.root)
    expect(tags(first.wrangler)).toEqual(["vitehub-workflow-concurrency-v1", "vitehub-daemon-v1"])
    expect(tags(later.wrangler)).toEqual([...tags(first.wrangler), "vitehub-agent-state-v1", "vitehub-rate-limit-v1"])
  })

  it("puts the Rate Limit migration after the Realtime and Workflow migrations", async () => {
    expect((await build()).wrangler).toHaveProperty("migrations", [realtime, workflow, rateLimit])
  })

  it("puts the Rate Limit migration after the migrations of the project Wrangler config", async () => {
    const app = { new_sqlite_classes: ["Cart"], tag: "app-v1" }
    expect((await build({ "wrangler.json": JSON.stringify({ migrations: [app] }) })).wrangler).toHaveProperty("migrations", [realtime, workflow, app, rateLimit])
  })

  it("leaves the Rate Limit migration in place when the project Wrangler config lists it", async () => {
    expect((await build({ "wrangler.json": JSON.stringify({ migrations: [realtime, rateLimit] }) })).wrangler).toHaveProperty("migrations", [realtime, rateLimit, workflow])
  })

  it("appends the Rate Limit migration after Workflow concurrency in Nuxt output", async () => {
    const root = await createProject({
      ...files,
      "app.vue": "<template><div /></template>\n",
      "nuxt.config.ts": `export default defineNuxtConfig({ modules: ['vite-hub/nuxt'], vitehub: { console: false, host: 'cloudflare', rateLimit: true, workflow: true } })`,
      "wrangler.json": JSON.stringify({ migrations: [workflow] }),
    })
    const { build: buildNuxt, loadNuxt } = await import("nuxt")
    const nuxt = await loadNuxt({ cwd: root, overrides: { dev: false, logLevel: "silent" } })
    try {
      await buildNuxt(nuxt)
      const wrangler: unknown = JSON.parse(await readFile(join(root, ".output/server/wrangler.json"), "utf8"))
      expect(wrangler).toHaveProperty("migrations", [workflow, rateLimit])
    }
    finally {
      await nuxt.close()
    }
  })

  it("keeps declarative exports and adds the binding to a named environment", async () => {
    const exported = { storage: "sqlite", type: "durable-object" }
    const { wrangler } = await build({ "wrangler.json": JSON.stringify({ env: { staging: { name: "staging" } }, exports: { Cart: exported } }) })
    expect(wrangler).not.toHaveProperty("migrations")
    expect(wrangler.exports).toEqual({ $DurableObject: exported, Cart: exported, ViteHubRateLimit: exported, ViteHubWorkflowConcurrency: exported })
    expect(wrangler).toHaveProperty("env.staging.durable_objects.bindings", [{ class_name: "ViteHubRateLimit", name: "VITEHUB_RATE_LIMIT" }])
  })

  it("rejects a Rate Limit class without SQLite storage", async () => {
    const wrangler = JSON.stringify({ migrations: [{ new_classes: ["ViteHubRateLimit"], tag: "v1" }] })
    await expect(build({ "wrangler.json": wrangler })).rejects.toMatchObject({ code: "VITE_HUB_CLOUDFLARE_DURABLE_OBJECT_NOT_SQLITE" })
  })
})
