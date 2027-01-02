import { readdir } from "node:fs/promises"
import { join } from "node:path"

import { Miniflare } from "miniflare"
import { expect, it, onTestFinished } from "vitest"

import { createProject } from "./support/content-cms.ts"

it("answers a webhook alias in a Nuxt Worker, and loads the Agent only for webhooks", { timeout: 300_000 }, async () => {
  const root = await createProject({
    "package.json": JSON.stringify({ name: "nuxt-webhook-alias", private: true, type: "module" }),
    "app.vue": "<template><div>Support</div></template>\n",
    "nuxt.config.ts": `export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  vitehub: { console: false, host: "cloudflare", agent: { routes: { aliases: { "/api/old-hook": { agent: "support", webhook: "hook" } } } } },
})`,
    "server/agents/support.ts": `import { defineAgent } from "vite-hub/agent"
import { usage } from "vite-hub/agent/capabilities"
import { github } from "vite-hub/channels/adapters"
Reflect.set(globalThis, "agentLoads", (Reflect.get(globalThis, "agentLoads") ?? 0) + 1)
export default defineAgent({
  capabilities: [usage()],
  channels: { hook: github({ pullRequest: { workspace: false }, webhooks: { secret: () => "secret" } }) },
  driver: { run: () => "unused" },
  runtime: false,
})
`,
    "server/api/loads.get.ts": "export default () => ({ loads: Reflect.get(globalThis, 'agentLoads') ?? 0 })\n",
  })
  const { build, loadNuxt } = await import("nuxt")
  const nuxt = await loadNuxt({ cwd: root, overrides: { dev: false, logLevel: "silent" } })
  try {
    await build(nuxt)
  }
  finally {
    await nuxt.close()
  }

  const server = join(root, ".output/server")
  const files = (await readdir(server, { recursive: true })).filter(file => file.endsWith(".mjs") && file !== "index.mjs")
  const worker = new Miniflare({
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { CHAT_STATE: { className: "ViteHubAgentStateDO", useSQLite: true } },
    modules: ["index.mjs", ...files].map(file => ({ path: join(server, file), type: "ESModule" as const })),
    modulesRoot: server,
  })
  onTestFinished(() => worker.dispose())
  const loads = async () => await (await worker.dispatchFetch("http://localhost/api/loads")).json()

  expect((await worker.dispatchFetch("http://localhost/")).status).toBe(200)
  expect(await loads()).toEqual({ loads: 0 })
  expect((await worker.dispatchFetch("http://localhost/api/old-hook", { body: "{}", method: "POST" })).status).toBe(401)
  expect(await loads()).toEqual({ loads: 1 })
})
