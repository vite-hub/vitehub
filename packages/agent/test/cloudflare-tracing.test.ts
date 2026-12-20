import { describe, expect, it, vi } from "vitest"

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
  return payload.resourceSpans[0].scopeSpans[0].spans as Array<{ attributes: Array<{ key: string, value: Record<string, string> }>, name: string, parentSpanId?: string }>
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
    expect(spans[3]!.parentSpanId).toBe("00000000000000a1")
    for (const item of spans.slice(0, 2)) {
      expect(attributeValue(item, "gen_ai.agent.name")).toBe("booking-agent")
      expect(attributeValue(item, "gen_ai.agent.id")).toBe("booking-agent-production")
      expect(attributeValue(item, "gen_ai.conversation.id")).toBe("thread-1")
    }
    expect(attributeValue(spans[3]!, "gen_ai.operation.name")).toBe("execute_tool")
    expect(attributeValue(spans[1]!, "gen_ai.usage.input_tokens")).toBe("12")
  })

  it("maps tool content and takes the conversation id from the option", async () => {
    const ingest = vi.fn(async () => new Response(null, { status: 200 }))
    await exporterOf({ binding: "TRACES", conversationId: "conversation-9" })(tracesContext([runSpan, toolSpan], { TRACES: { ingest } }))

    const [run, tool] = sentSpans(ingest)
    expect(attributeValue(run!, "gen_ai.conversation.id")).toBe("conversation-9")
    expect(attributeValue(run!, "gen_ai.agent.id")).toBe("booking-agent")
    expect(attributeValue(tool!, "gen_ai.tool.call.arguments")).toBe('{"query":"slots"}')
    expect(attributeValue(tool!, "gen_ai.tool.call.result")).toBe("3 slots")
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
