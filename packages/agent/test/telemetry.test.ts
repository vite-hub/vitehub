import { runInNewContext } from "node:vm"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { MockLanguageModelV3 } from "ai/test"
import { createTraceEventLog } from "@vite-hub/runtime"
import { defineAgent, defineCapability, type AgentTelemetry, type AgentTelemetryExportContext } from "../src/index.ts"
import { runAgentWithContext, streamAgentInline } from "../src/internal/agent-run.ts"
import { cloudflareTracing } from "../src/cloudflare/tracing.ts"
import { otlp } from "../src/capabilities.ts"
import { parseOtlpTraces } from "../src/otlp/parse.ts"
import { otlpHttpJson } from "../src/telemetry.ts"
import { agentTelemetryConfigurationFingerprint, getAgentTelemetryConfiguration, setAgentTelemetryConfiguration, updateAgentTelemetryConfiguration } from "../src/internal/agent-telemetry.ts"

import { createAgentInvocationContextStore } from "../src/invocation-context.ts"
import { agentTelemetryConfigurationForContent } from "../src/invocation/telemetry.ts"
import type { AgentRuntimeContextInput } from "../src/types.ts"

function otlpText(stringValue: string) {
  return { stringValue }
}

function otlpKvlist(entries: Record<string, unknown>) {
  return { kvlistValue: { values: Object.entries(entries).map(([key, value]) => ({ key, value })) } }
}

function otlpTyped(type: string, entries: Record<string, unknown> = {}) {
  return otlpKvlist({ type: otlpText(type), ...entries })
}

function telemetryCapability(exporter: AgentTelemetry) {
  return defineCapability({ id: "test-telemetry", telemetry: { exporter } })
}

function logRecord(attributes: Record<string, unknown>, eventName = "workspace.materialized") {
  return {
    attributes,
    eventName,
    spanId: "0123456789abcdef",
    time: "2026-01-01T00:00:00.001Z",
    traceId: "0123456789abcdef0123456789abcdef",
  }
}

function otlpRuntime(): AgentTelemetryExportContext["runtime"] {
  return { capabilities: {}, memo: vi.fn(), runtime: "unknown", runtimeConfig: {}, waitUntil: vi.fn() }
}

function exportLogs(records: Extract<AgentTelemetryExportContext, { signal: "logs" }>["records"], agent = {}) {
  return otlpHttpJson({ endpoint: "https://telemetry.example/otlp" })({ agent, records, runtime: otlpRuntime(), signal: "logs" })
}

function mutedConsoleError() {
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  onTestFinished(() => { error.mockRestore() })
  return error
}

function stubFetch() {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 200 }))
  vi.stubGlobal("fetch", fetch)
  return fetch
}

function postedBody(fetch: ReturnType<typeof stubFetch>, call = 0) {
  return JSON.parse(String(fetch.mock.calls[call]![1]?.body))
}

function liveCapability(exporter: AgentTelemetry, options: { content?: { inputs?: boolean, outputs?: boolean } } = {}) {
  return defineCapability({ id: "live-telemetry", telemetry: { ...options, exporter, live: true } })
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function blockedDriver() {
  const gate = deferred()
  let traceLog: { append(event: { name: string, type: "run" }): unknown } | undefined
  return {
    append: (name: string) => Promise.resolve(traceLog!.append({ name, type: "run" })),
    release: gate.resolve,
    async run(context: { traceLog?: typeof traceLog }) {
      traceLog = context.traceLog
      await gate.promise
      return "ok"
    },
    get traceLog() { return traceLog },
  }
}

function appendRunEvent(context: { traceLog?: { append(event: { attributes: Record<string, unknown>, name: string, type: "run" }): unknown } }, name: string, attributes: Record<string, unknown>) {
  return context.traceLog?.append({ attributes, name, type: "run" })
}

function mockModel(text: string, outputTokens: number, options: { modelId?: string, provider?: string } = {}) {
  return new MockLanguageModelV3({
    doGenerate: {
      content: [{ text, type: "text" }],
      finishReason: { raw: "stop", unified: "stop" },
      usage: {
        inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
        outputTokens: { reasoning: 0, text: outputTokens, total: outputTokens },
      },
      warnings: [],
    },
    ...options,
  })
}

function hostRuntime() {
  const tasks: Promise<unknown>[] = []
  return {
    context: (overrides: Partial<AgentRuntimeContextInput> = {}): AgentRuntimeContextInput => ({
      memo: vi.fn(),
      runtime: "unknown",
      waitUntil(task) { tasks.push(Promise.resolve(task)) },
      ...overrides,
    }),
    settle: () => Promise.all(tasks),
    tasks,
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("Agent telemetry", () => {
  it.each([false, true])("filters driver GenAI content with content=%j", async (content) => {
    const host = hostRuntime()
    const ingest = vi.fn(async (_payload: unknown) => new Response(null))
    const agent = defineAgent({
      capabilities: [cloudflareTracing({ content })],
      driver: {
        async run(context) {
          await appendRunEvent(context, "application.content", {
            "gen_ai.system_instructions": "private instructions",
            "gen_ai.tool.definitions": "private definitions",
            "gen_ai.tool.call.arguments": "private arguments",
            "gen_ai.tool.call.result": "private result",
            "gen_ai.input.messages": "private input",
            "gen_ai.output.messages": "private output",
          })
          return "ok"
        },
      },
    })
    await runAgentWithContext(agent, host.context({ cloudflare: { env: { OTLP: { ingest } } }, run: { runId: "run-metadata" } }), {})
    await host.settle()
    expect(ingest).toHaveBeenCalledOnce()
    for (const field of ["instructions", "definitions", "arguments", "result", "input", "output"]) {
      expect(JSON.stringify(ingest.mock.calls).includes(`private ${field}`)).toBe(content)
    }
  })

  it.each([false, true])("filters nested driver messages in custom traces and live logs (live=%s)", async (live) => {
    const host = hostRuntime()
    const exporter = vi.fn()
    const metadata = vi.fn()
    const messagesOnly = vi.fn()
    const messages = [
      { role: "system", content: "private rules" },
      { role: "assistant", parts: [
        { type: "text", content: "visible reply" },
        { type: "tool_call", arguments: "private input" },
        { type: "tool-result", state: "failed", error: "private failure", output: "private output" },
        { type: "tool-result", error: "private failure", output: "private output without state" },
        { type: "tool-result", errorText: "private failure", result: "private output with errorText" },
      ] },
    ]
    const agent = defineAgent({
      capabilities: [
        defineCapability({ id: "selected", telemetry: { live, content: { messages: true, toolCalls: true }, exporter } }),
        defineCapability({ id: "metadata", telemetry: { live, exporter: metadata } }),
        defineCapability({ id: "messages-only", telemetry: { live, content: { messages: true }, exporter: messagesOnly } }),
      ],
      driver: {
        async run(context) {
          await appendRunEvent(context, "application.content", {
            "gen_ai.input.messages": messages,
            "gen_ai.output.messages": JSON.stringify(messages),
            "gen_ai.prompt": messages,
            "gen_ai.completion": JSON.stringify(messages),
          })
          return "ok"
        },
      },
    })
    await runAgentWithContext(agent, host.context({ run: { runId: "run-nested" } }), {})
    await host.settle()
    const payload = JSON.stringify(exporter.mock.calls.filter(([event]) => event.signal === (live ? "logs" : "traces")))
    expect(payload).toContain("visible reply")
    expect(payload).toContain("private input")
    expect(payload).not.toContain("private rules")
    expect(payload).not.toContain("private failure")
    expect(payload).not.toContain("private output")
    expect(JSON.stringify(metadata.mock.calls)).not.toContain("private")
    expect(JSON.stringify(messagesOnly.mock.calls)).toContain("visible reply")
    expect(JSON.stringify(messagesOnly.mock.calls)).not.toContain("private")
  })

  it.each(["stream", "content", "steps", "stream-aggregate"])("excludes user text from the streamed assistant result with %s", async (kind) => {
    const { withStreamedResult } = await import("../src/invocation/stream-results.ts")
    const source = (async function* () {
      yield { type: "text-delta", role: "user", text: "private question" }
      yield { type: "text-delta", role: "assistant", text: "answer" }
    })()
    const content = [
      { type: "text", role: "user", text: "private question" },
      { type: "text", role: "assistant", text: "answer" },
    ]
    const result = kind === "stream-aggregate" ? { fullStream: source, text: "private question answer" } : kind === "stream" ? source : kind === "steps" ? { steps: [{ content }] } : { content }
    const streamed = withStreamedResult(source, result)
    for await (const _event of streamed.stream) {}
    expect(await streamed.finishResult()).toMatchObject({ text: "answer" })
  })

  it.each(["content", "steps", "stream", "aggregate", "step-text", "stream-text", "stream-aggregate"])("omits user-only %s from output telemetry", async (kind) => {
    const host = hostRuntime()
    const exporter = vi.fn()
    const content = [{ type: "text", role: "user", text: "private question" }]
    const agent = defineAgent({
      capabilities: [defineCapability({ id: "output", telemetry: { content: { outputs: true }, exporter } })],
      driver: { run: async () => {
        const text = "private question"
        if (kind === "aggregate") return { content, text }
        if (kind === "step-text") return { steps: [{ content, text }] }
        if (kind.startsWith("stream")) return { ...(kind === "stream-aggregate" ? { text } : { content }), ...(kind === "stream-text" ? { text } : {}), fullStream: (async function* () {
          yield { type: "text-delta", role: "user", text: "private question" }
          yield { type: "finish" }
        })() }
        return kind === "content" ? { content } : { steps: [{ content }] }
      } },
    })
    const context = host.context({ run: { runId: "output" } })
    if (kind.startsWith("stream")) {
      const stream = await streamAgentInline(agent, context, {})
      for await (const _event of stream as AsyncIterable<unknown>) {}
    }
    else await runAgentWithContext(agent, context, {})
    await host.settle()
    expect(exporter).toHaveBeenCalled()
    expect(JSON.stringify(exporter.mock.calls)).not.toContain("private question")
  })

  it("excludes user text from UI stream output telemetry", async () => {
    const host = hostRuntime()
    const exporter = vi.fn()
    const agent = defineAgent({
      capabilities: [defineCapability({ id: "ui-output", telemetry: { content: { outputs: true }, exporter } })],
      driver: { run: () => (async function* () {
        yield { type: "text-delta", role: "user", text: "private question" }
        yield { type: "text-delta", role: "assistant", text: "public reply" }
        yield { type: "finish" }
      })() },
    })
    const stream = await streamAgentInline(agent, host.context({ run: { runId: "ui-output" } }), {}, { output: "ui-message-stream" })
    const chunks = []
    for await (const chunk of stream as AsyncIterable<unknown>) chunks.push(chunk)
    await host.settle()
    for (const payload of [chunks, exporter.mock.calls]) {
      expect(JSON.stringify(payload)).toContain("public reply")
      expect(JSON.stringify(payload)).not.toContain("private question")
    }
  })

  it("exports the non-streaming model answer to Cloudflare", async () => {
    const host = hostRuntime()
    const ingest = vi.fn(async (_payload: unknown) => new Response(null))
    const agent = defineAgent({
      capabilities: [cloudflareTracing({ content: { outputs: true } })],
      driver: { model: mockModel("assistant answer", 2) },
    })
    await runAgentWithContext(agent, host.context({ cloudflare: { env: { OTLP: { ingest } } }, run: { runId: "run-cloudflare" } }), { prompt: "private input" })
    await host.settle()

    expect(ingest).toHaveBeenCalledWith(expect.objectContaining({
      resourceSpans: [{ resource: expect.anything(), scopeSpans: [expect.objectContaining({
        spans: expect.arrayContaining([expect.objectContaining({
          name: expect.stringMatching(/^chat/),
          attributes: expect.arrayContaining([{
            key: "gen_ai.output.messages",
            value: { stringValue: JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: "assistant answer" }] }]) },
          }]),
        })]),
      })] }],
    }))
    expect(JSON.stringify(ingest.mock.calls)).not.toContain("private input")
  })

  it("preserves capability ownership when a provider refreshes tool contracts", async () => {
    const context = createAgentInvocationContextStore()
    await setAgentTelemetryConfiguration(context, {
      driver: { kind: "provider" }, runtime: { name: "node" },
      tools: [{ name: "search", capabilityId: "docs" }, { name: "removed", capabilityId: "docs" }],
    })
    await updateAgentTelemetryConfiguration(context, { tools: [
      { name: "search", description: "Resolved provider description" }, { name: "native" },
    ] })
    expect(getAgentTelemetryConfiguration(context)?.value.tools).toEqual([
      { name: "search", capabilityId: "docs", description: "Resolved provider description" }, { name: "native" },
    ])
    await updateAgentTelemetryConfiguration(context, { tools: [{ name: "search", capabilityId: "other" }] })
    expect(getAgentTelemetryConfiguration(context)?.value.tools).toEqual([{ name: "search", capabilityId: "other" }])
  })

  it.each([
    [`Object(false)`, otlpTyped("Boolean", { value: { boolValue: false } })],
    [`Object(5)`, otlpTyped("Number", { value: { intValue: "5" } })],
    [`Object("one")`, otlpTyped("String", { value: { stringValue: "one" } })],
    [`Object(9n)`, otlpTyped("BigInt", { value: { intValue: "9" } })],
    [`Object(2n ** 63n)`, otlpTyped("BigInt", { value: { stringValue: "9223372036854775808" } })],
    [`Object(NaN)`, otlpTyped("Number", { value: { stringValue: "NaN" } })],
    [`Object(Infinity)`, otlpTyped("Number", { value: { stringValue: "Infinity" } })],
    [`Object(-0)`, otlpTyped("Number", { value: { stringValue: "-0" } })],
    [`new Proxy(Object(false), {})`, { stringValue: "[object Object]" }],
    [`new Proxy(Object(5), {})`, { stringValue: "[object Object]" }],
    [`new Proxy(Object("one"), {})`, { stringValue: "[object Object]" }],
    [`new Proxy(Object(9n), {})`, { stringValue: "[object BigInt]" }],
    [`Object(Symbol("excluded"))`, { stringValue: "[object Symbol]" }],
    [`({ [Symbol.toStringTag]: "Boolean" })`, { stringValue: "[object Boolean]" }],
    [`({ [Symbol.toStringTag]: "Number" })`, { stringValue: "[object Number]" }],
    [`({ [Symbol.toStringTag]: "String" })`, { stringValue: "[object String]" }],
    [`({ [Symbol.toStringTag]: "BigInt" })`, { stringValue: "[object BigInt]" }],
  ])("preserves boxed primitive recognition for foreign %s without calling valueOf", async (expression, expected) => {
    const value: object = runInNewContext(expression)
    const valueOf = vi.fn(() => { throw new Error("Custom valueOf must not run") })
    Object.defineProperty(value, "valueOf", { value: valueOf })
    const fetch = stubFetch()
    await exportLogs([logRecord({ "vitehub.payload.value": value })])
    const body = postedBody(fetch)
    expect(body.resourceLogs[0].scopeLogs[0].logRecords[0].attributes).toContainEqual({
      key: "vitehub.payload.value", value: expected,
    })
    expect(valueOf).not.toHaveBeenCalled()
  })

  it("distinguishes validation errors from foreign aggregate errors in OTLP", async () => {
    const fetch = stubFetch()
    const aggregate: Error = runInNewContext('new AggregateError(["missing"], "invalid")')
    const validation = Object.assign(new Error("invalid"), { errors: ["missing"] })
    await exportLogs([logRecord({ aggregate, validation })])
    const attributes = postedBody(fetch).resourceLogs[0].scopeLogs[0].logRecords[0].attributes
    expect(attributes).toContainEqual({
      key: "validation",
      value: otlpTyped("Error", { name: otlpText("Error"), message: otlpText("invalid") }),
    })
    expect(attributes).toContainEqual({
      key: "aggregate",
      value: otlpTyped("AggregateError", {
        name: otlpText("AggregateError"), message: otlpText("invalid"), errors: { arrayValue: { values: [otlpText("missing")] } },
      }),
    })
  })

  it("fingerprints semantic Agent configuration independently of object key order", async () => {
    const left = {
      capabilities: [{ id: "search", metadata: { mode: "read", provider: "docs" } }],
      driver: { kind: "model" as const },
      instructions: ["Use the docs before answering."],
      runtime: { name: "unknown" },
      tools: [{ name: "search" }],
    }
    const right = {
      tools: [{ name: "search" }],
      runtime: { name: "unknown" },
      instructions: ["Use the docs before answering."],
      driver: { kind: "model" as const },
      capabilities: [{ metadata: { provider: "docs", mode: "read" }, id: "search" }],
    }

    const leftFingerprint = await agentTelemetryConfigurationFingerprint(left)
    expect(await agentTelemetryConfigurationFingerprint(right)).toBe(leftFingerprint)
    expect(await agentTelemetryConfigurationFingerprint({
      ...left,
      instructions: ["Use the runbooks before answering."],
    })).not.toBe(leftFingerprint)
    expect(await agentTelemetryConfigurationFingerprint({
      ...left,
      tools: [{ icon: "i-lucide-search", label: "Searched docs", name: "search" }],
    })).toBe(leftFingerprint)
  })

  it("fingerprints non-ASCII metadata keys independently of the host locale", async () => {
    const localeCompare = vi.spyOn(String.prototype, "localeCompare")
    const configuration = {
      capabilities: [{ id: "search", metadata: { z: "last", ä: "accented" } }],
      driver: { kind: "model" as const },
      instructions: [],
      runtime: { name: "unknown" },
      tools: [],
    }

    onTestFinished(() => { localeCompare.mockRestore() })
    localeCompare.mockReturnValue(-1)
    const first = await agentTelemetryConfigurationFingerprint(configuration)
    localeCompare.mockReturnValue(1)

    await expect(agentTelemetryConfigurationFingerprint(configuration)).resolves.toBe(first)
  })

  it("sends completed spans as OTLP/HTTP JSON", async () => {
    const fetch = stubFetch()
    const telemetry = otlpHttpJson({
      endpoint: "https://telemetry.example/otlp",
      headers: { authorization: "Bearer token" },
      resource: { "deployment.environment.name": "production" },
    })
    const runtime = {
      capabilities: {},
      memo: vi.fn(),
      runtime: "vercel" as const,
      runtimeConfig: {},
      waitUntil: vi.fn(),
    }

    await telemetry({
      agent: { name: "support", version: "1.0.0" },
      run: { runId: "run-1" },
      runtime,
      signal: "traces",
      spans: [{
        attributes: { "usage.record": { usage: { totalTokens: 12 } } },
        endTime: "2026-01-01T00:00:00.010Z",
        events: [{ attributes: { "vitehub.payload.value": -0, state: "ready" }, name: "agent.ready", time: "2026-01-01T00:00:00.001Z" }],
        name: "vitehub.run",
        spanId: "0123456789abcdef",
        startTime: "2026-01-01T00:00:00.000Z",
        status: { code: "OK" },
        traceId: "0123456789abcdef0123456789abcdef",
      }],
    })

    expect(fetch).toHaveBeenCalledTimes(1)
    const [endpoint, request] = fetch.mock.calls[0]!
    const body = JSON.parse(String(request?.body))
    const resource = Object.fromEntries(body.resourceSpans[0].resource.attributes.map((attribute: { key: string, value: unknown }) => [attribute.key, attribute.value]))
    const span = body.resourceSpans[0].scopeSpans[0].spans[0]
    expect(endpoint).toBe("https://telemetry.example/otlp/v1/traces")
    expect(new Headers(request?.headers).get("authorization")).toBe("Bearer token")
    expect(new Headers(request?.headers).get("content-type")).toBe("application/json")
    expect(resource).toMatchObject({
      "deployment.environment.name": { stringValue: "production" },
      "service.name": { stringValue: "support" },
      "service.version": { stringValue: "1.0.0" },
      "vitehub.runtime.name": { stringValue: "vercel" },
    })
    expect(span).toMatchObject({
      endTimeUnixNano: String(BigInt(Date.parse("2026-01-01T00:00:00.010Z")) * 1_000_000n),
      kind: 1,
      spanId: "0123456789abcdef",
      startTimeUnixNano: String(BigInt(Date.parse("2026-01-01T00:00:00.000Z")) * 1_000_000n),
      status: { code: 1 },
      traceId: "0123456789abcdef0123456789abcdef",
    })
    expect(span.events).toEqual([{
      attributes: [
        { key: "vitehub.payload.value", value: { stringValue: "-0" } },
        { key: "state", value: { stringValue: "ready" } },
      ],
      name: "agent.ready",
      timeUnixNano: String(BigInt(Date.parse("2026-01-01T00:00:00.001Z")) * 1_000_000n),
    }])
  })

  it("sends the spans of a long run in requests that OTLP ingest accepts", async () => {
    const fetch = stubFetch()
    const traceId = "0123456789abcdef0123456789abcdef"
    const spans = Array.from({ length: 1025 }, (_, index) => ({
      name: "agent.step",
      spanId: (index + 1).toString(16).padStart(16, "0"),
      endTime: "2026-01-01T00:00:00.010Z",
      startTime: "2026-01-01T00:00:00.000Z",
      status: { code: "OK" as const },
      traceId,
    }))

    await otlpHttpJson({ endpoint: "https://telemetry.example/otlp" })({ agent: {}, runtime: otlpRuntime(), signal: "traces", spans })

    const requests = fetch.mock.calls.map(([, request]) => parseOtlpTraces(JSON.parse(String(request?.body))))
    expect(requests.map(request => request.ok && request.spans.length)).toEqual([512, 512, 1])
    expect(requests.flatMap(request => request.ok ? request.spans.map(span => span.spanId) : [])).toEqual(spans.map(span => span.spanId))
  })

  it("preserves an unset span status in OTLP/HTTP JSON", async () => {
    const fetch = stubFetch()

    await otlpHttpJson({ endpoint: "https://telemetry.example/otlp" })({
      agent: {},
      runtime: otlpRuntime(),
      signal: "traces",
      spans: [{
        name: "vitehub.run",
        spanId: "0123456789abcdef",
        startTime: "2026-01-01T00:00:00.000Z",
        status: { code: "UNSET" },
        traceId: "0123456789abcdef0123456789abcdef",
      }],
    })

    const body = postedBody(fetch)
    const span = body.resourceSpans[0].scopeSpans[0].spans[0]
    expect(span).not.toHaveProperty("endTimeUnixNano")
    expect(span.status).toEqual({ code: 0 })
  })

  it("sends live events as correlated OTLP/HTTP JSON logs", async () => {
    const fetch = stubFetch()
    const telemetry = otlpHttpJson({ endpoint: "https://telemetry.example/otlp" })

    await telemetry({
      agent: { name: "support" },
      records: [{ ...logRecord({ "vitehub.event.sequence": 2 }, "agent.model.failed"), severityNumber: 17, severityText: "ERROR" }],
      runtime: otlpRuntime(),
      signal: "logs",
    })

    const [endpoint, request] = fetch.mock.calls[0]!
    const record = JSON.parse(String(request?.body)).resourceLogs[0].scopeLogs[0].logRecords[0]
    expect(endpoint).toBe("https://telemetry.example/otlp/v1/logs")
    expect(record).toMatchObject({
      eventName: "agent.model.failed",
      observedTimeUnixNano: String(BigInt(Date.parse("2026-01-01T00:00:00.001Z")) * 1_000_000n),
      severityNumber: 17,
      severityText: "ERROR",
      spanId: "0123456789abcdef",
      traceId: "0123456789abcdef0123456789abcdef",
    })
  })

  it("safely encodes structured public payload values as OTLP/HTTP JSON", async () => {
    const fetch = stubFetch()
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    const pattern = /token/gi
    pattern.lastIndex = 4

    await otlpHttpJson({ endpoint: "https://telemetry.example/otlp" })({
      agent: {},
      records: [logRecord({
          "vitehub.payload.value": {
            arrayBuffer: new Uint8Array([1, 2]).buffer,
            boxedBigInt: Object(9n),
            boxedBoolean: new Boolean(false),
            boxedNumber: new Number(5),
            boxedString: new String("one"),
            blob: new Blob([new Uint8Array([1, 2])], { type: "application/octet-stream" }),
            cyclic,
            date: new Date("2026-01-01T00:00:00.000Z"),
            domException: new DOMException("stopped", "AbortError"),
            error: new Error("outer", { cause: { code: "inner" } }),
            file: new File([new Uint8Array([3, 4])], "report.txt", { lastModified: 1_768_435_200_000, type: "text/plain" }),
            fractionalFile: new File([], "fractional.txt", { lastModified: 1.5 }),
            invalidDate: new Date(Number.NaN),
            map: new Map<unknown, string>([[1, "number"], ["1", "string"]]),
            negativeZero: -0,
            nonFiniteFile: new File([], "non-finite.txt", { lastModified: Number.POSITIVE_INFINITY }),
            pattern,
            set: new Set(["first", "second"]),
            spoofedBigInt: { label: "spoofed", [Symbol.toStringTag]: "BigInt" },
            uint8Array: new Uint8Array([1, 2]),
            undefined,
          },
        })],
      runtime: otlpRuntime(),
      signal: "logs",
    })

    const body = postedBody(fetch)
    const payload = body.resourceLogs[0].scopeLogs[0].logRecords[0].attributes
      .find((attribute: { key: string }) => attribute.key === "vitehub.payload.value").value
    expect(payload).toMatchObject(otlpKvlist({
      arrayBuffer: otlpTyped("ArrayBuffer", { bytes: { bytesValue: "AQI=" } }),
      boxedBigInt: otlpTyped("BigInt", { value: { intValue: "9" } }),
      boxedBoolean: otlpTyped("Boolean", { value: { boolValue: false } }),
      boxedNumber: otlpTyped("Number", { value: { intValue: "5" } }),
      boxedString: otlpTyped("String", { value: otlpText("one") }),
      blob: otlpTyped("application/octet-stream", { size: { intValue: "2" }, bytes: { bytesValue: "AQI=" } }),
      cyclic: otlpKvlist({ self: otlpText("[Circular]") }),
      date: otlpTyped("Date", { value: otlpText("2026-01-01T00:00:00.000Z") }),
      domException: otlpTyped("DOMException", { name: otlpText("AbortError"), message: otlpText("stopped"), code: { intValue: "20" } }),
      error: otlpTyped("Error", { name: otlpText("Error"), message: otlpText("outer"), cause: otlpKvlist({ code: otlpText("inner") }) }),
      file: otlpTyped("File", {
        name: otlpText("report.txt"),
        lastModified: { intValue: "1768435200000" },
        mediaType: otlpText("text/plain"),
        size: { intValue: "2" },
        bytes: { bytesValue: "AwQ=" },
      }),
      fractionalFile: otlpTyped("File", {
        name: otlpText("fractional.txt"),
        lastModified: { doubleValue: 1.5 },
        mediaType: otlpText(""),
        size: { intValue: "0" },
        bytes: { bytesValue: "" },
      }),
      invalidDate: otlpTyped("Date", { value: otlpText("Invalid Date") }),
      map: otlpTyped("Map", {
        entries: { arrayValue: { values: [
          otlpKvlist({ key: { intValue: "1" }, value: otlpText("number") }),
          otlpKvlist({ key: otlpText("1"), value: otlpText("string") }),
        ] } },
      }),
      negativeZero: otlpText("-0"),
      nonFiniteFile: otlpTyped("File", {
        name: otlpText("non-finite.txt"),
        lastModified: otlpText("Infinity"),
        mediaType: otlpText(""),
        size: { intValue: "0" },
        bytes: { bytesValue: "" },
      }),
      pattern: otlpTyped("RegExp", { source: otlpText("token"), flags: otlpText("gi"), lastIndex: { intValue: "4" } }),
      set: otlpTyped("Set", { values: { arrayValue: { values: [otlpText("first"), otlpText("second")] } } }),
      spoofedBigInt: otlpKvlist({ label: otlpText("spoofed") }),
      uint8Array: otlpTyped("Uint8Array", { bytes: { bytesValue: "AQI=" } }),
      undefined: otlpText("undefined"),
    }))
  })

  it("preserves undefined public payload values in OTLP/HTTP JSON", async () => {
    const fetch = stubFetch()

    await otlpHttpJson({ endpoint: "https://telemetry.example/otlp" })({
      agent: {},
      records: [logRecord({
          "ordinary.undefined": undefined,
          "vitehub.payload.value": undefined,
          "vitehub.payload.visibility": "public",
        })],
      runtime: otlpRuntime(),
      signal: "logs",
    })

    const body = postedBody(fetch)
    const attributes = body.resourceLogs[0].scopeLogs[0].logRecords[0].attributes
    expect(attributes).not.toContainEqual(expect.objectContaining({ key: "ordinary.undefined" }))
    expect(attributes).toContainEqual({ key: "vitehub.payload.value", value: { stringValue: "undefined" } })
  })

  it("rejects oversized Blob payloads before reading their bytes", async () => {
    const blob = new Blob([new Uint8Array(3 * 1024 * 1024)])
    const arrayBuffer = vi.spyOn(blob, "arrayBuffer")

    await expect(exportLogs([logRecord({ "vitehub.payload.value": blob })])).rejects.toThrow("bounded binary budget")
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it("bounds Blob bytes across the complete OTLP batch", async () => {
    const first = new Blob([new Uint8Array(2 * 1024 * 1024)])
    const second = new Blob([new Uint8Array(2 * 1024 * 1024)])

    await expect(exportLogs([first, second].map((value, index) => logRecord({ "vitehub.payload.value": value }, `workspace.materialized.${index}`)))).rejects.toThrow("batch exceeds the bounded binary budget")
  })

  it("does not encode inherited sparse-array values as public OTLP data", async () => {
    const fetch = stubFetch()
    const inherited = "prototype secret"
    Object.defineProperty(Array.prototype, 0, { configurable: true, value: inherited, writable: true })

    onTestFinished(() => { delete Array.prototype[0] })
    await exportLogs([logRecord({ "vitehub.payload.value": Array(1) })])

    const body = String(fetch.mock.calls[0]![1]?.body)
    expect(body).not.toContain(inherited)
    expect(JSON.parse(body).resourceLogs[0].scopeLogs[0].logRecords[0].attributes[0].value)
      .toEqual({ arrayValue: { values: [{ stringValue: "[Array hole]" }] } })
  })

  it("encodes sliced binary views, Blobs, and shared non-circular references accurately in OTLP/HTTP JSON", async () => {
    const fetch = stubFetch()
    const raw = new Uint8Array(4096)
    for (let index = 0; index < raw.length; index++) raw[index] = (index * 37 + 11) & 0xff
    const sliced = raw.subarray(13, 4013)
    const blob = new Blob([sliced], { type: "application/octet-stream" })
    const file = new File([sliced], "slice.bin", { lastModified: 1_768_435_200_000, type: "application/octet-stream" })
    const expectedBase64 = Buffer.from(sliced).toString("base64")
    const shared = { nested: { ok: true } }
    const cyclic: Record<string, unknown> = { label: "root" }
    cyclic.self = cyclic

    await exportLogs([logRecord({
      "vitehub.payload.value": {
        arrayShared: [shared, shared],
        blob,
        cyclic,
        file,
        mapShared: new Map([["first", shared], ["second", shared]]),
        objectShared: { a: shared, b: shared },
        sliced,
      },
    })])

    const body = postedBody(fetch)
    const payload = body.resourceLogs[0].scopeLogs[0].logRecords[0].attributes[0].value
    const sharedEncoded = otlpKvlist({ nested: otlpKvlist({ ok: { boolValue: true } }) })
    expect(payload).toEqual(otlpKvlist({
      arrayShared: { arrayValue: { values: [sharedEncoded, sharedEncoded] } },
      blob: otlpTyped("application/octet-stream", { size: { intValue: String(sliced.byteLength) }, bytes: { bytesValue: expectedBase64 } }),
      cyclic: otlpKvlist({ label: otlpText("root"), self: otlpText("[Circular]") }),
      file: otlpTyped("File", {
        name: otlpText("slice.bin"),
        lastModified: { intValue: "1768435200000" },
        mediaType: otlpText("application/octet-stream"),
        size: { intValue: String(sliced.byteLength) },
        bytes: { bytesValue: expectedBase64 },
      }),
      mapShared: otlpTyped("Map", {
        entries: {
          arrayValue: {
            values: [
              otlpKvlist({ key: otlpText("first"), value: sharedEncoded }),
              otlpKvlist({ key: otlpText("second"), value: sharedEncoded }),
            ],
          },
        },
      }),
      objectShared: otlpKvlist({ a: sharedEncoded, b: sharedEncoded }),
      sliced: otlpTyped("Uint8Array", { bytes: { bytesValue: expectedBase64 } }),
    }))
  })

  it("distinguishes sparse holes from explicit undefined array entries", async () => {
    const fetch = stubFetch()
    const value = Array(2)
    value[0] = undefined

    await exportLogs([logRecord({ "vitehub.payload.value": value })])

    expect(postedBody(fetch)
      .resourceLogs[0].scopeLogs[0].logRecords[0].attributes[0].value)
      .toEqual({
        arrayValue: {
          values: [
            { stringValue: "undefined" },
            { stringValue: "[Array hole]" },
          ],
        },
      })
  })

  it("treats partially accepted OTLP logs as failed delivery", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({
      partialSuccess: { rejectedLogRecords: "1" },
    }), { headers: { "content-type": "application/json" }, status: 200 }))
    vi.stubGlobal("fetch", fetch)
    const telemetry = otlpHttpJson({ endpoint: "https://telemetry.example/otlp" })

    await expect(telemetry({
      agent: { name: "support" },
      records: [logRecord({ "vitehub.event.sequence": 2 }, "agent.model.failed")],
      runtime: otlpRuntime(),
      signal: "logs",
    })).rejects.toThrow("partially rejected")
  })

  it("configures OTLP as a Capability", () => {
    expect(otlp({
      content: { instructions: true },
      endpoint: "https://telemetry.example/otlp",
      live: true,
    })).toMatchObject({
      id: "otlp",
      metadata: { protocol: "http/json", signals: ["logs", "traces"] },
      telemetry: { content: { instructions: true }, exporter: expect.any(Function), live: true },
    })
    expect(() => otlp({ endpoint: "" })).toThrow("otlp({ endpoint })")
    expect(() => otlp({ endpoint: "/otlp" })).toThrow("absolute HTTP(S)")
  })

  it("exports a distinct redacted Agent configuration event", async () => {
    const host = hostRuntime()
    const telemetry = vi.fn()
    const agent = defineAgent({
      capabilities: [
        telemetryCapability(telemetry),
        defineCapability({
          id: "custom",
          metadata: { apiKey: "definition-secret", feature: "sessions" },
          prepare(context) {
            context.telemetry.metadata({ connected: true, token: "runtime-secret" })
          },
        }),
      ],
      driver: { run: () => "ok" },
      name: "support",
    })

    await runAgentWithContext(agent, host.context({ run: { runId: "run-config" } }), { prompt: "user prompt" })
    await host.settle()

    const root = telemetry.mock.calls[0]![0].spans[0]
    const configured = root.events.find((event: { name: string }) => event.name === "vitehub.agent.configured")
    expect(configured.attributes).toMatchObject({
      "vitehub.activity.owner": "vitehub",
      "vitehub.activity.phase": "setup",
    })
    expect(configured.attributes["vitehub.agent.configuration"]).toMatchObject({
      agent: { name: "support" },
      capabilities: expect.arrayContaining([{
        id: "custom",
        metadata: { apiKey: "[redacted]", connected: true, feature: "sessions", token: "[redacted]" },
      }]),
      driver: { kind: "run" },
      runtime: { name: "unknown" },
    })
    expect(configured.attributes["vitehub.agent.configuration.fingerprint"])
      .toBe(configured.attributes["vitehub.agent.configuration"].fingerprint)
    expect(JSON.stringify(configured)).not.toContain("user prompt")
    expect(JSON.stringify(configured)).not.toContain("runtime-secret")
    expect(JSON.stringify(configured)).not.toContain("definition-secret")
  })

  it("exports the owning Capability only when its tool is used", async () => {
    const host = hostRuntime()
    const telemetry = vi.fn()
    const agent = defineAgent({
      capabilities: [
        telemetryCapability(telemetry),
        defineCapability({
          id: "papercuts",
          tools: {
            report_papercut: { name: "report_papercut" },
          },
        }),
        defineCapability({
          id: "unused",
          tools: {
            unused_tool: { name: "unused_tool" },
          },
        }),
      ],
      driver: { run: () => (async function* () {
        yield { id: "papercut-1", input: { message: "private report" }, name: "report_papercut", type: "tool-call" }
        yield { id: "papercut-1", name: "report_papercut", output: { stored: true }, type: "tool-result" }
        yield { id: "papercut-2", input: { message: "private failure" }, name: "report_papercut", type: "tool-call" }
        yield { error: "storage failed", id: "papercut-2", name: "report_papercut", type: "tool-result" }
        yield { id: "direct-1", name: "direct_tool", type: "tool-call" }
        yield { id: "direct-1", name: "direct_tool", output: "done", type: "tool-result" }
        yield { type: "finish" }
      })() },
    })

    const stream = await streamAgentInline(agent, host.context({ run: { runId: "run-capability-use" } }), { prompt: "report a problem" })
    for await (const _event of stream as AsyncIterable<unknown>) {}
    await host.settle()

    const events = telemetry.mock.calls[0]![0].spans
      .filter((span: { name: string }) => span.name.startsWith("execute_tool "))
      .flatMap((span: { events?: Array<{ attributes: Record<string, unknown>, name: string }> }) => span.events || [])
    expect(events.map((event: { attributes: Record<string, unknown>, name: string }) => ({
      capabilityId: event.attributes["capability.id"],
      name: event.name,
    }))).toEqual([
      { capabilityId: "papercuts", name: "agent.tool.start" },
      { capabilityId: "papercuts", name: "agent.tool.finish" },
      { capabilityId: "papercuts", name: "agent.tool.start" },
      { capabilityId: "papercuts", name: "agent.tool.error" },
      { capabilityId: undefined, name: "agent.tool.start" },
      { capabilityId: undefined, name: "agent.tool.finish" },
    ])
    expect(JSON.stringify(events)).not.toContain("private report")
    expect(JSON.stringify(events)).not.toContain("private failure")
    expect(JSON.stringify(events)).not.toContain('"capability.id":"unused"')
  })

  it.each([true, false])("exports native tool stacks only with errors=%s", async (errors) => {
    const { MockLanguageModelV3 } = await import("ai/test")
    const host = hostRuntime()
    const ingest = vi.fn(async (_payload: unknown) => new Response(null))
    const failure = new Error("lookup failed")
    failure.stack = "private lookup stack"
    const usage = {
      inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
      outputTokens: { reasoning: 0, text: 1, total: 1 },
    }
    const agent = defineAgent({
      capabilities: [
        cloudflareTracing({ content: { errors } }),
        defineCapability({
          id: "lookup",
          tools: { lookup: { name: "lookup", execute() { throw failure } } },
        }),
      ],
      driver: {
        model: new MockLanguageModelV3({
          doGenerate: [
            {
              content: [{ input: "{}", toolCallId: "call-1", toolName: "lookup", type: "tool-call" }],
              finishReason: { raw: "tool_use", unified: "tool-calls" },
              usage,
              warnings: [],
            },
            {
              content: [{ text: "unavailable", type: "text" }],
              finishReason: { raw: "end_turn", unified: "stop" },
              usage,
              warnings: [],
            },
          ],
        }),
      },
    })
    await runAgentWithContext(agent, host.context({ cloudflare: { env: { OTLP: { ingest } } } }), { prompt: "look up" })
    await host.settle()
    const payload = JSON.stringify(ingest.mock.calls)
    expect(payload).toContain("execute_tool lookup")
    expect(payload.includes("private lookup stack")).toBe(errors)
  })

  it("exports chat spans with call tokens and nests a subagent under the tool span that started it", async () => {
    const { MockLanguageModelV3 } = await import("ai/test")
    const fetch = stubFetch()
    const host = hostRuntime()
    const exporter = otlpHttpJson({ endpoint: "https://telemetry.example/otlp" })
    const usage = (total: number, output: number, cacheRead: number) => ({
      inputTokens: { cacheRead, cacheWrite: 1, noCache: total - cacheRead - 1, total },
      outputTokens: { reasoning: 0, text: output, total: output },
    })
    const child = defineAgent({ capabilities: [telemetryCapability(exporter)], driver: { run: () => "child done" }, name: "researcher" })
    const ingest = vi.fn(async (_payload: unknown) => new Response(null))
    const parent = defineAgent({
      capabilities: [
        telemetryCapability(exporter),
        cloudflareTracing({ content: { toolCalls: true } }),
        defineCapability({
          id: "delegation",
          tools: {
            delegate: {
              description: "Ask the researcher.",
              execute: async () => await runAgentWithContext(child, host.context(), { prompt: "look it up" }),
              name: "delegate",
            },
          },
        }),
      ],
      driver: {
        model: new MockLanguageModelV3({
          doGenerate: [
            {
              content: [{ input: "{}", toolCallId: "call-1", toolName: "delegate", type: "tool-call" }],
              finishReason: { raw: "tool_use", unified: "tool-calls" },
              usage: usage(10, 4, 6),
              warnings: [],
            },
            {
              content: [{ text: "all done", type: "text" }],
              finishReason: { raw: "end_turn", unified: "stop" },
              usage: usage(20, 7, 12),
              warnings: [],
            },
          ],
          modelId: "test-model",
          provider: "test-provider",
        }),
      },
      name: "lead",
    })

    await runAgentWithContext(parent, host.context({ cloudflare: { env: { OTLP: { ingest } } }, run: { runId: "run-lead" } }), { prompt: "research it" })
    await host.settle()

    const payload = JSON.stringify(ingest.mock.calls)
    expect(payload).toContain("gen_ai.tool.call.arguments")
    expect(payload).toContain("gen_ai.tool.call.result")
    expect(payload).toContain("child done")
    expect(JSON.stringify(fetch.mock.calls)).not.toContain("child done")

    type Span = { attributes: Array<{ key: string, value: Record<string, string> }>, name: string, parentSpanId?: string, spanId: string }
    const spans: Span[] = fetch.mock.calls.flatMap((_call, index) => postedBody(fetch, index).resourceSpans[0].scopeSpans[0].spans)
    const tree = (parentSpanId?: string): unknown[] => spans.filter(span => span.parentSpanId === parentSpanId)
      .map(span => ({ children: tree(span.spanId), name: span.name }))
    expect(tree(undefined)).toEqual([{
      children: [
        { children: [], name: "chat test-model" },
        { children: [{ children: [], name: "vitehub.run" }], name: "execute_tool delegate" },
        { children: [], name: "chat test-model" },
      ],
      name: "vitehub.run",
    }])
    const chats = spans.filter(span => span.name === "chat test-model")
    expect(chats.map(span => Object.fromEntries(span.attributes
      .filter(item => item.key.startsWith("gen_ai."))
      .map(item => [item.key, Object.values(item.value)[0]])))).toMatchObject([
      {
        "gen_ai.operation.name": "chat",
        "gen_ai.provider.name": "test-provider",
        "gen_ai.request.model": "test-model",
        "gen_ai.response.model": "test-model",
        "gen_ai.usage.cache_creation.input_tokens": "1",
        "gen_ai.usage.cache_read.input_tokens": "6",
        "gen_ai.usage.input_tokens": "10",
        "gen_ai.usage.output_tokens": "4",
      },
      {
        "gen_ai.usage.cache_read.input_tokens": "12",
        "gen_ai.usage.input_tokens": "20",
        "gen_ai.usage.output_tokens": "7",
      },
    ])
    expect(chats.map(span => span.attributes.find(item => item.key === "gen_ai.response.finish_reasons")?.value))
      .toEqual([
        { arrayValue: { values: [{ stringValue: "tool-calls" }] } },
        { arrayValue: { values: [{ stringValue: "stop" }] } },
      ])
  })

  it("keeps legacy capability metadata permissions directional", () => {
    const metadata = { userPrompt: "private input", result: "private output", body: "shared" }
    const configuration = {
      capabilities: [{ id: "search", metadata }],
      driver: { kind: "model" as const },
      runtime: { name: "node" },
    }
    const project = (options: { inputs?: boolean, outputs?: boolean, content?: boolean }) =>
      agentTelemetryConfigurationForContent(configuration, options).capabilities?.[0]?.metadata
    expect(project({})).toEqual({})
    expect(project({ inputs: true })).toEqual({ userPrompt: metadata.userPrompt })
    expect(project({ outputs: true })).toEqual({ result: metadata.result })
    expect(project({ inputs: true, outputs: true })).toEqual(metadata)
    expect(project({ content: true })).toEqual(metadata)
    expect(project({ content: false, inputs: true, outputs: true })).toEqual({})
  })

  it("exports each trace content category on its own", async () => {
    const host = hostRuntime()
    const categories = ["content", "errors", "messages", "systemInstructions", "toolCalls", "tools"] as const
    const exporters = Object.fromEntries(categories.map(category => [category, vi.fn()]))
    const everything = vi.fn()
    const agent = defineAgent({
      capabilities: [
        defineCapability({ id: "content-traces", telemetry: { content: { content: true }, exporter: exporters.content! } }),
        defineCapability({ id: "errors-traces", telemetry: { content: { errors: true }, exporter: exporters.errors! } }),
        defineCapability({ id: "messages-traces", telemetry: { content: { messages: true }, exporter: exporters.messages! } }),
        defineCapability({ id: "systemInstructions-traces", telemetry: { content: { systemInstructions: true }, exporter: exporters.systemInstructions! } }),
        defineCapability({ id: "toolCalls-traces", telemetry: { content: { toolCalls: true }, exporter: exporters.toolCalls! } }),
        defineCapability({ id: "tools-traces", telemetry: { content: { tools: true }, exporter: exporters.tools! } }),
        defineCapability({ id: "everything-traces", telemetry: { content: true, exporter: everything } }),
        defineCapability({ id: "lookup", tools: { lookup: { description: "Find private account records.", execute: () => "unused", name: "lookup" } } }),
      ],
      driver: {
        run: () => (async function* () {
          yield { id: "lookup-1", input: { query: "tool secret" }, name: "lookup", type: "tool-call" }
          yield { id: "lookup-1", name: "lookup", output: "tool answer", type: "tool-result" }
          yield { id: "lookup-2", input: { query: "failing" }, name: "lookup", type: "tool-call" }
          yield { error: `${"e".repeat(600)}\n    at secretFrame (/srv/app.ts:1:1)`, id: "lookup-2", name: "lookup", output: "private failure output", type: "tool-result" }
          yield { type: "finish" }
        })(),
      },
    })

    const stream = await streamAgentInline(agent, host.context({ run: { runId: "run-categories" } }), { prompt: "user prompt" })
    for await (const _event of stream as AsyncIterable<unknown>) {}
    await host.settle()

    const exported = (exporter: ReturnType<typeof vi.fn>) => JSON.stringify(exporter.mock.calls[0]![0].spans)
    const errorMessage = (exporter: ReturnType<typeof vi.fn>) => exporter.mock.calls[0]![0].spans
      .flatMap((span: { events?: Array<{ attributes: Record<string, unknown> }> }) => span.events || [])
      .map((event: { attributes: Record<string, unknown> }) => event.attributes["tool.error"])
      .find((message: unknown): message is string => typeof message === "string")!
    expect(exported(exporters.messages!)).toContain("user prompt")
    expect(exported(exporters.messages!)).not.toContain("tool secret")
    expect(exported(exporters.toolCalls!)).toContain("tool secret")
    expect(exported(exporters.toolCalls!)).toContain("tool answer")
    expect(exported(exporters.toolCalls!)).not.toContain("private failure output")
    expect(exported(everything)).toContain("private failure output")
    expect(exported(exporters.toolCalls!)).not.toContain("user prompt")
    expect(exported(exporters.tools!)).toContain("Find private account records.")
    expect(exported(exporters.messages!)).not.toContain("Find private account records.")
    for (const category of ["content", "messages", "systemInstructions", "toolCalls", "tools"]) {
      expect(errorMessage(exporters[category]!)).toHaveLength(500)
      expect(exported(exporters[category]!)).not.toContain("secretFrame")
    }
    expect(errorMessage(exporters.errors!)).toContain("secretFrame")
    expect(exported(exporters.errors!)).not.toContain("user prompt")
    expect(exported(exporters.content!)).not.toContain("user prompt")
    for (const text of ["user prompt", "tool secret", "tool answer", "Find private account records.", "secretFrame"]) {
      expect(exported(everything)).toContain(text)
    }
  })

  it("exports Agent instructions only with the systemInstructions category", async () => {
    const { MockLanguageModelV3 } = await import("ai/test")
    const host = hostRuntime()
    const systemInstructions = vi.fn()
    const messages = vi.fn()
    const agent = defineAgent({
      capabilities: [
        defineCapability({ id: "instruction-traces", telemetry: { content: { systemInstructions: true }, exporter: systemInstructions } }),
        defineCapability({ id: "message-traces", telemetry: { content: { messages: true }, exporter: messages } }),
      ],
      driver: {
        instructions: "system instructions",
        model: new MockLanguageModelV3({
          doGenerate: {
            content: [{ text: "assistant answer", type: "text" }],
            finishReason: { raw: "stop", unified: "stop" },
            usage: {
              inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
              outputTokens: { reasoning: 0, text: 2, total: 2 },
            },
            warnings: [],
          },
        }),
      },
    })

    await runAgentWithContext(agent, host.context({ run: { runId: "run-instructions" } }), { prompt: "user prompt" })
    await host.settle()

    expect(JSON.stringify(systemInstructions.mock.calls[0]![0].spans)).toContain("system instructions")
    expect(JSON.stringify(systemInstructions.mock.calls[0]![0].spans)).not.toContain("user prompt")
    expect(JSON.stringify(messages.mock.calls[0]![0].spans)).toContain("user prompt")
    expect(JSON.stringify(messages.mock.calls[0]![0].spans)).not.toContain("system instructions")
  })

  it("opts into input and output trace content independently", async () => {
    const inputs = vi.fn()
    const instructions = vi.fn()
    const outputs = vi.fn()
    const host = hostRuntime()
    const agent = defineAgent({
      capabilities: [
        defineCapability({ id: "input-traces", telemetry: { content: { inputs: true }, exporter: inputs } }),
        defineCapability({ id: "instruction-traces", telemetry: { content: { instructions: true }, exporter: instructions } }),
        defineCapability({ id: "output-traces", telemetry: { content: { outputs: true }, exporter: outputs } }),
        defineCapability({
          id: "lookup",
          tools: {
            lookup: {
              description: "Find matching records for a private account.",
              execute: () => "unused",
              name: "lookup",
            },
          },
        }),
      ],
      driver: {
        instructions: "system instructions",
        model: mockModel("assistant answer", 2),
      },
    })

    await runAgentWithContext(agent, host.context({ run: { runId: "run-content" } }), { prompt: "user prompt" })
    await host.settle()

    expect(inputs.mock.calls[0]![0].spans[0].attributes).toMatchObject({ "input.prompt": "user prompt" })
    expect(inputs.mock.calls[0]![0].spans[0].attributes).not.toHaveProperty("result.text")
    expect(outputs.mock.calls[0]![0].spans[0].attributes).toMatchObject({ "result.text": "assistant answer" })
    expect(outputs.mock.calls[0]![0].spans[0].attributes).not.toHaveProperty("input.prompt")
    const configuration = (exporter: typeof inputs) => exporter.mock.calls[0]![0].spans[0].events
      .find((event: { name: string }) => event.name === "vitehub.agent.configured")
      .attributes["vitehub.agent.configuration"]
    expect(configuration(inputs)).not.toHaveProperty("instructions")
    expect(configuration(outputs)).not.toHaveProperty("instructions")
    expect(configuration(inputs)).toMatchObject({ tools: [{ name: "lookup" }] })
    expect(configuration(inputs)).not.toMatchObject({ tools: [{ description: expect.any(String) }] })
    expect(configuration(outputs)).toMatchObject({ tools: [{ name: "lookup" }] })
    expect(configuration(outputs)).not.toMatchObject({ tools: [{ description: expect.any(String) }] })
    expect(configuration(instructions)).toMatchObject({
      instructions: ["system instructions"],
      tools: [{ description: "Find matching records for a private account.", name: "lookup" }],
    })
    expect(configuration(inputs).fingerprint).toMatch(/^sha256_[a-f0-9]{64}$/)
    expect(configuration(inputs).fingerprint).toBe(configuration(instructions).fingerprint)
    expect(inputs.mock.calls[0]![0].spans[0].events[0].attributes["vitehub.agent.configuration.fingerprint"])
      .toBe(configuration(inputs).fingerprint)
  })

  it.each([false, true])("filters tool payloads in invocation history and trigger messages (live=%s)", async (live) => {
    const exporter = vi.fn()
    const host = hostRuntime()
    const agent = defineAgent({
      capabilities: [defineCapability({ id: "history", telemetry: { live, content: { messages: true }, exporter } })],
      driver: { run: () => "reply" },
    })
    await runAgentWithContext(agent, host.context({ run: { messageId: "previous", runId: "history" } }), { messages: [
      { id: "previous", role: "assistant", parts: [
        { type: "text", text: "previous reply" },
        { type: "tool-call", name: "lookup", id: "one", state: "running", input: "private input" },
        { type: "tool-result", name: "lookup", id: "one", state: "failed", error: "private failure", output: "private output" },
      ] },
      { id: "next", role: "user", parts: [{ type: "text", text: "next turn" }] },
    ] })
    await host.settle()
    const payload = JSON.stringify(exporter.mock.calls.filter(([event]) => event.signal === (live ? "logs" : "traces")))
    expect(payload).toContain("input.trigger.message")
    expect(payload).toContain("previous reply")
    expect(payload).toContain("next turn")
    expect(payload).not.toContain("private")
  })

  it.each(["system", "assistant"] as const)("requires the role's content opt-in for a %s trigger message", async (role) => {
    const inputs = vi.fn()
    const permitted = vi.fn()
    const host = hostRuntime()
    const agent = defineAgent({
      capabilities: [
        defineCapability({ id: "inputs", telemetry: { content: { inputs: true }, exporter: inputs } }),
        defineCapability({ id: "permitted", telemetry: { content: { [role === "system" ? "instructions" : "outputs"]: true }, exporter: permitted } }),
      ],
      driver: { run: () => "reply" },
    })
    await runAgentWithContext(agent, host.context({ run: { messageId: "selected", runId: `trigger-${role}` } }), { messages: [
      { id: "selected", parts: [{ type: "text", text: "Private trigger content" }], role },
      { id: "user", parts: [{ type: "text", text: "User input" }], role: "user" },
    ] })
    await host.settle()

    expect(JSON.stringify(inputs.mock.calls)).toContain("User input")
    expect(JSON.stringify(inputs.mock.calls)).not.toContain("Private trigger content")
    expect(JSON.stringify(permitted.mock.calls)).toContain('"input.trigger.message"')
    expect(JSON.stringify(permitted.mock.calls)).toContain("Private trigger content")
  })

  it.each([false, true])("classifies steered message telemetry by role (live: %s)", async (live) => {
    const inputs = vi.fn()
    const outputs = vi.fn()
    const instructions = vi.fn()
    const host = hostRuntime()
    const agent = defineAgent({
      capabilities: [
        defineCapability({ id: "instructions", telemetry: { content: { instructions: true }, exporter: instructions, live } }),
        defineCapability({ id: "inputs", telemetry: { content: { inputs: true }, exporter: inputs, live } }),
        defineCapability({ id: "outputs", telemetry: { content: { outputs: true }, exporter: outputs, live } }),
      ],
      driver: {
        async run(context) {
          await appendRunEvent(context, "agent.input.message", { "message.content": "private steering input", "message.role": "user" })
          await appendRunEvent(context, "agent.message.delta", { "message.content": "public assistant response", "message.role": "assistant" })
          await appendRunEvent(context, "application.output", { "message.content": "application output without a role" })
          await appendRunEvent(context, "agent.input.message", { "message.content": "private system instruction", "message.role": "system" })
          return "ok"
        },
      },
    })
    await runAgentWithContext(agent, host.context({ run: { runId: "run-steered-content" } }), {})
    await host.settle()

    expect(JSON.stringify(instructions.mock.calls)).toContain("private system instruction")
    expect(JSON.stringify(instructions.mock.calls)).not.toContain("private steering input")
    expect(JSON.stringify(instructions.mock.calls)).not.toContain("public assistant response")
    expect(JSON.stringify(inputs.mock.calls)).not.toContain("private system instruction")
    expect(JSON.stringify(outputs.mock.calls)).not.toContain("private system instruction")
    expect(JSON.stringify(inputs.mock.calls)).toContain("private steering input")
    expect(JSON.stringify(inputs.mock.calls)).not.toContain("public assistant response")
    expect(JSON.stringify(inputs.mock.calls)).not.toContain("application output without a role")
    expect(JSON.stringify(outputs.mock.calls)).toContain("public assistant response")
    expect(JSON.stringify(outputs.mock.calls)).toContain("application output without a role")
    expect(JSON.stringify(outputs.mock.calls)).not.toContain("private steering input")
  })

  it("keeps directly appended Trace Events in content-enabled exports", async () => {
    const host = hostRuntime()
    const telemetry = vi.fn()
    const traceLog = createTraceEventLog({ content: "content" })
    const agent = defineAgent({
      capabilities: [defineCapability({
        id: "output-traces",
        telemetry: { content: { outputs: true }, exporter: telemetry },
      })],
      driver: {
        async run(context) {
          await appendRunEvent(context, "application.output", { "agent.invocation.id": "caller-value", output: "application answer" })
          return "ok"
        },
      },
    })

    await runAgentWithContext(agent, host.context({ run: { runId: "run-application-output" }, traceLog }), {})
    await host.settle()

    const applicationEvent = traceLog.entries().find(event => event.name === "application.output")
    expect(applicationEvent?.attributes).toMatchObject({
      "agent.run.id": "run-application-output",
    })
    expect(applicationEvent?.attributes?.["agent.invocation.id"]).not.toBe("caller-value")
    expect(JSON.stringify(telemetry.mock.calls[0]![0].spans)).toContain("application answer")
  })

  it("retries transient OTLP responses", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { headers: { "retry-after": "0" }, status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    vi.stubGlobal("fetch", fetch)

    await otlpHttpJson({ endpoint: "https://telemetry.example/otlp" })({
      agent: {},
      runtime: otlpRuntime(),
      signal: "traces",
      spans: [{ name: "vitehub.run", spanId: "0123456789abcdef", startTime: "2026-01-01T00:00:00.000Z", status: { code: "OK" }, traceId: "0123456789abcdef0123456789abcdef" }],
    })

    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("encodes only safe integers as OTLP int64 values", async () => {
    const fetch = stubFetch()

    await otlpHttpJson({ endpoint: "https://telemetry.example/otlp", resource: { build: 1e21 } })({
      agent: {},
      runtime: otlpRuntime(),
      signal: "traces",
      spans: [{ attributes: { count: 12 }, name: "vitehub.run", spanId: "0123456789abcdef", startTime: "2026-01-01T00:00:00.000Z", status: { code: "OK" }, traceId: "0123456789abcdef0123456789abcdef" }],
    })

    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))
    expect(body.resourceSpans[0].resource.attributes).toContainEqual({ key: "build", value: { doubleValue: 1e21 } })
    expect(body.resourceSpans[0].scopeSpans[0].spans[0].attributes).toContainEqual({ key: "count", value: { intValue: "12" } })
  })

  it("exports one metadata-only trace after a successful invocation", async () => {
    const host = hostRuntime()
    const telemetry = vi.fn()
    const traceLog = createTraceEventLog({ content: "content" })
    const agent = defineAgent({
      capabilities: [telemetryCapability(telemetry)],
      name: "support",
      version: "1.0.0",
      driver: {
        async run(context) {
          await appendRunEvent(context, "application.content", { "agent.invocation.id": "caller-value", "agent.run.id": "caller-run", prompt: "secret prompt", source: "custom" })
          return "ok"
        },
      },
    })

    await expect(runAgentWithContext(agent, host.context({ run: { runId: "run-1" }, traceLog }), {})).resolves.toBe("ok")
    await host.settle()

    expect(telemetry).toHaveBeenCalledTimes(1)
    const exported = telemetry.mock.calls[0]![0]
    expect(exported).toMatchObject({
      agent: { name: "support", version: "1.0.0" },
      run: { runId: "run-1" },
      spans: [{
        attributes: {
          source: "custom",
          "agent.run.id": "run-1",
          "gen_ai.agent.name": "support",
          "gen_ai.operation.name": "invoke_agent",
          "vitehub.agent.name": "support",
          "vitehub.run.id": "run-1",
        },
        status: { code: "OK" },
      }],
    })
    expect(JSON.stringify(exported.spans)).not.toContain("secret prompt")
  })

  it("exports each live event once as logs, then one event-free terminal trace", async () => {
    vi.useFakeTimers()
    const firstGate = deferred()
    const secondGate = deferred()
    const first = deferred()
    const second = deferred()
    const telemetry = vi.fn()
    const host = hostRuntime()
    const agent = defineAgent({
      capabilities: [liveCapability(telemetry)],
      driver: {
        async run(context) {
          await context.traceLog?.append({ name: "application.progress.first", type: "run" })
          first.resolve()
          await firstGate.promise
          await context.traceLog?.append({ name: "application.progress.second", type: "run" })
          second.resolve()
          await secondGate.promise
          return "ok"
        },
      },
    })

    const active = runAgentWithContext(agent, host.context(), {})
    await first.promise
    await vi.advanceTimersByTimeAsync(5_000)
    expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({
      records: expect.arrayContaining([expect.objectContaining({ eventName: "application.progress.first" })]),
      signal: "logs",
    }))

    firstGate.resolve()
    await second.promise
    await vi.advanceTimersByTimeAsync(5_000)
    secondGate.resolve()
    await active
    await host.settle()
    const exports = telemetry.mock.calls.map(call => call[0])
    const logs = exports.filter(exported => exported.signal === "logs")
    const traces = exports.filter(exported => exported.signal === "traces")
    const sequences = logs.flatMap(exported => exported.records)
      .map(record => record.attributes?.["vitehub.event.sequence"])
      .filter(sequence => typeof sequence === "number")
    expect(new Set(sequences).size).toBe(sequences.length)
    expect(logs[1]?.records).toEqual(expect.arrayContaining([expect.objectContaining({ eventName: "application.progress.second" })]))
    expect(logs[1]?.records).not.toEqual(expect.arrayContaining([expect.objectContaining({ eventName: "application.progress.first" })]))
    expect(traces).toHaveLength(1)
    expect(new Set(logs.flatMap(exported => exported.records).map(record => record.traceId))).toEqual(new Set([traces[0]?.spans[0].traceId]))
    expect(traces[0]?.spans[0]).toMatchObject({ events: undefined, status: { code: "OK" } })
    expect(exports.at(-1)?.signal).toBe("traces")
  })

  it("exports the final configuration after setup crosses the live batch boundary", async () => {
    vi.useFakeTimers()
    const modelGate = deferred()
    const started = deferred()
    const model = mockModel("ok", 1, { modelId: "late-model", provider: "late-provider" })
    const telemetry = vi.fn()
    const host = hostRuntime()
    const agent = defineAgent({
      capabilities: [
        defineCapability({ id: "live-config", telemetry: { exporter: telemetry, live: true } }),
      ],
      driver: {
        async model() {
          started.resolve()
          await modelGate.promise
          return model
        },
      },
    })

    const active = runAgentWithContext(agent, host.context({ run: { runId: "run-late-config" } }), { prompt: "go" })
    await started.promise
    await vi.advanceTimersByTimeAsync(5_000)
    expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ signal: "logs" }))

    modelGate.resolve()
    await active
    await host.settle()

    const exports = telemetry.mock.calls.map(call => call[0])
    const configurationRecords = exports
      .filter(exported => exported.signal === "logs")
      .flatMap(exported => exported.records)
      .filter(record => record.eventName === "vitehub.agent.configured")
    expect(configurationRecords).toHaveLength(1)
    expect(configurationRecords[0]?.attributes).toMatchObject({
      "vitehub.activity.owner": "vitehub",
      "vitehub.activity.phase": "setup",
      "vitehub.agent.configuration.fingerprint": expect.stringMatching(/^sha256_[a-f0-9]{64}$/),
    })
    expect(configurationRecords[0]?.attributes["vitehub.agent.configuration"]).toMatchObject({
      driver: { model: { id: "late-model", provider: "late-provider" } },
    })
    expect(exports.at(-1)?.signal).toBe("traces")
    expect(exports.at(-1)?.spans.every((span: { events?: unknown }) => span.events === undefined)).toBe(true)
  })

  it("applies input and output content policy to live logs", async () => {
    const inputs = vi.fn()
    const outputs = vi.fn()
    const host = hostRuntime()
    const agent = defineAgent({
      capabilities: [
        defineCapability({ id: "live-inputs", telemetry: { content: { inputs: true }, exporter: inputs, live: true } }),
        defineCapability({ id: "live-outputs", telemetry: { content: { outputs: true }, exporter: outputs, live: true } }),
      ],
      driver: {
        async run(context) {
          await appendRunEvent(context, "application.content", { "input.prompt": "private input", "result.text": "private output" })
          return "ok"
        },
      },
    })

    await runAgentWithContext(agent, host.context({ run: { runId: "run-live-content" } }), {})
    await host.settle()

    const inputLogs = inputs.mock.calls.find(call => call[0].signal === "logs")?.[0].records
    const outputLogs = outputs.mock.calls.find(call => call[0].signal === "logs")?.[0].records
    expect(JSON.stringify(inputLogs)).toContain("private input")
    expect(JSON.stringify(inputLogs)).not.toContain("private output")
    expect(JSON.stringify(outputLogs)).toContain("private output")
    expect(JSON.stringify(outputLogs)).not.toContain("private input")
  })

  it("preserves the host trace for resolved content telemetry", async () => {
    const telemetry = vi.fn()
    const host = hostRuntime()
    const agent = defineAgent({
      capabilities: () => [defineCapability({
        id: "resolved-content",
        telemetry: { content: { outputs: true }, exporter: telemetry, live: true },
      })],
      driver: {
        async run(context) {
          await context.traceLog?.append({ attributes: { "result.text": "application output" }, name: "application.output", type: "run" })
          return "ok"
        },
      },
    })

    await runAgentWithContext(agent, host.context({ trace: { id: "host-trace" }, traceLog: createTraceEventLog() }), {})
    await host.settle()

    const exports = telemetry.mock.calls.map(call => call[0])
    const logs = exports.filter(exported => exported.signal === "logs")
    const traces = exports.filter(exported => exported.signal === "traces")
    expect(JSON.stringify(logs)).toContain("application output")
    expect(new Set(logs.flatMap(exported => exported.records).map(record => record.traceId))).toEqual(new Set([traces[0]?.spans[0].traceId]))
  })

  it("flushes a live failure record before the terminal error trace", async () => {
    const telemetry = vi.fn()
    const host = hostRuntime()
    const agent = defineAgent({
      capabilities: [defineCapability({ id: "live-errors", telemetry: { exporter: telemetry, live: true } })],
      driver: { run() { throw new Error("provider failed") } },
    })

    await expect(runAgentWithContext(agent, host.context({ run: { runId: "run-live-error" } }), {})).rejects.toThrow("provider failed")
    await host.settle()

    const exports = telemetry.mock.calls.map(call => call[0])
    expect(exports).toEqual([
      expect.objectContaining({
        records: expect.arrayContaining([expect.objectContaining({ eventName: "agent.invocation.error", severityText: "ERROR" })]),
        signal: "logs",
      }),
      expect.objectContaining({
        signal: "traces",
        spans: [expect.objectContaining({ status: { code: "ERROR", message: "provider failed" } })],
      }),
    ])
  })

  it("retains span events when live log delivery fails", async () => {
    const traces: unknown[] = []
    const host = hostRuntime()
    const error = mutedConsoleError()
    const agent = defineAgent({
      capabilities: [defineCapability({
        id: "live-fallback",
        telemetry: {
          exporter(context) {
            if (context.signal === "logs") throw new Error("logs unavailable")
            traces.push(context)
          },
          live: true,
        },
      })],
      driver: {
        async run(context) {
          await context.traceLog?.append({ name: "application.progress", type: "run" })
          return "ok"
        },
      },
    })

    await expect(runAgentWithContext(agent, host.context(), {})).resolves.toBe("ok")
    await host.settle()

    expect(JSON.stringify(traces)).toContain("application.progress")
    expect(error).toHaveBeenCalledWith(expect.objectContaining({
      capability_id: "live-fallback",
      event: "agent.telemetry.export.failed",
      phase: "terminal",
    }))
  })

  it("bounds content retained after a live log failure", async () => {
    vi.useFakeTimers()
    mutedConsoleError()
    const gated = blockedDriver()
    const exportGate = deferred()
    const accepted: Parameters<AgentTelemetry>[0][] = []
    const host = hostRuntime()
    let failed = false
    const telemetry = vi.fn(async (context: Parameters<AgentTelemetry>[0]) => {
      if (context.signal === "logs" && !failed) {
        await exportGate.promise
        failed = true
        throw new Error("logs unavailable")
      }
      accepted.push(context)
    })
    const agent = defineAgent({
      capabilities: [defineCapability({
        id: "live-content-fallback",
        telemetry: { content: { outputs: true }, exporter: telemetry, live: true },
      })],
      driver: { run: gated.run },
    })

    const active = runAgentWithContext(agent, host.context(), {})
    await vi.waitFor(() => expect(gated.traceLog).toBeDefined())
    await gated.append("application.progress.0")
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(telemetry).toHaveBeenCalledTimes(1))
    for (let index = 1; index < 1_200; index += 1) {
      await gated.append(`application.progress.${index}`)
    }

    gated.release()
    await active
    exportGate.resolve()
    await vi.runAllTimersAsync()
    await host.settle()

    const progress = accepted.flatMap(exported => exported.signal === "logs" ? exported.records : [])
      .map(record => record.eventName)
      .filter(name => name.startsWith("application.progress"))
    expect(progress.length).toBeLessThanOrEqual(1_024)
    expect(progress).toContain("application.progress.0")
    expect(progress).toContain("application.progress.1199")
    expect(progress).not.toContain("application.progress.600")
    expect(accepted.at(-1)).toMatchObject({
      signal: "traces",
      spans: [expect.objectContaining({
        events: expect.arrayContaining([
          expect.objectContaining({ name: "application.progress.0" }),
          expect.objectContaining({ name: "application.progress.1199" }),
        ]),
      })],
    })
  })

  it("retains span events when an OTLP receiver partially accepts live logs", async () => {
    const requests: Array<{ body: unknown, endpoint: string }> = []
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const endpoint = String(input)
      requests.push({ body: JSON.parse(String(init?.body)), endpoint })
      return endpoint.endsWith("/v1/logs")
        ? new Response(JSON.stringify({ partialSuccess: { rejectedLogRecords: 1 } }), { status: 200 })
        : new Response(null, { status: 200 })
    })
    vi.stubGlobal("fetch", fetch)
    const host = hostRuntime()
    const error = mutedConsoleError()
    const agent = defineAgent({
      capabilities: [otlp({ endpoint: "https://telemetry.example/otlp", live: true })],
      driver: {
        async run(context) {
          await context.traceLog?.append({ name: "application.progress", type: "run" })
          return "ok"
        },
      },
    })

    await expect(runAgentWithContext(agent, host.context(), {})).resolves.toBe("ok")
    await host.settle()

    const traceRequest = requests.find(request => request.endpoint.endsWith("/v1/traces"))
    expect(JSON.stringify(traceRequest?.body)).toContain("application.progress")
    expect(error).toHaveBeenCalledWith(expect.objectContaining({
      capability_id: "otlp",
      event: "agent.telemetry.export.failed",
    }))
  })

  it("exports live logs and a completed trace for streamed Agent output", async () => {
    const telemetry = vi.fn()
    const host = hostRuntime()
    const agent = defineAgent({
      capabilities: [defineCapability({ id: "live-stream", telemetry: { exporter: telemetry, live: true } })],
      driver: { run: () => (async function* () {
          yield { phase: "final", text: "streamed answer", type: "text-delta" }
          yield { type: "finish" }
        })() },
    })

    const stream = await streamAgentInline(agent, host.context({ run: { runId: "run-live-stream" } }), {})
    for await (const _event of stream as AsyncIterable<unknown>) {}
    await host.settle()

    const exports = telemetry.mock.calls.map(call => call[0])
    expect(exports.find(exported => exported.signal === "logs")?.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ eventName: "agent.message.delta" }),
    ]))
    expect(exports.at(-1)).toMatchObject({ signal: "traces", spans: [expect.objectContaining({ status: { code: "OK" } })] })
  })

  it("flushes live telemetry when an invocation is aborted", async () => {
    const telemetry = vi.fn()
    const host = hostRuntime()
    const abort = new AbortController()
    const started = deferred()
    const agent = defineAgent({
      capabilities: [defineCapability({ id: "live-abort", telemetry: { exporter: telemetry, live: true } })],
      driver: {
        run(context) {
          started.resolve()
          return new Promise((_resolve, reject) => context.input.abortSignal?.addEventListener("abort", () => reject(context.input.abortSignal?.reason), { once: true }))
        },
      },
    })

    const active = runAgentWithContext(agent, host.context({ run: { runId: "run-live-abort" } }), { abortSignal: abort.signal })
    await started.promise
    abort.abort(new DOMException("client disconnected", "AbortError"))
    await expect(active).rejects.toThrow("client disconnected")
    await host.settle()

    const exports = telemetry.mock.calls.map(call => call[0])
    expect(exports.find(exported => exported.signal === "logs")?.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ eventName: "agent.invocation.cancelled", severityText: "ERROR" }),
    ]))
    expect(exports.at(-1)).toMatchObject({ signal: "traces", spans: [expect.objectContaining({ status: expect.objectContaining({ code: "UNSET" }) })] })
  })

  it("coalesces live changes behind one blocked export and sends terminal telemetry next", async () => {
    vi.useFakeTimers()
    const gated = blockedDriver()
    const exportGate = deferred()
    const host = hostRuntime()
    const telemetry = vi.fn(async (_context: unknown) => {
      if (telemetry.mock.calls.length === 1) await exportGate.promise
    })
    const agent = defineAgent({
      capabilities: [liveCapability(telemetry)],
      driver: { run: gated.run },
    })

    const active = runAgentWithContext(agent, host.context({ run: { runId: "run-coalesced-live" } }), {})
    await vi.waitFor(() => expect(gated.traceLog).toBeDefined())
    for (let index = 0; index < 6; index += 1) {
      await gated.append(`application.progress.${index}`)
      await vi.advanceTimersByTimeAsync(1_000)
    }
    await vi.advanceTimersByTimeAsync(5_000)
    expect(telemetry).toHaveBeenCalledTimes(1)
    expect(host.tasks).toHaveLength(1)

    gated.release()
    await active
    exportGate.resolve()
    await vi.runAllTimersAsync()
    await host.settle()

    expect(telemetry).toHaveBeenCalledTimes(3)
    expect(telemetry.mock.calls[1]![0]).toMatchObject({ signal: "logs" })
    expect((telemetry.mock.calls[2]![0] as { spans: Array<{ status: unknown }> }).spans[0]!.status).toEqual({ code: "OK" })
  })

  it("caps coalesced catch-up exports while one live export is blocked", async () => {
    vi.useFakeTimers()
    const gated = blockedDriver()
    const exportGate = deferred()
    const host = hostRuntime()
    const telemetry = vi.fn(async (_context: Parameters<AgentTelemetry>[0]) => {
      if (telemetry.mock.calls.length === 1) await exportGate.promise
    })
    const agent = defineAgent({
      capabilities: [liveCapability(telemetry, { content: { outputs: true } })],
      driver: { run: gated.run },
    })

    const active = runAgentWithContext(agent, host.context({ run: { runId: "run-bounded-live" } }), {})
    await vi.waitFor(() => expect(gated.traceLog).toBeDefined())
    await gated.append("application.progress.initial")
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(telemetry).toHaveBeenCalledTimes(1))

    for (let index = 0; index < 1_200; index += 1) {
      await gated.append(`application.progress.${index}`)
    }
    expect(host.tasks).toHaveLength(1)

    gated.release()
    await active
    exportGate.resolve()
    await vi.runAllTimersAsync()
    await host.settle()

    const logs = telemetry.mock.calls.map(call => call[0])
      .flatMap(exported => exported.signal === "logs" ? [exported] : [])
    expect(logs.length).toBeGreaterThan(2)
    expect(logs.slice(1).map(exported => exported.records.length)).toEqual([512, 512, 178])
    expect(logs.every(exported => exported.records.length <= 512)).toBe(true)
    const progress = logs.flatMap(exported => exported.records)
      .map(record => record.eventName)
      .filter(name => name.startsWith("application.progress"))
    expect(progress).toHaveLength(1_201)
    expect(new Set(progress).size).toBe(progress.length)
    expect(logs.flatMap(exported => exported.records)
      .filter(record => record.eventName === "vitehub.agent.configured")).toHaveLength(1)
    expect(telemetry.mock.calls.at(-1)?.[0]).toMatchObject({ signal: "traces" })
  })

  it("exports final configuration after the terminal event starts a live flush", async () => {
    const exportGate = deferred()
    const exportStarted = deferred()
    const host = hostRuntime()
    const telemetry = vi.fn(async (context: Parameters<AgentTelemetry>[0]) => {
      const liveCalls = telemetry.mock.calls.filter(call => call[0].signal === "logs")
      if (context.signal === "logs" && liveCalls.length === 1) {
        exportStarted.resolve()
        await exportGate.promise
      }
    })
    const agent = defineAgent({
      capabilities: [liveCapability(telemetry)],
      driver: {
        async run(context) {
          for (let index = 0; index < 510; index += 1) {
            await context.traceLog?.append({ name: `application.progress.${index}`, type: "run" })
          }
          return "ok"
        },
      },
    })

    const active = runAgentWithContext(agent, host.context({ run: { runId: "run-terminal-batch-boundary" } }), {})
    await exportStarted.promise
    await active
    exportGate.resolve()
    await host.settle()

    const exports = telemetry.mock.calls.map(call => call[0])
    const logs = exports.filter(exported => exported.signal === "logs")
    expect(logs.map(exported => exported.records.length)).toEqual([512, 1])
    expect(logs.flatMap(exported => exported.records)
      .filter(record => record.eventName === "vitehub.agent.configured")).toHaveLength(1)
    expect(exports.at(-1)).toMatchObject({ signal: "traces", spans: [expect.objectContaining({ events: undefined })] })
  })

  it("keeps final configuration in the terminal trace when its live retry fails", async () => {
    const consoleError = mutedConsoleError()
    const exportGate = deferred()
    const exportStarted = deferred()
    const accepted: Parameters<AgentTelemetry>[0][] = []
    const host = hostRuntime()
    const telemetry = vi.fn(async (context: Parameters<AgentTelemetry>[0]) => {
      const liveCalls = telemetry.mock.calls.filter(call => call[0].signal === "logs")
      if (context.signal === "logs" && liveCalls.length === 1) {
        exportStarted.resolve()
        await exportGate.promise
      }
      if (context.signal === "logs" && liveCalls.length === 2) throw new Error("configuration export failed")
      accepted.push(context)
    })
    const agent = defineAgent({
      capabilities: [liveCapability(telemetry)],
      driver: {
        async run(context) {
          for (let index = 0; index < 510; index += 1) {
            await context.traceLog?.append({ name: `application.progress.${index}`, type: "run" })
          }
          return "ok"
        },
      },
    })

    const active = runAgentWithContext(agent, host.context({ run: { runId: "run-terminal-configuration-fallback" } }), {})
    await exportStarted.promise
    await active
    exportGate.resolve()
    await host.settle()

    expect(accepted.filter(exported => exported.signal === "logs")
      .map(exported => exported.records.length)).toEqual([512])
    const traceEvents = accepted.filter(exported => exported.signal === "traces")
      .flatMap(exported => exported.spans)
      .flatMap(span => span.events || [])
    expect(traceEvents).toEqual([expect.objectContaining({ name: "vitehub.agent.configured" })])
    expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({ phase: "terminal" }))
  })

  it("waits for every live exporter to settle before starting the terminal export", async () => {
    vi.useFakeTimers()
    const consoleError = mutedConsoleError()
    const gated = blockedDriver()
    const exportGate = deferred()
    const host = hostRuntime()
    const failing = vi.fn(async () => { throw new Error("receiver failed") })
    const blocked = vi.fn(async () => {
      if (blocked.mock.calls.length === 1) {
        await exportGate.promise
        throw new Error("slow receiver failed")
      }
      throw new Error("receiver failed")
    })
    const agent = defineAgent({
      capabilities: [
        defineCapability({ id: "failing", telemetry: { exporter: failing, live: true } }),
        defineCapability({ id: "blocked", telemetry: { exporter: blocked, live: true } }),
      ],
      driver: { run: gated.run },
    })

    const active = runAgentWithContext(agent, host.context({ run: { runId: "run-multiple-exporters" } }), {})
    await vi.waitFor(() => expect(gated.traceLog).toBeDefined())
    await gated.append("application.progress")
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(blocked).toHaveBeenCalledTimes(1))

    gated.release()
    await active
    await vi.advanceTimersByTimeAsync(10_000)
    expect(failing).toHaveBeenCalledTimes(1)
    expect(blocked).toHaveBeenCalledTimes(1)

    exportGate.resolve()
    await vi.waitFor(() => expect(blocked).toHaveBeenCalledTimes(3))
    await host.settle()
    expect(failing).toHaveBeenCalledTimes(3)
    expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({ capability_ids: expect.arrayContaining(["blocked"]), phase: "live" }))
    expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({ capability_ids: expect.arrayContaining(["blocked"]), phase: "terminal" }))
  })

  it("exports separate spans when invocations reuse a host trace and log", async () => {
    const host = hostRuntime()
    const telemetry = vi.fn()
    const traceLog = createTraceEventLog()
    const runtime = host.context({ capabilities: {}, trace: { id: "host-trace" }, traceLog })
    const agent = defineAgent({ capabilities: [telemetryCapability(telemetry)], driver: { run: () => "ok" } })

    await runAgentWithContext(agent, runtime, {})
    await runAgentWithContext(agent, runtime, {})
    await host.settle()

    expect(telemetry).toHaveBeenCalledTimes(2)
    const [first, second] = telemetry.mock.calls.map(call => call[0].spans[0])
    expect(first.attributes["agent.invocation.id"]).not.toBe(second.attributes["agent.invocation.id"])
    expect(first.spanId).not.toBe(second.spanId)
    expect(first.attributes["vitehub.trace.id"]).toBe("host-trace")
    expect(second.attributes["vitehub.trace.id"]).toBe("host-trace")
  })

  it("exports Capability setup failures without replacing the original error", async () => {
    const host = hostRuntime()
    const telemetry = vi.fn()
    const agent = defineAgent({
      capabilities: [
        telemetryCapability(telemetry),
        defineCapability({ id: "broken", prepare() { throw new Error("Capability setup failed") } }),
      ],
      driver: { run: () => "unreachable" },
    })

    await expect(runAgentWithContext(agent, host.context({ run: { runId: "run-setup-failure" } }), {})).rejects.toThrow("Capability setup failed")
    await host.settle()

    expect(telemetry).toHaveBeenCalledTimes(1)
    expect(telemetry.mock.calls[0]![0].spans[0]).toMatchObject({
      attributes: { "error.message": "Capability setup failed" },
      status: { code: "ERROR", message: "Capability setup failed" },
    })
  })

  it("exports run-event binding failures when waitUntil also throws", async () => {
    const telemetry = vi.fn()
    const agent = defineAgent({
      capabilities: [telemetryCapability(telemetry)],
      runEvents: {} as never,
      driver: { run: () => "unreachable" },
    })

    await expect(runAgentWithContext(agent, {
      memo: vi.fn(),
      run: { runId: "run-events-failure" },
      runtime: "unknown",
      waitUntil() { throw new Error("waitUntil unavailable") },
    }, {})).rejects.toThrow("defineAgent({ runEvents }) requires a definition created by defineAgentRunEvents()")
    await vi.waitFor(() => expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({
      spans: [expect.objectContaining({ status: expect.objectContaining({ code: "ERROR" }) })],
    })))
  })

  it("exports Driver resolution failures", async () => {
    const host = hostRuntime()
    const telemetry = vi.fn()
    const agent = defineAgent({
      capabilities: [telemetryCapability(telemetry)],
      driver: { model: () => { throw new Error("Model resolution failed") } },
    })

    await expect(runAgentWithContext(agent, host.context({ run: { runId: "run-driver-failure" } }), {})).rejects.toThrow("Model resolution failed")
    await host.settle()

    expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({
      spans: [expect.objectContaining({ status: { code: "ERROR", message: "Model resolution failed" } })],
    }))
  })

  it("exports capacity admission failures after closing the prepared invocation", async () => {
    const gate = deferred()
    const started = deferred()
    const host = hostRuntime()
    const telemetry = vi.fn()
    const agent = defineAgent({
      capabilities: [telemetryCapability(telemetry)],
      driver: {
        capacity: { concurrency: 1 },
        async run() {
          started.resolve()
          await gate.promise
          return "ok"
        },
      },
    })
    const runtime = (runId: string) => host.context({ run: { runId } })

    const active = runAgentWithContext(agent, runtime("run-active"), {})
    await started.promise
    await expect(runAgentWithContext(agent, runtime("run-rejected"), {})).rejects.toMatchObject({ code: "AGENT_CAPACITY_QUEUE_FULL" })
    await vi.waitFor(() => expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({
      run: { runId: "run-rejected" },
      spans: [expect.objectContaining({ status: expect.objectContaining({ code: "ERROR" }) })],
    })))

    gate.resolve()
    await active
    await host.settle()
  })

  it("does not let telemetry failures change Agent output", async () => {
    const host = hostRuntime()
    const error = mutedConsoleError()
    const agent = defineAgent({
      capabilities: [telemetryCapability(() => { throw new Error("Console unavailable") })],
      driver: { run: () => "ok" },
    })

    await expect(runAgentWithContext(agent, host.context({ run: { runId: "run-export-failure" } }), {})).resolves.toBe("ok")
    await host.settle()

    expect(error).toHaveBeenCalledWith(expect.objectContaining({
      agent: {},
      component: "@vite-hub/agent",
      error: expect.objectContaining({
        message: "Console unavailable",
        name: "Error",
      }),
      event: "agent.telemetry.export.failed",
      invocation_id: expect.any(String),
      phase: "terminal",
      run_id: "run-export-failure",
      runtime: "unknown",
    }))
  })

  it("does not let cyclic telemetry preparation change Agent output", async () => {
    const host = hostRuntime()
    const error = mutedConsoleError()
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const traceLog = createTraceEventLog({ content: "content" })
    const agent = defineAgent({
      capabilities: [telemetryCapability(vi.fn())],
      driver: {
        async run(context) {
          await context.traceLog?.append({ attributes: { details: cyclic }, name: "application.content", type: "run" })
          return "ok"
        },
      },
    })

    await expect(runAgentWithContext(agent, host.context({ run: { runId: "run-cyclic-trace" }, traceLog }), {})).resolves.toBe("ok")
    await host.settle()
    expect(error).not.toHaveBeenCalled()
  })

  it("does not let waitUntil registration failures change Agent output", async () => {
    const telemetry = vi.fn()
    const agent = defineAgent({ capabilities: [telemetryCapability(telemetry)], driver: { run: () => "ok" } })

    await expect(runAgentWithContext(agent, {
      memo: vi.fn(),
      run: { runId: "run-wait-until-failure" },
      runtime: "unknown",
      waitUntil() { throw new Error("waitUntil unavailable") },
    }, {})).resolves.toBe("ok")
    await vi.waitFor(() => expect(telemetry).toHaveBeenCalledOnce())
  })
})
