import { expect, it, vi } from "vitest"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../../agent/src/invocations.ts"
import { listConsoleInvocations } from "../src/agent/console/invocations.get.ts"

const getConsoleInvocations = vi.hoisted(() => vi.fn())
vi.mock("../src/console/runtime/server/invocations.ts", () => ({ getConsoleInvocations }))

it.each(["list", "ids"])("polls 50 session summaries with persisted usage without reading records through %s", async (mode) => {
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
  const getMany = vi.spyOn(store, "getMany")
  const getSummaries = vi.spyOn(store, "getSummaries")
  getConsoleInvocations.mockReturnValue(defineAgentInvocations({ store }))
  const id = mode === "ids" ? Array.from({ length: 50 }, (_, index) => `session-${index}`) : undefined
  const result = await listConsoleInvocations({ id })
  expect(result.invocations).toHaveLength(50)
  for (const summary of result.invocations) {
    expect(summary).toMatchObject({ usage: { totalTokens: 42 } })
    expect(summary).not.toHaveProperty("observations")
  }
  expect(get).not.toHaveBeenCalled()
  expect(getMany).not.toHaveBeenCalled()
  if (mode === "ids") expect(getSummaries).toHaveBeenCalledTimes(1)
})

it("batches legacy summaries without persisted usage in one getMany call and falls back to get without getMany", async () => {
  const backing = createMemoryAgentInvocationStore()
  const timestamp = new Date().toISOString()
  for (let index = 0; index < 10; index++) {
    backing.create({
      createdAt: timestamp,
      id: `legacy-${index}`,
      observations: [{
        attributes: { "usage.record": { usage: { totalTokens: 10 + index } } },
        name: "agent.invocation.finish",
        sequence: 1,
        timestamp,
        type: "run",
      }],
      status: "completed",
      traceId: `trace-${index}`,
      updatedAt: timestamp,
    })
  }
  const stripUsage = ({ usage: _usage, usageIncomplete: _incomplete, ...legacy }: Awaited<ReturnType<typeof backing.list>>["invocations"][number]) => legacy
  const batchedStore = {
    ...backing,
    async list(options?: Parameters<typeof backing.list>[0]) {
      const page = await backing.list(options)
      return { ...page, invocations: page.invocations.map(stripUsage) }
    },
    async getSummary(id: string) {
      const summary = await backing.getSummary(id)
      return summary && stripUsage(summary)
    },
    async getSummaries(ids: readonly string[]) {
      return (await backing.getSummaries!(ids)).map(stripUsage)
    },
  }
  const getMany = vi.spyOn(batchedStore, "getMany")
  const get = vi.spyOn(batchedStore, "get")
  getConsoleInvocations.mockReturnValue(defineAgentInvocations({ store: batchedStore }))
  const batched = await listConsoleInvocations({ limit: 10 })
  expect(batched.invocations).toHaveLength(10)
  expect(batched.invocations[0]).toMatchObject({ usage: { totalTokens: 19 } })
  expect(getMany).toHaveBeenCalledTimes(1)
  expect(get).not.toHaveBeenCalled()

  const { getMany: _noGetMany, getSummaries: _noGetSummaries, ...legacyOnlyStore } = batchedStore
  const legacyGet = vi.spyOn(legacyOnlyStore, "get")
  getConsoleInvocations.mockReturnValue(defineAgentInvocations({ store: legacyOnlyStore }))
  const fallback = await listConsoleInvocations({ id: ["legacy-0", "legacy-1"] })
  expect(fallback.invocations).toMatchObject([
    { id: "legacy-0", usage: { totalTokens: 10 } },
    { id: "legacy-1", usage: { totalTokens: 11 } },
  ])
  expect(legacyGet).toHaveBeenCalledTimes(2)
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

it("shares empty queue slots between running and completed invocations", async () => {
  const store = createMemoryAgentInvocationStore()
  const timestamp = new Date().toISOString()
  for (const status of ["running", "completed"] as const) {
    for (let index = 0; index < 6; index++) {
      const id = `${status}-${index}`
      await store.create({ createdAt: timestamp, id, observations: [], status, traceId: id, updatedAt: timestamp })
    }
  }
  getConsoleInvocations.mockReturnValue(defineAgentInvocations({ store }))
  const result = await listConsoleInvocations({ limit: 6 })
  expect(result.invocations.filter(item => item.status === "running")).toHaveLength(3)
  expect(result.invocations.filter(item => item.status === "completed")).toHaveLength(3)
})

it("queries initial lifecycle groups concurrently while deduplicating transitioning invocations", async () => {
  const store = createMemoryAgentInvocationStore()
  const timestamp = "2026-12-30T12:00:00.000Z"
  for (const [id, status] of [
    ["queued-1", "pending"],
    ["working-1", "running"],
    ["done-1", "completed"],
  ] as const) {
    store.create({
      createdAt: timestamp,
      id,
      observations: [],
      status,
      traceId: `trace-${id}`,
      updatedAt: timestamp,
    })
  }
  const baseList = store.list.bind(store)
  let inFlight = 0
  let maxInFlight = 0
  const transitioning = {
    createdAt: timestamp,
    cursor: "99",
    id: "transitioning-1",
    status: "pending" as const,
    traceId: "trace-transitioning-1",
    updatedAt: timestamp,
    usageIncomplete: false,
  }
  const concurrentStore = {
    ...store,
    async list(options?: Parameters<typeof store.list>[0]) {
      inFlight++
      if (inFlight > maxInFlight) maxInFlight = inFlight
      await new Promise(resolve => setTimeout(resolve, 10))
      try {
        const page = await baseList(options)
        if (Array.isArray(options?.status) && options.status.includes("pending")) {
          return { ...page, invocations: [transitioning, ...page.invocations] }
        }
        if (Array.isArray(options?.status) && options.status.includes("completed")) {
          return { ...page, invocations: [{ ...transitioning, status: "completed" as const }, ...page.invocations] }
        }
        return page
      }
      finally { inFlight-- }
    },
  }
  getConsoleInvocations.mockReturnValue(defineAgentInvocations({ store: concurrentStore }))
  const result = await listConsoleInvocations({ limit: 50 })
  expect(maxInFlight).toBe(3)
  expect(result.invocations.map(item => [item.id, item.status])).toEqual([
    ["working-1", "running"],
    ["queued-1", "pending"],
    ["transitioning-1", "completed"],
    ["done-1", "completed"],
  ])
})
