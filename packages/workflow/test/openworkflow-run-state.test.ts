import { afterEach, beforeEach, expect, it, vi } from "vitest"
import * as v from "valibot"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { getOpenWorkflowRuntime, resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const config = { driver: "openworkflow", sqlite: { path: ":memory:" } } as const

let failCreateUser = false

beforeEach(() => {
  resetWorkflowRuntime()
  failCreateUser = false
  setWorkflowRuntimeConfig(config)
  setWorkflowRuntimeRegistry({
    "transformed": async () => ({ default: defineWorkflow({
      schema: v.pipe(v.string(), v.transform(Number)),
      run: event => event.payload,
    }) }),
    "stamped": async () => ({ default: defineWorkflow({ run: () => ({ at: new Date(0) }) }) }),
    "onboard-user": async () => ({
      default: defineWorkflow<{ email: string }>({
        async run(event, step) {
          const user = await step.do("create-user", () => {
            if (failCreateUser) throw new Error("The user store is down.")
            return { email: event.payload.email, id: "user-1" }
          })
          return await step.do("send-welcome", () => ({ sent: true, userId: user.id }))
        },
      }),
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

it("keeps stored schema input out of public run views and uses it on restart", async () => {
  const handle = useWorkflow("transformed")
  const started = await unwrap(handle.start("42"))
  expect(started).not.toHaveProperty("payload")
  expect(await unwrap(handle.get(started.id))).not.toHaveProperty("payload")
  await runWorker()
  expect(await unwrap(handle.get(started.id))).toMatchObject({ result: 42, status: "completed" })

  expect(await unwrap(handle.restart(started.id))).toMatchObject({ id: started.id, status: "queued" })
  await runWorker()
  expect(await unwrap(handle.get(started.id))).toMatchObject({ result: 42, status: "completed" })
})

it("keeps the public id when the database retires the old key but loses the reply", async () => {
  const handle = useWorkflow("transformed")
  const { id } = await unwrap(handle.start("42", { id: "order-42" }))
  await runWorker()
  const runtime = await getOpenWorkflowRuntime(config)
  const retire = runtime.retireRunKey
  vi.spyOn(runtime, "retireRunKey").mockImplementationOnce(async (...args) => {
    await retire(...args)
    throw new Error("Connection closed")
  })

  expect(await unwrap(handle.restart(id))).toMatchObject({ id, status: "queued" })
  await runWorker()
  expect(await unwrap(handle.get(id))).toMatchObject({ id, result: 42, status: "completed" })
})

it("reads serialized Dates in a completed run's result", async () => {
  const started = await unwrap(useWorkflow("stamped").start({ at: new Date(0) }, { id: "stamped-once" }))
  await runWorker()

  const storedValue = { at: "1970-01-01T00:00:00.000Z" }
  const run = await unwrap(useWorkflow("stamped").get(started.id))
  expect(run).toMatchObject({ result: storedValue, status: "completed" })
})

it("reports the times and steps that OpenWorkflow stores", async () => {
  const startedAt = Date.now()
  const started = await unwrap(useWorkflow("onboard-user").start({ email: "ada@example.com" }))

  const queued = await unwrap(useWorkflow("onboard-user").get(started.id))
  expect(queued).toMatchObject({ status: "queued", steps: [] })
  expect(queued.createdAt).toBeInstanceOf(Date)
  expect(queued.startedAt).toBeUndefined()
  expect(queued.completedAt).toBeUndefined()

  await runWorker()

  const run = await unwrap(useWorkflow("onboard-user").get(started.id))
  expect(run.status).toBe("completed")
  expect(run.createdAt?.getTime()).toBeGreaterThanOrEqual(startedAt - 1000)
  expect(run.startedAt).toBeInstanceOf(Date)
  expect(run.completedAt).toBeInstanceOf(Date)
  expect(run.steps).toHaveLength(2)
  expect(run.steps).toEqual(expect.arrayContaining([
    expect.objectContaining({ attempt: 1, name: "create-user", status: "completed" }),
    expect.objectContaining({ attempt: 1, name: "send-welcome", status: "completed" }),
  ]))
  for (const step of run.steps ?? []) {
    expect(step.startedAt).toBeInstanceOf(Date)
    expect(step.completedAt).toBeInstanceOf(Date)
  }
})

it("reports a failed step attempt with its message, without the stack", async () => {
  failCreateUser = true
  const started = await unwrap(useWorkflow("onboard-user").start({ email: "ada@example.com" }))

  await runWorker()

  const run = await unwrap(useWorkflow("onboard-user").get(started.id))
  expect(run.steps).toEqual([
    expect.objectContaining({
      attempt: 1,
      error: { message: "The user store is down." },
      name: "create-user",
      status: "failed",
    }),
  ])
  expect(JSON.stringify(run.steps)).not.toContain(import.meta.dirname)
})
