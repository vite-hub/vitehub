import { expect, it, vi } from "vitest"
import { createRuntimeContext } from "@vite-hub/runtime"

import { createAiSdkAdapter } from "../src/ai-sdk.ts"
import { createAgentStepLog } from "../src/internal/step-log.ts"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"
import type { AgentAdapterRunContext, AgentToolSet } from "../src/types.ts"

type Part = Record<string, unknown>
type ModelStep = string | { tools: string[] } | { parts: Part[], open?: boolean }

const usage = {
  inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
  outputTokens: { reasoning: 0, text: 1, total: 1 },
}
const stopped = { raw: "stop", unified: "stop" }
const calledTools = { raw: "tool_calls", unified: "tool-calls" }
const unconfirmed = { code: "AGENT_INVOCATION_STORE_UNCONFIRMED" }
const toolCall = (id: string): Part => ({ input: "{}", toolCallId: id, toolName: id.split(":")[0], type: "tool-call" })

function streamParts(step: Exclude<ModelStep, { parts: Part[] }>): Part[] {
  if (typeof step === "string") {
    return [
      { type: "stream-start", warnings: [] },
      { id: "reasoning-1", type: "reasoning-start" },
      { delta: "Think.", id: "reasoning-1", providerMetadata: { test: { signature: "signed" } }, type: "reasoning-delta" },
      { id: "reasoning-1", type: "reasoning-end" },
      { id: "text-1", type: "text-start" },
      { delta: step.slice(0, 2), id: "text-1", type: "text-delta" },
      { delta: step.slice(2), id: "text-1", type: "text-delta" },
      { id: "text-1", type: "text-end" },
      { finishReason: stopped, type: "finish", usage },
    ]
  }
  return [{ type: "stream-start", warnings: [] }, ...step.tools.map(toolCall), { finishReason: calledTools, type: "finish", usage }]
}

function scriptedModel(steps: ModelStep[]) {
  const prompts: string[] = []
  const next = (options: { prompt: unknown }) => {
    prompts.push(JSON.stringify(options.prompt))
    return steps[prompts.length - 1]!
  }
  return {
    prompts,
    async doGenerate(options: { prompt: unknown }) {
      const step = next(options)
      return {
        content: typeof step === "string" ? [{ text: step, type: "text" }] : "tools" in step ? step.tools.map(toolCall) : [],
        finishReason: typeof step === "string" ? stopped : calledTools,
        usage,
        warnings: [],
      }
    },
    async doStream(options: { prompt: unknown }) {
      const step = next(options)
      const parts = typeof step === "object" && "parts" in step ? step.parts : streamParts(step)
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part)
            if (!(typeof step === "object" && "open" in step && step.open)) controller.close()
          },
        }),
      }
    },
    modelId: "vitehub-streamed-step-test",
    provider: "test",
    specificationVersion: "v3",
    supportedUrls: {},
  }
}

function attempt(options: { confirm?: (key: string) => boolean, model: ReturnType<typeof scriptedModel>, steps: Map<string, string>, tools?: AgentToolSet }) {
  const stepLog = createAgentStepLog("invocation-1", vi.fn(), async (key, value) => {
    if (options.confirm?.(key) === false || options.steps.has(key)) return false
    options.steps.set(key, value)
    return true
  })
  if (options.steps.size) expect(stepLog.resume(Array.from(options.steps, ([key, value]) => ({ key, value })))).toBe(true)
  const adapter = createAiSdkAdapter({ execution: { workspaceFallback: false }, model: options.model as never })
  const context: AgentAdapterRunContext = {
    context: createAgentInvocationContextStore(),
    input: {},
    invoker: { id: "invoker", kind: "user" },
    messages: [{ id: "message-1", parts: [{ text: "hello", type: "text" }], role: "user" }],
    runtime: createRuntimeContext({ runtime: "unknown" }),
    stepLog,
    tools: options.tools ?? {},
  }
  return {
    generate: async () => await adapter.generate(context) as { text: string },
    async stream() {
      const result = await adapter.stream!(context) as { fullStream: AsyncIterable<{ error?: unknown, text?: string, type: string }> }
      const parts = []
      for await (const part of result.fullStream) parts.push(part)
      return {
        errors: parts.filter(part => part.type === "error").map(part => part.error),
        reasoning: parts.filter(part => part.type === "reasoning-delta").map(part => part.text).join(""),
        text: parts.filter(part => part.type === "text-delta").map(part => part.text).join(""),
      }
    },
  }
}

function tool(name: string, execute: () => Promise<unknown>, replay?: "safe"): AgentToolSet {
  return { [name]: { execute, inputSchema: { properties: {}, type: "object" }, name, replay } }
}

it("records each streamed model call as a step and replays the steps as streams without a model call", async () => {
  const steps = new Map<string, string>()
  const lookup = vi.fn(async () => ({ found: "order-42" }))
  const first = scriptedModel([{ tools: ["lookup:1"] }, "Done."])

  await expect(attempt({ model: first, steps, tools: tool("lookup", lookup) }).stream()).resolves.toEqual({ errors: [], reasoning: "Think.", text: "Done." })

  expect([...steps.keys()]).toEqual(["begin", "model:0", "tool-start:0:lookup:1", "tool-end:0:lookup:1", "model:1"])
  expect(JSON.parse(steps.get("model:1")!)).toMatchObject({
    content: [{ providerMetadata: { test: { signature: "signed" } }, text: "Think.", type: "reasoning" }, { text: "Done.", type: "text" }],
    finishReason: stopped,
  })

  const retry = scriptedModel([])
  await expect(attempt({ model: retry, steps, tools: tool("lookup", lookup) }).stream()).resolves.toEqual({ errors: [], reasoning: "Think.", text: "Done." })

  expect(retry.prompts).toHaveLength(0)
  expect(lookup).toHaveBeenCalledOnce()
})

it("continues a streamed turn after its last recorded step", async () => {
  const steps = new Map<string, string>()
  const lookup = vi.fn(async () => ({ found: "order-42" }))
  const charge = vi.fn(async () => ({ charged: true }))
  const tools = { ...tool("lookup", lookup, "safe"), ...tool("charge", charge) }
  await expect(attempt({ confirm: key => !key.startsWith("tool-end:0:charge") && key !== "model:1", model: scriptedModel([{ tools: ["lookup:1", "charge:1"] }, "Lost."]), steps, tools }).stream()).rejects.toMatchObject(unconfirmed)
  expect([...steps.keys()]).toEqual(["begin", "model:0", "tool-start:0:lookup:1", "tool-start:0:charge:1", "tool-end:0:lookup:1"])

  const retry = scriptedModel(["Done."])
  await expect(attempt({ model: retry, steps, tools }).stream()).resolves.toMatchObject({ errors: [], text: "Done." })

  expect(retry.prompts).toHaveLength(1)
  expect(retry.prompts[0]).toContain("order-42")
  expect(retry.prompts[0]).toContain("AGENT_TOOL_CALL_INTERRUPTED")
  expect(lookup).toHaveBeenCalledOnce()
  expect(charge).toHaveBeenCalledOnce()
})

it("replays a streamed step in a generate call and a generated step in a streamed call", async () => {
  const streamed = new Map<string, string>()
  await attempt({ model: scriptedModel(["Done."]), steps: streamed }).stream()
  const generated = new Map<string, string>()
  await attempt({ model: scriptedModel(["Done."]), steps: generated }).generate()
  const retry = scriptedModel([])

  await expect(attempt({ model: retry, steps: streamed }).generate()).resolves.toMatchObject({ text: "Done." })
  await expect(attempt({ model: retry, steps: generated }).stream()).resolves.toMatchObject({ errors: [], text: "Done." })

  expect(retry.prompts).toHaveLength(0)
})

it("records no step for a stream that closed before its last part", async () => {
  const steps = new Map<string, string>()

  await attempt({ model: scriptedModel([{ parts: [{ id: "text-1", type: "text-start" }, { delta: "Do", id: "text-1", type: "text-delta" }] }]), steps }).stream().catch(() => {})

  expect([...steps.keys()]).toEqual(["begin"])
})

it("ends the log at an error part, so that no retry continues from it", async () => {
  const steps = new Map<string, string>()
  const charge = vi.fn(async () => ({ charged: true }))
  const parts = [{ error: new Error("The provider stopped."), type: "error" }, toolCall("charge:1"), { finishReason: calledTools, type: "finish", usage }]

  await attempt({ model: scriptedModel([{ parts }, "Done."]), steps, tools: tool("charge", charge) }).stream().catch(() => {})

  expect([...steps.keys()]).toEqual(["begin", "incomplete"])
  expect(createAgentStepLog("invocation-1", vi.fn(), async () => true).resume(Array.from(steps, ([key, value]) => ({ key, value })))).toBe(false)
})

it("starts no tool of a streamed model call before its stream ends", async () => {
  const steps = new Map<string, string>()
  const charge = vi.fn(async () => ({ charged: true }))

  void attempt({ model: scriptedModel([{ open: true, parts: [toolCall("charge:1")] }]), steps, tools: tool("charge", charge) }).stream().catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 50))

  expect(charge).not.toHaveBeenCalled()
  expect([...steps.keys()]).toEqual(["begin"])
})

it("fails the streamed call when the store does not confirm its model step", async () => {
  const steps = new Map<string, string>()
  const charge = vi.fn(async () => ({ charged: true }))
  const model = scriptedModel([{ tools: ["charge:1"] }, "Done."])

  await expect(attempt({ confirm: key => !key.startsWith("model:"), model, steps, tools: tool("charge", charge) }).stream()).rejects.toMatchObject(unconfirmed)

  expect(model.prompts).toHaveLength(1)
  expect(charge).not.toHaveBeenCalled()
  expect([...steps.keys()]).toEqual(["begin"])
})

it("records a streamed call under the key of the call that the AI SDK tried again", async () => {
  const steps = new Map<string, string>()
  const model = scriptedModel(["Done."])
  const doStream = model.doStream
  const { APICallError } = await import("ai")
  model.doStream = vi.fn(doStream).mockRejectedValueOnce(new APICallError({ isRetryable: true, message: "Busy.", requestBodyValues: {}, url: "https://example.com" }))

  await expect(attempt({ model, steps }).stream()).resolves.toMatchObject({ errors: [], text: "Done." })

  expect(model.doStream).toHaveBeenCalledTimes(2)
  expect([...steps.keys()]).toEqual(["begin", "model:0"])
})

it("replays the final generated step after the AI SDK retried the provider", async () => {
  const steps = new Map<string, string>()
  const model = scriptedModel(["Done."])
  const { APICallError } = await import("ai")
  model.doGenerate = vi.fn(model.doGenerate).mockRejectedValueOnce(new APICallError({ isRetryable: true, message: "Busy.", requestBodyValues: {}, url: "https://example.com" }))

  await expect(attempt({ model, steps }).generate()).resolves.toMatchObject({ text: "Done." })
  expect(model.doGenerate).toHaveBeenCalledTimes(2)
  expect([...steps.keys()]).toEqual(["begin", "model:0"])

  const retry = scriptedModel([])
  await expect(attempt({ model: retry, steps }).generate()).resolves.toMatchObject({ text: "Done." })
  expect(retry.prompts).toHaveLength(0)
})

it("replays plain tool results without a reviver and restores escaped date tags", async () => {
  const retry = createAgentStepLog("turn", vi.fn(), async () => false)
  const output = [{ id: 1, items: [true, null, "text"] }]
  const plain = JSON.stringify({ output })
  const timestamp = "2026-01-01T00:00:00.000Z"
  expect(retry.resume([
    { key: "begin", value: "1" },
    { key: "tool-end:-1:list", value: plain },
    { key: "tool-end:-1:date", value: `{"output":[{"\\u0024vitehub.date":"${timestamp}"}]}` },
  ])).toBe(true)
  await retry.begin("model")
  const parse = vi.spyOn(JSON, "parse")
  try {
    expect(retry.toolCall("list", true)?.replay?.()).toEqual(output)
    expect(parse).toHaveBeenCalledWith(plain)
  } finally {
    parse.mockRestore()
  }
  expect(retry.toolCall("date", true)?.replay?.()).toEqual([new Date(timestamp)])
})

it("replays a binary view and a tool result exactly at the UTF-8 byte limit", async () => {
  const steps: { key: string, value: string }[] = []
  const log = createAgentStepLog("turn", vi.fn(), async (key, value) => {
    steps.push({ key, value })
    return true
  })
  await log.begin("model")
  const bytes = Uint8Array.from({ length: 33_000 }, (_, i) => i % 256).subarray(1, 32_999)
  const text = "界".repeat((1_048_576 - JSON.stringify({ output: "" }).length) / 3)
  await log.toolCall("image", true)!.finish(bytes)
  await log.toolCall("text", true)!.finish(text)

  const retry = createAgentStepLog("turn", vi.fn(), async () => false)
  expect(retry.resume(steps)).toBe(true)
  await retry.begin("model")
  expect(retry.toolCall("image", true)?.replay?.()).toEqual(bytes)
  expect(retry.toolCall("text", true)?.replay?.()).toBe(text)
})

it("rejects malformed binary data in a completed tool call without rerunning it", async () => {
  const retry = createAgentStepLog("turn", vi.fn(), async () => false)
  expect(retry.resume([
    { key: "begin", value: "1" },
    { key: "tool-end:-1:image", value: JSON.stringify({ output: { "$vitehub.bytes": "%%%" } }) },
  ])).toBe(true)
  await retry.begin("model")
  expect(retry.toolCall("image", true)?.replay).toThrow(expect.objectContaining({ name: "InvalidCharacterError" }))
})

it("refuses a tool result one UTF-8 byte over the limit", async () => {
  const steps = new Map<string, string>()
  const report = vi.fn()
  const log = createAgentStepLog("turn", report, async (key, value) => {
    steps.set(key, value)
    return true
  })
  await log.begin("model")
  await log.toolCall("text", true)!.finish(`a${"界".repeat((1_048_576 - JSON.stringify({ output: "" }).length) / 3)}`)
  expect(report).toHaveBeenCalledWith("oversized")
  expect([...steps.keys()]).toEqual(["begin", "incomplete"])
})

it.each([["1", false], ["safe", false], ["never", true]])("treats a safe call that a %j start marker left interrupted as blocked: %s", async (marker, blocked) => {
  const stepLog = createAgentStepLog("invocation-1", vi.fn(), async () => true)
  expect(stepLog.resume([
    { key: "begin", value: "1" },
    { key: "model:0", value: JSON.stringify({ content: [], finishReason: { raw: "tool_calls", unified: "tool-calls" } }) },
    { key: "tool-start:0:call-1", value: marker },
  ])).toBe(true)
  await stepLog.begin("definition")
  await stepLog.middleware.wrapGenerate!({ doGenerate: vi.fn() } as never)
  expect(stepLog.toolCall("call-1", true)?.blocked).toBe(blocked)
  expect(stepLog.toolCall("call-1", false)?.blocked).toBe(true)
})

it("does not record a tool call repair before its streamed model step", async () => {
  const steps = new Map<string, string>()
  const stepLog = createAgentStepLog("invocation-1", vi.fn(), async (key, value) => {
    steps.set(key, value)
    return true
  })
  await stepLog.begin("definition")
  await stepLog.middleware.wrapStream!({ doStream: async () => ({ stream: new ReadableStream() }) } as never)
  await expect(stepLog.repair("call-1", async () => "repaired")).resolves.toBe("repaired")
  expect([...steps.keys()]).toEqual(["begin"])
})
