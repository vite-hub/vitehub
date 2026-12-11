import { describe, expect, it } from "vitest"

import { parseStoredAgentInvocationRecord, parseStoredAgentInvocationSummary } from "../src/invocations/stored-record.ts"

const timestamp = "2026-01-01T00:00:00.000Z"

describe("stored Agent Invocation record parser", () => {
  it("parses a valid stored record and summary with nested fields", () => {
    const baseSummary = {
      agentName: "reviewer",
      annotations: { triggeredBy: "cli", attempt: 1, dryRun: false, empty: null },
      capabilityIds: ["search"],
      createdAt: timestamp,
      error: {
        cause: { message: "inner" },
        code: "AGENT_FAILED",
        details: { step: 2 },
        errors: [{ message: "leaf" }],
        message: "outer",
        status: 500,
      },
      executionMode: "workflow" as const,
      id: "inv-1",
      observationLimits: { flushTimeoutMs: 1000, maxBytes: 1024, maxCount: 10, maxStringLength: 256 },
      status: "failed" as const,
      traceId: "trace-1",
      updatedAt: timestamp,
      workflow: { id: "wf-1", name: "review", provider: "cloudflare" },
    }
    const baseRecord = {
      ...baseSummary,
      observations: [
        {
          activity: { owner: "agent" as const, phase: "execution" as const },
          attributes: { "capability.id": "search" },
          name: "agent.tool.call",
          payload: { value: { ok: true }, visibility: "public" as const },
          sequence: 1,
          timestamp,
          trace: { id: "trace-1", parentId: "parent-1", sampled: true },
          type: "run" as const,
        },
      ],
    }

    expect(parseStoredAgentInvocationSummary(JSON.stringify(baseSummary), 7, "D1")).toEqual({
      ...baseSummary,
      cursor: "7",
    })
    expect(parseStoredAgentInvocationRecord(JSON.stringify(baseRecord), 7, "Postgres")).toEqual({
      ...baseRecord,
      cursor: "7",
    })
  })

  it("rejects malformed JSON and invalid stored record shapes", () => {
    expect(() => parseStoredAgentInvocationRecord("{bad json", 1, "D1")).toThrow(/not valid JSON/)
    expect(() => parseStoredAgentInvocationSummary("{bad json", 1, "Postgres")).toThrow(/not valid JSON/)

    expect(() => parseStoredAgentInvocationRecord(JSON.stringify({ id: "inv-1", status: "unknown" }), 1, "D1")).toThrow(/invalid shape/)
    expect(() => parseStoredAgentInvocationSummary(JSON.stringify({ id: "inv-1", status: "unknown" }), 1, "Postgres")).toThrow(/invalid shape/)

    expect(() => parseStoredAgentInvocationRecord(JSON.stringify({
      createdAt: timestamp,
      id: "inv-1",
      observations: [{ name: "agent.tool.call", sequence: "bad", timestamp, type: "run" }],
      status: "running",
      traceId: "trace-1",
      updatedAt: timestamp,
    }), 1, "D1")).toThrow(/invalid shape/)

    expect(() => parseStoredAgentInvocationSummary(JSON.stringify({
      createdAt: timestamp,
      id: 123,
      status: "running",
      traceId: "trace-1",
      updatedAt: timestamp,
    }), 1, "Postgres")).toThrow(/invalid shape/)
  })
})
