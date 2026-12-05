import { setTimeout as delay } from "node:timers/promises"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { defineWorkflow, useWorkflow } from "../src/index.ts"
import type { WorkflowRun } from "../src/types.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const calls: string[] = []
const caught: string[] = []
let shipAttempts = 0
let shipFailures = 0
let shipErrorName = "Error"

function order(retries: number) {
  return defineWorkflow({
    async run(_event, step) {
      await step.do("charge", () => calls.push("charge"))
      try {
        await step.do("ship", { retries: { delay: 0, limit: retries } }, () => {
          calls.push(`ship ${++shipAttempts}`)
          if (shipAttempts <= shipFailures) throw Object.assign(new Error("The carrier is down."), { name: shipErrorName })
        })
      }
      catch (error) {
        if (!(error instanceof Error)) throw error
        caught.push(`${error.name}: ${error.message}`)
        await step.do("refund", () => calls.push("refund"))
        await step.sleep("cool down", 50)
        return "refunded"
      }
      await step.do("receipt", () => calls.push("receipt"))
      return "shipped"
    },
  })
}

const sleepInTry = defineWorkflow({
  async run(_event, step) {
    try {
      await step.sleep("nap", "1 hour")
    }
    catch {}
    await step.do("receipt", () => calls.push("receipt"))
    return "woke"
  },
})

const eventInTry = defineWorkflow({
  async run(_event, step) {
    try {
      await step.waitForEvent("approval", { type: "approved" })
    }
    catch {}
    await step.do("receipt", () => calls.push("receipt"))
    return "approved"
  },
})

beforeEach(() => {
  resetWorkflowRuntime()
  calls.length = 0
  caught.length = 0
  shipAttempts = 0
  shipFailures = 0
  shipErrorName = "Error"
  setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
  setWorkflowRuntimeRegistry({
    "order": async () => ({ default: order(3) }),
    "order-once": async () => ({ default: order(1) }),
    "event-in-try": async () => ({ default: eventInTry }),
    "sleep-in-try": async () => ({ default: sleepInTry }),
  })
})

afterEach(async () => {
  vi.useRealTimers()
  await resetOpenWorkflowRuntime()
})

async function runUntilSettled(name: string, id: string, ticks = 20): Promise<WorkflowRun> {
  const worker = await createOpenWorkflowWorker()
  try {
    let run = await unwrap(useWorkflow(name).get(id))
    for (let tick = 0; tick < ticks && run.status !== "completed" && run.status !== "failed"; tick++) {
      await worker.tick()
      await delay(20)
      run = await unwrap(useWorkflow(name).get(id))
    }
    return run
  }
  finally {
    await worker.stop()
  }
}

it("retries a step before a step in the handler's catch can run", async () => {
  shipFailures = 1
  const started = await unwrap(useWorkflow("order").start({ total: 42 }))

  const run = await runUntilSettled("order", started.id)

  expect(run).toMatchObject({ result: "shipped", status: "completed" })
  expect(calls).toEqual(["charge", "ship 1", "ship 2", "receipt"])
})

it.each(["Error", "StepError"])("replays the final %s without running the step again", async (name) => {
  shipErrorName = name
  shipFailures = Number.POSITIVE_INFINITY
  const started = await unwrap(useWorkflow("order-once").start({ total: 42 }))

  const run = await runUntilSettled("order-once", started.id)

  expect(run).toMatchObject({ result: "refunded", status: "completed" })
  expect(calls).toEqual(["charge", "ship 1", "ship 2", "refund"])
  expect(caught).toEqual(["StepError: The carrier is down.", `${name}: The carrier is down.`, `${name}: The carrier is down.`])
  expect(run.steps).toEqual(expect.arrayContaining([
    expect.objectContaining({ attempt: 2, error: { message: "The carrier is down." }, name: "ship", status: "failed" }),
  ]))
})

it.each(["retry", "sleep"])("does not let a parallel %s shorten a retry delay", async (first) => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const startedAt = Date.now()
  const attempts = new Map<string, number[]>()
  setWorkflowRuntimeRegistry({ parallel: async () => ({
    default: defineWorkflow({
      async run(_event, step) {
        const outcomes = await Promise.allSettled([
          first === "sleep" ? step.sleep("nap", 100) : step.do("fast", { retries: { delay: 100, limit: 1 } }, () => attempt("fast")),
          step.do("slow", { retries: { delay: 30_000, limit: 1 } }, () => attempt("slow")),
        ])
        const slow = outcomes[1]
        if (slow.status === "rejected") throw slow.reason
        return "done"
      },
    }),
  }) })
  function attempt(name: string) {
    const times = attempts.get(name) ?? []
    times.push(Date.now() - startedAt)
    attempts.set(name, times)
    if (times.length === 1) throw new Error(name)
  }

  const started = await unwrap(useWorkflow("parallel").start({}))
  const initial = await runUntilSettled("parallel", started.id, 1)
  expect(initial.steps).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: "slow", status: "failed" }),
  ]))
  vi.setSystemTime(startedAt + 1_000)
  await runUntilSettled("parallel", started.id, 2)
  expect(attempts.get("slow")).toEqual([0])

  vi.setSystemTime(startedAt + 30_001)
  const run = await runUntilSettled("parallel", started.id, 2)
  expect(run.status).toBe("completed")
  expect(attempts.get("slow")).toEqual([0, 30_001])
})

it("keeps application output with a malformed failure marker", async () => {
  const output = { "~vitehubStepError": null, status: "shipped" }
  setWorkflowRuntimeRegistry({ order: async () => ({ default: defineWorkflow({ run: () => output }) }) })
  const started = await unwrap(useWorkflow("order").start({}))
  const run = await runUntilSettled("order", started.id)
  expect(run).toMatchObject({ result: output, status: "completed", steps: [] })
})

it("waits in sleep-in-try when the Workflow catches the sleep", async () => {
  const started = await unwrap(useWorkflow("sleep-in-try").start({}))

  const run = await runUntilSettled("sleep-in-try", started.id, 3)

  expect(run.status).toBe("running")
  expect(calls).toEqual([])
})

it.skip("waits in event-in-try when the Workflow catches the event wait (TODO(U4))", async () => {
  const started = await unwrap(useWorkflow("event-in-try").start({}))

  const run = await runUntilSettled("event-in-try", started.id, 3)

  expect(run.status).toBe("running")
  expect(calls).toEqual([])
})
