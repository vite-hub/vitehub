import { existsSync, readFileSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { Miniflare } from "miniflare"
import { build, copyPublicAssets, createNitro, prepare } from "nitro/builder"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { hubDaemon } from "../../daemon/src/vite.ts"
import { hubAgent } from "../src/vite.ts"
import { messageCreate, startFakeGateway } from "./fixtures/fake-discord-gateway.ts"

import type { NitroConfig } from "nitro/types"
import type { ConfigEnv, UserConfig } from "vite"
import type { FakeGateway } from "./fixtures/fake-discord-gateway.ts"

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "vitehub-discord-gateway-output-"))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { force: true, recursive: true })
})

async function file(path: string, source: string) {
  await mkdir(join(root, path, ".."), { recursive: true })
  await writeFile(join(root, path), source)
}

function channel(on: string) {
  return `import { discord } from "@vite-hub/channels/adapters"
import { defineChannel } from "@vite-hub/channels"
export default defineChannel({ adapter: discord(), ${on} })
`
}

async function configure(config: UserConfig, command: ConfigEnv["command"] = "build", options: Parameters<typeof hubDaemon>[0] = {}) {
  const plugin = hubDaemon(options)
  const handler = typeof plugin.config === "object" && plugin.config && "handler" in plugin.config ? plugin.config.handler : undefined
  await Reflect.apply(handler!, {}, [config, { command, mode: "production" }])
  return plugin
}

const generated = () => join(root, ".vitehub/nitro/agent/discord-gateway/support.mjs")
const daemonPlugin = () => join(root, ".vitehub/nitro/daemon/plugin.mjs")

describe("the generated Discord Gateway Daemon", () => {
  it("runs on the node host when a Discord Channel has a mention handler", async () => {
    await file("server/channels/support.ts", channel("on: { mention: () => {} }"))
    const plugin = await configure({ root, plugins: [hubAgent()], nitro: { preset: "node-server" } } as UserConfig)
    expect(readFileSync(generated(), "utf8")).toContain("export default discordGatewayDaemon(\"support\")")
    expect(readFileSync(daemonPlugin(), "utf8")).toContain(JSON.stringify(generated()))
    expect(readFileSync(daemonPlugin(), "utf8")).toContain("\"discord-gateway/support\"")
    const [daemons] = plugin.vitehub.inspect()?.definitions ?? []
    expect(await daemons?.list()).toMatchObject([{ name: "discord-gateway/support", source: "vite-plugin-contribution", fields: expect.arrayContaining([{ label: "Reason", value: expect.stringContaining("on.mention") }]) }])
  })

  it("opens one Gateway connection on node when an Agent lists the Discord Channel by name", async () => {
    await file("server/channels/support.ts", channel("on: { mention: () => {} }"))
    await file("server/agents/helper.ts", `import { defineAgent } from "@vite-hub/agent"
export default defineAgent({ channels: ["support"], runtime: false, driver: { run: () => "ok" } })
`)
    const nodeHostOptions = { processDiscordGateway: true, routes: { discordGateway: true } }
    const agent = hubAgent(nodeHostOptions)
    await configure({ root, plugins: [agent], nitro: { preset: "node-server" } } as UserConfig)
    expect(readFileSync(generated(), "utf8")).toContain("export default discordGatewayDaemon(\"support\")")
    if (typeof agent.config !== "function" || typeof agent.configResolved !== "function") throw new Error("Expected the Agent config hooks.")
    await Reflect.apply(agent.config, {}, [{ root }, { command: "build", mode: "production" }])
    await Reflect.apply(agent.configResolved, {}, [{ command: "build", plugins: [], root }])
    expect(readFileSync(join(root, ".vitehub/agent/chat-webhook-route.ts"), "utf8")).toContain("hasDiscordGatewayChannel(agent, [\"support\"])")
  })

  it("rejects two automatic Discord Gateway Channels without an Agent Definition", async () => {
    await file("server/channels/support.ts", channel("on: { mention: () => {} }"))
    await file("server/channels/sales.ts", channel("on: { mention: () => {} }"))
    await expect(configure({ root, plugins: [hubAgent()], nitro: { preset: "node-server" } } as UserConfig)).rejects.toMatchObject({
      code: "AGENT_DISCORD_GATEWAY_CHANNEL_CONFLICT",
    })
    expect(existsSync(generated())).toBe(false)
  })

  it("runs in the ViteHubDaemon Durable Object on Cloudflare", async () => {
    await file("server/channels/support.ts", channel("on: { mention: () => {} }"))
    await configure({ root, plugins: [hubAgent()], nitro: { preset: "cloudflare-module" } } as UserConfig)
    expect(readFileSync(join(root, ".vitehub/nitro/daemon/object.mjs"), "utf8")).toContain(JSON.stringify(generated()))
    expect(readFileSync(join(root, ".vitehub/nitro/daemon/object.mjs"), "utf8")).toContain("\"discord-gateway/support\"")
  })

  it("runs as a Vercel Daemon after `vitehub prepare`", async () => {
    await file("server/channels/support.ts", channel("on: { mention: () => {} }"))
    await file("pnpm-lock.yaml", "")
    const options = { database: true }
    const prepared = await configure({ root, plugins: [hubAgent()], nitro: { preset: "vercel" } } as UserConfig, "serve", options)
    const feature = prepared.vitehub.cli.namespaces?.[0]?.features[0]
    const context = { cwd: root, rootDir: root, stdout: { write: () => true } }
    expect(await feature?.run([], context as never)).toBe(0)
    expect(Object.keys(JSON.parse(await readFile(join(root, "vercel.json"), "utf8")).daemons)).toHaveLength(1)
    await configure({ root, plugins: [hubAgent()], nitro: { preset: "vercel" } } as UserConfig, "build", options)
    expect(readFileSync(daemonPlugin(), "utf8")).toContain("startVercelDaemons(nitroApp, {")
    expect(readFileSync(daemonPlugin(), "utf8")).toContain(JSON.stringify(generated()))
  })

  it.each(["node-server", "cloudflare-module", "vercel"])("is not added on %s when the Discord Channel has no mention handler", async (preset) => {
    await file("server/channels/support.ts", channel("on: { message: () => {} }"))
    await configure({ root, plugins: [hubAgent()], nitro: { preset } } as UserConfig, "build", { database: true })
    expect(existsSync(generated())).toBe(false)
    expect(existsSync(daemonPlugin())).toBe(false)
  })
})

describe("the Discord Gateway Daemon on Cloudflare", () => {
  let fake: FakeGateway

  beforeEach(async () => {
    fake = await startFakeGateway({ heartbeatInterval: 60_000 })
  })

  afterEach(async () => {
    await fake.stop()
  })

  it("claims a Gateway mention in D1 from a cold Durable Object and resumes after a drop", async () => {
    const gateway = resolve(import.meta.dirname, "../src/server/discord-gateway-daemon.ts")
    const database = resolve(import.meta.dirname, "../../database/src/runtime")
    const channels = fileURLToPath(import.meta.resolve("@vite-hub/channels"))
    const channelRuntime = fileURLToPath(import.meta.resolve("@vite-hub/channels/server"))
    await file("server/daemons/gateway.ts", `import { discordGatewayDaemon } from ${JSON.stringify(gateway)}
import { createConfiguredDatabase } from ${JSON.stringify(join(database, "d1.ts"))}
import { runIdempotent } from ${JSON.stringify(join(database, "idempotency.ts"))}
import { defineChannel } from ${JSON.stringify(channels)}
import { setChannelRuntimeRegistry } from ${JSON.stringify(channelRuntime)}
const db = createConfiguredDatabase({ name: "default", cloudflare: { binding: "DB" } }, {})
setChannelRuntimeRegistry({ support: async () => defineChannel({ adapter: { kind: "discord" }, on: { mention: () => {} } }) }, undefined, {
  store: { withIdempotency: (key, fn, options) => runIdempotent(db, key, fn, options) },
})
export default discordGatewayDaemon("support", { url: ${JSON.stringify(fake.url)}, token: "fake-token", backoffMs: 50 })
`)
    await file("route.mjs", `import { getDaemon } from ${JSON.stringify(resolve(import.meta.dirname, "../../daemon/src/runtime.ts"))}\nexport default async () => Response.json(await getDaemon("gateway"))`)
    const config: UserConfig & { nitro?: NitroConfig } = { root, nitro: { preset: "cloudflare-module" } }
    await configure(config, "build", { imports: { cloudflare: resolve(import.meta.dirname, "../../daemon/src/cloudflare.ts") } })
    const nitro = await createNitro({
      ...config.nitro,
      rootDir: root,
      logLevel: 0,
      compatibilityDate: "2026-07-30",
      handlers: [{ route: "/daemon", handler: join(root, "route.mjs") }],
    })
    try {
      await prepare(nitro)
      await copyPublicAssets(nitro)
      await build(nitro)
    }
    finally {
      await nitro.close()
    }
    const server = join(root, ".output/server")
    const modules = (await readdir(server, { recursive: true })).filter(path => path.endsWith(".mjs")).sort((a, b) => Number(b === "index.mjs") - Number(a === "index.mjs"))
    const worker = new Miniflare({
      compatibilityDate: "2026-07-30",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: { DB: "channels" },
      durableObjects: { VITEHUB_DAEMON: { className: "ViteHubDaemon", useSQLite: true } },
      modules: modules.map(path => ({ type: "ESModule" as const, path: join(server, path) })),
      modulesRoot: server,
    })
    try {
      const identified = fake.next(payload => payload.op === 2)
      let daemon: Record<string, unknown> = {}
      for (let tries = 0; tries < 100 && daemon.status !== "running"; tries++) {
        daemon = await (await worker.dispatchFetch("http://app/daemon")).json() as Record<string, unknown>
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      expect(daemon).toMatchObject({ name: "gateway", status: "running" })
      expect(await identified).toMatchObject({ d: { token: "fake-token" } })

      const db = await worker.getD1Database("DB")
      fake.connections[0]!.send(messageCreate(2, { id: "gateway-message", content: "Can you help?", guildId: null }))
      await vi.waitFor(async () => {
        const row = await db.prepare("SELECT result FROM vitehub_idempotency_keys WHERE id = ?").bind('channel-event:["support","gateway-message"]').first()
        expect(row?.result).toContain('"status":"handled"')
      }, { timeout: 5_000 })

      const resumed = fake.next(payload => payload.op === 6)
      fake.connections[0]!.drop()
      expect(await resumed).toEqual({ op: 6, d: { token: "fake-token", session_id: "session-1", seq: 2 } })
      expect(fake.connections.flatMap(connection => connection.received).filter(payload => payload.op === 2)).toHaveLength(1)
    }
    finally {
      await worker.dispose()
    }
  }, 120_000)
})
