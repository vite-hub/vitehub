import { isRuntimeRecord } from "../src/internal/runtime-type.ts"
import { createClient } from "@libsql/client"
import { createTraceEventLog, deriveTraceRuns } from "@vite-hub/runtime"
import { traceEventsToOpenTelemetrySpans } from "@vite-hub/runtime/internal/trace"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { runInNewContext } from "node:vm"
import { describe, expect, it, vi } from "vitest"

import { agentInvocationId, defineAgent, defineCapability } from "../src/index.ts"
import { runAgentInline, runAgentWithContext, streamAgentInline } from "../src/internal/agent-run.ts"
import * as invocationModule from "../src/invocations.ts"
import { applyAgentInvocationStoreUpdate, bindAgentInvocations, byteBoundedObservations, observationLimits } from "../src/invocations.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/server.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { defaultAgentInvocationsMetadataContent } from "../src/invocations/default-core.ts"

import type { AgentInvocationListOptions } from "../src/invocations.ts"
import type { AgentInvocationStore } from "../src/server.ts"
import type { Client } from "@libsql/client"

const nodeMajor = Number(process.versions.node.split(".")[0])

const outcomeObservationNames = new Set(["agent.invocation.finish", "agent.stream.error"])

function runtime(runId: string, annotations?: Record<string, boolean | number | string | null>) {
  return {
    memo: vi.fn(),
    run: { annotations, runId },
    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    runtime: "unknown" as const,
    waitUntil: vi.fn(),
  }
}

function inspectableToolCapability() {
  return defineCapability({
    id: "search",
    tools: {
      search: {
        description: "Search indexed records.",
        inputSchema: {
          additionalProperties: false,
          properties: { query: { type: "string" } },
          required: ["query"],
          type: "object",
        },
        name: "search",
      },
    },
  })
}

describe("Agent Invocations", () => {
  it.each(["memory", "sqlite"] as const)("preserves and clears pending dispatch verification in the %s store", async backend => {
    const client = backend === "sqlite" ? createClient({ url: ":memory:" }) : undefined
    const store = client ? createLibsqlAgentInvocationStore({ client }) : createMemoryAgentInvocationStore()
    const timestamp = new Date().toISOString()
    const id = `pending-dispatch-${backend}`
    try {
      await store.create({ cancelWarningOwnerId: "original-owner", cancelWarningPending: true, createdAt: timestamp, id, observations: [], status: "pending", traceId: id, updatedAt: timestamp })
      await store.update(id, { cancelRequestedAt: timestamp, timestamp })
      expect(await store.getSummary(id)).toMatchObject({ cancelRequestedAt: timestamp, cancelWarningOwnerId: "original-owner", cancelWarningPending: true })
      expect(await store.claim(id, "owner", 30_000)).toBe(true)
      await store.update(id, { cancelWarningOwnerId: "replacement-owner", cancelWarningPending: true, timestamp }, "owner")
      expect(await store.getSummary(id)).toMatchObject({ cancelWarningOwnerId: "replacement-owner", cancelWarningPending: true })
      await store.update(id, { cancelNotEnforcedBy: "run", cancelWarningPending: false, status: "running", timestamp }, "owner")
      expect(await store.getSummary(id)).toMatchObject({ cancelNotEnforcedBy: "run", status: "running" })
      expect(await store.getSummary(id)).not.toHaveProperty("cancelWarningPending")
      expect(await store.getSummary(id)).not.toHaveProperty("cancelWarningOwnerId")
    }
    finally { client?.close() }
  })

  it("preserves direct libSQL list diagnostic codes", async () => {
    const client = createClient({ url: "file::memory:" })
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    try {
      await expect(store.list({ limit: 0 })).rejects.toMatchObject({ code: "AGENT_R0629" })
      // SAFETY: Deliberately violates the typed input to check runtime validation.
      await expect(store.list({ search: 1 } as unknown as AgentInvocationListOptions)).rejects.toMatchObject({ code: "AGENT_R0630" })
      await expect(store.list({ search: "x".repeat(257) })).rejects.toMatchObject({ code: "AGENT_R0631" })
      await expect(store.list({ cursor: "01" })).rejects.toMatchObject({ code: "AGENT_R0635" })
    }
    finally {
      client.close()
    }
  })

  it("retains terminal usage totals when raw and call evidence exceeds the byte budget", () => {
    const usage = { inputTokens: 5, outputTokens: 2, totalTokens: 7 }
    const result = byteBoundedObservations([{
      name: "agent.invocation.finish", type: "run", sequence: 1, timestamp: "2026-09-13T00:00:00.000Z",
      attributes: { "usage.record": { usage, raw: { text: "x".repeat(10_000) }, calls: Array.from({ length: 200 }, () => ({ usage })) } },
    }], observationLimits({ maxBytes: 512 }))
    expect(result.truncated).toBe(true)
    expect(result.observations).toHaveLength(1)
    expect(result.observations[0]?.attributes?.["usage.record"]).toEqual({ usage })
    expect(result.observations[0]?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(result.observations[0]?.attributes?.["vitehub.observation.truncatedAttributes"]).toEqual(["usage.record"])
    expect(new TextEncoder().encode(JSON.stringify(result.observations)).byteLength).toBeLessThanOrEqual(512)
  })

  it("retains canonical totals and cost when arbitrary usage details exceed the byte budget", () => {
    const usage = { inputTokens: 5, outputTokens: 2, totalTokens: 7 }
    const result = byteBoundedObservations([{
      name: "agent.invocation.finish", type: "run", sequence: 1, timestamp: "2026-09-13T00:00:00.000Z",
      attributes: { "usage.record": {
        usage: { ...usage, details: { text: "x".repeat(10_000) }, inputTokenDetails: { ["x".repeat(1_000)]: 5 } },
        cost: { usd: "0.01", estimated: true, display: "x".repeat(1_000), source: "custom" },
        response: { id: "x".repeat(1_000) },
      } },
    }], observationLimits({ maxBytes: 512 }))
    expect(result.truncated).toBe(true)
    expect(result.observations).toHaveLength(1)
    expect(result.observations[0]?.attributes?.["usage.record"]).toEqual({ usage, cost: { usd: "0.01", estimated: true } })
    expect(result.observations[0]?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(result.observations[0]?.attributes?.["vitehub.observation.truncatedAttributes"]).toEqual(["usage.record"])
    expect(new TextEncoder().encode(JSON.stringify(result.observations)).byteLength).toBeLessThanOrEqual(512)
  })

  it("names usage removed entirely by the byte budget and preserves existing names", () => {
    const result = byteBoundedObservations([{
      name: "agent.invocation.finish", type: "run", sequence: 1, timestamp: "2026-09-13T00:00:00.000Z",
      attributes: {
        "usage.record": { cost: { usd: "0." + "1".repeat(1_000) } },
        "vitehub.observation.truncated": true,
        "vitehub.observation.truncatedAttributes": ["message.content"],
      },
    }], observationLimits({ maxBytes: 512 }))
    expect(result.truncated).toBe(true)
    expect(result.observations).toHaveLength(1)
    expect(result.observations[0]?.attributes).not.toHaveProperty("usage.record")
    expect(result.observations[0]?.attributes?.["vitehub.observation.truncatedAttributes"]).toEqual(["message.content", "usage.record"])
    expect(new TextEncoder().encode(JSON.stringify(result.observations)).byteLength).toBeLessThanOrEqual(512)
  })

  it("keeps earlier unnamed truncation unnamed during byte-budget compaction", () => {
    const result = byteBoundedObservations([{
      name: "agent.invocation.finish", type: "run", sequence: 1, timestamp: "2026-09-13T00:00:00.000Z",
      attributes: {
        "usage.record": { usage: { totalTokens: 7 }, raw: "x".repeat(10_000) },
        "vitehub.observation.truncated": true,
      },
    }], observationLimits({ maxBytes: 512 }))
    expect(result.observations).toHaveLength(1)
    expect(result.observations[0]?.attributes?.["usage.record"]).toEqual({ usage: { totalTokens: 7 } })
    expect(result.observations[0]?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(result.observations[0]?.attributes).not.toHaveProperty("vitehub.observation.truncatedAttributes")
  })

  it.each(["https://example.com", "postgres://alice:hunter2@db.example"])("retains safe URI evidence across intervening events: %s", async (uri) => {
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("uri-event-boundary"))
    if (!journal) throw new Error("Expected an invocation journal")
    await journal.context.traceLog?.append({ name: "agent.message.delta", type: "run", attributes: { "message.id": "answer", "message.content": `See ${uri}` } })
    await journal.context.traceLog?.append({ name: "tool.call", type: "run", attributes: {} })
    await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run", attributes: {} })
    await journal.finish("completed")
    const record = await invocations.getByRunId("uri-event-boundary")
    expect(record?.observations.filter(entry => entry.name === "agent.message.delta").map(entry => entry.attributes?.["message.content"]).join("")).toBe(`See ${uri.replace("alice:hunter2", "[REDACTED]")}`)
  })

  it.each([
    ["basic explanation", " follows", "basic explanation follows"],
    ["API_TOKEN ?", "= sensitive;status=ok", "API_TOKEN ?= [REDACTED];status=ok"],
    ["PASSWORD +", "= sensitive;status=ok", "PASSWORD += [REDACTED];status=ok"],
    ["bearer of", " good news", "bearer of good news"],
    ["postgres://alice", ":hunter2@db.example/path", "postgres://[REDACTED]@db.example/path"],
  ])("retains ambiguous text across event boundaries: %s", async (prefix, suffix, expected) => {
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("ambiguous-event-boundary"))
    if (!journal) throw new Error("Expected an invocation journal")
    await journal.context.traceLog?.append({ name: "agent.message.delta", type: "run", attributes: { "message.id": "answer", "message.content": prefix } })
    await journal.context.traceLog?.append({ name: "tool.call", type: "run", attributes: {} })
    await journal.context.traceLog?.append({ name: "agent.message.delta", type: "run", attributes: { "message.id": "answer", "message.content": suffix } })
    await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run", attributes: {} })
    await journal.finish("completed")
    const record = await invocations.getByRunId("ambiguous-event-boundary")
    expect(record?.observations.filter(entry => entry.name === "agent.message.delta").map(entry => entry.attributes?.["message.content"]).join("")).toBe(expected)
  })

  it("flushes interleaved message identities and safe text before tool events", async () => {
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      driver: { async run(context) {
        for (const [id, text] of [["a", "A1"], ["b", "B1"], ["a", "A2"], ["c", "This is a"]]) {
          await context.traceLog?.append({ name: "agent.message.delta", type: "run", attributes: { "message.id": id, "message.content": text } })
        }
        await context.traceLog?.append({ name: "tool.call", type: "run", attributes: {} })
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("interleaved-messages"), {})
    const observations = (await invocations.getByRunId("interleaved-messages"))!.observations
    const beforeTool = observations.slice(0, observations.findIndex(entry => entry.name === "tool.call"))
    expect(beforeTool.filter(entry => entry.name === "agent.message.delta").map(entry => entry.attributes?.["message.content"]))
      .toEqual(["A1", "B1", "A2", "This is "])
  })

  it.each([
    ["Authorization: ", "ghp_sensitive", ";status=ok"],
    ["Authorization: ", "ghp_sensitive status=private", "\nstatus=ok"],
    ["Authorization: ", "x".repeat(300), "\nstatus=ok"],
    ["Proxy-Authorization: ", "raw-token+/=", "\nstatus=ok"],
    ['{"authorization":"', "sensitive-value", '", "status":"ok"}'],
    ["Authorization: token ", "ghp_sensitive", ";status=ok"],
    ["Authorization: ApiKey ", "sensitive-value", "\nstatus=ok"],
    ["Proxy-Authorization: Digest ", 'username="private", realm="hidden", response="sensitive"', ";status=ok"],
    ['{"authorization":"', "Custom-Auth sensitive-value", '", "status":"ok"}'],
  ])("redacts bounded custom authorization headers: %s", async (prefix, credential, suffix) => {
    const invocations = defineAgentInvocations({
      content: "content",
      // Every character also emits a tool event. Keep the complete test trace.
      observations: { maxCount: 1024 },
      store: createMemoryAgentInvocationStore(),
    })
    const padding = ".".repeat(512)
    const agent = defineAgent({
      driver: { async run(context) {
        for (const character of [padding, ...(prefix + credential + suffix)]) {
          await context.traceLog?.append({ name: "agent.message.delta", type: "run", attributes: { "message.id": "custom-auth", "message.content": character } })
          // Force each retained header fragment through an intervening-event flush.
          await context.traceLog?.append({ name: "tool.call", type: "run", attributes: {} })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("custom-authorization"), {})
    const observations = (await invocations.getByRunId("custom-authorization"))!.observations
    const content = observations.filter(entry => entry.name === "agent.message.delta").map(entry => entry.attributes?.["message.content"]).join("")
    expect(content).toBe(padding + prefix + "[REDACTED]" + suffix)
  })

  it.each(["password", "secret"].flatMap(key => ["characters", "events"].map(boundary => ({ key, boundary }))))("redacts YAML list $key after a $boundary flush", async ({ key, boundary }) => {
    const invocations = defineAgentInvocations({ content: "content", observations: { maxStringLength: 128 }, store: createMemoryAgentInvocationStore() })
    const prefix = `${boundary === "characters" ? ".".repeat(512) + "\n" : ""}config:\n  - `
    const agent = defineAgent({
      driver: { async run(context) {
        const chunks = [
          ...(boundary === "events" ? Array.from({ length: 31 }, () => "") : []),
          prefix,
          `${key}: "sensitive-value"\n    status: ok\n`,
        ]
        for (const chunk of chunks) {
          await context.traceLog?.append({ name: "agent.message.delta", type: "run", attributes: { "message.id": "yaml-list", "message.content": chunk } })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("yaml-list"), {})
    const observations = (await invocations.getByRunId("yaml-list"))!.observations
    const content = observations.filter(entry => entry.name === "agent.message.delta").map(entry => entry.attributes?.["message.content"]).join("")
    expect(content).toBe(`${prefix}${key}: "[REDACTED]"\n    status: ok\n`)
    expect(JSON.stringify(observations)).not.toContain("sensitive-value")
  })

  it.each(["api_token", "password", "secret"].flatMap(key => ["|", ">-", "|2-", "&credential |", "!!str >-", "&credential !!str |2-", "!<tag:yaml.org,2002:str> &credential >"].map(indicator => ({ key, indicator }))))("redacts YAML $key scalar $indicator across forced message flushes", async ({ key, indicator }) => {
    const invocations = defineAgentInvocations({ content: "content", observations: { maxCount: 1024 }, store: createMemoryAgentInvocationStore() })
    const text = `config:\n  ${key}: ${indicator}\n    sensitive-value\n    more-secret\n  status: ok\n`
    const agent = defineAgent({
      driver: { async run(context) {
        for (const character of text) {
          await context.traceLog?.append({ name: "agent.message.delta", type: "run", attributes: { "message.id": "yaml", "message.content": character } })
          await context.traceLog?.append({ name: "tool.call", type: "run", attributes: {} })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("yaml-scalar"), {})
    const observations = (await invocations.getByRunId("yaml-scalar"))!.observations
    const content = observations.filter(entry => entry.name === "agent.message.delta").map(entry => entry.attributes?.["message.content"]).join("")
    expect(content).toBe(`config:\n  ${key}:[REDACTED]\n  status: ok\n`)
  })

  it.each([2, 100, 400])("rejects configuration updates when the marker cannot fit a %i-byte budget", (maxBytes) => {
    expect(() => byteBoundedObservations([
      {
        name: "vitehub.agent.configured",
        sequence: 1,
        timestamp: "2026-09-07T00:00:00.000Z",
        type: "run",
        attributes: {
          note: "x".repeat(400),
          "vitehub.agent.configuration": { instructions: "x".repeat(1_000) },
        },
      },
    ], observationLimits({ maxBytes }))).toThrow("increase observations.maxBytes to retain configuration truncation evidence")
  })

  it("retains a configuration truncation marker when earlier observations fill the byte budget", () => {
    const timestamp = "2026-09-07T00:00:00.000Z"
    const result = byteBoundedObservations([
      { name: "agent.invocation.finish", sequence: 2, timestamp, type: "run", attributes: { note: "x".repeat(170) } },
      { name: "vitehub.agent.configured", sequence: 1, timestamp, type: "run", attributes: { "vitehub.agent.configuration": { instructions: "x".repeat(1_000) } } },
    ], observationLimits({ maxBytes: 400 }))

    expect(result.truncated).toBe(true)
    expect(new TextEncoder().encode(JSON.stringify(result.observations)).byteLength).toBeLessThanOrEqual(400)
    expect(result.observations).toContainEqual(expect.objectContaining({
      name: "vitehub.agent.configured",
      attributes: {
        "vitehub.agent.configurationTruncated": true,
        "vitehub.observation.truncatedAttributes": ["vitehub.agent.configuration"],
      },
    }))
  })

  it("does not mark a full journal truncated when retrying an identified observation", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const observations = Array.from({ length: 256 }, (_, index) => ({
      attributes: { "vitehub.observation.id": `journal:${index}` },
      name: "agent.channel.delivery.effect",
      sequence: index,
      timestamp: createdAt,
      type: "run" as const,
    }))
    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "duplicate-at-capacity",
      observations,
      status: "completed",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: observations.at(-1),
      timestamp: createdAt,
    })

    expect(record.observations).toHaveLength(256)
    expect(record.observationsTruncated).toBeUndefined()
  })

  it("keeps distinct observations that share a locally assigned sequence", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const first = {
      attributes: { "vitehub.observation.id": "journal-a:1" },
      name: "agent.channel.delivery.effect",
      sequence: 1,
      timestamp: createdAt,
      type: "run" as const,
    }
    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "concurrent-observations",
      observations: [first],
      status: "running",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: {
        attributes: { "vitehub.observation.id": "journal-b:1" },
        name: "agent.channel.delivery.effect",
        sequence: 1,
        timestamp: createdAt,
        type: "run",
      },
      timestamp: createdAt,
    })

    expect(record.observations).toHaveLength(2)
  })

  it("retains every identified priority outcome that fits before ordinary history", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const ordinary = Array.from({ length: 254 }, (_, index) => ({
      name: `ordinary-${index}`,
      sequence: index,
      timestamp: createdAt,
      type: "run" as const,
    }))
    const streamError = {
      attributes: { "error.message": "stream failed", "vitehub.observation.id": "journal:stream-error" },
      name: "agent.stream.error",
      sequence: 254,
      timestamp: createdAt,
      type: "error" as const,
    }
    const runError = {
      attributes: { "error.message": "run failed", "vitehub.observation.id": "journal:run-error" },
      name: "run.error",
      sequence: 255,
      timestamp: createdAt,
      type: "error" as const,
    }
    const invocationError = {
      attributes: { "vitehub.observation.id": "journal:invocation-error" },
      name: "agent.invocation.error",
      sequence: 256,
      timestamp: createdAt,
      type: "error" as const,
    }
    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "priority-outcomes-at-capacity",
      observationLimits: observationLimits({ maxCount: 256 }),
      observations: [...ordinary, streamError, runError],
      status: "running",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: invocationError,
      timestamp: createdAt,
    })

    expect(record).toMatchObject({ observationsTruncated: true })
    expect(record.observations).toHaveLength(256)
    expect(record.observations.slice(-3).map(observation => observation.name)).toEqual([
      "agent.stream.error",
      "run.error",
      "agent.invocation.error",
    ])
    expect(record.observations.slice(-3).every(observation => observation.attributes?.["vitehub.trace.truncated"] === true)).toBe(true)
  })

  it("retains identified cancellation when the observation journal is full", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const ordinary = Array.from({ length: 256 }, (_, index) => ({
      attributes: { "vitehub.observation.id": `journal:${index}` },
      name: `ordinary-${index}`,
      sequence: index,
      timestamp: createdAt,
      type: "run" as const,
    }))
    const cancelled = {
      attributes: { "vitehub.observation.id": "journal:cancelled" },
      name: "agent.invocation.cancelled",
      sequence: 256,
      timestamp: createdAt,
      type: "run" as const,
    }

    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "cancelled-at-capacity",
      observationLimits: observationLimits({ maxCount: 256 }),
      observations: ordinary,
      status: "cancelled",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: cancelled,
      timestamp: createdAt,
    })

    expect(record).toMatchObject({ observationsTruncated: true })
    expect(record.observations).toHaveLength(256)
    expect(record.observations.at(-1)).toMatchObject({
      attributes: {
        "vitehub.observation.id": "journal:cancelled",
        "vitehub.trace.truncated": true,
      },
      name: "agent.invocation.cancelled",
    })
  })

  it("reserves lifecycle evidence before recent delivery outcomes", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const lifecycle = [
      {
        attributes: { "error.message": "run failed", "vitehub.observation.id": "journal:run-error" },
        name: "run.error",
        sequence: 0,
        timestamp: createdAt,
        type: "error" as const,
      },
      {
        attributes: { "vitehub.observation.id": "journal:invocation-finish" },
        name: "agent.invocation.finish",
        sequence: 1,
        timestamp: createdAt,
        type: "run" as const,
      },
    ]
    const deliveries = Array.from({ length: 254 }, (_, index) => ({
      attributes: { "vitehub.observation.id": `journal:delivery:${index}` },
      name: "agent.channel.delivery.effect",
      sequence: index + 2,
      timestamp: createdAt,
      type: "run" as const,
    }))
    const latestDelivery = {
      attributes: { "vitehub.observation.id": "journal:delivery:254" },
      name: "agent.channel.delivery.effect",
      sequence: 256,
      timestamp: createdAt,
      type: "run" as const,
    }

    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "delivery-overflow-lifecycle",
      observationLimits: observationLimits({ maxCount: 256 }),
      observations: [...lifecycle, ...deliveries],
      status: "completed",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: latestDelivery,
      timestamp: createdAt,
    })

    expect(record.observations).toHaveLength(256)
    expect(record.observations.slice(0, 2).map(observation => observation.name)).toEqual([
      "run.error",
      "agent.invocation.finish",
    ])
    expect(record.observations.map(observation => observation.attributes?.["vitehub.observation.id"]))
      .not.toContain("journal:delivery:0")
    expect(record.observations.at(-1)?.attributes?.["vitehub.observation.id"]).toBe("journal:delivery:254")
    expect(record.observationsTruncated).toBe(true)
  })

  it("does not reserve lifecycle capacity for failure evidence alone", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const failures = Array.from({ length: 256 }, (_, index) => ({
      attributes: {
        "error.message": `failure ${index}`,
        "vitehub.observation.id": `journal:failure:${index}`,
      },
      name: "run.error",
      sequence: index,
      timestamp: createdAt,
      type: "error" as const,
    }))

    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "failure-evidence-at-capacity",
      observationLimits: observationLimits({ maxCount: 256 }),
      observations: failures,
      status: "failed",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: {
        attributes: { "vitehub.observation.id": "journal:late-delivery" },
        name: "agent.channel.delivery.effect",
        sequence: 256,
        timestamp: createdAt,
        type: "run",
      },
      timestamp: createdAt,
    })

    expect(record.observations).toHaveLength(256)
    expect(record.observations.map(observation => observation.attributes?.["vitehub.observation.id"]))
      .toEqual(failures.map(observation => observation.attributes["vitehub.observation.id"]))
    expect(record.observationsTruncated).toBe(true)
  })

  it("restores recovered same-priority outcomes to trace order", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "recovered-outcome-order",
      observations: [{
        attributes: { "error.message": "later fatal", "vitehub.observation.id": "journal:later" },
        name: "agent.stream.error",
        sequence: 2,
        timestamp: createdAt,
        type: "error",
      }, {
        attributes: { "vitehub.observation.id": "journal:terminal" },
        name: "agent.invocation.finish",
        sequence: 3,
        timestamp: createdAt,
        type: "run",
      }],
      status: "failed",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: {
        attributes: { "error.message": "earliest fatal", "vitehub.observation.id": "journal:earliest" },
        name: "agent.stream.error",
        sequence: 1,
        timestamp: createdAt,
        type: "error",
      },
      timestamp: createdAt,
    })

    expect(record.observations.map(observation => observation.attributes?.["vitehub.observation.id"]))
      .toEqual(["journal:earliest", "journal:later", "journal:terminal"])
  })

  it("keeps a reconstructed full journal in trace order", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const observations = Array.from({ length: 256 }, (_, sequence) => ({
      ...(sequence === 2 ? { attributes: { "vitehub.observation.id": "journal:early-delivery" } } : {}),
      name: sequence === 2 ? "agent.channel.delivery.effect" : `ordinary-${sequence}`,
      sequence,
      timestamp: createdAt,
      type: "run" as const,
    }))
    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "full-journal-order",
      observationLimits: observationLimits({ maxCount: 256 }),
      observations,
      status: "running",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: {
        attributes: { "vitehub.observation.id": "journal:late-delivery" },
        name: "agent.channel.delivery.effect",
        sequence: 256,
        timestamp: createdAt,
        type: "run",
      },
      timestamp: createdAt,
    })

    expect(record.observations.map(observation => observation.sequence))
      .toEqual(Array.from({ length: 256 }, (_, index) => index === 255 ? 256 : index))
  })

  it("selects mixed-identity outcomes in trace order", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const observations = [{
      name: "agent.channel.delivery.effect",
      sequence: 0,
      timestamp: createdAt,
      type: "run" as const,
    }, ...Array.from({ length: 255 }, (_, index) => ({
      attributes: { "vitehub.observation.id": `journal:delivery:${index + 1}` },
      name: "agent.channel.delivery.effect",
      sequence: index + 1,
      timestamp: createdAt,
      type: "run" as const,
    }))]
    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "mixed-identity-order",
      observationLimits: observationLimits({ maxCount: 256 }),
      observations,
      status: "running",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: {
        attributes: { "vitehub.observation.id": "journal:delivery:256" },
        name: "agent.channel.delivery.effect",
        sequence: 256,
        timestamp: createdAt,
        type: "run",
      },
      timestamp: createdAt,
    })

    expect(record.observations.map(observation => observation.sequence)).toEqual(Array.from({ length: 256 }, (_, index) => index + 1))
  })

  it("keeps synchronous delivery before a later finish observation below capacity", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "delivery-before-finish",
      observations: [{
        attributes: { "vitehub.observation.id": "journal:delivery" },
        name: "agent.channel.delivery.effect",
        sequence: 1,
        timestamp: createdAt,
        type: "run",
      }],
      status: "running",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: {
        attributes: { "vitehub.observation.id": "journal:finish" },
        name: "agent.invocation.finish",
        sequence: 2,
        timestamp: createdAt,
        type: "run",
      },
      timestamp: createdAt,
    })

    expect(record.observations.map(observation => observation.attributes?.["vitehub.observation.id"]))
      .toEqual(["journal:delivery", "journal:finish"])
  })

  it("keeps unidentified observations that share a locally assigned sequence", () => {
    const createdAt = "2026-02-02T02:02:02.000Z"
    const record = applyAgentInvocationStoreUpdate({
      createdAt,
      cursor: "1",
      id: "concurrent-unidentified-observations",
      observations: [{
        name: "first",
        sequence: 1,
        timestamp: createdAt,
        type: "run",
      }],
      status: "running",
      traceId: "trace",
      updatedAt: createdAt,
    }, {
      observation: {
        name: "second",
        sequence: 1,
        timestamp: createdAt,
        type: "run",
      },
      timestamp: createdAt,
    })

    expect(record.observations.map(observation => observation.name)).toEqual(["first", "second"])
  })

  it("preserves observation identities through attribute bounds in memory and SQLite stores", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-observation-identity-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const stores = [createMemoryAgentInvocationStore(), createLibsqlAgentInvocationStore({ client })]
    const createdAt = "2026-02-02T02:02:02.000Z"
    try {
      for (const [index, store] of stores.entries()) {
        const id = `bounded-identity-${index}`
        const observation = {
          attributes: {
            ...Object.fromEntries(Array.from({ length: 32 }, (_, attribute) => [`attribute-${attribute}`, attribute])),
            "vitehub.observation.id": "journal:1",
          },
          name: "agent.channel.delivery.effect",
          sequence: 1,
          timestamp: createdAt,
          type: "run" as const,
        }
        await store.create({
          createdAt,
          id,
          observations: [],
          status: "running",
          traceId: id,
          updatedAt: createdAt,
        })
        await store.update(id, { observation, timestamp: createdAt })
        await store.update(id, { observation, timestamp: createdAt })

        const record = await store.get(id)
        expect(record?.observations).toHaveLength(1)
        expect(record?.observations[0]?.attributes).toMatchObject({ "vitehub.observation.id": "journal:1" })
      }
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("rejects reserved trace attributes in metadataContent", () => {
    expect(() => defineAgentInvocations({
      metadataContent: ["vitehub.payload.value"],
      store: createMemoryAgentInvocationStore(),
    })).toThrow("metadataContent cannot include reserved trace attributes")
  })

  it("excludes generated cursors from memory-store search", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({
      createdAt: "2026-02-02T02:02:02.000Z",
      id: "alpha",
      observations: [],
      status: "pending",
      traceId: "alpha-trace",
      updatedAt: "2026-02-02T02:02:02.000Z",
    })

    expect(store.list({ search: "1" })).toEqual({ invocations: [] })
  })

  it("filters memory-store records by exact Agent name", async () => {
    const store = createMemoryAgentInvocationStore()
    for (const agentName of ["review", "review-assistant"]) {
      await store.create({
        agentName,
        createdAt: "2026-02-02T02:02:02.000Z",
        id: agentName,
        observations: [],
        status: "completed",
        traceId: `${agentName}-trace`,
        updatedAt: "2026-02-02T02:02:02.000Z",
      })
    }

    expect(store.list({ agentName: "review" })).toMatchObject({
      invocations: [{ agentName: "review" }],
    })
  })

  it("filters invocation stores by the exact capability that was used", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-capability-filter-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const stores = [createMemoryAgentInvocationStore(), createLibsqlAgentInvocationStore({ client })]
    const timestamp = new Date().toISOString()
    try {
      for (const [storeIndex, store] of stores.entries()) {
        for (const [recordIndex, capabilityId] of ["papercuts", "usage", undefined].entries()) {
          await store.create({
            agentName: "chat",
            createdAt: timestamp,
            id: `${storeIndex}-${recordIndex}`,
            observations: capabilityId
              ? [{
                  attributes: { "capability.id": capabilityId },
                  name: "agent.tool.finish",
                  sequence: 1,
                  timestamp,
                  type: "run",
                }]
              : [],
            status: "completed",
            traceId: `${storeIndex}-${recordIndex}-trace`,
            updatedAt: timestamp,
          })
        }

        await expect(Promise.resolve(store.list({ capabilityId: "papercuts" }))).resolves.toMatchObject({
          invocations: [{ id: `${storeIndex}-0` }],
        })
        await expect(defineAgentInvocations({ store }).listCapabilityIds("chat"))
          .resolves.toEqual(["papercuts", "usage"])
      }
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("keeps Capability use queryable after the observation journal is truncated", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-truncated-capability-filter-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const stores = [createMemoryAgentInvocationStore(), createLibsqlAgentInvocationStore({ client })]
    try {
      for (const [index, store] of stores.entries()) {
        const runId = `truncated-capability-${index}`
        const invocations = defineAgentInvocations({ observations: { maxCount: 4 }, store })
        const journal = await bindAgentInvocations(invocations, runtime(runId))
        if (!journal) throw new Error("Expected the invocation journal to be configured.")
        await journal.running()
        for (let observation = 0; observation < 4; observation++) {
          await journal.context.traceLog?.append({ name: `ordinary-${observation}`, type: "run" })
        }
        await journal.context.traceLog?.append({
          attributes: { "capability.id": "late-capability" },
          name: "agent.tool.start",
          type: "run",
        })

        await vi.waitFor(async () => {
          await expect(invocations.list({ capabilityId: "late-capability" })).resolves.toMatchObject({
            invocations: [{ capabilityIds: ["late-capability"], id: expect.any(String) }],
          })
          await expect(invocations.listCapabilityIds()).resolves.toEqual(["late-capability"])
        })
        const record = await invocations.getByRunId(runId)
        expect(record).toMatchObject({ observationsTruncated: true })
        expect(record?.observations).toHaveLength(4)
        expect(record?.observations.some(observation => observation.attributes?.["capability.id"] === "late-capability"))
          .toBe(false)
        await journal.finish("completed")
      }
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it.each(["completed", "failed", "cancelled"] as const)(
    "persists post-capacity Capability use through the %s terminal fallback",
    async (status) => {
      vi.useFakeTimers()
      let releaseCapabilityWrite: (() => void) | undefined
      let releaseTerminalObservationWrite: (() => void) | undefined
      let rejectTerminalOutcome = true
      try {
        const memory = createMemoryAgentInvocationStore()
        const capabilityWriteReleased = new Promise<void>((resolve) => { releaseCapabilityWrite = resolve })
        const terminalObservationWriteReleased = new Promise<void>((resolve) => {
          releaseTerminalObservationWrite = resolve
        })
        let reportCapabilityWriteStarted!: () => void
        const capabilityWriteStarted = new Promise<void>((resolve) => { reportCapabilityWriteStarted = resolve })
        let reportTerminalObservationWriteStarted!: () => void
        const terminalObservationWriteStarted = new Promise<void>((resolve) => {
          reportTerminalObservationWriteStarted = resolve
        })
        const invocations = defineAgentInvocations({
          observations: { maxCount: 256 },
          store: {
            ...memory,
            async update(id, input, claimId) {
              if (input.status === undefined && input.capabilityIds?.includes("late-capability")) {
                reportCapabilityWriteStarted()
                await capabilityWriteReleased
              }
              if (input.status === undefined && input.observation?.name === "agent.invocation.finish") {
                reportTerminalObservationWriteStarted()
                await terminalObservationWriteReleased
              }
              if (rejectTerminalOutcome && input.status === status && input.observation) {
                rejectTerminalOutcome = false
                return
              }
              return memory.update(id, input, claimId)
            },
          },
        })
        const runId = `stalled-capability-${status}`
        const journal = await bindAgentInvocations(invocations, runtime(runId))
        if (!journal) throw new Error("Expected the invocation journal to be configured.")
        await journal.running()
        for (let observation = 0; observation < 256; observation++) {
          await journal.context.traceLog?.append({ name: `ordinary-${observation}`, type: "run" })
        }
        await vi.waitFor(async () => {
          expect((await invocations.getByRunId(runId))?.observations).toHaveLength(256)
        })
        await journal.context.traceLog?.append({
          attributes: { "capability.id": "late-capability" },
          name: "agent.tool.start",
          type: "run",
        })
        await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run" })
        await Promise.all([capabilityWriteStarted, terminalObservationWriteStarted])

        const finishing = journal.finish(status, status === "failed" ? new Error("provider failed") : undefined)
        await vi.advanceTimersByTimeAsync(1_000)
        await finishing
        expect(rejectTerminalOutcome).toBe(false)
        releaseCapabilityWrite?.()
        releaseTerminalObservationWrite?.()
        await vi.advanceTimersByTimeAsync(0)

        await expect(invocations.getByRunId(runId)).resolves.toMatchObject({
          capabilityIds: ["late-capability"],
          observationsTruncated: true,
          status,
        })
        await expect(invocations.list({ capabilityId: "late-capability" })).resolves.toMatchObject({
          invocations: [{ id: expect.any(String), status }],
        })
      }
      finally {
        releaseCapabilityWrite?.()
        releaseTerminalObservationWrite?.()
        vi.useRealTimers()
      }
    },
  )

  it("lists distinct Agent names without paging through invocation summaries", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-names-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const stores = [createMemoryAgentInvocationStore(), createLibsqlAgentInvocationStore({ client })]
    const timestamp = new Date().toISOString()
    try {
      for (const [index, store] of stores.entries()) {
        for (const [record, agentName] of ["review", "support", "review", "legacy"].entries()) {
          await store.create({
            agentName,
            createdAt: timestamp,
            id: `${index}-${record}`,
            observations: [],
            status: "completed",
            traceId: `${index}-${record}-trace`,
            updatedAt: timestamp,
          })
        }
        if (index === 1) {
          await client.execute({
            args: [`${index}-3`],
            sql: "UPDATE vitehub_agent_invocations SET agent_name = '' WHERE id = ?",
          })
        }

        await expect(defineAgentInvocations({ store }).listAgentNames()).resolves.toEqual([
          "legacy",
          "review",
          "support",
        ])
      }
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("lists Agent names through every page for stores without an optimized index", async () => {
    const memory = createMemoryAgentInvocationStore()
    const timestamp = new Date().toISOString()
    for (let index = 0; index < 101; index++) {
      const agentName = index % 3 === 0 ? " beta " : index % 3 === 1 ? "alpha" : undefined
      await memory.create({
        ...(agentName ? { agentName } : {}),
        createdAt: timestamp,
        id: `fallback-${index}`,
        observations: [],
        status: "completed",
        traceId: `fallback-${index}-trace`,
        updatedAt: timestamp,
      })
    }
    const { listAgentNames: _listAgentNames, ...fallback } = memory
    const list = vi.fn(fallback.list)

    await expect(defineAgentInvocations({ store: { ...fallback, list } }).listAgentNames())
      .resolves.toEqual(["alpha", "beta"])
    expect(list).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["Agent names", "listAgentNames"],
    ["trigger labels", "listTriggeredBy"],
    ["Capability IDs", "listCapabilityIds"],
  ] as const)("rejects repeated cursors while listing %s", async (_label, method) => {
    const memory = createMemoryAgentInvocationStore()
    const { listAgentNames: _listAgentNames, listCapabilityIds: _listCapabilityIds, listTriggeredBy: _listTriggeredBy, ...fallback } = memory
    const list = vi.fn(async () => ({ cursor: "same-page", invocations: [] }))
    const invocations = defineAgentInvocations({ store: { ...fallback, list } })

    await expect(invocations[method]()).rejects.toThrow("Agent Invocation listing returned a repeated pagination cursor")
    expect(list).toHaveBeenCalledTimes(2)
  })

  it("rejects startup when a stalled store prevents cancellation verification", async () => {
    const memory = createMemoryAgentInvocationStore()
    const invocations = defineAgentInvocations({
      enforcement: "strict",
      store: {
        ...memory,
        create: () => new Promise(() => {}),
      },
    })
    const run = vi.fn(() => "done")

    const invocation = runAgentWithContext(defineAgent({ driver: { run }, invocations, runtime: false }), runtime("stalled-store"), {})

    await expect(invocation).rejects.toMatchObject({ code: "AGENT_R0973" })
    expect(run).not.toHaveBeenCalled()
    await expect(invocations.getByRunId("stalled-store")).resolves.toBeUndefined()
  }, 10_000)

  it.each([false, true])("rejects stalled journal startup before lifecycle hooks, driver failure: %s", async (fail) => {
    const memory = createMemoryAgentInvocationStore()
    const invocations = defineAgentInvocations({ enforcement: "strict", store: {
      ...memory,
      create: () => new Promise(() => {}),
    } })
    const finish = vi.fn()
    const error = vi.fn()
    const failure = new Error("driver failed")
    const run = vi.fn(() => { if (fail) throw failure; return "done" })
    const agent = defineAgent({
      driver: { run },
      hooks: { "agent:error": error, "agent:finish": finish },
      invocations,
      runtime: false,
    })

    const invocation = runAgentWithContext(agent, runtime(`stalled-store-hook-${fail}`), {})
    await expect(invocation).rejects.toMatchObject({ code: "AGENT_R0973" })
    expect(run).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(finish).not.toHaveBeenCalled()
  }, 5_000)

  it("does not block trace appends on stalled observation writes", async () => {
    const memory = createMemoryAgentInvocationStore()
    const invocations = defineAgentInvocations({
      store: {
        ...memory,
        update: (id, input, claimId) => input.observation
          ? new Promise(() => {})
          : memory.update(id, input, claimId),
      },
    })
    let appendDuration = Number.POSITIVE_INFINITY
    const agent = defineAgent({
      driver: { async run(context) {
        const startedAt = Date.now()
        await context.traceLog?.append({ name: "custom", type: "run" })
        appendDuration = Date.now() - startedAt
        return "done"
      } },
      invocations,
      runtime: false,
    })

    await expect(runAgentWithContext(agent, runtime("stalled-observation"), {})).resolves.toBe("done")
    expect(appendDuration).toBeLessThan(500)
    await expect(invocations.getByRunId("stalled-observation")).resolves.toMatchObject({ status: "completed" })
  }, 5_000)

  it("persists delivery observations emitted after terminal finalization", async () => {
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("late-delivery-observation"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.finish("completed")

    await journal.context.traceLog?.append({
      attributes: { "channel.effect.content": "Streamed reply" },
      name: "agent.channel.delivery.effect",
      type: "run",
    })

    await vi.waitFor(async () => {
      const record = await invocations.getByRunId("late-delivery-observation")
      expect(record).toMatchObject({ status: "completed" })
      expect(record?.observations).toEqual([
        expect.objectContaining({
          attributes: expect.objectContaining({ "channel.effect.content": "Streamed reply" }),
          name: "agent.channel.delivery.effect",
        }),
      ])
    })
  })

  it("redacts streamed, terminal, late, and appended observations and the stored error", async () => {
    vi.useFakeTimers()
    try {
      const redact = vi.fn((observation: invocationModule.AgentInvocationRecord["observations"][number]) => {
        if (observation.name === "agent.tool.call") return undefined
        if (observation.attributes?.["channel.effect.content"] === "throw") throw new Error("redaction failed")
        return { ...observation, attributes: { ...observation.attributes, "channel.effect.content": "[redacted]" } }
      })
      const memory = createMemoryAgentInvocationStore()
      let observationWrites = 0
      const invocations = defineAgentInvocations({
        content: "content",
        redact,
        redactError: error => ({ message: `Agent failed: ${error.message.length} characters hidden` }),
        store: {
          ...memory,
          update(id, input, claimId) {
            // Fail the first late write so persistLateObservation retries the redacted observation.
            if (input.observation?.attributes?.["late"] === true && observationWrites++ === 0) return undefined
            return memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("redacted-journal"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ attributes: { "tool.input": "secret tool input" }, name: "agent.tool.call", type: "run" })
      await journal.context.traceLog?.append({ attributes: { "channel.effect.content": "secret streamed" }, name: "agent.channel.delivery.effect", type: "run" })
      await journal.context.traceLog?.append({ attributes: { "channel.effect.content": "throw" }, name: "agent.channel.delivery.effect", type: "run" })
      await journal.finish("failed", new Error("secret failure"))
      await journal.context.traceLog?.append({ attributes: { "channel.effect.content": "secret late", late: true }, name: "agent.channel.delivery.effect", type: "run" })
      await vi.advanceTimersByTimeAsync(1_000)

      const record = await invocations.getByRunId("redacted-journal")
      if (!record) throw new Error("Expected the invocation record.")
      expect(observationWrites).toBe(2)
      const appended = await invocations.appendObservation(record.id, {
        attributes: { "channel.effect.content": "secret appended" },
        name: "agent.channel.delivery.effect",
        type: "run",
      }, { id: "appended" })
      expect(await invocations.appendObservation(record.id, { name: "agent.tool.call", type: "run" }, { id: "dropped" })).toEqual(appended)

      const stored = await invocations.get(record.id)
      expect(JSON.stringify(stored)).not.toContain("secret")
      expect(stored?.error).toEqual({ message: "Agent failed: 14 characters hidden" })
      expect(stored?.observations.map(observation => observation.name)).toEqual([
        "agent.channel.delivery.effect",
        "agent.channel.delivery.effect",
        "agent.channel.delivery.effect",
      ])
      expect(stored?.observations.map(observation => observation.attributes?.["channel.effect.content"])).toEqual(["[redacted]", "[redacted]", "[redacted]"])
      expect(stored?.observations.at(-1)?.attributes?.["vitehub.observation.id"]).toBe("appended")
      expect(redact.mock.calls.filter(([observation]) => observation.attributes?.late === true)).toHaveLength(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("rewrites appended observation traces to the stored invocation trace", async () => {
    const store = createMemoryAgentInvocationStore()
    const timestamp = "2026-01-01T00:00:00.000Z"
    await store.create({ id: "append-trace", observations: [], status: "completed", createdAt: timestamp, updatedAt: timestamp, traceId: "stored-trace" })
    const invocations = defineAgentInvocations({ store })
    await invocations.appendObservation("append-trace", {
      name: "retry.evidence", trace: { id: "retry-trace" }, type: "run",
    }, { id: "retry" })
    expect((await store.get("append-trace"))?.observations[0]?.trace?.id).toBe("stored-trace")
  })

  it("reports the stored trace id on finish and error hook events", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const finish = vi.fn()
    const error = vi.fn()
    const agent = (fail: boolean) => defineAgent({
      driver: { run: () => { if (fail) throw new Error("failed"); return "done" } },
      hooks: { "agent:error": error, "agent:finish": finish },
      invocations,
      runtime: false,
    })

    await runAgentWithContext(agent(false), runtime("hook-trace-finish"), {})
    await expect(runAgentWithContext(agent(true), runtime("hook-trace-error"), {})).rejects.toThrow("failed")

    const finished = await invocations.getByRunId("hook-trace-finish")
    const failed = await invocations.getByRunId("hook-trace-error")
    expect(finish.mock.calls[0]?.[0].invocation.traceId).toBe(finished?.traceId)
    expect(error.mock.calls[0]?.[0].invocation.traceId).toBe(failed?.traceId)
    expect(finished?.traceId).toMatch(/^sha256_/)
  })

  it("reuses the stored trace id for duplicate invocation observations", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const first = await bindAgentInvocations(invocations, {
      ...runtime("duplicate-trace"), trace: { id: "first-trace" },
    }, { agentName: "duplicate-agent", deferClaim: true })
    const retry = await bindAgentInvocations(invocations, {
      ...runtime("duplicate-trace"), trace: { id: "retry-trace" },
    }, { agentName: "duplicate-agent" })
    if (!first || !retry) throw new Error("Expected invocation journals.")

    expect(retry.traceId).toBe(first.traceId)
    await retry.running()
    await retry.context.traceLog?.append({ name: "agent.tool.call", trace: { id: "retry-trace" }, type: "run" })
    await retry.finish("completed")

    const record = await invocations.getByRunId("duplicate-trace", "duplicate-agent")
    expect(record?.traceId).toBe(first.traceId)
    expect(record?.observations.length).toBeGreaterThan(0)
    expect(record?.observations.every(observation => observation.trace?.id === first.traceId)).toBe(true)
  })

  it("adopts a duplicate record's trace id when creation resolves after the timeout", async () => {
    const memory = createMemoryAgentInvocationStore()
    const context = { ...runtime("late-duplicate-trace"), trace: { id: "first-trace" } }
    const first = await bindAgentInvocations(defineAgentInvocations({ store: memory }), context, { deferClaim: true })
    let releaseCreate!: () => void
    const createGate = new Promise<void>((resolve) => { releaseCreate = resolve })
    const invocations = defineAgentInvocations({ store: {
      ...memory,
      async create(input) {
        await createGate
        return memory.create(input)
      },
    } })
    const retry = await bindAgentInvocations(invocations, { ...context, trace: { id: "retry-trace" } }, { deferClaim: true })
    if (!first || !retry) throw new Error("Expected invocation journals.")
    expect(retry.traceId).toBeUndefined()

    releaseCreate()
    await retry.ready()
    expect(retry.traceId).toBe(first.traceId)
    await retry.running()
    await retry.context.traceLog?.append({ name: "agent.tool.call", trace: { id: "retry-trace" }, type: "run" })
    await retry.finish("completed")

    const record = await invocations.getByRunId("late-duplicate-trace")
    expect(record?.observations[0]?.trace?.id).toBe(first.traceId)
  })

  it.each([false, true])("rejects unpersisted duplicate startup before lifecycle hooks, driver failure: %s", async (fail) => {
    const memory = createMemoryAgentInvocationStore()
    const context = { ...runtime(`late-duplicate-hook-${fail}`), trace: { id: "first-trace" } }
    const first = await bindAgentInvocations(defineAgentInvocations({ store: memory }), context, { deferClaim: true })
    if (!first) throw new Error("Expected invocation journal.")
    let releaseCreate!: () => void
    const createGate = new Promise<void>((resolve) => { releaseCreate = resolve })
    let resolveCreate!: () => void
    const created = new Promise<void>((resolve) => { resolveCreate = resolve })
    const invocations = defineAgentInvocations({ enforcement: "strict", store: {
      ...memory,
      async create(input) {
        await createGate
        const result = await memory.create(input)
        resolveCreate()
        return result
      },
    } })
    const finish = vi.fn()
    const error = vi.fn()
    const failure = new Error("driver failed")
    const run = vi.fn(() => { if (fail) throw failure; return "done" })
    const agent = defineAgent({
      driver: { run },
      hooks: { "agent:error": error, "agent:finish": finish },
      invocations,
      runtime: false,
    })

    const invocation = runAgentWithContext(agent, { ...context, trace: { id: "retry-trace" } }, {})
    try {
      await expect(invocation).rejects.toMatchObject({ code: "AGENT_R0973" })
      expect(run).not.toHaveBeenCalled()
      expect(error).not.toHaveBeenCalled()
      expect(finish).not.toHaveBeenCalled()

      releaseCreate()
      await created
      expect((await invocations.getByRunId(context.run.runId))?.traceId).toBe(first.traceId)
      expect(run).not.toHaveBeenCalled()
      expect(error).not.toHaveBeenCalled()
      expect(finish).not.toHaveBeenCalled()
    }
    finally {
      releaseCreate()
    }
  }, 5_000)

  it.each([false, true])("reuses the stored trace id on duplicate invocation hooks, failure: %s", async (fail) => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const finish = vi.fn()
    const error = vi.fn()
    const agent = defineAgent({
      driver: { run: () => { if (fail) throw new Error("failed"); return "done" } },
      hooks: { "agent:error": error, "agent:finish": finish },
      invocations,
      runtime: false,
    })
    const invoke = async (traceId: string) => {
      const result = runAgentWithContext(agent, { ...runtime("duplicate-hook-trace"), trace: { id: traceId } }, {})
      if (fail) await expect(result).rejects.toThrow("failed")
      else await result
    }

    await invoke("first-trace")
    await invoke("retry-trace")

    const record = await invocations.getByRunId("duplicate-hook-trace")
    const hook = fail ? error : finish
    expect(hook).toHaveBeenCalledTimes(2)
    expect(hook.mock.calls[1]?.[0].invocation.traceId).toBe(record?.traceId)
    expect(hook.mock.calls[1]?.[0].invocation.traceId).toBe(hook.mock.calls[0]?.[0].invocation.traceId)
  })

  it("rejects redaction hooks that are not functions", () => {
    const store = createMemoryAgentInvocationStore()
    expect(() => defineAgentInvocations({ redact: "all" as never, store })).toThrow("redact must be a function")
    expect(() => defineAgentInvocations({ redactError: true as never, store })).toThrow("redactError must be a function")
  })

  it("retries late delivery observations after a transient store failure", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let observationAttempts = 0
      const invocations = defineAgentInvocations({
        content: "content",
        store: {
          ...memory,
          update(id, input, claimId) {
            if (input.observation && observationAttempts++ === 0) return undefined
            return memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("retry-late-delivery"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.finish("completed")

      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": "Late reply" },
        name: "agent.channel.delivery.effect",
        type: "run",
      })
      await vi.advanceTimersByTimeAsync(1_000)

      const record = await invocations.getByRunId("retry-late-delivery")
      expect(observationAttempts).toBe(2)
      expect(record?.observations).toContainEqual(expect.objectContaining({
        attributes: expect.objectContaining({ "channel.effect.content": "Late reply" }),
        name: "agent.channel.delivery.effect",
      }))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("does not duplicate a late delivery when the store commits before timing out", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      const invocations = defineAgentInvocations({
        content: "content",
        store: {
          ...memory,
          async update(id, input, claimId) {
            const updated = await memory.update(id, input, claimId)
            if (input.observation) await new Promise(resolve => setTimeout(resolve, 1_500))
            return updated
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("slow-late-delivery"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.finish("completed")

      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": "Late reply" },
        name: "agent.channel.delivery.effect",
        type: "run",
      })
      await vi.advanceTimersByTimeAsync(1_500)

      const record = await invocations.getByRunId("slow-late-delivery")
      expect(record?.observations.filter(observation =>
        observation.name === "agent.channel.delivery.effect"
        && observation.attributes?.["channel.effect.content"] === "Late reply",
      )).toHaveLength(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each(["memory", "sqlite"] as const)("fences the losing outcome between two finalizers on %s", async (backend) => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-finalizer-race-"))
    const client = backend === "sqlite" ? createClient({ url: `file:${join(directory, "invocations.sqlite")}` }) : undefined
    vi.useFakeTimers()
    try {
      const backing = client ? createLibsqlAgentInvocationStore({ client }) : createMemoryAgentInvocationStore()
      let rejectFailed = true
      let started!: () => void
      const active = new Promise<void>(resolve => started = resolve)
      const recoveryTasks: Array<Promise<unknown>> = []
      const invocations = defineAgentInvocations({
        content: "content",
        store: {
          ...backing,
          async update(id, input, claimId) {
            if (input.observation?.name === "blocked-ordinary") {
              started()
              return await new Promise(() => {})
            }
            if (rejectFailed && input.status === "failed") return undefined
            return await backing.update(id, input, claimId)
          },
        },
      })
      const loser = await bindAgentInvocations(invocations, { ...runtime(`finalizer-race-${backend}`), waitUntil: task => recoveryTasks.push(task) })
      if (!loser) throw new Error("Expected a journal")
      await loser.running()
      await loser.context.traceLog?.append({ name: "blocked-ordinary", type: "run" })
      await active
      await loser.context.traceLog?.append({ attributes: { "channel.effect.content": "Losing finalizer outcome" }, name: "agent.channel.delivery.effect", type: "run" })
      const finishing = loser.finish("failed", new Error("Losing finalizer error"))
      await vi.advanceTimersByTimeAsync(3_000)
      await finishing
      const winner = await bindAgentInvocations(invocations, runtime(`finalizer-race-${backend}`), { terminalTakeover: true })
      if (!winner) throw new Error("Expected a competing journal")
      await winner.finish("completed")
      const completed = await invocations.getByRunId(`finalizer-race-${backend}`)
      expect(completed?.status).toBe("completed")
      rejectFailed = false
      // The losing finalizer retains its bounded retry under runtime custody.
      await vi.advanceTimersByTimeAsync(60_000)
      await Promise.all(recoveryTasks)
      const settled = await invocations.getByRunId(`finalizer-race-${backend}`)
      expect(settled?.status).toBe("completed")
      expect(settled?.error).toBeUndefined()
      expect(settled?.observations).toEqual(completed?.observations)
      expect(settled?.completedAt).toBe(completed?.completedAt)
    }
    finally {
      vi.useRealTimers()
      client?.close()
      await rm(directory, { recursive: true, force: true })
    }
  })

  it("persists delivery observations emitted while terminal finalization retries", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let terminalAttempts = 0
      const invocations = defineAgentInvocations({
        content: "content",
        store: {
          ...memory,
          update(id, input, claimId) {
            if (input.status === "completed" && terminalAttempts++ === 0) return undefined
            return memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("retrying-terminal-delivery"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.finish("completed")

      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": "Reply delivered during retry" },
        name: "agent.channel.delivery.effect",
        type: "run",
      })
      await vi.advanceTimersByTimeAsync(1_000)

      await vi.waitFor(async () => {
        const record = await invocations.getByRunId("retrying-terminal-delivery")
        expect(record).toMatchObject({ status: "completed" })
        expect(record?.observations).toContainEqual(expect.objectContaining({
          attributes: expect.objectContaining({ "channel.effect.content": "Reply delivered during retry" }),
          name: "agent.channel.delivery.effect",
        }))
        expect(Date.parse(record!.updatedAt)).toBeGreaterThanOrEqual(Date.parse(record!.completedAt!))
      })
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("keeps retry-exhaustion delivery persistence under runtime custody", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let releaseObservation!: () => void
      const observationBlocked = new Promise<void>(resolve => releaseObservation = resolve)
      const waitUntilTasks: Array<Promise<unknown>> = []
      const invocations = defineAgentInvocations({
        content: "content",
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (input.status === "completed") return undefined
            if (input.observation) await observationBlocked
            return memory.update(id, input, claimId)
          },
        },
      })
      const context = {
        ...runtime("exhausted-terminal-delivery"),
        waitUntil: (task: Promise<unknown>) => { waitUntilTasks.push(task) },
      }
      const journal = await bindAgentInvocations(invocations, context)
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.finish("completed")
      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": "Reply during exhausted retry" },
        name: "agent.channel.delivery.effect",
        type: "run",
      })

      await vi.advanceTimersByTimeAsync(60_000)
      expect(waitUntilTasks).toHaveLength(1)
      let recoverySettled = false
      void waitUntilTasks[0]!.then(() => recoverySettled = true)
      await Promise.resolve()
      expect(recoverySettled).toBe(false)

      releaseObservation()
      await vi.advanceTimersByTimeAsync(0)
      await Promise.all(waitUntilTasks)
      const record = await invocations.getByRunId("exhausted-terminal-delivery")
      expect(record?.observations).toContainEqual(expect.objectContaining({
        attributes: expect.objectContaining({ "channel.effect.content": "Reply during exhausted retry" }),
        name: "agent.channel.delivery.effect",
      }))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("recovers a delivery after its ordinary write and retry both fail", async () => {
    const memory = createMemoryAgentInvocationStore()
    const waitUntilTasks: Array<Promise<unknown>> = []
    let deliveryAttempts = 0
    const invocations = defineAgentInvocations({
      content: "content",
      store: {
        ...memory,
        update(id, input, claimId) {
          if (input.observation?.name === "agent.channel.delivery.effect" && deliveryAttempts++ < 2) return undefined
          return memory.update(id, input, claimId)
        },
      },
    })
    const journal = await bindAgentInvocations(invocations, {
      ...runtime("twice-failed-delivery"),
      waitUntil: (task: Promise<unknown>) => { waitUntilTasks.push(task) },
    })
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.running()
    await journal.context.traceLog?.append({
      attributes: { "channel.effect.content": "Reply recovered after retry" },
      name: "agent.channel.delivery.effect",
      type: "run",
    })
    await vi.waitFor(() => expect(deliveryAttempts).toBe(2))

    await journal.finish("completed")
    await Promise.all(waitUntilTasks)

    const record = await invocations.getByRunId("twice-failed-delivery")
    expect(record).toMatchObject({ observationsTruncated: true, status: "completed" })
    expect(record?.observations).toContainEqual(expect.objectContaining({
      attributes: expect.objectContaining({ "channel.effect.content": "Reply recovered after retry" }),
      name: "agent.channel.delivery.effect",
    }))
  })

  it("recovers a delivery after its ordinary write and retry both time out", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      const waitUntilTasks: Array<Promise<unknown>> = []
      let deliveryAttempts = 0
      const invocations = defineAgentInvocations({
        content: "content",
        store: {
          ...memory,
          update(id, input, claimId) {
            if (input.observation?.name === "agent.channel.delivery.effect" && deliveryAttempts++ < 2) {
              return new Promise(() => {})
            }
            return memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, {
        ...runtime("twice-timed-out-delivery"),
        waitUntil: (task: Promise<unknown>) => { waitUntilTasks.push(task) },
      })
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": "Reply recovered after timeouts" },
        name: "agent.channel.delivery.effect",
        type: "run",
      })

      await vi.advanceTimersByTimeAsync(1_000)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(deliveryAttempts).toBe(2)

      await journal.finish("completed")
      await vi.runAllTimersAsync()
      await Promise.all(waitUntilTasks)

      const record = await invocations.getByRunId("twice-timed-out-delivery")
      expect(record).toMatchObject({ observationsTruncated: true, status: "completed" })
      expect(record?.observations).toContainEqual(expect.objectContaining({
        attributes: expect.objectContaining({ "channel.effect.content": "Reply recovered after timeouts" }),
        name: "agent.channel.delivery.effect",
      }))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("retains late delivery outcomes when a completed journal is at capacity", async () => {
    const invocations = defineAgentInvocations({ observations: { maxCount: 256 }, content: "content", store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("late-delivery-at-capacity"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    for (let index = 0; index < 255; index++) {
      await journal.context.traceLog?.append({ name: `ordinary-${index}`, type: "run" })
    }
    await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run" })
    await journal.finish("completed")

    for (const content of ["First streamed reply", "Second streamed reply"]) {
      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": content },
        name: "agent.channel.delivery.effect",
        type: "run",
      })
    }

    await vi.waitFor(async () => {
      const record = await invocations.getByRunId("late-delivery-at-capacity")
      expect(record).toMatchObject({ observationsTruncated: true, status: "completed" })
      expect(record?.observations).toHaveLength(256)
      expect(record?.observations.slice(-3)).toMatchObject([
        { name: "agent.invocation.finish" },
        {
          attributes: { "channel.effect.content": "First streamed reply" },
          name: "agent.channel.delivery.effect",
        },
        {
          attributes: { "channel.effect.content": "Second streamed reply" },
          name: "agent.channel.delivery.effect",
        },
      ])
    })
  })

  it("retains delivery outcomes when a running journal is at capacity", async () => {
    const invocations = defineAgentInvocations({ observations: { maxCount: 256 }, content: "content", store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("running-delivery-at-capacity"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.running()
    for (let index = 0; index < 256; index++) {
      await journal.context.traceLog?.append({ name: `ordinary-${index}`, type: "run" })
    }
    await journal.context.traceLog?.append({
      attributes: { "channel.effect.content": "Reply before finalization" },
      name: "agent.channel.delivery.effect",
      type: "run",
    })

    await vi.waitFor(async () => {
      const record = await invocations.getByRunId("running-delivery-at-capacity")
      expect(record).toMatchObject({ observationsTruncated: true, status: "running" })
      expect(record?.observations).toHaveLength(256)
      expect(record?.observations.at(-1)).toMatchObject({
        attributes: { "channel.effect.content": "Reply before finalization" },
        name: "agent.channel.delivery.effect",
      })
    })
  })

  it("persists truncation when a running invocation reaches observation capacity", async () => {
    const invocations = defineAgentInvocations({ observations: { maxCount: 256 }, store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("running-observation-capacity"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.running()
    for (let index = 0; index < 257; index++) {
      await journal.context.traceLog?.append({ name: `ordinary-${index}`, type: "run" })
    }

    await vi.waitFor(async () => {
      const record = await invocations.getByRunId("running-observation-capacity")
      expect(record).toMatchObject({ observationsTruncated: true, status: "running" })
      expect(record?.observations).toHaveLength(256)
    })
  })

  it("persists truncation after a synchronous observation-store failure", async () => {
    const memory = createMemoryAgentInvocationStore()
    let rejectObservation = true
    const invocations = defineAgentInvocations({
      store: {
        ...memory,
        update(id, input, claimId) {
          if (rejectObservation && input.observation) {
            rejectObservation = false
            throw new Error("synchronous observation failure")
          }
          return memory.update(id, input, claimId)
        },
      },
    })
    const journal = await bindAgentInvocations(invocations, runtime("synchronous-observation-failure"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.running()
    await journal.context.traceLog?.append({ name: "ordinary", type: "run" })

    await vi.waitFor(async () => {
      await expect(invocations.getByRunId("synchronous-observation-failure"))
        .resolves.toMatchObject({ observationsTruncated: true, status: "running" })
    })
  })

  it("does not let malformed custom trace entries fail Agent execution", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const traceLog = {
      append: vi.fn(async (event: Record<string, unknown>) => ({ ...event, timestamp: new Date(Number.NaN) })),
      entries: () => [],
    }
    const agent = defineAgent({
      driver: { async run(context) {
        await context.traceLog?.append({ name: "malformed", type: "run" })
        return "done"
      } },
      invocations,
      runtime: false,
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    // SAFETY: This fixture supplies the custom Trace Event Log shape accepted by the runtime boundary.
    await expect(runAgentWithContext(agent, { ...runtime("malformed-trace"), traceLog } as never, {})).resolves.toBe("done")
    await expect(invocations.getByRunId("malformed-trace")).resolves.toMatchObject({ status: "completed" })
  })

  it("handles journal normalization rejection while the wrapped trace log is pending", async () => {
    let releaseAppend!: () => void
    const appendPending = new Promise<void>(resolve => { releaseAppend = resolve })
    const traceLog = {
      append: vi.fn(async (event: Record<string, unknown>) => {
        await appendPending
        return { ...event, timestamp: new Date().toISOString() }
      }),
      entries: () => [],
    }
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    // SAFETY: This fixture supplies a valid custom Trace Event Log with a deliberately pending append.
    const journal = await bindAgentInvocations(invocations, { ...runtime("pending-malformed-trace"), traceLog } as never)
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)

    try {
      // SAFETY: This malformed event deliberately bypasses the Trace Event timestamp contract.
      const appended = journal.context.traceLog?.append({
        name: "malformed",
        timestamp: new Date(Number.NaN),
        type: "run",
      } as never)
      await new Promise(resolve => setImmediate(resolve))
      expect(unhandled).not.toHaveBeenCalled()
      releaseAppend()
      await expect(appended).resolves.toMatchObject({ name: "malformed" })
    }
    finally {
      releaseAppend()
      process.off("unhandledRejection", unhandled)
    }
  })

  it("isolates invocation persistence from a rejecting caller trace log", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const traceLog = {
      append: vi.fn(async () => { throw new Error("trace sink unavailable") }),
      entries: () => [],
    }
    const agent = defineAgent({
      driver: { async run(context) {
        await context.traceLog?.append({ name: "resolved.configuration", type: "run" })
        return "done"
      } },
      invocations,
      runtime: false,
    })

    // SAFETY: This fixture supplies the runtime trace-log contract and intentionally makes append reject.
    await expect(runAgentWithContext(agent, { ...runtime("rejecting-trace"), traceLog } as never, {})).resolves.toBe("done")
    const persisted = await invocations.getByRunId("rejecting-trace")
    expect(persisted).toMatchObject({ status: "completed" })
    expect(persisted?.observations.map(entry => entry.name)).toEqual(expect.arrayContaining([
      "vitehub.agent.configured",
      "resolved.configuration",
      "agent.invocation.finish",
    ]))
  })

  it("guards metadata content inspection for custom trace attributes", async () => {
    const invocations = defineAgentInvocations({
      metadataContent: ["message.content"],
      store: createMemoryAgentInvocationStore(),
    })
    const traceLog = createTraceEventLog({ content: "content" })
    const append = vi.spyOn(traceLog, "append")
    const journal = await bindAgentInvocations(invocations, { ...runtime("hostile-metadata-content"), traceLog })
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    const attributes = new Proxy({ "message.content": "persisted" }, {
      has() {
        throw new Error("membership unavailable")
      },
    })

    await expect(journal.context.traceLog?.append({ attributes, name: "custom", type: "run" })).resolves.toBeDefined()
    await journal.finish("completed")

    expect(append).toHaveBeenCalledWith(expect.objectContaining({ name: "custom" }))
    const observation = (await invocations.getByRunId("hostile-metadata-content"))?.observations
      .find(entry => entry.name === "custom")
    expect(observation?.attributes?.["message.content"]).toBe("persisted")
  })

  it("keeps omission markers when selected metadata content cannot be captured", async () => {
    const invocations = defineAgentInvocations({
      metadataContent: ["message.content"],
      store: createMemoryAgentInvocationStore(),
    })
    const journal = await bindAgentInvocations(invocations, runtime("uncaptured-metadata-content"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    const accessorAttributes: Record<string, unknown> = {}
    Object.defineProperty(accessorAttributes, "message.content", {
      enumerable: true,
      get: () => "accessor content",
    })

    await journal.context.traceLog?.append({ attributes: accessorAttributes, name: "accessor", type: "run" })
    await journal.context.traceLog?.append({
      attributes: { "message.content": () => "uncloneable content" },
      name: "uncloneable",
      type: "run",
    })
    await journal.context.traceLog?.append({
      attributes: { "message.content": undefined },
      name: "undefined",
      type: "run",
    })
    await journal.finish("completed")

    const observations = (await invocations.getByRunId("uncaptured-metadata-content"))?.observations
    for (const name of ["accessor", "uncloneable", "undefined"]) {
      const observation = observations?.find(entry => entry.name === name)
      expect(observation?.attributes?.["content.omitted"]).toEqual(["message.content"])
      expect(observation?.attributes).not.toHaveProperty("message.content")
    }
  })

  it("retains a full multi-capability tool catalog within the configuration budget", async () => {
    const invocations = defineAgentInvocations({ configuration: "content", observations: { maxStringLength: 1024 * 1024 }, store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("large-tool-catalog"))
    if (!journal) throw new Error("Expected the invocation journal.")
    const nestedSchema = Array.from({ length: 20 }).reduce<Record<string, unknown>>(
      child => ({ type: "object", properties: { child } }), { type: "string" },
    )
    const tools = Array.from({ length: 40 }, (_, index) => ({
      name: `tool_${index}`, capabilityId: `capability_${index % 8}`, description: "Read the current workspace file. ".repeat(80),
      inputSchema: { type: "object", properties: { path: { type: "string", description: "Relative path", enum: Array.from({ length: 600 }, (_, index) => `path_${index}`) } }, required: ["path"] },
      outputSchema: { type: "object", properties: { content: nestedSchema } },
    }))
    await journal.context.traceLog?.append({ name: "vitehub.agent.configured", type: "run", attributes: {
      "vitehub.agent.configuration": { tools },
    } })
    await journal.finish("completed")
    const event = (await invocations.getByRunId("large-tool-catalog"))?.observations.find(entry => entry.name === "vitehub.agent.configured")
    expect(event?.attributes?.["vitehub.agent.configuration"]).toEqual({ tools })
    expect(event?.attributes).not.toHaveProperty("vitehub.agent.configurationTruncated")
  })

  it("retains individual configuration strings above the default limit when explicitly allowed", async () => {
    const instructions = ["x".repeat(100 * 1024)]
    const invocations = defineAgentInvocations({ configuration: "content", observations: { maxStringLength: 1024 * 1024 }, store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("long-configuration-string"))
    if (!journal) throw new Error("Expected the invocation journal.")
    await journal.context.traceLog?.append({ name: "vitehub.agent.configured", type: "run", attributes: {
      "vitehub.agent.configuration": { instructions },
    } })
    await journal.finish("completed")
    const event = (await invocations.getByRunId("long-configuration-string"))?.observations.find(entry => entry.name === "vitehub.agent.configured")
    expect(event?.attributes?.["vitehub.agent.configuration"]).toEqual({ instructions })
    expect(event?.attributes).not.toHaveProperty("vitehub.agent.configurationTruncated")
  })

  it("constrains retained configuration to an explicit string budget", async () => {
    const invocations = defineAgentInvocations({ configuration: "content", observations: { maxStringLength: 4096 }, store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("limited-configuration"))
    if (!journal) throw new Error("Expected the invocation journal.")
    await journal.context.traceLog?.append({ name: "vitehub.agent.configured", type: "run", attributes: {
      "vitehub.agent.configuration": { instructions: ["x".repeat(5000), "y".repeat(5000)] },
    } })
    await journal.finish("completed")
    const event = (await invocations.getByRunId("limited-configuration"))?.observations.find(entry => entry.name === "vitehub.agent.configured")
    expect(event?.attributes?.["vitehub.agent.configuration"]).toEqual({ instructions: ["x".repeat(4096), "[truncated]"] })
    expect(event?.attributes?.["vitehub.agent.configurationTruncated"]).toBe(true)
  })

  it("marks bounded Agent configuration as truncated", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("bounded-configuration"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      attributes: { "vitehub.agent.configuration": { instructions: ["x".repeat(100_000)] } },
      name: "vitehub.agent.configured",
      type: "run",
    })
    await journal.finish("completed")

    const configured = (await invocations.getByRunId("bounded-configuration"))?.observations
      .find(entry => entry.name === "vitehub.agent.configured")
    expect(configured?.attributes?.["vitehub.agent.configurationTruncated"]).toBe(true)
  })

  it("retains realistic Agent tool configuration without marking setup as truncated", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("tool-configuration"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    const tools = Array.from({ length: 40 }, (_, index) => ({
      description: `Inspect support resource ${index}`,
      name: `support_resource_${index}`,
      parameters: {
        additionalProperties: false,
        properties: { query: { type: "string" } },
        required: ["query"],
        type: "object",
      },
    }))
    await journal.context.traceLog?.append({
      attributes: { "vitehub.agent.configuration": { capabilities: [{ id: "support", tools }] } },
      name: "vitehub.agent.configured",
      type: "run",
    })
    await journal.finish("completed")

    const configured = (await invocations.getByRunId("tool-configuration"))?.observations
      .find(entry => entry.name === "vitehub.agent.configured")
    expect(configured?.attributes).not.toHaveProperty("vitehub.agent.configurationTruncated")
    expect(configured?.attributes?.["vitehub.agent.configuration"]).toMatchObject({
      capabilities: [{ tools }],
    })
  })

  it("preserves sanitized Agent configuration depth and indexes its resolved model", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const saturatedAnnotations = Object.fromEntries(
      Array.from({ length: 32 }, (_, index) => [`custom.${index}`, index]),
    )
    const journal = await bindAgentInvocations(
      invocations,
      runtime("nested-configuration", saturatedAnnotations),
    )
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      attributes: {
        "vitehub.agent.configuration": {
          capabilities: [{ id: "otlp", metadata: { signals: ["traces"] } }],
          driver: { kind: "provider", model: { id: "gpt-5.6-sol", provider: "codex" } },
          runtime: { name: "ViteHub" },
        },
      },
      name: "vitehub.agent.configured",
      type: "run",
    })
    await journal.finish("completed")

    const record = await invocations.getByRunId("nested-configuration")
    const configured = record?.observations.findLast(entry => entry.name === "vitehub.agent.configured")
    expect(configured?.attributes).not.toHaveProperty("vitehub.agent.configurationTruncated")
    expect(configured?.attributes?.["vitehub.agent.configuration"]).toMatchObject({
      capabilities: [{ id: "otlp", metadata: { signals: ["traces"] } }],
    })
    expect(record?.annotations).toMatchObject({
      "agent.model.id": "gpt-5.6-sol",
      "agent.model.provider": "codex",
    })
    expect(Object.keys(record?.annotations || {})).toHaveLength(32)
    await expect(invocations.list()).resolves.toMatchObject({
      invocations: [{ annotations: {
        "agent.model.id": "gpt-5.6-sol",
        "agent.model.provider": "codex",
      } }],
    })
  })

  it.each(["input.messages", "input.prompt"])("keeps newer %s messages whole when an older message exceeds the string limit", async (key) => {
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime(`large-${key}`))
    if (!journal) throw new Error("Expected the invocation journal.")
    const messages = [
      { id: "first", parts: [{ text: "x".repeat(100_000), type: "text" }], role: "user" },
      { content: "second message", role: "assistant", id: "second" },
      { parts: [{ text: "", type: "text" }], role: "user", id: "third" },
    ]
    await journal.context.traceLog?.append({ attributes: { [key]: messages }, name: "agent.input", type: "run" })
    await journal.finish("completed")

    const observation = (await invocations.getByRunId(`large-${key}`))?.observations.find(entry => entry.name === "agent.input")
    expect(observation?.attributes?.[key]).toEqual([
      { id: "first", parts: [{ text: expect.stringMatching(/^x{65536}$/), type: "text" }], role: "user" },
      { content: "second message", role: "assistant", id: "second" },
      { parts: [{ text: "", type: "text" }], role: "user", id: "third" },
    ])
    expect(observation?.attributes).not.toHaveProperty(`${key}.omitted`)
    expect(observation?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(messages[0]?.parts?.[0]?.text).toHaveLength(100_000)
  })

  describe("Channel message history", () => {
    const header = (index: number) => `[Tue 18 Nov 2026 10:${String(index).padStart(2, "0")} CET · msg 17634600${index} · from Ada Lovelace (id 29:1ada)]`
    const teamsMessage = (index: number, text: string, mentions = 0) => ({
      createdAt: `2026-11-18T09:${String(index).padStart(2, "0")}:00.000Z`,
      id: `msg-${index}`,
      metadata: {
        chat: {
          edited: false,
          mentions: Array.from({ length: mentions }, (_, mention) => ({ aadObjectId: `aad-${mention}`, email: `person${mention}@quiver.dk`, id: `29:${mention}`, kind: "person", name: `Person ${mention}`, offset: mention, role: "member", team: "forecasting", tenant: "quiver", userPrincipalName: `person${mention}@quiver.dk` })),
          threadId: "teams:19:forecasting@thread.tacv2",
        },
      },
      parts: [
        { data: { modelText: header(index) }, id: "message-header", type: "data-chat-message-header" },
        { id: "text-0", text, type: "text" },
      ],
      role: index % 3 === 0 ? "assistant" : "user",
    })

    it("keeps every part of a message that fits the budget, in the history and the trigger", async () => {
      const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
      const message = { id: "msg-1", parts: Array.from({ length: 40 }, (_, index) => ({ id: `text-${index}`, text: `part ${index}`, type: "text" })), role: "user" }
      const journal = await bindAgentInvocations(invocations, runtime("many-parts"))
      if (!journal) throw new Error("Expected the invocation journal.")
      await journal.context.traceLog?.append({ attributes: { "input.messages": [message], "input.trigger.message": message }, name: "agent.input", type: "run" })
      await journal.finish("completed")
      const observation = (await invocations.getByRunId("many-parts"))?.observations.find(entry => entry.name === "agent.input")
      expect(observation?.attributes?.["input.messages"]).toEqual([message])
      expect(observation?.attributes?.["input.trigger.message"]).toEqual(message)
      expect(observation?.attributes).not.toHaveProperty("vitehub.observation.truncated")
    })

    it.each([
      ["item count", (index: number) => teamsMessage(index, `Message ${index}: why does b11b lead time change?`, 33)],
      ["string length", (index: number) => teamsMessage(index, `Message ${index}: ${"forecast ".repeat(1_000)}`)],
    ])("keeps the newest messages and the whole trigger under %s pressure", async (_pressure, create) => {
      const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore(), metadataContent: defaultAgentInvocationsMetadataContent })
      const messages = Array.from({ length: 50 }, (_, index) => create(index + 1))
      messages[49]!.role = "user"
      const agent = defineAgent({ driver: { run: () => "done" }, invocations, runtime: false })
      const runId = `teams-history-${_pressure}`
      await runAgentWithContext(agent, { ...runtime(runId), run: { messageId: "msg-50", runId } }, { messages: messages as never })

      const start = (await invocations.getByRunId(runId))?.observations.find(entry => entry.name === "agent.invocation.start")
      const kept = start?.attributes?.["input.messages"]
      if (!Array.isArray(kept)) throw new Error("Expected the input messages.")
      const omitted = start?.attributes?.["input.messages.omitted"]
      expect(omitted).toBeGreaterThan(0)
      expect(start?.attributes?.["input.messages.total"]).toBe(50)
      expect(kept).toHaveLength(50 - Number(omitted))
      expect(kept.map(message => message.id)).toEqual(messages.slice(Number(omitted)).map(message => message.id))
      expect(kept.at(-1)).toMatchObject({ id: "msg-50", parts: [{ data: { modelText: header(50) } }, { text: messages[49]!.parts[1]!.text }] })
      expect(kept.at(-1)).toEqual(messages[49])
      expect(kept[0]).toMatchObject({ parts: [{ data: { modelText: header(Number(omitted) + 1) } }, { type: "text" }] })
      expect(start?.attributes?.["input.trigger.message"]).toEqual(messages[49])
      expect(start?.attributes?.["vitehub.observation.truncatedAttributes"]).toEqual(["input.messages"])
    })
  })

  it.each(["input.messages", "input.prompt"])("retains short %s messages unchanged", async (key) => {
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime(`short-${key}`))
    if (!journal) throw new Error("Expected the invocation journal.")
    const messages = [{ content: "Hello", role: "user", id: "first" }]
    await journal.context.traceLog?.append({ attributes: { [key]: messages }, name: "agent.input", type: "run" })
    await journal.finish("completed")
    const observation = (await invocations.getByRunId(`short-${key}`))?.observations.find(entry => entry.name === "agent.input")
    expect(observation?.attributes?.[key]).toEqual(messages)
    expect(observation?.attributes).not.toHaveProperty("vitehub.observation.truncated")
  })

  it("marks bounded ordinary observations as truncated", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("bounded-ordinary-observation"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      attributes: { metadata: "x".repeat(10_000) },
      name: "tool.finish",
      type: "run",
    })
    await journal.finish("completed")

    const observation = (await invocations.getByRunId("bounded-ordinary-observation"))?.observations
      .find(entry => entry.name === "tool.finish")
    expect(observation?.attributes?.["vitehub.observation.truncated"]).toBe(true)
  })

  it("keeps long run IDs and names the shortened attributes", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("named-truncated-attributes"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    const runId = JSON.stringify(["owner:chat:bot:teams:inline-steer:" + "t".repeat(400), "teams:" + "t".repeat(400), "message"])
    await journal.context.traceLog?.append({ attributes: { "agent.run.id": runId, "message.content": "Done" }, name: "agent.message.delta", type: "run" })
    await journal.context.traceLog?.append({ attributes: { "agent.run.id": runId, metadata: "x".repeat(10_000) }, name: "tool.finish", type: "run" })
    await journal.finish("completed")

    const observations = (await invocations.getByRunId("named-truncated-attributes"))?.observations
    const message = observations?.find(entry => entry.name === "agent.message.delta")
    expect(message?.attributes?.["agent.run.id"]).toBe(runId)
    expect(message?.attributes).not.toHaveProperty("vitehub.observation.truncated")
    const tool = observations?.find(entry => entry.name === "tool.finish")
    expect(tool?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(tool?.attributes?.["vitehub.observation.truncatedAttributes"]).toEqual(["metadata"])
  })

  it.each(["input.messages", "input.prompt"])("names hidden input parts apart from message text in %s", async (key) => {
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("hidden-input-parts"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    let data: Record<string, unknown> = { leaf: true }
    for (let depth = 0; depth < 40; depth++) data = { data }
    const hidden = [{ id: "m1", parts: [{ data, type: "data-header" }, { text: "even more", type: "text" }], role: "user" }]
    const cut = [{ id: "m2", parts: [{ text: "x".repeat(100_000), type: "text" }], role: "user" }]
    const history = Array.from({ length: 500 }, (_, index) => ({ content: `message ${index}`, role: "user" }))
    const attachment = [{ parts: [{ url: "https://example.com/" + "x".repeat(100_000), type: "file" }], role: "user" }]
    await journal.context.traceLog?.append({ attributes: { [key]: hidden }, name: "agent.hidden", type: "run" })
    await journal.context.traceLog?.append({ attributes: { [key]: cut }, name: "agent.cut", type: "run" })
    await journal.context.traceLog?.append({ attributes: { [key]: history }, name: "agent.history", type: "run" })
    await journal.context.traceLog?.append({ attributes: { [key]: attachment }, name: "agent.attachment", type: "run" })
    await journal.finish("completed")

    const observations = (await invocations.getByRunId("hidden-input-parts"))?.observations
    expect(observations?.find(entry => entry.name === "agent.hidden")?.attributes?.["vitehub.observation.truncatedAttributes"]).toEqual([`${key}.parts`])
    for (const name of ["agent.cut", "agent.history"]) {
      expect(observations?.find(entry => entry.name === name)?.attributes?.["vitehub.observation.truncatedAttributes"], name).toEqual([key])
    }
    expect(observations?.find(entry => entry.name === "agent.attachment")?.attributes?.["vitehub.observation.truncatedAttributes"]).toContain(key)
  })

  it("omits nested optional metadata without reporting content truncation", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("optional-observation-metadata"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      attributes: {
        "usage.record": {
          usage: { inputTokens: undefined, outputTokens: undefined, totalTokens: 42 },
        },
      },
      name: "agent.invocation.finish",
      type: "run",
    })
    await journal.finish("completed")

    const observation = (await invocations.getByRunId("optional-observation-metadata"))?.observations
      .find(entry => entry.name === "agent.invocation.finish")
    expect(observation?.attributes?.["usage.record"]).toEqual({ usage: { totalTokens: 42 } })
    expect(observation?.attributes).not.toHaveProperty("vitehub.observation.truncated")
  })

  it("preserves multi-response usage and nested cache evidence in the journal", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("response-usage-evidence"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    const usage = {
      model: "gpt-6-astra",
      cost: { usd: "0.4", estimated: true, source: "models.dev" },
      calls: Array.from({ length: 40 }, () => ({
        usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, inputTokenDetails: { cacheReadTokens: 80 }, details: { reasoningOutputTokens: 2 } },
        cost: { usd: "0.01", estimated: true, source: "models.dev" },
      })),
    }
    await journal.context.traceLog?.append({ attributes: { "usage.record": usage }, name: "agent.invocation.finish", type: "run" })
    await journal.finish("completed")
    const observation = (await invocations.getByRunId("response-usage-evidence"))?.observations.find(entry => entry.name === "agent.invocation.finish")
    expect(observation?.attributes?.["usage.record"]).toEqual(usage)
    expect(observation?.attributes).not.toHaveProperty("vitehub.observation.truncated")
  })

  it("reserves the observation attribute limit for the truncation marker", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("bounded-attribute-count"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    const attributes = Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`key-${index}`, index]))
    await journal.context.traceLog?.append({ attributes, name: "tool.finish", type: "run" })
    const exactLimitAttributes = Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`exact-${index}`, index]))
    await journal.context.traceLog?.append({ attributes: exactLimitAttributes, name: "tool.exact-limit", type: "run" })
    await journal.finish("completed")

    const observations = (await invocations.getByRunId("bounded-attribute-count"))?.observations
    const observation = observations?.find(entry => entry.name === "tool.finish")
    expect(observation?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(Object.keys(observation?.attributes || {})).toHaveLength(32)
    const exactLimitObservation = observations?.find(entry => entry.name === "tool.exact-limit")
    expect(exactLimitObservation?.attributes).toEqual(exactLimitAttributes)
  })

  it("bounds public trace payloads before persisting invocation observations", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("bounded-public-payload"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      name: "workspace.materialized",
      payload: { value: { files: "x".repeat(100_000) }, visibility: "public" },
      type: "lifecycle",
    })
    await journal.finish("completed")

    const observation = (await invocations.getByRunId("bounded-public-payload"))?.observations
      .find(entry => entry.name === "workspace.materialized")
    expect(observation?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(JSON.stringify(observation?.payload).length).toBeLessThan(100_000)
  })

  it("serializes structured public payload values before persisting invocation observations", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("structured-public-payload"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      name: "workspace.materialized",
      payload: {
        value: {
          createdAt: new Date("2026-08-27T00:00:00.000Z"),
          data: new Uint8Array([1, 2, 3]),
          files: new Map([["README.md", 42]]),
          invalidDate: new Date(Number.NaN),
          foreignInvalidDate: runInNewContext(`(() => { const value = new Date(NaN); Object.defineProperties(value, { toString: { value() { throw new Error("foreign toString"); } }, valueOf: { value() { throw new Error("foreign valueOf"); } }, [Symbol.toPrimitive]: { value() { throw new Error("foreign primitive"); } } }); return value })()`),
          paths: new Set(["README.md", "package.json"]),
          pattern: /vitehub/gi,
        },
        visibility: "public",
      },
      type: "lifecycle",
    })
    await journal.finish("completed")

    const observation = (await invocations.getByRunId("structured-public-payload"))?.observations
      .find(entry => entry.name === "workspace.materialized")
    expect(observation?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(observation?.payload).toEqual({
      value: {
        createdAt: { type: "Date", value: "2026-08-27T00:00:00.000Z" },
        data: { bytes: [1, 2, 3], type: "Uint8Array" },
        files: [["README.md", 42]],
        invalidDate: { type: "Date", value: "Invalid Date" },
        foreignInvalidDate: { type: "Date", value: "Invalid Date" },
        paths: ["README.md", "package.json"],
        pattern: { flags: "gi", lastIndex: 0, source: "vitehub" },
      },
      visibility: "public",
    })
  })

  it("retains RegExp state and Error details when bounding invocation observations", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({
      createdAt: "2026-08-27T00:00:00.000Z",
      id: "built-in-details",
      observations: [],
      status: "running",
      traceId: "built-in-details-trace",
      updatedAt: "2026-08-27T00:00:00.000Z",
    })
    const pattern = /vitehub/gi
    pattern.lastIndex = 3
    const error = new AggregateError([new Error("first")], "outer", { cause: { code: "inner" } })
    Object.assign(error, { code: "E_OUTER" })

    await store.update("built-in-details", {
      observation: {
        name: "workspace.materialized",
        payload: { value: { error, pattern }, visibility: "public" },
        sequence: 1,
        timestamp: "2026-08-27T00:00:00.000Z",
        type: "lifecycle",
      },
      timestamp: "2026-08-27T00:00:00.000Z",
    })

    expect((await store.get("built-in-details"))?.observations[0]?.payload).toEqual({
      value: {
        error: {
          cause: { code: "inner" },
          code: "E_OUTER",
          errors: [{ message: "first", name: "Error" }],
          message: "outer",
          name: "AggregateError",
        },
        pattern: { flags: "gi", lastIndex: 3, source: "vitehub" },
      },
      visibility: "public",
    })
  })

  it("serializes foreign-realm Error details when bounding invocation observations", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({
      createdAt: "2026-08-27T00:00:00.000Z",
      id: "foreign-error-details",
      observations: [],
      status: "running",
      traceId: "foreign-error-details-trace",
      updatedAt: "2026-08-27T00:00:00.000Z",
    })
    const error = runInNewContext('Object.assign(new AggregateError([new Error("first")], "outer", { cause: "inner" }), { code: "E_OUTER" })')

    await store.update("foreign-error-details", {
      observation: {
        name: "workspace.materialized",
        payload: { value: { error }, visibility: "public" },
        sequence: 1,
        timestamp: "2026-08-27T00:00:00.000Z",
        type: "lifecycle",
      },
      timestamp: "2026-08-27T00:00:00.000Z",
    })

    expect((await store.get("foreign-error-details"))?.observations[0]?.payload).toEqual({
      value: {
        error: {
          cause: "inner",
          code: "E_OUTER",
          errors: [{ message: "first", name: "Error" }],
          message: "outer",
          name: "AggregateError",
        },
      },
      visibility: "public",
    })
  })

  it("keeps the children of a foreign AggregateError subclass with its own name", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({
      createdAt: "2026-08-27T00:00:00.000Z",
      id: "foreign-aggregate-subclass",
      observations: [],
      status: "running",
      traceId: "foreign-aggregate-subclass-trace",
      updatedAt: "2026-08-27T00:00:00.000Z",
    })
    const error = runInNewContext('new (class ValidationError extends AggregateError { name = "ValidationError" })([new Error("field invalid")], "validation failed")')

    await store.update("foreign-aggregate-subclass", {
      observation: {
        name: "workspace.materialized",
        payload: { value: { error }, visibility: "public" },
        sequence: 1,
        timestamp: "2026-08-27T00:00:00.000Z",
        type: "lifecycle",
      },
      timestamp: "2026-08-27T00:00:00.000Z",
    })

    expect((await store.get("foreign-aggregate-subclass"))?.observations[0]?.payload).toEqual({
      value: {
        error: {
          errors: [{ message: "field invalid", name: "Error" }],
          message: "validation failed",
          name: "ValidationError",
        },
      },
      visibility: "public",
    })
  })

  it("recognizes foreign errors when stack formatting returns a non-string", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({
      createdAt: "2026-08-27T00:00:00.000Z",
      id: "foreign-error-custom-stack",
      observations: [],
      status: "running",
      traceId: "foreign-error-custom-stack-trace",
      updatedAt: "2026-08-27T00:00:00.000Z",
    })
    const error = runInNewContext('Error.prepareStackTrace = () => undefined; Object.assign(new Error("message"), { code: "E_CUSTOM_STACK" })')

    await store.update("foreign-error-custom-stack", {
      observation: {
        name: "workspace.materialized",
        payload: { value: { error }, visibility: "public" },
        sequence: 1,
        timestamp: "2026-08-27T00:00:00.000Z",
        type: "lifecycle",
      },
      timestamp: "2026-08-27T00:00:00.000Z",
    })

    expect((await store.get("foreign-error-custom-stack"))?.observations[0]?.payload).toEqual({
      value: { error: { code: "E_CUSTOM_STACK", message: "message", name: "Error" } },
      visibility: "public",
    })
  })

  it("recognizes foreign errors when stack formatting throws", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({
      createdAt: "2026-08-27T00:00:00.000Z",
      id: "foreign-error-throwing-stack",
      observations: [],
      status: "running",
      traceId: "foreign-error-throwing-stack-trace",
      updatedAt: "2026-08-27T00:00:00.000Z",
    })
    const error = runInNewContext('Error.prepareStackTrace = () => { throw new Error("stack failure") }; Object.assign(new Error("message"), { code: "E_THROWING_STACK" })')

    await store.update("foreign-error-throwing-stack", {
      observation: {
        name: "workspace.materialized",
        payload: { value: { error }, visibility: "public" },
        sequence: 1,
        timestamp: "2026-08-27T00:00:00.000Z",
        type: "lifecycle",
      },
      timestamp: "2026-08-27T00:00:00.000Z",
    })

    expect((await store.get("foreign-error-throwing-stack"))?.observations[0]?.payload).toEqual({
      value: { error: { code: "E_THROWING_STACK", message: "message", name: "Error" } },
      visibility: "public",
    })
  })

  it("does not treat an Error subclass named AggregateError as aggregate", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({
      createdAt: "2026-08-27T00:00:00.000Z",
      id: "spoofed-aggregate-error",
      observations: [],
      status: "running",
      traceId: "spoofed-aggregate-error-trace",
      updatedAt: "2026-08-27T00:00:00.000Z",
    })
    class SpoofedAggregateError extends Error {}
    Object.defineProperty(SpoofedAggregateError.prototype, "name", { value: "AggregateError" })
    const error = new SpoofedAggregateError("message")

    await store.update("spoofed-aggregate-error", {
      observation: {
        name: "workspace.materialized",
        payload: { value: { error }, visibility: "public" },
        sequence: 1,
        timestamp: "2026-08-27T00:00:00.000Z",
        type: "lifecycle",
      },
      timestamp: "2026-08-27T00:00:00.000Z",
    })

    expect((await store.get("spoofed-aggregate-error"))?.observations[0]?.payload).toEqual({
      value: { error: { message: "message", name: "AggregateError" } },
      visibility: "public",
    })
  })

  it("does not treat a prototype-shaped object as an Error", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({
      createdAt: "2026-08-27T00:00:00.000Z",
      id: "spoofed-error",
      observations: [],
      status: "running",
      traceId: "spoofed-error-trace",
      updatedAt: "2026-08-27T00:00:00.000Z",
    })
    const prototype = { name: "Error", message: "spoofed" } as { name: string; message: string; constructor?: Function }
    function constructor() {}
    Object.defineProperty(constructor, "name", { value: "Error" })
    Object.defineProperty(constructor, "prototype", { value: prototype })
    prototype.constructor = constructor
    const error = Object.create(prototype)
    error.detail = "value"

    await store.update("spoofed-error", {
      observation: {
        name: "workspace.materialized",
        payload: { value: { error }, visibility: "public" },
        sequence: 1,
        timestamp: "2026-08-27T00:00:00.000Z",
        type: "lifecycle",
      },
      timestamp: "2026-08-27T00:00:00.000Z",
    })

    expect((await store.get("spoofed-error"))?.observations[0]?.payload).toEqual({
      value: { error: "[unsupported Object]" },
      visibility: "public",
    })
  })

  it.each([
    [`Object(false)`, { type: "Boolean", value: false }],
    [`Object(5)`, { type: "Number", value: 5 }],
    [`Object("one")`, { type: "String", value: "one" }],
    [`Object(9n)`, { type: "BigInt", value: "9" }],
    [`Object(2n ** 63n)`, { type: "BigInt", value: "9223372036854775808" }],
    [`Object(NaN)`, { type: "Number", value: null }],
    [`Object(Infinity)`, { type: "Number", value: null }],
    [`Object(-0)`, { type: "Number", value: -0 }],
    [`new Proxy(Object(false), {})`, "[unsupported Object]"],
    [`new Proxy(Object(5), {})`, "[unsupported Object]"],
    [`new Proxy(Object("one"), {})`, "[unsupported Object]"],
    [`new Proxy(Object(9n), {})`, "[unsupported BigInt]"],
    [`Object(Symbol("excluded"))`, "[unsupported Symbol]"],
    [`({ [Symbol.toStringTag]: "Boolean" })`, "[unsupported Boolean]"],
    [`({ [Symbol.toStringTag]: "Number" })`, "[unsupported Number]"],
    [`({ [Symbol.toStringTag]: "String" })`, "[unsupported String]"],
    [`({ [Symbol.toStringTag]: "BigInt" })`, "[unsupported BigInt]"],
  ])("preserves boxed primitive recognition for foreign %s without calling valueOf", async (expression, expected) => {
    const value: object = runInNewContext(expression)
    const valueOf = vi.fn(() => { throw new Error("Custom valueOf must not run") })
    Object.defineProperty(value, "valueOf", { value: valueOf })
    const store = createMemoryAgentInvocationStore()
    await store.create({
      createdAt: "2026-08-27T00:00:00.000Z",
      id: "boxed-primitive",
      observations: [],
      status: "running",
      traceId: "boxed-primitive-trace",
      updatedAt: "2026-08-27T00:00:00.000Z",
    })
    const invocations = defineAgentInvocations({
      store,
      redact: observation => ({ ...observation, payload: { value, visibility: "public" } }),
    })
    await invocations.appendObservation("boxed-primitive", {
      name: "workspace.materialized",
      type: "lifecycle",
    }, { id: "boxed-observation" })
    expect((await invocations.get("boxed-primitive"))?.observations[0]?.payload).toEqual({
      value: expected, visibility: "public",
    })
    expect(valueOf).not.toHaveBeenCalled()
  })

  // Node.js 22 structuredClone() turns a File into a Blob, so the payload stays private there.
  it.skipIf(nodeMajor < 24)("serializes public Blob, File, and boxed primitive payload values before persistence", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("remaining-structured-public-payload"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      name: "workspace.materialized",
      payload: {
        value: {
          blob: new Blob([new Uint8Array([1, 2])], { type: "application/octet-stream" }),
          boxedBigInt: Object(9n),
          boxedBoolean: new Boolean(false),
          boxedNumber: new Number(5),
          boxedString: new String("one"),
          file: new File([new Uint8Array([3, 4])], "report.txt", { lastModified: 1_768_435_200_000, type: "text/plain" }),
        },
        visibility: "public",
      },
      type: "lifecycle",
    })
    await journal.finish("completed")

    const observation = (await invocations.getByRunId("remaining-structured-public-payload"))?.observations
      .find(entry => entry.name === "workspace.materialized")
    expect(observation?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(observation?.payload).toEqual({
      value: {
        blob: { bytes: [1, 2], mediaType: "application/octet-stream", size: 2, type: "Blob" },
        boxedBigInt: { type: "BigInt", value: "9" },
        boxedBoolean: { type: "Boolean", value: false },
        boxedNumber: { type: "Number", value: 5 },
        boxedString: { type: "String", value: "one" },
        file: {
          bytes: [3, 4],
          lastModified: 1_768_435_200_000,
          mediaType: "text/plain",
          name: "report.txt",
          size: 2,
          type: "File",
        },
      },
      visibility: "public",
    })
    expect(observation?.attributes?.["vitehub.payload.value"]).toEqual(observation?.payload?.visibility === "public"
      ? observation.payload.value
      : undefined)
  })

  it("marks undefined public payload values as truncated and preserves their positions", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("undefined-public-payload"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      name: "workspace.materialized",
      payload: {
        value: {
          array: [undefined],
          direct: undefined,
          files: new Map([["README.md", undefined]]),
          paths: new Set([undefined]),
        },
        visibility: "public",
      },
      type: "lifecycle",
    })
    await journal.context.traceLog?.append({
      name: "workspace.undefined",
      payload: { value: undefined, visibility: "public" },
      type: "lifecycle",
    })
    await journal.context.traceLog?.append({
      name: "workspace.undefined-array",
      payload: { value: [undefined], visibility: "public" },
      type: "lifecycle",
    })
    Object.defineProperty(Array.prototype, "0", { configurable: true, value: "inherited-secret", writable: true })
    try {
      await journal.context.traceLog?.append({
        name: "workspace.sparse-array",
        payload: { value: Array(1), visibility: "public" },
        type: "lifecycle",
      })
    }
    finally {
      delete Array.prototype[0]
    }
    await journal.finish("completed")

    const observations = (await invocations.getByRunId("undefined-public-payload"))?.observations
    const observation = observations?.find(entry => entry.name === "workspace.materialized")
    expect(observation?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(observation?.payload).toEqual({
      value: {
        array: [null],
        files: [["README.md", null]],
        paths: [null],
      },
      visibility: "public",
    })
    expect(observations?.find(entry => entry.name === "workspace.undefined")?.payload).toEqual({
      value: null,
      visibility: "public",
    })
    for (const name of ["workspace.undefined-array", "workspace.sparse-array"]) {
      const arrayObservation = observations?.find(entry => entry.name === name)
      expect(arrayObservation?.attributes?.["vitehub.observation.truncated"]).toBe(true)
      expect(arrayObservation?.payload).toEqual({ value: [null], visibility: "public" })
    }
  })

  it("marks each lossy public payload scalar as truncated", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("lossy-public-payload-scalars"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      name: "workspace.bigint",
      payload: { value: 1n, visibility: "public" },
      type: "lifecycle",
    })
    await journal.context.traceLog?.append({
      name: "workspace.nan",
      payload: { value: Number.NaN, visibility: "public" },
      type: "lifecycle",
    })
    await journal.context.traceLog?.append({
      name: "workspace.negative-zero",
      payload: { value: -0, visibility: "public" },
      type: "lifecycle",
    })
    await journal.finish("completed")

    const observations = (await invocations.getByRunId("lossy-public-payload-scalars"))?.observations
    expect(observations?.find(entry => entry.name === "workspace.bigint")).toMatchObject({
      attributes: { "vitehub.observation.truncated": true },
      payload: { value: "1", visibility: "public" },
    })
    expect(observations?.find(entry => entry.name === "workspace.nan")).toMatchObject({
      attributes: { "vitehub.observation.truncated": true },
      payload: { value: null, visibility: "public" },
    })
    expect(observations?.find(entry => entry.name === "workspace.negative-zero")).toMatchObject({
      attributes: { "vitehub.observation.truncated": true },
      payload: { value: -0, visibility: "public" },
    })
  })

  it("persists the base log payload snapshot", async () => {
    let releaseEntry!: () => void
    const entryReleased = new Promise<void>(resolve => {
      releaseEntry = resolve
    })
    const onEntry = vi.fn(async () => {
      await entryReleased
    })
    const traceLog = createTraceEventLog({ onEntry })
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, { ...runtime("payload-snapshot"), traceLog })
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    const value = { message: "original" }

    const appended = journal.context.traceLog?.append({
      name: "workspace.snapshot",
      payload: { value, visibility: "public" },
      type: "lifecycle",
    })
    await vi.waitFor(() => expect(onEntry).toHaveBeenCalledOnce())
    value.message = "mutated"
    releaseEntry()
    await appended
    await journal.finish("completed")

    const observation = (await invocations.getByRunId("payload-snapshot"))?.observations
      .find(entry => entry.name === "workspace.snapshot")
    expect(observation?.payload).toEqual({ value: { message: "original" }, visibility: "public" })
  })

  it("uses the wrapped trace log timestamp for the persisted observation", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const wrappedTimestamp = "2000-01-01T00:00:00.000Z"
    const traceLog = {
      append: vi.fn(async event => ({ ...event, sequence: 1, timestamp: wrappedTimestamp })),
      entries: () => [],
    }
    const journal = await bindAgentInvocations(invocations, { ...runtime("wrapped-timestamp"), traceLog })
    if (!journal) throw new Error("Expected the invocation journal to be configured.")

    const entry = await journal.context.traceLog?.append({ name: "custom.event", type: "run" })

    expect(entry?.timestamp).toBe(wrappedTimestamp)
    await vi.waitFor(async () => {
      const observation = (await invocations.getByRunId("wrapped-timestamp"))?.observations
        .find(item => item.name === "custom.event")
      expect(observation?.timestamp).toBe(wrappedTimestamp)
    })
  })

  it("bounds large structured public payload values before persistence", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("bounded-structured-public-payload"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      name: "workspace.materialized",
      payload: {
        value: {
          bytes: new Uint8Array(100_000),
          files: new Map(Array.from({ length: 100_000 }, (_, index) => [index, index])),
          paths: new Set(Array.from({ length: 100_000 }, (_, index) => index)),
          pattern: new RegExp("x".repeat(100_000)),
        },
        visibility: "public",
      },
      type: "lifecycle",
    })
    await journal.finish("completed")

    const observation = (await invocations.getByRunId("bounded-structured-public-payload"))?.observations
      .find(entry => entry.name === "workspace.materialized")
    expect(observation?.attributes?.["vitehub.observation.truncated"]).toBe(true)
    expect(JSON.stringify(observation?.payload).length).toBeLessThan(70_000)
  })

  it("preserves canonical trace attributes when bounding invocation observations", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const journal = await bindAgentInvocations(invocations, runtime("bounded-trace-attributes"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.context.traceLog?.append({
      activity: { owner: "vitehub", phase: "setup" },
      attributes: Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`ordinary.${index}`, index])),
      name: "workspace.materialized",
      payload: { summary: "Workspace ready", visibility: "summary" },
      type: "lifecycle",
    })
    await journal.finish("completed")

    const observation = (await invocations.getByRunId("bounded-trace-attributes"))?.observations
      .find(entry => entry.name === "workspace.materialized")
    expect(observation?.attributes).toMatchObject({
      "vitehub.activity.owner": "vitehub",
      "vitehub.activity.phase": "setup",
      "vitehub.observation.truncated": true,
      "vitehub.payload.summary": "Workspace ready",
      "vitehub.payload.visibility": "summary",
    })
  })

  it("keeps resolved instructions out of metadata-only invocation journals", async () => {
    const { MockLanguageModelV3 } = await import("ai/test")
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      capabilities: [inspectableToolCapability()],
      channels: { reviews: { kind: "github" } },
      driver: {
        instructions: "Sensitive resolved instructions",
        model: new MockLanguageModelV3({
          doGenerate: {
            content: [{ text: "done", type: "text" }],
            finishReason: { raw: "stop", unified: "stop" },
            usage: {
              inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
              outputTokens: { reasoning: 0, text: 1, total: 1 },
            },
            warnings: [],
          },
        }),
      },
      invocations,
    })

    await runAgentWithContext(agent, runtime("metadata-only-instructions"), { prompt: "hello" })

    const configured = (await invocations.getByRunId("metadata-only-instructions"))?.observations
      .findLast(entry => entry.name === "vitehub.agent.configured")
    expect(configured).toMatchObject({
      activity: { owner: "vitehub", phase: "setup" },
      attributes: {
        "vitehub.activity.owner": "vitehub",
        "vitehub.activity.phase": "setup",
      },
    })
    const configurationValue = configured?.attributes?.["vitehub.agent.configuration"]
    const configuration = isRuntimeRecord(configurationValue) ? configurationValue : undefined
    expect(configuration).not.toHaveProperty("instructions")
    expect(configured?.attributes?.["vitehub.agent.configuration.fingerprint"])
      .toBe(configuration?.fingerprint)
    expect(configuration).toMatchObject({
      channels: [{ id: "reviews", kind: "github" }],
      fingerprint: expect.stringMatching(/^sha256_[a-f0-9]{64}$/),
      tools: [{ name: "search" }],
    })
    expect(JSON.stringify(configured?.attributes?.["vitehub.agent.configuration"])).not.toContain("Search indexed records")
  })

  it("retains configuration explicitly without retaining arbitrary trace content", async () => {
    const invocations = defineAgentInvocations({ configuration: "content", store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      invocations,
      capabilities: [inspectableToolCapability()],
      driver: { run: async context => {
        await context.traceLog?.append({ name: "private", type: "run", attributes: { "input.prompt": "private prompt" } })
        return "done"
      } },
    })
    await runAgentWithContext(agent, runtime("configuration-only"), { prompt: "hello" })
    const record = await invocations.getByRunId("configuration-only")
    const configured = record?.observations.findLast(entry => entry.name === "vitehub.agent.configured")
    expect(JSON.stringify(configured?.attributes?.["vitehub.agent.configuration"])).toContain("Search indexed records")
    const privateEvent = record?.observations.find(entry => entry.name === "private")
    expect(JSON.stringify(privateEvent)).not.toContain("private prompt")
  })

  it("persists resolved instructions when invocation content is enabled", async () => {
    const { MockLanguageModelV3 } = await import("ai/test")
    const invocations = defineAgentInvocations({
      content: "content",
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      capabilities: [inspectableToolCapability()],
      driver: {
        instructions: "Inspectable resolved instructions",
        model: new MockLanguageModelV3({
          doGenerate: {
            content: [{ text: "done", type: "text" }],
            finishReason: { raw: "stop", unified: "stop" },
            usage: {
              inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
              outputTokens: { reasoning: 0, text: 1, total: 1 },
            },
            warnings: [],
          },
        }),
      },
      invocations,
    })

    await runAgentWithContext(agent, runtime("content-instructions"), { prompt: "hello" })

    const configured = (await invocations.getByRunId("content-instructions"))?.observations
      .findLast(entry => entry.name === "vitehub.agent.configured")
    expect(configured?.attributes?.["vitehub.agent.configuration"]).toMatchObject({
      instructions: ["Inspectable resolved instructions"],
      tools: [{
        description: "Search indexed records.",
        inputSchema: {
          additionalProperties: false,
          properties: { query: { type: "string" } },
          required: ["query"],
          type: "object",
        },
        name: "search",
      }],
    })
  })

  it("persists exact tool descriptions for content-enabled Console inspection", async () => {
    const { MockLanguageModelV3 } = await import("ai/test")
    const invocations = defineAgentInvocations({
      content: "content",
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      capabilities: [defineCapability({
        id: "lookup",
        tools: {
          lookup: {
            description: `  Find matching records.\n${"Detailed guidance. ".repeat(20)}  `,
            execute: () => "unused",
            name: "lookup",
          },
        },
      })],
      driver: {
        model: new MockLanguageModelV3({
          doGenerate: {
            content: [{ text: "done", type: "text" }],
            finishReason: { raw: "stop", unified: "stop" },
            usage: {
              inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
              outputTokens: { reasoning: 0, text: 1, total: 1 },
            },
            warnings: [],
          },
        }),
      },
      invocations,
    })

    await runAgentWithContext(agent, runtime("tool-descriptions"), { prompt: "hello" })

    const configured = (await invocations.getByRunId("tool-descriptions"))?.observations
      .findLast(entry => entry.name === "vitehub.agent.configured")
    // SAFETY: The invocation configuration event owns the asserted, JSON-compatible tools projection.
    const configuration = configured?.attributes?.["vitehub.agent.configuration"] as { tools?: { description?: string, name: string }[] } | undefined
    expect(configuration?.tools).toEqual([expect.objectContaining({
      description: `  Find matching records.\n${"Detailed guidance. ".repeat(20)}  `,
      name: "lookup",
    })])
    expect(configuration?.tools?.[0]?.description).toContain("\n")
  })

  it("does not reacquire journal ownership for observations appended after finish", async () => {
    const memory = createMemoryAgentInvocationStore()
    const claim = vi.fn(memory.claim)
    const invocations = defineAgentInvocations({ store: { ...memory, claim } })
    let appendTrace: ((event: { name: string, type: "run" }) => unknown) | undefined
    const agent = defineAgent({
      driver: { run(context) {
        appendTrace = context.traceLog?.append.bind(context.traceLog)
        return "done"
      } },
      invocations,
      runtime: false,
    })

    await expect(runAgentWithContext(agent, runtime("late-observation"), {})).resolves.toBe("done")
    const claimsAfterFinish = claim.mock.calls.length
    await appendTrace?.({ name: "late", type: "run" })
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(claim).toHaveBeenCalledTimes(claimsAfterFinish)
    expect((await invocations.getByRunId("late-observation"))?.observations.some(entry => entry.name === "late")).toBe(false)
  })

  it("keeps claim ownership for long-running invocations", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      const claim = vi.fn(memory.claim)
      const invocations = defineAgentInvocations({ store: { ...memory, claim } })
      const journal = await bindAgentInvocations(invocations, runtime("long-running"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()

      await vi.advanceTimersByTimeAsync(60 * 60_000 + 30_000)
      const claimsAfterFirstHour = claim.mock.calls.length
      await vi.advanceTimersByTimeAsync(30_000)

      expect(claim.mock.calls.length).toBeGreaterThan(claimsAfterFirstHour)
      await journal.finish("completed")
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each((["memory", "sqlite"] as const).flatMap(backend =>
    (["response", "commit"] as const).map(settlement => ({ backend, settlement })),
  ))("keeps a newer Workflow handoff claim after a timed-out heartbeat $settlement on $backend", async ({ backend, settlement }) => {
    const client = backend === "sqlite" ? createClient({ url: ":memory:" }) : undefined
    vi.useFakeTimers()
    try {
      const memory = client ? createLibsqlAgentInvocationStore({ client }) : createMemoryAgentInvocationStore()
      let releaseResponse!: () => void
      const claim = vi.fn(async (...args: Parameters<typeof memory.claim>) => {
        const delayed = claim.mock.calls.length === 3
        if (delayed && settlement === "commit") await new Promise<void>(resolve => { releaseResponse = resolve })
        const owned = await memory.claim(...args)
        if (delayed && settlement === "response") await new Promise<void>(resolve => { releaseResponse = resolve })
        return owned
      })
      const invocations = defineAgentInvocations({ store: { ...memory, claim } })
      const journal = await bindAgentInvocations(invocations, runtime("late-heartbeat-handoff"))
      if (!journal) throw new Error("Expected the invocation journal.")
      await journal.running()
      await vi.advanceTimersByTimeAsync(11_000)
      expect(journal.claimStatus).toBe("unavailable")
      const token = await journal.handoffClaim()
      expect(token).toEqual(expect.any(String))
      const record = (await invocations.getByRunId("late-heartbeat-handoff"))!
      releaseResponse()
      await vi.advanceTimersByTimeAsync(0)
      expect(await memory.getClaimToken(record.id)).toBe(token)
      const duplicate = await bindAgentInvocations(invocations, runtime("late-heartbeat-handoff"))
      expect(duplicate?.claimStatus).toBe("conflict")
      const worker = await bindAgentInvocations(invocations, runtime("late-heartbeat-handoff"), { replaceClaimToken: token })
      expect(worker?.claimStatus).toBe("owned")
      await worker?.finish("completed")
    }
    finally { vi.useRealTimers(); client?.close() }
  })

  it.each([false, true])("cleans up an initial timed-out claim with a foreign owner %s", async foreign => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let releaseResponse!: () => void
      let started!: () => void
      const entered = new Promise<void>(resolve => { started = resolve })
      const claim = vi.fn(async (...args: Parameters<typeof memory.claim>) => {
        const owned = await memory.claim(...args)
        if (claim.mock.calls.length === 1) {
          started()
          await new Promise<void>(resolve => { releaseResponse = resolve })
        }
        return owned
      })
      const invocations = defineAgentInvocations({ store: { ...memory, claim } })
      const binding = bindAgentInvocations(invocations, runtime("initial-claim-timeout"))
      await entered
      await vi.advanceTimersByTimeAsync(1000)
      const journal = await binding
      expect(journal?.claimStatus).toBe("unavailable")
      const record = (await invocations.getByRunId("initial-claim-timeout"))!
      if (foreign) {
        expect(await memory.claim(record.id, "foreign", 30_000, { replaceExisting: true })).toBe(true)
        expect(await journal?.handoffClaim()).toBeUndefined()
        expect(journal?.claimStatus).toBe("conflict")
      }
      const foreignToken = foreign ? await memory.getClaimToken(record.id) : undefined
      releaseResponse()
      await vi.advanceTimersByTimeAsync(0)
      expect(await memory.getClaimToken(record.id)).toBe(foreignToken)
      if (!foreign) {
        const recovered = await bindAgentInvocations(invocations, runtime("initial-claim-timeout"))
        expect(recovered?.claimStatus).toBe("owned")
        await recovered?.releaseClaim()
      }
    }
    finally { vi.useRealTimers() }
  })

  it("keeps expected claim fencing after the current memory claim expires", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      await memory.create({
        createdAt: "2026-02-02T02:02:02.000Z",
        id: "expired-expected-claim",
        observations: [],
        status: "pending",
        traceId: "expired-expected-claim-trace",
        updatedAt: "2026-02-02T02:02:02.000Z",
      })

      expect(await memory.claim("expired-expected-claim", "first", 1)).toBe(true)
      expect(await memory.claim("expired-expected-claim", "second", 1, { expectedClaimIds: ["first"] })).toBe(true)
      await vi.advanceTimersByTimeAsync(2)
      expect(await memory.claim("expired-expected-claim", "stale", 30_000, { expectedClaimIds: ["first"] })).toBe(false)
      expect(await memory.claim("expired-expected-claim", "stale-force", 30_000, {
        expectedClaimIds: ["first"],
        replaceExisting: true,
      })).toBe(false)
    }
    finally { vi.useRealTimers() }
  })

  it("keeps expected claim fencing when a stale token is also supplied", async () => {
    const memory = createMemoryAgentInvocationStore()
    await memory.create({
      createdAt: "2026-02-02T02:02:02.000Z",
      id: "expected-token-fence",
      observations: [],
      status: "pending",
      traceId: "expected-token-fence-trace",
      updatedAt: "2026-02-02T02:02:02.000Z",
    })

    expect(await memory.claim("expected-token-fence", "first", 30_000)).toBe(true)
    const firstToken = await memory.getClaimToken("expected-token-fence")
    expect(firstToken).toEqual(expect.any(String))
    expect(await memory.claim("expected-token-fence", "second", 30_000, { expectedClaimIds: ["first"] })).toBe(true)
    expect(await memory.claim("expected-token-fence", "stale", 30_000, {
      expectedClaimIds: ["first"],
      replaceClaimToken: firstToken,
    })).toBe(false)
  })

  it("rejects a superseded memory claim after the newer claim expires", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      await memory.create({
        createdAt: "2026-02-02T02:02:02.000Z",
        id: "superseded-memory-claim",
        observations: [],
        status: "pending",
        traceId: "superseded-memory-claim-trace",
        updatedAt: "2026-02-02T02:02:02.000Z",
      })

      expect(await memory.claim("superseded-memory-claim", "first", 1)).toBe(true)
      expect(await memory.claim("superseded-memory-claim", "second", 1, { expectedClaimIds: ["first"] })).toBe(true)
      await vi.advanceTimersByTimeAsync(2)
      expect(await memory.claim("superseded-memory-claim", "first", 30_000)).toBe(false)
      expect(await memory.claim("superseded-memory-claim", "third", 30_000)).toBe(true)
    }
    finally { vi.useRealTimers() }
  })

  it("bounds unresolved claim generations and recovers without stale cleanup", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      const responses: Array<() => void> = []
      let started!: () => void
      const entered = new Promise<void>(resolve => { started = resolve })
      const claim = vi.fn(async (...args: Parameters<typeof memory.claim>) => {
        const owned = await memory.claim(...args)
        if (claim.mock.calls.length <= 2) {
          started()
          await new Promise<void>(resolve => { responses.push(resolve) })
        }
        return owned
      })
      const invocations = defineAgentInvocations({ store: { ...memory, claim } })
      const binding = bindAgentInvocations(invocations, runtime("bounded-claim-generations"))
      await entered
      await vi.advanceTimersByTimeAsync(1000)
      const journal = (await binding)!
      const firstHandoff = journal.handoffClaim()
      await vi.advanceTimersByTimeAsync(1000)
      expect(await firstHandoff).toBeUndefined()
      expect(await journal.handoffClaim()).toBeUndefined()
      expect(claim).toHaveBeenCalledTimes(2)
      responses[0]!()
      await vi.advanceTimersByTimeAsync(0)
      const token = await journal.handoffClaim()
      expect(token).toEqual(expect.any(String))
      responses[1]!()
      await vi.advanceTimersByTimeAsync(0)
      const record = (await invocations.getByRunId("bounded-claim-generations"))!
      expect(await memory.getClaimToken(record.id)).toBe(token)
      await journal.releaseClaim()
    }
    finally { vi.useRealTimers() }
  })

  it("releases a heartbeat claim completed after terminalization", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let releaseClaim: (() => void) | undefined
      const claim = vi.fn(async (...args: Parameters<typeof memory.claim>) => {
        if (claim.mock.calls.length === 3) {
          await new Promise<void>((resolve) => { releaseClaim = resolve })
        }
        return memory.claim(...args)
      })
      const invocations = defineAgentInvocations({ store: { ...memory, claim } })
      const journal = await bindAgentInvocations(invocations, runtime("terminal-heartbeat"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()

      await vi.advanceTimersByTimeAsync(10_000)
      const finishing = journal.finish("completed")
      await vi.advanceTimersByTimeAsync(1_000)
      await finishing
      releaseClaim?.()
      await vi.advanceTimersByTimeAsync(0)

      const record = await invocations.getByRunId("terminal-heartbeat")
      expect(record && await memory.claim(record.id, "post-terminal", 30_000)).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("does not queue terminal writes behind stalled observations", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      const invocations = defineAgentInvocations({
        observations: { maxCount: 256 },
        store: {
          ...memory,
          update(id, input, claimId) {
            if (input.observation) return new Promise(() => {})
            return memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("stalled-observations"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      for (let index = 0; index < 100; index++) {
        journal.context.traceLog?.append({ name: `event-${index}`, type: "run" })
      }

      const finishing = journal.finish("completed")
      await vi.advanceTimersByTimeAsync(1_000)
      await finishing

      expect((await invocations.getByRunId("stalled-observations"))?.status).toBe("completed")
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("prioritizes outcome evidence ahead of a saturated pending observation queue", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let releaseActive!: () => void
      let reportActiveStarted!: () => void
      let reportTerminalPersisted!: () => void
      const activeGate = new Promise<void>((resolve) => { releaseActive = resolve })
      const activeStarted = new Promise<void>((resolve) => { reportActiveStarted = resolve })
      const terminalPersisted = new Promise<void>((resolve) => { reportTerminalPersisted = resolve })
      const invocations = defineAgentInvocations({
        observations: { maxCount: 256 },
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (input.observation?.name === "active") {
              reportActiveStarted()
              await activeGate
            }
            else if (input.observation
              && input.observation.name !== "agent.stream.error"
              && input.observation.name !== "agent.invocation.finish") {
              return new Promise(() => {})
            }
            const updated = await memory.update(id, input, claimId)
            if (input.observation?.name === "agent.invocation.finish") reportTerminalPersisted()
            return updated
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("prioritized-outcome-observations"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ name: "active", type: "run" })
      await activeStarted
      for (let index = 0; index < 255; index++) {
        await journal.context.traceLog?.append({ name: `ordinary-${index}`, type: "run" })
      }
      await journal.context.traceLog?.append({
        attributes: { "error.message": "provider stream failed" },
        name: "agent.stream.error",
        type: "error",
      })
      await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run" })

      const finishing = journal.finish("failed", new Error("provider stream failed"))
      releaseActive()
      await terminalPersisted
      await vi.advanceTimersByTimeAsync(1_000)
      await finishing

      const record = await invocations.getByRunId("prioritized-outcome-observations")
      expect(record).toMatchObject({ status: "failed" })
      expect(record?.observations.map(observation => observation.name)).toEqual([
        "active",
        "agent.stream.error",
        "agent.invocation.finish",
      ])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("persists queued outcomes when the active observation reaches the finish deadline", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let reportActiveStarted!: () => void
      const activeStarted = new Promise<void>((resolve) => { reportActiveStarted = resolve })
      const invocations = defineAgentInvocations({
        observations: { maxCount: 256 },
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (input.observation?.name === "active") {
              reportActiveStarted()
              return await new Promise(() => {})
            }
            return await memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("finish-deadline-outcomes"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ name: "active", type: "run" })
      await activeStarted
      await journal.context.traceLog?.append({
        attributes: { "error.message": "provider stream failed" },
        name: "agent.stream.error",
        type: "error",
      })
      await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run" })

      const finishing = journal.finish("failed", new Error("provider stream failed"))
      await vi.advanceTimersByTimeAsync(3_000)
      await finishing

      const record = await invocations.getByRunId("finish-deadline-outcomes")
      expect(record).toMatchObject({ status: "failed" })
      expect(record?.observations).toContainEqual(expect.objectContaining({ name: "agent.stream.error" }))
      expect(record?.observations.at(-1)).toMatchObject({ name: "agent.invocation.finish" })
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("recovers every identified outcome missed before delivery terminalizes", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let reportActiveStarted!: () => void
      const activeStarted = new Promise<void>((resolve) => { reportActiveStarted = resolve })
      const recoveryTasks: Array<Promise<unknown>> = []
      const attempts = new Map<string, number>()
      const invocations = defineAgentInvocations({
        content: "content",
        store: {
          ...memory,
          async update(id, input, claimId) {
            const name = input.observation?.name
            if (name === "active") {
              reportActiveStarted()
              return await new Promise(() => {})
            }
            if (name) {
              const attempt = attempts.get(name) || 0
              attempts.set(name, attempt + 1)
              if ((name === "run.error" || name === "agent.invocation.finish") && attempt < 2) return
              if (name === "agent.channel.delivery.effect" && attempt === 0) return await new Promise(() => {})
            }
            return await memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, {
        ...runtime("finish-deadline-mixed-outcomes"),
        waitUntil: promise => recoveryTasks.push(promise),
      })
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ name: "active", type: "run" })
      await activeStarted
      await journal.context.traceLog?.append({
        attributes: { "error.message": "provider run failed" },
        name: "run.error",
        type: "error",
      })
      await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run" })
      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": "Failure notice" },
        name: "agent.channel.delivery.effect",
        type: "run",
      })

      const finishing = journal.finish("failed", new Error("provider run failed"))
      await vi.advanceTimersByTimeAsync(3_000)
      await finishing
      await Promise.all(recoveryTasks)

      const record = await invocations.getByRunId("finish-deadline-mixed-outcomes")
      expect(record).toMatchObject({ status: "failed" })
      expect(record?.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "run.error" }),
        expect.objectContaining({ name: "agent.invocation.finish" }),
        expect.objectContaining({ name: "agent.channel.delivery.effect" }),
      ]))
      expect(attempts).toEqual(new Map([
        ["run.error", 3],
        ["agent.invocation.finish", 3],
        ["agent.channel.delivery.effect", 2],
      ]))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("persists a queued delivery when its first write reaches the finish deadline", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let reportActiveStarted!: () => void
      let deliveryAttempts = 0
      const recoveryTasks: Array<Promise<unknown>> = []
      const activeStarted = new Promise<void>((resolve) => { reportActiveStarted = resolve })
      const invocations = defineAgentInvocations({
        content: "content",
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (input.observation?.name === "active") {
              reportActiveStarted()
              return await new Promise(() => {})
            }
            if (input.observation?.name === "agent.channel.delivery.effect" && deliveryAttempts++ === 0) {
              return await new Promise(() => {})
            }
            return await memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, {
        ...runtime("finish-deadline-delivery"),
        waitUntil: promise => recoveryTasks.push(promise),
      })
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ name: "active", type: "run" })
      await activeStarted
      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": "Reply before finalization" },
        name: "agent.channel.delivery.effect",
        type: "run",
      })

      const finishing = journal.finish("completed")
      await vi.advanceTimersByTimeAsync(3_000)
      await finishing
      await Promise.all(recoveryTasks)

      const record = await invocations.getByRunId("finish-deadline-delivery")
      expect(record).toMatchObject({ observationsTruncated: true, status: "completed" })
      expect(record?.observations).toContainEqual(expect.objectContaining({
        attributes: expect.objectContaining({ "channel.effect.content": "Reply before finalization" }),
        name: "agent.channel.delivery.effect",
      }))
      expect(deliveryAttempts).toBe(2)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each([false, true])("does not duplicate a delivery committed before a terminal update returns with attribute replacement %s", async (replaceAttributes) => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let reportActiveStarted!: () => void
      let deliveryUpdates = 0
      const activeStarted = new Promise<void>((resolve) => { reportActiveStarted = resolve })
      const recoveryTasks: Array<Promise<unknown>> = []
      const invocations = defineAgentInvocations({
        content: "content",
        redact: replaceAttributes ? observation => ({ ...observation, attributes: { "channel.effect.content": "Safe reply" } }) : undefined,
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (input.observation?.name === "active") {
              reportActiveStarted()
              return await new Promise(() => {})
            }
            const record = await memory.update(id, input, claimId)
            if (input.observation?.name === "agent.channel.delivery.effect" && deliveryUpdates++ === 0) {
              await new Promise<void>((resolve) => setTimeout(resolve, 1_500))
            }
            return record
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, {
        ...runtime("terminal-delivery-ambiguous-success"),
        waitUntil: promise => recoveryTasks.push(promise),
      })
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ name: "active", type: "run" })
      await activeStarted
      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": "Committed reply" },
        name: "agent.channel.delivery.effect",
        type: "run",
      })

      const finishing = journal.finish("completed")
      await vi.advanceTimersByTimeAsync(3_000)
      await finishing
      await Promise.all(recoveryTasks)

      const record = await invocations.getByRunId("terminal-delivery-ambiguous-success")
      expect(record?.observations.filter(observation => observation.name === "agent.channel.delivery.effect")).toHaveLength(1)
      expect(deliveryUpdates).toBe(2)
      if (replaceAttributes) {
        const observation = record?.observations.find(observation => observation.name === "agent.channel.delivery.effect")
        expect(observation?.attributes?.["vitehub.observation.id"]).toEqual(expect.any(String))
        expect(observation?.attributes?.["channel.effect.content"]).toBe("Safe reply")
      }
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("retries every queued delivery that misses terminal finalization", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let reportActiveStarted!: () => void
      let firstDeliveryAttempts = 0
      const activeStarted = new Promise<void>((resolve) => { reportActiveStarted = resolve })
      const recoveryTasks: Array<Promise<unknown>> = []
      const invocations = defineAgentInvocations({
        content: "content",
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (input.observation?.name === "active") {
              reportActiveStarted()
              return await new Promise(() => {})
            }
            if (input.observation?.attributes?.["channel.effect.content"] === "First reply") {
              const attempt = firstDeliveryAttempts++
              if (attempt === 0) return await new Promise(() => {})
              if (attempt === 1) return undefined
            }
            return await memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, {
        ...runtime("finish-deadline-deliveries"),
        waitUntil: promise => recoveryTasks.push(promise),
      })
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ name: "active", type: "run" })
      await activeStarted
      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": "First reply" },
        name: "agent.channel.delivery.effect",
        type: "run",
      })
      await journal.context.traceLog?.append({
        attributes: { "channel.effect.content": "Second reply" },
        name: "agent.channel.delivery.effect",
        type: "run",
      })

      const finishing = journal.finish("completed")
      await vi.advanceTimersByTimeAsync(3_000)
      await finishing
      await Promise.all(recoveryTasks)

      const record = await invocations.getByRunId("finish-deadline-deliveries")
      expect(record).toMatchObject({ observationsTruncated: true, status: "completed" })
      expect(record?.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          attributes: expect.objectContaining({ "channel.effect.content": "First reply" }),
          name: "agent.channel.delivery.effect",
        }),
        expect.objectContaining({
          attributes: expect.objectContaining({ "channel.effect.content": "Second reply" }),
          name: "agent.channel.delivery.effect",
        }),
      ]))
      expect(firstDeliveryAttempts).toBe(3)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("marks truncation when a queued ordinary observation reaches the finish deadline", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let releaseFirst!: () => void
      let reportFirstStarted!: () => void
      let reportQueuedStarted!: () => void
      const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
      const firstStarted = new Promise<void>((resolve) => { reportFirstStarted = resolve })
      const queuedStarted = new Promise<void>((resolve) => { reportQueuedStarted = resolve })
      const invocations = defineAgentInvocations({
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (input.observation?.name === "first") {
              reportFirstStarted()
              await firstGate
            }
            if (input.observation?.name === "queued") {
              reportQueuedStarted()
              return await new Promise(() => {})
            }
            return await memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("finish-deadline-queued-ordinary"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ name: "first", type: "run" })
      await firstStarted
      await journal.context.traceLog?.append({ name: "queued", type: "run" })

      const finishing = journal.finish("completed")
      releaseFirst()
      await queuedStarted
      await vi.advanceTimersByTimeAsync(3_000)
      await finishing

      const record = await invocations.getByRunId("finish-deadline-queued-ordinary")
      expect(record).toMatchObject({ observationsTruncated: true, status: "completed" })
      expect(record?.observations.map(observation => observation.name)).toEqual(["first"])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("does not mark truncation when a late observation persists before terminalization", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let releaseObservation!: () => void
      let reportObservationStarted!: () => void
      const observationGate = new Promise<void>((resolve) => { releaseObservation = resolve })
      const observationStarted = new Promise<void>((resolve) => { reportObservationStarted = resolve })
      let writes = Promise.resolve()
      const invocations = defineAgentInvocations({
        store: {
          ...memory,
          update(id, input, claimId) {
            const update = writes.then(async () => {
              if (input.observation?.name === "late") {
                reportObservationStarted()
                await observationGate
              }
              return await memory.update(id, input, claimId)
            })
            writes = update.then(() => undefined)
            return update
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("finish-deadline-late-success"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ name: "late", type: "run" })
      await observationStarted

      const finishing = journal.finish("completed")
      await vi.advanceTimersByTimeAsync(3_000)
      releaseObservation()
      await finishing

      const record = await invocations.getByRunId("finish-deadline-late-success")
      expect(record).toMatchObject({ status: "completed" })
      expect(record?.observations.map(observation => observation.name)).toEqual(["late"])
      expect(record?.observationsTruncated).toBeUndefined()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("marks truncation when terminalization overtakes a late observation no-op", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let releaseObservation!: () => void
      let reportObservationStarted!: () => void
      let reportTerminalPersisted!: () => void
      const observationGate = new Promise<void>((resolve) => { releaseObservation = resolve })
      const observationStarted = new Promise<void>((resolve) => { reportObservationStarted = resolve })
      const terminalPersisted = new Promise<void>((resolve) => { reportTerminalPersisted = resolve })
      const invocations = defineAgentInvocations({
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (input.observation?.name === "late") {
              reportObservationStarted()
              await observationGate
            }
            const updated = await memory.update(id, input, claimId)
            if (input.status === "completed") reportTerminalPersisted()
            return updated
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("finish-overtakes-late-observation"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ name: "late", type: "run" })
      await observationStarted

      const finishing = journal.finish("completed")
      await vi.advanceTimersByTimeAsync(3_000)
      await terminalPersisted
      releaseObservation()
      await finishing

      const record = await invocations.getByRunId("finish-overtakes-late-observation")
      expect(record).toMatchObject({ observationsTruncated: true, status: "completed" })
      expect(record?.observations).toEqual([])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("persists an active fatal observation at the finish deadline", async () => {
    vi.useFakeTimers()
    try {
      const memory = createMemoryAgentInvocationStore()
      let reportFatalStarted!: () => void
      let stallFatal = true
      const fatalStarted = new Promise<void>((resolve) => { reportFatalStarted = resolve })
      const invocations = defineAgentInvocations({
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (stallFatal && input.observation?.name === "run.error") {
              stallFatal = false
              reportFatalStarted()
              return await new Promise(() => {})
            }
            return await memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("finish-deadline-active-fatal"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({
        attributes: { "error.message": "provider run failed" },
        name: "run.error",
        type: "error",
      })
      await fatalStarted
      await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run" })

      const finishing = journal.finish("failed", new Error("provider run failed"))
      await vi.advanceTimersByTimeAsync(3_000)
      await finishing

      const record = await invocations.getByRunId("finish-deadline-active-fatal")
      expect(record).toMatchObject({ status: "failed" })
      expect(record?.observations).toContainEqual(expect.objectContaining({
        attributes: expect.objectContaining({ "vitehub.observation.id": expect.any(String) }),
        name: "run.error",
      }))
      expect(record?.observations).toContainEqual(expect.objectContaining({
        attributes: expect.objectContaining({ "vitehub.observation.id": expect.any(String) }),
        name: "agent.invocation.finish",
      }))
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds a saturated pending queue containing only outcome evidence", async () => {
    // Admission bounds are independent of wall-clock store timeout recovery.
    vi.useFakeTimers()
    try {
      let releaseActive!: () => void
      let reportActiveStarted!: () => void
      let observationWrites = 0
      const activeGate = new Promise<void>((resolve) => { releaseActive = resolve })
      const activeStarted = new Promise<void>((resolve) => { reportActiveStarted = resolve })
      const memory = createMemoryAgentInvocationStore()
      const invocations = defineAgentInvocations({
        observations: { maxCount: 256 },
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (input.observation) observationWrites++
            if (input.observation?.name === "active") {
              reportActiveStarted()
              await activeGate
            }
            return memory.update(id, input, claimId)
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("bounded-outcome-observations"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({ name: "active", type: "run" })
      await activeStarted
      for (let index = 0; index < 512; index++) {
        await journal.context.traceLog?.append({
          attributes: { "error.message": `provider stream failed ${index}` },
          name: "agent.stream.error",
          type: "error",
        })
      }
      await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run" })

      const finishing = journal.finish("failed", new Error("provider stream failed"))
      releaseActive()
      await finishing

      const record = await invocations.getByRunId("bounded-outcome-observations")
      expect(observationWrites).toBeLessThanOrEqual(256)
      expect(record?.observations.length).toBeLessThanOrEqual(256)
      expect(record?.observations[1]).toMatchObject({
        attributes: {
          "error.message": "provider stream failed 258",
          "vitehub.trace.truncated": true,
        },
        name: "agent.stream.error",
      })
      expect(record?.observations.at(-1)).toMatchObject({
        attributes: { "vitehub.trace.truncated": true },
        name: "agent.invocation.finish",
      })
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("keeps every identified priority outcome that fits before ordinary history", async () => {
    let releaseActive!: () => void
    let reportActiveStarted!: () => void
    let observationWrites = 0
    const activeGate = new Promise<void>((resolve) => { releaseActive = resolve })
    const activeStarted = new Promise<void>((resolve) => { reportActiveStarted = resolve })
    const memory = createMemoryAgentInvocationStore()
    const invocations = defineAgentInvocations({
      observations: { maxCount: 256 },
      store: {
        ...memory,
        async update(id, input, claimId) {
          if (input.observation) observationWrites++
          if (input.observation?.name === "active") {
            reportActiveStarted()
            await activeGate
          }
          return memory.update(id, input, claimId)
        },
      },
    })
    const journal = await bindAgentInvocations(invocations, runtime("ordered-outcome-observations"))
    if (!journal) throw new Error("Expected the invocation journal to be configured.")
    await journal.running()
    await journal.context.traceLog?.append({ name: "active", type: "run" })
    await activeStarted
    for (let index = 0; index < 255; index++) {
      await journal.context.traceLog?.append({ name: `ordinary-${index}`, type: "run" })
    }
    await journal.context.traceLog?.append({
      attributes: { generation: "older" },
      name: "agent.invocation.finish",
      type: "run",
    })
    await journal.context.traceLog?.append({
      attributes: { "error.message": "fatal run error" },
      name: "run.error",
      type: "error",
    })
    await journal.context.traceLog?.append({
      attributes: { generation: "latest" },
      name: "agent.invocation.finish",
      type: "run",
    })

    const finishing = journal.finish("failed", new Error("fatal run error"))
    releaseActive()
    await finishing

    const record = await invocations.getByRunId("ordered-outcome-observations")
    expect(observationWrites).toBeLessThanOrEqual(256)
    expect(record?.observations.length).toBeLessThanOrEqual(256)
    expect(record?.observations.slice(-3)).toMatchObject([
      { attributes: { generation: "older" }, name: "agent.invocation.finish" },
      { attributes: { "error.message": "fatal run error" }, name: "run.error" },
      { attributes: { generation: "latest" }, name: "agent.invocation.finish" },
    ])
  })

  it("requeues an in-flight earliest fatal observation when its write fails", async () => {
    // This test covers retry ordering and the count limit, not the wall-clock flush deadline.
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      let releaseFatal!: () => void
      let reportFatalStarted!: () => void
      let reportFatalRetried!: () => void
      let fatalWrites = 0
      let failFatal = true
      const fatalGate = new Promise<void>((resolve) => { releaseFatal = resolve })
      const fatalStarted = new Promise<void>((resolve) => { reportFatalStarted = resolve })
      const fatalRetried = new Promise<void>((resolve) => { reportFatalRetried = resolve })
      const memory = createMemoryAgentInvocationStore()
      const invocations = defineAgentInvocations({
        observations: { maxCount: 256 },
        store: {
          ...memory,
          async update(id, input, claimId) {
            const isEarliestFatal = input.observation?.attributes?.["error.message"] === "earliest fatal"
            if (isEarliestFatal) fatalWrites++
            if (failFatal && isEarliestFatal) {
              reportFatalStarted()
              await fatalGate
              failFatal = false
              return
            }
            const updated = await memory.update(id, input, claimId)
            if (isEarliestFatal) reportFatalRetried()
            return updated
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("retried-earliest-fatal"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({
        attributes: { "error.message": "earliest fatal" },
        name: "agent.stream.error",
        type: "error",
      })
      await fatalStarted
      for (let index = 0; index < 255; index++) {
        await journal.context.traceLog?.append({ name: `ordinary-${index}`, type: "run" })
      }
      await journal.context.traceLog?.append({
        attributes: { "error.message": "later fatal" },
        name: "agent.stream.error",
        type: "error",
      })
      await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run" })

      releaseFatal()
      await fatalRetried
      expect(fatalWrites).toBe(2)
      await journal.finish("failed", new Error("earliest fatal"))

      const record = await invocations.getByRunId("retried-earliest-fatal")
      expect(record?.observations).toHaveLength(256)
      expect(record?.observations.filter(observation => outcomeObservationNames.has(observation.name))).toMatchObject([
        { attributes: { "error.message": "earliest fatal" }, name: "agent.stream.error" },
        { attributes: { "error.message": "later fatal" }, name: "agent.stream.error" },
        { name: "agent.invocation.finish" },
      ])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("requeues an in-flight earliest fatal observation after its write times out", async () => {
    vi.useFakeTimers()
    try {
      let fatalWrites = 0
      let reportFatalStarted!: () => void
      let reportTerminalPersisted!: () => void
      let settleLateFatal!: () => Promise<void>
      const fatalStarted = new Promise<void>((resolve) => { reportFatalStarted = resolve })
      const terminalPersisted = new Promise<void>((resolve) => { reportTerminalPersisted = resolve })
      const memory = createMemoryAgentInvocationStore()
      const invocations = defineAgentInvocations({
        store: {
          ...memory,
          async update(id, input, claimId) {
            if (input.observation?.attributes?.["error.message"] === "earliest fatal" && fatalWrites++ === 0) {
              reportFatalStarted()
              return new Promise((resolve) => {
                settleLateFatal = async () => { resolve(await memory.update(id, input, claimId)) }
              })
            }
            const updated = await memory.update(id, input, claimId)
            if (input.observation?.name === "agent.invocation.finish") reportTerminalPersisted()
            return updated
          },
        },
      })
      const journal = await bindAgentInvocations(invocations, runtime("timed-out-earliest-fatal"))
      if (!journal) throw new Error("Expected the invocation journal to be configured.")
      await journal.running()
      await journal.context.traceLog?.append({
        attributes: { "error.message": "earliest fatal" },
        name: "agent.stream.error",
        type: "error",
      })
      await fatalStarted
      for (let index = 0; index < 255; index++) {
        await journal.context.traceLog?.append({ name: `ordinary-${index}`, type: "run" })
      }
      await journal.context.traceLog?.append({
        attributes: { "error.message": "later fatal" },
        name: "agent.stream.error",
        type: "error",
      })
      await journal.context.traceLog?.append({ name: "agent.invocation.finish", type: "run" })

      await vi.advanceTimersByTimeAsync(1_000)
      await terminalPersisted
      await settleLateFatal()
      await journal.finish("failed", new Error("earliest fatal"))

      const record = await invocations.getByRunId("timed-out-earliest-fatal")
      expect(record?.observations).toHaveLength(258)
      expect(record?.observations.filter(observation => outcomeObservationNames.has(observation.name))).toMatchObject([
        { attributes: { "error.message": "earliest fatal" }, name: "agent.stream.error" },
        { attributes: { "error.message": "later fatal" }, name: "agent.stream.error" },
        { name: "agent.invocation.finish" },
      ])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("terminalizes failed startup records created after the store timeout", async () => {
    const memory = createMemoryAgentInvocationStore()
    let releaseCreate!: () => void
    const createGate = new Promise<void>((resolve) => { releaseCreate = resolve })
    const invocations = defineAgentInvocations({
      enforcement: "strict",
      store: {
        ...memory,
        async create(input) {
          await createGate
          return memory.create(input)
        },
      },
    })
    const run = vi.fn(() => "done")
    const invocation = runAgentWithContext(defineAgent({ driver: { run }, invocations, runtime: false }), runtime("late-create"), {})

    await expect(invocation).rejects.toMatchObject({ code: "AGENT_R0973" })
    expect(run).not.toHaveBeenCalled()
    releaseCreate()
    await vi.waitFor(async () => {
      await expect(invocations.getByRunId("late-create")).resolves.toMatchObject({ status: "failed" })
    }, { timeout: 2_500 })
  }, 5_000)

  it("records safe lifecycle observations while keeping list rows bounded", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    let runtimeTraceId: string | undefined
    const agent = defineAgent({
      driver: { run: (context) => {
        runtimeTraceId = context.trace?.id
        return "done"
      } },
      invocations,
      runtime: false,
    })

    await expect(runAgentWithContext(agent, runtime("run-1", {
      "github.pull_request.number": 42,
      "github.repository": "vite-hub/vitehub",
      "secret key": "omitted",
    }), {})).resolves.toBe("done")

    const record = await invocations.getByRunId("run-1")
    expect(record).toMatchObject({
      annotations: {
        "github.pull_request.number": 42,
        "github.repository": "vite-hub/vitehub",
      },
      id: expect.stringMatching(/^sha256_[\da-f]{64}$/),
      status: "completed",
      traceId: expect.stringMatching(/^sha256_[\da-f]{64}$/),
    })
    expect(record?.annotations).not.toHaveProperty("secret key")
    expect(record?.observations.map(event => event.name)).toEqual([
      "vitehub.agent.configured",
      "agent.invocation.start",
      "agent.invocation.finish",
    ])
    expect(record?.observations.every(event => event.attributes?.prompt === undefined)).toBe(true)
    expect(record?.observations.every(event => event.trace?.id === record.traceId)).toBe(true)
    expect(runtimeTraceId).toBe("run-1")

    const listed = await invocations.list()
    expect(listed.invocations).toHaveLength(1)
    expect(listed.invocations[0]).not.toHaveProperty("observations")
    await expect(invocations.list({ search: "VITE-HUB/VITEHUB" })).resolves.toMatchObject({
      invocations: [expect.objectContaining({ status: "completed" })],
    })
    await expect(invocations.list({ search: "observation-only content" })).resolves.toEqual({ invocations: [] })
    await expect(invocations.list({ cursor: "invalid" })).rejects.toThrow("cursor is invalid")
  })

  it.each(["content", "metadata"] as const)("redacts terminal result credentials under the %s capture policy", async (content) => {
    const answer = 'PASSWORD="sensitive words";status=ok'
    const invocations = defineAgentInvocations({ content, store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      driver: { async run(context) {
        await context.traceLog?.append({
          attributes: { "message.content": answer, "message.id": "answer", "message.role": "assistant" },
          name: "agent.message.delta",
          type: "run",
        })
        return answer
      } },
      invocations,
      runtime: false,
    })
    await expect(runAgentWithContext(agent, runtime("terminal-credential"), {})).resolves.toBe(answer)
    const observations = (await invocations.getByRunId("terminal-credential"))?.observations ?? []
    const finish = observations.find(entry => entry.name === "agent.invocation.finish")
    expect(finish).toBeDefined()
    expect(finish?.attributes?.["result.text"]).toBe(content === "content" ? 'PASSWORD="[REDACTED]";status=ok' : undefined)
    expect(JSON.stringify(observations)).not.toContain("sensitive words")
  })

  it("bounds admitted message streams without losing credential boundary state", async () => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxCount: 8 },
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      driver: { async run(context) {
        const delta = (id: string, text: string) => context.traceLog?.append({
          name: "agent.message.delta",
          type: "run",
          attributes: { "message.id": id, "message.content": text },
        })
        await delta("answer", "Authorization: Bear")
        for (let index = 0; index < 100; index++) await delta(`stream-${index}`, "short")
        await context.traceLog?.append({ name: "checkpoint", type: "run" })
        await delta("stream-99", "er dropped-secret")
        await delta("answer", "er retained-secret;status=ok")
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("bounded-streams"), {})
    const observations = (await invocations.getByRunId("bounded-streams"))?.observations || []
    const serialized = JSON.stringify(observations)
    expect(serialized).not.toContain("retained-secret")
    expect(serialized).not.toContain("dropped-secret")
    expect(observations.some(entry => entry.attributes?.["content.truncated"])).toBe(true)
  })

  it("preserves the configured trace content policy and coalesces message deltas", async () => {
    const run = async (
      runId: string,
      content: "content" | "metadata",
      traceLog = createTraceEventLog(),
    ) => {
      const invocations = defineAgentInvocations({ content, store: createMemoryAgentInvocationStore() })
      const agent = defineAgent({
        driver: { async run(context) {
          for (let index = 0; index < 300; index++) {
            await context.traceLog?.append({
              attributes: {
                "message.content": String(index % 10).repeat(2_000),
                "message.id": "answer",
                "message.role": "assistant",
              },
              name: "agent.message.delta",
              type: "run",
            })
          }
          await context.traceLog?.append({ name: "after-message", type: "run" })
          return "done"
        } },
        invocations,
        runtime: false,
      })

      await runAgentWithContext(agent, { ...runtime(runId), traceLog }, {})
      return (await invocations.getByRunId(runId))?.observations || []
    }

    const metadata = await run("metadata-content", "metadata", createTraceEventLog({ content: "content" }))
    const metadataDeltas = metadata.filter(entry => entry.name === "agent.message.delta")
    expect(metadata.map(entry => entry.name)).toEqual([
      "vitehub.agent.configured",
      "agent.invocation.start",
      ...Array.from({ length: 10 }, () => "agent.message.delta"),
      "after-message",
      "agent.invocation.finish",
    ])
    expect(metadataDeltas.every(entry => entry.attributes?.["message.content"] === undefined)).toBe(true)
    expect(metadataDeltas.every(entry => String(entry.attributes?.["content.omitted"]).includes("message.content"))).toBe(true)

    const full = await run("full-content", "content")
    const fullDeltas = full.filter(entry => entry.name === "agent.message.delta")
    expect(fullDeltas.map(entry => entry.attributes?.["message.content"]).join(""))
      .toBe(Array.from({ length: 300 }, (_, index) => String(index % 10).repeat(2_000)).join(""))
    expect(fullDeltas).toHaveLength(10)
    expect(fullDeltas.every(entry => String(entry.attributes?.["message.content"]).length <= 64 * 1024)).toBe(true)
    expect(fullDeltas.every(entry => !entry.attributes?.["content.omitted"])).toBe(true)
  })

  it.each([true, false])("keeps primary deltas when adjacent title deltas share their message identity (title first: %s)", async (titleFirst) => {
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      driver: { async run(context) {
        for (const title of [titleFirst, !titleFirst]) {
          await context.traceLog?.append({
            attributes: {
              "message.content": title ? "Private title" : "Primary response",
              "message.id": "answer",
              "message.phase": "final",
              "message.role": "assistant",
              ...(title ? { "vitehub.auxiliary.kind": "title" } : {}),
            },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })

    await runAgentWithContext(agent, runtime("title-delta-isolation"), {})
    const record = await invocations.getByRunId("title-delta-isolation")
    const deltas = record?.observations.filter(entry => entry.name === "agent.message.delta")
    expect(deltas).toHaveLength(1)
    expect(deltas?.[0]?.attributes?.["message.content"]).toBe("Primary response")
    expect(JSON.stringify(record?.observations)).not.toContain("Private title")
  })

  it.each(["content", "metadata"] as const)("retains title usage and diagnostics with %s capture", async (content) => {
    const invocations = defineAgentInvocations({
      content,
      metadataContent: ["message.content"],
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      driver: { async run(context) {
        for (const event of [
          { name: "agent.message.delta", attributes: { "message.content": "Private title" } },
          { name: "vitehub.agent.configured", attributes: { "vitehub.agent.configuration": "Private configuration" } },
          { name: "agent.usage", attributes: { "usage.total_tokens": 12, "message.content": "Private usage content" } },
          { name: "agent.provider.error", attributes: { "error.type": "ProviderTimeout", "message.content": "Private diagnostic content" } },
        ]) {
          await context.traceLog?.append({
            ...event,
            attributes: { ...event.attributes, "vitehub.auxiliary.kind": "title" },
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("title-diagnostics"), {})
    const observations = (await invocations.getByRunId("title-diagnostics"))?.observations ?? []
    const titleEvents = observations.filter(entry => entry.attributes?.["vitehub.auxiliary.kind"] === "title")
    expect(titleEvents.map(entry => entry.name)).toEqual(["agent.usage", "agent.provider.error"])
    expect(titleEvents[0]?.attributes?.["usage.total_tokens"]).toBe(12)
    expect(titleEvents[1]?.attributes?.["error.type"]).toBe("ProviderTimeout")
    expect(JSON.stringify(observations)).not.toContain("Private")
  })

  it("preserves privacy filtering when coalesced message content crosses the former chunk boundary", async () => {
    const first = `${"x".repeat(8)}Authorization: Bear`
    const secret = `sensitive-${"x".repeat(700)}`
    const deltas = [first, `er ${secret.slice(0, 300)}`, secret.slice(300, 600), secret.slice(600), " complete"]
    const run = async (runId: string, content: "content" | "metadata") => {
      const invocations = defineAgentInvocations({
        content,
        observations: { maxStringLength: 10 },
        store: createMemoryAgentInvocationStore(),
      })
      const agent = defineAgent({
        driver: { async run(context) {
          for (const value of deltas) {
            await context.traceLog?.append({
              attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
              name: "agent.message.delta",
              type: "run",
            })
            if (value === first) {
              await context.traceLog?.append({
                attributes: { "usage.total_tokens": 12 },
                name: "agent.usage",
                type: "run",
              })
              await context.traceLog?.append({
                attributes: {
                  "message.content": "Private title",
                  "message.id": "answer",
                  "message.role": "assistant",
                  "vitehub.auxiliary.kind": "title",
                },
                name: "agent.message.delta",
                type: "run",
              })
            }
          }
          return "done"
        } },
        invocations,
        runtime: false,
      })
      await runAgentWithContext(agent, { ...runtime(runId), traceLog: createTraceEventLog({ content: "content" }) }, {})
      return (await invocations.getByRunId(runId))?.observations || []
    }

    const metadata = await run("private-coalesced-message", "metadata")
    expect(JSON.stringify(metadata)).not.toContain(secret)
    expect(metadata.find(entry => entry.name === "agent.message.delta")?.attributes?.["content.omitted"]).toBeDefined()

    const content = await run("exported-coalesced-message", "content")
    expect(content.filter(entry => entry.name === "agent.message.delta").length).toBeGreaterThan(1)
    expect(content.filter(entry => entry.name === "agent.message.delta").map(entry => entry.attributes?.["message.content"]).join(""))
      .toContain("Authorization: Bearer [REDACTED]")
    expect(JSON.stringify(content)).not.toContain(secret)
    expect(JSON.stringify(content)).not.toContain("Private title")
    expect(JSON.stringify(traceEventsToOpenTelemetrySpans(content, { content: "metadata" }))).not.toContain(secret)
  })

  it.each([true, false])("preserves chunk content and identity with content-first attributes %s", async (contentFirst) => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const expected = "message text ".repeat(40)
    const identity = {
      "agent.run.id": "budget-order",
      "message.id": "answer",
      "message.phase": "final",
      "message.role": "assistant",
    }
    const agent = defineAgent({
      driver: { async run(context) {
        await context.traceLog?.append({
          attributes: contentFirst
            ? { "message.content": expected, ...identity }
            : { ...identity, "message.content": expected },
          name: "agent.message.delta",
          type: "run",
        })
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("budget-order"), {})
    const observations = (await invocations.getByRunId("budget-order"))?.observations ?? []
    const deltas = observations.filter(entry => entry.name === "agent.message.delta")
    expect(deltas.length).toBeGreaterThan(1)
    expect(deltas.map(entry => entry.attributes?.["message.content"]).join("")).toBe(expected)
    for (const delta of deltas) {
      expect(delta.attributes).toMatchObject(identity)
      expect(delta.attributes?.["vitehub.observation.truncated"]).toBeUndefined()
      expect(String(delta.attributes?.["message.content"]).length).toBeLessThanOrEqual(128)
    }
  })

  it.each([
    ...Array.from({ length: "postgres://alice:hunter2".length }, (_, split) => ({
      head: "postgres://alice:hunter2".slice(0, split + 1),
      tail: "postgres://alice:hunter2@db.example/app".slice(split + 1),
      expected: "postgres://[REDACTED]@db.example/app",
    })),
    { head: "postgres://alice:" + "x".repeat(2048), tail: "more-secret@db.example/app", expected: "postgres://[REDACTED]@db.example/app" },
    { head: "postgres://alice:hun", tail: "'ter2@db.example/app", expected: "postgres://[REDACTED]@db.example/app" },
    { head: "postgres://alice:", tail: "hunter2@db.example/app", expected: "postgres://[REDACTED]@db.example/app" },
    { head: "postgres:", tail: "//alice:hunter2@db.example/app", expected: "postgres://[REDACTED]@db.example/app" },
    { head: "postgres:/", tail: "/alice:hunter2@db.example/app", expected: "postgres://[REDACTED]@db.example/app" },
    { head: '{"password":', tail: ' "sensitive-value","status":"ok"}', expected: '{"password":[REDACTED],"status":"ok"}' },
    { head: "password ", tail: '= "correct horse";status=ok', expected: 'password = "[REDACTED]";status=ok' },
  ])("redacts structured credentials after a bounded $head chunk", async ({ head, tail, expected }) => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const prefix = ".".repeat(512)
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [prefix + head, tail]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("structured-credential"), {})
    const observations = (await invocations.getByRunId("structured-credential"))?.observations ?? []
    expect(observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")).toBe(prefix + expected)
  })

  it.each(["Authorization:", "Authorization: ", "Proxy-Authorization: "])("retains a bounded %s header before its scheme", async (header) => {
    const invocations = defineAgentInvocations({ content: "content", observations: { maxStringLength: 128 }, store: createMemoryAgentInvocationStore() })
    const prefix = ".".repeat(512)
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [prefix + header, " basic c2VjcmV0;status=ok"]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("split-authorization-header"), {})
    const observations = (await invocations.getByRunId("split-authorization-header"))?.observations ?? []
    expect(observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")).toBe(`${prefix}${header} basic [REDACTED];status=ok`)
  })

  it("redacts a camel-case credential split at a bounded journal flush", async () => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const prefix = ".".repeat(512)
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [`${prefix}apiT`, "oken=sensitive-value;status=ok"]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("split-camel-credential"), {})
    const observations = (await invocations.getByRunId("split-camel-credential"))?.observations ?? []
    const text = observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).toBe(`${prefix}apiToken=[REDACTED];status=ok`)
  })

  it.each(["characters", "events"].flatMap(boundary => [
    { boundary, first: "sshPassp", rest: "hrase" },
    { boundary, first: "apiAu", rest: "th" },
  ]))("redacts $first$rest split at a $boundary journal flush", async ({ boundary, first, rest }) => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const prefix = boundary === "characters" ? ".".repeat(512) : ""
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [`${prefix}${first}`, `${rest}=sensitive-value;status=ok`]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
          if (boundary === "events") await context.traceLog?.append({ name: "agent.tool.start", type: "run", attributes: { "tool.name": "inspect" } })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("split-passphrase-credential"), {})
    const observations = (await invocations.getByRunId("split-passphrase-credential"))?.observations ?? []
    const text = observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).toBe(`${prefix}${first}${rest}=[REDACTED];status=ok`)
  })

  it("does not detach a closed marker-like credential from its assignment", async () => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const prefix = ".".repeat(512)
    const agent = defineAgent({
      driver: { async run(context) {
        await context.traceLog?.append({
          attributes: { "message.content": `${prefix}PASSWORD="secret"`, "message.id": "answer" },
          name: "agent.message.delta",
          type: "run",
        })
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("closed-credential"), {})
    const observations = (await invocations.getByRunId("closed-credential"))!.observations
    const text = observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).toBe(`${prefix}PASSWORD="[REDACTED]"`)
  })

  it.each([0, 1, 2])("preserves evidence after a single-quoted backslash at split %s", async (split) => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const ending = "\\';status=ok"
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [`SECRET='${"private".repeat(100)}${ending.slice(0, split)}`, ending.slice(split)]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("single-quoted-backslash"), {})
    const observations = (await invocations.getByRunId("single-quoted-backslash"))!.observations
    const text = observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).toBe("SECRET='[REDACTED]';status=ok")
  })

  it.each([false, true])("redacts adjacent shell segments across bounded chunks (quoted start: %s)", async (quotedStart) => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      driver: { async run(context) {
        const start = quotedStart ? '"' : ""
        const chunks = [`PASSWORD=${start}${"private".repeat(100)}`, '"', "secret words", '"', "tail", ";status=ok"]
        if (quotedStart) chunks.splice(1, 0, '"')
        for (const value of chunks) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("shell-segments"), {})
    const observations = (await invocations.getByRunId("shell-segments"))!.observations
    const text = observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).toBe(quotedStart ? 'PASSWORD="[REDACTED]";status=ok' : "PASSWORD=[REDACTED];status=ok")
  })

  it.each(["PASSWORD=", "Bearer ", "Authorization: basic "].flatMap(prefix => ['"', "'"].map(quote => [prefix, quote])))
  ("redacts quoted credentials across bounded chunks with %s%s", async (credentialPrefix, quote) => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [`${credentialPrefix}${quote}${"secret word ".repeat(50)}`, "more private words", `${quote};status=ok`]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("quoted-password"), {})
    const observations = (await invocations.getByRunId("quoted-password"))?.observations ?? []
    const text = observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).toBe(`${credentialPrefix}${quote}[REDACTED]${quote};status=ok`)
  })

  it.each(["PASSWORD=", "Bearer ", "Authorization: basic "].flatMap(prefix => ['"', "'"].map(quote => [prefix, quote])))
  ("redacts a quoted credential when its opening %s%s arrives after a flush", async (credentialPrefix, quote) => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const prefix = ".".repeat(512)
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [`${prefix}${credentialPrefix}`, quote, "secret", quote, ";status=ok"]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("split-quoted-password"), {})
    const observations = (await invocations.getByRunId("split-quoted-password"))?.observations ?? []
    const text = observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).toBe(`${prefix}${credentialPrefix}[REDACTED];status=ok`)
  })

  it("redacts multiline YAML plain credentials across journal flushes", async () => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [`password: ${"secret ".repeat(100)}`, "\n", "  battery staple", "\n", "status: ok"]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("yaml-plain-continuation"), {})
    const observations = (await invocations.getByRunId("yaml-plain-continuation"))!.observations
    const text = observations.filter(entry => entry.name === "agent.message.delta").map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).toBe("password: [REDACTED]\nstatus: ok")
    expect(JSON.stringify(observations)).not.toContain("battery staple")
  })

  it.each(["Bearer", "Basic", "Authorization: basic", "Authorization: BASIC"])("redacts %s credentials after a bounded scheme-only chunk", async (scheme) => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 10 },
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [`${".".repeat(512)}${scheme}`, " ", " sensitive-value", " continued"]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime(`scheme-boundary-${scheme}`), {})
    const observations = (await invocations.getByRunId(`scheme-boundary-${scheme}`))?.observations ?? []
    const text = observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).not.toContain("sensitive-value")
    expect(text).toContain(" continued")
  })

  it.each(["Bearer ", "Basic ", "API_TOKEN=", "password=", "apiToken="])("marks redaction after a bounded separator-only prefix %s", async (prefix) => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [`${".".repeat(512)}${prefix}`, "sensitive", "-value", " continued"]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("separator-boundary"), {})
    const observations = (await invocations.getByRunId("separator-boundary"))?.observations ?? []
    const text = observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).toBe(`${".".repeat(512)}${prefix}[REDACTED] continued`)
    expect(JSON.stringify(observations)).not.toContain("sensitive")
  })

  it.each([
    ["Bear", "er sensitive-value", "Bearer [REDACTED]"],
    ["Bas", "ic sensitive-value", "Basic [REDACTED]"],
    ["pass", "word", "password"],
    ["sec", "tion", "section"],
  ])("retains an unconfirmed bounded marker %s until its continuation arrives", async (prefix, continuation, expected) => {
    const invocations = defineAgentInvocations({
      content: "content",
      observations: { maxStringLength: 128 },
      store: createMemoryAgentInvocationStore(),
    })
    const agent = defineAgent({
      driver: { async run(context) {
        for (const value of [`${".".repeat(512)}${prefix}`, continuation, " complete"]) {
          await context.traceLog?.append({
            attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
          await context.traceLog?.append({ name: "checkpoint", type: "run" })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })
    await runAgentWithContext(agent, runtime("bounded-marker"), {})
    const observations = (await invocations.getByRunId("bounded-marker"))?.observations ?? []
    const text = observations.filter(entry => entry.name === "agent.message.delta")
      .map(entry => entry.attributes?.["message.content"]).join("")
    expect(text).toBe(`${".".repeat(512)}${expected} complete`)
    expect(JSON.stringify(observations)).not.toContain("sensitive-value")
  })

  it.each(["Bearer", "Basic"])("preserves structured suffixes after %s credentials across flush boundaries", async (scheme) => {
    for (const padding of ["", ".".repeat(512)]) {
      const invocations = defineAgentInvocations({
        content: "content",
        observations: { maxStringLength: 128 },
        store: createMemoryAgentInvocationStore(),
      })
      const agent = defineAgent({
        driver: { async run(context) {
          for (const value of [padding + '{"authorization":"' + scheme + " sensitive", '-value","status":"ok"}']) {
            await context.traceLog?.append({
              attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
              name: "agent.message.delta",
              type: "run",
            })
            await context.traceLog?.append({ name: "checkpoint", type: "run" })
          }
          return "done"
        } },
        invocations,
        runtime: false,
      })
      await runAgentWithContext(agent, runtime("structured-credential"), {})
      const observations = (await invocations.getByRunId("structured-credential"))?.observations ?? []
      const text = observations.filter(entry => entry.name === "agent.message.delta")
        .map(entry => entry.attributes?.["message.content"]).join("")
      expect(text).toBe(padding + '{"authorization":"' + scheme + ' [REDACTED]","status":"ok"}')
      expect(JSON.stringify(observations)).not.toContain("sensitive")
    }
  })

  it.each(["Bearer ", "Basic ", "API_TOKEN="])("preserves ampersand suffixes after %s credentials across flush boundaries", async (marker) => {
    for (const padding of ["", ".".repeat(512)]) {
      const invocations = defineAgentInvocations({
        content: "content",
        observations: { maxStringLength: 128 },
        store: createMemoryAgentInvocationStore(),
      })
      const agent = defineAgent({
        driver: { async run(context) {
          for (const value of [padding + marker + "sensitive", "-value&status=ok"]) {
            await context.traceLog?.append({
              attributes: { "message.content": value, "message.id": "answer", "message.role": "assistant" },
              name: "agent.message.delta",
              type: "run",
            })
            await context.traceLog?.append({ name: "checkpoint", type: "run" })
          }
          return "done"
        } },
        invocations,
        runtime: false,
      })
      await runAgentWithContext(agent, runtime("ampersand-credential"), {})
      const observations = (await invocations.getByRunId("ampersand-credential"))?.observations ?? []
      const text = observations.filter(entry => entry.name === "agent.message.delta")
        .map(entry => entry.attributes?.["message.content"]).join("")
      expect(text).toBe(padding + marker + "[REDACTED]&status=ok")
      expect(JSON.stringify(observations)).not.toContain("sensitive")
    }
  })

  it.each(["failed", "cancelled"] as const)("retains buffered response evidence when an invocation is %s", async (status) => {
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const abort = new AbortController()
    const failure = new Error("stopped")
    const runId = `buffered-${status}`
    const agent = defineAgent({
      driver: { async run(context) {
        await context.traceLog?.append({
          attributes: { "message.content": "Basic", "message.id": "answer", "message.role": "assistant" },
          name: "agent.message.delta",
          type: "run",
        })
        if (status === "cancelled") abort.abort(failure)
        throw failure
      } },
      invocations,
      runtime: false,
    })

    await expect(runAgentWithContext(agent, runtime(runId), { abortSignal: abort.signal })).rejects.toThrow("stopped")

    const record = await invocations.getByRunId(runId)
    expect(record?.status).toBe(status)
    const observations = record?.observations ?? []
    const deltas = observations.filter(entry => entry.name === "agent.message.delta")
    expect(deltas).toHaveLength(1)
    expect(deltas[0]?.attributes?.["message.content"]).toBe("Basic")
    const terminal = observations.find(entry => entry.name === (status === "failed" ? "agent.invocation.error" : "agent.invocation.cancelled"))
    expect(terminal).toBeDefined()
    expect(deltas[0]!.sequence).toBeLessThan(terminal!.sequence)
  })

  it("preserves cancellation after journal finalization rejects", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const abort = new AbortController()
    const failure = new Error("stopped")
    const finishFailure = new Error("journal finish failed")
    const traceLog = createTraceEventLog()
    const originalBind = invocationModule.bindAgentInvocations
    const bind = vi.spyOn(invocationModule, "bindAgentInvocations").mockImplementation(async (...args) => {
      const journal = await originalBind(...args)
      if (!journal) return journal
      const originalFinish = journal.finish.bind(journal)
      journal.finish = vi.fn(originalFinish).mockRejectedValueOnce(finishFailure)
      return journal
    })
    try {
      const agent = defineAgent({
        driver: { run() {
          abort.abort(failure)
          throw failure
        } },
        invocations,
        runtime: false,
      })
      await expect(runAgentWithContext(agent, { ...runtime("cancelled-finish-error"), traceLog }, {
        abortSignal: abort.signal,
      })).rejects.toThrow()

      const terminals = traceLog.entries().filter(entry => [
        "agent.invocation.cancelled", "agent.invocation.error",
      ].includes(entry.name ?? ""))
      const firstCancellation = terminals.findIndex(entry => entry.name === "agent.invocation.cancelled")
      expect(firstCancellation).toBeGreaterThanOrEqual(0)
      expect(terminals.slice(firstCancellation + 1).some(entry => entry.name === "agent.invocation.error")).toBe(true)
      expect(terminals.at(-1)?.name).toBe("agent.invocation.cancelled")
      expect(deriveTraceRuns(traceLog.entries())).toMatchObject([{ status: "cancelled" }])
      expect(await invocations.getByRunId("cancelled-finish-error")).toMatchObject({ status: "cancelled" })
    }
    finally {
      bind.mockRestore()
    }
  })

  it("persists bounded message chunks while an invocation is still running", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    let runningObservations: string[] = []
    const agent = defineAgent({
      driver: { async run(context) {
        for (let index = 0; index < 32; index++) {
          await context.traceLog?.append({
            attributes: { "message.content": "STATUS", "message.id": "answer", "message.role": "assistant" },
            name: "agent.message.delta",
            type: "run",
          })
        }
        await Promise.resolve()
        runningObservations = (await invocations.getByRunId("live-deltas"))?.observations.map(entry => entry.name) ?? []
        return "done"
      } },
      invocations,
      runtime: false,
    })

    await runAgentWithContext(agent, runtime("live-deltas"), {})

    expect(runningObservations).toContain("agent.message.delta")
  })

  it("preserves message phases and approval inputs through invocation tracing", async () => {
    const invocations = defineAgentInvocations({ content: "content", store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      driver: { async *run() {
        yield { id: "reply", phase: "commentary" as const, text: "Checking.", type: "text-delta" as const }
        yield { id: "reply", phase: "final" as const, text: "Done.", type: "text-delta" as const }
        yield { id: "approval", input: { command: "pnpm test" }, name: "Run command", type: "approval-request" as const }
      } },
      invocations,
      runtime: false,
    })

    const stream = await streamAgentInline(agent, {
      ...runtime("phased-trace"),
      traceLog: createTraceEventLog({ content: "content" }),
    }, {})
    // SAFETY: this driver is an async generator, so streamAgent returns its async iterable.
    for await (const _event of stream as AsyncIterable<unknown>) {}

    const observations = (await invocations.getByRunId("phased-trace"))?.observations ?? []
    expect(observations.filter(event => event.name === "agent.message.delta").map(event => event.attributes?.["message.phase"]))
      .toEqual(["commentary", "final"])
    expect(observations.find(event => event.name === "agent.approval.request")?.attributes)
      .toMatchObject({ "approval.input": { command: "pnpm test" } })
  })

  it("normalizes non-finite observation numbers across stores", async () => {
    const memory = createMemoryAgentInvocationStore()
    const persistedObservations: unknown[] = []
    const store: AgentInvocationStore = {
      ...memory,
      update(id, input, claimId) {
        if (input.observation) persistedObservations.push(input.observation)
        return memory.update(id, input, claimId)
      },
    }
    const invocations = defineAgentInvocations({ store })
    const agent = defineAgent({
      driver: { async run(context) {
        await context.traceLog?.append({
          attributes: { finite: 1, nan: Number.NaN, negative: Number.NEGATIVE_INFINITY, positive: Number.POSITIVE_INFINITY },
          name: "numbers",
          type: "run",
        })
        return "done"
      } },
      invocations,
      runtime: false,
    })

    await runAgentWithContext(agent, runtime("observation-numbers"), {})
    const observation = (await invocations.getByRunId("observation-numbers"))?.observations
      .find(event => event.name === "numbers")
    expect(observation?.attributes).toMatchObject({ finite: 1, nan: null, negative: null, positive: null })
    expect(persistedObservations).toContainEqual(expect.objectContaining({
      attributes: expect.objectContaining({ nan: null, negative: null, positive: null }),
    }))
  })

  it("normalizes invalid custom trace sequences before journal storage", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const entries: Array<Record<string, unknown>> = []
    const traceLog = {
      append: vi.fn(async (event: Record<string, unknown>) => {
        const customSequences = [Number.MAX_SAFE_INTEGER, 1, Number.NaN]
        const entry = { ...event, sequence: customSequences[entries.length] }
        entries.push(entry)
        return entry
      }),
      entries: () => entries,
    }
    const agent = defineAgent({
      driver: { async run(context) {
        await context.traceLog?.append({ name: "custom", type: "run" })
        return "done"
      } },
      invocations,
      runtime: false,
    })

    // SAFETY: This test fixture intentionally constructs the exact asserted runtime contract.
    await runAgentWithContext(agent, { ...runtime("custom-sequence"), traceLog } as never, {})
    const observations = (await invocations.getByRunId("custom-sequence"))?.observations || []
    expect(observations.map(observation => observation.sequence)).toEqual([1, 2, 3, 4])
    expect(observations.every(observation => Number.isSafeInteger(observation.sequence))).toBe(true)
  })

  it("stops observation writes at the durable cap and retries terminal writes", async () => {
    const memory = createMemoryAgentInvocationStore()
    let terminalFailures = 1
    let updates = 0
    const store: AgentInvocationStore = {
      ...memory,
      update(id, input, claimId) {
        updates++
        if (input.status === "completed" && terminalFailures-- > 0) return
        return memory.update(id, input, claimId)
      },
    }
    const invocations = defineAgentInvocations({ store })
    const agent = defineAgent({
      driver: { async run(context) {
        await context.traceLog?.append({
          name: "invalid-timestamp",
          timestamp: "x".repeat(10_000),
          type: "run",
        })
        for (let index = 0; index < 300; index++) {
          await context.traceLog?.append({ name: `event-${index}`, type: "run" })
        }
        return "done"
      } },
      invocations,
      runtime: false,
    })

    await runAgentWithContext(agent, runtime("bounded-observations"), {})

    await vi.waitFor(async () => {
      expect(await invocations.getByRunId("bounded-observations")).toMatchObject({ status: "completed" })
    }, { timeout: 2_000 })
    const record = await invocations.getByRunId("bounded-observations")
    expect(record).toMatchObject({ status: "completed" })
    expect(record?.observations).toHaveLength(304)
    expect(record?.observations.at(-1)).toMatchObject({ name: "agent.invocation.finish" })
    expect(record?.observations[1]?.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(record?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(updates).toBeLessThanOrEqual(308)
  })

  it("retains fatal stream evidence and the lifecycle terminal beyond the durable cap", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      driver: { async run(context) {
        for (let index = 0; index < 300; index++) {
          await context.traceLog?.append({ name: `event-${index}`, type: "run" })
        }
        await context.traceLog?.append({
          attributes: { "error.message": "provider stream failed" },
          name: "agent.stream.error",
          type: "error",
        })
        return "done"
      } },
      invocations,
      runtime: false,
    })

    await runAgentWithContext(agent, runtime("bounded-fatal-observations"), {})

    const observations = (await invocations.getByRunId("bounded-fatal-observations"))?.observations || []
    expect(observations).toHaveLength(304)
    expect(observations.slice(-2)).toMatchObject([
      {
        attributes: {
          "error.message": "provider stream failed",
        },
        name: "agent.stream.error",
      },
      {
        name: "agent.invocation.finish",
      },
    ])
  })

  it("records cancellation while an invocation waits for driver capacity", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      driver: {
        capacity: { concurrency: 1, queue: { maxPending: 1 } },
        async run() {
          await gate
          return "done"
        },
      },
      invocations,
      runtime: false,
    })
    const first = runAgentWithContext(agent, runtime("run-1"), {})
    await vi.waitFor(async () => expect((await invocations.getByRunId("run-1"))?.status).toBe("running"))
    const abort = new AbortController()
    const second = runAgentWithContext(agent, runtime("run-2"), { abortSignal: abort.signal })
    await vi.waitFor(async () => expect((await invocations.getByRunId("run-2"))?.status).toBe("pending"))

    abort.abort(new DOMException("stop", "AbortError"))
    await expect(second).rejects.toMatchObject({ name: "AbortError" })
    expect(await invocations.getByRunId("run-2")).toMatchObject({ status: "cancelled" })
    release()
    await expect(first).resolves.toBe("done")
  })

  it("records preparation failures before capacity admission", async () => {
    const failure = new Error("prepare failed")
    const capability = defineCapability({
      id: "broken",
      prepare() { throw failure },
    })
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      capabilities: [capability],
      driver: { capacity: { concurrency: 1 }, run: () => "unreachable" },
      invocations,
      runtime: false,
    })

    await expect(runAgentInline(agent, runtime("run-1"), {})).rejects.toThrow("prepare failed")
    expect(await invocations.getByRunId("run-1")).toMatchObject({ status: "failed" })
  })

  it("fails startup when journal storage cannot verify cancellation", async () => {
    const failure = new Error("journal unavailable")
    const store: AgentInvocationStore = {
      claim: () => true,
      create: () => { throw failure },
      get: () => { throw failure },
      getSummary: () => { throw failure },
      getClaimToken: () => { throw failure },
      list: () => { throw failure },
      release: () => { throw failure },
      update: () => { throw failure },
    }
    const agent = defineAgent({
      driver: { run: () => "done" },
      invocations: defineAgentInvocations({ enforcement: "strict", store }),
      runtime: false,
    })

    await expect(runAgentWithContext(agent, runtime("run-1"), {})).rejects.toMatchObject({ code: "AGENT_R0973" })
  })

  it("keeps trace persistence failures from changing an Invocation result", async () => {
    const backing = createMemoryAgentInvocationStore()
    const store: AgentInvocationStore = { ...backing, update(id, input, claimId) {
      if (input.observation) throw new Error("Trace persistence unavailable")
      return backing.update(id, input, claimId)
    } }
    const invocations = defineAgentInvocations({ store })
    const agent = defineAgent({ driver: { run: () => "done" }, invocations, runtime: false })
    await expect(runAgentWithContext(agent, runtime("trace-write-failure"), {})).resolves.toBe("done")
    expect(await invocations.getByRunId("trace-write-failure")).toMatchObject({ status: "completed" })
  })

  it("retries the journal running transition after storage recovers", async () => {
    const memory = createMemoryAgentInvocationStore()
    let runningFailures = 1
    const store: AgentInvocationStore = {
      ...memory,
      update(id, input, claimId) {
        if (input.status === "running" && runningFailures-- > 0) return
        return memory.update(id, input, claimId)
      },
    }
    const waitUntilTasks: Array<Promise<unknown>> = []
    const invocations = defineAgentInvocations({ store })
    const journal = await bindAgentInvocations(invocations, {
      ...runtime("recover-running"),
      waitUntil: promise => waitUntilTasks.push(promise),
    })
    expect(await journal?.running()).toBe(false)
    await Promise.all(waitUntilTasks)
    await expect(invocations.getByRunId("recover-running")).resolves.toMatchObject({
      startedAt: expect.any(String),
      status: "running",
    })
    expect(await journal?.running()).toBe(true)
    await journal?.finish("completed")
  })

  it.each([false, true])("does not dispatch a Driver when the running transition fails, capacity=%s", async capacity => {
    const memory = createMemoryAgentInvocationStore()
    let runningFailures = 1
    const recoveryTasks: Array<Promise<unknown>> = []
    const invocations = defineAgentInvocations({
      enforcement: "strict",
      store: {
        ...memory,
        update(id, input, claimId) {
          if (input.status === "running" && runningFailures-- > 0) return
          return memory.update(id, input, claimId)
        },
      },
    })
    const run = vi.fn(() => "done")
    const agent = defineAgent({ driver: { ...(capacity ? { capacity: { concurrency: 1 } } : {}), run }, invocations, runtime: false })

    await expect(runAgentWithContext(agent, {
      ...runtime("fast-running-recovery"),
      waitUntil: promise => recoveryTasks.push(promise),
    }, {})).rejects.toThrow("Could not persist the Invocation running state.")
    await Promise.all(recoveryTasks)
    const record = await invocations.getByRunId("fast-running-recovery")
    expect(record).toMatchObject({
      status: "failed",
    })
    expect(run).not.toHaveBeenCalled()
    expect(record && await memory.claim(record.id, "post-terminal", 30_000)).toBe(true)
  })

  it("dispatches the Driver when storeTimeoutMs covers a slow running write", async () => {
    const memory = createMemoryAgentInvocationStore()
    const store: AgentInvocationStore = {
      ...memory,
      async update(id, input, claimId) {
        // A D1 primary in another region needs several round trips for one update.
        if (input.status === "running") await new Promise(resolve => setTimeout(resolve, 1_200))
        return memory.update(id, input, claimId)
      },
    }
    const run = vi.fn(() => "done")
    const invocations = defineAgentInvocations({ store, storeTimeoutMs: 10_000 })

    await expect(runAgentWithContext(defineAgent({ driver: { run }, invocations, runtime: false }), runtime("slow-running-write"), {})).resolves.toBe("done")
    expect(run).toHaveBeenCalledOnce()
    await expect(invocations.getByRunId("slow-running-write")).resolves.toMatchObject({ status: "completed" })
  })

  it("opens the store once, outside storeTimeoutMs, and retries a failed open", async () => {
    const memory = createMemoryAgentInvocationStore()
    let attempts = 0
    const open = vi.fn(async () => {
      attempts++
      // A lazy journal loads its driver and creates tables on first use, which can take longer than one operation.
      await new Promise(resolve => setTimeout(resolve, 100))
      if (attempts === 1) throw new Error("first open failed")
    })
    const invocations = defineAgentInvocations({ store: { ...memory, open }, storeTimeoutMs: 20 })

    await expect(invocations.list()).rejects.toThrow("first open failed")
    await expect(Promise.all([invocations.list(), invocations.getByRunId("missing")])).resolves.toMatchObject([{ invocations: [] }, undefined])
    await expect(runAgentWithContext(defineAgent({ driver: { run: () => "done" }, invocations, runtime: false }), runtime("after-open"), {})).resolves.toBe("done")
    await expect(invocations.getByRunId("after-open")).resolves.toMatchObject({ status: "completed" })
    expect(open).toHaveBeenCalledTimes(2)
  })

  it("shares an unfinished open after its wait times out", async () => {
    vi.useFakeTimers()
    try {
      let resolveOpen!: () => void
      const pending = new Promise<void>(resolve => { resolveOpen = resolve })
      const open = vi.fn(() => pending)
      const invocations = defineAgentInvocations({ store: { ...createMemoryAgentInvocationStore(), open } })
      const stalled = expect(invocations.list()).rejects.toThrow("store open timed out after 10000 ms")
      await vi.advanceTimersByTimeAsync(10_000)
      await stalled
      const next = invocations.list()
      await vi.advanceTimersByTimeAsync(1)
      expect(open).toHaveBeenCalledOnce()
      resolveOpen()
      await expect(next).resolves.toMatchObject({ invocations: [] })
      expect(open).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each([0, 1.5, 60_001])("rejects storeTimeoutMs %s", (storeTimeoutMs) => {
    expect(() => defineAgentInvocations({ store: createMemoryAgentInvocationStore(), storeTimeoutMs }))
      .toThrow("storeTimeoutMs must be an integer between 1 and 60000")
  })

  it("normalizes limits while preserving opaque custom-store cursors", async () => {
    const list = vi.fn(() => ({ cursor: "next/token", invocations: [] }))
    const store: AgentInvocationStore = {
      claim: () => true,
      create: input => ({ created: true, record: { ...input, cursor: "created/token" } }),
      get: () => undefined,
      getSummary: () => undefined,
      getClaimToken: () => undefined,
      list,
      release: () => {},
      update: () => undefined,
    }
    const invocations = defineAgentInvocations({ store })

    await expect(invocations.list({ cursor: "opaque/token", limit: 1000, search: "  ViteHub  " })).resolves.toMatchObject({
      cursor: "next/token",
    })
    expect(list).toHaveBeenCalledWith({ cursor: "opaque/token", limit: 100, search: "ViteHub" })
    await expect(invocations.list({ search: "x".repeat(257) })).rejects.toThrow("at most 256 characters")
  })

  it("rejects stores with a missing summary method", () => {
    const store = { ...createMemoryAgentInvocationStore(), getSummary: undefined }

    expect(() => {
      // @ts-expect-error Custom stores must implement metadata reads.
      defineAgentInvocations({ store })
    }).toThrow("getSummary()")
  })

  it("copies memory summaries without cloning observation payloads", async () => {
    const store = createMemoryAgentInvocationStore()
    const timestamp = "2026-01-01T00:00:00.000Z"
    await store.create({
      annotations: { project: "original" },
      capabilityIds: ["search"],
      createdAt: timestamp,
      id: "summary-copy",
      observations: [{
        attributes: { "capability.id": "search" },
        name: "tool.result",
        payload: { value: "large observation payload".repeat(1000), visibility: "public" },
        sequence: 1,
        timestamp,
        type: "run",
      }],
      status: "completed",
      traceId: "summary-copy-trace",
      updatedAt: timestamp,
    })
    const clone = vi.spyOn(globalThis, "structuredClone")
    try {
      const summary = await store.getSummary("summary-copy")
      const page = await store.list()
      expect(clone).not.toHaveBeenCalled()
      expect(summary).not.toHaveProperty("observations")
      expect(page.invocations).toEqual([summary])
      expect(summary?.annotations).not.toBe(page.invocations[0]?.annotations)
      expect(summary?.capabilityIds).not.toBe(page.invocations[0]?.capabilityIds)
      summary!.annotations!.project = "changed"
      expect((await store.getSummary("summary-copy"))?.annotations).toEqual({ project: "original" })
      expect((await store.get("summary-copy"))?.observations[0]?.payload).toEqual({
        value: "large observation payload".repeat(1000),
        visibility: "public",
      })
    }
    finally {
      clone.mockRestore()
    }
  })

  it("reads invocation metadata through the store summary method", async () => {
    const memory = createMemoryAgentInvocationStore()
    memory.create({
      createdAt: "2026-01-01T00:00:00.000Z",
      id: "summary-store",
      observations: [{
        name: "private",
        sequence: 1,
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "run",
      }],
      status: "completed",
      traceId: "summary-store-trace",
      updatedAt: "2026-01-01T00:00:00.000Z",
    })
    const get = vi.spyOn(memory, "get")
    const getSummary = vi.spyOn(memory, "getSummary")
    const invocations = defineAgentInvocations({ store: memory })

    await expect(invocations.getSummary("summary-store")).resolves.toMatchObject({
      id: "summary-store",
      status: "completed",
    })
    await expect(invocations.getSummary("summary-store")).resolves.not.toHaveProperty("observations")
    expect(getSummary).toHaveBeenCalledWith("summary-store")
    expect(get).not.toHaveBeenCalled()
    await expect(invocations.getSummary("missing-invocation")).resolves.toBeUndefined()
  })

  it("keeps terminal records immutable when an invocation id is reused", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const completed = defineAgent({ driver: { run: () => "done" }, invocations, runtime: false })
    const failed = defineAgent({ driver: { run: () => { throw new Error("retry failed") } }, invocations, runtime: false })

    await runAgentWithContext(completed, runtime("delivery-1"), {})
    const original = await invocations.getByRunId("delivery-1")
    await expect(runAgentWithContext(failed, runtime("delivery-1"), {})).rejects.toThrow("retry failed")
    expect(await invocations.getByRunId("delivery-1")).toEqual(original)
  })

  it("keeps concurrent reuse from sharing one active journal", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({
      driver: {
        async run() {
          calls++
          if (calls === 1) await gate
          return "done"
        },
      },
      invocations,
      runtime: false,
    })

    const first = runAgentWithContext(agent, runtime("delivery-1"), {})
    await vi.waitFor(async () => expect((await invocations.getByRunId("delivery-1"))?.status).toBe("running"))
    await expect(runAgentWithContext(agent, runtime("delivery-1"), {})).rejects.toThrow("Could not persist the Invocation running state.")
    expect(calls).toBe(1)
    expect((await invocations.getByRunId("delivery-1"))?.status).toBe("running")
    release()
    await expect(first).resolves.toBe("done")
    expect((await invocations.getByRunId("delivery-1"))?.observations.map(event => event.name)).toEqual([
      "vitehub.agent.configured",
      "agent.invocation.start",
      "agent.invocation.finish",
    ])
  })

  it("uses the Agent Definition name when the host has no identity", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({ name: "support", driver: { run: () => "done" }, invocations, runtime: false })

    await runAgentWithContext(agent, runtime("run-1"), {})

    expect(await invocations.getByRunId("run-1", "support")).toMatchObject({ agentName: "support" })
  })

  it("uses the Agent Definition name instead of a different host identity", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({ name: "support", driver: { run: () => "done" }, invocations, runtime: false })

    await runAgentWithContext(agent, { ...runtime("aliased-run"), agentIdentity: { name: "host-alias" } }, {})

    await expect(invocations.getByRunId("aliased-run", "support")).resolves.toMatchObject({ agentName: "support" })
    await expect(invocations.getByRunId("aliased-run", "host-alias")).resolves.toBeUndefined()
  })

  it("isolates matching source run IDs by Agent Definition", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const support = defineAgent({ name: "support", driver: { run: () => "support" }, invocations, runtime: false })
    const review = defineAgent({ name: "review", driver: { run: () => "review" }, invocations, runtime: false })

    await Promise.all([
      runAgentWithContext(support, runtime("shared-run"), {}),
      runAgentWithContext(review, runtime("shared-run"), {}),
    ])

    await expect(invocations.getByRunId("shared-run", "support")).resolves.toMatchObject({ agentName: "support" })
    await expect(invocations.getByRunId("shared-run", "review")).resolves.toMatchObject({ agentName: "review" })
    await expect(invocations.list()).resolves.toMatchObject({ invocations: [{}, {}] })
  })

  it("resolves the public invocation ID from a run and Agent Definition", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({ name: "support", driver: { run: () => "done" }, invocations, runtime: false })

    await runAgentWithContext(agent, runtime("linked-run"), {})

    const id = await agentInvocationId("linked-run", "support")
    await expect(invocations.get(id)).resolves.toMatchObject({ agentName: "support" })
    await expect(agentInvocationId("linked-run", "review")).resolves.not.toBe(id)
  })

  it("encodes Agent Definition and run identities without delimiter collisions", async () => {
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const first = defineAgent({ name: "a\0b", driver: { run: () => "first" }, invocations, runtime: false })
    const second = defineAgent({ name: "a", driver: { run: () => "second" }, invocations, runtime: false })

    await Promise.all([
      runAgentWithContext(first, runtime("c"), {}),
      runAgentWithContext(second, runtime("b\0c"), {}),
    ])

    await expect(invocations.getByRunId("c", "a\0b")).resolves.toMatchObject({ agentName: "a\0b" })
    await expect(invocations.getByRunId("b\0c", "a")).resolves.toMatchObject({ agentName: "a" })
    await expect(invocations.list()).resolves.toMatchObject({ invocations: [{}, {}] })
  })

  it("bounds dynamic summary metadata without truncating invocation identity", async () => {
    const oversized = "x".repeat(700)
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({ driver: { run: () => { throw new Error(oversized) } }, invocations, runtime: false })
    const context = {
      ...runtime(oversized),
      run: { channelId: oversized, origin: oversized, runId: oversized, threadId: oversized },
    }

    await expect(runAgentWithContext(agent, context, {})).rejects.toThrow(oversized)
    const record = await invocations.getByRunId(oversized)
    expect(record?.id).toMatch(/^sha256_[\da-f]{64}$/)
    expect(record?.channelId).toHaveLength(512)
    expect(record?.origin).toHaveLength(512)
    expect(record?.threadId).toHaveLength(512)
    expect(record?.error?.message).toHaveLength(512)
    const errorObservation = record?.observations.find(observation => observation.type === "error")
    expect(errorObservation?.attributes?.["error.message"]).toHaveLength(512)
  })

  it("preserves bounded causes and AggregateError children in durable failures", async () => {
    const checkout = Object.assign(new Error("Checkout failed", {
      cause: Object.assign(new Error("Git authentication failed"), { code: "EAUTH" }),
    }), { status: 128 })
    const restore = new Error("Excluded state restoration failed")
    const failure = new AggregateError([checkout, restore], "Workspace Session setup and restoration failed")
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({ driver: { run: () => { throw failure } }, invocations, runtime: false })

    await expect(runAgentWithContext(agent, runtime("aggregate-failure"), {})).rejects.toBe(failure)

    expect((await invocations.getByRunId("aggregate-failure"))?.error).toEqual({
      errors: [{
        cause: {
          code: "EAUTH",
          message: "Git authentication failed",
          name: "Error",
        },
        message: "Checkout failed",
        name: "Error",
        status: 128,
      }, {
        message: "Excluded state restoration failed",
        name: "Error",
      }],
      message: "Workspace Session setup and restoration failed",
      name: "AggregateError",
    })
  })

  it("keeps digest-shaped and oversized source ids independently inspectable", async () => {
    const oversized = "x".repeat(700)
    const oversizedDigest = `sha256_${[...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(oversized)))]
      .map(byte => byte.toString(16).padStart(2, "0")).join("")}`
    const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    const agent = defineAgent({ driver: { run: ({ input }) => input.prompt }, invocations, runtime: false })

    await runAgentWithContext(agent, runtime(oversized), { prompt: "oversized" })
    await runAgentWithContext(agent, runtime(oversizedDigest), { prompt: "digest-shaped" })
    const listed = await invocations.list()
    expect(listed.invocations).toHaveLength(2)
    expect(new Set(listed.invocations.map(invocation => invocation.id)).size).toBe(2)
    await expect(Promise.all(listed.invocations.map(invocation => invocations.get(invocation.id))))
      .resolves.toEqual(expect.arrayContaining(listed.invocations.map(invocation => expect.objectContaining({ id: invocation.id }))))
    await expect(invocations.getByRunId(oversized)).resolves.toMatchObject({ id: listed.invocations[1]!.id })
    await expect(invocations.getByRunId(oversizedDigest)).resolves.toMatchObject({ id: listed.invocations[0]!.id })
  })

  it("persists records through the libSQL SQLite adapter", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-"))
    const url = `file:${join(directory, "invocations.sqlite")}`
    const writerClient = createClient({ url })
    const readerClient = createClient({ url })
    try {
      const invocations = defineAgentInvocations({
        store: createLibsqlAgentInvocationStore({ client: writerClient }),
      })
      await expect(invocations.list({ status: [] })).resolves.toEqual({ invocations: [] })
      const agent = defineAgent({
        driver: { async run(context) {
          await context.traceLog?.append({ attributes: { nan: Number.NaN }, name: "numbers", type: "run" })
          await context.traceLog?.append({
            name: "negative-zero",
            payload: { value: -0, visibility: "public" },
            type: "run",
          })
          return "persisted"
        } },
        invocations,
        runtime: false,
      })
      await runAgentWithContext(agent, runtime("durable-run", { "github.repository": "vite-hub/vitehub" }), {})
      await runAgentWithContext(agent, runtime("unicode-search", { "github.repository": "Éclair" }), {})
      await runAgentWithContext(
        defineAgent({
          driver: { run: () => "reviewed" },
          invocations,
          name: "review",
          runtime: false,
        }),
        runtime("named-review"),
        {},
      )

      const restored = defineAgentInvocations({
        store: createLibsqlAgentInvocationStore({ client: readerClient }),
      })
      expect(await restored.getByRunId("durable-run")).toMatchObject({
        id: expect.stringMatching(/^sha256_[\da-f]{64}$/),
        status: "completed",
      })
      expect((await restored.getByRunId("durable-run"))?.observations.map(event => event.name)).toEqual([
        "vitehub.agent.configured",
        "agent.invocation.start",
        "numbers",
        "negative-zero",
        "agent.invocation.finish",
      ])
      expect((await restored.getByRunId("durable-run"))?.observations[2]?.attributes).toMatchObject({ nan: null })
      expect((await restored.getByRunId("durable-run"))?.observations[3]).toMatchObject({
        attributes: { "vitehub.observation.truncated": true },
        payload: { value: 0, visibility: "public" },
      })
      await expect(restored.list({ search: "VITE-HUB/VITEHUB" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ status: "completed" })],
      })
      await expect(restored.list({ search: "éclair" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ status: "completed" })],
      })
      await expect(restored.list({ agentName: "review" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ agentName: "review" })],
      })
      await expect(restored.list({ agentName: "review-assistant" })).resolves.toEqual({
        invocations: [],
      })
      const agentQueryPlan = await readerClient.execute({
        args: ["review"],
        sql: "EXPLAIN QUERY PLAN SELECT sequence, record FROM vitehub_agent_invocations WHERE agent_name = ? ORDER BY sequence DESC LIMIT 51",
      })
      expect(agentQueryPlan.rows.map(row => String(row.detail))).toContainEqual(
        expect.stringContaining("vitehub_agent_invocations_agent_name_sequence"),
      )
      const compatibleAgentQueryPlan = await readerClient.execute({
        args: ["review", "review"],
        sql: `EXPLAIN QUERY PLAN SELECT sequence, record FROM vitehub_agent_invocations
          WHERE agent_name = ? OR ((agent_name IS NULL OR agent_name = '') AND json_extract(record, '$.agentName') = ?)
          ORDER BY sequence DESC LIMIT 51`,
      })
      const compatibleAgentPlanDetails = compatibleAgentQueryPlan.rows.map(row => String(row.detail))
      expect(compatibleAgentPlanDetails).toContainEqual(
        expect.stringContaining("vitehub_agent_invocations_agent_name_sequence"),
      )
      expect(compatibleAgentPlanDetails).toContainEqual(
        expect.stringContaining("vitehub_agent_invocations_legacy_agent_name_sequence"),
      )
      const localeLowercase = vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(function (this: string) {
        return String(this).replaceAll("I", "ı").toLowerCase()
      })
      try {
        await runAgentWithContext(agent, runtime("locale-search", { "github.repository": "INDIGO" }), {})
        await expect(restored.list({ search: "indigo" })).resolves.toMatchObject({
          invocations: [expect.objectContaining({ status: "completed" })],
        })
      }
      finally {
        localeLowercase.mockRestore()
      }
      await expect(restored.list({ search: "missing repository" })).resolves.toEqual({ invocations: [] })
      for (const cursor of ["invalid", "01", "1.0", " 1", String(Number.MAX_SAFE_INTEGER + 1)]) {
        await expect(restored.list({ cursor })).rejects.toThrow("cursor is invalid")
      }
    }
    finally {
      writerClient.close()
      readerClient.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("stores a compact searchable SQLite projection without raw tool payloads", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocation-search-projection-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    const timestamp = "2026-01-01T00:00:00.000Z"
    const bulkyToolPayload = `raw-tool-payload-${"x".repeat(512 * 1024)}`
    try {
      await store.create({
        agentName: "babysitter",
        annotations: { "github.repository": "vite-hub/vitehub" },
        createdAt: timestamp,
        id: "compact-search",
        observations: [{
          attributes: {
            "input.messages": [{ content: "Investigate the slow session picker", role: "user" }],
            "message.content": "The selected session now opens quickly.",
            "tool.name": "shell",
            "tool.output": { content: bulkyToolPayload },
            "vitehub.activity.body": bulkyToolPayload,
          },
          name: "agent.message",
          sequence: 1,
          timestamp,
          type: "run",
        }],
        status: "completed",
        traceId: "compact-search-trace",
        updatedAt: timestamp,
      })

      await expect(store.list({ search: "selected session now opens" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ id: "compact-search" })],
      })
      await expect(store.list({ search: "slow session picker" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ id: "compact-search" })],
      })
      await expect(store.list({ search: "raw-tool-payload" })).resolves.toEqual({ invocations: [] })
      await expect(store.list({ search: "vite-hub/vitehub" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ id: "compact-search" })],
      })
      const indexed = await client.execute(`SELECT length(record) AS record_bytes,
        length(search) AS search_bytes, search, search_version
        FROM vitehub_agent_invocations WHERE id = 'compact-search'`)
      expect(Number(indexed.rows[0]?.search_version)).toBe(3)
      expect(Number(indexed.rows[0]?.search_bytes)).toBeLessThan(Number(indexed.rows[0]?.record_bytes) / 100)
      expect(String(indexed.rows[0]?.search)).not.toContain("raw-tool-payload")
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("persists compact SQLite invocation summaries apart from observation records", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocation-summary-projection-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    const timestamp = "2026-01-01T00:00:00.000Z"
    try {
      await store.create({
        agentName: "babysitter",
        createdAt: timestamp,
        id: "compact-summary",
        observations: [{
          attributes: { payload: "x".repeat(512 * 1024) },
          name: "large-observation",
          sequence: 1,
          timestamp,
          type: "run",
        }],
        status: "running",
        traceId: "compact-summary-trace",
        updatedAt: timestamp,
      })

      const stored = await client.execute(`SELECT length(record) AS record_bytes,
        length(summary) AS summary_bytes, summary
        FROM vitehub_agent_invocations WHERE id = 'compact-summary'`)
      expect(Number(stored.rows[0]?.summary_bytes)).toBeLessThan(Number(stored.rows[0]?.record_bytes) / 100)
      expect(JSON.parse(String(stored.rows[0]?.summary))).toMatchObject({
        id: "compact-summary",
        status: "running",
      })
      expect(JSON.parse(String(stored.rows[0]?.summary))).not.toHaveProperty("observations")
      await expect(store.getSummary("compact-summary")).resolves.toMatchObject({
        id: "compact-summary",
        status: "running",
      })
      await expect(store.getSummary("compact-summary")).resolves.not.toHaveProperty("observations")

      await store.update("compact-summary", {
        status: "completed",
        timestamp: "2026-01-01T00:01:00.000Z",
      })
      const updated = await client.execute(
        "SELECT summary FROM vitehub_agent_invocations WHERE id = 'compact-summary'",
      )
      expect(JSON.parse(String(updated.rows[0]?.summary))).toMatchObject({
        completedAt: "2026-01-01T00:01:00.000Z",
        status: "completed",
        updatedAt: "2026-01-01T00:01:00.000Z",
      })
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("rebuilds version-two SQLite search rows with the compact projection", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocation-search-v3-migration-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const timestamp = "2026-01-01T00:00:00.000Z"
    const bulkyToolPayload = `legacy-tool-payload-${"x".repeat(256 * 1024)}`
    const record = {
      agentName: "review",
      createdAt: timestamp,
      id: "legacy-search-v2",
      observations: [{
        attributes: {
          "message.content": "Legacy searchable message",
          "tool.output": bulkyToolPayload,
        },
        name: "agent.message",
        sequence: 1,
        timestamp,
        type: "run",
      }],
      status: "completed",
      traceId: "legacy-search-v2-trace",
      updatedAt: timestamp,
    }
    try {
      await client.execute(`CREATE TABLE vitehub_agent_invocations (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        agent_name TEXT NOT NULL DEFAULT '',
        search TEXT,
        search_version INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT '',
        record TEXT NOT NULL
      )`)
      await client.execute({
        args: [record.id, record.status, record.agentName, JSON.stringify(record).toLowerCase(), 2, timestamp, JSON.stringify(record)],
        sql: `INSERT INTO vitehub_agent_invocations
          (id, status, agent_name, search, search_version, updated_at, record)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
      })

      const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
      await expect(store.list({ search: "legacy searchable message" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ id: "legacy-search-v2" })],
      })
      await expect(store.list({ search: "legacy-tool-payload" })).resolves.toEqual({ invocations: [] })
      const migrated = await client.execute(`SELECT length(record) AS record_bytes,
        length(search) AS search_bytes, search_version
        FROM vitehub_agent_invocations WHERE id = 'legacy-search-v2'`)
      expect(Number(migrated.rows[0]?.search_version)).toBe(3)
      expect(Number(migrated.rows[0]?.search_bytes)).toBeLessThan(Number(migrated.rows[0]?.record_bytes) / 100)
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("omits SQLite observation payloads before reading list rows", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocation-summaries-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    let listedRecord: unknown
    let listedSummary: unknown
    // SAFETY: the proxy forwards every Client member and only observes the list query result.
    const observingClient = new Proxy(client, {
      get(target, property) {
        const value = Reflect.get(target, property)
        if (property !== "execute") return value instanceof Function ? value.bind(target) : value
        return async (...args: unknown[]) => {
          // SAFETY: the proxy receives the arguments of Client.execute and forwards them unchanged.
          const result = await (client.execute as (...executeArgs: unknown[]) => Promise<{ rows: Array<{ record?: unknown, summary?: unknown }> }>)(...args)
          // SAFETY: Client.execute accepts a SQL string or a statement whose sql member is the SQL string.
          const statement = String((args[0] as { sql?: unknown } | undefined)?.sql ?? args[0] ?? "")
          if (statement.includes("ORDER BY sequence DESC LIMIT ?")) {
            listedRecord = result.rows[0]?.record
            listedSummary = result.rows[0]?.summary
          }
          return result
        }
      },
    }) as Client
    const store = createLibsqlAgentInvocationStore({ client: observingClient, maxAge: false, maxRecords: false })
    const timestamp = "2026-01-01T00:00:00.000Z"
    try {
      await store.create({
        createdAt: timestamp,
        id: "bounded-summary",
        observations: [{
          attributes: { payload: "x".repeat(64 * 1024) },
          name: "large-observation",
          sequence: 0,
          timestamp,
          type: "run",
        }],
        status: "completed",
        traceId: "trace",
        updatedAt: timestamp,
      })

      await expect(store.list()).resolves.toMatchObject({
        invocations: [expect.not.objectContaining({ observations: expect.anything() })],
      })
      expect(listedRecord).toBeUndefined()
      expect(listedSummary).toEqual(expect.any(String))
      expect(JSON.parse(String(listedSummary))).not.toHaveProperty("observations")
      await expect(store.get("bounded-summary")).resolves.toMatchObject({
        observations: [expect.objectContaining({ name: "large-observation" })],
      })
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("serializes concurrent writes through one SQLite invocation store", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-concurrent-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const store = createLibsqlAgentInvocationStore({ client })
    const createdAt = new Date().toISOString()
    const ids = Array.from({ length: 12 }, (_, index) => `invocation-${index}`)
    try {
      await Promise.all(ids.map(id => store.create({
        createdAt,
        id,
        observations: [],
        status: "pending",
        traceId: id,
        updatedAt: createdAt,
      })))
      await Promise.all(ids.map(id => store.update(id, { status: "completed", timestamp: createdAt })))

      const records = await Promise.all(ids.map(id => store.get(id)))
      expect(records.every(record => record?.status === "completed")).toBe(true)
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("bounds terminal SQLite invocation records by age and count", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-retention-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const unboundedStore = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    const store = createLibsqlAgentInvocationStore({ client, maxAge: 60_000, maxRecords: 2 })
    const recent = new Date().toISOString()
    const expired = new Date(Date.now() - 120_000).toISOString()
    const record = (id: string, status: "completed" | "running", updatedAt = recent) => ({
      createdAt: updatedAt,
      id,
      observations: [],
      status,
      traceId: `${id}-trace`,
      updatedAt,
    })
    try {
      await unboundedStore.create(record("expired", "completed", expired))
      await store.create(record("active", "running", expired))
      await store.create(record("first", "completed"))
      await expect(store.claim("first", "first-claim", 30_000)).resolves.toBe(true)
      await store.create(record("second", "completed"))
      await store.create(record("third", "completed"))

      await expect(store.get("expired")).resolves.toBeUndefined()
      await expect(store.get("first")).resolves.toBeUndefined()
      await expect(store.get("active")).resolves.toMatchObject({ status: "running" })
      await expect(store.list({ limit: 10 })).resolves.toMatchObject({
        invocations: [
          expect.objectContaining({ id: "third" }),
          expect.objectContaining({ id: "second" }),
          expect.objectContaining({ id: "active" }),
        ],
      })
      const orphanedClaims = await client.execute("SELECT count(*) AS count FROM vitehub_agent_invocations_claims")
      expect(Number(orphanedClaims.rows[0]?.count)).toBe(0)
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("prunes SQLite retention when an invocation becomes terminal", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-terminal-retention-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: 1 })
    const timestamp = new Date().toISOString()
    const pending = (id: string) => ({
      createdAt: timestamp,
      id,
      observations: [],
      status: "pending" as const,
      traceId: `${id}-trace`,
      updatedAt: timestamp,
    })
    try {
      await store.create(pending("first"))
      await store.update("first", { status: "completed", timestamp })
      await store.create(pending("second"))
      await store.update("second", { status: "completed", timestamp })

      await expect(store.get("first")).resolves.toBeUndefined()
      await expect(store.get("second")).resolves.toMatchObject({ status: "completed" })
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("applies the SQLite count limit only on sampled prunes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-sampled-retention-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    // 200 records sample the count limit on 1 in 2 prunes.
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: 200 })
    const timestamp = new Date().toISOString()
    const terminalCount = async () => Number((await client.execute(`SELECT count(*) AS count FROM vitehub_agent_invocations
      WHERE status IN ('completed', 'failed', 'cancelled')`)).rows[0]?.count)
    const random = vi.spyOn(Math, "random")
    try {
      await store.list()
      await client.execute({
        args: [timestamp],
        sql: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 201)
          INSERT INTO vitehub_agent_invocations (id, status, agent_name, search, summary, updated_at, record)
          SELECT 'seed-' || i, CASE i % 3 WHEN 0 THEN 'completed' WHEN 1 THEN 'failed' ELSE 'cancelled' END, 'seed', '', '{}', ?, '{}' FROM n`,
      })
      const pending = (id: string) => ({ createdAt: timestamp, id, observations: [], status: "pending" as const, traceId: `${id}-trace`, updatedAt: timestamp })

      random.mockReturnValue(0.99)
      await store.create(pending("unsampled"))
      await store.update("unsampled", { status: "completed", timestamp })
      expect(await terminalCount()).toBe(202)

      random.mockReturnValue(0.4)
      await store.create(pending("sampled"))
      expect(await terminalCount()).toBe(200)
      await expect(store.get("unsampled")).resolves.toMatchObject({ status: "completed" })
      const oldest = await client.execute("SELECT id FROM vitehub_agent_invocations WHERE id IN ('seed-1', 'seed-2', 'seed-3')")
      expect(oldest.rows.map(row => row.id)).toEqual(["seed-3"])
    }
    finally {
      random.mockRestore()
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("recreates a duplicate SQLite invocation when retention prunes the old record", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-duplicate-retention-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const unboundedStore = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    const store = createLibsqlAgentInvocationStore({ client, maxAge: 1_000, maxRecords: false })
    const expired = new Date(Date.now() - 2_000).toISOString()
    const current = new Date().toISOString()
    try {
      await unboundedStore.create({
        createdAt: expired,
        id: "retry",
        observations: [],
        status: "completed",
        traceId: "old-trace",
        updatedAt: expired,
      })

      await expect(store.create({
        createdAt: current,
        id: "retry",
        observations: [],
        status: "pending",
        traceId: "new-trace",
        updatedAt: current,
      })).resolves.toMatchObject({
        created: true,
        record: { id: "retry", status: "pending", traceId: "new-trace" },
      })
      await expect(store.get("retry")).resolves.toMatchObject({ status: "pending", traceId: "new-trace" })
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("returns the current SQLite invocation when stores concurrently recreate a pruned duplicate", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-concurrent-duplicate-retention-"))
    const clients = [
      createClient({ url: `file:${join(directory, "invocations.sqlite")}` }),
      createClient({ url: `file:${join(directory, "invocations.sqlite")}` }),
    ]
    const unboundedStore = createLibsqlAgentInvocationStore({ client: clients[0], maxAge: false, maxRecords: false })
    const stores = clients.map(client => createLibsqlAgentInvocationStore({ client, maxAge: 1_000, maxRecords: false }))
    const expired = new Date(Date.now() - 2_000).toISOString()
    const current = new Date().toISOString()
    try {
      await unboundedStore.create({
        createdAt: expired,
        id: "retry",
        observations: [],
        status: "completed",
        traceId: "old-trace",
        updatedAt: expired,
      })

      const results = await Promise.all(stores.map((store, index) => store.create({
        createdAt: current,
        id: "retry",
        observations: [],
        status: "pending",
        traceId: `new-trace-${index}`,
        updatedAt: current,
      })))

      expect(results.filter(result => result.created)).toHaveLength(1)
      expect(results[0]!.record).toEqual(results[1]!.record)
      await expect(stores[0]!.get("retry")).resolves.toEqual(results[0]!.record)
    }
    finally {
      clients.forEach(client => client.close())
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("prunes a recreated terminal SQLite duplicate before create returns", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-terminal-duplicate-retention-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const unboundedStore = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: 1 })
    const timestamp = new Date().toISOString()
    const terminal = (id: string, traceId = `${id}-trace`) => ({
      createdAt: timestamp,
      id,
      observations: [],
      status: "completed" as const,
      traceId,
      updatedAt: timestamp,
    })
    try {
      await unboundedStore.create(terminal("retry", "old-trace"))
      await unboundedStore.create(terminal("newer"))

      await expect(store.create(terminal("retry", "replacement-trace"))).resolves.toMatchObject({
        created: true,
        record: { id: "retry", traceId: "replacement-trace" },
      })
      await expect(store.list({ limit: 10 })).resolves.toMatchObject({ invocations: [{ id: "retry" }] })
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("uses one age cutoff while creating a terminal SQLite duplicate", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-terminal-duplicate-cutoff-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const unboundedStore = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    const store = createLibsqlAgentInvocationStore({ client, maxAge: 60_000, maxRecords: false })
    const now = Date.now()
    const timestamp = new Date(now).toISOString()
    try {
      await unboundedStore.create({
        createdAt: timestamp,
        id: "retry",
        observations: [],
        status: "completed",
        traceId: "old-trace",
        updatedAt: timestamp,
      })
      await store.get("retry")
      const batch = vi.spyOn(client, "batch")
      let tick = now
      const clock = vi.spyOn(Date, "now").mockImplementation(() => tick++)

      const duplicate = await store.create({
        createdAt: timestamp,
        id: "retry",
        observations: [],
        status: "completed",
        traceId: "replacement-trace",
        updatedAt: timestamp,
      })
      clock.mockRestore()

      const cutoffs = batch.mock.calls.flatMap(([statements]) => statements.flatMap((statement) => {
        if (typeof statement === "string") return []
        const [sql, args] = Array.isArray(statement) ? statement : [statement.sql, statement.args]
        return sql.startsWith("DELETE FROM ") && sql.endsWith("updated_at < ?") ? [args] : []
      }))
      expect(cutoffs).toHaveLength(2)
      expect(cutoffs[0]).toEqual(cutoffs[1])
      expect(duplicate).toMatchObject({
        created: false,
        record: { id: "retry", traceId: "old-trace" },
      })
      await expect(store.get("retry")).resolves.toMatchObject({ traceId: "old-trace" })
    }
    finally {
      vi.restoreAllMocks()
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("rejects an age-expired terminal SQLite create that retention removes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-expired-create-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const store = createLibsqlAgentInvocationStore({ client, maxAge: 1_000, maxRecords: false })
    const expired = new Date(Date.now() - 2_000).toISOString()
    try {
      await expect(store.create({
        createdAt: expired,
        id: "expired",
        observations: [],
        status: "completed",
        traceId: "expired-trace",
        updatedAt: expired,
      })).rejects.toThrow("removed by retention")
      await expect(store.get("expired")).resolves.toBeUndefined()
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("validates and disables SQLite invocation retention limits", async () => {
    for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      // SAFETY: invalid retention options throw before the client is accessed.
      expect(() => createLibsqlAgentInvocationStore({ client: {} as Client, maxAge: value })).toThrow("maxAge must be a positive duration")
      // SAFETY: invalid retention options throw before the client is accessed.
      expect(() => createLibsqlAgentInvocationStore({ client: {} as Client, maxRecords: value })).toThrow("maxRecords")
    }
    // SAFETY: invalid retention options throw before the client is accessed.
    expect(() => createLibsqlAgentInvocationStore({ client: {} as Client, maxAge: Number.MAX_SAFE_INTEGER })).toThrow("maxAge must be a positive duration")
    // SAFETY: constructing the store does not access the client.
    expect(() => createLibsqlAgentInvocationStore({ client: {} as Client, maxRecords: Number.MAX_SAFE_INTEGER })).not.toThrow()

    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-unbounded-retention-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
    try {
      const expired = "2020-01-01T00:00:00.000Z"
      for (const id of ["first", "second", "third"]) {
        await store.create({ createdAt: expired, id, observations: [], status: "completed", traceId: `${id}-trace`, updatedAt: expired })
      }
      await expect(store.list({ limit: 10 })).resolves.toMatchObject({ invocations: [{ id: "third" }, { id: "second" }, { id: "first" }] })
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("initializes the libSQL search index concurrently", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-migration-"))
    const url = `file:${join(directory, "invocations.sqlite")}`
    const setupClient = createClient({ url })
    const firstClient = createClient({ url })
    const secondClient = createClient({ url })
    try {
      await setupClient.execute(`CREATE TABLE vitehub_agent_invocations (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        updated_at TEXT,
        record TEXT NOT NULL
      )`)
      await setupClient.execute(`CREATE TRIGGER vitehub_agent_invocations_legacy_updated_at_update
        AFTER UPDATE OF record ON vitehub_agent_invocations
        WHEN NEW.updated_at IS OLD.updated_at
        BEGIN
          UPDATE vitehub_agent_invocations
          SET updated_at = COALESCE(json_extract(NEW.record, '$.updatedAt'), '')
          WHERE sequence = NEW.sequence;
        END`)
      await setupClient.execute(`CREATE TABLE vitehub_agent_invocations_claims (
        id TEXT PRIMARY KEY,
        claim_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      )`)
      await setupClient.execute({
        args: [JSON.stringify({
          agentName: "review",
          annotations: { repository: "Éclair" },
          createdAt: "2026-01-01T00:00:00.000Z",
          id: "legacy",
          observations: [{ attributes: { secret: "observation-only" }, name: "legacy", timestamp: "2026-01-01T00:00:00.000Z", type: "run" }],
          status: "completed",
          traceId: "legacy-trace",
          updatedAt: "2026-01-01T00:00:00.000Z",
        })],
        sql: "INSERT INTO vitehub_agent_invocations (id, status, record) VALUES ('legacy', 'running', ?)",
      })
      await setupClient.execute(`INSERT INTO vitehub_agent_invocations_claims (id, claim_id, expires_at)
        VALUES ('legacy', 'legacy-worker', 2000000000000)`)

      let inspections = 0
      let releaseInspections!: () => void
      const inspectionsComplete = new Promise<void>((resolve) => {
        releaseInspections = resolve
      })
      // SAFETY: the proxy forwards every Client member and only wraps execute with the same call contract.
      const synchronizeInspection = (client: Client): Client => new Proxy(client, {
        get(target, property) {
          const value = Reflect.get(target, property)
          if (property !== "execute") return value instanceof Function ? value.bind(target) : value
          return async (...args: unknown[]) => {
            // SAFETY: the proxy receives the arguments of Client.execute and forwards them unchanged.
            const result = await (client.execute as (...executeArgs: unknown[]) => Promise<unknown>)(...args)
            const statement = Object.prototype.toString.call(args[0]) === "[object String]" ? String(args[0]) : undefined
            if (statement?.startsWith("PRAGMA table_info") && inspections < 2) {
              inspections++
              if (inspections === 2) releaseInspections()
              await inspectionsComplete
            }
            return result
          }
        },
      }) as Client

      await expect(Promise.all([
        createLibsqlAgentInvocationStore({ client: synchronizeInspection(firstClient) }).list({ search: "éclair" }),
        createLibsqlAgentInvocationStore({ client: synchronizeInspection(secondClient) }).list({ search: "éclair" }),
      ])).resolves.toEqual([
        { invocations: [expect.objectContaining({ id: "legacy" })] },
        { invocations: [expect.objectContaining({ id: "legacy" })] },
      ])
      const migratedAgent = await firstClient.execute("SELECT agent_name, status, updated_at FROM vitehub_agent_invocations WHERE id = 'legacy'")
      expect(migratedAgent.rows[0]?.agent_name).toBe("review")
      expect(migratedAgent.rows[0]?.status).toBe("completed")
      expect(migratedAgent.rows[0]?.updated_at).toBe("2026-01-01T00:00:00.000Z")
      await vi.waitFor(async () => {
        const migratedSummary = await firstClient.execute(
          "SELECT summary FROM vitehub_agent_invocations WHERE id = 'legacy'",
        )
        expect(migratedSummary.rows[0]?.summary).toEqual(expect.any(String))
        expect(JSON.parse(String(migratedSummary.rows[0]?.summary))).not.toHaveProperty("observations")
      })
      const migratedUpdateTrigger = await firstClient.execute(
        `SELECT name, sql FROM sqlite_master
          WHERE type = 'trigger'
          AND name IN ('vitehub_agent_invocations_legacy_updated_at_update', 'vitehub_agent_invocations_legacy_lifecycle_update_v2')`,
      )
      expect(migratedUpdateTrigger.rows).toHaveLength(1)
      expect(migratedUpdateTrigger.rows[0]?.name).toBe("vitehub_agent_invocations_legacy_lifecycle_update_v2")
      expect(migratedUpdateTrigger.rows[0]?.sql).toContain("status = COALESCE")
      const migratedClaim = await firstClient.execute(`SELECT claimed_at, claim_token
        FROM vitehub_agent_invocations_claims WHERE id = 'legacy'`)
      expect(Number(migratedClaim.rows[0]?.claimed_at)).toBeGreaterThan(0)
      expect(migratedClaim.rows[0]?.claim_token).toBe("")
      await setupClient.execute(`UPDATE vitehub_agent_invocations_claims
        SET expires_at = 2000000001000 WHERE id = 'legacy'`)
      const renewedClaim = await firstClient.execute(`SELECT claimed_at, claim_token
        FROM vitehub_agent_invocations_claims WHERE id = 'legacy'`)
      expect(Number(renewedClaim.rows[0]?.claimed_at)).toBeGreaterThanOrEqual(Number(migratedClaim.rows[0]?.claimed_at))
      expect(renewedClaim.rows[0]?.claim_token).not.toBe("")
      await expect(createLibsqlAgentInvocationStore({ client: firstClient }).list({ search: "observation-only" }))
        .resolves.toMatchObject({ invocations: [expect.objectContaining({ id: "legacy" })] })
      await expect(createLibsqlAgentInvocationStore({ client: firstClient }).list({ agentName: "review" }))
        .resolves.toMatchObject({ invocations: [expect.objectContaining({ id: "legacy" })] })
      const initializedStore = createLibsqlAgentInvocationStore({ client: firstClient })
      await initializedStore.list()
      await setupClient.execute({
        args: [JSON.stringify({
          agentName: "review",
          createdAt: "2026-01-01T00:00:00.000Z",
          id: "overlapping-legacy-writer",
          observations: [],
          status: "completed",
          traceId: "overlapping-legacy-trace",
          updatedAt: "2026-01-01T00:00:00.000Z",
        })],
        sql: "INSERT INTO vitehub_agent_invocations (id, status, record) VALUES ('overlapping-legacy-writer', 'completed', ?)",
      })
      const overlappingInsert = await setupClient.execute(
        "SELECT summary, updated_at FROM vitehub_agent_invocations WHERE id = 'overlapping-legacy-writer'",
      )
      expect(overlappingInsert.rows[0]?.updated_at).toBe("2026-01-01T00:00:00.000Z")
      expect(JSON.parse(String(overlappingInsert.rows[0]?.summary))).toMatchObject({
        id: "overlapping-legacy-writer",
        status: "completed",
      })
      expect(JSON.parse(String(overlappingInsert.rows[0]?.summary))).not.toHaveProperty("observations")
      await expect(initializedStore.list({ agentName: "review" })).resolves.toMatchObject({
        invocations: expect.arrayContaining([expect.objectContaining({ id: "overlapping-legacy-writer" })]),
      })
      const completedMigrationPlan = await firstClient.execute(`EXPLAIN QUERY PLAN
        SELECT sequence FROM vitehub_agent_invocations
        WHERE (updated_at = '' OR updated_at IS NULL) AND sequence > 0 ORDER BY sequence LIMIT 100`)
      expect(completedMigrationPlan.rows.map(row => row.detail)).toContainEqual(
        expect.stringContaining("vitehub_agent_invocations_missing_updated_at_sequence"),
      )
    }
    finally {
      setupClient.close()
      firstClient.close()
      secondClient.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("keeps ordinary libSQL reads available while compact search backfills", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-background-search-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    let releaseBackfill: (() => void) | undefined
    try {
      await client.execute(`CREATE TABLE vitehub_agent_invocations (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        agent_name TEXT NOT NULL DEFAULT '',
        search TEXT,
        search_version INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT '',
        record TEXT NOT NULL
      )`)
      const timestamp = "2026-01-01T00:00:00.000Z"
      const record = {
        agentName: "review",
        createdAt: timestamp,
        id: "legacy-search-v2",
        observations: [{
          attributes: { "message.content": "Legacy searchable message" },
          name: "agent.message",
          sequence: 1,
          timestamp,
          type: "run",
        }],
        status: "completed",
        traceId: "legacy-search-v2-trace",
        updatedAt: timestamp,
      }
      await client.execute({
        args: [record.id, record.status, record.agentName, JSON.stringify(record).toLowerCase(), 2, timestamp, JSON.stringify(record)],
        sql: `INSERT INTO vitehub_agent_invocations
          (id, status, agent_name, search, search_version, updated_at, record)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
      })

      let markBackfillStarted!: () => void
      const backfillStarted = new Promise<void>((resolve) => {
        markBackfillStarted = resolve
      })
      const backfillReleased = new Promise<void>((resolve) => {
        releaseBackfill = resolve
      })
      // SAFETY: The proxy forwards every Client member and only pauses the v3 search-backfill query.
      const stalledClient = new Proxy(client, {
        get(target, property) {
          const value = Reflect.get(target, property)
          if (property !== "execute") return value instanceof Function ? value.bind(target) : value
          return async (...args: unknown[]) => {
            const input = args[0]
            const sql = input !== null && typeof input === "object" && "sql" in input && typeof input.sql === "string"
              ? input.sql
              : ""
            if (sql.includes("search_version < ?")) {
              markBackfillStarted()
              await backfillReleased
            }
            // SAFETY: The proxy receives Client.execute arguments and forwards them unchanged.
            return await (client.execute as (...executeArgs: unknown[]) => Promise<unknown>)(...args)
          }
        },
      }) as Client
      const store = createLibsqlAgentInvocationStore({ client: stalledClient, maxAge: false, maxRecords: false })
      const ordinaryReads = Promise.all([
        store.get("legacy-search-v2"),
        store.list(),
        store.listAgentNames!(),
      ])

      await backfillStarted
      await expect(ordinaryReads).resolves.toEqual([
        expect.objectContaining({ id: "legacy-search-v2" }),
        { invocations: [expect.objectContaining({ id: "legacy-search-v2" })] },
        ["review"],
      ])
      let searchSettled = false
      const search = Promise.resolve(store.list({ search: "legacy searchable message" }))
      void search.then(() => {
        searchSettled = true
      }, () => {
        searchSettled = true
      })
      await Promise.resolve()
      expect(searchSettled).toBe(false)

      releaseBackfill?.()
      await expect(search).resolves.toEqual({
        invocations: [expect.objectContaining({ id: "legacy-search-v2" })],
      })
    }
    finally {
      releaseBackfill?.()
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("keeps legacy reads available while compact invocation summaries backfill", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-background-summary-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    let releaseBackfill: (() => void) | undefined
    try {
      await client.execute(`CREATE TABLE vitehub_agent_invocations (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        agent_name TEXT NOT NULL DEFAULT '',
        search TEXT,
        search_version INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT '',
        record TEXT NOT NULL
      )`)
      const timestamp = "2026-01-01T00:00:00.000Z"
      const record = {
        agentName: "review",
        createdAt: timestamp,
        id: "legacy-summary",
        observations: [{
          attributes: { payload: "x".repeat(64 * 1024) },
          name: "legacy",
          sequence: 1,
          timestamp,
          type: "run",
        }],
        status: "completed",
        traceId: "legacy-summary-trace",
        updatedAt: timestamp,
      }
      await client.execute({
        args: [record.id, record.status, record.agentName, "review", 3, timestamp, JSON.stringify(record)],
        sql: `INSERT INTO vitehub_agent_invocations
          (id, status, agent_name, search, search_version, updated_at, record)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
      })

      let markBackfillStarted!: () => void
      const backfillStarted = new Promise<void>((resolve) => {
        markBackfillStarted = resolve
      })
      const backfillReleased = new Promise<void>((resolve) => {
        releaseBackfill = resolve
      })
      let summaryBackfillQueries = 0
      // SAFETY: The proxy forwards every Client member and only pauses the summary-backfill query.
      const stalledClient = new Proxy(client, {
        get(target, property) {
          const value = Reflect.get(target, property)
          if (property !== "execute") return value instanceof Function ? value.bind(target) : value
          return async (...args: unknown[]) => {
            const input = args[0]
            const sql = input !== null && typeof input === "object" && "sql" in input && typeof input.sql === "string"
              ? input.sql
              : ""
            if (sql.includes("WHERE summary IS NULL") && sql.includes("ORDER BY sequence DESC")) {
              summaryBackfillQueries++
              markBackfillStarted()
              await backfillReleased
            }
            // SAFETY: The proxy receives Client.execute arguments and forwards them unchanged.
            return await (client.execute as (...executeArgs: unknown[]) => Promise<unknown>)(...args)
          }
        },
      }) as Client
      const store = createLibsqlAgentInvocationStore({ client: stalledClient, maxAge: false, maxRecords: false })
      const ordinaryReads = Promise.all([
        store.get("legacy-summary"),
        store.getSummary("legacy-summary"),
        store.list(),
      ])

      await backfillStarted
      await expect(ordinaryReads).resolves.toEqual([
        expect.objectContaining({ id: "legacy-summary", observations: [expect.anything()] }),
        expect.not.objectContaining({ observations: expect.anything() }),
        { invocations: [expect.not.objectContaining({ observations: expect.anything() })] },
      ])

      releaseBackfill?.()
      await vi.waitFor(async () => {
        const persisted = await client.execute(
          "SELECT summary FROM vitehub_agent_invocations WHERE id = 'legacy-summary'",
        )
        expect(persisted.rows[0]?.summary).toEqual(expect.any(String))
        expect(summaryBackfillQueries).toBe(2)
      })
      await store.list()
      await store.getSummary("legacy-summary")
      expect(summaryBackfillQueries).toBe(2)
    }
    finally {
      releaseBackfill?.()
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("retries failed invocation summary backfills on later summary reads", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-summary-retry-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    let failFirstBackfill = (): void => {}
    try {
      await client.execute(`CREATE TABLE vitehub_agent_invocations (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        agent_name TEXT NOT NULL DEFAULT '',
        search TEXT,
        search_version INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT '',
        record TEXT NOT NULL
      )`)
      const timestamp = "2026-01-01T00:00:00.000Z"
      const record = {
        agentName: "review",
        createdAt: timestamp,
        id: "legacy-summary-retry",
        observations: [{ name: "legacy", timestamp, type: "run" }],
        status: "completed",
        traceId: "legacy-summary-retry-trace",
        updatedAt: timestamp,
      }
      await client.execute({
        args: [record.id, record.status, record.agentName, "review", 3, timestamp, JSON.stringify(record)],
        sql: `INSERT INTO vitehub_agent_invocations
          (id, status, agent_name, search, search_version, updated_at, record)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
      })

      let summaryBackfillAttempts = 0
      const firstBackfillFailure = new Promise<never>((_resolve, reject) => {
        failFirstBackfill = () => reject(new Error("temporarily unavailable"))
      })
      // SAFETY: The proxy forwards every Client member and fails only the first summary-backfill batch.
      const transientClient = new Proxy(client, {
        get(target, property) {
          const value = Reflect.get(target, property)
          if (property !== "batch") return value instanceof Function ? value.bind(target) : value
          return async (...args: unknown[]) => {
            const statements = Array.isArray(args[0]) ? args[0] : []
            const isSummaryBackfill = statements.some((statement) => {
              return isRuntimeRecord(statement)
                && "sql" in statement
                && typeof statement.sql === "string"
                && statement.sql.includes("SET summary = json_remove")
            })
            if (isSummaryBackfill && summaryBackfillAttempts++ === 0) {
              return await firstBackfillFailure
            }
            // SAFETY: The proxy receives Client.batch arguments and forwards them unchanged.
            return await (client.batch as (...batchArgs: unknown[]) => Promise<unknown>)(...args)
          }
        },
      }) as Client
      const store = createLibsqlAgentInvocationStore({ client: transientClient, maxAge: false, maxRecords: false })

      await expect(store.list()).resolves.toEqual({
        invocations: [expect.objectContaining({ id: "legacy-summary-retry" })],
      })
      expect(summaryBackfillAttempts).toBe(1)
      failFirstBackfill()
      await vi.waitFor(async () => {
        await expect(store.getSummary("legacy-summary-retry")).resolves.toMatchObject({
          id: "legacy-summary-retry",
        })
        expect(summaryBackfillAttempts).toBe(2)
        const persisted = await client.execute(
          "SELECT summary FROM vitehub_agent_invocations WHERE id = 'legacy-summary-retry'",
        )
        expect(persisted.rows[0]?.summary).toEqual(expect.any(String))
      })
    }
    finally {
      failFirstBackfill()
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("filters old-shape writes in fresh libSQL journals", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-fresh-overlap-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    try {
      const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
      await store.list()
      await client.execute({
        args: ["review completed", JSON.stringify({
          agentName: "review",
          createdAt: "2026-01-01T00:00:00.000Z",
          id: "fresh-overlapping-legacy-writer",
          observations: [{
            attributes: { result: "fresh observation-only text" },
            name: "legacy",
            timestamp: "2026-01-01T00:00:00.000Z",
            type: "run",
          }],
          status: "completed",
          traceId: "fresh-overlapping-legacy-trace",
          updatedAt: "2026-01-01T00:00:00.000Z",
        })],
        sql: "INSERT INTO vitehub_agent_invocations (id, status, search, record) VALUES ('fresh-overlapping-legacy-writer', 'completed', ?, ?)",
      })

      await expect(store.list({ agentName: "review" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ id: "fresh-overlapping-legacy-writer" })],
      })
      await expect(store.list({ search: "fresh observation-only" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ id: "fresh-overlapping-legacy-writer" })],
      })
      await expect(createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false }).list({ search: "fresh observation-only" }))
        .resolves.toMatchObject({ invocations: [expect.objectContaining({ id: "fresh-overlapping-legacy-writer" })] })

      await store.update("fresh-overlapping-legacy-writer", {
        status: "running",
        timestamp: "2026-01-01T00:01:00.000Z",
      })
      await client.execute({
        args: ["review completed", JSON.stringify({
          agentName: "review",
          annotations: { writer: "legacy" },
          createdAt: "2026-01-01T00:00:00.000Z",
          id: "fresh-overlapping-legacy-writer",
          observations: [{
            attributes: { result: "updated observation-only text" },
            name: "legacy",
            timestamp: "2026-01-01T00:02:00.000Z",
            type: "run",
          }],
          status: "completed",
          traceId: "fresh-overlapping-legacy-trace",
          updatedAt: "2026-01-01T00:02:00.000Z",
        }), "fresh-overlapping-legacy-writer"],
        sql: "UPDATE vitehub_agent_invocations SET search = ?, record = ? WHERE id = ?",
      })
      const overlappingUpdate = await client.execute(
        "SELECT status, summary, updated_at FROM vitehub_agent_invocations WHERE id = 'fresh-overlapping-legacy-writer'",
      )
      expect(overlappingUpdate.rows[0]?.status).toBe("completed")
      expect(overlappingUpdate.rows[0]?.updated_at).toBe("2026-01-01T00:02:00.000Z")
      expect(JSON.parse(String(overlappingUpdate.rows[0]?.summary))).toMatchObject({
        annotations: { writer: "legacy" },
        status: "completed",
      })
      expect(JSON.parse(String(overlappingUpdate.rows[0]?.summary))).not.toHaveProperty("observations")
      await expect(store.list({ search: "updated observation-only" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ id: "fresh-overlapping-legacy-writer" })],
      })
      await expect(createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false }).list({ search: "updated observation-only" }))
        .resolves.toMatchObject({ invocations: [expect.objectContaining({ id: "fresh-overlapping-legacy-writer" })] })
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("backfills libSQL search in retryable bounded pages", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-paged-migration-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    try {
      await client.execute(`CREATE TABLE vitehub_agent_invocations (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        search TEXT,
        record TEXT NOT NULL
      )`)
      const timestamp = "2026-01-01T00:00:00.000Z"
      await client.batch(Array.from({ length: 205 }, (_, index) => ({
        args: [`legacy-${index}`, JSON.stringify({
          annotations: { repository: `repository-${index}` },
          createdAt: timestamp,
          id: `legacy-${index}`,
          observations: [],
          status: "completed",
          traceId: `trace-${index}`,
          updatedAt: timestamp,
        })],
        sql: "INSERT INTO vitehub_agent_invocations (id, status, record) VALUES (?, 'completed', ?)",
      })), "write")

      const pageSizes: number[] = []
      let failPage = 2
      const flakyClient = new Proxy(client, {
        get(target, property) {
          if (property === "batch") {
            return async (...args: Parameters<Client["batch"]>) => {
              const searchUpdates = args[0].filter(statement =>
                typeof statement === "object" && "sql" in statement && statement.sql.includes("SET search ="),
              )
              if (searchUpdates.length) {
                pageSizes.push(searchUpdates.length)
                if (--failPage === 0) throw new Error("migration interrupted")
              }
              return target.batch(...args)
            }
          }
          const value = Reflect.get(target, property)
          return typeof value === "function" ? value.bind(target) : value
        },
      })
      const store = createLibsqlAgentInvocationStore({ client: flakyClient })

      await expect(store.list({ search: "repository-204" })).rejects.toThrow("migration interrupted")
      const committed = await client.execute("SELECT count(*) AS count FROM vitehub_agent_invocations WHERE search IS NOT NULL")
      expect(Number(committed.rows[0]?.count)).toBe(100)

      failPage = -1
      await expect(store.list({ search: "repository-204" })).resolves.toMatchObject({
        invocations: [expect.objectContaining({ id: "legacy-204" })],
      })
      expect(pageSizes).toEqual([100, 100, 100, 5])
      const remaining = await client.execute("SELECT count(*) AS count FROM vitehub_agent_invocations WHERE search IS NULL")
      expect(Number(remaining.rows[0]?.count)).toBe(0)
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("recovers expired libSQL writer leases and fences previous writers", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocation-lease-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    const store = createLibsqlAgentInvocationStore({ client })
    const createdAt = new Date().toISOString()
    try {
      await store.create({
        createdAt,
        id: "invocation-1",
        observations: [],
        status: "pending",
        traceId: "trace-1",
        updatedAt: createdAt,
      })
      await store.create({
        createdAt,
        id: "legacy-writer",
        observations: [],
        status: "pending",
        traceId: "legacy-writer-trace",
        updatedAt: createdAt,
      })
      await expect(client.execute({
        args: ["legacy-writer", "legacy", Date.now() + 30_000],
        sql: `INSERT INTO vitehub_agent_invocations_claims (id, claim_id, expires_at)
          VALUES (?, ?, ?)`,
      })).resolves.toMatchObject({ rowsAffected: 1 })
      await expect(client.execute({
        args: ["legacy-writer"],
        sql: `SELECT claimed_at, claim_token FROM vitehub_agent_invocations_claims WHERE id = ?`,
      })).resolves.toMatchObject({ rows: [{ claimed_at: 0, claim_token: "" }] })
      await expect(store.claim("invocation-1", "first", 30_000)).resolves.toBe(true)
      await client.execute({
        args: ["invocation-1"],
        sql: "UPDATE vitehub_agent_invocations_claims SET claim_token = '' WHERE id = ?",
      })
      await expect(store.claim("invocation-1", "second", 30_000)).resolves.toBe(false)
      await expect(store.claim("invocation-1", "first", 30_000)).resolves.toBe(true)
      const firstClaimToken = await store.getClaimToken("invocation-1")
      expect(firstClaimToken).toEqual(expect.any(String))
      await expect(store.claim("invocation-1", "second", 30_000, { replaceClaimToken: "not-first" })).resolves.toBe(false)
      await expect(store.claim("invocation-1", "second", 30_000, { replaceClaimToken: firstClaimToken })).resolves.toBe(true)
      await expect(store.getClaimToken("invocation-1")).resolves.not.toBe(firstClaimToken)
      await store.release("invocation-1", "second")
      await expect(store.claim("invocation-1", "first", 30_000)).resolves.toBe(true)
      const localNow = Date.now()
      const clock = vi.spyOn(Date, "now").mockReturnValue(localNow + 60_000)
      await expect(store.claim("invocation-1", "second", 30_000)).resolves.toBe(false)
      clock.mockRestore()
      await client.execute({
        args: ["invocation-1"],
        sql: "UPDATE vitehub_agent_invocations_claims SET expires_at = 0 WHERE id = ?",
      })
      await expect(store.claim("invocation-1", "second", 30_000)).resolves.toBe(true)
      await expect(store.update("invocation-1", {
        status: "failed",
        timestamp: new Date().toISOString(),
      }, "first")).resolves.toBeUndefined()
      await expect(store.update("invocation-1", {
        status: "running",
        timestamp: new Date().toISOString(),
      }, "second")).resolves.toMatchObject({ status: "running" })
      await store.release("invocation-1", "second")
      await expect(store.claim("invocation-1", "third", 30_000)).resolves.toBe(true)
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })

  it("retries libSQL initialization after a transient failure", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vitehub-agent-invocations-retry-"))
    const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
    let fail = true
    const flakyClient = new Proxy(client, {
      get(target, property) {
        if (property === "execute") {
          return (...args: Parameters<Client["execute"]>) => {
            if (fail) {
              fail = false
              throw new Error("database temporarily unavailable")
            }
            return target.execute(...args)
          }
        }
        const value = Reflect.get(target, property)
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    const invocations = defineAgentInvocations({
      store: createLibsqlAgentInvocationStore({ client: flakyClient }),
    })
    try {
      await expect(invocations.getByRunId("run-1")).rejects.toThrow("temporarily unavailable")
      await expect(invocations.getByRunId("run-1")).resolves.toBeUndefined()
    }
    finally {
      client.close()
      await rm(directory, { force: true, recursive: true })
    }
  })
})

it("persists Workflow acknowledgement without rotating the handed-off claim and preserves worker authority", async () => {
  const store = createMemoryAgentInvocationStore()
  const invocations = defineAgentInvocations({ store })
  const context = runtime("workflow-logical", invocationModule.pendingAgentInvocationAnnotations({}))
  const submitter = await bindAgentInvocations(invocations, context)
  expect(await submitter?.prepareWorkflowDispatch({ name: "native", provider: "vercel" })).toBe(true)
  const token = await submitter?.handoffClaim()
  expect(token).toEqual(expect.any(String))
  expect(await submitter?.confirmWorkflowDispatch({ name: "native", provider: "vercel", id: "physical" })).toBe(true)
  const worker = await bindAgentInvocations(invocations, context, { replaceClaimToken: token })
  expect(worker?.claimStatus).toBe("owned")
  expect(await worker?.confirmWorkflowDispatch({ name: "native", provider: "vercel", id: "worker-physical" })).toBe(true)
  expect(await submitter?.confirmWorkflowDispatch({ name: "native", provider: "vercel", id: "stale-physical" })).toBe(false)
  const record = await invocations.getByRunId("workflow-logical")
  expect(record?.workflow).toEqual({ name: "native", provider: "vercel", id: "worker-physical" })
  const summary = await store.getSummary(record!.id)
  summary!.workflow!.id = "mutated"
  expect((await store.getSummary(record!.id))?.workflow?.id).toBe("worker-physical")
  await worker?.finish("completed")
})

it("retains the physical Workflow ID when clearing dispatch-pending metadata fails", async () => {
  const memory = createMemoryAgentInvocationStore()
  const invocations = defineAgentInvocations({ store: { ...memory, update(id, input, claimId) {
    if (input.annotations?.[invocationModule.pendingAgentInvocationAnnotation] === false) throw new Error("Confirmation unavailable")
    return memory.update(id, input, claimId)
  } } })
  const journal = await bindAgentInvocations(invocations, runtime("workflow-confirmation", invocationModule.pendingAgentInvocationAnnotations({})))
  expect(await journal?.prepareWorkflowDispatch({ name: "native", provider: "vercel" })).toBe(true)
  await journal?.handoffClaim()
  expect(await journal?.confirmWorkflowDispatch({ name: "native", provider: "vercel", id: "provider-accepted" })).toBe(false)
  expect(await invocations.getByRunId("workflow-confirmation")).toMatchObject({
    workflow: { name: "native", provider: "vercel", id: "provider-accepted" },
    annotations: { [invocationModule.pendingAgentInvocationAnnotation]: true },
  })
  await journal?.releaseClaim()
})

it("persists physical Workflow identity and dispatch intent across independent libSQL stores", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vitehub-workflow-binding-"))
  const client = createClient({ url: `file:${join(directory, "invocations.sqlite")}` })
  const writer = createLibsqlAgentInvocationStore({ client })
  const reader = createLibsqlAgentInvocationStore({ client })
  const invocations = defineAgentInvocations({ store: writer })
  try {
    const journal = await bindAgentInvocations(invocations, runtime("logical-libsql", invocationModule.pendingAgentInvocationAnnotations({})))
    const intent = { name: "native", provider: "vercel" }
    expect(await journal?.prepareWorkflowDispatch(intent)).toBe(true)
    const record = await invocations.getByRunId("logical-libsql")
    expect((await reader.getSummary(record!.id))?.workflow).toEqual(intent)
    const token = await journal?.handoffClaim()
    expect(await journal?.confirmWorkflowDispatch({ ...intent, id: "provider-libsql" })).toBe(true)
    expect((await reader.getSummary(record!.id))?.workflow).toEqual({ ...intent, id: "provider-libsql" })
    const worker = await bindAgentInvocations(defineAgentInvocations({ store: reader }), runtime("logical-libsql"), { replaceClaimToken: token })
    expect(worker?.claimStatus).toBe("owned")
    await worker?.finish("completed")
  } finally {
    client.close()
    await rm(directory, { force: true, recursive: true })
  }
})
