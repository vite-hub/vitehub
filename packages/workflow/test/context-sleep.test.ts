import { setTimeout as delay } from "node:timers/promises"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { CloudflareWorkflowStep } from "../src/runtime/cloudflare-runner.ts"
import { defineWorkflow } from "../src/definition.ts"
import { useWorkflow } from "../src/runtime/client.ts"
import { runCloudflareWorkflow } from "../src/runtime/cloudflare-runner.ts"
import { resetOpenWorkflowRuntime } from "../src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"
import { unwrap } from "./unwrap.ts"

const calls: string[] = []

const nap = defineWorkflow({
  run: async (_event, step) => {
    calls.push("before")
    await step.sleep("nap", "1 second")
    calls.push("after")
    return "rested"
  },
})

const napTwice = defineWorkflow<{ until: string }>({
  run: async (event, step) => {
    calls.push("before")
    await step.sleep("first", "1 second")
    calls.push("middle")
    await step.sleepUntil("second", new Date(event.payload.until))
    calls.push("after")
    return "rested"
  },
})

beforeEach(() => {
  resetWorkflowRuntime()
  calls.length = 0
})

describe("Cloudflare", () => {
  function runOnCloudflare(definition: ReturnType<typeof defineWorkflow>, step: CloudflareWorkflowStep, payload?: unknown) {
    return runCloudflareWorkflow({
      config: { driver: "cloudflare" },
      env: {},
      event: { instanceId: "run-1", payload },
      name: "nap",
      registry: { nap: async () => ({ default: definition }) },
      step,
    })
  }

  it("rejects a duration that no provider reads the same way", async () => {
    const sleep = vi.fn(async () => {})
    for (const value of ["1 fortnight", "-1 day", "", new Date(Number.NaN)]) {
      const definition = defineWorkflow({ run: async (_event, step) => await step.sleep("nap", value as never) })
      await expect(runOnCloudflare(definition, { do: async (_name, _options, run) => await run(), sleep }), String(value)).rejects.toMatchObject({ code: "WORKFLOW_SLEEP_DURATION_INVALID" })
    }
    expect(sleep).not.toHaveBeenCalled()
  })

  it.each(["sleep", "waitForEvent"] as const)("reports the duration migration hint for numeric %s", async (method) => {
    const definition = defineWorkflow({
      async run(_event, step) {
        if (method === "sleep") await step.sleep("nap", 1500 as never)
        else await step.waitForEvent("ready", { timeout: 1500 as never })
      },
    })
    const sleep = vi.fn(async () => {})
    await expect(runOnCloudflare(definition, { do: async (_name, _options, run) => await run(), sleep })).rejects.toMatchObject({
      code: "RUNTIME_DURATION_INVALID",
      fix: expect.stringContaining('"1500ms"'),
    })
    expect(sleep).not.toHaveBeenCalled()
  })

  it("rejects a sleepUntil() argument that is not a valid Date", async () => {
    const sleepUntil = vi.fn(async () => {})
    for (const value of ["2030-01-01", 1_893_456_000_000, new Date(Number.NaN)]) {
      const definition = defineWorkflow({ run: async (_event, step) => await step.sleepUntil("nap", value as never) })
      await expect(runOnCloudflare(definition, { do: async (_name, _options, run) => await run(), sleep: async () => {}, sleepUntil }), String(value)).rejects.toMatchObject({ code: "WORKFLOW_SLEEP_DURATION_INVALID" })
    }
    expect(sleepUntil).not.toHaveBeenCalled()
  })

  it("passes each sleep to Cloudflare by name, with milliseconds, and uses sleepUntil for a date", async () => {
    const providerCalls: unknown[][] = []
    const until = "2030-01-01T00:00:00.000Z"

    await expect(runOnCloudflare(napTwice, {
      do: async (_name, _options, run) => await run(),
      sleep: async (...args) => { providerCalls.push(["sleep", ...args]) },
      sleepUntil: async (...args) => { providerCalls.push(["sleepUntil", ...args]) },
    }, { until })).resolves.toBe("rested")

    expect(providerCalls).toEqual([["sleep", "first", 1_000], ["sleepUntil", "second", new Date(until)]])
    expect(calls).toEqual(["before", "middle", "after"])
  })

  it("passes a duration string to Cloudflare as milliseconds", async () => {
    const sleep = vi.fn(async () => {})

    await runOnCloudflare(nap, { do: async (_name, _options, run) => await run(), sleep })

    expect(sleep).toHaveBeenCalledWith("nap", 1_000)
    expect(calls).toEqual(["before", "after"])
  })

  it("reads the short unit form of a duration", async () => {
    const sleep = vi.fn(async () => {})

    await runOnCloudflare(defineWorkflow({ run: async (_event, step) => await step.sleep("nap", "5s") }), { do: async (_name, _options, run) => await run(), sleep })

    expect(sleep).toHaveBeenCalledWith("nap", 5_000)
  })
})

describe("inline runs", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("splits a wait longer than the largest timer, so it does not end at once", async () => {
    vi.useFakeTimers()
    setWorkflowRuntimeConfig({ driver: "vercel" })
    setWorkflowRuntimeRegistry({ nap: async () => ({ default: defineWorkflow({ run: async (_event, step) => {
      await step.sleep("nap", "30 days")
      return "rested"
    } }) }) })
    const workflow = useWorkflow("nap")
    const started = await unwrap(workflow.start())

    await vi.advanceTimersByTimeAsync(29 * 24 * 60 * 60 * 1_000)
    await expect(unwrap(workflow.get(started.id))).resolves.toMatchObject({ status: "waiting" })
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000)
    await expect(unwrap(workflow.get(started.id))).resolves.toMatchObject({ result: "rested", status: "completed" })
  })
})

describe("OpenWorkflow (SQLite)", () => {
  beforeEach(() => {
    setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
    setWorkflowRuntimeRegistry({
      nap: async () => ({ default: nap }),
      napTwice: async () => ({ default: napTwice }),
    })
  })

  afterEach(async () => {
    await resetOpenWorkflowRuntime()
  })

  async function tick(): Promise<void> {
    const worker = await createOpenWorkflowWorker()
    await worker.tick()
    await worker.stop()
  }

  it("wakes the run after step.sleep()", async () => {
    const workflow = useWorkflow("nap")
    const started = await unwrap(workflow.start())

    await tick()
    const sleeping = await unwrap(workflow.get(started.id))
    expect(sleeping).toMatchObject({ status: "waiting", steps: [{ name: "nap", status: "running", sleepUntil: expect.any(Date) }] })

    await delay(1100)
    await tick()

    await expect(unwrap(workflow.get(started.id))).resolves.toMatchObject({
      status: "completed",
      steps: [{ name: "nap", status: "completed", sleepUntil: sleeping.steps![0]!.sleepUntil }],
    })
    expect(calls).toEqual(["before", "before", "after"])
  })

  it("sleeps until a date, and a replay does not sleep again", async () => {
    const workflow = useWorkflow("napTwice")
    const until = new Date(Date.now() + 1_500)
    const started = await unwrap(workflow.start({ until: until.toISOString() }))

    await tick()
    await delay(1_100)
    await tick()
    const sleeping = await unwrap(workflow.get(started.id))
    expect(sleeping).toMatchObject({ status: "waiting", steps: [{ name: "first", status: "completed" }, { name: "second", status: "running" }] })
    expect(Math.abs(sleeping.steps![1]!.sleepUntil!.getTime() - until.getTime())).toBeLessThan(50)

    await delay(Math.max(0, until.getTime() - Date.now()) + 100)
    await tick()

    await expect(unwrap(workflow.get(started.id))).resolves.toMatchObject({ status: "completed", result: "rested" })
    expect(calls).toEqual(["before", "before", "middle", "before", "middle", "after"])
  })
})
