import { spawn } from "node:child_process"
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { createServer as createNetServer } from "node:net"
import { join, resolve } from "node:path"

import { findViteHubNitroDevEnvironment } from "@vite-hub/internal/dev-endpoint"
import { isPlainObject } from "@vite-hub/internal/object"
import { createBuilder, createServer, isRunnableDevEnvironment, type Plugin } from "vite"
import { describe, expect, it, onTestFinished } from "vitest"

import { vitehub } from "../src/index.ts"
import { frameworkPluginName, isSharedRuntimeImport } from "../src/internal/shared-runtime.ts"
import viteHubNuxt from "../src/nuxt.ts"
import { createNuxt } from "./support/nuxt-nitro-build.ts"
import { tempDir, tempNuxtFixture } from "./support/slice-b/temp-dir.ts"

const options = { agent: false, console: false, database: false, env: false, host: "node", kv: true, queue: true } as const

async function appWithFrameworkQueueSender(): Promise<string> {
  const root = await tempDir(".shared-runtime-", import.meta.dirname)
  await mkdir(join(root, "server/queues"), { recursive: true })
  await mkdir(join(root, "app"))
  await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
  await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}\n')
  await writeFile(join(root, "server/queues/ping.ts"), `
    import { kv } from "vite-hub/kv"
    import { defineQueue } from "vite-hub/queue"
    export default defineQueue({ run: async ({ payload }) => { await kv.set("ping", payload.tag) } })
  `)
  await writeFile(join(root, "app/entry-server.ts"), `
    import { kv } from "vite-hub/kv"
    import { useQueue } from "vite-hub/queue"
    export default {
      async fetch(request) {
        const tag = new URL(request.url).searchParams.get("tag")
        if (tag === "runner") return Response.json({ runnerImport: typeof globalThis.__VITE_ENVIRONMENT_RUNNER_IMPORT__ })
        const [error] = await useQueue("ping").send({ tag })
        if (error) return Response.json({ code: error.code }, { status: 500 })
        for (let attempt = 0; attempt < 50; attempt++) {
          const [, value] = await kv.get("ping")
          if (value?.endsWith(tag)) return Response.json({ delivered: value })
          await new Promise(done => setTimeout(done, 100))
        }
        return Response.json({ code: "NOT_DELIVERED" }, { status: 500 })
      },
    }
  `)
  return root
}

async function pluginNames(option: unknown): Promise<string[]> {
  const resolved = await option
  if (Array.isArray(resolved)) return (await Promise.all(resolved.map(pluginNames))).flat()
  return isPlainObject(resolved) && typeof resolved.name === "string" ? [resolved.name] : []
}

const frameworkPlugin: Plugin = { name: frameworkPluginName, enforce: "pre", config: () => ({ nitro: { devServer: { runner: "self" } } }) }

const page = (tag: string) => new Request(`http://localhost:5173/page?tag=${tag}`, { headers: { accept: "text/html" } })

describe("ViteHub imports in a framework server environment", () => {
  it("shares server imports and keeps client imports in the framework", () => {
    expect(["vite-hub/kv", "vite-hub/auth/server", "@vite-hub/queue", "@vite-hub/database/postgres"].filter(id => !isSharedRuntimeImport(id))).toEqual([])
    expect(["vite-hub", "vite-hub/auth/vue", "vite-hub/agent/react", "@vite-hub/agent/svelte", "vite-hub/ui", "vite-hub/ui/styles.css", "vite-hub/comments/card.js", "@vite-hub/ui", "@vite-hub/blob/client", "nitro/h3"].filter(isSharedRuntimeImport)).toEqual([])
  })

  it.each([
    { nitroViteEnvironment: true, dev: true },
    { nitroViteEnvironment: true, dev: false },
    { nitroViteEnvironment: false, dev: true },
    { nitroViteEnvironment: false, dev: false },
  ])("stays out of Nuxt, which runs its own Nitro (nitroViteEnvironment: $nitroViteEnvironment, dev: $dev)", async ({ nitroViteEnvironment, dev }) => {
    const { app } = await tempNuxtFixture()
    const { nitroConfig, nuxt } = createNuxt(app, dev)
    nuxt.options.experimental.nitroViteEnvironment = nitroViteEnvironment
    await viteHubNuxt(options, nuxt)
    const { rollupConfig } = await nitroConfig()

    expect(await pluginNames(vitehub(options))).toContain("vite-hub/shared-runtime")
    expect(await pluginNames(nuxt.options.vite.plugins)).not.toContain("vite-hub/shared-runtime")
    expect(await pluginNames(isPlainObject(rollupConfig) ? rollupConfig.plugins : [])).not.toContain("vite-hub/shared-runtime")
  })

  it("uses the Nitro module instances in dev, also after a queue handler changes", { timeout: 120_000 }, async () => {
    const root = await appWithFrameworkQueueSender()
    const server = await createServer({
      appType: "custom", root, configFile: false, logLevel: "silent",
      plugins: [vitehub(options)],
      server: { middlewareMode: true, hmr: false, ws: false },
    })
    onTestFinished(() => server.close())
    const environment = findViteHubNitroDevEnvironment(server)
    if (!environment) throw new Error("Expected a Nitro dev environment.")

    const runner = await environment.dispatchFetch(page("runner"))
    expect(await runner.json(), "The Nitro dev worker must define `__VITE_ENVIRONMENT_RUNNER_IMPORT__`. `sharedRuntimePlugin` needs it.").toEqual({ runnerImport: "function" })

    const first = await environment.dispatchFetch(page("first"))
    expect(await first.json()).toEqual({ delivered: "first" })

    const handler = join(root, "server/queues/ping.ts")
    await writeFile(handler, (await readFile(handler, "utf8")).replace("payload.tag", '"edited:" + payload.tag'))
    await expect.poll(async () => (await environment.dispatchFetch(page("second"))).json(), { interval: 500, timeout: 30_000 }).toEqual({ delivered: "edited:second" })
  })

  it.each([
    { mode: "without", instances: "its own", plugins: [], outcome: "QUEUE_DEFINITION_NOT_FOUND" },
    { mode: "with", instances: "Nitro", plugins: [frameworkPlugin], outcome: { delivered: "page" } },
  ])("uses $instances module instances in a runnable environment $mode the framework plugin", { timeout: 120_000 }, async ({ plugins, outcome }) => {
    const root = await appWithFrameworkQueueSender()
    const server = await createServer({
      appType: "custom", root, configFile: false, logLevel: "silent",
      environments: { framework: {} },
      plugins: [...plugins, vitehub(options)],
      server: { middlewareMode: true, hmr: false, ws: false },
    })
    onTestFinished(() => server.close())
    const nitro = findViteHubNitroDevEnvironment(server)
    const framework = server.environments.framework
    if (!nitro || !framework || !isRunnableDevEnvironment(framework)) throw new Error("Expected a Nitro and a runnable framework environment.")
    await nitro.dispatchFetch(page("runner"))

    const entry = await framework.runner.import(join(root, "app/entry-server.ts"))
    const delivery = entry.default.fetch(page("page")).then((response: Response) => response.json(), (error: { code?: string }) => error.code)
    expect(await delivery).toEqual(outcome)
  })

  it.each([
    { specifier: "vite-hub/database", feature: "Database" },
    { specifier: "vite-hub/blob", feature: "Blob" },
  ])("fails the build when framework server code imports $specifier while $feature is off", { timeout: 240_000 }, async ({ specifier, feature }) => {
    const root = await appWithFrameworkQueueSender()
    await writeFile(join(root, "app/entry-server.ts"), `import * as feature from ${JSON.stringify(specifier)}\nexport default { fetch: () => Response.json(Object.keys(feature)) }\n`)
    const builder = await createBuilder({ configFile: false, logLevel: "silent", plugins: [vitehub(options)], root })

    await expect(builder.buildApp()).rejects.toThrow(`${feature} is disabled but`)
  })

  it("bundles one copy of the runtime in a Node build", { timeout: 240_000 }, async () => {
    const root = await appWithFrameworkQueueSender()
    const builder = await createBuilder({ configFile: false, logLevel: "silent", plugins: [vitehub(options)], root })
    await builder.buildApp()

    const port = await new Promise<number>((done) => {
      const probe = createNetServer().listen(0, "127.0.0.1", () => {
        const address = probe.address()
        probe.close(() => done(typeof address === "object" && address ? address.port : 0))
      })
    })
    const built = spawn(process.execPath, [join(root, ".output/server/index.mjs")], { env: { ...process.env, HOST: "127.0.0.1", NODE_ENV: "production", PORT: String(port) }, stdio: "ignore" })
    onTestFinished(() => { built.kill() })
    await expect.poll(async () => (await fetch(`http://127.0.0.1:${port}/page?tag=built`, { headers: { accept: "text/html" } })).json(), { interval: 200, timeout: 30_000 }).toEqual({ delivered: "built" })
  })
})
