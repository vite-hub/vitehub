import { afterEach, beforeEach, expect, it } from "vitest"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { getOpenWorkflowRuntime, resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const config = { driver: "openworkflow", sqlite: { path: ":memory:" } } as const
const seenIds: Array<string | undefined> = []

beforeEach(() => {
  resetWorkflowRuntime()
  seenIds.length = 0
  setWorkflowRuntimeConfig(config)
  setWorkflowRuntimeRegistry({
    checkout: async () => ({
      default: defineWorkflow<{ order: number }>({ run: async (event) => {
        seenIds.push(event.id)
        return { order: event.payload.order }
      } }),
    }),
  })
})

afterEach(async () => {
  await resetOpenWorkflowRuntime()
})

it("uses the id that the caller passes as the OpenWorkflow run id", async () => {
  const started = await unwrap(useWorkflow("checkout").start({ order: 1042 }, { id: "checkout-1042" }))
  expect(started.id).toBe("checkout-1042")

  await expect(unwrap(useWorkflow("checkout").get("checkout-1042"))).resolves.toMatchObject({ id: "checkout-1042", status: "queued" })

  const worker = await createOpenWorkflowWorker()
  await worker.tick()
  await worker.stop()

  expect(seenIds).toEqual(["checkout-1042"])
  await expect(unwrap(useWorkflow("checkout").get("checkout-1042"))).resolves.toMatchObject({ id: "checkout-1042", status: "completed" })
})

it("cancels a run by the id that the caller passes", async () => {
  await unwrap(useWorkflow("checkout").start({ order: 7 }, { id: "checkout-7" }))

  await expect(unwrap(useWorkflow("checkout").cancel("checkout-7"))).resolves.toMatchObject({ id: "checkout-7", status: "cancelled" })
})

it("returns the stored run for a second start with the same id after the OpenWorkflow idempotency window", async () => {
  const first = await unwrap(useWorkflow("checkout").start({ order: 1 }, { id: "checkout-old" }))
  const runtime = await getOpenWorkflowRuntime(config)
  const stored = await runtime.backend.listWorkflowRuns({})
  expect(stored.data).toHaveLength(1)
  const db: { prepare(sql: string): { run(...values: unknown[]): unknown } } = Reflect.get(runtime.backend, "db")
  db.prepare(`UPDATE "workflow_runs" SET "created_at" = ?`).run(new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString())

  const second = await unwrap(useWorkflow("checkout").start({ order: 2 }, { id: "checkout-old" }))

  expect(second.id).toBe(first.id)
  expect((await runtime.backend.listWorkflowRuns({})).data).toHaveLength(1)
})

it("keeps the OpenWorkflow id for runs that start without an id", async () => {
  const started = await unwrap(useWorkflow("checkout").start({ order: 3 }))

  expect(started.id).toMatch(/^[0-9a-f-]{36}$/)
  await expect(unwrap(useWorkflow("checkout").get(started.id))).resolves.toMatchObject({ id: started.id, status: "queued" })
})

it("reports unknown for an id of another Workflow", async () => {
  setWorkflowRuntimeRegistry({
    checkout: async () => ({ default: defineWorkflow({ run: async () => "ok" }) }),
    refund: async () => ({ default: defineWorkflow({ run: async () => "ok" }) }),
  })
  await unwrap(useWorkflow("refund").start(undefined, { id: "shared-1" }))

  await expect(unwrap(useWorkflow("checkout").get("shared-1"))).resolves.toEqual({ id: "shared-1", driver: "openworkflow", name: "checkout", status: "unknown" })
})

it("reuses a provider-assigned run id without redirecting inspection or cancellation", async () => {
  const first = await unwrap(useWorkflow("checkout").start({ order: 1 }))
  const second = await unwrap(useWorkflow("checkout").start({ order: 2 }, { id: first.id }))
  const runtime = await getOpenWorkflowRuntime(config)

  expect(second.id).toBe(first.id)
  expect((await runtime.backend.listWorkflowRuns({})).data).toHaveLength(1)
  await expect(unwrap(useWorkflow("checkout").get(first.id))).resolves.toMatchObject({ id: first.id, status: "queued" })
  await expect(runtime.backend.getWorkflowRun({ workflowRunId: first.id })).resolves.toMatchObject({ input: { order: 1 } })
  await expect(unwrap(useWorkflow("checkout").cancel(first.id))).resolves.toMatchObject({ id: first.id, status: "cancelled" })
  await expect(runtime.backend.getWorkflowRun({ workflowRunId: first.id })).resolves.toMatchObject({ status: "canceled" })
})
