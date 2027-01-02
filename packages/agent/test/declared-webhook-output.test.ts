import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, readdir, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { join, resolve } from "node:path"

import { Miniflare } from "miniflare"
import { nitro } from "nitro/vite"
import { createBuilder } from "vite"
import { expect, it } from "vitest"

import { hubAgent } from "../src/vite.ts"
import { tempDir } from "./support/temp-dir-g.ts"

const packageRoot = resolve(import.meta.dirname, "..")
const secret = { "x-test-secret": "secret" }

type Send = (path: string, init?: { body?: string, headers?: Record<string, string>, method?: string }) => Promise<{ headers: { get: (name: string) => string | null }, json: () => Promise<unknown>, status: number }>

async function buildApp(preset: string, options: { agent: string, aliases?: Record<string, { agent: string, webhook: string }>, baseURL?: string }) {
  const root = await tempDir("vitehub-declared-webhook-")
  await mkdir(join(root, "node_modules/@vite-hub"), { recursive: true })
  await mkdir(join(root, "server/agents"), { recursive: true })
  await symlink(packageRoot, join(root, "node_modules/@vite-hub/agent"), "dir")
  for (const name of ["@vite-hub/channels", "h3", "nitro"]) await symlink(join(packageRoot, "node_modules", name), join(root, "node_modules", name), "dir")
  await writeFile(join(root, "package.json"), `{ "type": "module" }`)
  await writeFile(join(root, "server/agents/support.ts"), options.agent)
  await writeFile(join(root, "loads.ts"), "export default () => ({ loads: Reflect.get(globalThis, 'agentLoads') ?? 0 })")
  const builder = await createBuilder({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [hubAgent({ routes: { aliases: options.aliases ?? {} } }), nitro()],
    nitro: { preset, baseURL: options.baseURL, compatibilityDate: "2026-07-30", handlers: [{ route: "/loads", handler: join(root, "loads.ts") }] },
  } as Parameters<typeof createBuilder>[0])
  await builder.buildApp()
  return join(root, ".output/server")
}

async function startNode(server: string, check: (send: Send) => Promise<void>) {
  const probe = createServer().listen(0, "127.0.0.1")
  await once(probe, "listening")
  const address = probe.address()
  if (!address || typeof address === "string") throw new Error("Could not allocate a test port")
  probe.close()
  const child = spawn(process.execPath, [join(server, "index.mjs")], { env: { ...process.env, HOST: "127.0.0.1", PORT: String(address.port) }, stdio: ["ignore", "pipe", "inherit"] })
  try {
    await once(child.stdout, "data")
    await check((path, init) => fetch(`http://127.0.0.1:${address.port}${path}`, init))
  }
  finally {
    if (child.kill()) await once(child, "close")
  }
}

async function startCloudflare(server: string, check: (send: Send) => Promise<void>) {
  const modules = (await readdir(server, { recursive: true })).filter(path => path.endsWith(".mjs")).sort((a, b) => Number(b === "index.mjs") - Number(a === "index.mjs"))
  const worker = new Miniflare({
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { CHAT_STATE: { className: "ViteHubAgentStateDO", useSQLite: true } },
    modules: modules.map(path => ({ type: "ESModule" as const, path: join(server, path) })),
    modulesRoot: server,
  })
  try {
    await check((path, init) => worker.dispatchFetch(`http://app${path}`, init))
  }
  finally {
    await worker.dispose()
  }
}

const agent = (channels: string) => `import { defineAgent } from "@vite-hub/agent"
import { usage } from "@vite-hub/agent/capabilities"
import { channelAdapter, defineChannelTrigger } from "@vite-hub/agent/channels"
import { github } from "@vite-hub/channels/adapters"
Reflect.set(globalThis, "agentLoads", (Reflect.get(globalThis, "agentLoads") ?? 0) + 1)
export default defineAgent({ runtime: false, driver: { run: () => "unused" }, capabilities: [usage()], channels: { ${channels} } })
`

const builtIn = "/_vitehub/agents/support/webhooks/hook"
const hosts = [["node-server", startNode], ["cloudflare-module", startCloudflare]] as const

it.each(hosts)("answers the first webhook on %s when the build knows every webhook path, without an Agent load for other requests on Workers", async (preset, start) => {
  const server = await buildApp(preset, {
    agent: agent(`hook: github({ pullRequest: { workspace: false }, webhooks: { secret: () => "secret" } })`),
    aliases: { "/api/old-hook": { agent: "support", webhook: "hook" }, "/api/slash-hook/": { agent: "support", webhook: "hook" } },
  })
  await start(server, async idle => {
    for (const [path, method] of [["/", "GET"], ["/missing", "POST"], ["/api/old-hook/child", "POST"]] as const) {
      expect((await idle(path, { method })).status).toBe(404)
    }
    if (preset === "cloudflare-module") expect(await (await idle("/loads")).json()).toEqual({ loads: 0 })
  })

  for (const path of ["/api/old-hook", "/api/old-hook/", "/api/old-hook?token=1", "/api/slash-hook", "/api/slash-hook/", builtIn]) {
    await start(server, async probe => {
      expect((await probe(path, { method: "HEAD" })).headers.get("x-vitehub-channel-provider"), path).toBe("github")
      expect(await (await probe("/loads")).json()).toEqual({ loads: 1 })
    })
    await start(server, async send => {
      expect((await send(path, { body: "{}", method: "POST" })).status, path).toBe(401)
    })
    await start(server, async send => {
      expect((await send(path)).status, path).toBe(405)
    })
  }
}, 180_000)

it.each(hosts)("answers the first request for a custom or dynamic webhook path on %s", async (preset, start) => {
  const server = await buildApp(preset, {
    agent: `const dynamicPath = ["", "api", "dynamic"].join("/")
${agent(`
      custom: channelAdapter("custom", { messages: false, triggers: { webhook: defineChannelTrigger({ invoke: () => Response.json({ ok: "custom" }) }) }, webhooks: { path: "/api/custom", aliases: ["/api/custom-old"], secretHeader: "x-test-secret", secret: () => "secret" } }),
      dynamic: channelAdapter("dynamic", { messages: false, triggers: { webhook: defineChannelTrigger({ invoke: () => Response.json({ ok: "dynamic" }) }) }, webhooks: { path: dynamicPath, secretHeader: "x-test-secret", secret: () => "secret" } }),
    `)}`,
    aliases: { "/api/alias": { agent: "support", webhook: "custom" } },
  })
  for (const [path, ok] of [["/api/custom", "custom"], ["/api/custom/", "custom"], ["/api/custom-old", "custom"], ["/api/dynamic", "dynamic"], ["/api/alias/", "custom"]] as const) {
    await start(server, async send => {
      const response = await send(path, { body: "{}", headers: secret, method: "POST" })
      expect(response.status, path).toBe(200)
      expect(await response.json()).toEqual({ ok })
    })
    await start(server, async send => {
      expect((await send(path)).status, path).toBe(405)
    })
  }
}, 180_000)

it.each(hosts)("answers the first webhook below a base URL on %s", async (preset, start) => {
  const server = await buildApp(preset, {
    agent: agent(`hook: github({ pullRequest: { workspace: false }, webhooks: { secret: () => "secret" } })`),
    aliases: { "/api/old-hook": { agent: "support", webhook: "hook" }, "/portal/api/old-hook": { agent: "support", webhook: "hook" } },
    baseURL: "/portal/",
  })
  for (const path of ["/api/old-hook", "/portal/api/old-hook", "/portal/api/old-hook/", `/portal${builtIn}`]) {
    await start(server, async send => {
      expect((await send(path, { body: "{}", method: "POST" })).status, path).toBe(401)
    })
  }
  await start(server, async idle => {
    await idle("/portal/missing")
    if (preset === "cloudflare-module") expect(await (await idle("/portal/loads")).json()).toEqual({ loads: 0 })
  })
}, 180_000)
