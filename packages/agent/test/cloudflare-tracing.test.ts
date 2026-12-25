import { describe, expect, it, vi } from "vitest"

import { createTraceEventLog } from "@vite-hub/runtime"
import { traceEventsToOpenTelemetrySpans } from "@vite-hub/runtime/internal/trace"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"
import { toAgentStreamEvent } from "../src/agent-output.ts"
import { traceAgentStreamEvent } from "../src/trace.ts"
import { cloudflareTracing } from "../src/cloudflare/tracing.ts"
import type { AgentTelemetryTracesExportContext } from "../src/types.ts"

const traceId = "0123456789abcdef0123456789abcdef"

function span(name: string, spanId: string, attributes: Record<string, unknown>, parentSpanId?: string) {
  return {
    attributes,
    endTime: "2026-01-01T00:00:01.000Z",
    events: [{ name: "event", time: "2026-01-01T00:00:00.500Z" }],
    name,
    ...(parentSpanId ? { parentSpanId } : {}),
    spanId,
    startTime: "2026-01-01T00:00:00.000Z",
    status: { code: "OK" as const },
    traceId,
  }
}

function tracesContext(spans: AgentTelemetryTracesExportContext["spans"], env: Record<string, unknown>): AgentTelemetryTracesExportContext {
  return {
    agent: { name: "booking-agent" },
    run: { runId: "run-1", threadId: "thread-1" },
    runtime: { capabilities: {}, cloudflare: { env }, memo: vi.fn(), runtime: "cloudflare-agents", runtimeConfig: {}, waitUntil: vi.fn() },
    signal: "traces",
    spans,
  }
}

function exporterOf(options?: Parameters<typeof cloudflareTracing>[0]) {
  const exporter = cloudflareTracing(options).telemetry?.exporter
  if (!exporter) throw new Error("Expected a telemetry exporter.")
  return exporter
}

function sentSpans(ingest: ReturnType<typeof vi.fn>) {
  const payload = ingest.mock.calls[0]![0]
  return payload.resourceSpans[0].scopeSpans[0].spans as Array<{ attributes: Array<{ key: string, value: Record<string, string> }>, name: string, parentSpanId?: string, spanId: string }>
}

function attributeValue(item: { attributes: Array<{ key: string, value: Record<string, string> }> }, key: string) {
  return Object.values(item.attributes.find(attribute => attribute.key === key)?.value ?? {})[0]
}

const runSpan = span("vitehub.run", "00000000000000a1", { "gen_ai.operation.name": "invoke_agent", "vitehub.run.id": "run-1" })
const chatSpan = span("chat gpt-5", "00000000000000a2", { "gen_ai.operation.name": "chat", "gen_ai.request.model": "gpt-5", "gen_ai.usage.input_tokens": 12 }, "00000000000000a1")
const toolSpan = span("execute_tool lookup", "00000000000000a3", {
  "gen_ai.operation.name": "execute_tool",
  "gen_ai.tool.name": "lookup",
  "tool.input": { query: "slots" },
  "tool.output": "3 slots",
}, "00000000000000a1")
const stepSpan = span("agent.workspace.materialize", "00000000000000a4", { "vitehub.step.id": "materialize" }, "00000000000000a1")
const approvalSpan = span("agent.approval", "00000000000000a5", { "approval.name": "lookup" }, "00000000000000a4")

describe("cloudflareTracing", () => {
  it("sends agent spans with Cloudflare names and identity", async () => {
    const ingest = vi.fn(async () => new Response(null, { status: 200 }))
    await exporterOf({ agentId: "booking-agent-production" })(tracesContext([runSpan, chatSpan, toolSpan, stepSpan, approvalSpan], { OTLP: { ingest } }))

    expect(ingest).toHaveBeenCalledTimes(1)
    const spans = sentSpans(ingest)
    expect(spans.map(item => item.name)).toEqual(["invoke_agent booking-agent", "chat gpt-5", "execute_tool lookup", "tool_approval lookup"])
    expect(attributeValue(spans[2]!, "gen_ai.tool.call.arguments")).toBeUndefined()
    expect(attributeValue(spans[2]!, "gen_ai.tool.call.result")).toBeUndefined()
    expect(spans[3]!.parentSpanId).toBe("00000000000000a1")
    for (const item of spans.slice(0, 2)) {
      expect(attributeValue(item, "gen_ai.agent.name")).toBe("booking-agent")
      expect(attributeValue(item, "gen_ai.agent.id")).toBe("booking-agent-production")
      expect(attributeValue(item, "gen_ai.conversation.id")).toBe("thread-1")
    }
    expect(attributeValue(spans[3]!, "gen_ai.operation.name")).toBe("execute_tool")
    expect(attributeValue(spans[1]!, "gen_ai.usage.input_tokens")).toBe("12")
  })

  it("keeps the parent tool from a separate invocation export", async () => {
    const ingest = vi.fn(async () => new Response(null))
    const child = { ...runSpan, parentSpanId: toolSpan.spanId }
    await exporterOf()(tracesContext([child, chatSpan], { OTLP: { ingest } }))
    expect(sentSpans(ingest)[0]!.parentSpanId).toBe(toolSpan.spanId)
  })

  it("encodes large integers and cycles in tool results", async () => {
    const ingest = vi.fn(async () => new Response(null))
    const result: Record<string, unknown> = { id: 9007199254740993n }
    result.self = result
    const tool = { ...toolSpan, attributes: { ...toolSpan.attributes, "tool.output": result } }
    await exporterOf({ content: true })(tracesContext([runSpan, tool], { OTLP: { ingest } }))
    expect(attributeValue(sentSpans(ingest)[1]!, "gen_ai.tool.call.result")).toBe('{"id":"9007199254740993","self":"[Circular]"}')
  })

  it("keeps selected tool errors and their full stack", async () => {
    const ingest = vi.fn(async () => new Response(null))
    const message = "failure".repeat(100)
    const failed = {
      ...toolSpan,
      events: [{ name: "agent.tool.error", time: toolSpan.endTime, attributes: { "tool.error": message, "error.stack": "full stack" } }],
      status: { code: "ERROR" as const },
    }
    await exporterOf({ content: { errors: true } })(tracesContext([runSpan, failed], { OTLP: { ingest } }))
    const tool = sentSpans(ingest)[1]!
    expect(tool).toMatchObject({ status: { code: 2, message } })
    expect(attributeValue(tool, "error.stack")).toBe("full stack")
    expect(attributeValue(tool, "gen_ai.tool.call.arguments")).toBeUndefined()
  })

  it("maps tool content and takes the conversation id from the option", async () => {
    const ingest = vi.fn(async () => new Response(null, { status: 200 }))
    await exporterOf({ binding: "TRACES", content: { toolCalls: true }, conversationId: "conversation-9" })(tracesContext([runSpan, toolSpan], { TRACES: { ingest } }))

    const [run, tool] = sentSpans(ingest)
    expect(attributeValue(run!, "gen_ai.conversation.id")).toBe("conversation-9")
    expect(attributeValue(run!, "gen_ai.agent.id")).toBe("booking-agent")
    expect(attributeValue(tool!, "gen_ai.tool.call.arguments")).toBe('{"query":"slots"}')
    expect(attributeValue(tool!, "gen_ai.tool.call.result")).toBe("3 slots")
  })

  it("filters nested driver messages and drops opaque payloads", async () => {
    const ingest = vi.fn(async () => new Response(null))
    const messages = [
      { role: "system", content: "private rules" },
      { role: "tool", content: "private output" },
      { role: "assistant", parts: [{ type: "text", content: "answer" }, { type: "tool_call", arguments: "private input", error: "private error" }] },
    ]
    const chat = { ...chatSpan, attributes: { ...chatSpan.attributes, "gen_ai.input.messages": messages, "gen_ai.output.messages": JSON.stringify(messages), "gen_ai.prompt": messages, "gen_ai.completion": JSON.stringify(messages) } }
    const run = { ...runSpan, attributes: { ...runSpan.attributes, "gen_ai.input.messages": "private opaque" } }
    await exporterOf({ content: { messages: true } })(tracesContext([run, chat], { OTLP: { ingest } }))
    expect(JSON.stringify(sentSpans(ingest))).not.toContain("private")
    for (const key of ["gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.prompt", "gen_ai.completion"]) expect(attributeValue(sentSpans(ingest)[1]!, key)).toContain("answer")
  })

  it("keeps structured chat messages when the run also has a prompt and result", async () => {
    const ingest = vi.fn(async () => new Response(null))
    const run = {
      ...runSpan,
      attributes: { ...runSpan.attributes, "result.text": "plain answer" },
      events: [{ name: "start", time: runSpan.startTime, attributes: { "input.prompt": "plain question" } }],
    }
    const input = JSON.stringify([{ role: "user", parts: [{ type: "text", content: "history" }] }])
    const output = JSON.stringify([{ role: "assistant", parts: [{ type: "tool_call", name: "lookup" }] }])
    const chat = { ...chatSpan, attributes: { ...chatSpan.attributes, "gen_ai.input.messages": input, "gen_ai.output.messages": output } }
    await exporterOf({ content: true })(tracesContext([run, chat], { OTLP: { ingest } }))
    const sent = sentSpans(ingest)[1]!
    expect(attributeValue(sent, "gen_ai.input.messages")).toBe(input)
    expect(attributeValue(sent, "gen_ai.output.messages")).toBe(output)
  })

  it.each(["Found.", "Fo", ""])("keeps streamed text on its own chat across a tool call with final delta %j", async (delta) => {
    const ingest = vi.fn(async () => new Response(null))
    const first = { ...chatSpan, attributes: { ...chatSpan.attributes, "model.call.id": "first" } }
    const second = { ...chatSpan, spanId: "00000000000000a5", attributes: { ...chatSpan.attributes, "model.call.id": "second" } }
    const run = {
      ...runSpan,
      attributes: { ...runSpan.attributes, "result.text": "Checking.Found." },
      events: [
        { name: "agent.message.delta", time: chatSpan.startTime, attributes: { "message.model.call.id": "first", "message.role": "assistant", "message.content": "Checking." } },
        ...(delta ? [{ name: "agent.message.delta", time: second.startTime, attributes: { "message.model.call.id": "second", "message.role": "assistant", "message.content": delta } }] : []),
      ],
    }
    await exporterOf({ content: { messages: true } })(tracesContext([run, first, toolSpan, second], { OTLP: { ingest } }))
    const spans = sentSpans(ingest)
    expect(attributeValue(spans[1]!, "gen_ai.output.messages")).toContain("Checking.")
    expect(attributeValue(spans[3]!, "gen_ai.output.messages")).toContain("Found.")
    expect(attributeValue(spans[3]!, "gen_ai.output.messages")).not.toContain("Checking.")
  })

  it.each([false, true])("requires error selection for failed tool outputs (errors=%s)", async (errors) => {
    const ingest = vi.fn(async () => new Response(null))
    const failed = {
      ...toolSpan,
      attributes: { ...toolSpan.attributes, "tool.output": "private output", "gen_ai.tool.call.result": "private driver output" },
      status: { code: "ERROR" as const },
    }
    await exporterOf({ content: { toolCalls: true, errors } })(tracesContext([runSpan, failed], { OTLP: { ingest } }))
    expect(attributeValue(sentSpans(ingest)[1]!, "gen_ai.tool.call.result")).toBe(errors ? "private output" : undefined)
  })

  it("uses the complete final answer over partial stream deltas", async () => {
    const ingest = vi.fn(async () => new Response(null))
    const run = {
      ...runSpan,
      attributes: { ...runSpan.attributes, "result.text": "complete answer" },
      events: [{ name: "delta", time: runSpan.endTime, attributes: { "message.role": "assistant", "message.content": "answer" } }],
    }
    await exporterOf({ content: { messages: true } })(tracesContext([run, chatSpan], { OTLP: { ingest } }))
    expect(attributeValue(sentSpans(ingest)[1]!, "gen_ai.output.messages")).toContain("complete answer")
  })

  it("parents approvals by call id when the same tool runs twice", async () => {
    const ingest = vi.fn(async () => new Response(null))
    const traceLog = createTraceEventLog()
    const context = {
      context: createAgentInvocationContextStore(),
      input: {},
      invoker: { id: "test" },
      runtime: { ...tracesContext([], {}).runtime, traceLog },
    }
    for (const id of ["one", "two"]) {
      await traceAgentStreamEvent(context, { id, name: "lookup", type: "tool-call" })
    }
    for (const toolCallId of ["two", "one"]) {
      const event = toAgentStreamEvent({ approvalId: `approval-${toolCallId}`, toolCall: { toolCallId, toolName: "lookup" }, type: "tool-approval-request" })
      expect(event).toMatchObject({ name: "lookup", toolCallId })
      await traceAgentStreamEvent(context, event!)
    }
    await exporterOf()(tracesContext(traceEventsToOpenTelemetrySpans(traceLog.entries()), { OTLP: { ingest } }))
    const [, first, second, approveSecond, approveFirst] = sentSpans(ingest)
    expect(approveSecond!.parentSpanId).toBe(second!.spanId)
    expect(approveFirst!.parentSpanId).toBe(first!.spanId)
  })

  it.each([false, true, { messages: true }])("exports selected runtime chat content with content=%j", async (content) => {
    const ingest = vi.fn(async () => new Response(null))
    const traceLog = createTraceEventLog({ content: content ? "content" : "metadata" })
    await traceLog.append({ name: "vitehub.agent.configured", type: "run", attributes: {
      "vitehub.agent.configuration": { instructions: ["private rules"], tools: [{ name: "lookup", description: "private definition" }] },
    } })
    await traceLog.append({ name: "agent.invocation.start", type: "run", attributes: {
      "input.messages": [{ role: "user", parts: [
        { type: "text", text: "private question" },
        { type: "tool-lookup", input: "sensitive argument", output: "sensitive result", errorText: "sensitive error" },
        { type: "approval-request", input: "sensitive approval" },
      ] }],
    } })
    await traceLog.append({ name: "agent.model.call.start", type: "run", attributes: { "model.call.id": "model:1", "gen_ai.operation.name": "chat" } })
    for (const text of ["private ", "answer"]) {
      await traceAgentStreamEvent({
        context: createAgentInvocationContextStore(),
        input: {},
        invoker: { id: "test" },
        runtime: { ...tracesContext([], {}).runtime, traceLog },
      }, { id: "reply", text, type: "text-delta" })
    }
    await exporterOf({ content })(tracesContext(traceEventsToOpenTelemetrySpans(traceLog.entries()), { OTLP: { ingest } }))
    const spans = sentSpans(ingest)
    if (!content) {
      expect(JSON.stringify(spans)).not.toContain("private")
      return
    }
    const chat = spans[1]!
    expect(attributeValue(chat, "gen_ai.input.messages")).toContain("private question")
    expect(attributeValue(chat, "gen_ai.output.messages")).toContain("private answer")
    if (content !== true) {
      expect(JSON.stringify(chat)).not.toContain("sensitive")
      expect(attributeValue(chat, "gen_ai.system_instructions")).toBeUndefined()
      expect(attributeValue(chat, "gen_ai.tool.definitions")).toBeUndefined()
      return
    }
    expect(attributeValue(chat, "gen_ai.input.messages")).toContain("sensitive argument")
    expect(attributeValue(chat, "gen_ai.system_instructions")).toContain("private rules")
    expect(attributeValue(chat, "gen_ai.tool.definitions")).toContain("private definition")
  })

  it("keeps content off unless the capability asks for it", () => {
    expect(cloudflareTracing().telemetry?.content).toBeUndefined()
    expect(cloudflareTracing({ content: { messages: true } }).telemetry?.content).toEqual({ messages: true })
  })

  it("fails with a fix when the binding is missing or rejects the spans", async () => {
    await expect(exporterOf()(tracesContext([runSpan], {}))).rejects.toMatchObject({ code: "AGENT_CLOUDFLARE_TRACING_BINDING" })
    const ingest = vi.fn(async () => new Response(null, { status: 400 }))
    await expect(exporterOf()(tracesContext([runSpan], { OTLP: { ingest } }))).rejects.toMatchObject({ code: "AGENT_CLOUDFLARE_TRACING_REJECTED" })
  })
})
