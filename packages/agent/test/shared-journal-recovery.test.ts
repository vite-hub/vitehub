import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createMemoryLeaseStore } from "@vite-hub/runtime"
import { Chat, Message } from "chat"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defineChatCapability } from "../src/chat-trigger.ts"
import { agentWorkflow, defineAgent, defineCapability, runAgent, startAgentInvocation } from "../src/index.ts"
import { setAgentWorkflowRuntimeLoaders } from "../src/internal/workflow-runtime-loaders.ts"
import { agentInvocationId, defineAgentInvocations } from "../src/invocations.ts"
import { installAgentInvocationsOverride } from "../src/invocations/app.ts"
import { createPostgresAgentInvocationStore } from "../src/invocations/postgres-store.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { createChannelWebhookRouteHandler, drainInlineChatInvocations } from "../src/server/internal.ts"
import * as recoverySweep from "../src/server/recovery-sweep.ts"
import { createLibsqlAgentState } from "../src/state/sqlite.ts"

import type { LeaseStore } from "@vite-hub/runtime"
import type { Adapter, ChatInstance, WebhookOptions } from "chat"

vi.setConfig({ testTimeout: 30_000 })

const indexKey = "chat:support:telegram:vitehub:interrupted-chat"
const webhookUrl = "https://example.com/_vitehub/agents/support/webhooks/telegram"

function telegramAdapter() {
  let chat: ChatInstance | undefined
  let sent = 0
  const adapter = {
    channelIdFromThreadId: (threadId: string) => threadId,
    editMessage: vi.fn(async (threadId: string, messageId: string, message: unknown) => ({ id: messageId, raw: { message }, threadId })),
    fetchMessages: vi.fn(async () => ({ messages: [] })),
    handleWebhook: vi.fn(async (request: Request, webhookOptions?: WebhookOptions) => {
      const body = await request.json() as { message?: { chat: { id: number }, message_id: number, text: string } }
      if (!body.message || !chat) return Response.json({ ok: true })
      const message = telegramMessage(body.message.message_id, body.message.chat.id, body.message.text)
      chat.processMessage(adapter as unknown as Adapter, message.threadId, message, webhookOptions).catch(() => undefined)
      return Response.json({ ok: true })
    }),
    initialize: vi.fn(async (instance: ChatInstance) => {
      chat = instance
    }),
    isDM: () => true,
    name: "telegram",
    postMessage: vi.fn(async (threadId: string, message: unknown) => ({ id: `sent-${++sent}`, raw: { message }, threadId })),
    startTyping: vi.fn(async () => {}),
    userName: "vitehub",
  }
  return adapter
}

function telegramMessage(id: number, chatId: number, text: string): Message {
  return new Message({
    attachments: [],
    author: { fullName: "Maxi", isBot: false, isMe: false, userId: String(chatId), userName: "maxi" },
    formatted: { children: [], type: "root" },
    id: String(id),
    isMention: false,
    metadata: { dateSent: new Date(), edited: false },
    raw: {},
    text,
    threadId: `telegram:${chatId}`,
  })
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  setAgentWorkflowRuntimeLoaders({
    state: () => import("@vite-hub/workflow/runtime/state"),
    workflow: () => import("@vite-hub/workflow"),
  })
  vi.restoreAllMocks()
  await drainInlineChatInvocations({ timeoutMs: 0 })
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  installAgentInvocationsOverride(undefined)
})

async function sharedFiles() {
  const directory = await mkdtemp(join(tmpdir(), "vitehub-shared-journal-recovery-"))
  cleanups.push(() => rm(directory, { force: true, recursive: true }))
  return { journal: `file:${join(directory, "journal.sqlite")}`, state: `file:${join(directory, "state.sqlite")}` }
}

function orderTurn(modelId = "vitehub-inline-chat-step-test", oversized = false) {
  const usage = { inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 }, outputTokens: { reasoning: 0, text: 1, total: 1 } }
  const prompts: string[] = []
  let reachCharge = () => {}
  const chargeStarted = new Promise<void>((resolve) => { reachCharge = resolve })
  const lookup = vi.fn(async () => ({ found: oversized ? "x".repeat(1_048_577) : "order-42" }))
  const charge = vi.fn(async (_input: unknown, context?: { abortSignal?: AbortSignal }) => {
    if (charge.mock.calls.length > 1) return { charged: true }
    reachCharge()
    return await new Promise<never>((_resolve, reject) => {
      context?.abortSignal?.addEventListener("abort", () => reject(context.abortSignal?.reason), { once: true })
    })
  })
  const model = {
    async doStream(options: { prompt: unknown }) {
      const prompt = JSON.stringify(options.prompt)
      prompts.push(prompt)
      const parts = prompt.includes("\"type\":\"tool-result\"")
        ? [{ id: "text-1", type: "text-start" }, { delta: "Done.", id: "text-1", type: "text-delta" }, { id: "text-1", type: "text-end" }, { finishReason: { raw: "stop", unified: "stop" }, type: "finish", usage }]
        : [...["lookup", "charge"].map(toolName => ({ input: "{}", toolCallId: `call-${toolName}`, toolName, type: "tool-call" })), { finishReason: { raw: "tool_calls", unified: "tool-calls" }, type: "finish", usage }]
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of [{ type: "stream-start", warnings: [] }, ...parts]) controller.enqueue(part)
            controller.close()
          },
        }),
      }
    },
    modelId,
    provider: "test",
    specificationVersion: "v3",
    supportedUrls: {},
  }
  const inputSchema = { properties: {}, type: "object" as const }
  const tools = defineCapability({
    id: "order-tools",
    tools: {
      charge: { execute: charge, inputSchema, name: "charge" },
      lookup: { execute: lookup, inputSchema, name: "lookup", replay: oversized ? "never" : "safe" },
    },
  })
  return { charge, chargeStarted, lookup, model, prompts, tools }
}

async function startProcess(files: Awaited<ReturnType<typeof sharedFiles>>, prompts: string[], options: { blockFirstRun?: boolean; failOpen?: boolean; leaseMs?: number; order?: ReturnType<typeof orderTurn>; stepLog?: boolean; storeTimeoutMs?: number; workflow?: boolean } = {}) {
  const state = createLibsqlAgentState({ url: files.state })
  const store = createLibsqlAgentInvocationStore({ url: files.journal })
  let stopped: Promise<void> | undefined
  let wake = () => {}
  const journal = {
    ...Object.fromEntries(Object.entries(store).map(([name, operation]) => [name, (...args: unknown[]) => stopped ? stopped.then(() => Reflect.apply(operation, store, args)) : Reflect.apply(operation, store, args)])) as typeof store,
    claim: (...[id, claimId, leaseMs, claimOptions]: Parameters<typeof store.claim>) => stopped ? stopped.then(() => false) : store.claim(id, claimId, options.leaseMs ?? leaseMs, claimOptions),
    getClaimToken: async () => undefined,
    ...(options.failOpen ? { open: async () => { throw new Error("Store unavailable") } } : {}),
  }
  const adapter = telegramAdapter()
  const agent = defineAgent({
    capabilities: [
      defineChatCapability({
        platforms: { telegram: () => adapter as unknown as Adapter },
        webhooks: { telegram: {} },
      }),
      ...(options.order ? [options.order.tools] : []),
    ],
    driver: options.order ? { model: options.order.model as never } : {
      run: async ({ input }: { input: { abortSignal?: AbortSignal } }) => {
        prompts.push(JSON.stringify(input))
        if (options.blockFirstRun && prompts.length === 1) {
          await new Promise<never>((_resolve, reject) => {
            input.abortSignal?.addEventListener("abort", () => reject(input.abortSignal?.reason), { once: true })
          })
        }
        return "done"
      },
    },
    invocations: defineAgentInvocations({ stepLog: options.stepLog, store: journal, storeTimeoutMs: options.storeTimeoutMs }),
    name: "support",
    runtime: options.workflow ? agentWorkflow("support") : false,
  })
  const handler = createChannelWebhookRouteHandler(agent as never)
  await state.connect()
  const stops: (() => Promise<void>)[] = []
  cleanups.push(async () => {
    await Promise.all(stops.map(stop => stop()))
    await state.disconnect()
  })
  const routeOptions = { agentIdentity: { name: "support" }, state, webhookState: state }
  return {
    adapter,
    state,
    store: journal,
    async say(id: number, text: string) {
      const response = await handler(new Request(webhookUrl, {
        body: JSON.stringify({ message: { chat: { id: 456 }, date: Math.floor(Date.now() / 1000), from: { id: 456 }, message_id: id, text }, update_id: id }),
        method: "POST",
      }), "telegram", { ...routeOptions, waitUntil: () => undefined })
      expect(response.status).toBe(200)
    },
    stop() {
      stopped = new Promise((resolve) => { wake = resolve })
    },
    wake: () => wake(),
    boot({ recoverAtStartup = true, ...options }: { recoverOnRequest?: boolean, recoverySweep?: { leases: LeaseStore, intervalMs?: number, withoutQueue?: boolean }, discoveredJournalNames?: string[], recoverAtStartup?: boolean } = {}) {
      stops.push(handler.resume({ ...routeOptions, ...options, recoverInterruptedBefore: recoverAtStartup ? Date.now() : undefined }))
    },
  }
}

async function writeInterruptedTurn(files: Awaited<ReturnType<typeof sharedFiles>>, runId: string, messageId = 3001, chatId = 456, journal: { claimLeaseMs?: number, status?: "running" | "failed" } = {}) {
  const state = createLibsqlAgentState({ url: files.state })
  const store = createLibsqlAgentInvocationStore({ url: files.journal })
  await state.connect()
  const startedAt = new Date(Date.now() - 60_000).toISOString()
  const message = telegramMessage(messageId, chatId, "review the pull request")
  await state.set(indexKey, {
    ...await state.get<Record<string, unknown>>(indexKey),
    [runId]: { agentName: "support", message: message.toJSON(), runId, startedAt, threadId: message.threadId, transcriptUserKey: null },
  })
  const id = await agentInvocationId(runId, "support")
  await store.create({ agentName: "support", createdAt: startedAt, id, observations: [], startedAt, status: journal.status ?? "running", traceId: runId, updatedAt: startedAt })
  expect(await store.claim(id, "stopped-process", journal.claimLeaseMs ?? 1)).toBe(true)
  await new Promise(resolve => setTimeout(resolve, 10))
  await state.disconnect()
}

describe("recovery at boot on processes that share one journal and one State", () => {
  async function standaloneHost(journal: ReturnType<typeof defineAgentInvocations>) {
    const files = await sharedFiles()
    const state = createLibsqlAgentState({ url: files.state })
    await state.connect()
    cleanups.push(() => state.disconnect())
    installAgentInvocationsOverride(() => journal)
    const agent = defineAgent({ name: "channel-intake", invocations: false, runtime: false, driver: { run: () => "done" } })
    const handler = createChannelWebhookRouteHandler(agent as never)
    return (options: Parameters<typeof handler.resume>[0]) => {
      cleanups.push(handler.resume({ agentIdentity: { name: "channel-intake" }, webhookState: state, discoveredJournalNames: [], ...options }))
    }
  }

  it.each(["startup", "sweep"] as const)("recovers undiscovered inline Invocations with only a Channel host at %s", async (phase) => {
    const files = await sharedFiles()
    const store = createLibsqlAgentInvocationStore({ url: files.journal })
    const boot = await standaloneHost(defineAgentInvocations({ store }))
    const startedAt = new Date(Date.now() - 60_000).toISOString()
    await store.create({ agentName: "scheduled-summary", createdAt: startedAt, executionMode: "inline", id: "interrupted", observations: [], startedAt, status: "running", traceId: "interrupted", updatedAt: startedAt })
    expect(await store.claim("interrupted", "stopped-process", 1)).toBe(true)
    const startSweep = vi.spyOn(recoverySweep, "startAgentRecoverySweep")
    boot({ recoverSharedJournal: true, ...(phase === "startup" ? { recoverInterruptedBefore: Date.now() } : { recoverySweep: { intervalMs: 60_000, leases: createMemoryLeaseStore(), withoutQueue: true } }) })
    if (phase === "sweep") {
      await vi.waitFor(() => expect(startSweep).toHaveBeenCalledOnce())
      await startSweep.mock.results[0]?.value.tick()
    }
    await vi.waitFor(async () => expect(await store.getSummary("interrupted")).toMatchObject({ status: "failed" }))
  })

  it("does not read missing Postgres journal tables on standalone Channel startup", async () => {
    const unsafe = vi.fn(async (_query: string) => [{ invocations: false, observations: false, fenced: false }])
    const store = createPostgresAgentInvocationStore({ client: () => ({ unsafe, begin: async run => await run({ unsafe }) }) })
    const boot = await standaloneHost(defineAgentInvocations({ store }))
    const errors = vi.spyOn(console, "error")
    const startSweep = vi.spyOn(recoverySweep, "startAgentRecoverySweep")
    boot({ recoverSharedJournal: true, recoverInterruptedBefore: Date.now(), recoverySweep: { intervalMs: 60_000, leases: createMemoryLeaseStore() } })
    await vi.waitFor(() => expect(startSweep).toHaveBeenCalledOnce())
    expect(unsafe.mock.calls).toEqual([[expect.stringContaining("to_regclass"), expect.any(Array)]])
    expect(await startSweep.mock.results[0]?.value.tick()).toBe(true)
    expect(unsafe.mock.calls).toEqual(Array.from({ length: 2 }, () => [expect.stringContaining("to_regclass"), expect.any(Array)]))
    expect(errors).not.toHaveBeenCalled()
  })

  it("does not fail or run again a live chat turn of another process", async () => {
    const files = await sharedFiles()
    const prompts: string[] = []
    const first = await startProcess(files, prompts, { blockFirstRun: true })
    await first.say(2001, "review the pull request")
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 10_000 })
    const records = await first.state.get<Record<string, { runId: string }>>(indexKey)
    const runId = Object.values(records ?? {})[0]?.runId
    expect(runId).toBeDefined()
    const id = await agentInvocationId(runId!, "support")
    await vi.waitFor(async () => expect(await first.store.getSummary(id)).toMatchObject({ status: "running" }))

    const dispatch = vi.spyOn(Chat.prototype, "processMessage")
    const second = await startProcess(files, prompts)
    const claim = vi.spyOn(second.store, "claim")
    second.boot()
    await vi.waitFor(() => expect(dispatch.mock.calls.length + claim.mock.calls.filter(([claimed, claimId]) => claimed === id && claimId.startsWith("probe_")).length).toBeGreaterThan(0), { timeout: 10_000 })
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(dispatch).not.toHaveBeenCalled()
    expect(prompts).toHaveLength(1)
    expect(second.adapter.postMessage).not.toHaveBeenCalled()
    expect(Object.keys(await second.state.get<Record<string, unknown>>(indexKey) ?? {})).toEqual([runId])
    expect(await second.store.getSummary(id)).toMatchObject({ status: "running" })
  })

  it.each([1, 2])("runs a chat turn whose claim expired again exactly once when %i processes start", async (count) => {
    const files = await sharedFiles()
    await writeInterruptedTurn(files, "stopped-turn")
    const prompts: string[] = []
    const processes = await Promise.all(Array.from({ length: count }, () => startProcess(files, prompts)))
    for (const instance of processes) instance.boot()

    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 10_000 })
    await vi.waitFor(async () => expect(await processes[0]!.state.get(indexKey)).toBeNull(), { timeout: 5_000 })
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain("[Retry after interruption]")
    expect(prompts[0]).toContain("review the pull request")
    const notices = processes.flatMap(instance => [...instance.adapter.postMessage.mock.calls, ...instance.adapter.editMessage.mock.calls]).flat()
    expect(notices.filter(value => typeof value === "string" && value.includes("The server restarted"))).toHaveLength(1)
    expect(await processes[0]!.store.getSummary(await agentInvocationId("stopped-turn", "support"))).toMatchObject({ status: "failed" })
  })

  it("keeps the start time test when the journal check fails", async () => {
    const files = await sharedFiles()
    await writeInterruptedTurn(files, "stopped-turn")
    const prompts: string[] = []
    const restarted = await startProcess(files, prompts)
    const id = await agentInvocationId("stopped-turn", "support")
    const getSummary = restarted.store.getSummary
    vi.spyOn(restarted.store, "getSummary").mockImplementation(async (summaryId: string) => {
      const summary = await getSummary(summaryId)
      if (summaryId === id && summary?.status === "failed") throw new Error("journal unavailable")
      return summary
    })
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
    restarted.boot()

    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 10_000 })
    expect(prompts[0]).toContain("[Retry after interruption]")
    expect(logged.mock.calls.some(([message]) => typeof message === "string" && message.includes("claim check failed"))).toBe(true)
    await vi.waitFor(async () => expect(await restarted.state.get(indexKey)).toBeNull(), { timeout: 5_000 })
  })

  it.each(["getSummary", "claim", "release"] as const)("recovers all interrupted turns when a probe's %s stays pending", async (operation) => {
    const files = await sharedFiles()
    await writeInterruptedTurn(files, "stalled-turn")
    await writeInterruptedTurn(files, "other-turn", 3002, 789)
    const prompts: string[] = []
    const restarted = await startProcess(files, prompts, { storeTimeoutMs: 100 })
    const id = await agentInvocationId("stalled-turn", "support")
    if (operation === "getSummary") {
      const getSummary = restarted.store.getSummary
      vi.spyOn(restarted.store, "getSummary").mockImplementation(async (summaryId) => {
        const summary = await getSummary(summaryId)
        return summaryId === id && summary?.status === "failed" ? new Promise<never>(() => {}) : summary
      })
    }
    else if (operation === "claim") {
      const claim = restarted.store.claim
      vi.spyOn(restarted.store, "claim").mockImplementation((claimedId, claimId, ...args) => claimedId === id && claimId.startsWith("probe_")
        ? new Promise<never>(() => {}) : claim(claimedId, claimId, ...args))
    }
    else {
      const release = restarted.store.release
      vi.spyOn(restarted.store, "release").mockImplementation((claimedId, claimId) => claimedId === id && claimId.startsWith("probe_")
        ? new Promise<never>(() => {}) : release(claimedId, claimId))
    }
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
    restarted.boot()

    await vi.waitFor(() => expect(prompts).toHaveLength(2), { timeout: 10_000 })
    expect(prompts.every(prompt => prompt.includes("[Retry after interruption]"))).toBe(true)
    expect(logged.mock.calls.some(([message]) => typeof message === "string" && message.includes("claim check failed"))).toBe(true)
    await vi.waitFor(async () => expect(await restarted.state.get(indexKey)).toBeNull(), { timeout: 5_000 })
  })

  it("runs a chat turn again after the same process stops and starts", async () => {
    const files = await sharedFiles()
    const prompts: string[] = []
    const first = await startProcess(files, prompts, { blockFirstRun: true })
    await first.say(2101, "review the pull request")
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 10_000 })
    await expect(drainInlineChatInvocations({ timeoutMs: 0 })).resolves.toMatchObject({ interrupted: 1 })

    const restarted = await startProcess(files, prompts)
    restarted.boot()
    await vi.waitFor(() => expect(prompts).toHaveLength(2), { timeout: 10_000 })
    expect(prompts[1]).toContain("[Retry after interruption]")
    await vi.waitFor(async () => expect(await restarted.state.get(indexKey)).toBeNull(), { timeout: 5_000 })
  })

  it.each([false, true])("fails an Invocation that another process left running under a recovery Lease (without queue: %s)", async (withoutQueue) => {
    const files = await sharedFiles()
    const prompts: string[] = []
    const leases = createMemoryLeaseStore()
    const processes = await Promise.all([startProcess(files, prompts), startProcess(files, prompts)])
    const startedAt = new Date(Date.now() - 60_000).toISOString()
    const id = await agentInvocationId("crashed-run", "support")
    await processes[0]!.store.create({ agentName: "support", createdAt: startedAt, id, observations: [], startedAt, status: "running", traceId: "crashed-run", updatedAt: startedAt })
    expect(await processes[0]!.store.claim(id, "crashed-process", 1)).toBe(true)

    const startSweep = vi.spyOn(recoverySweep, "startAgentRecoverySweep")
    const lists = processes.map(instance => vi.spyOn(instance.store, "list"))
    for (const instance of processes) instance.boot({ recoverAtStartup: false, recoverySweep: { intervalMs: 60_000, leases, withoutQueue } })
    const sweeps = await vi.waitFor(() => {
      const started = startSweep.mock.results.flatMap(result => result.type === "return" ? [result.value] : [])
      expect(started).toHaveLength(2)
      return started
    }, { timeout: 5_000 })
    const swept = await Promise.all(sweeps.map(sweep => sweep.tick()))

    expect(swept).toContain(true)
    expect(swept).toContain(false)
    expect(lists.filter(list => list.mock.calls.length > 0)).toHaveLength(1)
    expect(await processes[1]!.store.getSummary(id)).toMatchObject({ status: "failed" })
  })

  it("continues after the previous recovery worker failed the journal but never claimed Chat", async () => {
    const files = await sharedFiles()
    await writeInterruptedTurn(files, "abandoned")
    const prompts: string[] = []
    const worker = await startProcess(files, prompts)
    const id = await agentInvocationId("abandoned", "support")
    await worker.store.update(id, { status: "failed", error: { code: "AGENT_HOST_INTERRUPTED", message: "Worker stopped" }, timestamp: new Date().toISOString() })
    worker.boot({ recoverAtStartup: false, recoverOnRequest: true })
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 3000 })
  })

  it("does not dispatch when another worker takes over after the notice", async () => {
    const files = await sharedFiles()
    await writeInterruptedTurn(files, "abandoned")
    const worker = await startProcess(files, [])
    const dispatch = vi.spyOn(Chat.prototype, "processMessage")
    const commit = worker.state.releaseLockWith.bind(worker.state)
    let replaced = false
    const writes = vi.spyOn(worker.state, "releaseLockWith").mockImplementation(async (lock, mutations, keys) => {
      const result = await commit(lock, mutations, keys)
      const records = await worker.state.get<Record<string, { recoveryToken?: string, recoveryNoticeId?: string }>>(indexKey)
      if (!replaced && records?.abandoned?.recoveryNoticeId) {
        replaced = true
        records.abandoned.recoveryToken = "other-worker"
        await worker.state.set(indexKey, records)
      }
      return result
    })
    worker.boot()
    await vi.waitFor(() => {
      expect(replaced).toBe(true)
      expect(writes.mock.calls.length).toBeGreaterThanOrEqual(5)
    }, { timeout: 5000 })
    expect(dispatch).not.toHaveBeenCalled()
  })

  it("rechecks interrupted turns on a warm webhook after the grace period", async () => {
    const files = await sharedFiles()
    const prompts: string[] = []
    const worker = await startProcess(files, prompts)
    const listed = vi.spyOn(worker.store, "list")
    worker.boot({ recoverAtStartup: false, recoverOnRequest: true })
    await vi.waitFor(() => expect(listed).toHaveBeenCalled())
    await writeInterruptedTurn(files, "abandoned", 3002, 789)
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 31_000)
    try {
      await worker.say(2002, "another request")
    } finally {
      clock.mockRestore()
    }
    await vi.waitFor(() => expect(prompts.some(prompt => prompt.includes("[Retry after interruption]"))).toBe(true), { timeout: 5000 })
  })

  it("recovers other chats on request when one failed turn's summary is unavailable", async () => {
    const files = await sharedFiles()
    await writeInterruptedTurn(files, "unreadable", 3002, 789, { status: "failed" })
    await writeInterruptedTurn(files, "stopped-turn")
    const prompts: string[] = []
    const worker = await startProcess(files, prompts)
    const id = await agentInvocationId("unreadable", "support")
    const getSummary = worker.store.getSummary
    vi.spyOn(worker.store, "getSummary").mockImplementation(async (summaryId) => {
      if (summaryId === id) throw new Error("journal unavailable")
      return await getSummary(summaryId)
    })
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
    worker.boot({ recoverAtStartup: false, recoverOnRequest: true })

    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 5000 })
    expect(logged.mock.calls.some(([message]) => typeof message === "string" && message.includes("summary lookup failed"))).toBe(true)
    await vi.waitFor(async () => expect(Object.keys(await worker.state.get<Record<string, unknown>>(indexKey) ?? {})).toEqual(["unreadable"]))
  })

  it("recovers an abandoned chat once on concurrent cold starts", async () => {
    const files = await sharedFiles()
    await writeInterruptedTurn(files, "stopped-turn")
    await writeInterruptedTurn(files, "live-turn", 3002, 789, { claimLeaseMs: 60_000 })
    await writeInterruptedTurn(files, "ended-turn", 3003, 790, { status: "failed" })
    const prompts: string[] = []
    const processes = await Promise.all([startProcess(files, prompts), startProcess(files, prompts)])
    for (const instance of processes) instance.boot({ recoverAtStartup: false, recoverOnRequest: true })
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 5000 })
    const { state, store } = processes[0]!
    await vi.waitFor(async () => expect(Object.keys(await state.get<Record<string, unknown>>(indexKey) ?? {}).sort()).toEqual(["ended-turn", "live-turn"]))
    expect(await store.getSummary(await agentInvocationId("live-turn", "support"))).toMatchObject({ status: "running" })
    expect(prompts).toHaveLength(1)
  })

  it("sends a chat turn of a stopped process again once from the sweep of a live process", async () => {
    const files = await sharedFiles()
    await writeInterruptedTurn(files, "stopped-turn")
    await writeInterruptedTurn(files, "live-turn", 3002, 789, { claimLeaseMs: 60_000 })
    await writeInterruptedTurn(files, "ended-turn", 3003, 790, { status: "failed" })
    const prompts: string[] = []
    const leases = createMemoryLeaseStore()
    const processes = await Promise.all([startProcess(files, prompts), startProcess(files, prompts)])
    const { state, store } = processes[0]!
    const startSweep = vi.spyOn(recoverySweep, "startAgentRecoverySweep")
    for (const instance of processes) instance.boot({ recoverAtStartup: false, recoverySweep: { intervalMs: 60_000, leases } })
    const sweeps = await vi.waitFor(() => {
      const started = startSweep.mock.results.flatMap(result => result.type === "return" ? [result.value] : [])
      expect(started).toHaveLength(2)
      return started
    }, { timeout: 5_000 })
    const turnsLeft = async () => Object.keys(await state.get<Record<string, unknown>>(indexKey) ?? {}).sort()

    expect((await Promise.all(sweeps.map(sweep => sweep.tick()))).filter(Boolean)).toHaveLength(1)
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 10_000 })
    expect(prompts[0]).toContain("[Retry after interruption]")
    expect(prompts[0]).toContain("review the pull request")
    await vi.waitFor(async () => expect(await turnsLeft()).toEqual(["ended-turn", "live-turn"]), { timeout: 5_000 })
    await vi.waitFor(async () => expect((await store.list({ status: ["completed"] })).invocations).toHaveLength(1), { timeout: 5_000 })
    expect(await store.getSummary(await agentInvocationId("stopped-turn", "support"))).toMatchObject({ status: "failed", error: { code: "AGENT_HOST_INTERRUPTED" } })

    await Promise.all(sweeps.map(sweep => sweep.tick()))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(prompts).toHaveLength(1)
    const notices = processes.flatMap(instance => [...instance.adapter.postMessage.mock.calls, ...instance.adapter.editMessage.mock.calls]).flat()
    expect(notices.filter(value => typeof value === "string" && value.includes("The server restarted"))).toHaveLength(1)
    expect(await turnsLeft()).toEqual(["ended-turn", "live-turn"])
    expect(await store.getSummary(await agentInvocationId("live-turn", "support"))).toMatchObject({ status: "running" })
  })

  it.each([false, true])("recovers named and unnamed inline runs without taking Workflow custody (Workflow route: %s)", async (workflow) => {
    const files = await sharedFiles()
    const prompts: string[] = []
    const restarted = await startProcess(files, prompts, { workflow })
    const runtime = { memo: vi.fn(), runtime: "unknown" as const, waitUntil: vi.fn() }
    setAgentWorkflowRuntimeLoaders({
      state: async () => ({
        ...await import("@vite-hub/workflow/runtime/state"),
        getWorkflowRuntimeConfig: () => ({ driver: "openworkflow" as const }),
        getWorkflowRuntimeRegistry: () => ({}),
      }),
      workflow: async () => ({
        ...await import("@vite-hub/workflow"),
        useWorkflow: ((name: string) => ({
          name,
          start: async () => [undefined, { id: name, driver: "openworkflow", status: "queued" }],
        })) as never,
      }),
    })
    const invocations = defineAgentInvocations({ store: restarted.store })
    const driver = { run: () => "done" }
    await runAgent(defineAgent({ driver, invocations, name: "inline-probe", runtime: false }), { prompt: "summarize" }, { runtimeContext: runtime })
    const inlineRun = (await restarted.store.list({ agentName: "inline-probe" })).invocations[0]!
    expect(inlineRun).toMatchObject({ status: "completed", executionMode: "inline" })
    const startedAt = new Date(Date.now() - 60_000).toISOString()
    const running = async (runId: string, agentName: string | undefined, claim: { id: string, leaseMs: number }) => {
      const id = await agentInvocationId(runId, agentName)
      await restarted.store.create({ agentName, createdAt: startedAt, executionMode: inlineRun.executionMode, id, observations: [], startedAt, status: "running", traceId: runId, updatedAt: startedAt })
      expect(await restarted.store.claim(id, claim.id, claim.leaseMs)).toBe(true)
      return id
    }
    const stoppedInlineRun = await running("stopped-summary", "summaries", { id: "stopped-process", leaseMs: 1 })
    const stoppedUnnamedRun = await running("stopped-unnamed", undefined, { id: "stopped-process", leaseMs: 1 })
    const inlineRunInOtherProcess = await running("live-summary", "summaries", { id: "other-process", leaseMs: 60_000 })
    const otherRouteAgentRun = await running("other-route", "billing", { id: "stopped-process", leaseMs: 1 })
    const queuedInlineRun = await running("queued-summary", "summaries", { id: "stopped-process", leaseMs: 1 })
    const legacyRun = await agentInvocationId("legacy-run", "legacy")
    await restarted.store.create({ agentName: "legacy", createdAt: startedAt, id: legacyRun, observations: [], startedAt, status: "running", traceId: "legacy-run", updatedAt: startedAt })
    const workflowIds = await Promise.all(["billing", "undiscovered"].map(async (name) => {
      const agent = defineAgent({ driver, invocations, name, runtime: agentWorkflow(name === "billing" ? "finance" : name) })
      const started = await startAgentInvocation(agent, runtime, { prompt: "summarize" })
      const id = await agentInvocationId(started.id, name)
      expect(await restarted.store.getSummary(id)).toMatchObject({ status: "pending" })
      return id
    }))
    await restarted.state.enqueueWebhookDelivery({
      concurrencyGroup: "billing:default",
      concurrencyLimit: 1,
      deliveryId: "queued-summary",
      enqueuedAt: Date.now(),
      invocation: { agentName: "summaries", input: { prompt: "summarize" }, run: { runId: "queued-summary" } },
      leaseTtlMs: 30_000,
      request: { body: "{}", headers: {}, method: "POST", url: "https://example.com/api/github/webhook" },
      scope: "webhook:billing:github:github:",
      webhookId: "github",
    })
    await new Promise(resolve => setTimeout(resolve, 10))

    restarted.boot({ discoveredJournalNames: ["support", "billing"] })

    await vi.waitFor(async () => expect(await restarted.store.getSummary(stoppedInlineRun)).toMatchObject({ status: "failed" }), { timeout: 5_000 })
    expect(await restarted.store.getSummary(stoppedUnnamedRun)).toMatchObject({ status: "failed" })
    for (const id of workflowIds) expect(await restarted.store.getSummary(id)).toMatchObject({ status: "pending", executionMode: "workflow" })
    expect(await restarted.store.getSummary(inlineRunInOtherProcess)).toMatchObject({ status: "running" })
    expect(await restarted.store.getSummary(otherRouteAgentRun)).toMatchObject({ status: "running" })
    expect(await restarted.store.getSummary(queuedInlineRun)).toMatchObject({ status: "running" })
    expect(await restarted.store.getSummary(legacyRun)).toMatchObject({ status: "running" })
  })
})

describe("step log of an inline Chat turn", () => {
  const leaseMs = 300
  const stepKeys = ["begin", "model:0", "tool-end:0:call-lookup", "tool-start:0:call-charge", "tool-start:0:call-lookup"]

  async function interruptOrderTurn(stepLog: boolean, options: { leaseMs?: number, deployed?: ReturnType<typeof orderTurn>, oversized?: boolean } = {}) {
    const { leaseMs, deployed, oversized } = options
    const files = await sharedFiles()
    const order = orderTurn(undefined, oversized)
    const first = await startProcess(files, [], { leaseMs, order, stepLog })
    const restarted = await startProcess(files, [], { order: deployed ?? order, stepLog })
    const locks = vi.spyOn(first.state, "acquireLock")
    await first.say(2101, "charge the order")
    await order.chargeStarted
    const id = await agentInvocationId(Object.keys((await first.state.get<Record<string, unknown>>(indexKey))!)[0]!, "support")
    const steps = async () => (await restarted.store.getSteps(id)).map(step => step.key).sort()
    if (oversized) await vi.waitFor(async () => expect(await steps()).toContain("incomplete"), { timeout: 5_000 })
    else await vi.waitFor(async () => expect(await steps()).toEqual(stepLog ? stepKeys : []), { timeout: 5_000 })
    const turns = async () => (await restarted.store.list({ agentName: "support" })).invocations
    return { files, first, id, locks, order, restarted, steps, turns }
  }

  it.each(["a hard stop", "a shutdown drain"])("continues the turn in the next process after %s", async (stop) => {
    const { first, id, locks, order, restarted, steps, turns } = await interruptOrderTurn(true, { leaseMs: stop === "a hard stop" ? leaseMs : undefined })
    if (stop === "a hard stop") {
      first.stop()
      for (const [key] of locks.mock.calls) await first.state.forceReleaseLock(key)
      await new Promise(resolve => setTimeout(resolve, leaseMs * 2))
    }
    else {
      await expect(drainInlineChatInvocations({ timeoutMs: 0 })).resolves.toMatchObject({ interrupted: 1, unsettled: 0 })
      await vi.waitFor(async () => expect(await restarted.store.claim(id, "next-process", 1)).toBe(true), { timeout: 5_000 })
    }
    expect(await restarted.store.getSummary(id)).toMatchObject({ status: "running" })
    expect(await steps()).toEqual(stepKeys)

    restarted.boot()
    await vi.waitFor(async () => expect((await turns()).map(turn => turn.status).sort()).toEqual(["completed", "failed"]), { timeout: 10_000 })
    expect(order.prompts).toHaveLength(2)
    expect(order.prompts[1]).toContain("[Retry after interruption]")
    expect(order.prompts[1]).toContain("order-42")
    expect(order.prompts[1]).toContain("AGENT_TOOL_CALL_INTERRUPTED")
    expect(order.lookup).toHaveBeenCalledOnce()
    expect(order.charge).toHaveBeenCalledOnce()
    const completed = (await turns()).find(turn => turn.status === "completed")!
    const replay = await restarted.store.get(completed.id)
    expect(replay?.observations.map(entry => entry.name)).toEqual(expect.arrayContaining([
      "agent.replay.resumed", "agent.replay.model", "agent.replay.blocked",
    ]))
    for (const turn of await turns()) expect(await restarted.store.getSteps(turn.id)).toEqual([])
    first.wake()
  })

  it("preserves the tool log when a periodic sweep retries the turn", async () => {
    const { first, locks, order, restarted, turns } = await interruptOrderTurn(true, { leaseMs })
    first.stop()
    for (const [key] of locks.mock.calls) await first.state.forceReleaseLock(key)
    await new Promise(resolve => setTimeout(resolve, leaseMs * 2))
    const startSweep = vi.spyOn(recoverySweep, "startAgentRecoverySweep")
    restarted.boot({ recoverAtStartup: false, recoverySweep: { intervalMs: 60_000, leases: createMemoryLeaseStore() } })
    await vi.waitFor(() => expect(startSweep).toHaveBeenCalledOnce())
    const sweep = startSweep.mock.results[0]!
    if (sweep.type !== "return") throw sweep.value
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + recoverySweep.agentRecoverySweepGraceMs)
    await sweep.value.tick()
    clock.mockRestore()
    await vi.waitFor(async () => expect((await turns()).map(turn => turn.status).sort()).toEqual(["completed", "failed"]), { timeout: 10_000 })
    expect(order.prompts[1]).toContain("order-42")
    expect(order.prompts[1]).toContain("AGENT_TOOL_CALL_INTERRUPTED")
    expect(order.lookup).toHaveBeenCalledOnce()
    expect(order.charge).toHaveBeenCalledOnce()
    first.wake()
  })

  it.each(["its own key", "an older inline index record"])("keeps the steps in %s when another starting process claims the Chat retry", async (storage) => {
    const { files, id, order, restarted, turns } = await interruptOrderTurn(true)
    const other = await startProcess(files, [], { order, stepLog: true })
    await drainInlineChatInvocations({ timeoutMs: 0 })
    await vi.waitFor(async () => expect(await restarted.store.claim(id, "next-process", 1)).toBe(true), { timeout: 5_000 })
    const release = restarted.store.release
    let released = false
    let resume = () => {}
    const paused = new Promise<void>((resolve) => { resume = resolve })
    vi.spyOn(restarted.store, "release").mockImplementation(async (...args) => {
      const result = await release(...args)
      if (args[0] === id) {
        released = true
        await paused
      }
      return result
    })
    try {
      restarted.boot()
      await vi.waitFor(() => expect(released).toBe(true), { timeout: 5_000 })
      expect(await other.store.getSummary(id)).toMatchObject({ status: "failed" })
      const records = await other.state.get<Record<string, { hasSteps?: boolean, runId: string }>>(indexKey)
      const [saved] = Object.values(records ?? {})
      expect(saved?.hasSteps).toBe(true)
      expect(saved).not.toHaveProperty("steps")
      const key = `${indexKey}:steps:${saved!.runId}`
      expect(await other.state.get(key)).toHaveLength(stepKeys.length)
      if (storage === "an older inline index record") {
        const inline = Object.fromEntries(Object.entries(saved!).filter(([name]) => name !== "hasSteps"))
        await other.state.set(indexKey, { ...records, [saved!.runId]: { ...inline, steps: await other.state.get(key) } })
        await other.state.delete(key)
      }
      other.boot()
      await vi.waitFor(async () => expect((await turns()).map(turn => turn.status).sort()).toEqual(["completed", "failed"]), { timeout: 10_000 })
      expect(await other.state.get(key)).toBeNull()
      expect(order.prompts[1]).toContain("AGENT_TOOL_CALL_INTERRUPTED")
      expect(order.lookup).toHaveBeenCalledOnce()
      expect(order.charge).toHaveBeenCalledOnce()
    }
    finally {
      resume()
    }
  })

  it("reports an interrupted chat that lost its saved steps and resumes the others", async () => {
    const reported = vi.spyOn(console, "error").mockImplementation(() => {})
    const files = await sharedFiles()
    const prompts: string[] = []
    const process = await startProcess(files, prompts)
    await writeInterruptedTurn(files, "lost-steps", 3001, 456, { status: "failed" })
    await writeInterruptedTurn(files, "healthy", 3002, 457, { status: "failed" })
    const records = (await process.state.get<Record<string, object>>(indexKey))!
    await process.state.set(indexKey, { ...records, "lost-steps": { ...records["lost-steps"], hasSteps: true } })

    process.boot()
    await vi.waitFor(async () => expect(Object.keys((await process.state.get<Record<string, unknown>>(indexKey)) ?? {})).toEqual(["lost-steps"]), { timeout: 5_000 })

    expect(prompts).toHaveLength(1)
    expect(reported).toHaveBeenCalledWith("[vitehub] Interrupted chat invocation could not be claimed.", expect.objectContaining({ message: expect.stringContaining("requires its step log") }))
  })

  it("fails before calling the model again when a non-replayable result exceeded the step limit", async () => {
    const { id, order, restarted, turns } = await interruptOrderTurn(true, { oversized: true })
    await expect(drainInlineChatInvocations({ timeoutMs: 0 })).resolves.toMatchObject({ interrupted: 1, unsettled: 0 })
    await vi.waitFor(async () => expect(await restarted.store.claim(id, "next-process", 1)).toBe(true), { timeout: 5_000 })

    restarted.boot()
    await vi.waitFor(async () => expect((await turns()).map(turn => turn.status)).toEqual(["failed", "failed"]), { timeout: 10_000 })
    expect(JSON.stringify(await turns())).toContain("AGENT_INVOCATION_DRIVER_INTERRUPTED")
    expect(order.prompts).toHaveLength(1)
    expect(order.lookup).toHaveBeenCalledOnce()
    expect(order.charge).toHaveBeenCalledOnce()
  })

  it("fails the retry when the next process has another model", async () => {
    const deployed = orderTurn("vitehub-inline-chat-step-test-2")
    const { id, restarted, turns } = await interruptOrderTurn(true, { deployed })
    await expect(drainInlineChatInvocations({ timeoutMs: 0 })).resolves.toMatchObject({ interrupted: 1, unsettled: 0 })
    await vi.waitFor(async () => expect(await restarted.store.claim(id, "next-process", 1)).toBe(true), { timeout: 5_000 })

    restarted.boot()
    await vi.waitFor(async () => expect((await turns()).map(turn => turn.status)).toEqual(["failed", "failed"]), { timeout: 10_000 })
    expect(JSON.stringify(await turns())).toContain("AGENT_INVOCATION_DRIVER_INTERRUPTED")
    expect(deployed.prompts).toEqual([])
    for (const turn of await turns()) expect(await restarted.store.getSteps(turn.id)).toEqual([])
  })

  it("runs the turn without a step log when the store does not open", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const order = orderTurn()
    const process = await startProcess(await sharedFiles(), [], { failOpen: true, order, stepLog: true })
    const putStep = vi.spyOn(process.store, "putStep")
    await process.say(2102, "charge the order")
    await vi.waitFor(() => expect(order.charge).toHaveBeenCalledOnce(), { timeout: 5_000 })
    expect(putStep).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("runs without a step log"))
  })

  it("starts the turn again in the next process without a step log", async () => {
    const { id, order, restarted, turns } = await interruptOrderTurn(false)
    await expect(drainInlineChatInvocations({ timeoutMs: 0 })).resolves.toMatchObject({ interrupted: 1, unsettled: 0 })
    await vi.waitFor(async () => expect(await restarted.store.getSummary(id)).toMatchObject({ status: "cancelled" }), { timeout: 5_000 })

    restarted.boot()
    await vi.waitFor(async () => expect((await turns()).map(turn => turn.status).sort()).toEqual(["cancelled", "completed"]), { timeout: 10_000 })
    expect(order.prompts).toHaveLength(3)
    expect(order.prompts[1]).toContain("[Retry after interruption]")
    expect(order.prompts[2]).toContain("\"charged\":true")
    expect(order.lookup).toHaveBeenCalledTimes(2)
    expect(order.charge).toHaveBeenCalledTimes(2)
  })
})
