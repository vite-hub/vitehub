import { join } from "node:path"
import { createClient } from "@libsql/client"
import { expect, it, vi } from "vitest"
import { applyAgentInvocationStoreUpdate, applyAgentInvocationStoreUpdateWithBudget, observationLimits, type AgentInvocationRecord } from "../src/invocations.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { tempDir } from "./support/temp-dir-g.ts"

const timestamp = "2026-01-01T00:00:00.000Z"
const options = { maxAge: false, maxRecords: false } as const

async function openStores(count: number) {
  const url = `file:${join(await tempDir("vitehub-observation-cache-"), "journal.sqlite")}`
  const clients = Array.from({ length: count }, () => createClient({ url }))
  const stores = clients.map(client => createLibsqlAgentInvocationStore({ ...options, client }))
  await stores[0]!.create({ id: "run", observations: [], status: "running", createdAt: timestamp, updatedAt: timestamp, traceId: "trace" })
  await stores[0]!.claim("run", "owner", 60_000)
  return { clients, stores }
}

const event = (sequence: number) => ({ name: "journal.event", type: "run" as const, timestamp, sequence, attributes: { index: sequence } })

it("parses each stored observation once while a run keeps appending", async () => {
  const { clients, stores } = await openStores(1)
  const parse = vi.spyOn(JSON, "parse")
  try {
    for (let sequence = 1; sequence <= 60; sequence++) await stores[0]!.update("run", { observation: event(sequence), timestamp }, "owner")
    expect(parse.mock.calls.length).toBeLessThan(60 * 12)
    expect((await stores[0]!.get("run"))?.observations.map(observation => observation.sequence)).toEqual(Array.from({ length: 60 }, (_, index) => index + 1))
  }
  finally {
    parse.mockRestore()
    clients.forEach(client => client.close())
  }
})

it("rereads rows that another process changed instead of trusting the cache", async () => {
  const { clients, stores } = await openStores(2)
  try {
    const expected = Array.from({ length: 12 }, (_, index) => index + 1)
    for (const sequence of expected) {
      const result = await stores[sequence % 2]!.update("run", { observation: event(sequence), timestamp }, "owner")
      expect(result?.observations.map(observation => observation.sequence)).toEqual(expected.slice(0, sequence))
    }
    expect((await stores[0]!.get("run"))?.observations.map(observation => observation.sequence)).toEqual(expected)
    await stores[0]!.update("run", { status: "completed", timestamp }, "owner")
    const reader = await createLibsqlAgentInvocationStore({ ...options, client: clients[1]! }).get("run")
    expect(reader?.status).toBe("completed")
    expect(reader?.observations.map(observation => observation.sequence)).toEqual(expected)
  }
  finally {
    clients.forEach(client => client.close())
  }
})

it("measures a cold terminal batch without serializing every growing prefix", async () => {
  const { clients, stores } = await openStores(1)
  const observations = Array.from({ length: 64 }, (_, index) => event(index + 1))
  const stringify = vi.spyOn(JSON, "stringify")
  try {
    await stores[0]!.update("run", { observations, status: "completed", timestamp }, "owner")
    const prefixes = stringify.mock.calls.filter(([value]) => Array.isArray(value) && value[0]?.name === "journal.event" && value.length < observations.length)
    expect(prefixes).toHaveLength(0)
    expect((await stores[0]!.get("run"))?.observations).toEqual(observations)
  }
  finally {
    stringify.mockRestore()
    clients.forEach(client => client.close())
  }
})

it("keeps the same UTF-8 byte and count boundaries as individual writes", () => {
  const first = event(1)
  const second = { ...event(2), attributes: { "vitehub.observation.id": "two", text: "🌊" } }
  const observations = [second, second, { ...event(2), name: "run.finish" }]
  const exact = Buffer.byteLength(JSON.stringify([first, second, { ...event(3), name: "run.finish", attributes: { index: 2 } }]))
  for (const limits of [{ maxBytes: exact }, { maxBytes: exact - 1 }, { maxCount: 2 }]) {
    const record: AgentInvocationRecord = {
      createdAt: timestamp, cursor: "1", id: "run", observationLimits: observationLimits(limits), observations: [first],
      status: "running", traceId: "trace", updatedAt: timestamp,
    }
    const expected = observations.reduce((previous, observation, index) => applyAgentInvocationStoreUpdate(previous, {
      observation, timestamp, ...(index === observations.length - 1 ? { status: "completed" as const } : {}),
    }), record)
    const input = { observations, status: "completed" as const, timestamp }
    expect(applyAgentInvocationStoreUpdate(record, input)).toEqual(expected)
    expect(applyAgentInvocationStoreUpdateWithBudget(record, input, {})).toEqual(expected)
    expect(Boolean(expected.observationsTruncated)).toBe(limits.maxBytes !== exact)
  }
})
