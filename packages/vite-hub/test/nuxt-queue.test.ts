import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, expect, it } from "vitest"

import viteHubNuxtModule from "../src/nuxt.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

it("keeps Vercel Queue handlers registered before app templates change contributions", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-nuxt-queue-replay-"))
  roots.push(rootDir)
  const buildDir = join(rootDir, ".nuxt")
  const module = join(rootDir, "consumer.ts")
  await writeFile(module, "export default {}\n")
  await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "nuxt-queue-replay" }))

  let name = "alpha"
  const hooks = new Map<string, Array<(config: Record<string, unknown>) => Promise<void> | void>>()
  const nuxt = {
    hook(name: string, callback: (config: Record<string, unknown>) => Promise<void> | void) {
      hooks.set(name, [...hooks.get(name) ?? [], callback])
    },
    options: {
      buildDir,
      dev: false,
      rootDir,
      serverDir: join(rootDir, "server"),
      srcDir: rootDir,
      vite: { plugins: [{ name: "fixture-queues", vitehub: { queues: () => [{ name, definition: { module } }] } }] },
    },
  }
  const config = { preset: "vercel" } as { preset: string, handlers?: Array<{ handler: string, route?: string }> }
  await viteHubNuxtModule({ host: "vercel", console: false, queue: true }, nuxt)
  for (const hook of hooks.get("nitro:config") ?? []) await hook(config)
  const consumer = config.handlers?.find(entry => entry.route?.startsWith("/api/vitehub/queues/vercel/"))
  if (!consumer) throw new Error("Expected a Vercel Queue handler.")
  const source = await readFile(consumer.handler, "utf8")

  await rm(buildDir, { force: true, recursive: true })
  name = "beta"
  for (const hook of hooks.get("build:before") ?? []) await hook({})
  await expect(readFile(consumer.handler, "utf8")).resolves.toBe(source)
})

it.each([
  { queue: true, viteRoot: "app" },
  { queue: { driver: "cloudflare" as const }, viteRoot: "app" },
  { queue: true, viteRoot: "." },
])("adds Cloudflare Queue bindings to the Nuxt Nitro config (queue: $queue, Vite root: $viteRoot)", async ({ queue, viteRoot }) => {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-nuxt-queue-"))
  roots.push(rootDir)
  const serverDir = join(rootDir, "server")
  await mkdir(join(serverDir, "queues"), { recursive: true })
  await writeFile(join(serverDir, "queues", "sync.ts"), "export default {}\n", "utf8")
  await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "nuxt-queue-app" }), "utf8")
  await mkdir(join(serverDir, "databases"), { recursive: true })
  await writeFile(join(serverDir, "databases", "default.ts"), 'export default defineDatabase({ cloudflare: { binding: "APP_DB", databaseName: "app" }, schema: {} })\n')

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
      vite: { define: {}, root: join(rootDir, viteRoot) },
      vitehub: { host: "cloudflare" as const, database: true, queue },
    },
  }

  await viteHubNuxtModule(undefined, nuxt)
  if (!nitroConfigHook) throw new TypeError("Expected a Nitro config hook.")
  const nitroConfig: Record<string, unknown> = { cloudflare: { wrangler: { name: "nuxt-queue-app" } } }
  await nitroConfigHook(nitroConfig)

  const name = "nuxt-queue-app-queue--73796e63"
  expect(nitroConfig).toMatchObject({
    cloudflare: {
      wrangler: {
        queues: {
          consumers: [{ queue: name }],
          producers: [{ binding: "QUEUE_73796E63", queue: name }],
        },
      },
    },
  })
  const runtime = await readFile(join(rootDir, ".vitehub/nitro/queue/plugin.ts"), "utf8")
  expect(runtime).toContain(`"namePrefix": "nuxt-queue-app-"`)
  expect(runtime).toContain(`"${name}": "sync"`)
  expect(runtime).toContain('import("vite-hub/database")')
  expect(runtime).toContain("withIdempotency")
  expect(runtime).toContain("useOutbox")
  expect(runtime).not.toContain('from "vite-hub/database"')
})
