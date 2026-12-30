import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, expect, it } from "vitest"

import viteHubNuxtModule from "../src/nuxt.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

it.each([
  {
    workflow: true,
    names: ["workflow--73796e63", "workflow--68656c6c6f", "workflow--766974656875622d6167656e742d696e766f6-2e47be8a71303eac"],
  },
  {
    workflow: { namePrefix: "shop-" },
    names: ["shop-workflow--73796e63", "shop-workflow--68656c6c6f", "shop-workflow--766974656875622d6167656e742d696e-fc4dfe25014305c5"],
  },
])("names the Cloudflare Workflows of a Nuxt app (workflow: $workflow)", async ({ names, workflow }) => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-nuxt-workflow-"))
  roots.push(rootDir)
  const serverDir = join(rootDir, "server")
  await mkdir(join(serverDir, "workflows"), { recursive: true })
  await mkdir(join(serverDir, "agents"), { recursive: true })
  await writeFile(join(serverDir, "workflows", "sync.ts"), "export default defineWorkflow({ run: async () => 'ok' })\n")
  await writeFile(join(serverDir, "agents", "hello.ts"), "export default defineAgent({ driver: { run: () => 'ok' } })\n")
  await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "nuxt-workflow-app" }))

  let nitroConfigHook: ((config: Record<string, unknown>) => Promise<void>) | undefined
  const nuxt = {
    hook(name: string, callback: (config: Record<string, unknown>) => Promise<void>) {
      if (name === "nitro:config") nitroConfigHook = callback
    },
    options: {
      buildDir: join(rootDir, ".nuxt"),
      dev: false,
      rootDir,
      serverDir,
      srcDir: join(rootDir, "app"),
      vite: { define: {}, root: join(rootDir, "app") },
      vitehub: { host: "cloudflare" as const, agent: true, console: false, workflow },
    },
  }

  await viteHubNuxtModule(undefined, nuxt)
  if (!nitroConfigHook) throw new TypeError("Expected a Nitro config hook.")
  const nitroConfig: { cloudflare: { wrangler: { name: string, workflows?: Array<{ binding: string, name: string }> } } } = { cloudflare: { wrangler: { name: "nuxt-workflow-app" } } }
  await nitroConfigHook(nitroConfig)

  const workflows = nitroConfig.cloudflare.wrangler.workflows ?? []
  expect(workflows.map(entry => entry.name).toSorted()).toEqual(names.toSorted())
  expect(workflows.map(entry => entry.binding)).toContain("WORKFLOW_73796E63")
}, 60_000)
