import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { defineWorkflow } from "../src/definition.ts"
import { NonRetryableError } from "../src/errors.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { resetInlineWorkflowConcurrency, setWorkflowConcurrencyRetryDelay } from "../src/runtime/concurrency.ts"
import { executeWorkflow } from "../src/runtime/execute.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { startOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

function trackActive() {
  const state = { active: 0, max: 0, done: 0 }
  const work = async (milliseconds: number) => {
    state.active++
    state.max = Math.max(state.max, state.active)
    try {
      await new Promise(resolve => setTimeout(resolve, milliseconds))
    }
    finally {
      state.active--
      state.done++
    }
  }
  return { state, work }
}

beforeEach(() => {
  resetWorkflowRuntime()
  resetInlineWorkflowConcurrency()
})

afterEach(async () => {
  setWorkflowConcurrencyRetryDelay(1_000, 60_000)
  await resetOpenWorkflowRuntime()
})

describe("defineWorkflow({ concurrency })", () => {
  it("accepts a whole number of 1 or more", () => {
    expect(defineWorkflow({ concurrency: 3, run: async () => null }).concurrency).toBe(3)
  })

  it.each([0, -1, 1.5, Number.NaN, "3"])("rejects %s with a coded error", (value) => {
    expect(() => defineWorkflow({ concurrency: value as number, run: async () => null })).toThrow(expect.objectContaining({
      code: "WORKFLOW_CONCURRENCY_INVALID",
      fix: expect.stringContaining("concurrency: 3"),
    }))
  })
})

describe("inline runs", () => {
  it("never runs more runs at once than the limit, and runs all of them", async () => {
    const { state, work } = trackActive()
    const definition = defineWorkflow({ concurrency: 2, run: async () => await work(20) })

    await Promise.all(Array.from({ length: 7 }, (_, index) => executeWorkflow({ id: `run-${index}`, name: "review", payload: undefined, provider: "cloudflare" }, definition)))

    expect(state).toEqual({ active: 0, done: 7, max: 2 })
  })

  it("frees the place of a run that fails", async () => {
    const { state, work } = trackActive()
    const definition = defineWorkflow({
      concurrency: 1,
      run: async (event: { payload: number }) => {
        await work(5)
        if (event.payload === 0) throw new Error("The first review failed.")
      },
    })

    const results = await Promise.allSettled([0, 1, 2].map(payload => executeWorkflow({ id: `run-${payload}`, name: "review", payload, provider: "openworkflow" }, definition)))

    expect(results.map(result => result.status)).toEqual(["rejected", "fulfilled", "fulfilled"])
    expect(state.max).toBe(1)
  })

  it("counts each Workflow on its own", async () => {
    const { state, work } = trackActive()
    const definition = defineWorkflow({ concurrency: 1, run: async () => await work(20) })

    await Promise.all(["review", "deploy"].map(name => executeWorkflow({ name, payload: undefined, provider: "cloudflare" }, definition)))

    expect(state.max).toBe(2)
  })
})

describe("OpenWorkflow runs", () => {
  it("never runs more runs at once than the limit, even when the worker has free slots", async () => {
    setWorkflowConcurrencyRetryDelay(20)
    const { state, work } = trackActive()
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      review: async () => ({ default: defineWorkflow({ concurrency: 2, run: async () => await work(60) }) }),
    })

    const review = useWorkflow("review")
    const runs = await Promise.all(Array.from({ length: 6 }, (_, index) => unwrap(review.start(undefined, { id: `review-${index}` }))))
    const controller = new AbortController()
    await startOpenWorkflowWorker({ concurrency: 6, signal: controller.signal })
    try {
      await expect.poll(async () => {
        const statuses = await Promise.all(runs.map(async run => (await unwrap(review.get(run.id))).status))
        return statuses.every(status => status === "completed")
      }, { interval: 50, timeout: 15_000 }).toBe(true)
    }
    finally {
      controller.abort()
    }

    expect(state).toEqual({ active: 0, done: 6, max: 2 })
  }, 20_000)

  it("gives the place of a failed run to the next run", async () => {
    setWorkflowConcurrencyRetryDelay(20)
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      review: async () => ({
        default: defineWorkflow<{ fail: boolean }>({
          concurrency: 1,
          run: async (event) => {
            if (event.payload.fail) throw new NonRetryableError("The review failed.")
            return "reviewed"
          },
        }),
      }),
    })

    const review = useWorkflow("review")
    const failed = await unwrap(review.start({ fail: true }, { id: "review-failed" }))
    const next = await unwrap(review.start({ fail: false }, { id: "review-next" }))
    const controller = new AbortController()
    await startOpenWorkflowWorker({ concurrency: 2, signal: controller.signal })
    try {
      await expect.poll(async () => (await unwrap(review.get(next.id))).status, { interval: 50, timeout: 15_000 }).toBe("completed")
    }
    finally {
      controller.abort()
    }
    expect((await unwrap(review.get(failed.id))).status).toBe("failed")
  }, 20_000)
})
