import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { defineWorkflow } from "../src/definition.ts"
import { NonRetryableError } from "../src/errors.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { resetInlineWorkflowConcurrency, runInWorkflowPlace, setWorkflowConcurrencyRetryDelay } from "../src/runtime/concurrency.ts"
import { executeWorkflow } from "../src/runtime/execute.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { startOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

import type { WorkflowConcurrencySlots, WorkflowProviderContext } from "../src/types.ts"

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
  it("skips a run cancelled while it waits for a place and admits the next run", async () => {
    const started: string[] = []
    const definition = defineWorkflow({
      concurrency: 1,
      run: async ({ id }, step) => {
        started.push(id)
        if (id === "first") await step.waitForEvent("release")
      },
    })
    setWorkflowRuntimeRegistry({ review: async () => ({ default: definition }) })
    const review = useWorkflow("review")
    for (const id of ["first", "cancelled", "next"]) await unwrap(review.start(undefined, { id }))
    await unwrap(review.cancel("cancelled"))
    await unwrap(review.sendEvent("first", { type: "release" }))

    await expect.poll(async () => (await unwrap(review.get("next"))).status).toBe("completed")
    expect(started).toEqual(["first", "next"])
  })

  it("rejects immediately when aborted while waiting for a place without waiting for active runs", async () => {
    let markFirstStarted!: () => void
    const firstStarted = new Promise<void>(resolve => markFirstStarted = resolve)
    let releaseFirst!: () => void
    const firstRelease = new Promise<void>(resolve => releaseFirst = resolve)
    const first = runInWorkflowPlace(
      { id: "first", name: "review", payload: undefined, driver: "cloudflare" },
      1,
      async () => {
        markFirstStarted()
        await firstRelease
        return "first"
      },
    )
    await firstStarted

    const controller = new AbortController()
    const reason = new Error("The Workflow run was cancelled.")
    const run = vi.fn(async () => "second")
    const second = runInWorkflowPlace(
      { id: "second", name: "review", payload: undefined, driver: "cloudflare", signal: controller.signal },
      1,
      run,
    )

    controller.abort(reason)
    const outcome = await Promise.race([
      second.then(() => "resolved", error => error),
      new Promise(resolve => setImmediate(() => resolve("pending"))),
    ])
    expect(outcome).toBe(reason)
    expect(run).not.toHaveBeenCalled()

    releaseFirst()
    expect(await first).toBe("first")
  })

  it("never runs more runs at once than the limit, and runs all of them", async () => {
    const { state, work } = trackActive()
    const definition = defineWorkflow({ concurrency: 2, run: async () => await work(20) })

    await Promise.all(Array.from({ length: 7 }, (_, index) => executeWorkflow({ id: `run-${index}`, name: "review", payload: undefined, driver: "cloudflare" }, definition)))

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

    const results = await Promise.allSettled([0, 1, 2].map(payload => executeWorkflow({ id: `run-${payload}`, name: "review", payload, driver: "openworkflow" }, definition)))

    expect(results.map(result => result.status)).toEqual(["rejected", "fulfilled", "fulfilled"])
    expect(state.max).toBe(1)
  })

  it("counts each Workflow on its own", async () => {
    const { state, work } = trackActive()
    const definition = defineWorkflow({ concurrency: 1, run: async () => await work(20) })

    await Promise.all(["review", "deploy"].map(name => executeWorkflow({ name, payload: undefined, driver: "cloudflare" }, definition)))

    expect(state.max).toBe(2)
  })
})

describe("durable runs", () => {
  function durableContext(slots: WorkflowConcurrencySlots): WorkflowProviderContext {
    return { name: "review", payload: undefined, driver: "openworkflow", slots, step: { do: async (_name, _options, run) => await run(1), sleep: async () => {} } }
  }

  const openWorkflowParkSignal = Object.assign(new Error("SleepSignal"), { name: "SleepSignal" })

  it.each([
    ["the park signal", openWorkflowParkSignal],
    ["the error", new Error("The review failed.")],
  ])("rethrows %s of the body when the store cannot clear its mark", async (_label, thrown) => {
    const slots: WorkflowConcurrencySlots = {
      acquire: async () => true,
      enter: async () => true,
      leave: async () => {
        throw new Error("The store is down.")
      },
      release: async () => {},
    }

    await expect(runInWorkflowPlace(durableContext(slots), 1, async () => {
      throw thrown
    })).rejects.toBe(thrown)
  })

  it("asks again before the body when another run took the place", async () => {
    const calls: string[] = []
    const entered = [false, true]
    const slots: WorkflowConcurrencySlots = {
      acquire: async () => {
        calls.push("acquire")
        return true
      },
      enter: async () => {
        calls.push("enter")
        return entered.shift() ?? true
      },
      leave: async () => {
        calls.push("leave")
      },
      release: async () => {
        calls.push("release")
      },
    }

    expect(await runInWorkflowPlace(durableContext(slots), 1, async () => {
      calls.push("body")
      return "reviewed"
    })).toBe("reviewed")
    expect(calls).toEqual(["acquire", "enter", "acquire", "enter", "body", "release", "leave"])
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

  it("keeps the place of a canceled run until its body ends", async () => {
    setWorkflowConcurrencyRetryDelay(20)
    const started: string[] = []
    let open = () => {}
    const gate = new Promise<void>(resolve => open = resolve)
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      review: async () => ({
        default: defineWorkflow<{ name: string }>({
          concurrency: 1,
          run: async (event) => {
            started.push(event.payload.name)
            if (event.payload.name === "canceled") await gate
          },
        }),
      }),
    })

    const review = useWorkflow("review")
    const canceled = await unwrap(review.start({ name: "canceled" }, { id: "review-canceled" }))
    const controller = new AbortController()
    await startOpenWorkflowWorker({ concurrency: 2, signal: controller.signal })
    try {
      await expect.poll(() => started, { interval: 20, timeout: 10_000 }).toEqual(["canceled"])
      await unwrap(review.cancel(canceled.id))
      const next = await unwrap(review.start({ name: "next" }, { id: "review-next" }))
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(started).toEqual(["canceled"])
      open()
      await expect.poll(async () => (await unwrap(review.get(next.id))).status, { interval: 50, timeout: 15_000 }).toBe("completed")
    }
    finally {
      controller.abort()
    }
    expect(started).toEqual(["canceled", "next"])
    expect((await unwrap(review.get(canceled.id))).status).toBe("cancelled")
  }, 20_000)

  it("gives the place of a canceled run that sleeps to the next run at once", async () => {
    setWorkflowConcurrencyRetryDelay(20)
    const started: string[] = []
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      review: async () => ({
        default: defineWorkflow<{ name: string }>({
          concurrency: 1,
          run: async (event, step) => {
            started.push(event.payload.name)
            if (event.payload.name === "sleeping") await step.sleep("nap", "1 hour")
          },
        }),
      }),
    })

    const review = useWorkflow("review")
    const sleeping = await unwrap(review.start({ name: "sleeping" }, { id: "review-sleeping" }))
    const controller = new AbortController()
    await startOpenWorkflowWorker({ concurrency: 2, signal: controller.signal })
    try {
      await expect.poll(() => started, { interval: 20, timeout: 10_000 }).toEqual(["sleeping"])
      await new Promise(resolve => setTimeout(resolve, 300))
      expect((await unwrap(review.get(sleeping.id))).status).toBe("waiting")
      await unwrap(review.cancel(sleeping.id))
      const next = await unwrap(review.start({ name: "next" }, { id: "review-next" }))
      await expect.poll(async () => (await unwrap(review.get(next.id))).status, { interval: 50, timeout: 5_000 }).toBe("completed")
    }
    finally {
      controller.abort()
    }
    expect(started).toEqual(["sleeping", "next"])
  }, 20_000)
})
