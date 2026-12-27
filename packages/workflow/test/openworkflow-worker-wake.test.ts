import { AsyncLocalStorage } from "node:async_hooks"
import { Worker } from "openworkflow"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import { getOpenWorkflowRuntime, resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker, startOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

import type { ResolvedWorkflowOptions } from "../src/types.ts"

const config: ResolvedWorkflowOptions = { driver: "openworkflow", sqlite: { path: ":memory:" }, worker: { concurrency: 2 } }

let finish: Array<() => void> = []
let live = 0
let mostLive = 0
const bodies = new Map<string, number>()
const received: unknown[] = []

let frozen = false
const sleeping: Array<() => void> = []

function freezeWorkerLoop(): () => number {
  const tick = vi.spyOn(Worker.prototype, "tick")
  const realSetTimeout = globalThis.setTimeout
  frozen = true
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((handler: () => void, ms?: number) => {
    if (!frozen || ms === undefined || ms < 50) return realSetTimeout(handler, ms)
    sleeping.push(handler)
    return 0 as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout)
  return () => tick.mock.calls.length
}

function thaw(): void {
  frozen = false
  for (const handler of sleeping.splice(0)) handler()
}

async function stopWorker(worker: { stop: () => Promise<void> }): Promise<void> {
  thaw()
  await worker.stop()
}

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index++) await new Promise(resolve => setImmediate(resolve))
}

beforeEach(() => {
  finish = []
  live = 0
  mostLive = 0
  bodies.clear()
  received.length = 0
  resetWorkflowRuntime()
  setWorkflowRuntimeConfig(config)
  setWorkflowRuntimeRegistry({
    held: async () => ({
      default: defineWorkflow({
        async run(event, step) {
          return await step.do("work", async () => {
            bodies.set(event.id, (bodies.get(event.id) ?? 0) + 1)
            mostLive = Math.max(mostLive, ++live)
            await new Promise<void>(resolve => finish.push(resolve))
            live--
            return event.id
          })
        },
      }),
    }),
    approval: async () => ({
      default: defineWorkflow({
        async run(_event, step) {
          received.push(await step.waitForEvent("approval", { type: "approved" }))
        },
      }),
    }),
  })
})

afterEach(async () => {
  thaw()
  vi.restoreAllMocks()
  for (const resolve of finish) resolve()
  await resetOpenWorkflowRuntime()
})

async function countClaims(): Promise<() => number> {
  const { backend } = await getOpenWorkflowRuntime(config)
  const claim = vi.spyOn(backend, "claimWorkflowRun")
  return () => claim.mock.calls.length
}

it("claims a started run without waiting for the poll", async () => {
  const ticks = freezeWorkerLoop()
  const worker = await createOpenWorkflowWorker()
  const scope = new AsyncLocalStorage<string>()
  const contexts: Array<string | undefined> = []
  const { backend } = await getOpenWorkflowRuntime(config)
  const claim = backend.claimWorkflowRun.bind(backend)
  vi.spyOn(backend, "claimWorkflowRun").mockImplementation((params) => {
    contexts.push(scope.getStore())
    return claim(params)
  })
  await scope.run("worker", () => worker.start())
  await settle()
  expect(ticks()).toBe(1)
  contexts.length = 0

  await scope.run("request", () => unwrap(useWorkflow("held").start({}, { id: "first" })))
  await settle()

  expect(bodies.get("first")).toBe(1)
  expect(ticks()).toBe(2)
  expect(contexts).toEqual(["worker", "worker"])
  finish.shift()?.()
  await stopWorker(worker)
})

it("claims the next run when a slot frees, and never runs more than the configured limit", async () => {
  const ticks = freezeWorkerLoop()
  const worker = await createOpenWorkflowWorker()
  await worker.start()
  await settle()
  await Promise.all(["a", "b", "c", "d", "e"].map(id => unwrap(useWorkflow("held").start({}, { id }))))
  await settle()
  expect(live).toBe(2)

  for (let done = 0; done < 5; done++) {
    finish.shift()?.()
    await settle()
    expect(live).toBe(Math.min(2, 4 - done))
  }

  expect(mostLive).toBe(2)
  expect([...bodies.values()]).toEqual([1, 1, 1, 1, 1])
  expect(ticks()).toBeLessThanOrEqual(1 + 5 + 5)
  await stopWorker(worker)
})

it("turns a burst of starts into a few ticks", async () => {
  const ticks = freezeWorkerLoop()
  const worker = await createOpenWorkflowWorker()
  await worker.start()
  await settle()
  const claims = await countClaims()

  await Promise.all(Array.from({ length: 200 }, (_, index) => unwrap(useWorkflow("held").start({}, { id: `run-${index}` }))))
  await settle()

  expect(live).toBe(2)
  expect(claims()).toBe(2)
  expect(ticks()).toBeLessThan(20)
  const stopped = stopWorker(worker)
  for (const resolve of finish.splice(0)) resolve()
  await stopped
})

it("does not let two ticks at once fill the same slots", async () => {
  const worker = await createOpenWorkflowWorker()
  await Promise.all(["a", "b", "c", "d", "e"].map(id => unwrap(useWorkflow("held").start({}, { id }))))
  const { backend } = await getOpenWorkflowRuntime(config)
  const claim = backend.claimWorkflowRun.bind(backend)
  vi.spyOn(backend, "claimWorkflowRun").mockImplementation(async (params) => {
    await new Promise(resolve => setTimeout(resolve, 5))
    return await claim(params)
  })

  expect(await Promise.all([worker.tick(), worker.tick(), worker.tick()])).toEqual([2, 0, 0])
  await settle()

  expect(mostLive).toBe(2)
  for (const resolve of finish.splice(0)) resolve()
  await stopWorker(worker)
})

it("waits for sibling claims when one slot fails", async () => {
  const worker = await createOpenWorkflowWorker()
  const { backend } = await getOpenWorkflowRuntime(config)
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const failure = new Error("claim failed")
  const claim = vi.spyOn(backend, "claimWorkflowRun")
    .mockRejectedValueOnce(failure)
    .mockImplementationOnce(async () => {
      await held
      return null
    })

  const first = expect(worker.tick()).rejects.toBe(failure)
  const next = worker.tick()
  await settle()
  expect(claim).toHaveBeenCalledTimes(2)
  release()
  await first
  expect(await next).toBe(0)
  expect(claim).toHaveBeenCalledTimes(4)
  await stopWorker(worker)
})

it("cancels a queued wake when the public worker stops", async () => {
  freezeWorkerLoop()
  const worker = await startOpenWorkflowWorker({ signals: false })
  await settle()
  const claims = await countClaims()
  const { wakeWorkers } = await getOpenWorkflowRuntime(config)
  expect(wakeWorkers.size).toBe(1)
  for (const wake of wakeWorkers) wake()
  const stopping = worker.stop()
  thaw()
  await stopping
  expect(claims()).toBe(0)
})

it("waits in stop() for a run that a wake is still claiming", async () => {
  freezeWorkerLoop()
  const worker = await createOpenWorkflowWorker()
  await worker.start()
  await settle()
  const { backend } = await getOpenWorkflowRuntime(config)
  const claim = backend.claimWorkflowRun.bind(backend)
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  vi.spyOn(backend, "claimWorkflowRun").mockImplementation(async (params) => {
    await held
    return await claim(params)
  })
  await unwrap(useWorkflow("held").start({}, { id: "late" }))
  await settle()

  const queuedPoll = worker.tick()
  let stopped = false
  const stopping = stopWorker(worker).then(() => { stopped = true })
  release()
  await queuedPoll
  expect(backend.claimWorkflowRun).toHaveBeenCalledTimes(2)
  await settle()
  expect(bodies.get("late")).toBe(1)
  expect(stopped).toBe(false)

  finish.shift()?.()
  await stopping
  expect(await unwrap(useWorkflow("held").get("late"))).toMatchObject({ status: "completed" })
})

it("claims a waiting run when its event arrives", async () => {
  freezeWorkerLoop()
  const worker = await createOpenWorkflowWorker()
  await worker.start()
  const run = await unwrap(useWorkflow("approval").start({}))
  await settle()
  expect(await unwrap(useWorkflow("approval").get(run.id))).toMatchObject({ status: "waiting" })

  await unwrap(useWorkflow("approval").sendEvent(run.id, { type: "approved", payload: { by: "ana" } }))
  await settle()

  expect(received).toMatchObject([{ payload: { by: "ana" } }])
  await stopWorker(worker)
})

it("leaves a worker that was not started alone", async () => {
  const worker = await createOpenWorkflowWorker()
  const claims = await countClaims()

  await unwrap(useWorkflow("held").start({}, { id: "queued" }))
  await settle()

  expect(claims()).toBe(0)
  expect(await unwrap(useWorkflow("held").get("queued"))).toMatchObject({ status: "queued" })
  await stopWorker(worker)
})

it("claims nothing for a run that starts later", async () => {
  freezeWorkerLoop()
  const worker = await createOpenWorkflowWorker()
  await worker.start()
  await settle()
  const claims = await countClaims()

  await unwrap(useWorkflow("held").start({}, { id: "later", delay: "1h" }))
  await settle()

  expect(claims()).toBe(0)
  await stopWorker(worker)
})
