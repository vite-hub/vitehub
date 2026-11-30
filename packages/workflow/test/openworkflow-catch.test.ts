import { setTimeout as delay } from "node:timers/promises"

import { afterEach, beforeEach, expect, it } from "vitest"

import type { WorkflowDefinition, WorkflowExecutionContext, WorkflowRun } from "../src/types.ts"
import { getWorkflowRun, startWorkflow } from "../src/runtime/client.ts"
import { createWorkflowSteps } from "../src/runtime/execute.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const calls: string[] = []
const caught: string[] = []
let shipAttempts = 0
let shipFailures = 0

function orderSteps(context: WorkflowExecutionContext, retries: number) {
  return createWorkflowSteps(context, [
    { name: "01.charge.ts", run: () => calls.push("charge") },
    {
      name: "02.ship.ts",
      options: { retries: { delay: 0, limit: retries } },
      run: () => {
        calls.push(`ship ${++shipAttempts}`)
        if (shipAttempts <= shipFailures) throw new Error("The carrier is down.")
      },
    },
    { name: "03.refund.ts", run: () => calls.push("refund") },
    { name: "04.receipt.ts", run: () => calls.push("receipt") },
  ])
}

function order(retries: number): WorkflowDefinition {
  return {
    rootStep: false,
    handler: async (context) => {
      const steps = orderSteps(context, retries)
      await steps.charge!(undefined)
      try {
        await steps.ship!(undefined)
      }
      catch (error) {
        caught.push(`${(error as Error).name}: ${(error as Error).message}`)
        await steps.refund!(undefined)
        await context.sleep(50)
        return "refunded"
      }
      await steps.receipt!(undefined)
      return "shipped"
    },
  }
}

const sleepInTry: WorkflowDefinition = {
  rootStep: false,
  handler: async (context) => {
    const steps = orderSteps(context, 3)
    try {
      await context.sleep("1 hour")
    }
    catch {}
    await steps.receipt!(undefined)
    return "woke"
  },
}

const signalInTry: WorkflowDefinition = {
  rootStep: false,
  handler: async (context) => {
    const steps = orderSteps(context, 3)
    try {
      await context.createSignal().wait()
    }
    catch {}
    await steps.receipt!(undefined)
    return "approved"
  },
}

beforeEach(() => {
  resetWorkflowRuntime()
  calls.length = 0
  caught.length = 0
  shipAttempts = 0
  shipFailures = 0
  setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
  setWorkflowRuntimeRegistry({
    "order": async () => order(3),
    "order-once": async () => order(1),
    "signal-in-try": async () => signalInTry,
    "sleep-in-try": async () => sleepInTry,
  })
})

afterEach(async () => {
  await resetOpenWorkflowRuntime()
})

async function runUntilSettled(name: string, id: string, ticks = 20): Promise<WorkflowRun> {
  const worker = await createOpenWorkflowWorker()
  try {
    let run = await unwrap(getWorkflowRun(name, id))
    for (let tick = 0; tick < ticks && run.status !== "completed" && run.status !== "failed"; tick++) {
      await worker.tick()
      await delay(20)
      run = await unwrap(getWorkflowRun(name, id))
    }
    return run
  }
  finally {
    await worker.stop()
  }
}

it("retries a step before a step in the handler's catch can run", async () => {
  shipFailures = 1
  const started = await unwrap(startWorkflow("order", { total: 42 }))

  const run = await runUntilSettled("order", started.id)

  expect(run).toMatchObject({ result: "shipped", status: "completed" })
  expect(calls).toEqual(["charge", "ship 1", "ship 2", "receipt"])
})

it("gives the catch the final error on every replay, without running the step again", async () => {
  shipFailures = Number.POSITIVE_INFINITY
  const started = await unwrap(startWorkflow("order-once", { total: 42 }))

  const run = await runUntilSettled("order-once", started.id)

  expect(run).toMatchObject({ result: "refunded", status: "completed" })
  expect(calls).toEqual(["charge", "ship 1", "ship 2", "refund"])
  expect(caught).toEqual(["StepError: The carrier is down.", "Error: The carrier is down.", "Error: The carrier is down."])
  expect(run.steps).toEqual(expect.arrayContaining([
    expect.objectContaining({ attempt: 2, error: { message: "The carrier is down." }, name: "order-once/02.ship.ts", status: "failed" }),
  ]))
})

it.each([
  ["sleep-in-try", "sleep"],
  ["signal-in-try", "signal wait"],
])("waits in %s when the handler catches the %s", async (name) => {
  const started = await unwrap(startWorkflow(name, {}))

  const run = await runUntilSettled(name, started.id, 3)

  expect(run.status).toBe("running")
  expect(calls).toEqual([])
})
