import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { StandardSchemaV1, WorkflowDefinition, WorkflowRunStatus, WorkflowStepBackoff } from "../src/index.ts"
import { defineWorkflow, NonRetryableError, useWorkflow } from "../src/index.ts"
import { retryDelayMs } from "@vite-hub/runtime/grammar"
import { createMemoryWorkflowStep, executeWorkflow } from "../src/runtime/execute.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeRegistry } from "../src/runtime/state.ts"

function register(definitions: Record<string, WorkflowDefinition>): void {
  setWorkflowRuntimeRegistry(Object.fromEntries(Object.entries(definitions).map(([name, definition]) => [name, async () => definition])))
}

function schemaOf<TOutput>(parse: (value: unknown) => TOutput): StandardSchemaV1<unknown, TOutput> {
  return {
    "~standard": {
      types: undefined,
      validate(value) {
        try {
          return { value: parse(value) }
        }
        catch (error) {
          return { issues: [{ message: error instanceof Error ? error.message : "Invalid", path: ["email"] }] }
        }
      },
      vendor: "test",
      version: 1,
    },
  }
}

const emailSchema = schemaOf((value) => {
  if (typeof value !== "object" || value === null || !("email" in value) || typeof value.email !== "string") throw new Error("Expected an email.")
  return { email: value.email }
})

async function started(name: string, payload?: unknown, options?: { id?: string, delay?: Date }): Promise<string> {
  const [error, run] = await useWorkflow(name).start(payload, options)
  if (error) throw error
  return run.id
}

async function waitForStatus(name: string, id: string, statuses: WorkflowRunStatus[]) {
  return await vi.waitFor(async () => {
    const [error, run] = await useWorkflow(name).get(id)
    if (error) throw error
    if (!statuses.includes(run.status)) throw new Error(`The run is ${run.status}.`)
    return run
  }, { interval: 5, timeout: 3000 })
}

beforeEach(() => {
  resetWorkflowRuntime()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("step memo", () => {
  it("replays stored results and gives repeated names their own entry", async () => {
    const calls: string[] = []
    const definition = defineWorkflow({
      async run(_event, step) {
        const first = await step.do("send", () => {
          calls.push("send")
          return calls.length
        })
        const second = await step.do("send", () => {
          calls.push("send")
          return calls.length
        })
        const third = await step.do("send#2", () => {
          calls.push("send#2")
          return calls.length
        })
        return [first, second, third]
      },
    })
    const memo = new Map<string, unknown>()
    const context = { id: "run-1", name: "memo", payload: undefined, driver: "vercel" as const }

    expect(await executeWorkflow({ ...context, step: createMemoryWorkflowStep(memo) }, definition)).toEqual([1, 2, 3])
    expect(await executeWorkflow({ ...context, step: createMemoryWorkflowStep(memo) }, definition)).toEqual([1, 2, 3])
    expect(calls).toEqual(["send", "send", "send#2"])
    expect([...memo.keys()]).toEqual(["send", "send#2", "send##2"])
  })
})

describe("step.do() retries", () => {
  it.each([
    ["constant", [20, 20, 20]],
    ["linear", [20, 40, 60]],
    ["exponential", [20, 40, 80]],
  ] satisfies Array<[WorkflowStepBackoff, number[]]>)("waits with %s backoff", async (backoff, delays) => {
    expect(delays.map((_, index) => retryDelayMs({ backoff, delayMs: 20, limit: 3 }, index + 1))).toEqual(delays)
    const attempts: Array<{ attempt: number, at: number }> = []
    register({
      flaky: defineWorkflow({
        async run(_event, step) {
          return await step.do("flaky", { retries: { backoff, delay: "20ms", limit: 3 } }, ({ attempt }) => {
            attempts.push({ at: performance.now(), attempt })
            if (attempt <= 3) throw new Error(`Attempt ${attempt} failed.`)
            return "done"
          })
        },
      }),
    })

    const run = await waitForStatus("flaky", await started("flaky"), ["completed", "failed"])

    expect(run).toMatchObject({ result: "done", status: "completed" })
    expect(attempts.map(entry => entry.attempt)).toEqual([1, 2, 3, 4])
    const gaps = attempts.slice(1).map((entry, index) => entry.at - attempts[index]!.at)
    gaps.forEach((gap, index) => expect(gap).toBeGreaterThanOrEqual(delays[index]! - 2))
  })

  it("fails the attempt at its timeout and aborts its signal", async () => {
    let aborted = false
    register({
      slow: defineWorkflow({
        async run(_event, step) {
          await step.do("slow", { retries: { limit: 0 }, timeout: "20ms" }, async ({ signal }) => await new Promise((resolve) => {
            signal.addEventListener("abort", () => {
              aborted = true
              resolve(undefined)
            })
          }))
        },
      }),
    })

    const run = await waitForStatus("slow", await started("slow"), ["completed", "failed"])

    expect(run.status).toBe("failed")
    expect(run.error?.code).toBe("WORKFLOW_STEP_TIMEOUT")
    expect(aborted).toBe(true)
  })

  it("does not retry a NonRetryableError", async () => {
    let attempts = 0
    register({
      fatal: defineWorkflow({
        async run(_event, step) {
          await step.do("fatal", { retries: { delay: "1ms", limit: 3 } }, () => {
            attempts++
            throw new NonRetryableError("The card was declined.")
          })
        },
      }),
    })

    const run = await waitForStatus("fatal", await started("fatal"), ["completed", "failed"])

    expect(run).toMatchObject({ error: { message: "The card was declined." }, status: "failed" })
    expect(attempts).toBe(1)
  })
})

describe("sleep", () => {
  it("waits for step.sleep() and reports the run as waiting", async () => {
    register({
      nap: defineWorkflow({
        async run(_event, step) {
          const before = Date.now()
          await step.sleep("nap", "50ms")
          return Date.now() - before
        },
      }),
    })

    const id = await started("nap")
    await waitForStatus("nap", id, ["waiting"])
    const run = await waitForStatus("nap", id, ["completed"])

    expect(run.result).toBeGreaterThanOrEqual(48)
  })

  it("waits for step.sleepUntil() and returns at once for a past date", async () => {
    register({
      until: defineWorkflow({
        async run(_event, step) {
          const before = Date.now()
          await step.sleepUntil("past", new Date(before - 1000))
          const past = Date.now() - before
          await step.sleepUntil("future", new Date(Date.now() + 40))
          return { future: Date.now() - before, past }
        },
      }),
    })

    const run = await waitForStatus("until", await started("until"), ["completed"])

    expect(run.result).toMatchObject({ past: expect.any(Number) })
    const result = run.result as { future: number, past: number }
    expect(result.past).toBeLessThan(20)
    expect(result.future).toBeGreaterThanOrEqual(38)
  })
})

describe("step.waitForEvent()", () => {
  const approval = defineWorkflow({
    async run(event, step) {
      await step.sleep("settle", "30ms")
      return await step.waitForEvent("approval", { timeout: "300ms", type: "approved" })
    },
  })

  it("returns the event that sendEvent() sends", async () => {
    register({ approval })
    const id = await started("approval")
    await waitForStatus("approval", id, ["waiting"])
    await vi.waitFor(async () => {
      const [error] = await useWorkflow("approval").sendEvent(id, { payload: { by: "ana" }, type: "approved" })
      if (error) throw error
    }, { interval: 5, timeout: 1000 })

    const run = await waitForStatus("approval", id, ["completed"])

    expect(run.result).toMatchObject({ payload: { by: "ana" }, type: "approved" })
  })

  it("returns null after the timeout", async () => {
    register({ approval })
    const run = await waitForStatus("approval", await started("approval"), ["completed"])

    expect(run.result).toBeNull()
  })

  it("keeps an event that arrives before the wait", async () => {
    register({ approval })
    const id = await started("approval")
    const [ignored] = await useWorkflow("approval").sendEvent(id, { payload: 1, type: "other" })
    const [error] = await useWorkflow("approval").sendEvent(id, { payload: 2, type: "approved" })

    expect(ignored).toBeUndefined()
    expect(error).toBeUndefined()
    const run = await waitForStatus("approval", id, ["completed"])
    expect(run.result).toMatchObject({ payload: 2, type: "approved" })
  })

  it("returns WORKFLOW_RUN_NOT_FOUND for an unknown run and WORKFLOW_EVENT_NOT_WAITING for an ended run", async () => {
    register({ quick: defineWorkflow({ run: () => "ok" }) })
    const id = await started("quick")
    await waitForStatus("quick", id, ["completed"])

    const [missing] = await useWorkflow("quick").sendEvent("missing", { type: "approved" })
    const [ended] = await useWorkflow("quick").sendEvent(id, { type: "approved" })

    expect(missing?.code).toBe("WORKFLOW_RUN_NOT_FOUND")
    expect(ended?.code).toBe("WORKFLOW_EVENT_NOT_WAITING")
  })
})

describe("run control", () => {
  it("cancels a waiting run before its next step", async () => {
    const after = vi.fn()
    register({
      cancel: defineWorkflow({
        async run(_event, step) {
          await step.waitForEvent("never", { timeout: "5s" })
          await step.do("after", after)
        },
      }),
    })
    const id = await started("cancel")
    await waitForStatus("cancel", id, ["waiting"])

    const [error, run] = await useWorkflow("cancel").cancel(id)

    expect(error).toBeUndefined()
    expect(run?.status).toBe("cancelled")
    await new Promise(resolve => setTimeout(resolve, 30))
    expect((await useWorkflow("cancel").get(id))[1]?.status).toBe("cancelled")
    expect(after).not.toHaveBeenCalled()
  })

  it("pauses at the next step boundary and continues after resume()", async () => {
    const steps: string[] = []
    register({
      pause: defineWorkflow({
        async run(_event, step) {
          await step.do("a", () => steps.push("a"))
          await step.sleep("gap", "30ms")
          await step.do("b", () => steps.push("b"))
          return steps.length
        },
      }),
    })
    const id = await started("pause")
    await waitForStatus("pause", id, ["waiting"])

    const [pauseError, paused] = await useWorkflow("pause").pause(id)
    expect(pauseError).toBeUndefined()
    expect(paused?.status).toBe("paused")
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(steps).toEqual(["a"])
    expect((await useWorkflow("pause").get(id))[1]?.status).toBe("paused")

    const [resumeError] = await useWorkflow("pause").resume(id)
    expect(resumeError).toBeUndefined()
    const run = await waitForStatus("pause", id, ["completed"])
    expect(run.result).toBe(2)
    expect(steps).toEqual(["a", "b"])
  })

  it("restarts a run from the start with the same ID and payload", async () => {
    const payloads: unknown[] = []
    register({
      restart: defineWorkflow<{ n: number }>({
        async run(event, step) {
          return await step.do("record", () => payloads.push(event.payload))
        },
      }),
    })
    const id = await started("restart", { n: 1 }, { id: "restart-1" })
    await waitForStatus("restart", id, ["completed"])

    const [error, run] = await useWorkflow("restart").restart(id)

    expect(error).toBeUndefined()
    expect(run?.id).toBe("restart-1")
    const completed = await waitForStatus("restart", id, ["completed"])
    expect(completed.result).toBe(2)
    expect(payloads).toEqual([{ n: 1 }, { n: 1 }])
  })

  it("returns WORKFLOW_RUN_NOT_FOUND to pause, resume and restart for an unknown run", async () => {
    register({ quick: defineWorkflow({ run: () => "ok" }) })
    const workflow = useWorkflow("quick")

    for (const result of [await workflow.pause("missing"), await workflow.resume("missing"), await workflow.restart("missing")]) {
      expect(result[0]?.code).toBe("WORKFLOW_RUN_NOT_FOUND")
    }
  })
})

describe("start", () => {
  it("rejects a payload that fails the schema and gives run() the schema output", async () => {
    register({
      signup: defineWorkflow({
        schema: schemaOf((value) => {
          if (typeof value !== "string") throw new Error("Expected a string.")
          return { email: value.trim().toLowerCase() }
        }),
        run: event => event.payload.email,
      }),
    })

    const [error] = await useWorkflow("signup").start(42)
    expect(error?.code).toBe("WORKFLOW_PAYLOAD_INVALID")

    const run = await waitForStatus("signup", await started("signup", "  Ana@Example.com "), ["completed"])
    expect(run.result).toBe("ana@example.com")
  })

  it("starts the valid items of a batch and reports the invalid one by index", async () => {
    register({ batch: defineWorkflow({ run: event => event.payload.email, schema: emailSchema }) })

    const [error, result] = await useWorkflow("batch").startBatch([
      { payload: { email: "a@example.com" } },
      { payload: {} },
      { id: "batch-c", payload: { email: "c@example.com" } },
    ])

    expect(error).toBeUndefined()
    expect(result?.errors).toEqual([expect.objectContaining({ code: "WORKFLOW_PAYLOAD_INVALID", index: 1 })])
    expect(result?.created.map(run => run.id)).toEqual([expect.stringMatching(/^wrun/), "batch-c"])
    const run = await waitForStatus("batch", "batch-c", ["completed"])
    expect(run.result).toBe("c@example.com")
  })

  it("returns the first run for a second start with the same ID", async () => {
    const run = vi.fn(() => "once")
    register({ order: defineWorkflow({ run }) })

    expect(await started("order", undefined, { id: "order-1" })).toBe("order-1")
    expect(await started("order", undefined, { id: "order-1" })).toBe("order-1")
    await waitForStatus("order", "order-1", ["completed"])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("keeps a delayed run queued until its start time", async () => {
    const started_at: number[] = []
    register({ later: defineWorkflow({ run: () => started_at.push(Date.now()) }) })
    const before = Date.now()

    const id = await started("later", undefined, { delay: new Date(before + 50) })

    expect((await useWorkflow("later").get(id))[1]?.status).toBe("queued")
    await waitForStatus("later", id, ["completed"])
    expect(started_at[0]! - before).toBeGreaterThanOrEqual(48)
  })

  it("passes the run ID, name and start time to run()", async () => {
    register({ identity: defineWorkflow({ run: event => ({ id: event.id, name: event.name, timestamp: event.timestamp instanceof Date }) }) })

    const run = await waitForStatus("identity", await started("identity", undefined, { id: "who" }), ["completed"])

    expect(run.result).toEqual({ id: "who", name: "identity", timestamp: true })
  })
})
