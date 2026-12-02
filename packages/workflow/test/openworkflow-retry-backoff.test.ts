import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type { WorkflowDefinition, WorkflowDuration } from "../src/types.ts"
import { getWorkflowRun, startWorkflow } from "../src/runtime/client.ts"
import { createWorkflowSteps } from "../src/runtime/execute.ts"
import { getOpenWorkflowRuntime, resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const config = { driver: "openworkflow", sqlite: { path: ":memory:" } } as const
const day = 86_400_000
let attempts = 0

function failing(limit: number, delay?: WorkflowDuration): WorkflowDefinition {
  return {
    rootStep: false,
    handler: async (context) => {
      const steps = createWorkflowSteps(context, [{
        name: "01.call-service.ts",
        options: { retries: { limit, ...(delay === undefined ? {} : { delay }) } },
        run: () => {
          attempts++
          throw new Error("The service is down.")
        },
      }])
      return await steps.callService!(undefined)
    },
  }
}

beforeEach(() => {
  resetWorkflowRuntime()
  attempts = 0
  setWorkflowRuntimeConfig(config)
})

afterEach(async () => {
  vi.useRealTimers()
  await resetOpenWorkflowRuntime()
})

it.each([
  [57, undefined, 10_000],
  [58, undefined, 10_000],
  [100, undefined, 10_000],
  [3, "1000 years", 365 * day],
  [3, "10000000000000 years", 365 * day],
] satisfies [number, WorkflowDuration | undefined, number][])("waits before the first retry with limit %i and delay %s", async (limit, delay, wait) => {
  setWorkflowRuntimeRegistry({ flaky: async () => failing(limit, delay) })
  const started = await unwrap(startWorkflow("flaky", {}))
  const worker = await createOpenWorkflowWorker()
  const before = Date.now()
  try {
    for (let tick = 0; tick < 3; tick++) await worker.tick()
  }
  finally {
    await worker.stop()
  }

  expect(attempts).toBe(1)
  const run = await unwrap(getWorkflowRun("flaky", started.id))
  expect(run.status).not.toBe("failed")
  const runtime = await getOpenWorkflowRuntime(config)
  const stored = await runtime.backend.getWorkflowRun({ workflowRunId: await runtime.findRunId("flaky", run.id) ?? run.id })
  const retryAt = stored?.availableAt?.getTime() ?? 0
  expect(retryAt).toBeGreaterThanOrEqual(before + wait - 1_000)
  expect(retryAt).toBeLessThanOrEqual(Date.now() + wait)
})

it("caps later retries at 365 days and runs them when due", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const start = Date.now()
  setWorkflowRuntimeRegistry({ flaky: async () => failing(2, "200 days") })
  const started = await unwrap(startWorkflow("flaky", {}))
  const runtime = await getOpenWorkflowRuntime(config)
  const workflowRunId = await runtime.findRunId("flaky", started.id) ?? started.id

  await tickAndDrain()
  expect(attempts).toBe(1)
  expect((await runtime.backend.getWorkflowRun({ workflowRunId }))?.availableAt?.getTime()).toBe(start + 200 * day)

  vi.setSystemTime(start + 200 * day)
  await tickAndDrain()
  expect(attempts).toBe(2)
  expect((await runtime.backend.getWorkflowRun({ workflowRunId }))?.availableAt?.getTime()).toBe(start + 565 * day)

  vi.setSystemTime(start + 565 * day)
  await tickAndDrain()
  expect(attempts).toBe(3)
})

async function tickAndDrain() {
  const worker = await createOpenWorkflowWorker()
  try {
    await worker.tick()
  }
  finally {
    await worker.stop()
  }
}
