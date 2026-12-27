import { DatabaseSync } from "node:sqlite"
import { afterEach, beforeEach, expect, it } from "vitest"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { createOpenWorkflowEventInbox } from "../src/runtime/openworkflow-events.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const received: unknown[] = []

beforeEach(() => {
  resetWorkflowRuntime()
  received.length = 0
  setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
  setWorkflowRuntimeRegistry({
    approval: async () => ({
      default: defineWorkflow<{ order: number }>({
        async run(event, step) {
          const approval = await step.waitForEvent<{ by: string }>("approval", { type: "approved" })
          received.push(approval)
          return await step.do("ship", () => ({ order: event.payload.order }))
        },
      }),
    }),
  })
})

afterEach(async () => {
  await resetOpenWorkflowRuntime()
})

async function tick(times = 1) {
  const worker = await createOpenWorkflowWorker()
  try {
    for (let index = 0; index < times; index++) await worker.tick()
  }
  finally {
    await worker.stop()
  }
}

it("reports the capabilities OpenWorkflow supports", () => {
  expect(useWorkflow("approval").capabilities).toMatchObject({ cancel: true, pause: false, restart: true, resume: false, sendEvent: true })
})

it("keeps an event that comes before the run waits", async () => {
  const run = await unwrap(useWorkflow("approval").start({ order: 1 }))
  await unwrap(useWorkflow("approval").sendEvent(run.id, { type: "approved", payload: { by: "ana" } }))
  await tick(2)

  expect(await unwrap(useWorkflow("approval").get(run.id))).toMatchObject({ result: { order: 1 }, status: "completed" })
  expect(received).toMatchObject([{ payload: { by: "ana" }, type: "approved" }])
  const { steps } = await unwrap(useWorkflow("approval").get(run.id))
  expect(steps?.map(step => step.name)).toEqual(["ship"])
})

it("keeps an event of another type until a wait takes that type", async () => {
  const run = await unwrap(useWorkflow("approval").start({ order: 6 }))
  await unwrap(useWorkflow("approval").sendEvent(run.id, { type: "rejected", payload: {} }))
  await tick()
  expect(await unwrap(useWorkflow("approval").get(run.id))).toMatchObject({ status: "waiting" })

  await unwrap(useWorkflow("approval").sendEvent(run.id, { type: "approved", payload: { by: "ana" } }))
  await tick(2)

  expect(await unwrap(useWorkflow("approval").get(run.id))).toMatchObject({ status: "completed" })
  expect(received).toMatchObject([{ payload: { by: "ana" }, type: "approved" }])
})

it("takes one kept event for each wait, and a replay takes no second one", async () => {
  setWorkflowRuntimeRegistry({
    twice: async () => ({
      default: defineWorkflow({
        async run(_event, step) {
          const first = await step.waitForEvent<{ n: number }>("first", { type: "tick" })
          await step.sleep("pause", "10ms")
          const second = await step.waitForEvent<{ n: number }>("second", { type: "tick" })
          return { first: first?.payload.n, second: second?.payload.n }
        },
      }),
    }),
  })
  const run = await unwrap(useWorkflow("twice").start({}))
  await unwrap(useWorkflow("twice").sendEvent(run.id, { type: "tick", payload: { n: 1 } }))
  await unwrap(useWorkflow("twice").sendEvent(run.id, { type: "tick", payload: { n: 2 } }))
  await tick(1)
  await new Promise(resolve => setTimeout(resolve, 30))
  await tick(4)

  expect(await unwrap(useWorkflow("twice").get(run.id))).toMatchObject({ result: { first: 1, second: 2 }, status: "completed" })
})

it("wakes a waiting run with the event", async () => {
  const run = await unwrap(useWorkflow("approval").start({ order: 2 }))
  await tick()
  expect(await unwrap(useWorkflow("approval").get(run.id))).toMatchObject({ status: "waiting" })

  await unwrap(useWorkflow("approval").sendEvent(run.id, { type: "approved", payload: { by: "ana" } }))
  await tick(2)

  expect(await unwrap(useWorkflow("approval").get(run.id))).toMatchObject({ result: { order: 2 }, status: "completed" })
  expect(received).toMatchObject([{ payload: { by: "ana" }, type: "approved" }])
})

it("does not wake a run with an event of another type", async () => {
  const run = await unwrap(useWorkflow("approval").start({ order: 3 }))
  await tick()

  await unwrap(useWorkflow("approval").sendEvent(run.id, { type: "rejected", payload: {} }))
  await tick(2)

  expect(await unwrap(useWorkflow("approval").get(run.id))).toMatchObject({ status: "waiting" })
})

it("rejects an event for a run that ended", async () => {
  const run = await unwrap(useWorkflow("approval").start({ order: 7 }))
  await unwrap(useWorkflow("approval").cancel(run.id))
  const [error] = await useWorkflow("approval").sendEvent(run.id, { type: "approved", payload: {} })
  expect(error).toMatchObject({ code: "WORKFLOW_EVENT_NOT_WAITING" })
})

it("restarts a run as a new run with the stored input, and the same id reaches the new run", async () => {
  const first = await unwrap(useWorkflow("approval").start({ order: 4 }))
  await tick()
  const restarted = await unwrap(useWorkflow("approval").restart(first.id))

  expect(restarted.id).toBe(first.id)
  expect(await unwrap(useWorkflow("approval").get(first.id))).toMatchObject({ status: "queued" })
  await unwrap(useWorkflow("approval").sendEvent(first.id, { type: "approved", payload: { by: "ana" } }))
  await tick(2)
  expect(await unwrap(useWorkflow("approval").get(first.id))).toMatchObject({ result: { order: 4 }, status: "completed" })
})

it("does not pause or resume", async () => {
  const run = await unwrap(useWorkflow("approval").start({ order: 5 }))
  const [pauseError] = await useWorkflow("approval").pause(run.id)
  const [resumeError] = await useWorkflow("approval").resume(run.id)
  expect(pauseError).toMatchObject({ code: "WORKFLOW_OPERATION_UNSUPPORTED" })
  expect(resumeError).toMatchObject({ code: "WORKFLOW_OPERATION_UNSUPPORTED" })
})

it("indexes workflow events by (namespace_id, workflow_run_id, type, id)", async () => {
  const db = new DatabaseSync(":memory:")
  const inbox = createOpenWorkflowEventInbox({ db }, { backend: "sqlite", namespaceId: "default" })
  await inbox.put("run-1", "other", '{"n":1}')
  await inbox.put("run-1", "approved", '{"n":2}')

  const plan = db.prepare(`EXPLAIN QUERY PLAN DELETE FROM "vitehub_workflow_events" WHERE "id" = (SELECT "id" FROM "vitehub_workflow_events" WHERE "namespace_id" = ? AND "workflow_run_id" = ? AND "type" = ? ORDER BY "id" LIMIT 1) RETURNING "data"`).all("default", "run-1", "approved").map(row => String(row.detail))
  expect(plan.some(detail => detail.includes("vitehub_workflow_events_run_type"))).toBe(true)
  expect(await inbox.take("run-1", "approved")).toBe('{"n":2}')
})

it("keeps a later event when a sender discards an event already taken", async () => {
  const db = new DatabaseSync(":memory:")
  const inbox = createOpenWorkflowEventInbox({ db }, { backend: "sqlite", namespaceId: "default" })
  const id = await inbox.put("run-1", "approved", '{"n":1}')
  expect(await inbox.take("run-1", "approved")).toBe('{"n":1}')
  await inbox.put("run-1", "other", '{"n":2}')
  await inbox.discard("run-1", id)
  expect(await inbox.take("run-1", "other")).toBe('{"n":2}')
})
