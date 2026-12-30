import { afterEach, describe, expect, it, vi } from "vitest"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import type { AgentInvocationRecord } from "@vite-hub/agent"

import { consoleSearchExcerpt, searchConsoleInvocations } from "../src/agent/console/search.ts"
import { installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"

afterEach(() => {
  installConsoleInvocations(process.cwd(), defineAgentInvocations({ store: createMemoryAgentInvocationStore() }))
})

function makeRecord(
  id: string,
  observations: AgentInvocationRecord["observations"],
  extra: Pick<AgentInvocationRecord, "annotations" | "error" | "origin" | "threadId"> = {},
): AgentInvocationRecord {
  return {
    agentName: "worker",
    createdAt: "2026-08-23T12:00:00.000Z",
    cursor: id,
    id,
    observations,
    status: "completed",
    traceId: `trace-${id}`,
    updatedAt: "2026-08-23T12:00:00.000Z",
    ...extra,
  }
}

describe("consoleSearchExcerpt", () => {
  it("exits DFS immediately on the first matching string without visiting later observations", () => {
    let laterVisited = false
    const poisonObservation = {
      name: "agent.message",
      sequence: 2,
      timestamp: "2026-08-23T12:00:01.000Z",
      type: "run" as const,
      get attributes() {
        laterVisited = true
        return { "message.content": "second needle should never be visited" }
      },
    }
    const record = makeRecord("early-exit", [
      {
        attributes: {
          "message.content": "First observation contains the needle right here.",
          get later() {
            laterVisited = true
            return "another needle"
          },
        },
        name: "agent.message",
        sequence: 1,
        timestamp: "2026-08-23T12:00:00.000Z",
        type: "run",
      },
      poisonObservation,
    ])

    expect(consoleSearchExcerpt(record, "needle")).toBe("First observation contains the needle right here.")
    expect(laterVisited).toBe(false)
  })

  it("preserves DFS order across observations, annotations, error, origin, and threadId", () => {
    const base = makeRecord("order-check", [], {
      annotations: { note: "annotation needle" },
      error: { code: "ERR_TEST", message: "error needle" },
      origin: "origin needle",
      threadId: "thread needle",
    })
    expect(consoleSearchExcerpt(base, "needle")).toBe("annotation needle")
    expect(consoleSearchExcerpt({ ...base, annotations: undefined }, "needle")).toBe("error needle")
    expect(consoleSearchExcerpt({ ...base, annotations: undefined, error: undefined }, "needle")).toBe("origin needle")
    expect(consoleSearchExcerpt({ ...base, annotations: undefined, error: undefined, origin: undefined }, "needle")).toBe("thread needle")
  })

  it("handles circular references, boxed String objects, and null-prototype objects safely", () => {
    const cyclic: Record<string, unknown> = { label: "no match" }
    cyclic.self = cyclic
    const nullProto = Object.assign(Object.create(null), { note: "no match here" })
    const boxed = Object("boxed NEEDLE value")
    const record = makeRecord("special-values", [
      {
        attributes: { cyclic, nullProto, boxed },
        name: "agent.message",
        sequence: 1,
        timestamp: "2026-08-23T12:00:00.000Z",
        type: "run",
      },
    ])
    expect(consoleSearchExcerpt(record, "needle")).toBe("boxed NEEDLE value")
  })
})

describe("searchConsoleInvocations batching", () => {
  it("batch-fetches matching records with getMany and omits excerpt if a record disappeared", async () => {
    const store = createMemoryAgentInvocationStore()
    store.create(makeRecord("inv-1", [{
      attributes: { "message.content": "first needle hit" },
      name: "agent.message",
      sequence: 1,
      timestamp: "2026-08-23T12:00:01.000Z",
      type: "run",
    }]))
    store.create(makeRecord("inv-2", [{
      attributes: { "message.content": "second needle hit" },
      name: "agent.message",
      sequence: 1,
      timestamp: "2026-08-23T12:00:02.000Z",
      type: "run",
    }]))
    const get = vi.spyOn(store, "get")
    const getMany = vi.spyOn(store, "getMany").mockImplementation(async (ids, options) => {
      const loaded = await Promise.all(ids.filter(id => id !== "inv-1").map(id => store.get(id, options)))
      return loaded.filter((record): record is AgentInvocationRecord => record !== undefined)
    })
    const journal = defineAgentInvocations({ store })
    const journalGet = vi.spyOn(journal, "get")
    const journalGetMany = vi.spyOn(journal, "getMany")
    installConsoleInvocations(process.cwd(), journal)

    const result = await searchConsoleInvocations({ limit: 24, search: "needle" })
    expect(journalGetMany).toHaveBeenCalledTimes(1)
    expect(journalGet).not.toHaveBeenCalled()
    expect(getMany).toHaveBeenCalledTimes(1)
    expect(result.items).toEqual([
      expect.objectContaining({ id: "inv-2", excerpt: "second needle hit" }),
      expect.not.objectContaining({ excerpt: expect.anything() }),
    ])
    expect(result.items[1]?.id).toBe("inv-1")
    get.mockRestore()
  })

  it("falls back to invocations.get when getMany is absent on a custom journal", async () => {
    const store = createMemoryAgentInvocationStore()
    store.create(makeRecord("inv-fallback", [{
      attributes: { "message.content": "fallback needle hit" },
      name: "agent.message",
      sequence: 1,
      timestamp: "2026-08-23T12:00:01.000Z",
      type: "run",
    }]))
    const base = defineAgentInvocations({ store })
    const get = vi.fn((id: string) => base.get(id))
    const customJournal = { ...base, get, getMany: undefined } as unknown as typeof base
    installConsoleInvocations(process.cwd(), customJournal)

    const result = await searchConsoleInvocations({ limit: 12, search: "needle" })
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith("inv-fallback")
    expect(result.items).toEqual([expect.objectContaining({ excerpt: "fallback needle hit", id: "inv-fallback" })])
  })
})
