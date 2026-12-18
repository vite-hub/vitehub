import { AsyncLocalStorage } from "node:async_hooks"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import * as v from "valibot"
import { installAgentRegistry } from "#vitehub/agent/registry"

import { withRetryable } from "@vite-hub/runtime"

import { queueErrorDiagnostics } from "../../queue/src/error-diagnostics.ts"
import { isNonRetryableQueueError } from "../../queue/src/internal/delivery-error.ts"
import { defineCollection } from "../../source/src/index.ts"
import { setWorkflowRuntimeConfig } from "../../workflow/src/runtime/state.ts"
import { channelMessageRunId, replayChannel } from "../src/channel-replay.ts"
import { channelAdapter, defineChannelTrigger } from "../src/channels.ts"
import { defineAgent, defineCapability, startAgentInvocation } from "../src/index.ts"
import { runAgentWithContext } from "../src/internal/agent-run.ts"
import { markDiscoveredAgentName } from "../src/internal/discovered-agent-name.ts"
import { agentTurnQueueRetryLimit, agentTurnQueueSendLimit, openAgentTurn } from "../src/internal/turn-queue.ts"
import { setAgentWorkflowRuntimeLoaders } from "../src/internal/workflow-runtime-loaders.ts"
import { agentInvocationId } from "../src/invocations.ts"
import { runQueuedAgentTurn } from "../src/runtime/turn-queue.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/server.ts"
import type { AgentTurnQueueMessage } from "../src/internal/turn-queue.ts"
import type { AgentInvocations, AgentInvocationStore } from "../src/server.ts"
import type { AgentRuntimeContext } from "../src/index.ts"
import type { ResultError } from "@vite-hub/runtime"
import type { AgentToolDefinition } from "../src/types.ts"

const shortLeaseMs = 300
const never = new Promise<never>(() => {})
const workflowLoaders = {
  state: () => import("../../workflow/src/runtime/state.ts"),
  workflow: () => import("../../workflow/src/index.ts"),
}
let expiryError: (sends: number) => ResultError | undefined = () => undefined
let sent: Array<{ message: AgentTurnQueueMessage, options: { idempotencyKey: string } }> = []
let expirations: typeof sent = []
let sendError: (sends: number) => ResultError | undefined = () => undefined

beforeEach(() => {
  vi.stubEnv("VITEHUB_SECRET", "test-only-agent-queue-secret-0123456789")
  sent = []
  expirations = []
  expiryError = () => undefined
  sendError = () => undefined
  setWorkflowRuntimeConfig({ driver: "vercel" })
  setAgentWorkflowRuntimeLoaders({
    ...workflowLoaders,
    turnQueue: async (message, options) => {
      if (message.expiresRunId) {
        expirations.push({ message, options })
        return [expiryError(expirations.length), { status: "accepted" }]
      }
      sent.push({ message: JSON.parse(JSON.stringify(message)), options })
      return [sendError(sent.length), { status: "accepted" }]
    },
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
  setWorkflowRuntimeConfig(undefined)
  installAgentRegistry({ default: {}, metadata: {} })
  setAgentWorkflowRuntimeLoaders({ state: () => import("@vite-hub/workflow/runtime/state"), workflow: () => import("@vite-hub/workflow") })
})

type ModelStep = string | { tool: string, id: string } | Error

function scriptedModel(steps: ModelStep[]) {
  const prompts: string[] = []
  return {
    prompts,
    async doGenerate(options: { prompt: unknown }) {
      prompts.push(JSON.stringify(options.prompt))
      const step = steps[prompts.length - 1]
      if (step === undefined) return await never
      if (step instanceof Error) throw step
      return {
        content: typeof step === "string"
          ? [{ text: step, type: "text" }]
          : [{ input: "{}", toolCallId: step.id, toolName: step.tool, type: "tool-call" }],
        finishReason: typeof step === "string" ? { raw: "stop", unified: "stop" } : { raw: "tool_calls", unified: "tool-calls" },
        response: { id: `response-${prompts.length}`, modelId: "vitehub-queue-test", timestamp: new Date(0) },
        usage: {
          inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
          outputTokens: { reasoning: 0, text: 1, total: 1 },
        },
        warnings: [],
      }
    },
    modelId: "vitehub-queue-test",
    provider: "test",
    specificationVersion: "v3",
    supportedUrls: {},
  }
}

function interruptibleStore(backing: AgentInvocationStore, leaseMs: number) {
  const firstDelivery = new AsyncLocalStorage<true>()
  let stopped = false
  const frozen = () => stopped && firstDelivery.getStore() === true
  const store: AgentInvocationStore = {
    ...backing,
    claim: (id, claimId, _leaseMs, options) => frozen() ? never : backing.claim(id, claimId, leaseMs, options),
    get: (...args) => frozen() ? never : backing.get(...args),
    getSummary: id => frozen() ? never : backing.getSummary(id),
    release: (...args) => frozen() ? never : backing.release(...args),
    update: (id, input, claimId) => frozen() ? never : backing.update(id, input, claimId),
  }
  return { store, runFirstDelivery: <T>(delivery: () => T) => firstDelivery.run(true, delivery), stop: () => { stopped = true } }
}

function hangsOnce(result: unknown = { ok: true }) {
  let reach: () => void = () => {}
  let release: () => void = () => {}
  const reached = new Promise<void>(resolve => { reach = resolve })
  const released = new Promise<unknown>(resolve => { release = () => resolve(result) })
  const execute = vi.fn(async () => result)
  execute.mockImplementationOnce(async () => {
    reach()
    return await released
  })
  return { execute, reached, release: () => release() }
}

function runtime(): AgentRuntimeContext {
  return { memo: (_key, create) => create(), runtime: "unknown", waitUntil: promise => void Promise.resolve(promise).catch(() => {}) }
}

const leaseExpired = () => new Promise(resolve => setTimeout(resolve, shortLeaseMs * 2))

const providerFailed = () => queueErrorDiagnostics.QUEUE_PROVIDER_FAILED({ cause: new Error("The connection closed."), operation: "send", provider: "vercel" })

async function withoutResendDelay<T>(dispatch: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  let settled = false
  const dispatched = dispatch().finally(() => { settled = true })
  dispatched.catch(() => {})
  while (!settled) await vi.advanceTimersByTimeAsync(60_000)
  vi.useRealTimers()
  return await dispatched
}

function queuedTurn(options: { agentName?: string, content?: "content", invocations?: AgentInvocations | false, leaseMs?: number, run?: () => unknown, steps: ModelStep[], stepLog?: boolean, store?: AgentInvocationStore, tools?: Record<string, Omit<AgentToolDefinition, "name">> }) {
  const interruptible = interruptibleStore(options.store || createMemoryAgentInvocationStore(), options.leaseMs ?? shortLeaseMs)
  const invocations = options.invocations === false ? undefined : options.invocations ?? defineAgentInvocations({ content: options.content ?? "metadata", store: interruptible.store, stepLog: options.stepLog ?? true })
  const model = scriptedModel(options.steps)
  const agent = defineAgent({
    capabilities: [defineCapability({
      id: "queue-tools",
      tools: Object.fromEntries(Object.entries(options.tools ?? {}).map(([name, tool]) => [name, { inputSchema: { properties: {}, type: "object" as const }, ...tool, name }])),
    })],
    driver: options.run ? { run: options.run } : { model: model as never },
    ...(invocations ? { invocations } : {}),
  })
  const agentName = options.agentName ?? "queued-turn"
  markDiscoveredAgentName(agent, agentName)
  installAgentRegistry({ default: { [agentName]: async () => ({ default: agent }) }, metadata: {} })
  return {
    ...interruptible,
    agent,
    deliver: (attempts = 1) => runQueuedAgentTurn({ attempts, payload: sent[0]!.message }),
    model,
    record: (runId = sent[0]!.message.id) => invocations!.getByRunId(runId, agentName),
    start: () => startAgentInvocation(agent, runtime(), { prompt: "hello" }),
  }
}

function replayedTurn(options: { invocations?: AgentInvocations, leaseMs?: number, name?: string, run?: () => unknown } = {}) {
  const interruptible = interruptibleStore(createMemoryAgentInvocationStore(), options.leaseMs ?? shortLeaseMs)
  const invocations = options.invocations ?? defineAgentInvocations({ store: interruptible.store })
  const label = vi.fn()
  const run = vi.fn(options.run ?? (() => "Filed."))
  const mailbox = channelAdapter("mailbox", {
    history: { collection: defineCollection(async () => [{ id: "m1" }], { route: false, cursor: item => item.id, cursorSchema: v.string() }), key: item => item.id },
    message: { data: v.object({ id: v.string() }), methods: { label(context, name: string) { label(context.message.id, name) } } },
    messages: false,
    triggers: { received: defineChannelTrigger({ input: v.object({ id: v.string() }), invoke: (_context, email) => ({ input: { prompt: "hello" }, message: { id: email.id } }) }) },
  })
  const agent = defineAgent({
    channels: { mailbox },
    driver: { run },
    hooks: {
      async "agent:finish"(event) {
        if (event.message?.channel === "mailbox" && event.text) await event.message.label(event.text)
      },
    },
    invocations,
  })
  const name = options.name ?? "replayed-turn"
  markDiscoveredAgentName(agent, name)
  installAgentRegistry({ default: { [name]: async () => ({ default: agent }) }, metadata: {} })
  return {
    ...interruptible,
    deliver: (attempts = 1) => runQueuedAgentTurn({ attempts, payload: sent[0]!.message }),
    label,
    record: () => invocations.getByRunId(channelMessageRunId("mailbox", "m1"), name),
    replay: () => replayChannel(agent, "mailbox", { runtime: { ...runtime(), agentIdentity: { name } } }),
    run,
  }
}

const storeOfOneInstance = () => defineAgentInvocations({ store: createMemoryAgentInvocationStore() })

async function warningsOfTwoTurns(name: string, invocations?: AgentInvocations): Promise<unknown[]> {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  try {
    const turn = queuedTurn({ agentName: name, invocations, steps: ["Done.", "Done."] })
    await runAgentWithContext(turn.agent, runtime(), { prompt: "hello" })
    await runAgentWithContext(turn.agent, runtime(), { prompt: "hello" })
    return warn.mock.calls.map(([message]) => message)
  }
  finally {
    warn.mockRestore()
  }
}

async function interruptFirstDelivery(options: Parameters<typeof queuedTurn>[0] & { reached: Promise<unknown> }) {
  const turn = queuedTurn(options)
  await turn.start()
  void turn.runFirstDelivery(() => turn.deliver()).catch(() => {})
  await options.reached
  turn.stop()
  await expect(turn.record()).resolves.toMatchObject({ status: "running" })
  await leaseExpired()
  return turn
}

it("sends the turn to the queue and runs it in the delivery", async () => {
  const turn = queuedTurn({ steps: ["Done."] })

  const invocation = await turn.start()

  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ message: { agent: "queued-turn", id: invocation.id, name: "queued-turn" }, options: { idempotencyKey: await agentInvocationId(invocation.id, "queued-turn") } })
  expect(turn.model.prompts).toHaveLength(0)
  await expect(invocation.inspect()).resolves.toMatchObject({ invocation: { id: invocation.id, status: "pending" }, outcome: "available" })

  await turn.deliver()

  expect(turn.model.prompts).toHaveLength(1)
  await expect(invocation.inspect()).resolves.toMatchObject({ invocation: { status: "completed" }, outcome: "available" })
})

it.each([
  ["the final text when the journal keeps content", { content: "content" as const, steps: ["Done."] }, { output: { text: "Done." }, status: "completed" }],
  ["the structured output when the journal keeps content", { content: "content" as const, run: () => ({ answer: 42 }), steps: [] }, { output: { output: { answer: 42 } }, status: "completed" }],
  ["no output when the journal keeps metadata only", { steps: ["Done."] }, { status: "completed" }],
])("inspects a completed turn with %s", async (_case, options, expected) => {
  const turn = queuedTurn(options)
  const invocation = await turn.start()

  await turn.deliver()

  await expect(invocation.inspect()).resolves.toEqual({ invocation: { id: invocation.id, ...expected }, outcome: "available" })
})

it("returns a queued run from a run that does not wait", async () => {
  const turn = queuedTurn({ steps: ["Done."] })

  const run = await runAgentWithContext(turn.agent, { ...runtime(), run: { runId: "nightly-report" } }, { prompt: "hello" })

  expect(run).toMatchObject({ driver: "vercel", id: "nightly-report", metadata: { mode: "queue" }, status: "queued" })
  await turn.deliver()
  await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
})

it("deduplicates the same run ID separately for each Agent on the shared queue", async () => {
  for (const agentName of ["reports", "alerts", "reports"]) {
    const turn = queuedTurn({ agentName, steps: ["Done."] })
    await runAgentWithContext(turn.agent, { ...runtime(), run: { runId: "nightly" } }, { prompt: "hello" })
  }

  expect(sent).toHaveLength(3)
  const keys = sent.map(job => job.options.idempotencyKey)
  expect(keys[0]).not.toBe(keys[1])
  expect(keys[0]).toBe(keys[2])
})

it("continues from the step log when a new delivery follows a dead function", async () => {
  const lookup = vi.fn(async () => ({ found: "order-42" }))
  const charge = hangsOnce({ charged: true })
  const turn = await interruptFirstDelivery({
    reached: charge.reached,
    steps: [{ id: "call-1", tool: "lookup" }, { id: "call-2", tool: "charge" }, "Done."],
    tools: { charge: { execute: charge.execute, replay: "safe" }, lookup: { execute: lookup } },
  })

  await turn.deliver(2)

  expect(lookup).toHaveBeenCalledOnce()
  expect(charge.execute).toHaveBeenCalledTimes(2)
  expect(turn.model.prompts).toHaveLength(3)
  await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
})

it("ends the turn as interrupted when the journal has no step log", async () => {
  const lookup = hangsOnce()
  const turn = await interruptFirstDelivery({
    reached: lookup.reached,
    stepLog: false,
    steps: [{ id: "call-1", tool: "lookup" }, "Done."],
    tools: { lookup: { execute: lookup.execute, replay: "safe" } },
  })

  await turn.deliver(2)

  expect(lookup.execute).toHaveBeenCalledOnce()
  await expect(turn.record()).resolves.toMatchObject({ error: { code: "AGENT_INVOCATION_DRIVER_INTERRUPTED" }, status: "failed" })
})

it("ends the turn as interrupted on the last delivery", async () => {
  const lookup = hangsOnce()
  const turn = await interruptFirstDelivery({
    reached: lookup.reached,
    steps: [{ id: "call-1", tool: "lookup" }, "Done."],
    tools: { lookup: { execute: lookup.execute, replay: "safe" } },
  })

  await turn.deliver(agentTurnQueueRetryLimit + 1)

  expect(lookup.execute).toHaveBeenCalledOnce()
  expect(turn.model.prompts).toHaveLength(1)
  await expect(turn.record()).resolves.toMatchObject({ error: { code: "AGENT_INVOCATION_DRIVER_INTERRUPTED" }, status: "failed" })
})

it("acknowledges the delivery of a turn that failed", async () => {
  const turn = queuedTurn({ steps: [new Error("The model is down.")] })
  await turn.start()

  await turn.deliver()
  await turn.deliver(2)

  expect(turn.model.prompts).toHaveLength(1)
  await expect(turn.record()).resolves.toMatchObject({ error: { message: expect.stringContaining("The model is down.") }, status: "failed" })
})

it("does not run a completed turn again on a second delivery", async () => {
  const store = createMemoryAgentInvocationStore()
  const turn = queuedTurn({ steps: ["Done.", "Again."], store })
  await turn.start()

  await turn.deliver()
  const read = vi.spyOn(store, "get")
  await turn.deliver(2)
  expect(read).not.toHaveBeenCalled()

  expect(turn.model.prompts).toHaveLength(1)
  await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
})

it("does not run a turn that was cancelled before its delivery", async () => {
  const turn = queuedTurn({ steps: ["Done."] })
  const invocation = await turn.start()

  await expect(invocation.cancel()).resolves.toMatchObject({ outcome: "accepted" })
  await turn.deliver()

  expect(turn.model.prompts).toHaveLength(0)
  await expect(invocation.inspect()).resolves.toMatchObject({ invocation: { status: "cancelled" }, outcome: "available" })
})

it("asks for a new delivery when the store cannot say whether the turn ended", async () => {
  const backing = createMemoryAgentInvocationStore()
  let down = false
  const turn = queuedTurn({ steps: ["Done."], store: { ...backing, getSummary: async (...args) => down ? Promise.reject(new Error("The store is down.")) : await backing.getSummary(...args) } })
  await turn.start()

  down = true
  await expect(turn.deliver()).rejects.toThrow()
  expect(turn.model.prompts).toHaveLength(0)

  down = false
  await turn.deliver(2)
  await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
})

it("retries a successful turn until the store confirms completion", async () => {
  const backing = createMemoryAgentInvocationStore()
  let stale = true
  const turn = queuedTurn({
    content: "content",
    steps: ["Done."],
    store: {
      ...backing,
      async get(...args) {
        const record = await backing.get(...args)
        return stale && record?.status === "completed" ? { ...record, status: "running" as const } : record
      },
      async getSummary(...args) {
        const record = await backing.getSummary(...args)
        return stale && record?.status === "completed" ? { ...record, status: "running" as const } : record
      },
    },
  })
  const invocation = await turn.start()

  await expect(turn.deliver()).rejects.toThrow("record the end of the queued Workflow turn")
  await expect(invocation.inspect()).resolves.toEqual({ invocation: { id: invocation.id, status: "running" }, outcome: "available" })
  stale = false
  await turn.deliver(2)

  expect(turn.model.prompts).toHaveLength(1)
  await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
})

it("asks for a new delivery at once when another delivery still runs the turn", async () => {
  const lookup = hangsOnce()
  const turn = queuedTurn({ leaseMs: 3_600_000, steps: [{ id: "call-1", tool: "lookup" }, "Done."], tools: { lookup: { execute: lookup.execute, replay: "safe" } } })
  await turn.start()
  const first = turn.deliver()
  await lookup.reached

  const startedAt = performance.now()
  const error = await turn.deliver(2).then(() => undefined, (reason: unknown) => reason)

  expect(performance.now() - startedAt).toBeLessThan(1_000)
  expect(error).toMatchObject({ code: "AGENT_INVOCATION_CLAIM_CONFLICT" })
  expect(isNonRetryableQueueError(error)).toBe(false)
  expect(turn.model.prompts).toHaveLength(1)
  await expect(turn.record()).resolves.toMatchObject({ status: "running" })

  lookup.release()
  await first

  expect(lookup.execute).toHaveBeenCalledOnce()
  expect(turn.model.prompts).toHaveLength(2)
  await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
})

it("retries the expiry check with the same options before sending the turn once", async () => {
  expiryError = sends => sends === 1 ? providerFailed() : undefined
  const turn = queuedTurn({ steps: ["Done."] })

  await withoutResendDelay(turn.start)

  expect(sent).toHaveLength(1)
  expect(expirations[1]!.message).toEqual(expirations[0]!.message)
  expect(expirations.map(send => send.options)).toEqual(Array(2).fill({
    delay: "25h",
    idempotencyKey: `expire-${sent[0]!.options.idempotencyKey}`,
    retention: "2d",
  }))
})

it("does not dispatch the turn when expiry retries run out", async () => {
  expiryError = providerFailed
  const turn = queuedTurn({ steps: ["Unexpected."] })

  await expect(withoutResendDelay(turn.start)).rejects.toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })

  expect(expirations).toHaveLength(agentTurnQueueSendLimit)
  expect(sent).toHaveLength(0)
})

it("sends the turn again with the same key when the first send fails", async () => {
  sendError = sends => sends === 1 ? providerFailed() : undefined
  const turn = queuedTurn({ steps: ["Done."] })

  const run = await withoutResendDelay(() => runAgentWithContext(turn.agent, { ...runtime(), run: { runId: "nightly-report" } }, { prompt: "hello" }))

  expect(run).toMatchObject({ id: "nightly-report", metadata: { mode: "queue" }, status: "queued" })
  expect(sent.map(send => send.options.idempotencyKey)).toEqual(Array(2).fill(await agentInvocationId("nightly-report", "queued-turn")))
  expect(sent[1]!.message).toEqual(sent[0]!.message)
  await turn.deliver()
  await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
})

it.each([
  ["an Invocation", (turn: ReturnType<typeof queuedTurn>) => turn.start()],
  ["a run without a run ID", (turn: ReturnType<typeof queuedTurn>) => runAgentWithContext(turn.agent, runtime(), { prompt: "hello" })],
])("ends %s as failed when no send reaches the queue, so a late message does not run it", async (_case, dispatch) => {
  sendError = providerFailed
  const turn = queuedTurn({ steps: ["Done."] })

  await expect(withoutResendDelay(async () => await dispatch(turn))).rejects.toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })

  expect(sent).toHaveLength(agentTurnQueueSendLimit)
  expect(new Set(sent.map(send => send.options.idempotencyKey))).toEqual(new Set([await agentInvocationId(sent[0]!.message.id, "queued-turn")]))
  await expect(turn.record()).resolves.toMatchObject({ status: "failed" })
  await turn.deliver()
  expect(turn.model.prompts).toHaveLength(0)
  await expect(turn.record()).resolves.toMatchObject({ status: "failed" })
})

it("records a failed channel delivery under its original run ID when the queue needs a portable ID", async () => {
  sendError = () => withRetryable(providerFailed(), false)
  const turn = queuedTurn({ steps: ["Done."] })
  const runId = "telegram:delivery-id"
  const context = { "vitehub.channelDelivery": { deliveryId: "delivery-id", provider: "telegram", state: "chat" } }

  await expect(startAgentInvocation(turn.agent, { ...runtime(), run: { runId } }, { context, prompt: "hello" })).rejects.toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })

  expect(sent[0]!.message.id).not.toBe(runId)
  expect((await openAgentTurn(sent[0]!.message)).run?.runId).toBe(runId)
  expect(expirations[0]!.message.expiresRunId).toBe(runId)
  await expect(turn.record(runId)).resolves.toMatchObject({ status: "failed" })
  await turn.deliver()
  expect(turn.model.prompts).toHaveLength(0)
})

it("does not send the turn again when the queue says that a new send cannot work", async () => {
  sendError = () => withRetryable(providerFailed(), false)
  const turn = queuedTurn({ steps: ["Done."] })

  await expect(turn.start()).rejects.toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })

  expect(sent).toHaveLength(1)
  expect(turn.model.prompts).toHaveLength(0)
  await expect(turn.record()).resolves.toMatchObject({ status: "failed" })
})

it.each([
  ["the Agent has no Invocation store", false as const],
  ["only one instance can read the Invocation store", defineAgentInvocations({ store: createMemoryAgentInvocationStore() })],
])("keeps the turn in the dispatching function when %s", async (_case, invocations) => {
  const turn = queuedTurn({ invocations, steps: ["Done."] })

  const run = await runAgentWithContext(turn.agent, runtime(), { prompt: "hello" })

  expect(sent).toHaveLength(0)
  expect(run).toMatchObject({ driver: "vercel", metadata: { mode: "inline" } })
})

it("warns one time for each Agent when a production function keeps the turn of a store of one instance", async () => {
  vi.stubEnv("NODE_ENV", "production")

  const warnings = [...await warningsOfTwoTurns("support", storeOfOneInstance()), ...await warningsOfTwoTurns("triage", storeOfOneInstance())]

  expect(warnings).toEqual([
    "[vitehub] Only one instance can read the Invocation store of the Agent \"support\", so its turn does not travel on the Agent turn queue. The turn runs in the function that accepted it, and it stops when that function stops. Use an Invocation store that all instances share.",
    expect.stringContaining("the Agent \"triage\""),
  ])
})

it.each([
  ["the turn travels on the queue", "production", undefined],
  ["the server runs in development", "development", storeOfOneInstance()],
])("does not warn about an inline turn when %s", async (_case, mode, invocations) => {
  vi.stubEnv("NODE_ENV", mode)

  expect(await warningsOfTwoTurns(`quiet-in-${mode}`, invocations)).toEqual([])
})

it("sends the turn of a Channel replay to the queue and runs it in the delivery", async () => {
  const turn = replayedTurn()

  await expect(turn.replay()).resolves.toMatchObject({ failed: 0, items: [{ key: "m1", status: "started" }], processed: 1 })

  expect(sent).toHaveLength(1)
  expect(sent[0]!.message).toMatchObject({ agent: "replayed-turn", sealed: expect.any(String), payload: {} })
  expect(turn.run).not.toHaveBeenCalled()
  await expect(turn.record()).resolves.toMatchObject({ status: "pending" })
  await expect(turn.replay()).resolves.toMatchObject({ processed: 0, skipped: 1 })

  await turn.deliver()
  await turn.deliver(2)

  expect(sent).toHaveLength(1)
  expect(turn.run).toHaveBeenCalledOnce()
  expect(turn.label.mock.calls).toEqual([["m1", "Filed."]])
  await expect(turn.record()).resolves.toMatchObject({ status: "completed", workflow: { id: sent[0]!.message.id, provider: "vercel" } })
})

it("asks for a new delivery at once when another delivery still runs the turn of a Channel replay", async () => {
  const filing = hangsOnce("Filed.")
  const turn = replayedTurn({ leaseMs: 3_600_000, run: filing.execute })
  await turn.replay()
  const first = turn.deliver()
  await filing.reached

  const error = await turn.deliver(2).then(() => undefined, (reason: unknown) => reason)

  expect(error).toMatchObject({ code: "AGENT_INVOCATION_CLAIM_CONFLICT" })
  expect(isNonRetryableQueueError(error)).toBe(false)
  await expect(turn.record()).resolves.toMatchObject({ status: "running" })

  filing.release()
  await first

  expect(filing.execute).toHaveBeenCalledOnce()
  await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
})

it("ends the turn of a Channel replay as interrupted when a new delivery follows a dead function", async () => {
  const filing = hangsOnce("Filed.")
  const turn = replayedTurn({ run: filing.execute })
  await turn.replay()
  void turn.runFirstDelivery(() => turn.deliver()).catch(() => {})
  await filing.reached
  turn.stop()
  await leaseExpired()

  await turn.deliver(2)

  expect(filing.execute).toHaveBeenCalledOnce()
  expect(turn.label).not.toHaveBeenCalled()
  await expect(turn.record()).resolves.toMatchObject({ error: { code: "AGENT_INVOCATION_DRIVER_INTERRUPTED" }, status: "failed" })
})

it("ends the turn of a Channel replay as failed when no send reaches the queue, so a late message does not run it", async () => {
  sendError = () => withRetryable(providerFailed(), false)
  const turn = replayedTurn()

  await expect(turn.replay()).resolves.toMatchObject({ failed: 1, processed: 0 })

  await expect(turn.record()).resolves.toMatchObject({ status: "failed" })
  await turn.deliver()
  expect(turn.run).not.toHaveBeenCalled()
})

it.each([
  ["only one instance can read the Invocation store", "replay-of-one-instance", () => {}, storeOfOneInstance],
  ["the function has no Agent turn queue", "replay-without-queue", () => setAgentWorkflowRuntimeLoaders(workflowLoaders), () => undefined],
])("keeps the turn of a Channel replay in the dispatching function when %s", async (_case, name, prepare, invocations) => {
  prepare()
  const turn = replayedTurn({ invocations: invocations(), name })

  await expect(turn.replay()).resolves.toMatchObject({ failed: 0, processed: 1 })

  expect(sent).toHaveLength(0)
  await vi.waitFor(async () => expect(await turn.record()).toMatchObject({ status: "completed" }))
  expect(turn.run).toHaveBeenCalledOnce()
  expect(turn.label.mock.calls).toEqual([["m1", "Filed."]])
})

it("requires a confirmed end before acknowledging successful delivery", async () => {
  const store = createMemoryAgentInvocationStore()
  const turn = queuedTurn({ steps: ["Done."], store: {
    ...store,
    getSummary: async (...args) => {
      const record = await store.getSummary(...args)
      return record?.status === "completed" ? undefined : record
    },
  } })
  await turn.start()
  await expect(turn.deliver()).rejects.toMatchObject({ code: "AGENT_INVOCATION_STORE_UNCONFIRMED" })
})

it("keeps an in-memory default libSQL journal local", async () => {
  const { createDefaultAgentInvocations } = await import("../src/invocations/default.ts")
  const { agentInvocationsAreInstanceLocal } = await import("../src/invocations.ts")
  const journal = createDefaultAgentInvocations({ databaseUrl: ":memory:", env: {} })
  expect(await agentInvocationsAreInstanceLocal(journal)).toBe(true)
})

it("queues a Database turn only when the active libSQL client is shared", async () => {
  const { createClient } = await import("@libsql/client")
  const { drizzle } = await import("drizzle-orm/libsql")
  const { installAgentInvocations, resolveAgentInvocationsSetting } = await import("../src/invocations/app.ts")
  const local = createClient({ url: ":memory:" })
  const shared = createClient({ url: "https://journal.example.com" })
  const sqlite = drizzle({ client: local })
  const db = { $client: local, all: sqlite.all.bind(sqlite), batch: sqlite.batch.bind(sqlite) }
  vi.doMock("@vite-hub/database", () => ({ useDatabase: () => ({ db }) }))
  installAgentInvocations({ database: () => import("../src/invocations/database.ts") })
  try {
    const invocations = resolveAgentInvocationsSetting("database")!
    const turn = queuedTurn({ invocations, steps: ["Done."] })
    const run = await runAgentWithContext(turn.agent, runtime(), { prompt: "hello" })
    expect(run).toMatchObject({ metadata: { mode: "inline" } })
    expect(sent).toHaveLength(0)

    db.$client = shared
    await runAgentWithContext(turn.agent, runtime(), { prompt: "again" })
    expect(sent).toHaveLength(1)
  }
  finally {
    installAgentInvocations({})
    vi.doUnmock("@vite-hub/database")
    local.close()
    shared.close()
  }
})

it("cancels a queued turn when its caller aborts", async () => {
  const turn = queuedTurn({ steps: ["Done."] })
  const caller = new AbortController()
  const invocation = await startAgentInvocation(turn.agent, runtime(), { prompt: "hello", abortSignal: caller.signal })
  caller.abort()
  await vi.waitFor(async () => expect((await turn.record())?.cancelRequestedAt).toBeDefined())
  await turn.deliver()
  await expect(invocation.inspect()).resolves.toMatchObject({ invocation: { status: "cancelled" } })
  expect(turn.model.prompts).toHaveLength(0)
})

it("does not start the Driver after losing the queue claim", async () => {
  const turn = queuedTurn({ steps: ["Done."] })
  await turn.start()
  const signal = AbortSignal.abort()
  await expect(runQueuedAgentTurn({ attempts: 1, payload: sent[0]!.message, signal })).rejects.toBe(signal.reason)
  expect(turn.model.prompts).toHaveLength(0)
})

it("schedules another expiry check while a worker still owns the turn", async () => {
  const filing = hangsOnce("Done.")
  const turn = queuedTurn({ leaseMs: 3_600_000, run: filing.execute, steps: [] })
  await turn.start()
  const first = turn.deliver()
  await filing.reached
  try {
    await runQueuedAgentTurn({ attempts: agentTurnQueueRetryLimit + 1, payload: expirations[0]!.message })
    expect(expirations).toHaveLength(2)
    expect(expirations[1]!.message).toEqual(expirations[0]!.message)
    expect(expirations[1]!.options).toMatchObject({ delay: "5m" })
    expect(expirations[1]!.options.idempotencyKey).not.toBe(expirations[0]!.options.idempotencyKey)
  }
  finally {
    filing.release()
    await first
  }
  await runQueuedAgentTurn({ attempts: 1, payload: expirations[1]!.message })
  expect(expirations).toHaveLength(2)
  expect(filing.execute).toHaveBeenCalledOnce()
})

it("ends a turn that the queue never delivered without sending its input twice", async () => {
  const turn = queuedTurn({ steps: ["Unexpected."] })
  await turn.start()
  const list = vi.spyOn(turn.store, "list")
  expect(expirations).toHaveLength(1)
  expect(expirations[0]!.message.payload.input).toBeUndefined()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000)
  await runQueuedAgentTurn({ attempts: 1, payload: expirations[0]!.message })
  expect(list).not.toHaveBeenCalled()
  await expect(turn.record()).resolves.toMatchObject({ status: "failed" })
  await turn.deliver()
  expect(turn.model.prompts).toHaveLength(0)
})

it("delivers a Netlify turn through Async Workloads without a Workflow driver", async () => {
  setWorkflowRuntimeConfig(false)
  setAgentWorkflowRuntimeLoaders({
    ...workflowLoaders,
    turnQueueHost: "netlify",
    turnQueue: async (message, options) => {
      sent.push({ message, options })
      return [undefined, { status: "accepted" }]
    },
  })
  const turn = queuedTurn({ steps: ["Done."] })
  const invocation = await turn.start()
  expect(sent).toHaveLength(2)
  expect(sent[1]!.message).toMatchObject({ host: "netlify", id: invocation.id })
  await runQueuedAgentTurn({ attempts: 1, payload: sent[1]!.message })
  expect(turn.model.prompts).toHaveLength(1)
  await expect(invocation.inspect()).resolves.toMatchObject({ invocation: { status: "completed" } })
})

it("keeps request data and input out of the queue envelope", async () => {
  const turn = queuedTurn({ steps: ["Done."] })
  await startAgentInvocation(turn.agent, { ...runtime(), request: new Request("https://example.com/?token=private-token"), runtimeConfig: { secret: "private-config" } }, { prompt: "private-prompt" })
  expect(JSON.stringify(sent)).not.toContain("private-")
  await expect(runQueuedAgentTurn({ attempts: 1, payload: { ...sent[0]!.message, id: "another-turn" } })).rejects.toMatchObject({ code: "ENV_SEAL_WRONG_PURPOSE" })
  await turn.deliver()
  expect(turn.model.prompts).toHaveLength(1)
})

it("rejects plaintext turns and altered expiry targets before dispatch", async () => {
  const turn = queuedTurn({ steps: ["Unexpected."] })
  await turn.start()
  const message = sent[0]!.message
  await expect(runQueuedAgentTurn({ attempts: 1, payload: { ...message, sealed: undefined, payload: { input: { prompt: "plaintext" } } } })).rejects.toMatchObject({ code: "ENV_SEAL_INVALID" })
  const expiry = expirations[0]!.message
  await expect(runQueuedAgentTurn({ attempts: 1, payload: { ...expiry, sealed: undefined } })).rejects.toMatchObject({ code: "ENV_SEAL_INVALID" })
  await expect(runQueuedAgentTurn({ attempts: 1, payload: { ...expiry, expiresRunId: "different" } })).rejects.toMatchObject({ code: "ENV_SEAL_WRONG_PURPOSE" })
  expect(turn.model.prompts).toHaveLength(0)
})
