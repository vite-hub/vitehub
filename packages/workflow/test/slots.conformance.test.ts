import { DatabaseSync } from "node:sqlite"

import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createCloudflareConcurrencyCounter } from "../src/runtime/cloudflare-concurrency-counter.ts"
import { createOpenWorkflowSlots } from "../src/runtime/openworkflow-slots.ts"

import type { CounterState } from "../src/runtime/cloudflare-concurrency-counter.ts"

const runs = ["r1", "r2", "r3"]
const workflow = "review"
const namespaceId = "ns"
const instances = "REVIEW_WORKFLOW"

type Row = "ended" | "live" | "none"
type Pc = "ask" | "body" | "done" | "failed" | "idle"

type Command =
  | { kind: "createRow", run: number }
  | { kind: "begin", run: number }
  | { kind: "acquire", run: number }
  | { kind: "release", run: number }
  | { kind: "fail", run: number }
  | { kind: "finish", run: number }
  | { kind: "cancel", run: number }

interface Store {
  acquire: (run: string, limit: number) => Promise<boolean>
  holders: () => Promise<string[]>
  release: (run: string) => Promise<void>
  setRow: (run: string, row: Row) => Promise<void>
}

const run = fc.nat({ max: runs.length - 1 })
const command: fc.Arbitrary<Command> = fc.oneof(
  fc.record({ kind: fc.constant("createRow"), run }),
  fc.record({ kind: fc.constant("begin"), run }),
  { arbitrary: fc.record({ kind: fc.constant("acquire"), run }), weight: 3 },
  fc.record({ kind: fc.constant("release"), run }),
  fc.record({ kind: fc.constant("fail"), run }),
  fc.record({ kind: fc.constant("finish"), run }),
  fc.record({ kind: fc.constant("cancel"), run }),
)

function createSqliteStore(): Store {
  const db = new DatabaseSync(":memory:")
  db.exec(`CREATE TABLE "workflow_runs" ("namespace_id" TEXT NOT NULL, "id" TEXT NOT NULL, "status" TEXT NOT NULL, PRIMARY KEY ("namespace_id", "id"))`)
  const slots = createOpenWorkflowSlots({ db }, { backend: "sqlite", namespaceId })
  return {
    acquire: async (id, limit) => await slots(workflow, id).acquire(limit),
    holders: async () => db.prepare(`SELECT name FROM sqlite_master WHERE name = 'vitehub_workflow_slots'`).get() === undefined ? [] : db.prepare(`SELECT "workflow_run_id" AS "id" FROM "vitehub_workflow_slots" ORDER BY 1`).all().map(row => String(row.id)),
    release: async id => await slots(workflow, id).release(),
    setRow: async (id, row) => {
      db.prepare(`DELETE FROM "workflow_runs" WHERE "namespace_id" = ? AND "id" = ?`).run(namespaceId, id)
      if (row !== "none") db.prepare(`INSERT INTO "workflow_runs" ("namespace_id", "id", "status") VALUES (?, ?, ?)`).run(namespaceId, id, row === "live" ? "running" : "completed")
    },
  }
}

function createCloudflareStore(): Store {
  const storage = new Map<string, unknown>()
  const statuses = new Map<string, string>()
  const state: CounterState = {
    blockConcurrencyWhile: async callback => await callback(),
    storage: {
      get: async key => storage.get(key),
      put: async (key, value) => {
        storage.set(key, value)
      },
    },
  }
  const counter = createCloudflareConcurrencyCounter(state, {
    [instances]: {
      get: async (id: string) => {
        if (!statuses.has(id)) throw new Error(`instance.not_found: ${id}`)
        return { status: async () => ({ status: statuses.get(id) }) }
      },
    },
  })
  return {
    acquire: async (id, limit) => await counter.acquire(id, limit, instances),
    holders: async () => [...(storage.get("holders") as string[] | undefined ?? [])].sort(),
    release: async id => await counter.release(id),
    setRow: async (id, row) => {
      if (row === "none") statuses.delete(id)
      else statuses.set(id, row === "live" ? "running" : "complete")
    },
  }
}

interface Model {
  pc: Map<string, Pc>
  row: Map<string, Row>
  slots: Set<string>
}

function newModel(): Model {
  return { pc: new Map(runs.map(id => [id, "idle"])), row: new Map(runs.map(id => [id, "none"])), slots: new Set() }
}

function expectedAcquire(model: Model, id: string, limit: number, lazy: boolean): { admitted: boolean, slots: Set<string> } {
  const live = (set: Set<string>) => new Set([...set].filter(holder => model.row.get(holder) === "live"))
  if (lazy) {
    if (model.slots.has(id)) return { admitted: true, slots: model.slots }
    const kept = model.slots.size < limit ? model.slots : live(model.slots)
    return kept.size < limit ? { admitted: true, slots: new Set([...kept, id]) } : { admitted: false, slots: kept }
  }
  const after = live(model.slots)
  if (after.has(id)) return { admitted: true, slots: after }
  return after.size < limit ? { admitted: true, slots: new Set([...after, id]) } : { admitted: false, slots: after }
}

async function play(store: Store, lazy: boolean, limit: number, commands: Command[]): Promise<void> {
  const model = newModel()
  for (const step of commands) {
    const id = runs[step.run]!
    const pc = model.pc.get(id)!
    const row = model.row.get(id)!
    switch (step.kind) {
      case "createRow":
        if (row !== "none") break
        model.row.set(id, "live")
        await store.setRow(id, "live")
        break
      case "begin":
        if (pc === "idle" && row === "live") model.pc.set(id, "ask")
        break
      case "acquire": {
        if (pc !== "ask") break
        const expected = expectedAcquire(model, id, limit, lazy)
        expect(await store.acquire(id, limit)).toBe(expected.admitted)
        model.slots = expected.slots
        if (expected.admitted) model.pc.set(id, "body")
        break
      }
      case "release":
        if (pc !== "body") break
        await store.release(id)
        model.slots.delete(id)
        model.pc.set(id, "done")
        break
      case "fail":
        if (pc === "body") model.pc.set(id, "failed")
        break
      case "finish":
        if (!["done", "failed"].includes(pc) || row !== "live") break
        model.row.set(id, "ended")
        await store.setRow(id, "ended")
        break
      case "cancel":
        if (row !== "live") break
        model.row.set(id, "ended")
        await store.setRow(id, "ended")
        if (["idle", "ask", "body"].includes(pc)) model.pc.set(id, "failed")
        break
    }
    const holders = await store.holders()
    expect(holders.length).toBeLessThanOrEqual(limit)
    expect(holders).toEqual([...model.slots].sort())
    for (const [holder, state] of model.pc) if (state === "body" && model.row.get(holder) === "live") expect(holders).toContain(holder)
    expect([...model.pc].filter(([, state]) => state === "body").length).toBeLessThanOrEqual(limit)
  }
}

const stores = [
  { name: "SQLite store", lazy: false, create: createSqliteStore },
  { name: "Cloudflare counter", lazy: true, create: createCloudflareStore },
]

describe("workflow concurrency slots against WorkflowSlots.tla", () => {
  for (const { name, lazy, create } of stores) {
    it(`${name} keeps holders at or under the limit, frees ended runs, and keeps live runs`, async () => {
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 1, max: 2 }), fc.array(command, { maxLength: 40 }), async (limit, commands) => {
          await play(create(), lazy, limit, commands)
        }),
        {
          ...propertyRuns(),
          examples: [[2, [
            { kind: "createRow", run: 0 },
            { kind: "begin", run: 0 },
            { kind: "acquire", run: 0 },
            { kind: "fail", run: 0 },
            { kind: "finish", run: 0 },
            { kind: "createRow", run: 1 },
            { kind: "begin", run: 1 },
            { kind: "acquire", run: 1 },
          ]]],
        },
      )
    })

    it(`${name} frees the slot of a run that ended without release`, async () => {
      const store = create()
      await store.setRow("r1", "live")
      await store.setRow("r2", "live")
      expect(await store.acquire("r1", 1)).toBe(true)
      expect(await store.acquire("r2", 1)).toBe(false)
      await store.setRow("r1", "ended")
      expect(await store.acquire("r2", 1)).toBe(true)
      expect(await store.holders()).toEqual(["r2"])
    })

    it(`${name} drops the slot of a run whose row is not visible`, async () => {
      const store = create()
      await store.setRow("r1", "live")
      expect(await store.acquire("r1", 1)).toBe(true)
      await store.setRow("r1", "none")
      expect(await store.acquire("r2", 1)).toBe(true)
      expect(await store.holders()).toEqual(["r2"])
    })
  }
})
