import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { defineWorkflow } from "../src/definition.ts"
import { NonRetryableError } from "../src/errors.ts"
import { cancelWorkflow, getWorkflowRun, startWorkflow } from "../src/runtime/client.ts"
import { resetInlineWorkflowConcurrency, runInWorkflowPlace, setWorkflowConcurrencyRetryDelay } from "../src/runtime/concurrency.ts"
import { runWorkflowHandler, runWorkflowRootStep } from "../src/runtime/execute.ts"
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
    expect(defineWorkflow({ concurrency: 3, handler: async () => null }).concurrency).toBe(3)
  })

  it.each([0, -1, 1.5, Number.NaN, "3"])("rejects %s with a coded error", (value) => {
    expect(() => defineWorkflow({ concurrency: value as number, handler: async () => null })).toThrow(expect.objectContaining({
      code: "WORKFLOW_CONCURRENCY_INVALID",
      fix: expect.stringContaining("concurrency: 3"),
    }))
  })
})

describe("inline runs", () => {
  it("never runs more handlers at once than the limit, and runs all of them", async () => {
    const { state, work } = trackActive()
    const definition = defineWorkflow({ concurrency: 2, handler: async () => await work(20) })

    await Promise.all(Array.from({ length: 7 }, (_, index) => runWorkflowHandler({ id: `run-${index}`, name: "review", payload: undefined, provider: "cloudflare" }, definition)))

    expect(state).toEqual({ active: 0, done: 7, max: 2 })
  })

  it("frees the place of a run that fails", async () => {
    const { state, work } = trackActive()
    const definition = defineWorkflow({
      concurrency: 1,
      handler: async ({ payload }: { payload: number }) => {
        await work(5)
        if (payload === 0) throw new Error("The first review failed.")
      },
    })

    const results = await Promise.allSettled([0, 1, 2].map(payload => runWorkflowHandler({ id: `run-${payload}`, name: "review", payload, provider: "openworkflow" }, definition)))

    expect(results.map(result => result.status)).toEqual(["rejected", "fulfilled", "fulfilled"])
    expect(state.max).toBe(1)
  })

  it("counts each Workflow on its own", async () => {
    const { state, work } = trackActive()
    const definition = defineWorkflow({ concurrency: 1, handler: async () => await work(20) })

    await Promise.all(["review", "deploy"].map(name => runWorkflowHandler({ name, payload: undefined, provider: "cloudflare" }, definition)))

    expect(state.max).toBe(2)
  })
})

describe("durable runs", () => {
  function durableContext(slots: WorkflowConcurrencySlots): WorkflowProviderContext {
    return { name: "review", payload: undefined, provider: "openworkflow", slots, step: { do: async (_name, _options, run) => await run(), sleep: async () => {} } }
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
  it("never runs more handlers at once than the limit, even when the worker has free slots", async () => {
    setWorkflowConcurrencyRetryDelay(20)
    const { state, work } = trackActive()
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      review: async () => ({ default: defineWorkflow({ concurrency: 2, handler: async () => await work(60) }) }),
    })

    const runs = await Promise.all(Array.from({ length: 6 }, (_, index) => unwrap(startWorkflow("review", undefined, { id: `review-${index}` }))))
    const controller = new AbortController()
    await startOpenWorkflowWorker({ concurrency: 6, signal: controller.signal })
    try {
      await expect.poll(async () => {
        const statuses = await Promise.all(runs.map(async run => (await unwrap(getWorkflowRun("review", run.id))).status))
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
          handler: async ({ payload }) => {
            if (payload.fail) throw new NonRetryableError("The review failed.")
            return "reviewed"
          },
        }),
      }),
    })

    const failed = await unwrap(startWorkflow("review", { fail: true }, { id: "review-failed" }))
    const next = await unwrap(startWorkflow("review", { fail: false }, { id: "review-next" }))
    const controller = new AbortController()
    await startOpenWorkflowWorker({ concurrency: 2, signal: controller.signal })
    try {
      await expect.poll(async () => (await unwrap(getWorkflowRun("review", next.id))).status, { interval: 50, timeout: 15_000 }).toBe("completed")
    }
    finally {
      controller.abort()
    }
    expect((await unwrap(getWorkflowRun("review", failed.id))).status).toBe("failed")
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
          handler: async ({ payload }) => {
            started.push(payload.name)
            if (payload.name === "canceled") await gate
          },
        }),
      }),
    })

    const canceled = await unwrap(startWorkflow("review", { name: "canceled" }, { id: "review-canceled" }))
    const controller = new AbortController()
    await startOpenWorkflowWorker({ concurrency: 2, signal: controller.signal })
    try {
      await expect.poll(() => started, { interval: 20, timeout: 10_000 }).toEqual(["canceled"])
      await unwrap(cancelWorkflow("review", canceled.id))
      const next = await unwrap(startWorkflow("review", { name: "next" }, { id: "review-next" }))
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(started).toEqual(["canceled"])
      open()
      await expect.poll(async () => (await unwrap(getWorkflowRun("review", next.id))).status, { interval: 50, timeout: 15_000 }).toBe("completed")
    }
    finally {
      controller.abort()
    }
    expect(started).toEqual(["canceled", "next"])
    expect((await unwrap(getWorkflowRun("review", canceled.id))).status).toBe("cancelled")
  }, 20_000)

  it("gives the place of a canceled run that sleeps to the next run at once", async () => {
    setWorkflowConcurrencyRetryDelay(20)
    const started: string[] = []
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    const definition = defineWorkflow<{ name: string }>({
      concurrency: 1,
      handler: async ({ payload, sleep }) => {
        started.push(payload.name)
        if (payload.name === "sleeping") await sleep("1 hour")
      },
    })
    const folderWorkflow = { ...definition, rootStep: false }
    setWorkflowRuntimeRegistry({ review: async () => ({ default: folderWorkflow }) })

    const sleeping = await unwrap(startWorkflow("review", { name: "sleeping" }, { id: "review-sleeping" }))
    const controller = new AbortController()
    await startOpenWorkflowWorker({ concurrency: 2, signal: controller.signal })
    try {
      await expect.poll(() => started, { interval: 20, timeout: 10_000 }).toEqual(["sleeping"])
      await new Promise(resolve => setTimeout(resolve, 300))
      expect((await unwrap(getWorkflowRun("review", sleeping.id))).status).toBe("running")
      await unwrap(cancelWorkflow("review", sleeping.id))
      const next = await unwrap(startWorkflow("review", { name: "next" }, { id: "review-next" }))
      await expect.poll(async () => (await unwrap(getWorkflowRun("review", next.id))).status, { interval: 50, timeout: 5_000 }).toBe("completed")
    }
    finally {
      controller.abort()
    }
    expect(started).toEqual(["sleeping", "next"])
  }, 20_000)
})

describe("Vercel native runs", () => {
  it("fail with a coded error, because Vercel has no store to count runs", async () => {
    await expect(runWorkflowRootStep({ name: "review", payload: undefined, provider: "vercel" }, defineWorkflow({ concurrency: 2, handler: async () => null })))
      .rejects.toMatchObject({ code: "WORKFLOW_CONCURRENCY_VERCEL_UNSUPPORTED", fix: expect.stringContaining("Cloudflare or OpenWorkflow") })
  })
})
