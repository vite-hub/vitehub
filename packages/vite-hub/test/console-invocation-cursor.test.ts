import { gzipSync } from "node:zlib"
import { defineAgent } from "@vite-hub/agent"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import { expect, it, vi } from "vitest"

import { installConsoleAgentDefinitions } from "../src/console/runtime/server/agents.ts"
import { installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import invocationHandler from "../src/agent/console/invocation.get.ts"
import { consoleRequestEvent } from "../src/console/runtime/server/request.ts"

import type { TraceEventLogEntry } from "@vite-hub/runtime"

it("resets a legacy cursor once before resuming append polls", async () => {
  const store = createMemoryAgentInvocationStore()
  const timestamp = "2026-11-09T00:00:00.000Z"
  await store.create({
    createdAt: timestamp,
    id: "legacy-cursor-test",
    observations: [],
    status: "running",
    traceId: "legacy-cursor-test",
    updatedAt: timestamp,
  })
  installConsoleInvocations("/console-legacy-cursor-test", defineAgentInvocations({ store }))
  installConsoleAccess({ mode: "open", authorize: () => true })
  const url = "http://localhost/_vitehub/api/invocations/legacy-cursor-test"
  const legacy = new URLSearchParams({ observationCount: "0", observationCursor: "0-ztntfp-45h" })
  const reset = await invocationHandler(consoleRequestEvent(new Request(`${url}?${legacy}`)))
  if (reset instanceof Response || !("observationCursor" in reset)) throw new Error("Expected invocation detail")
  expect(reset.observations).toEqual([])
  expect(reset).not.toHaveProperty("appendObservations")
  const query = new URLSearchParams({ observationCount: "0", observationCursor: reset.observationCursor })
  const unchanged = await invocationHandler(consoleRequestEvent(new Request(`${url}?${query}`)))
  expect(unchanged).toMatchObject({ appendObservations: true, observations: [], observationCursor: reset.observationCursor })
})

it.each([2, 3, 31, 32, 33, 63, 64, 65])("serializes the history once for a poll with %s retained observations", async (count) => {
  const store = createMemoryAgentInvocationStore()
  const timestamp = "2026-11-08T00:00:00.000Z"
  const observations: TraceEventLogEntry[] = Array.from({ length: 65 }, (_, index) => ({
    name: "cursor.test.observation",
    sequence: index + 1,
    timestamp,
    type: "lifecycle",
  }))
  await store.create({
    createdAt: timestamp,
    id: "cursor-test",
    observations: observations.slice(0, count),
    status: "running",
    traceId: "cursor-test",
    updatedAt: timestamp,
  })
  installConsoleInvocations("/console-invocation-cursor-test", defineAgentInvocations({ store }))
  installConsoleAccess({ mode: "open", authorize: () => true })
  const url = "http://localhost/_vitehub/api/invocations/cursor-test"
  const initial = await invocationHandler(consoleRequestEvent(new Request(url)))
  if (initial instanceof Response || !("observationCursor" in initial)) throw new Error("Expected invocation detail")
  for (const observation of observations.slice(count)) await store.update("cursor-test", { observation, timestamp })
  const complete = await invocationHandler(consoleRequestEvent(new Request(url)))
  if (complete instanceof Response || !("observationCursor" in complete)) throw new Error("Expected invocation detail")
  const query = new URLSearchParams({ observationCount: String(count), observationCursor: initial.observationCursor })
  const stringify = vi.spyOn(JSON, "stringify")
  try {
    const result = await invocationHandler(consoleRequestEvent(new Request(`${url}?${query}`)))
    expect(result).toMatchObject({
      appendObservations: true,
      observationCursor: complete.observationCursor,
      observations: observations.slice(count),
    })
    expect(stringify.mock.calls.flatMap(([value]) => {
      const inputs: unknown[] = Array.isArray(value) ? value : [value]
      return inputs.filter(input => input !== null && typeof input === "object" && Reflect.get(input, "name") === "cursor.test.observation")
    })).toHaveLength(observations.length)
  }
  finally {
    stringify.mockRestore()
  }
})

it("skips unchanged invocation summaries on delta polls and cuts wire bytes across a 10-poll session", async () => {
  const prompt = "Review the deployment logs and verify all service health metrics before summarizing the root cause. ".repeat(20)

  const runSession = async (withSummaryCursor: boolean) => {
    const store = createMemoryAgentInvocationStore()
    const invocations = defineAgentInvocations({ store })
    const supportAgent = defineAgent({ driver: { run: async () => "ok" }, invocations, name: "support" })
    const t0 = "2026-11-08T10:00:00.000Z"
    await store.create({
      agentName: "support",
      annotations: {
        "agent.channel": "console",
        "agent.environment": "production",
        "agent.model.id": "gpt-5.4",
        "agent.model.provider": "openai",
      },
      capabilityIds: ["workspace", "database", "kv", "queue"],
      createdAt: t0,
      id: "poll-wire-test",
      observations: [
        {
          attributes: {
            "input.hasAbortSignal": false,
            "input.hasContext": false,
            "input.hasData": false,
            "input.hasDryRun": false,
            "input.hasInvoker": false,
            "input.hasMessages": false,
            "input.hasOptions": false,
            "input.hasResolvedInvoker": false,
            "input.hasRunMetadata": false,
            "input.hasTimeout": false,
            "input.prompt": prompt,
            "input.promptChanged": false,
            "input.replay.version": 5,
          },
          name: "agent.invocation.start",
          sequence: 1,
          timestamp: t0,
          type: "lifecycle",
        },
        { name: "agent.run.start", sequence: 2, timestamp: t0, type: "run" },
      ],
      origin: "console",
      startedAt: t0,
      status: "running",
      threadId: "thread-poll-wire-test",
      title: "Investigate deployment latency regression",
      traceId: "trace-poll-wire-test",
      updatedAt: t0,
    })
    installConsoleAgentDefinitions([{ definition: { default: supportAgent }, fallbackName: "support" }], { invoke: true, projectRoot: "/console-poll-wire-test" })
    installConsoleAccess({ mode: "open", authorize: () => true })

    const url = "http://localhost/_vitehub/api/invocations/poll-wire-test"
    let observationCount = 0
    let observationCursor: string | undefined
    let summaryCursor: string | undefined
    let rawBytes = 0
    let gzipBytes = 0
    const replies: Record<string, unknown>[] = []

    const poll = async () => {
      const query = new URLSearchParams()
      if (observationCursor !== undefined) {
        query.set("observationCount", String(observationCount))
        query.set("observationCursor", observationCursor)
      }
      if (withSummaryCursor && summaryCursor !== undefined) {
        query.set("summaryCursor", summaryCursor)
      }
      const target = query.size > 0 ? `${url}?${query}` : url
      const result = await invocationHandler(consoleRequestEvent(new Request(target)))
      if (result instanceof Response || !("observationCursor" in result)) throw new Error("Expected invocation detail")
      const json = JSON.stringify(result)
      rawBytes += Buffer.byteLength(json, "utf8")
      gzipBytes += gzipSync(Buffer.from(json, "utf8")).byteLength
      observationCount = result.appendObservations ? observationCount + result.observations.length : result.observations.length
      observationCursor = result.observationCursor
      summaryCursor = result.summaryCursor
      replies.push(result as unknown as Record<string, unknown>)
      return result
    }

    await poll()
    await poll()
    await poll()
    await store.update("poll-wire-test", {
      observation: { name: "agent.tool.start", sequence: 3, timestamp: "2026-11-08T10:00:05.000Z", type: "capability" },
      timestamp: "2026-11-08T10:00:05.000Z",
    })
    await poll()
    await poll()
    await poll()
    await store.update("poll-wire-test", {
      observation: { name: "agent.tool.finish", sequence: 4, timestamp: "2026-11-08T10:00:11.000Z", type: "capability" },
      timestamp: "2026-11-08T10:00:11.000Z",
    })
    await poll()
    await poll()
    await store.update("poll-wire-test", {
      observation: {
        attributes: { "usage.inputTokens": 1200, "usage.outputTokens": 350, "usage.totalTokens": 1550 },
        name: "agent.invocation.finish",
        sequence: 5,
        timestamp: "2026-11-08T10:00:17.000Z",
        type: "lifecycle",
      },
      status: "completed",
      timestamp: "2026-11-08T10:00:17.000Z",
    })
    await poll()
    await poll()

    return { gzipBytes, rawBytes, replies }
  }

  const legacy = await runSession(false)
  const compact = await runSession(true)

  expect(legacy.replies.every(reply => reply.invocation !== undefined)).toBe(true)
  expect(compact.replies[0]!.invocation).toBeDefined()
  expect(compact.replies[1]!.invocation).toBeUndefined()
  expect(compact.replies[1]!.invocationUpdatedAt).toBeUndefined()
  expect(compact.replies[3]!.invocation).toBeUndefined()
  expect(compact.replies[3]!.invocationUpdatedAt).toBe("2026-11-08T10:00:05.000Z")
  expect(compact.replies[8]!.invocation).toMatchObject({
    actions: { rerun: { available: true, prompt } },
    status: "completed",
  })
  expect(compact.replies[9]!.invocation).toBeUndefined()

  expect(compact.rawBytes).toBeLessThan(legacy.rawBytes * 0.65)
  expect(compact.gzipBytes).toBeLessThan(legacy.gzipBytes * 0.65)
})
