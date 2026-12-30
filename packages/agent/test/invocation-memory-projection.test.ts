import { isDeepStrictEqual } from "node:util"
import { expect, it, vi } from "vitest"

import { applyAgentInvocationStoreUpdate, createMemoryAgentInvocationStore, observationLimits } from "../src/invocations.ts"

const timestamp = "2026-11-09T00:00:00.000Z"

it.each([{ observationNames: [] }, { observationNames: ["agent.invocation.finish"] }])("clones only selected memory observation payloads for $observationNames", async ({ observationNames }) => {
  const store = createMemoryAgentInvocationStore()
  const excluded = { body: "unrelated tool payload".repeat(1_000) }
  const selected = {
    attributes: { "usage.record": { usage: { totalTokens: 12 } } },
    name: "agent.invocation.finish",
    payload: { value: { answer: "done" }, visibility: "public" as const },
    sequence: 2,
    timestamp,
    type: "run" as const,
  }
  await store.create({
    annotations: { project: "original" },
    createdAt: timestamp,
    id: "run",
    observations: [
      { attributes: excluded, name: "agent.tool.result", sequence: 1, timestamp, type: "run" },
      selected,
    ],
    status: "completed",
    traceId: "trace",
    updatedAt: timestamp,
  })
  const clone = vi.spyOn(globalThis, "structuredClone")
  try {
    const result = await store.get("run", { observationNames })
    expect(result?.observations).toEqual(observationNames.length ? [selected] : [])
    expect(clone).not.toHaveBeenCalledWith(excluded)
    if (!result) throw new Error("Expected the stored invocation")
    result.annotations!.project = "changed"
    const observation = result.observations[0]
    if (observation?.attributes) observation.attributes["usage.record"] = { usage: { totalTokens: 99 } }
    if (observation?.payload?.visibility === "public") observation.payload.value = "changed"
    const complete = await store.get("run")
    expect(complete?.annotations).toEqual({ project: "original" })
    expect(complete?.observations).toEqual([
      { attributes: excluded, name: "agent.tool.result", sequence: 1, timestamp, type: "run" },
      selected,
    ])
    expect(await store.get("missing", { observationNames })).toBeUndefined()
  }
  finally {
    clone.mockRestore()
  }
})

function toolResult(sequence: number) {
  return { attributes: { body: `résultat ${sequence} 🎯` }, name: "agent.tool.result", sequence, timestamp, type: "run" as const }
}

const running = { createdAt: timestamp, id: "run", observations: [], status: "running" as const, traceId: "trace", updatedAt: timestamp }

it("copies previous observations only for the caller and keeps stored values private", async () => {
  const store = createMemoryAgentInvocationStore()
  await store.create(running)
  const first = toolResult(1)
  await store.update("run", { observation: first, timestamp })
  first.attributes.body = "changed input"
  const clone = vi.spyOn(globalThis, "structuredClone")
  try {
    const result = await store.update("run", { observation: toolResult(2), timestamp })
    expect(result?.observations).toEqual([toolResult(1), toolResult(2)])
    expect(clone.mock.calls.filter(([value]) => isDeepStrictEqual(value, toolResult(1).attributes))).toHaveLength(1)
    for (const observation of result!.observations) observation.attributes!.body = "changed result"
    expect((await store.get("run"))?.observations).toEqual([toolResult(1), toolResult(2)])
  }
  finally {
    clone.mockRestore()
  }
})

it.each([0, 1])("matches full UTF-8 accounting at the byte limit minus %i", async (offset) => {
  const store = createMemoryAgentInvocationStore()
  const maxBytes = new TextEncoder().encode(JSON.stringify([toolResult(1), toolResult(2)])).length - offset
  let { record } = await store.create({ ...running, observationLimits: observationLimits({ maxBytes }) })
  for (const sequence of [2, 1, 3]) {
    const input = { observation: toolResult(sequence), timestamp }
    record = applyAgentInvocationStoreUpdate(record, input)
    expect(await store.update("run", input)).toEqual(record)
    if (sequence === 1) expect(record.observations).toHaveLength(2 - offset)
  }
})
