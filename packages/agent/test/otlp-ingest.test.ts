import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"

import { applyAgentInvocationStoreUpdate } from "../src/invocations.ts"
import { ingestOtlpTraces } from "../src/index.ts"
import { parseOtlpTraces } from "../src/otlp/parse.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/server.ts"
import { agentTraceSummary } from "../src/traces.ts"
import { agentUsageRow, invocationUsage } from "../src/usage.ts"

const capture = readFileSync(new URL("./fixtures/otlp/claude-code.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean)
const traceId = "0af7651916cd43dd8448eb211c80319c"

type Attribute = Record<string, boolean | number | string>

function anyValue(value: boolean | number | string | string[]) {
  if (Array.isArray(value)) return { arrayValue: { values: value.map(item => ({ stringValue: item })) } }
  if (typeof value === "boolean") return { boolValue: value }
  if (typeof value === "number") return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value }
  return { stringValue: value }
}

function span(input: { attributes?: Record<string, boolean | number | string | string[]>, end?: number, name: string, parent?: string, spanId: string, start?: number, status?: { code: number, message?: string }, traceId?: string }) {
  return {
    attributes: Object.entries(input.attributes ?? {}).map(([key, value]) => ({ key, value: anyValue(value) })),
    endTimeUnixNano: String(BigInt(input.end ?? 2000) * 1_000_000n + 1_700_000_000_000_000_000n),
    name: input.name,
    ...(input.parent ? { parentSpanId: input.parent } : {}),
    spanId: input.spanId,
    startTimeUnixNano: String(BigInt(input.start ?? 1000) * 1_000_000n + 1_700_000_000_000_000_000n),
    ...(input.status ? { status: input.status } : {}),
    traceId: input.traceId ?? traceId,
  }
}

function payload(spans: ReturnType<typeof span>[], resource: Attribute = { "service.name": "demo" }) {
  return {
    resourceSpans: [{
      resource: { attributes: Object.entries(resource).map(([key, value]) => ({ key, value: anyValue(value) })) },
      scopeSpans: [{ spans }],
    }],
  }
}

const readRun = async (store: ReturnType<typeof createMemoryAgentInvocationStore>, id: string) => {
  const record = await store.get(id)
  if (!record) throw new Error(`missing run ${id}`)
  return record
}

describe("ingestOtlpTraces", () => {
  it("replays a Claude Code capture into one run per trace without duplicates or identity", async () => {
    const store = createMemoryAgentInvocationStore()
    const bodies = capture
    const results = []
    for (const body of bodies) results.push(await ingestOtlpTraces(store, body))
    expect(results.every(result => result.ok)).toBe(true)
    const runIds = [...new Set(results.flatMap(result => result.ok ? result.runIds : []))]
    expect(runIds).toHaveLength(3)
    expect(runIds.every(id => id.startsWith("otlp_"))).toBe(true)

    const records = await Promise.all(runIds.map(id => readRun(store, id)))
    const counts = records.map(record => record.observations.length)
    for (const record of records) {
      expect(record.origin).toBe("otlp")
      expect(record.threadId).toBeTruthy()
    }
    const names = new Set(records.flatMap(record => record.observations.map(item => item.name)))
    expect(names).toContain("agent.invocation.start")
    expect(names).toContain("agent.model.call.finish")
    expect(names).toContain("agent.tool.finish")
    expect(names).toContain("agent.approval.decision")
    const chats = records.flatMap(record => record.observations).filter(item => item.name === "agent.model.call.finish")
    expect(chats.some(item => typeof item.attributes?.["gen_ai.usage.input_tokens"] === "number")).toBe(true)
    expect(chats.some(item => typeof item.attributes?.["gen_ai.request.model"] === "string")).toBe(true)

    for (const body of bodies) expect(await ingestOtlpTraces(store, body)).toMatchObject({ addedRuns: 0, addedSpans: 0 })
    const again = await Promise.all(runIds.map(id => readRun(store, id)))
    expect(again.map(record => record.observations.length)).toEqual(counts)

    const split = again.find(record => record.id.startsWith("otlp_94f8f2"))
    if (!split) throw new Error("Missing split trace")
    expect(invocationUsage(split)?.calls).toHaveLength(3)
    expect(invocationUsage(split)?.inputTokens).toBe(59597)

    const stored = JSON.stringify(again)
    for (const forbidden of ["user.email", "user.id", "user.account_uuid", "organization.id", "user_prompt", "full_command"]) {
      expect(stored).not.toContain(forbidden)
    }
  })

  it("merges the time range and a failed root when the child arrives first", async () => {
    const store = createMemoryAgentInvocationStore()
    const root = "00000000000000a1"
    const child = span({ end: 6000, name: "chat", parent: root, spanId: "00000000000000a2" })
    expect(await ingestOtlpTraces(store, payload([child]))).toMatchObject({ addedRuns: 1, addedSpans: 1 })
    const parent = span({ attributes: { "gen_ai.operation.name": "invoke_agent", "gen_ai.conversation.id": "root-session" }, end: 5000, name: "invoke_agent support", spanId: root, start: 500, status: { code: 2 } })
    expect(await ingestOtlpTraces(store, payload([child, parent], { "service.name": "root-service" }))).toMatchObject({ acceptedSpans: 2, addedRuns: 0, addedSpans: 1 })
    const run = await readRun(store, `otlp_${traceId}`)
    expect(run.status).toBe("failed")
    expect(run.agentName).toBe("root-service")
    expect(run.threadId).toBe("root-session")
    expect(Date.parse(run.completedAt!) - Date.parse(run.startedAt!)).toBe(5500)
    expect(agentTraceSummary(run, []).durationMs).toBe(5500)
  })

  it("reads legacy model attributes before and after replay", async () => {
    const store = createMemoryAgentInvocationStore()
    const batch = payload([span({ name: "ai.generateText.doGenerate", spanId: "00000000000000b2", attributes: { "ai.model.id": "small", "ai.usage.inputTokens": 12, "ai.usage.outputTokens": 5 } })])
    await ingestOtlpTraces(store, batch)
    const { cursor: _cursor, ...record } = await readRun(store, `otlp_${traceId}`)
    for (const event of record.observations) delete event.attributes?.["usage.record"]
    const legacy = createMemoryAgentInvocationStore()
    await legacy.create(record)
    expect(invocationUsage(record)?.totalTokens).toBe(17)
    await ingestOtlpTraces(legacy, batch)
    expect(invocationUsage(await readRun(legacy, record.id))).toMatchObject({ totalTokens: 17, calls: [{ model: "small" }] })
  })

  it.each([true, false])("uses the full trace interval and keeps partial calls with root first: %s", async (rootFirst) => {
    const store = createMemoryAgentInvocationStore()
    const root = payload([span({ name: "ai.generateText", spanId: "00000000000000b1", start: 0, end: 5000 })], { "service.name": " writer " })
    const calls = payload([
      span({ name: "ai.generateText.doGenerate", spanId: "00000000000000b2", attributes: { "ai.usage.inputTokens": 12, "ai.usage.outputTokens": 5 } }),
      span({ name: "ai.generateText.doGenerate", spanId: "00000000000000b3", attributes: { "ai.model.id": "small", "ai.usage.inputTokens": 7 } }),
    ])
    for (const batch of rootFirst ? [root, calls] : [calls, root]) await ingestOtlpTraces(store, batch)
    const record = await readRun(store, `otlp_${traceId}`)
    expect(record.agentName).toBe("writer")
    expect(record.startedAt).toBe(new Date(1_700_000_000_000).toISOString())
    expect(record.completedAt).toBe(new Date(1_700_000_005_000).toISOString())
    const row = agentUsageRow(record)
    expect(row.incomplete).toBe(true)
    expect(row.usage?.inputTokens).toBe(19)
    expect(row.usage?.totalTokens).toBeUndefined()
    expect(row.usage?.calls?.some(call => call.model === "small")).toBe(true)
  })

  it.each([true, false])("uses the root name for the pi fallback when root arrives first: %s", async (rootFirst) => {
    const store = createMemoryAgentInvocationStore()
    const root = payload([span({ name: "invoke_agent writer", spanId: "00000000000000b1", attributes: { "gen_ai.operation.name": "invoke_agent" } })], { "service.name": " writer " })
    const child = payload([span({ name: "chat", spanId: "00000000000000b2", attributes: { "gen_ai.operation.name": "chat" } })], { "service.name": "pi" })
    for (const batch of rootFirst ? [root, child] : [child, root]) await ingestOtlpTraces(store, batch)
    expect(await readRun(store, `otlp_${traceId}`)).toMatchObject({ agentName: "writer", annotations: { "otlp.harness": "otlp" } })
  })

  it("fills an unnamed root from a later model export", async () => {
    const store = createMemoryAgentInvocationStore()
    await ingestOtlpTraces(store, payload([span({ name: "ai.generateText", spanId: "00000000000000b1" })], {}))
    await ingestOtlpTraces(store, payload([span({ name: "ai.generateText.doGenerate", spanId: "00000000000000b2", attributes: { "session.id": "later" } })]))
    expect(await readRun(store, `otlp_${traceId}`)).toMatchObject({ agentName: "demo", threadId: "later" })
  })

  it.each([true, false])("keeps known usage when a failed root arrives first: %s", async (rootFirst) => {
    const store = createMemoryAgentInvocationStore()
    const root = payload([span({ name: "ai.generateText", attributes: { "gen_ai.agent.name": " writer " }, spanId: "00000000000000b1", status: { code: 2 } })])
    const chat = payload([span({
      attributes: { "ai.usage.inputTokens": 12, "ai.usage.outputTokens": 5 },
      name: "ai.generateText.doGenerate",
      spanId: "00000000000000b2",
    })])
    if (rootFirst) await ingestOtlpTraces(store, root)
    await ingestOtlpTraces(store, chat)
    const read = async () => agentUsageRow(await readRun(store, `otlp_${traceId}`))
    expect((await read()).usage?.totalTokens).toBe(17)
    if (!rootFirst) await ingestOtlpTraces(store, root)
    await ingestOtlpTraces(store, chat)
    expect(await read()).toMatchObject({ agentName: "writer", status: "failed", incomplete: true, usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17 } })

    const legacy = createMemoryAgentInvocationStore()
    const record = await readRun(store, `otlp_${traceId}`)
    for (const appendObservation of record.observations) {
      expect(applyAgentInvocationStoreUpdate(record, { appendObservation, otlpHarness: "ai-sdk", timestamp: appendObservation.timestamp })).toBe(record)
    }
    await legacy.create({ ...record, agentName: "demo", annotations: {}, status: "completed", updatedAt: "2099-01-01T00:00:00.000Z" })
    expect(await ingestOtlpTraces(legacy, root)).toMatchObject({ addedRuns: 0, addedSpans: 0 })
    const replay = await readRun(legacy, record.id)
    expect(replay).toMatchObject({ agentName: "writer", annotations: { "otlp.harness": "ai-sdk" }, status: "failed" })
    expect(replay.completedAt).toBe(record.completedAt)
    expect(replay.observations).toHaveLength(record.observations.length)
  })

  it("matches individual appends when a large retry mixes old, new and repeated observations", async () => {
    const store = createMemoryAgentInvocationStore()
    await ingestOtlpTraces(store, payload([span({ name: "ai.generateText", spanId: "00000000000000b1" })]))
    const record = await readRun(store, `otlp_${traceId}`)
    const root = record.observations[0]!
    const retry = { ...root, attributes: { ...root.attributes, "gen_ai.agent.name": "writer" } }
    const fresh = Array.from({ length: 32 }, (_, index) => ({
      ...root,
      attributes: { ...root.attributes, "vitehub.observation.id": `extra-${index}` },
    }))
    const appendObservations = [retry, ...fresh, ...fresh, retry]
    const timestamp = root.timestamp
    const expected = appendObservations.reduce((current, appendObservation) =>
      applyAgentInvocationStoreUpdate(current, { appendObservation, otlpHarness: "ai-sdk", timestamp }), record)
    const result = applyAgentInvocationStoreUpdate(record, { appendObservations, otlpHarness: "ai-sdk", timestamp })
    expect(result).toEqual(expected)
    expect(result.agentName).toBe("writer")
    expect(result.observations).toHaveLength(record.observations.length + fresh.length)
  })

  it("normalizes GenAI semantic convention spans", async () => {
    const store = createMemoryAgentInvocationStore()
    const result = await ingestOtlpTraces(store, JSON.stringify(payload([
      span({ attributes: { "gen_ai.agent.name": "support", "gen_ai.conversation.id": "conv-1", "gen_ai.operation.name": "invoke_agent" }, end: 5000, name: "invoke_agent support", spanId: "00000000000000a1", start: 1000 }),
      span({
        attributes: {
          "gen_ai.operation.name": "chat",
          "gen_ai.provider.name": "openai",
          "gen_ai.request.model": "gpt-x",
          "gen_ai.response.finish_reasons": ["stop"],
          "gen_ai.usage.cache_creation.input_tokens": 2,
          "gen_ai.usage.cache_read.input_tokens": 3,
          "gen_ai.usage.input_tokens": 10,
          "gen_ai.usage.output_tokens": 4,
        },
        end: 3000,
        name: "chat gpt-x",
        parent: "00000000000000a1",
        spanId: "00000000000000a2",
        start: 1500,
      }),
      span({ attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.call.id": "call-1", "gen_ai.tool.name": "lookup" }, end: 4000, name: "execute_tool lookup", parent: "00000000000000a1", spanId: "00000000000000a3", start: 3100 }),
    ])))
    expect(result).toMatchObject({ acceptedSpans: 3, ok: true, rejectedSpans: 0, runIds: [`otlp_${traceId}`] })
    const record = await readRun(store, `otlp_${traceId}`)
    expect(record).toMatchObject({ agentName: "support", origin: "otlp", status: "completed", threadId: "conv-1" })
    const chat = record.observations.find(item => item.name === "agent.model.call.finish")
    expect(chat?.attributes).toMatchObject({
      "gen_ai.provider.name": "openai",
      "gen_ai.request.model": "gpt-x",
      "gen_ai.response.finish_reasons": ["stop"],
      "gen_ai.usage.cache_creation.input_tokens": 2,
      "gen_ai.usage.cache_read.input_tokens": 3,
      "gen_ai.usage.input_tokens": 10,
      "gen_ai.usage.output_tokens": 4,
    })
    expect(record.observations.find(item => item.name === "agent.tool.finish")?.attributes).toMatchObject({ "gen_ai.tool.call.id": "call-1", "gen_ai.tool.name": "lookup" })
    expect(record.annotations).toEqual({ "otlp.harness": "otlp" })
    expect(invocationUsage(record)).toMatchObject({ cachedInputTokens: 3, calls: [{ model: "gpt-x" }], inputTokens: 10, outputTokens: 4, totalTokens: 14 })
  })

  it("names the harness from span names and the Agent name", async () => {
    const store = createMemoryAgentInvocationStore()
    const harness = async (id: string, name: string, attributes: Record<string, string> = {}) => {
      await ingestOtlpTraces(store, JSON.stringify(payload([span({ attributes, name, spanId: name === "ai.streamText" ? "00000000000000b2" : "00000000000000b1", traceId: id })], { "service.name": attributes["gen_ai.agent.name"] ?? "demo" })))
      return (await readRun(store, `otlp_${id}`)).annotations?.["otlp.harness"]
    }
    expect(await harness("1".repeat(32), "claude_code.interaction")).toBe("claude-code")
    expect(await harness("5".repeat(32), "invoke_agent")).toBe("otlp")
    expect(await harness("5".repeat(32), "ai.streamText")).toBe("ai-sdk")
    expect(await harness("5".repeat(32), "invoke_agent")).toBe("ai-sdk")
    expect(await harness("2".repeat(32), "ai.streamText")).toBe("ai-sdk")
    expect(await harness("2".repeat(32), "invoke_agent")).toBe("ai-sdk")
    expect(await harness("3".repeat(32), "invoke_agent pi", { "gen_ai.agent.name": "pi", "gen_ai.operation.name": "invoke_agent" })).toBe("pi")
    expect(await harness("4".repeat(32), "invoke_agent", { "gen_ai.operation.name": "invoke_agent" })).toBe("otlp")
  })

  it("normalizes AI SDK spans and keeps unknown spans as other steps", async () => {
    const store = createMemoryAgentInvocationStore()
    await ingestOtlpTraces(store, payload([
      span({ attributes: { "ai.telemetry.functionId": "writer" }, end: 5000, name: "ai.generateText", spanId: "00000000000000b1" }),
      span({
        attributes: { "ai.model.id": "claude-x", "ai.model.provider": "anthropic", "ai.response.finishReason": "stop", "ai.usage.inputTokens": 12, "ai.usage.outputTokens": 5 },
        name: "ai.generateText.doGenerate",
        parent: "00000000000000b1",
        spanId: "00000000000000b2",
      }),
      span({ attributes: { "ai.toolCall.id": "t1", "ai.toolCall.name": "search" }, name: "ai.toolCall", parent: "00000000000000b1", spanId: "00000000000000b3" }),
      span({ name: "memory.recall", parent: "00000000000000b1", spanId: "00000000000000b4" }),
    ]))
    const record = await readRun(store, `otlp_${traceId}`)
    expect(record.agentName).toBe("writer")
    expect(record.observations.find(item => item.name === "agent.model.call.finish")?.attributes).toMatchObject({
      "gen_ai.provider.name": "anthropic",
      "gen_ai.request.model": "claude-x",
      "gen_ai.response.finish_reasons": ["stop"],
      "gen_ai.usage.input_tokens": 12,
      "gen_ai.usage.output_tokens": 5,
    })
    expect(record.observations.find(item => item.name === "agent.tool.finish")?.attributes).toMatchObject({ "gen_ai.tool.name": "search" })
    expect(record.observations.find(item => item.name === "agent.step.finish")?.attributes).toMatchObject({ "otlp.span.name": "memory.recall" })
  })

  it("treats span and operation names that match Object.prototype members as unknown spans", async () => {
    const store = createMemoryAgentInvocationStore()
    const result = await ingestOtlpTraces(store, payload([
      span({ name: "constructor", spanId: "00000000000000c1" }),
      span({ attributes: { "gen_ai.operation.name": "toString" }, name: "lookup", spanId: "00000000000000c2" }),
    ]))
    expect(result).toMatchObject({ acceptedSpans: 2, ok: true, rejectedSpans: 0 })
    const record = await readRun(store, `otlp_${traceId}`)
    const steps = record.observations.filter(item => item.name === "agent.step.finish")
    expect(steps.map(item => item.attributes?.["otlp.span.name"])).toEqual(["constructor", "lookup"])
  })

  it("normalizes eve step and approval spans", async () => {
    const store = createMemoryAgentInvocationStore()
    await ingestOtlpTraces(store, payload([
      span({ attributes: { "gen_ai.operation.name": "invoke_agent" }, end: 5000, name: "invoke_agent eve", spanId: "00000000000000c1" }),
      span({ attributes: { "gen_ai.request.model": "m", "gen_ai.usage.input_tokens": 1 }, name: "agent.step", parent: "00000000000000c1", spanId: "00000000000000c2" }),
      span({ attributes: { "approval.decision": "approved" }, name: "agent.approval", parent: "00000000000000c1", spanId: "00000000000000c3" }),
      span({ name: "invoke_workflow", parent: "00000000000000c1", spanId: "00000000000000c4" }),
    ]))
    const record = await readRun(store, `otlp_${traceId}`)
    const names = record.observations.map(item => item.name)
    expect(names).toContain("agent.model.call.finish")
    expect(names).toContain("agent.approval.decision")
    expect(record.observations.find(item => item.name === "agent.approval.decision")?.attributes).toMatchObject({ "approval.decision": "approved" })
    expect(names).toContain("agent.step.finish")
  })

  it("marks the run failed when the root span errors and caps the message", async () => {
    const store = createMemoryAgentInvocationStore()
    await ingestOtlpTraces(store, payload([
      span({ attributes: { "gen_ai.operation.name": "invoke_agent" }, name: "invoke_agent", spanId: "00000000000000d1", status: { code: 2, message: "x".repeat(900) } }),
    ]))
    const record = await readRun(store, `otlp_${traceId}`)
    expect(record.status).toBe("failed")
    const error = record.observations.find(item => item.name === "agent.invocation.error")
    expect(String(error?.attributes?.["error.message"])).toHaveLength(500)

    const full = createMemoryAgentInvocationStore()
    await ingestOtlpTraces(full, payload([
      span({ attributes: { "gen_ai.operation.name": "invoke_agent" }, name: "invoke_agent", spanId: "00000000000000d1", status: { code: 2, message: "x".repeat(900) } }),
    ]), { content: { errors: true } })
    const unbounded = (await readRun(full, `otlp_${traceId}`)).observations.find(item => item.name === "agent.invocation.error")
    expect(String(unbounded?.attributes?.["error.message"]).length).toBeGreaterThan(500)
  })

  it("keeps content out unless a category allows it", async () => {
    const attributes = {
      "gen_ai.input.messages": "hello there",
      "gen_ai.operation.name": "chat",
      "gen_ai.output.messages": "general reply",
      "gen_ai.system_instructions": "be terse",
      "gen_ai.tool.call.arguments": "tool args",
    }
    const spans = () => payload([span({ attributes, name: "chat m", spanId: "00000000000000e1" })])
    const off = createMemoryAgentInvocationStore()
    await ingestOtlpTraces(off, spans())
    const offText = JSON.stringify(await readRun(off, `otlp_${traceId}`))
    for (const secret of ["hello there", "general reply", "be terse", "tool args"]) expect(offText).not.toContain(secret)

    const messages = createMemoryAgentInvocationStore()
    await ingestOtlpTraces(messages, spans(), { content: { messages: true } })
    const text = JSON.stringify(await readRun(messages, `otlp_${traceId}`))
    expect(text).toContain("hello there")
    expect(text).toContain("general reply")
    expect(text).not.toContain("be terse")
    expect(text).not.toContain("tool args")
  })

  it("dedupes repeated span ids inside one payload", async () => {
    const store = createMemoryAgentInvocationStore()
    const repeated = span({ name: "chat m", spanId: "00000000000000f1" })
    const result = await ingestOtlpTraces(store, payload([repeated, repeated]))
    expect(result).toMatchObject({ acceptedSpans: 1, ok: true })
    expect((await readRun(store, `otlp_${traceId}`)).observations).toHaveLength(2)
  })

  it("normalizes OTLP hex IDs before grouping traces and deduplicating spans", async () => {
    const store = createMemoryAgentInvocationStore()
    const result = await ingestOtlpTraces(store, payload([
      span({ name: "root", spanId: "aaaaaaaaaaaaaaaa" }),
      span({ name: "root", spanId: "AAAAAAAAAAAAAAAA", traceId: traceId.toUpperCase() }),
      span({ name: "child", parent: "AAAAAAAAAAAAAAAA", spanId: "Bb".repeat(8), traceId: traceId.toUpperCase() }),
    ]))
    expect(result).toMatchObject({ acceptedSpans: 2, ok: true, rejectedSpans: 0, runIds: [`otlp_${traceId}`] })
    const run = await readRun(store, `otlp_${traceId}`)
    const child = run.observations.find(item => item.attributes?.["otlp.span.id"] === "bbbbbbbbbbbbbbbb")
    expect(child?.attributes?.["otlp.span.parent_id"]).toBe("aaaaaaaaaaaaaaaa")
  })

  it("rejects malformed payloads and spans past the limits", async () => {
    const store = createMemoryAgentInvocationStore()
    expect(await ingestOtlpTraces(store, "{not json")).toMatchObject({ code: "invalid-json", ok: false })
    expect(await ingestOtlpTraces(store, "[]")).toMatchObject({ code: "invalid-payload", ok: false })
    expect(await ingestOtlpTraces(store, "x".repeat(4 * 1024 * 1024 + 1))).toMatchObject({ code: "payload-too-large", ok: false })

    const many = Array.from({ length: 513 }, (_, index) => span({ name: "s", spanId: index.toString(16).padStart(16, "0") }))
    expect(await ingestOtlpTraces(store, payload(many))).toMatchObject({ code: "too-many-spans", ok: false })

    const invalid = payload([
      span({ name: "bad trace", spanId: "00000000000000aa", traceId: "0".repeat(32) }),
      span({ name: "short trace", spanId: "00000000000000ab", traceId: "abc" }),
      span({ name: "bad span", spanId: "xyz" }),
      span({ name: "good", spanId: "00000000000000ac" }),
    ])
    expect(await ingestOtlpTraces(store, invalid)).toMatchObject({ acceptedSpans: 1, ok: true, rejectedSpans: 3 })
  })

  it("bounds attribute counts and string lengths", async () => {
    const store = createMemoryAgentInvocationStore()
    const attributes = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`extra.${index}`, "v"]))
    await ingestOtlpTraces(store, payload([
      span({ attributes: { ...attributes, "gen_ai.request.model": "m".repeat(100_000), "gen_ai.operation.name": "chat" }, name: "chat", spanId: "0000000000000101" }),
    ]))
    const chat = (await readRun(store, `otlp_${traceId}`)).observations.find(item => item.name === "agent.model.call.finish")
    expect(String(chat?.attributes?.["gen_ai.request.model"] ?? "").length).toBeLessThanOrEqual(64 * 1024)
  })
  it("rejects oversized Uint8Array payloads before decoding or re-encoding", () => {
    const decodeSpy = vi.spyOn(TextDecoder.prototype, "decode")
    const encodeSpy = vi.spyOn(TextEncoder.prototype, "encode")
    try {
      const oversized = new Uint8Array(4 * 1024 * 1024 + 1)
      expect(parseOtlpTraces(oversized)).toMatchObject({ code: "payload-too-large", ok: false })
      expect(decodeSpy).not.toHaveBeenCalled()
      expect(encodeSpy).not.toHaveBeenCalled()
    }
    finally {
      decodeSpy.mockRestore()
      encodeSpy.mockRestore()
    }
  })

  it("ingests multiple traces concurrently while preserving runIds order", async () => {
    const base = createMemoryAgentInvocationStore()
    let inFlight = 0
    let maxInFlight = 0
    const store = {
      ...base,
      async create(record: Parameters<typeof base.create>[0]) {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise(resolve => setTimeout(resolve, 5))
        inFlight -= 1
        return await base.create(record)
      },
    }
    const traceIds = Array.from({ length: 12 }, (_, index) => (index + 1).toString(16).padStart(32, "0"))
    const spans = traceIds.map((id, index) => span({ name: `trace-${index}`, spanId: (index + 1).toString(16).padStart(16, "0"), traceId: id }))
    const result = await ingestOtlpTraces(store, payload(spans))
    expect(result).toMatchObject({ acceptedSpans: 12, addedRuns: 12, addedSpans: 12, ok: true, runIds: traceIds.map(id => `otlp_${id}`) })
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
  })
})

describe("ingestOtlpTraces with a journal", () => {
  it("writes into the store of an Agent journal and honours maxSpans", async () => {
    const journal = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const spans = [span({ attributes: { "gen_ai.operation.name": "invoke_agent" }, name: "agent", spanId: "00f067aa0ba902b7" }), span({ name: "chat", parent: "00f067aa0ba902b7", spanId: "00f067aa0ba902b8" })]
    expect(await ingestOtlpTraces(journal, payload(spans), { maxSpans: 1 })).toMatchObject({ code: "too-many-spans", ok: false })
    expect(await ingestOtlpTraces(journal, payload(spans))).toMatchObject({ acceptedSpans: 2, ok: true })
    expect((await journal.get(`otlp_${traceId}`))?.origin).toBe("otlp")
  })
})
