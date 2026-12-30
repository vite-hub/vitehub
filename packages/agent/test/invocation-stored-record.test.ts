import { describe, expect, it } from "vitest"

import { parseStoredAgentInvocationRecord, parseStoredAgentInvocationSummary, serializeStoredAgentInvocation } from "../src/invocations/stored-record.ts"

const timestamp = "2026-01-01T00:00:00.000Z"
const summary = { createdAt: timestamp, id: "legacy", status: "failed" as const, traceId: "trace", updatedAt: timestamp }
const observation = { name: "agent.tool.call", sequence: 1, timestamp, type: "run" as const }

describe("stored Agent Invocation record parser", () => {
  it("reads legacy JSON with omitted error messages and public payload values", () => {
    const legacy = { ...summary, error: { cause: {}, errors: [{}] } }
    expect(parseStoredAgentInvocationSummary(JSON.stringify(legacy), 1, "Postgres").error).toEqual({
      cause: { message: "Unknown error" },
      errors: [{ message: "Unknown error" }],
      message: "Unknown error",
    })
    const record = { ...legacy, observations: [{ ...observation, payload: { visibility: "public" } }] }
    const parsed = parseStoredAgentInvocationRecord(JSON.stringify(record), 1, "D1")
    expect(parsed.observations[0]?.payload).toStrictEqual({ value: undefined, visibility: "public" })
  })

  it("round-trips diagnostics, public payloads, and own dictionary keys through JSON", () => {
    const fields = { ["__proto__"]: "data", constructor: "billing", prototype: "v2" }
    const input = {
      ...summary,
      annotations: fields,
      error: { cause: Object.assign(new Error("inner"), { cause: undefined }), details: fields, message: "outer" },
      observations: [{ ...observation, attributes: fields, payload: { value: undefined, visibility: "public" as const } }],
    }
    const parsed = parseStoredAgentInvocationRecord(serializeStoredAgentInvocation(input), 1, "Postgres")
    expect(parsed.error?.cause?.message).toBe("inner")
    expect(parsed.observations[0]?.payload).toStrictEqual({ value: undefined, visibility: "public" })
    for (const dictionary of [parsed.annotations, parsed.error?.details, parsed.observations[0]?.attributes]) {
      expect(Object.entries(dictionary ?? {})).toEqual(Object.entries(fields))
    }
  })

  it.each([
    { annotations: ["value"] },
    { annotations: { constructor: { invalid: true } } },
    { error: { details: ["value"], message: "failed" } },
    { observations: [{ ...observation, attributes: ["value"] }] },
  ])("rejects invalid dictionaries: %j", (fields) => {
    expect(() => parseStoredAgentInvocationRecord(JSON.stringify({ ...summary, observations: [], ...fields }), 1, "D1")).toThrow(/invalid shape/)
  })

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

    const summaryWithUsage = {
      ...baseSummary,
      usage: {
        calls: [{ model: "gpt-5.4", totalTokens: 12 }, {}],
        cost: { display: "$0.02", estimated: false, source: "provider", usd: "0.02" },
        inputTokens: 8,
        model: "gpt-5.4",
        outputTokens: 4,
        totalTokens: 12,
      },
      usageIncomplete: true,
    }
    expect(parseStoredAgentInvocationSummary(serializeStoredAgentInvocation(summaryWithUsage), 9, "D1")).toEqual({
      ...summaryWithUsage,
      cursor: "9",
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
