import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { VITEHUB_NITRO_CONFIG_CONTEXT } from "@vite-hub/internal/build/vite"
import { afterEach, describe, expect, it, vi } from "vitest"

import { normalizeQueueOptions } from "../../queue/src/config.ts"
import { closeLocalQueues, createLocalQueueRuntimeClient, startLocalQueue } from "../../queue/src/internal/runtime/local-client.ts"
import { setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../../queue/src/internal/runtime/state.ts"
import { hubQueue } from "../../queue/src/vite.ts"
import { setChannelRuntimeRegistry, useChannel } from "../src/server.ts"
import { hubChannels } from "../src/vite.ts"

import type { QueueDefinitionRegistry } from "../../queue/src/types.ts"
import type { AgentChannelLoader, ChannelDefinitionRegistry, ChannelEventJob, ChannelStore } from "../src/types.ts"

const roots: string[] = []
const queueName = "vitehub-channels"
const queueHex = Buffer.from(queueName).toString("hex")
const imports = {
  queueImport: pathToFileURL(resolve(import.meta.dirname, "../../queue/src/index.ts")).href,
  serverImport: pathToFileURL(resolve(import.meta.dirname, "../src/server.ts")).href,
}
const definitionImport = pathToFileURL(resolve(import.meta.dirname, "../src/index.ts")).href

afterEach(async () => {
  closeLocalQueues()
  setQueueRuntimeConfig(undefined)
  setQueueRuntimeRegistry(undefined)
  setChannelRuntimeRegistry(undefined)
  vi.unstubAllGlobals()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function createProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-channels-receive-hosts-"))
  roots.push(root)
  await mkdir(join(root, "server", "channels"), { recursive: true })
  await writeFile(join(root, "server", "channels", "bluesky.ts"), [
    `import { defineChannel } from ${JSON.stringify(definitionImport)}`,
    "",
    "export default defineChannel({",
    "  adapter: { kind: 'firehose', receive: post => ({ name: 'mention', id: post.uri, data: post }) },",
    "  on: {",
    "    mention: (event) => {",
    "      globalThis.__mentions.push(event.id)",
    "      if (globalThis.__mentions.length === 1) throw new Error('model is down')",
    "    },",
    "  },",
    "})",
    "",
  ].join("\n"))
  return root
}

type ConfigHook = (config: Record<string, unknown>, env?: { command: string }) => Promise<unknown>
type ConfigResolvedHook = (config: unknown) => Promise<void>

async function configure(preset: string, driver?: "cloudflare" | "vercel", projectRoot?: string) {
  const root = projectRoot ?? await createProject()
  const channels = hubChannels({}, imports)
  const queue = hubQueue(driver ? { driver } : undefined)
  const config: Record<string, unknown> = { nitro: { preset }, plugins: [channels, queue], root, [VITEHUB_NITRO_CONFIG_CONTEXT]: true }
  await (channels.config as unknown as ConfigHook)(config, { command: "build" })
  await (queue.config as unknown as ConfigHook)(config, { command: "build" })
  await (queue.configResolved as unknown as ConfigResolvedHook)({ build: { outDir: "dist" }, command: "build", resolve: { alias: [] }, ...config })
  return { config, root }
}

describe("receive() on each host", () => {
  it("runs the on handler through the generated Queue on a Node server, and retries a throw", async () => {
    const root = await createProject()
    const entry = join(root, "server", "channels", "bluesky.ts")
    await rename(entry, join(root, "mentions.ts"))
    await writeFile(entry, 'export { default } from "../../mentions.ts"\n')
    await configure("node-server", undefined, root)
    const queueRegistryFile = join(root, ".vitehub", "queue", "registry.mjs")
    expect(await readFile(queueRegistryFile, "utf8")).toContain(`[${JSON.stringify(queueName)}]`)
    expect(await readFile(join(root, ".vitehub", "nitro", "queue", "plugin.ts"), "utf8")).toContain("startLocalQueue(queueConfig)")

    const mentions: string[] = []
    vi.stubGlobal("__mentions", mentions)
    const { default: queues } = await import(/* @vite-ignore */ pathToFileURL(queueRegistryFile).href) as { default: QueueDefinitionRegistry }
    const queueConfig = normalizeQueueOptions({ base: join(root, "jobs") }, { hosting: "node-server" })!
    setQueueRuntimeConfig(queueConfig, createLocalQueueRuntimeClient)
    setQueueRuntimeRegistry(queues)
    startLocalQueue(queueConfig)
    const channelRegistry = await import(/* @vite-ignore */ pathToFileURL(join(root, ".vitehub", "nitro", "channels", "registry.ts")).href) as {
      default: ChannelDefinitionRegistry
      enqueue?: (job: ChannelEventJob) => Promise<unknown>
      loadAgentChannel?: AgentChannelLoader
      store?: ChannelStore
    }
    expect(channelRegistry.enqueue).toBeTypeOf("function")
    setChannelRuntimeRegistry(channelRegistry.default, undefined, { enqueue: channelRegistry.enqueue })

    const post = { uri: "at://did:plc:alice/app.bsky.feed.post/1", text: "@bot https://vitehub.dev" }
    const [error, receipt] = await useChannel("bluesky" as string).receive(post)
    const [, repeat] = await useChannel("bluesky" as string).receive(post)

    expect(error).toBeUndefined()
    expect(receipt?.status).toBe("queued")
    expect(repeat?.status).toBe("duplicate")
    await vi.waitFor(() => expect(mentions).toEqual([post.uri]), { timeout: 5_000 })
    const queueRetryDelay = 10_000
    await vi.waitFor(() => expect(mentions).toEqual([post.uri, post.uri]), { timeout: queueRetryDelay * 2, interval: 250 })
  }, 30_000)

  it("adds the Queue binding and consumer on Cloudflare", async () => {
    const { config } = await configure("cloudflare_module", "cloudflare")
    expect(config.nitro).toHaveProperty("cloudflare.wrangler.queues.producers", [{ binding: `QUEUE_${queueHex.toUpperCase()}`, queue: `queue--${queueHex}` }])
    expect(config.nitro).toHaveProperty("cloudflare.wrangler.queues.consumers", [expect.objectContaining({ queue: `queue--${queueHex}` })])
  })

  it("adds the Queue consumer route on Vercel", async () => {
    const { config } = await configure("vercel", "vercel")
    expect(config.nitro).toHaveProperty(["vercel", "functionRules", `/api/vitehub/queues/vercel/${queueName}`, "experimentalTriggers", 0, "type"], "queue/v2beta")
  })

  it("adds no Channel Queue when there are no discovered Channels", async () => {
    const root = await createProject()
    await rm(join(root, "server", "channels", "bluesky.ts"))
    const channels = hubChannels({}, imports)
    const queue = hubQueue()
    const config: Record<string, unknown> = { nitro: { preset: "node-server" }, plugins: [channels, queue], root, [VITEHUB_NITRO_CONFIG_CONTEXT]: true }
    await (channels.config as unknown as ConfigHook)(config, { command: "build" })
    await (queue.config as unknown as ConfigHook)(config, { command: "build" })
    expect(await channels.vitehub.queues({ projectRoot: root, plugins: [channels, queue] })).toEqual([])
  })
})
