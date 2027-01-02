import { AsyncLocalStorage } from "node:async_hooks"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

import { runAgentInline } from "../src/internal/agent-run.ts"
import { defineAgent, defineCapability, runAgent } from "../src/index.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { runAgentWorkflowDefinition } from "../src/runtime/workflow.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/server.ts"
import type { AgentInvocationStep } from "../src/invocations.ts"
import type { AgentInvocationStore } from "../src/server.ts"
import type { AgentToolDefinition } from "../src/types.ts"

const leaseMs = 300
const never = new Promise<never>(() => {})
const directories: string[] = []
const interrupted = { code: "AGENT_INVOCATION_DRIVER_INTERRUPTED", isRetryable: false }

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

const stores: Array<[string, () => Promise<AgentInvocationStore>]> = [
  ["memory store", async () => createMemoryAgentInvocationStore()],
  ["SQLite store", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-turn-replay-"))
    directories.push(directory)
    return createLibsqlAgentInvocationStore({ maxAge: false, maxRecords: false, url: `file:${join(directory, "journal.sqlite")}` })
  }],
]

type ModelStep = string | { tool: string, id: string, input?: string }

function scriptedModel(steps: ModelStep[]) {
  const prompts: string[] = []
  return {
    prompts,
    async doGenerate(options: { prompt: unknown }) {
      prompts.push(JSON.stringify(options.prompt))
      const step = steps[prompts.length - 1]
      if (step === undefined) return await never
      return {
        content: typeof step === "string"
          ? [{ text: step, type: "text" }]
          : [{ input: step.input ?? "{}", toolCallId: step.id, toolName: step.tool, type: "tool-call" }],
        finishReason: typeof step === "string" ? { raw: "stop", unified: "stop" } : { raw: "tool_calls", unified: "tool-calls" },
        response: { id: `response-${prompts.length}`, modelId: "vitehub-replay-test", timestamp: new Date(0) },
        usage: {
          inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
          outputTokens: { reasoning: 0, text: 1, total: 1 },
        },
        warnings: [],
      }
    },
    modelId: "vitehub-replay-test",
    provider: "test",
    specificationVersion: "v3",
    supportedUrls: {},
  }
}

function interruptibleStore(backing: AgentInvocationStore, stopAfterStep?: string, storedStep: (step: AgentInvocationStep) => AgentInvocationStep = step => step) {
  const firstAttempt = new AsyncLocalStorage<true>()
  let stopped = false
  let reachStep: () => void = () => {}
  const stoppedAfterStep = new Promise<void>(resolve => { reachStep = resolve })
  const frozen = () => stopped && firstAttempt.getStore() === true
  const store: AgentInvocationStore = {
    ...backing,
    getSteps: id => backing.getSteps!(id),
    claim: (id, claimId, _leaseMs, options) => frozen() ? never : backing.claim(id, claimId, leaseMs, options),
    get: (...args) => frozen() ? never : backing.get(...args),
    getSummary: id => frozen() ? never : backing.getSummary(id),
    putStep: async (id, claimId, step) => {
      const put = await backing.putStep!(id, claimId, storedStep(step))
      if (step.key === stopAfterStep) {
        stopped = true
        reachStep()
      }
      return put
    },
    release: (...args) => frozen() ? never : backing.release(...args),
    update: (id, input, claimId) => frozen() ? never : backing.update(id, input, claimId),
  }
  return {
    store,
    runFirstAttempt: <T>(attempt: () => T) => firstAttempt.run(true, attempt),
    stop: () => { stopped = true },
    stoppedAfterStep,
  }
}

type Tools = Record<string, Omit<AgentToolDefinition, "name">>

function workflowTurn(options: { instructions?: string, model?: ReturnType<typeof scriptedModel>, steps: ModelStep[], stepLog?: boolean, store: AgentInvocationStore, storeTimeoutMs?: number, tools: Tools }) {
  const invocations = defineAgentInvocations({ store: options.store, stepLog: options.stepLog ?? true, storeTimeoutMs: options.storeTimeoutMs })
  const model = options.model ?? scriptedModel(options.steps)
  const agent = defineAgent({
    capabilities: [defineCapability({
      id: "replay-tools",
      tools: Object.fromEntries(Object.entries(options.tools).map(([name, tool]) => [name, { inputSchema: { properties: {}, type: "object" as const }, ...tool, name }])),
    })],
    driver: { instructions: options.instructions, model: model as never },
    invocations,
    name: "replayed-turn",
    runtime: false,
  })
  const attempt = { id: `replayed-turn-${crypto.randomUUID()}`, name: "replayed-turn", payload: { input: { prompt: "hello" } }, driver: "openworkflow" as const }
  return { agent, attempt, invocations, model }
}

it("saves a photo turn in a Workflow step that accepts 1 MiB", async () => {
  const lookup = vi.fn(async () => ({ found: "order-42" }))
  const { agent, attempt, model } = workflowTurn({
    steps: [{ id: "call-1", tool: "lookup" }, { id: "call-2", tool: "lookup" }, { id: "call-3", tool: "lookup" }, "Done."],
    store: createMemoryAgentInvocationStore(),
    tools: { lookup: { execute: lookup } },
  })
  const data = `data:image/jpeg;base64,${Buffer.alloc(300 * 1024, 7).toString("base64")}`
  const save = vi.fn(async (_name: string, _options: unknown, run: () => Promise<unknown>) => {
    const result = await run()
    const size = JSON.stringify(result).length
    if (size > 1024 * 1024) throw new Error(`Step result is ${size} bytes.`)
    return result
  })

  const result = await runAgentWorkflowDefinition(agent, {
    ...attempt,
    driver: "cloudflare",
    payload: { input: { messages: [{ id: "photo", parts: [{ data, mediaType: "image/jpeg", type: "image" }], role: "user" }] } },
    step: { do: save } as never,
  }, runAgentInline)

  expect(save).toHaveBeenCalledOnce()
  expect(model.prompts).toHaveLength(4)
  expect(model.prompts[0]).toContain("image/jpeg")
  expect(result).toMatchObject({ raw: { steps: [{}, {}, {}, { finishReason: "stop" }] }, text: "Done." })
  expect(JSON.stringify(result)).not.toContain("base64,")
})

it("keeps the input that an app puts in the steps of its result", async () => {
  const { agent, attempt } = workflowTurn({ steps: ["Done."], store: createMemoryAgentInvocationStore(), tools: {} })
  const save = { do: async (_name: string, _options: unknown, run: () => Promise<unknown>) => await run() } as never
  const raw = { steps: [{ runtimeContext: { input: "receipt-42" } }] }
  const normalized = { finishReason: undefined, raw: { ...raw, skipped: () => {} }, text: "Done.", usage: undefined, usageRecord: undefined, warnings: undefined }
  for (const result of [{ raw, text: "Done." }, normalized]) {
    expect(await runAgentWorkflowDefinition(agent, { ...attempt, driver: "cloudflare", step: save }, async () => result)).toEqual({ raw, text: "Done." })
  }
})

describe.each(stores)("Workflow retry of an interrupted model Driver turn (%s)", (_name, createStore) => {
  async function interruptTurn(options: { steps: ModelStep[], stepLog?: boolean, storedStep?: (step: AgentInvocationStep) => AgentInvocationStep, tools: Tools, reached: Promise<unknown> | { afterStep: string } }) {
    const backing = await createStore()
    const afterStep = "afterStep" in options.reached ? options.reached.afterStep : undefined
    const { store, runFirstAttempt, stop, stoppedAfterStep } = interruptibleStore(backing, afterStep, options.storedStep)
    const { agent, attempt, invocations, model } = workflowTurn({ ...options, store })

    void runFirstAttempt(() => runAgentWorkflowDefinition(agent, attempt, runAgentInline)).catch(() => {})
    await (afterStep ? stoppedAfterStep : options.reached)
    stop()
    const record = await invocations.getByRunId(attempt.id, "replayed-turn")
    expect(record).toMatchObject({ status: "running" })
    return {
      backing,
      attempt,
      store,
      model,
      record: () => invocations.getByRunId(attempt.id, "replayed-turn"),
      recordId: record!.id,
      retry: (changed?: { instructions?: string, tools?: Tools }) => runAgentWorkflowDefinition(changed ? workflowTurn({ ...options, ...changed, model, store }).agent : agent, attempt, runAgentInline),
    }
  }

  function hangsOnce(result: unknown = { ok: true }) {
    let reach: () => void = () => {}
    const reached = new Promise<void>(resolve => { reach = resolve })
    const execute = vi.fn(async () => result)
    execute.mockImplementationOnce(async () => {
      reach()
      return await never
    })
    return { execute, reached }
  }

  const leaseExpired = () => new Promise(resolve => setTimeout(resolve, leaseMs * 2))
  it("reuses repaired arguments without a second repair request", async () => {
    const lookup = hangsOnce()
    const turn = await interruptTurn({
      reached: lookup.reached,
      steps: [{ id: "lookup", tool: "lookup", input: "{" }, '{"query":"saved"}', "Done."],
      tools: { lookup: { execute: lookup.execute, replay: "safe" } },
    })
    await leaseExpired()
    await turn.retry()
    expect(lookup.execute).toHaveBeenCalledTimes(2)
    expect(lookup.execute.mock.calls[1]).toEqual(expect.arrayContaining([{ query: "saved" }]))
    expect(turn.model.prompts).toHaveLength(3)
    const history = (await turn.record())?.observations.map(entry => entry.name)
    expect(history).toEqual(expect.arrayContaining(["agent.replay.resumed", "agent.replay.model", "agent.replay.repair"]))
  })

  it("replays the final value of a streamed tool", async () => {
    const search = vi.fn(async function* () {
      yield "waiting"
      yield "found"
    })
    const charge = hangsOnce()
    const turn = await interruptTurn({
      reached: charge.reached,
      steps: [{ id: "lookup", tool: "search" }, { id: "write", tool: "charge" }, "Done."],
      tools: { search: { execute: search }, charge: { execute: charge.execute } },
    })
    await leaseExpired()
    await turn.retry()
    expect(search).toHaveBeenCalledOnce()
    expect(turn.model.prompts[1]).toContain("found")
    expect(turn.model.prompts[2]).toContain("found")
  })

  it("does not promote a started call to safe after a deployment", async () => {
    const charge = hangsOnce()
    const turn = await interruptTurn({
      reached: charge.reached,
      steps: [{ id: "charge", tool: "charge" }],
      tools: { charge: { execute: charge.execute } },
    })
    await leaseExpired()
    const { agent, model } = workflowTurn({ store: turn.store, steps: ["Done."], tools: { charge: { execute: charge.execute, replay: "safe" } } })
    await runAgentWorkflowDefinition(agent, turn.attempt, runAgentInline)
    expect(charge.execute).toHaveBeenCalledOnce()
    expect(model.prompts[0]).toContain("AGENT_TOOL_CALL_INTERRUPTED")
  })

  it("does not hand model steps to a replacement custom Driver", async () => {
    const charge = hangsOnce()
    const turn = await interruptTurn({
      reached: charge.reached,
      steps: [{ id: "charge", tool: "charge" }],
      tools: { charge: { execute: charge.execute } },
    })
    await leaseExpired()
    const run = vi.fn(() => "Duplicated")
    const agent = defineAgent({ driver: { run }, invocations: defineAgentInvocations({ store: turn.store, stepLog: true }), name: "replayed-turn", runtime: false })
    await expect(runAgentWorkflowDefinition(agent, turn.attempt, runAgentInline)).rejects.toMatchObject(interrupted)
    expect(run).not.toHaveBeenCalled()
  })

  it("continues after the last finished step and reports an interrupted tool call that is not safe to replay", async () => {
    const lookup = vi.fn(async () => ({ found: "order-42" }))
    const charge = hangsOnce({ charged: true })
    const turn = await interruptTurn({
      reached: charge.reached,
      steps: [{ id: "call-1", tool: "lookup" }, { id: "call-2", tool: "charge" }, "Done."],
      tools: { charge: { execute: charge.execute }, lookup: { execute: lookup, replay: "safe" } },
    })
    await leaseExpired()

    await turn.retry()

    expect(turn.model.prompts).toHaveLength(3)
    expect(lookup).toHaveBeenCalledOnce()
    expect(charge.execute).toHaveBeenCalledOnce()
    expect((await turn.record())?.observations.map(entry => entry.name)).toContain("agent.replay.blocked")
    expect(turn.model.prompts[2]).toContain("order-42")
    expect(turn.model.prompts[2]).toContain("AGENT_TOOL_CALL_INTERRUPTED")
    await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
    expect(await turn.backing.getSteps!(turn.recordId)).toEqual([])
  })

  it("runs an interrupted tool call again when the tool is safe to replay", async () => {
    const lookup = hangsOnce({ found: "order-42" })
    const turn = await interruptTurn({
      reached: lookup.reached,
      steps: [{ id: "call-1", tool: "lookup" }, "Done."],
      tools: { lookup: { execute: lookup.execute, replay: "safe" } },
    })
    await leaseExpired()

    await turn.retry()

    expect(turn.model.prompts).toHaveLength(2)
    expect(lookup.execute).toHaveBeenCalledTimes(2)
    expect(turn.model.prompts[1]).toContain("order-42")
  })

  it("reports an interrupted call of a tool with a policy", async () => {
    const charge = hangsOnce()
    const turn = await interruptTurn({
      reached: charge.reached,
      steps: [{ id: "call-1", tool: "charge" }, "Done."],
      tools: { charge: { execute: charge.execute, policy: "allow" } },
    })
    await leaseExpired()

    await turn.retry()

    expect(charge.execute).toHaveBeenCalledOnce()
    expect(turn.model.prompts[1]).toContain("AGENT_TOOL_CALL_INTERRUPTED")
  })

  it("gives the model a recorded tool error and does not run the tool again", async () => {
    const flaky = vi.fn(async () => { throw new Error("The warehouse is closed.") })
    const charge = hangsOnce()
    const turn = await interruptTurn({
      reached: charge.reached,
      steps: [{ id: "call-1", tool: "flaky" }, { id: "call-2", tool: "charge" }, "Done."],
      tools: { charge: { execute: charge.execute }, flaky: { execute: flaky } },
    })
    await leaseExpired()

    await turn.retry()

    expect(flaky).toHaveBeenCalledOnce()
    expect(turn.model.prompts[2]).toContain("The warehouse is closed.")
  })

  it("calls the model again when the first model call was interrupted", async () => {
    const steps: ModelStep[] = []
    const model = scriptedModel(steps)
    let reach: () => void = () => {}
    const reached = new Promise<void>(resolve => { reach = resolve })
    const doGenerate = model.doGenerate
    model.doGenerate = async (options) => {
      reach()
      return await doGenerate(options)
    }
    const backing = await createStore()
    const { store, runFirstAttempt, stop } = interruptibleStore(backing)
    const invocations = defineAgentInvocations({ store, stepLog: true })
    const agent = defineAgent({ driver: { model: model as never }, invocations, name: "replayed-turn", runtime: false })
    const attempt = { id: `replayed-turn-${crypto.randomUUID()}`, name: "replayed-turn", payload: { input: { prompt: "hello" } }, driver: "openworkflow" as const }
    void runFirstAttempt(() => runAgentWorkflowDefinition(agent, attempt, runAgentInline)).catch(() => {})
    await reached
    stop()
    steps.push("unused", "Done.")
    await leaseExpired()

    await runAgentWorkflowDefinition(agent, attempt, runAgentInline)

    expect(model.prompts).toHaveLength(2)
    await expect(invocations.getByRunId(attempt.id, "replayed-turn")).resolves.toMatchObject({ status: "completed" })
  })

  it("keeps the position of a model step that the AI SDK requested again after a provider error", async () => {
    const { APICallError } = await import("ai")
    const charge = hangsOnce({ charged: true })
    const backing = await createStore()
    const { store, runFirstAttempt, stop } = interruptibleStore(backing)
    const { agent, attempt, invocations, model } = workflowTurn({ steps: [{ id: "call-1", tool: "charge" }, "Done."], store, tools: { charge: { execute: charge.execute } } })
    const doGenerate = model.doGenerate
    let providerFailed = false
    model.doGenerate = async (options) => {
      if (providerFailed) return await doGenerate(options)
      providerFailed = true
      throw new APICallError({ isRetryable: true, message: "The provider is overloaded.", requestBodyValues: {}, statusCode: 503, url: "https://provider.test/v1/messages" })
    }
    void runFirstAttempt(() => runAgentWorkflowDefinition(agent, attempt, runAgentInline)).catch(() => {})
    await charge.reached
    stop()
    await leaseExpired()

    await runAgentWorkflowDefinition(agent, attempt, runAgentInline)

    expect(model.prompts).toHaveLength(2)
    expect(charge.execute).toHaveBeenCalledOnce()
    expect(model.prompts[1]).toContain("AGENT_TOOL_CALL_INTERRUPTED")
    await expect(invocations.getByRunId(attempt.id, "replayed-turn")).resolves.toMatchObject({ status: "completed" })
  })

  it("keeps the interrupted failure while the stopped attempt still holds its claim", async () => {
    const charge = hangsOnce()
    const turn = await interruptTurn({
      reached: charge.reached,
      steps: [{ id: "call-1", tool: "charge" }, "Done."],
      tools: { charge: { execute: charge.execute } },
    })

    await expect(turn.retry()).rejects.toMatchObject(interrupted)
    expect(turn.model.prompts).toHaveLength(1)
  })

  it("ends the turn from the log when the attempt stopped after its last model step", async () => {
    const lookup = vi.fn(async () => ({ found: "order-42" }))
    const turn = await interruptTurn({
      reached: { afterStep: "model:1" },
      steps: [{ id: "call-1", tool: "lookup" }, "Done."],
      tools: { lookup: { execute: lookup } },
    })
    expect(turn.model.prompts).toHaveLength(2)
    await leaseExpired()

    const result = await turn.retry()

    expect(result).toMatchObject({
      raw: {
        steps: [
          { content: [{ type: "tool-call" }, { output: { found: "order-42" }, type: "tool-result" }], usage: { totalTokens: 2 } },
          { finishReason: "stop", usage: { totalTokens: 2 } },
        ],
      },
      text: "Done.",
    })
    expect(turn.model.prompts).toHaveLength(2)
    expect(lookup).toHaveBeenCalledOnce()
    await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
    expect(await turn.backing.getSteps!(turn.recordId)).toEqual([])
  })

  it("continues when only the instructions changed after the stopped attempt", async () => {
    const lookup = hangsOnce({ found: "order-42" })
    const turn = await interruptTurn({
      reached: lookup.reached,
      steps: [{ id: "call-1", tool: "lookup" }, "Done."],
      tools: { lookup: { execute: lookup.execute, replay: "safe" } },
    })
    await leaseExpired()

    await turn.retry({ instructions: "Answer in French." })

    expect(turn.model.prompts).toHaveLength(2)
    expect(lookup.execute).toHaveBeenCalledTimes(2)
    await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
  })

  it("keeps the interrupted failure when the input schema of a tool changed after the stopped attempt", async () => {
    const lookup = hangsOnce({ found: "order-42" })
    const turn = await interruptTurn({
      reached: lookup.reached,
      steps: [{ id: "call-1", tool: "lookup" }, "Done."],
      tools: { lookup: { execute: lookup.execute, replay: "safe" } },
    })
    await leaseExpired()

    const inputSchema = { properties: { order: { type: "string" as const } }, type: "object" as const }
    await expect(turn.retry({ tools: { lookup: { execute: lookup.execute, inputSchema, replay: "safe" } } })).rejects.toMatchObject(interrupted)
    expect(turn.model.prompts).toHaveLength(1)
    expect(lookup.execute).toHaveBeenCalledOnce()
    await expect(turn.record()).resolves.toMatchObject({ status: "failed" })
  })

  it("continues from a log that has no fingerprint of the Agent", async () => {
    const lookup = hangsOnce({ found: "order-42" })
    const turn = await interruptTurn({
      reached: lookup.reached,
      steps: [{ id: "call-1", tool: "lookup" }, "Done."],
      storedStep: step => step.key === "begin" ? { key: "begin", value: "1" } : step,
      tools: { lookup: { execute: lookup.execute, replay: "safe" } },
    })
    await leaseExpired()

    const inputSchema = { properties: { order: { type: "string" as const } }, type: "object" as const }
    await turn.retry({ tools: { lookup: { execute: lookup.execute, inputSchema, replay: "safe" } } })

    expect(turn.model.prompts).toHaveLength(2)
    expect(lookup.execute).toHaveBeenCalledTimes(2)
    await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
  })

  it("keeps the turn running when the store cannot read its steps", async () => {
    const lookup = hangsOnce()
    const turn = await interruptTurn({
      reached: lookup.reached,
      steps: [{ id: "call-1", tool: "lookup" }, "Done."],
      tools: { lookup: { execute: lookup.execute, replay: "safe" } },
    })
    await leaseExpired()
    const read = vi.spyOn(turn.backing, "getSteps").mockImplementationOnce(() => { throw new Error("offline") })
    await expect(turn.retry()).rejects.toMatchObject({ code: "AGENT_INVOCATION_STORE_UNCONFIRMED" })
    await expect(turn.record()).resolves.toMatchObject({ status: "running" })
    read.mockRestore()
    await turn.retry()
    expect(turn.model.prompts).toHaveLength(2)
    await expect(turn.record()).resolves.toMatchObject({ status: "completed" })
  })

  it.each(["x".repeat(1_100_000), "界".repeat(710_000)])("keeps the interrupted failure when a step was too large to record", async (text) => {
    using warning = vi.spyOn(console, "warn").mockImplementation(() => {})
    const large = vi.fn(async () => ({ text }))
    const charge = hangsOnce()
    const turn = await interruptTurn({
      reached: charge.reached,
      steps: [{ id: "call-1", tool: "large" }, { id: "call-2", tool: "charge" }, "Done."],
      tools: { charge: { execute: charge.execute }, large: { execute: large } },
    })
    await leaseExpired()

    await expect(turn.retry()).rejects.toMatchObject(interrupted)
    expect(large).toHaveBeenCalledOnce()
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("1048576 bytes"))
    expect(JSON.stringify(warning.mock.calls)).not.toContain(text.slice(0, 100))
  })

  it("keeps the interrupted failure when the journal has no step log", async () => {
    const lookup = hangsOnce()
    const turn = await interruptTurn({
      reached: lookup.reached,
      stepLog: false,
      steps: [{ id: "call-1", tool: "lookup" }, "Done."],
      tools: { lookup: { execute: lookup.execute, replay: "safe" } },
    })
    await leaseExpired()

    await expect(turn.retry()).rejects.toMatchObject(interrupted)
    expect(lookup.execute).toHaveBeenCalledOnce()
  })
})

it("refuses stepLog for a store that keeps no steps", () => {
  const { getSteps: _getSteps, putStep: _putStep, ...store } = createMemoryAgentInvocationStore()

  expect(() => defineAgentInvocations({ store, stepLog: true })).toThrow(expect.objectContaining({ code: "AGENT_INVOCATION_STEP_LOG_UNSUPPORTED" }))
})

it("stops the turn when the store does not confirm a model step", async () => {
  const backing = createMemoryAgentInvocationStore()
  const charge = vi.fn(async () => ({ ok: true }))
  const { agent, attempt } = workflowTurn({
    steps: [{ id: "call-1", tool: "charge" }, "Done."],
    store: { ...backing, putStep: (id, claimId, step) => !step.key.startsWith("model:") && backing.putStep(id, claimId, step) },
    tools: { charge: { execute: charge } },
  })

  await expect(runAgentWorkflowDefinition(agent, attempt, runAgentInline)).rejects.toMatchObject({ code: "AGENT_INVOCATION_STORE_UNCONFIRMED" })
  expect(charge).not.toHaveBeenCalled()
})

it("runs the turn without a step log when the store does not confirm its first step", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const charge = vi.fn(async () => ({ ok: true }))
  const { agent, attempt, invocations } = workflowTurn({
    steps: [{ id: "call-1", tool: "charge" }, "Done."],
    store: { ...createMemoryAgentInvocationStore(), putStep: () => false },
    tools: { charge: { execute: charge } },
  })

  await runAgentWorkflowDefinition(agent, attempt, runAgentInline)

  expect(charge).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("runs without a step log"))
  await expect(invocations.getByRunId(attempt.id, "replayed-turn")).resolves.toMatchObject({ status: "completed" })
  warn.mockRestore()
})

it("stops the turn before the model runs when the store does not answer the write of its first step", async () => {
  const backing = createMemoryAgentInvocationStore()
  const charge = vi.fn(async () => ({ ok: true }))
  const { agent, attempt, model } = workflowTurn({
    steps: [{ id: "call-1", tool: "charge" }, "Done."],
    store: { ...backing, putStep: (id, claimId, step) => step.key === "begin" ? never : backing.putStep(id, claimId, step) },
    storeTimeoutMs: 20,
    tools: { charge: { execute: charge } },
  })

  await expect(runAgentWorkflowDefinition(agent, attempt, runAgentInline)).rejects.toMatchObject({ code: "AGENT_INVOCATION_STORE_UNCONFIRMED" })
  expect(model.prompts).toEqual([])
  expect(charge).not.toHaveBeenCalled()
})

it("stops before the model runs when the store saves the first step but loses the acknowledgement", async () => {
  const backing = createMemoryAgentInvocationStore()
  const charge = vi.fn(async () => ({ ok: true }))
  let saved = false
  const { agent, attempt, model } = workflowTurn({
    steps: [{ id: "call-1", tool: "charge" }, "Done."],
    store: {
      ...backing,
      async putStep(id, claimId, step) {
        const recorded = await backing.putStep(id, claimId, step)
        if (step.key !== "begin") return recorded
        saved = recorded
        throw new Error("Connection closed after write")
      },
    },
    tools: { charge: { execute: charge } },
  })

  await expect(runAgentWorkflowDefinition(agent, attempt, runAgentInline)).rejects.toMatchObject({ code: "AGENT_INVOCATION_STORE_UNCONFIRMED" })
  expect(saved).toBe(true)
  expect(model.prompts).toEqual([])
  expect(charge).not.toHaveBeenCalled()
})

it("does not dispatch a completed Workflow turn again", async () => {
  const { agent, attempt, model } = workflowTurn({ steps: ["Done.", "Repeated."], store: createMemoryAgentInvocationStore(), tools: {} })
  await runAgentWorkflowDefinition(agent, attempt, runAgentInline)
  await expect(runAgentWorkflowDefinition(agent, attempt, runAgentInline)).resolves.toEqual({})
  expect(model.prompts).toHaveLength(1)
})

const replayRefused = { code: "AGENT_R0696", message: "[vitehub] replay of Agent tool \"lookup\" must be \"safe\" or \"never\"." }

it.each(["Safe", "always", true])("refuses the replay value %j on a Capability tool", async (replay) => {
  const lookup = vi.fn(async () => ({ found: "order-42" }))
  const { agent, attempt, model } = workflowTurn({
    steps: [{ id: "call-1", tool: "lookup" }, "Done."],
    store: createMemoryAgentInvocationStore(),
    tools: { lookup: { execute: lookup, replay: replay as AgentToolDefinition["replay"] } },
  })

  await expect(runAgentWorkflowDefinition(agent, attempt, runAgentInline)).rejects.toMatchObject(replayRefused)
  expect(model.prompts).toEqual([])
  expect(lookup).not.toHaveBeenCalled()
})

it("refuses an unknown replay value on a runAgent() tool when the journal has no step log", async () => {
  const model = scriptedModel([{ id: "call-1", tool: "lookup" }, "Done."])
  const lookup = vi.fn(async () => ({ found: "order-42" }))
  const agent = defineAgent({ driver: { model: model as never }, name: "replayed-turn", runtime: false })

  await expect(runAgent(agent, { prompt: "hello" }, {
    tools: { lookup: { execute: lookup, inputSchema: { properties: {}, type: "object" }, name: "lookup", replay: "always" as AgentToolDefinition["replay"] } },
  })).resolves.toEqual([expect.objectContaining({ cause: expect.objectContaining(replayRefused) }), undefined])
  expect(model.prompts).toEqual([])
  expect(lookup).not.toHaveBeenCalled()
})

it.each(["safe", "never", undefined] as const)("accepts the replay value %j on a tool", async (replay) => {
  const lookup = vi.fn(async () => ({ found: "order-42" }))
  const { agent, attempt, invocations } = workflowTurn({
    steps: [{ id: "call-1", tool: "lookup" }, "Done."],
    store: createMemoryAgentInvocationStore(),
    tools: { lookup: { execute: lookup, replay } },
  })

  await runAgentWorkflowDefinition(agent, attempt, runAgentInline)

  expect(lookup).toHaveBeenCalledOnce()
  await expect(invocations.getByRunId(attempt.id, "replayed-turn")).resolves.toMatchObject({ status: "completed" })
})

it("checkpoints a Cloudflare Agent turn with its native Workflow step", async () => {
  const { agent, attempt } = workflowTurn({ steps: ["Done."], store: createMemoryAgentInvocationStore(), tools: {} })
  const checkpoint = vi.fn(async (_name: string, _options: unknown, run: () => Promise<unknown>) => await run())
  await runAgentWorkflowDefinition(agent, { ...attempt, driver: "cloudflare", step: { do: checkpoint as never, sleep: vi.fn() } }, runAgentInline)
  expect(checkpoint).toHaveBeenCalledWith("run agent turn", { timeout: "29 minutes" }, expect.any(Function))
})
