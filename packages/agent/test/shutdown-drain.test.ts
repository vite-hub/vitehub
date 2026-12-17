import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"

import { agentRuntimeModule, channelsRuntimeModule } from "../src/vite.ts"

type Drain = (context: { signal: AbortSignal, timeoutMs: number }) => unknown

async function generateQueuePlugin(options: { host?: string, shutdown?: false | { drainMs?: number } }) {
  const { hubAgent } = await import("../src/vite.ts")
  const root = await mkdtemp(join(tmpdir(), "vitehub-agent-shutdown-drain-"))
  try {
    await mkdir(join(root, "server", "agents"), { recursive: true })
    await writeFile(join(root, "server", "agents", "support.ts"), "export default {}", "utf8")
    const plugin = hubAgent({
      providers: { state: { driver: "libsql", url: options.host ? "libsql://state.example.com" : "file:agent-state.sqlite" } },
      ...(options.shutdown === undefined ? {} : { shutdown: options.shutdown }),
    })
    if (typeof plugin.configResolved !== "function") throw new TypeError("Expected Agent configResolved hook.")
    await plugin.configResolved.call({} as never, { command: "build", ...(options.host ? { vitehub: { host: options.host } } : {}), root } as never)
    return await readFile(join(root, ".vitehub/agent/webhook-queue-plugin.ts"), "utf8")
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}

function runQueuePlugin(source: string, options: { dev?: boolean, env?: Record<string, string | undefined> } = {}) {
  const drains = new Map<string, Drain>()
  const drainChat = vi.fn(async (_options: { timeoutMs: number }) => ({ active: 1, interrupted: 0, unsettled: 0 }))
  const queueStop = vi.fn(async () => {})
  const webhookQueueShutdown = vi.fn(async () => {})
  const resumeWebhookQueues = vi.fn(() => queueStop)
  const loadRoutes = vi.fn(async () => ({ resumeWebhookQueues, warmWebhookRoutes: async () => {}, waitUntilFromContext: () => undefined }))
  type RequestHook = (event: { path: string }) => Promise<void> | undefined
  const hooks = new Map<string, RequestHook>()
  const body = source
    .replace('import("./chat-webhook-route")', 'loadRoutes()')
    .replace(/^import .*\n/gm, "")
    .replaceAll("import.meta.dev", String(Boolean(options.dev)))
    .replaceAll("import.meta.prerender", "false")
    .replace("export default ", "return ")
  const plugin = new Function("loadRoutes", "drainInlineChatInvocations", "onShutdown", "webhookQueueShutdown", "process", "setTimeout", "onAgentRoutesLoad", "registerChannelTaskQueueStarter", body)(
    loadRoutes,
    drainChat,
    (_app: unknown, name: string, drain: Drain) => drains.set(name, drain),
    webhookQueueShutdown,
    { env: options.env ?? {} },
    (callback: () => void) => callback(),
    () => {},
    () => () => {},
  ) as (app: { hooks: { hook: (name: string, handler: RequestHook) => void } }) => void
  plugin({ hooks: { hook: (name, handler) => hooks.set(name, handler) } })
  return { drainChat, drains, queueStop, webhookQueueShutdown, loadRoutes, resumeWebhookQueues, request: hooks.get("request") }
}

const context = (timeoutMs: number) => ({ signal: new AbortController().signal, timeoutMs })

describe("generated Agent shutdown drains", () => {
  it("loads routes once for concurrent webhooks and skips unrelated requests", async () => {
    const { request, loadRoutes, resumeWebhookQueues } = runQueuePlugin(await generateQueuePlugin({ host: "vercel" }))
    await request!({ path: "/api/health" })
    expect(loadRoutes).not.toHaveBeenCalled()
    const webhook = { path: "/_vitehub/agents/support/webhooks/telegram" }
    await Promise.all([request!(webhook), request!(webhook)])
    expect(loadRoutes).toHaveBeenCalledOnce()
    expect(resumeWebhookQueues).toHaveBeenCalledOnce()
  })

  it("does not start queues when shutdown races the route import", async () => {
    const { drains, loadRoutes, resumeWebhookQueues } = runQueuePlugin(await generateQueuePlugin({}))
    expect(loadRoutes).toHaveBeenCalledOnce()
    await drains.get("agent.webhook-queues")!(context(0))
    expect(resumeWebhookQueues).not.toHaveBeenCalled()
  })

  it("registers the chat and queue drains with ViteHub shutdown on a persistent server", async () => {
    const source = await generateQueuePlugin({ shutdown: { drainMs: 45_000 } })
    expect(source).toContain(`import { drainInlineChatInvocations, onAgentRoutesLoad, registerChannelTaskQueueStarter, onShutdown } from ${JSON.stringify(agentRuntimeModule("server/internal"))}`)
    expect(source).toContain(`import { webhookQueueShutdown } from ${JSON.stringify(channelsRuntimeModule("server"))}`)
    expect(source).not.toContain("SIGTERM")
    expect(source).not.toContain("process.exit")

    const env: Record<string, string | undefined> = {}
    const { drainChat, drains, queueStop, webhookQueueShutdown } = runQueuePlugin(source, { env })
    expect([...drains.keys()]).toEqual(["agent.chat", "agent.webhook-queues"])
    expect(env.VITEHUB_SHUTDOWN_DRAIN_MS).toBe("45000")

    await drains.get("agent.chat")!(context(45_000))
    expect(drainChat).toHaveBeenCalledWith({ timeoutMs: 45_000 })
    await drains.get("agent.webhook-queues")!(context(45_000))
    expect(queueStop).toHaveBeenCalledOnce()
    expect(webhookQueueShutdown).toHaveBeenCalledOnce()
  })

  it("keeps a budget that the environment already sets", async () => {
    const source = await generateQueuePlugin({ shutdown: { drainMs: 45_000 } })
    const env: Record<string, string | undefined> = { VITEHUB_SHUTDOWN_DRAIN_MS: "5000" }
    runQueuePlugin(source, { env })
    expect(env.VITEHUB_SHUTDOWN_DRAIN_MS).toBe("5000")
  })

  it("does not change the budget without agent.shutdown.drainMs", async () => {
    const source = await generateQueuePlugin({})
    expect(source).not.toContain("VITEHUB_SHUTDOWN_DRAIN_MS")
    expect([...runQueuePlugin(source).drains.keys()]).toEqual(["agent.chat", "agent.webhook-queues"])
  })

  it("does not drain inline Chat invocations in development, when disabled, or on ephemeral hosts", async () => {
    const persistent = await generateQueuePlugin({})
    expect([...runQueuePlugin(persistent, { dev: true }).drains.keys()]).toEqual(["agent.webhook-queues"])

    const disabled = await generateQueuePlugin({ shutdown: false })
    expect(disabled).not.toContain("drainInlineChatInvocations")
    expect([...runQueuePlugin(disabled).drains.keys()]).toEqual(["agent.webhook-queues"])

    const ephemeral = await generateQueuePlugin({ host: "vercel" })
    expect(ephemeral).not.toContain("drainInlineChatInvocations")
    expect([...runQueuePlugin(ephemeral).drains.keys()]).toEqual(["agent.webhook-queues"])
  })
})
