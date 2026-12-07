import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"

import fc from "fast-check"
import postgres from "postgres"
import { describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createCloudflareConcurrencyCounter } from "../src/runtime/cloudflare-concurrency-counter.ts"
import { runInWorkflowPlace } from "../src/runtime/concurrency.ts"
import { createOpenWorkflowSlots, slotLeaseMs } from "../src/runtime/openworkflow-slots.ts"

import type { CounterState } from "../src/runtime/cloudflare-concurrency-counter.ts"
import type { WorkflowConcurrencySlots, WorkflowProviderContext } from "../src/types.ts"

const runs = ["r1", "r2", "r3"]
const workflow = "review"
const namespaceId = "ns"
const instances = "REVIEW_WORKFLOW"

type Row = "canceled" | "ended" | "live" | "none"
type Pc = "ask" | "body" | "done" | "enter" | "failed" | "idle" | "parked"

type Command =
  | { kind: "createRow", run: number }
  | { kind: "begin", run: number }
  | { kind: "acquire", run: number }
  | { kind: "release", run: number }
  | { kind: "enter", run: number }
  | { kind: "fail", leave: boolean, run: number }
  | { kind: "park", leave: boolean, run: number }
  | { kind: "resume", run: number }
  | { kind: "retry", run: number }
  | { kind: "finish", run: number }
  | { kind: "cancel", run: number }
  | { kind: "expire", run: number }

interface Store {
  acquire: (run: string, limit: number) => Promise<boolean>
  enter: (run: string) => Promise<boolean>
  expireLease: (run: string) => Promise<void>
  holders: () => Promise<string[]>
  leave: (run: string) => Promise<void>
  release: (run: string) => Promise<void>
  setRow: (run: string, row: Row) => Promise<void>
}

const run = fc.nat({ max: runs.length - 1 })
const command: fc.Arbitrary<Command> = fc.oneof(
  fc.record({ kind: fc.constant("createRow"), run }),
  fc.record({ kind: fc.constant("begin"), run }),
  { arbitrary: fc.record({ kind: fc.constant("acquire"), run }), weight: 3 },
  fc.record({ kind: fc.constant("release"), run }),
  fc.record({ kind: fc.constant("enter"), run }),
  fc.record({ kind: fc.constant("fail"), leave: fc.boolean(), run }),
  fc.record({ kind: fc.constant("park"), leave: fc.boolean(), run }),
  fc.record({ kind: fc.constant("resume"), run }),
  fc.record({ kind: fc.constant("retry"), run }),
  fc.record({ kind: fc.constant("finish"), run }),
  fc.record({ kind: fc.constant("cancel"), run }),
  fc.record({ kind: fc.constant("expire"), run }),
)

function createSqliteStore(): Store {
  const db = new DatabaseSync(":memory:")
  db.exec(`CREATE TABLE "workflow_runs" ("namespace_id" TEXT NOT NULL, "id" TEXT NOT NULL, "status" TEXT NOT NULL, "finished_at" TEXT, PRIMARY KEY ("namespace_id", "id"))`)
  const slots = createOpenWorkflowSlots({ db }, { backend: "sqlite", namespaceId })
  return {
    acquire: async (id, limit) => await slots(workflow, id).acquire(limit),
    enter: async id => await slots(workflow, id).enter(),
    expireLease: async (id) => {
      if (db.prepare(`SELECT name FROM sqlite_master WHERE name = 'vitehub_workflow_slots'`).get() === undefined) return
      db.prepare(`UPDATE "vitehub_workflow_slots" SET "lease_until" = ? WHERE "lease_until" IS NOT NULL AND "workflow_run_id" = ?`).run(new Date(Date.now() - 1_000).toISOString(), id)
    },
    holders: async () => db.prepare(`SELECT name FROM sqlite_master WHERE name = 'vitehub_workflow_slots'`).get() === undefined ? [] : db.prepare(`SELECT "workflow_run_id" AS "id" FROM "vitehub_workflow_slots" WHERE "released_at" IS NULL ORDER BY 1`).all().map(row => String(row.id)),
    leave: async id => await slots(workflow, id).leave(),
    release: async id => await slots(workflow, id).release(),
    setRow: async (id, row) => {
      db.prepare(`DELETE FROM "workflow_runs" WHERE "namespace_id" = ? AND "id" = ?`).run(namespaceId, id)
      const status = { canceled: "canceled", ended: "completed", live: "running" } as const
      if (row !== "none") db.prepare(`INSERT INTO "workflow_runs" ("namespace_id", "id", "status", "finished_at") VALUES (?, ?, ?, ?)`).run(namespaceId, id, status[row], row === "live" ? null : new Date().toISOString())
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
    enter: async id => await counter.holds(id),
    expireLease: async () => {},
    holders: async () => [...(storage.get("holders") as string[] | undefined ?? [])].sort(),
    leave: async () => {},
    release: async id => await counter.release(id),
    setRow: async (id, row) => {
      const status = { canceled: "terminated", ended: "complete", live: "running" } as const
      if (row === "none") statuses.delete(id)
      else statuses.set(id, status[row])
    },
  }
}

interface Model {
  leased: Set<string>
  pc: Map<string, Pc>
  released: Set<string>
  row: Map<string, Row>
  slots: Set<string>
}

function newModel(): Model {
  return { leased: new Set(), released: new Set(), pc: new Map(runs.map(id => [id, "idle"])), row: new Map(runs.map(id => [id, "none"])), slots: new Set() }
}

function expectedAcquire(model: Model, id: string, limit: number, lazy: boolean): { admitted: boolean, slots: Set<string> } {
  const live = (set: Set<string>) => new Set([...set].filter(holder => model.row.get(holder) === "live"))
  if (lazy) {
    if (model.slots.has(id)) return { admitted: true, slots: model.slots }
    const kept = model.slots.size < limit ? model.slots : live(model.slots)
    return kept.size < limit ? { admitted: true, slots: new Set([...kept, id]) } : { admitted: false, slots: kept }
  }
  const after = new Set([...model.slots].filter(holder => model.row.get(holder) === "live" || (model.row.get(holder) === "canceled" && model.leased.has(holder))))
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
        const providerRefusesStep = row !== "live"
        if (providerRefusesStep) {
          model.pc.set(id, "failed")
          break
        }
        const expected = expectedAcquire(model, id, limit, lazy)
        expect(await store.acquire(id, limit)).toBe(expected.admitted)
        model.slots = expected.slots
        model.leased = new Set([...model.leased].filter(holder => expected.slots.has(holder)))
        if (expected.admitted) model.pc.set(id, "enter")
        break
      }
      case "enter": {
        if (pc !== "enter") break
        if (model.released.has(id)) {
          expect(await store.enter(id)).toBe(true)
          model.pc.set(id, "done")
          break
        }
        const held = model.slots.has(id)
        expect(await store.enter(id)).toBe(held)
        model.pc.set(id, held ? "body" : "ask")
        if (held && !lazy) model.leased.add(id)
        break
      }
      case "release":
        if (pc !== "body") break
        await store.release(id)
        model.slots.delete(id)
        model.leased.delete(id)
        model.released.add(id)
        model.pc.set(id, "done")
        break
      case "fail":
      case "park":
        if (pc !== "body") break
        model.pc.set(id, step.kind === "fail" ? "failed" : "parked")
        const leaveFailed = !step.leave
        if (leaveFailed) break
        await store.leave(id)
        model.leased.delete(id)
        break
      case "resume":
        if (pc === "parked" && row === "live") model.pc.set(id, "enter")
        break
      case "retry":
        if (["done", "failed"].includes(pc) && row === "live") model.pc.set(id, "enter")
        break
      case "finish":
        if (!["done", "failed"].includes(pc) || row !== "live") break
        model.row.set(id, "ended")
        await store.setRow(id, "ended")
        break
      case "cancel": {
        if (row !== "live") break
        const next = lazy ? "ended" : "canceled"
        model.row.set(id, next)
        await store.setRow(id, next)
        if (["idle", "ask", "parked"].includes(pc) || (["enter", "body"].includes(pc) && lazy)) model.pc.set(id, "failed")
        break
      }
      case "expire":
        if (["enter", "body"].includes(pc) || !model.leased.has(id)) break
        model.leased.delete(id)
        await store.expireLease(id)
        break
    }
    const holders = await store.holders()
    expect(holders.length).toBeLessThanOrEqual(limit)
    expect(holders).toEqual([...model.slots].sort())
    for (const [holder, state] of model.pc) if (state === "body") expect(holders).toContain(holder)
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
            { kind: "enter", run: 0 },
            { kind: "fail", leave: true, run: 0 },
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

    it(`${name} keeps holders at or under the limit when a cancel lands during a body`, async () => {
      await play(create(), lazy, 1, [
        { kind: "createRow", run: 0 },
        { kind: "begin", run: 0 },
        { kind: "acquire", run: 0 },
        { kind: "enter", run: 0 },
        { kind: "cancel", run: 0 },
        { kind: "createRow", run: 1 },
        { kind: "begin", run: 1 },
        { kind: "acquire", run: 1 },
        { kind: "fail", leave: true, run: 0 },
        { kind: "acquire", run: 1 },
      ])
    })

    it(`${name} gives the slot of a canceled run that parked to the next run at once`, async () => {
      const store = create()
      await store.setRow("r1", "live")
      await store.setRow("r2", "live")
      expect(await store.acquire("r1", 1)).toBe(true)
      expect(await store.enter("r1")).toBe(true)
      await store.leave("r1")
      await store.setRow("r1", "canceled")
      expect(await store.acquire("r2", 1)).toBe(true)
      expect(await store.holders()).toEqual(["r2"])
    })

    it(`${name} stops a run that a cancel took the slot from before its body`, async () => {
      await play(create(), lazy, 1, [
        { kind: "createRow", run: 0 },
        { kind: "begin", run: 0 },
        { kind: "acquire", run: 0 },
        { kind: "cancel", run: 0 },
        { kind: "createRow", run: 1 },
        { kind: "begin", run: 1 },
        { kind: "acquire", run: 1 },
        { kind: "enter", run: 1 },
        { kind: "enter", run: 0 },
        { kind: "acquire", run: 0 },
      ])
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

interface LeaseStore {
  cancel: (run: string) => Promise<void>
  close: () => Promise<void>
  slots: (workflow: string, run: string) => WorkflowConcurrencySlots
  passLease: () => Promise<void>
}

async function createSqliteLeaseStore(): Promise<LeaseStore> {
  vi.useFakeTimers()
  const db = new DatabaseSync(":memory:")
  db.exec(`CREATE TABLE "workflow_runs" ("namespace_id" TEXT NOT NULL, "id" TEXT NOT NULL, "status" TEXT NOT NULL, "finished_at" TEXT, PRIMARY KEY ("namespace_id", "id"))`)
  for (const id of ["r1", "r2"]) db.prepare(`INSERT INTO "workflow_runs" ("namespace_id", "id", "status") VALUES (?, ?, 'running')`).run(namespaceId, id)
  return {
    cancel: async (id) => {
      db.prepare(`UPDATE "workflow_runs" SET "status" = 'canceled', "finished_at" = ? WHERE "namespace_id" = ? AND "id" = ?`).run(new Date().toISOString(), namespaceId, id)
    },
    close: async () => {
      vi.useRealTimers()
    },
    passLease: async () => {
      await vi.advanceTimersByTimeAsync(2 * slotLeaseMs)
    },
    slots: createOpenWorkflowSlots({ db }, { backend: "sqlite", namespaceId }),
  }
}

async function createPostgresLeaseStore(url: string): Promise<LeaseStore> {
  const leaseMs = 400
  const sql = postgres(url, { max: 4, onnotice: () => {} })
  const schema = `vitehub_slots_${randomUUID().replaceAll("-", "")}`
  await sql.unsafe(`CREATE SCHEMA "${schema}"`)
  await sql.unsafe(`CREATE TABLE "${schema}"."workflow_runs" ("namespace_id" TEXT NOT NULL, "id" TEXT NOT NULL, "status" TEXT NOT NULL, "finished_at" TIMESTAMPTZ, PRIMARY KEY ("namespace_id", "id"))`)
  await sql.unsafe(`INSERT INTO "${schema}"."workflow_runs" VALUES ('${namespaceId}', 'r1', 'running', NULL), ('${namespaceId}', 'r2', 'running', NULL)`)
  return {
    cancel: async (id) => {
      await sql.unsafe(`UPDATE "${schema}"."workflow_runs" SET "status" = 'canceled', "finished_at" = now() WHERE "id" = $1`, [id])
    },
    close: async () => {
      await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`)
      await sql.end()
    },
    passLease: async () => {
      await new Promise(resolve => setTimeout(resolve, 3 * leaseMs))
    },
    slots: createOpenWorkflowSlots({ pg: sql }, { backend: "postgres", leaseMs, namespaceId, schema }),
  }
}

const postgresUrl = process.env.VITEHUB_TEST_POSTGRES_URL
const leaseStores = [
  { name: "SQLite store", create: createSqliteLeaseStore },
  ...postgresUrl ? [{ name: "Postgres store", create: async () => await createPostgresLeaseStore(postgresUrl) }] : [],
]

function durableContext(slots: WorkflowConcurrencySlots): WorkflowProviderContext {
  return { name: workflow, payload: undefined, provider: "openworkflow", slots, step: { do: async (_name, _options, run) => await run(1), sleep: async () => {} } }
}

describe("OpenWorkflow slot lease", () => {
  for (const { name, create } of leaseStores) {
    it(`${name} keeps the slot of a canceled body that still runs after the lease window`, async () => {
      const store = await create()
      try {
        let finish = () => {}
        const gate = new Promise<void>(resolve => finish = resolve)
        let started = () => {}
        const running = new Promise<void>(resolve => started = resolve)
        const first = runInWorkflowPlace(durableContext(store.slots(workflow, "r1")), 1, async () => {
          started()
          await gate
        })
        await running
        await store.cancel("r1")

        await store.passLease()
        expect(await store.slots(workflow, "r2").acquire(1)).toBe(false)

        finish()
        await first
        expect(await store.slots(workflow, "r2").acquire(1)).toBe(true)
      }
      finally {
        await store.close()
      }
    }, 10_000)

    it(`${name} gives the slot of a canceled run whose server stopped to the next run after the lease window`, async () => {
      const store = await create()
      try {
        expect(await store.slots(workflow, "r1").acquire(1)).toBe(true)
        expect(await store.slots(workflow, "r1").enter()).toBe(true)
        await store.cancel("r1")
        expect(await store.slots(workflow, "r2").acquire(1)).toBe(false)

        await store.passLease()
        expect(await store.slots(workflow, "r2").acquire(1)).toBe(true)
      }
      finally {
        await store.close()
      }
    }, 10_000)

    it(`${name} does not take a slot again when a run replays after its release step`, async () => {
      const store = await create()
      try {
        const cache = new Map<string, unknown>()
        const steps: string[] = []
        let stopAfterRelease = true
        const context: WorkflowProviderContext = {
          name: workflow,
          payload: undefined,
          provider: "openworkflow",
          slots: store.slots(workflow, "r1"),
          step: {
            do: async <TResult>(stepName: string, _options: unknown, run: (attempt: number) => Promise<TResult>): Promise<TResult> => {
              if (cache.has(stepName)) return cache.get(stepName) as TResult
              steps.push(stepName)
              const value = await run(1)
              cache.set(stepName, value)
              if (stepName === "vitehub-concurrency-release" && stopAfterRelease) throw new Error("The worker stopped.")
              return value
            },
            sleep: async (stepName) => {
              steps.push(stepName)
            },
          },
        }
        await expect(runInWorkflowPlace(context, 1, async () => "reviewed")).rejects.toThrow("The worker stopped.")
        stopAfterRelease = false
        steps.length = 0

        expect(await runInWorkflowPlace(context, 1, async () => "reviewed")).toBe("reviewed")
        expect(steps).toEqual([])
        expect(await store.slots(workflow, "r2").acquire(1)).toBe(true)
      }
      finally {
        await store.close()
      }
    }, 10_000)

    it(`${name} gives the slot of a canceled run to the next run as soon as its body fails`, async () => {
      const store = await create()
      try {
        const first = runInWorkflowPlace(durableContext(store.slots(workflow, "r1")), 1, async () => {
          await store.cancel("r1")
          throw new Error("The review failed.")
        })
        await expect(first).rejects.toThrow("The review failed.")
        expect(await store.slots(workflow, "r2").acquire(1)).toBe(true)
      }
      finally {
        await store.close()
      }
    }, 10_000)
  }
})

describe("OpenWorkflow slots table", () => {
  it("adds lease_until to a SQLite table from an older version and keeps its slots", async () => {
    const db = new DatabaseSync(":memory:")
    db.exec(`CREATE TABLE "workflow_runs" ("namespace_id" TEXT NOT NULL, "id" TEXT NOT NULL, "status" TEXT NOT NULL, "finished_at" TEXT, PRIMARY KEY ("namespace_id", "id"))`)
    db.exec(`CREATE TABLE "vitehub_workflow_slots" ("namespace_id" TEXT NOT NULL, "workflow_name" TEXT NOT NULL, "workflow_run_id" TEXT NOT NULL, "acquired_at" TEXT NOT NULL, PRIMARY KEY ("namespace_id", "workflow_name", "workflow_run_id"))`)
    db.prepare(`INSERT INTO "workflow_runs" ("namespace_id", "id", "status") VALUES (?, 'r1', 'running')`).run(namespaceId)
    db.prepare(`INSERT INTO "vitehub_workflow_slots" VALUES (?, ?, 'r1', ?)`).run(namespaceId, workflow, new Date().toISOString())
    const slots = createOpenWorkflowSlots({ db }, { backend: "sqlite", namespaceId })

    expect(await slots(workflow, "r1").enter()).toBe(true)
    expect(db.prepare(`SELECT "lease_until" IS NOT NULL AS "marked" FROM "vitehub_workflow_slots"`).get()).toEqual({ marked: 1 })
    expect(await slots(workflow, "r2").acquire(1)).toBe(false)
  })

  it.skipIf(!postgresUrl)("adds the new columns to a Postgres table from an older version, and skips ALTER TABLE when they exist", async () => {
    const sql = postgres(postgresUrl!, { connection: { lock_timeout: 2_000 }, max: 2, onnotice: () => {} })
    const locker = postgres(postgresUrl!, { max: 1, onnotice: () => {} })
    const schema = `vitehub_slots_${randomUUID().replaceAll("-", "")}`
    try {
      await sql.unsafe(`CREATE SCHEMA "${schema}"`)
      await sql.unsafe(`CREATE TABLE "${schema}"."workflow_runs" ("namespace_id" TEXT NOT NULL, "id" TEXT NOT NULL, "status" TEXT NOT NULL, "finished_at" TIMESTAMPTZ, PRIMARY KEY ("namespace_id", "id"))`)
      await sql.unsafe(`CREATE TABLE "${schema}"."vitehub_workflow_slots" ("namespace_id" TEXT NOT NULL, "workflow_name" TEXT NOT NULL, "workflow_run_id" TEXT NOT NULL, "acquired_at" TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY ("namespace_id", "workflow_name", "workflow_run_id"))`)
      await sql.unsafe(`INSERT INTO "${schema}"."workflow_runs" VALUES ('${namespaceId}', 'r1', 'running', NULL)`)
      await sql.unsafe(`INSERT INTO "${schema}"."vitehub_workflow_slots" VALUES ('${namespaceId}', '${workflow}', 'r1', now())`)

      const slots = createOpenWorkflowSlots({ pg: sql }, { backend: "postgres", namespaceId, schema })
      expect(await slots(workflow, "r1").enter()).toBe(true)
      expect(await slots(workflow, "r2").acquire(1)).toBe(false)

      let unlock = () => {}
      const unlocked = new Promise<void>(resolve => unlock = resolve)
      let locked = () => {}
      const lockTaken = new Promise<void>(resolve => locked = resolve)
      const holding = locker.begin(async (tx) => {
        await tx.unsafe(`LOCK TABLE "${schema}"."vitehub_workflow_slots" IN ROW EXCLUSIVE MODE`)
        locked()
        await unlocked
      })
      await lockTaken
      try {
        const restarted = createOpenWorkflowSlots({ pg: sql }, { backend: "postgres", namespaceId, schema })
        expect(await restarted(workflow, "r1").enter()).toBe(true)
      }
      finally {
        unlock()
        await holding
      }
    }
    finally {
      await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      await Promise.all([sql.end(), locker.end()])
    }
  }, 20_000)
})
