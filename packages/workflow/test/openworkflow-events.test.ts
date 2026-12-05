import { afterEach, beforeEach, expect, it } from "vitest"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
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

it("rejects an event before the run waits for it", async () => {
  const run = await unwrap(useWorkflow("approval").start({ order: 1 }))
  const [error] = await useWorkflow("approval").sendEvent(run.id, { type: "approved", payload: { by: "ana" } })
  expect(error).toMatchObject({ code: "WORKFLOW_EVENT_NOT_WAITING" })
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

  const [error] = await useWorkflow("approval").sendEvent(run.id, { type: "rejected", payload: {} })

  expect(error).toMatchObject({ code: "WORKFLOW_EVENT_NOT_WAITING" })
})

it("restarts a run as a new run with the stored input", async () => {
  const first = await unwrap(useWorkflow("approval").start({ order: 4 }))
  await tick()
  const restarted = await unwrap(useWorkflow("approval").restart(first.id))

  expect(restarted.id).not.toBe(first.id)
  expect(restarted.payload).toEqual({ order: 4 })
  expect(await unwrap(useWorkflow("approval").get(first.id))).toMatchObject({ status: "cancelled" })
})

it("does not pause or resume", async () => {
  const run = await unwrap(useWorkflow("approval").start({ order: 5 }))
  const [pauseError] = await useWorkflow("approval").pause(run.id)
  const [resumeError] = await useWorkflow("approval").resume(run.id)
  expect(pauseError).toMatchObject({ code: "WORKFLOW_OPERATION_UNSUPPORTED" })
  expect(resumeError).toMatchObject({ code: "WORKFLOW_OPERATION_UNSUPPORTED" })
})
