import { describe, expect, it } from "vitest"

import { agentTraceObservationNames, agentTraceSpans, agentTraceSummary } from "../src/traces.ts"

const record = { agentName: "support", completedAt: "2026-12-19T10:02:05.000Z", createdAt: "2026-12-19T10:00:00.000Z", status: "completed", updatedAt: "2026-12-19T10:02:05.000Z" } as const
const entry = (name: string, sequence: number, timestamp: string, attributes: Record<string, unknown>) => ({ attributes, name, sequence, timestamp, type: "run" as const })

describe("agent trace spans", () => {
  it("prefers recorded tool timing and leaves missing durations unknown", () => {
    const spans = agentTraceSpans([
      entry("agent.tool.start", 1, record.createdAt, { "step.id": "a" }),
      entry("agent.tool.finish", 2, record.completedAt, { "step.id": "a", "tool.durationMs": 12 }),
      entry("agent.tool.error", 3, record.completedAt, { "step.id": "b", "tool.durationMs": 34 }),
      entry("agent.tool.finish", 4, record.completedAt, { "step.id": "c" }),
      entry("agent.tool.finish", 5, record.completedAt, { "step.id": "b", "tool.durationMs": 34 }),
    ])
    expect(spans[1]?.status).toBe("error")
    expect(spans.map(span => span.durationMs)).toEqual([12, 34, undefined])
  })

  it("links native children to the root and preserves their outcomes", () => {
    const events = [
      entry("agent.invocation.start", 1, record.createdAt, {}),
      entry("agent.invocation.child.start", 2, record.createdAt, { "agent.invocation.child.id": "a" }),
      entry("agent.invocation.child.start", 3, record.createdAt, { "agent.invocation.child.id": "b" }),
      entry("agent.invocation.child.finish", 4, record.completedAt, { "agent.invocation.child.id": "b", "agent.invocation.child.status": "cancelled" }),
      entry("agent.invocation.child.finish", 5, record.completedAt, { "agent.invocation.child.id": "a", "agent.invocation.child.status": "failed", "agent.invocation.child.durationMs": 42 }),
    ]
    expect(agentTraceSpans(events.filter(event => agentTraceObservationNames.includes(event.name)))).toMatchObject([
      { id: "agent.invocation" },
      { durationMs: 42, id: "a", kind: "agent", parentId: "agent.invocation", status: "error" },
      { id: "b", parentId: "agent.invocation", status: "cancelled" },
    ])
  })

  it("pairs each native approval decision with its own request", () => {
    const spans = agentTraceSpans([
      entry("agent.approval.request", 1, "2026-12-19T10:00:00.000Z", { "approval.id": "a" }),
      entry("agent.approval.request", 2, "2026-12-19T10:00:01.000Z", { "approval.id": "b" }),
      entry("agent.approval.decision", 3, "2026-12-19T10:00:02.000Z", { "approval.id": "a" }),
    ])
    expect(spans).toMatchObject([
      { id: "a", durationMs: 2_000, status: "ok" },
      { id: "b", status: "running" },
    ])
  })

  it("ends a cancelled Invocation without counting an error", () => {
    const observations = [
      entry("agent.invocation.start", 1, "2026-12-19T10:00:00.000Z", {}),
      entry("agent.invocation.cancelled", 2, "2026-12-19T10:00:01.000Z", {}),
    ]
    const spans = agentTraceSpans(observations.filter(event => agentTraceObservationNames.includes(event.name)))
    expect(spans[0]).toMatchObject({ durationMs: 1_000, status: "cancelled" })
    expect(agentTraceSummary({ ...record, status: "cancelled" }, spans).errors).toBe(0)
  })

  it("pairs start and finish by span identity and nests by the parent id", () => {
    const spans = agentTraceSpans([
      entry("agent.subagent.start", 1, "2026-12-19T10:00:00.000Z", { "otlp.span.id": "a", "gen_ai.agent.name": "researcher" }),
      entry("agent.tool.start", 2, "2026-12-19T10:00:01.000Z", { "gen_ai.tool.name": "search", "otlp.span.id": "b", "otlp.span.parent_id": "a" }),
      entry("agent.tool.error", 3, "2026-12-19T10:00:02.500Z", { "otlp.span.id": "b", "otlp.span.parent_id": "a" }),
      entry("agent.subagent.finish", 4, "2026-12-19T10:00:03.000Z", { "otlp.span.id": "a" }),
    ])
    expect(spans).toEqual([
      { durationMs: 3_000, id: "a", kind: "agent", name: "researcher", startedAt: "2026-12-19T10:00:00.000Z", status: "ok" },
      { durationMs: 1_500, id: "b", kind: "tool", name: "search", parentId: "a", startedAt: "2026-12-19T10:00:01.000Z", status: "error", tool: "search" },
    ])
  })

  it("skips observations whose prefix is an Object.prototype member", () => {
    expect(agentTraceSpans([
      entry("constructor.start", 1, "2026-12-19T10:00:00.000Z", {}),
      entry("toString.finish", 2, "2026-12-19T10:00:01.000Z", {}),
    ])).toEqual([])
  })

  it("keeps content out unless it is asked for", () => {
    const observations = [
      entry("agent.model.call.start", 1, "2026-12-19T10:00:00.000Z", { "model.call.id": "g:1", "input.messages": "secret" }),
      entry("agent.model.call.finish", 2, "2026-12-19T10:00:01.000Z", { "model.call.id": "g:1", "output.text": "answer" }),
    ]
    expect(agentTraceSpans(observations)[0]).not.toHaveProperty("content")
    expect(agentTraceSpans(observations, { content: true })[0]?.content).toEqual({ "input.messages": "secret", "output.text": "answer" })
  })
})

describe("agent trace summary", () => {
  it.each(["finish", "cancelled", "error"])("uses terminal usage once on %s", (suffix) => {
    const observations = [
      entry("agent.model.call.finish", 1, record.createdAt, { "gen_ai.usage.input_tokens": 10 }),
      entry(`agent.invocation.${suffix}`, 2, record.completedAt, { "usage.partial": suffix !== "finish", "usage.record": { usage: { totalTokens: 42 } } }),
    ]
    expect(agentTraceSummary({ ...record, id: "run", observations }, agentTraceSpans(observations)).tokens).toBe(42)
  })

  it("writes one line with plural nouns and a short token count", () => {
    const spans = agentTraceSpans([
      entry("agent.model.call.start", 1, "2026-12-19T10:00:00.000Z", { "model.call.id": "g:1" }),
      entry("agent.model.call.finish", 2, "2026-12-19T10:00:01.000Z", { "gen_ai.usage.input_tokens": 1_000_000, "gen_ai.usage.output_tokens": 500_000, "model.call.id": "g:1" }),
      entry("agent.tool.start", 3, "2026-12-19T10:00:01.000Z", { "step.id": "t" }),
      entry("agent.tool.error", 4, "2026-12-19T10:00:02.000Z", { "step.id": "t" }),
    ])
    expect(agentTraceSummary(record, spans).line).toBe("support ran 2m 5s, 1 model call, 1 tool call, 1.5M tokens, 1 error")
  })

  it("stops counting time when a run fails or is cancelled", () => {
    const run = { createdAt: record.createdAt, updatedAt: record.updatedAt }
    const terminal = "2026-12-19T10:00:01.000Z"
    expect(agentTraceSummary({ ...run, failedAt: terminal, status: "failed" }, []).durationMs).toBe(1000)
    expect(agentTraceSummary({ ...run, cancelledAt: terminal, status: "cancelled" }, []).durationMs).toBe(1000)
  })

  it("says a run is running until it finishes", () => {
    expect(agentTraceSummary({ createdAt: record.createdAt, status: "running", updatedAt: record.updatedAt }, []).line).toBe("run is running, 0 model calls, 0 tool calls, 0 tokens, 0 errors")
  })
})
