import { expect, it, vi } from "vitest"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../../agent/src/invocations.ts"
import { listConsoleInvocations } from "../src/agent/console/invocations.get.ts"

const getConsoleInvocations = vi.hoisted(() => vi.fn())
vi.mock("../src/console/runtime/server/invocations.ts", () => ({ getConsoleInvocations }))

it.each(["list", "ids"])("polls 50 session summaries using only finish observations through %s", async (mode) => {
  const store = createMemoryAgentInvocationStore()
  const timestamp = new Date().toISOString()
  for (let index = 0; index < 50; index++) {
    store.create({
      createdAt: timestamp,
      id: `session-${index}`,
      observations: [{
        attributes: { output: "large tool payload" },
        name: "agent.tool.call",
        sequence: 1,
        timestamp,
        type: "run",
      }, {
        attributes: { "usage.record": { usage: { totalTokens: 42 } } },
        name: "agent.invocation.finish",
        sequence: 2,
        timestamp,
        type: "run",
      }],
      status: "completed",
      traceId: `trace-${index}`,
      updatedAt: timestamp,
    })
  }
  const get = vi.spyOn(store, "get")
  getConsoleInvocations.mockReturnValue(defineAgentInvocations({ store }))
  const id = mode === "ids" ? Array.from({ length: 50 }, (_, index) => `session-${index}`) : undefined
  const result = await listConsoleInvocations({ id })
  expect(result.invocations).toHaveLength(50)
  for (const summary of result.invocations) {
    expect(summary).toMatchObject({ usage: { totalTokens: 42 } })
    expect(summary).not.toHaveProperty("observations")
  }
  expect(get).toHaveBeenCalledTimes(50)
  for (const call of get.mock.calls) {
    expect(call[1]).toEqual({ observationNames: ["agent.invocation.finish"] })
  }
})

it.each(["failed", "cancelled"] as const)("projects measured usage for a %s provider turn", async status => {
  const store = createMemoryAgentInvocationStore()
  const timestamp = new Date().toISOString()
  store.create({
    createdAt: timestamp,
    id: "interrupted",
    observations: [{
      attributes: { "usage.partial": true, "usage.record": { usage: { totalTokens: 12 } } },
      name: status === "failed" ? "agent.invocation.error" : "agent.invocation.cancelled",
      sequence: 1,
      timestamp,
      type: "run",
    }],
    status,
    traceId: "trace-interrupted",
    updatedAt: timestamp,
  })
  getConsoleInvocations.mockReturnValue(defineAgentInvocations({ store }))
  const result = await listConsoleInvocations({ id: ["interrupted"] })
  expect(result.invocations).toMatchObject([{ status, usage: { totalTokens: 12 } }])
  expect(result.invocations[0]).not.toHaveProperty("observations")
})

it("includes recorded prices in unnamed OTLP session summaries", async () => {
  const store = createMemoryAgentInvocationStore()
  const timestamp = new Date().toISOString()
  await store.create({
    completedAt: timestamp, createdAt: timestamp, id: "imported", origin: "otlp",
    observations: [
      { attributes: { "usage.record": { usage: { totalTokens: 42 } } }, name: "agent.model.call.finish", sequence: 1, timestamp, type: "run" },
      { attributes: { "usage.costUsd": "0.25" }, name: "agent.usage.recorded", sequence: 2, timestamp, type: "run" },
    ],
    status: "completed", traceId: "imported", updatedAt: timestamp,
  })
  getConsoleInvocations.mockReturnValue(defineAgentInvocations({ store }))
  const result = await listConsoleInvocations({})
  expect(result.invocations).toMatchObject([{ usage: { cost: { usd: "0.25" }, totalTokens: 42 } }])
})
