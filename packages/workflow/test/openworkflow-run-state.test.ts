import { afterEach, beforeEach, expect, it } from "vitest"

import { getWorkflowRun, startWorkflow } from "../src/runtime/client.ts"
import { createWorkflowSteps } from "../src/runtime/execute.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

let failCreateUser = false

beforeEach(() => {
  resetWorkflowRuntime()
  failCreateUser = false
  setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
  setWorkflowRuntimeRegistry({
    stamped: async () => ({ handler: () => ({ at: new Date(0) }) }),
    "onboard-user": async () => ({
      handler: async (context: Parameters<typeof createWorkflowSteps>[0] & { payload: unknown }) => {
        const steps = createWorkflowSteps(context, [
          {
            name: "01.create-user.ts",
            run: (input) => {
              if (failCreateUser) throw new Error("The user store is down.")
              return { email: (input as { email: string }).email, id: "user-1" }
            },
          },
          { name: "02.send-welcome.ts", run: input => ({ sent: true, userId: (input as { id: string }).id }) },
        ])
        let value = context.payload
        for (const step of Object.values(steps)) value = await step(value)
        return value
      },
      rootStep: false,
    }),
  })
})

afterEach(async () => {
  await resetOpenWorkflowRuntime()
})

async function runWorker(): Promise<void> {
  const worker = await createOpenWorkflowWorker()
  await worker.tick()
  await worker.stop()
}

it("reads serialized Dates in a completed run's payload and result", async () => {
  const started = await unwrap(startWorkflow("stamped", { at: new Date(0) }, { id: "stamped-once" }))
  await runWorker()

  const storedValue = { at: "1970-01-01T00:00:00.000Z" }
  const run = await unwrap(getWorkflowRun("stamped", started.id))
  expect(run).toMatchObject({ payload: storedValue, result: storedValue, status: "completed" })
})

it("reports the payload, times, and steps that OpenWorkflow stores", async () => {
  const startedAt = Date.now()
  const started = await unwrap(startWorkflow("onboard-user", { email: "ada@example.com" }))

  const queued = await unwrap(getWorkflowRun("onboard-user", started.id))
  expect(queued).toMatchObject({ payload: { email: "ada@example.com" }, status: "queued", steps: [] })
  expect(queued.createdAt).toBeInstanceOf(Date)
  expect(queued.startedAt).toBeUndefined()
  expect(queued.completedAt).toBeUndefined()

  await runWorker()

  const run = await unwrap(getWorkflowRun("onboard-user", started.id))
  expect(run).toMatchObject({ payload: { email: "ada@example.com" }, status: "completed" })
  expect(run.createdAt?.getTime()).toBeGreaterThanOrEqual(startedAt - 1000)
  expect(run.startedAt).toBeInstanceOf(Date)
  expect(run.completedAt).toBeInstanceOf(Date)
  expect(run.steps).toHaveLength(2)
  expect(run.steps).toEqual(expect.arrayContaining([
    expect.objectContaining({ attempt: 1, name: "onboard-user/01.create-user.ts", status: "completed" }),
    expect.objectContaining({ attempt: 1, name: "onboard-user/02.send-welcome.ts", status: "completed" }),
  ]))
  for (const step of run.steps ?? []) {
    expect(step.startedAt).toBeInstanceOf(Date)
    expect(step.completedAt).toBeInstanceOf(Date)
  }
})

it("reports a failed step attempt with its message, without the stack", async () => {
  failCreateUser = true
  const started = await unwrap(startWorkflow("onboard-user", { email: "ada@example.com" }))

  await runWorker()

  const run = await unwrap(getWorkflowRun("onboard-user", started.id))
  expect(run.steps).toEqual([
    expect.objectContaining({
      attempt: 1,
      error: { message: "The user store is down." },
      name: "onboard-user/01.create-user.ts",
      status: "failed",
    }),
  ])
  expect(JSON.stringify(run.steps)).not.toContain(import.meta.dirname)
})
