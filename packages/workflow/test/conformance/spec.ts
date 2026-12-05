import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { defineWorkflow, NonRetryableError } from "../../src/index.ts"
import type { ConformanceHandle, ConformanceHost, ConformanceRun, ConformanceStatus } from "./host.ts"
import { countStep, probe, resetProbe } from "./probe.ts"

const TEST_TIMEOUT = 30_000
const WAIT_MS = 20_000

function schemaOf<TOutput>(parse: (value: unknown) => TOutput) {
  return {
    "~standard": {
      version: 1 as const,
      vendor: "conformance",
      types: undefined as unknown as { input: unknown, output: TOutput },
      validate(value: unknown): { value: TOutput } | { issues: { message: string }[] } {
        try {
          return { value: parse(value) }
        }
        catch (error) {
          return { issues: [{ message: error instanceof Error ? error.message : "Invalid payload." }] }
        }
      },
    },
  }
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) throw new Error("Expected an object.")
  return Object.fromEntries(Object.entries(value))
}

const anyPayload = schemaOf(record)
const emailPayload = schemaOf((value) => {
  const input = record(value)
  if (typeof input.email !== "string" || !input.email.includes("@")) throw new Error("email must be an address")
  if (typeof input.at !== "string") throw new Error("at must be a string")
  const at = new Date(input.at)
  if (Number.isNaN(at.getTime())) throw new Error("at must be a date")
  return { email: input.email, at }
})
const untilPayload = schemaOf((value) => {
  const input = record(value)
  if (typeof input.at !== "number") throw new Error("at must be a number")
  return { at: input.at }
})

const fast = { retries: { limit: 0, delay: "1 second" } } as const

function definitions() {
  return {
    memo: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        probe.runStarts.memo = (probe.runStarts.memo ?? 0) + 1
        const a = await step.do("a", async () => {
          countStep("a")
          return "A"
        })
        await step.sleep("pause", "1 second")
        const b = await step.do("b", async () => {
          countStep("b")
          return "B"
        })
        return { a, b }
      },
    }),
    loop: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const seen: number[] = []
        for (let index = 0; index < 3; index++) {
          seen.push(await step.do("item", async () => {
            countStep("item")
            return index
          }))
        }
        return { seen }
      },
    }),
    retryConstant: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        return await step.do("flaky", { retries: { limit: 2, delay: "1 second", backoff: "constant" } }, async ({ attempt }) => {
          countStep("flaky", attempt)
          if (attempt < 3) throw new Error(`try ${attempt}`)
          return attempt
        })
      },
    }),
    retryExponential: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        return await step.do("flaky", { retries: { limit: 2, delay: "1 second", backoff: "exponential" } }, async ({ attempt }) => {
          countStep("flaky", attempt)
          if (attempt < 3) throw new Error(`try ${attempt}`)
          return attempt
        })
      },
    }),
    retryLinear: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        return await step.do("flaky", { retries: { limit: 2, delay: "1 second", backoff: "linear" } }, async ({ attempt }) => {
          countStep("flaky", attempt)
          if (attempt < 3) throw new Error(`try ${attempt}`)
          return attempt
        })
      },
    }),
    retryExhausted: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("always", { retries: { limit: 1, delay: "1 second", backoff: "constant" } }, async ({ attempt }) => {
          countStep("always", attempt)
          throw new Error("still broken")
        })
      },
    }),
    timeout: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("slow", { ...fast, timeout: "1 second" }, async ({ signal }) => {
          countStep("slow")
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve()
            signal.addEventListener("abort", () => resolve(), { once: true })
          })
          if (signal.aborted) probe.aborted.push("slow")
          throw new Error("aborted by timeout")
        })
      },
    }),
    nonRetryable: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("fatal", { retries: { limit: 3, delay: "1 second", backoff: "constant" } }, async ({ attempt }) => {
          countStep("fatal", attempt)
          throw new NonRetryableError("do not retry me")
        })
      },
    }),
    sleeper: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.sleep("nap", "1 second")
        return "awake"
      },
    }),
    sleepUntiler: defineWorkflow({
      schema: untilPayload,
      async run(event, step) {
        await step.sleepUntil("until", new Date(event.payload.at))
        return "awake"
      },
    }),
    waiter: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const approval = await step.waitForEvent<{ by: string }>("approval", { type: "approved", timeout: "10 seconds" })
        return { by: approval?.payload.by ?? null }
      },
    }),
    waiterTimeout: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        const approval = await step.waitForEvent<{ by: string }>("approval", { type: "approved", timeout: "1 second" })
        return { by: approval?.payload.by ?? null, timedOut: approval === null }
      },
    }),
    earlyWaiter: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.sleep("before", "1 second")
        const approval = await step.waitForEvent<{ by: string }>("approval", { type: "approved", timeout: "3 seconds" })
        return { by: approval?.payload.by ?? null }
      },
    }),
    longSleeper: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.sleep("long", "1 hour")
        return "late"
      },
    }),
    pausable: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("first", async () => {
          countStep("first")
        })
        await step.sleep("gap", "3 seconds")
        await step.do("second", async () => {
          countStep("second")
        })
        return "done"
      },
    }),
    counted: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        probe.runStarts.counted = (probe.runStarts.counted ?? 0) + 1
        await step.do("count", async () => {
          countStep("count")
        })
        return "counted"
      },
    }),
    typed: defineWorkflow({
      schema: emailPayload,
      async run(event, step) {
        const { at } = event.payload
        return await step.do("read", async () => ({ isDate: at instanceof Date, iso: at.toISOString() }))
      },
    }),
    failing: defineWorkflow({
      schema: anyPayload,
      async run(_event, step) {
        await step.do("boom", fast, async () => {
          throw new NonRetryableError("exploded")
        })
      },
    }),
  }
}

export function defineConformanceSuite(host: ConformanceHost): void {
  const { capabilities } = host
  const done: ConformanceStatus[] = ["completed", "failed", "cancelled"]

  async function started(handle: ConformanceHandle, payload: unknown = {}, options?: { id?: string, delay?: string }): Promise<ConformanceRun> {
    const [error, run] = await handle.start(payload, options)
    expect(error).toBeUndefined()
    if (!run) throw new Error("start() returned no run")
    return run
  }

  async function finish(name: string, payload: unknown = {}, options?: { id?: string, delay?: string }): Promise<ConformanceRun> {
    const run = await started(host.workflow(name), payload, options)
    return await host.waitFor(name, run.id, done, WAIT_MS)
  }

  async function sendWhenWaiting(handle: ConformanceHandle, id: string, event: { type: string, payload?: unknown }): Promise<void> {
    const deadline = Date.now() + WAIT_MS
    for (;;) {
      const [error] = await handle.sendEvent(id, event)
      if (!error) return
      if (error.code !== "WORKFLOW_EVENT_NOT_WAITING" || Date.now() > deadline) throw new Error(`sendEvent failed: ${error.code} ${error.message}`)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }

  async function advance(ms: number): Promise<void> {
    await host.clock?.advance(ms)
  }

  describe(`workflow conformance: ${host.name}`, () => {
    beforeAll(async () => {
      await host.setup(definitions())
    }, TEST_TIMEOUT)
    afterAll(async () => {
      await host.teardown()
    })
    beforeEach(() => {
      resetProbe()
    })

    describe("handle", () => {
      it("reports the capabilities of the host", () => {
        const handle = host.workflow("memo")
        expect(handle.capabilities).toMatchObject({
          pause: capabilities.pause,
          restart: capabilities.restart,
          customId: capabilities.customId,
          concurrency: capabilities.concurrency,
        })
      })

      it("returns status unknown for an id that never ran", async () => {
        const [error, run] = await host.workflow("memo").get("conformance-never-started")
        expect(error).toBeUndefined()
        expect(run?.status).toBe("unknown")
      })

      it("reports id, status and result of a completed run", async () => {
        const run = await finish("sleeper")
        expect(run).toMatchObject({ status: "completed", result: "awake" })
        expect(typeof run.id).toBe("string")
        expect(run.error).toBeUndefined()
      })

      it("reports name and message of a failed run", async () => {
        const run = await finish("failing")
        expect(run.status).toBe("failed")
        expect(run.error).toMatchObject({ name: "NonRetryableError", message: "exploded" })
        expect(run.result).toBeUndefined()
      })
    })

    describe("steps", () => {
      it("runs a step once and replays it from memory", async () => {
        const run = await finish("memo")
        expect(run).toMatchObject({ status: "completed", result: { a: "A", b: "B" } })
        expect(probe.stepRuns).toEqual({ a: 1, b: 1 })
        expect(probe.runStarts.memo).toBeGreaterThanOrEqual(1)
      }, TEST_TIMEOUT)

      it("keeps each step of a loop that reuses one name", async () => {
        const run = await finish("loop")
        expect(run).toMatchObject({ status: "completed", result: { seen: [0, 1, 2] } })
        expect(probe.stepRuns.item).toBe(3)
      }, TEST_TIMEOUT)

      it("retries with a constant delay and counts the attempts", async () => {
        const run = await finish("retryConstant")
        expect(run).toMatchObject({ status: "completed", result: 3 })
        expect(probe.attempts.flaky).toEqual([1, 2, 3])
      }, TEST_TIMEOUT)

      it("retries with exponential backoff and counts the attempts", async () => {
        const run = await finish("retryExponential")
        expect(run).toMatchObject({ status: "completed", result: 3 })
        expect(probe.attempts.flaky).toEqual([1, 2, 3])
      }, TEST_TIMEOUT)

      it.runIf(capabilities.backoffs.includes("linear"))("retries with linear backoff and counts the attempts", async () => {
        const run = await finish("retryLinear")
        expect(run).toMatchObject({ status: "completed", result: 3 })
        expect(probe.attempts.flaky).toEqual([1, 2, 3])
      }, TEST_TIMEOUT)

      it("fails the run after the retry limit", async () => {
        const run = await finish("retryExhausted")
        expect(run.status).toBe("failed")
        expect(run.error?.message).toContain("still broken")
        expect(probe.attempts.always).toEqual([1, 2])
      }, TEST_TIMEOUT)

      it("aborts the signal of a step at the timeout", async () => {
        const run = await finish("timeout")
        expect(run.status).toBe("failed")
        expect(probe.aborted).toEqual(["slow"])
      }, TEST_TIMEOUT)

      it("fails the run at once on NonRetryableError", async () => {
        const run = await finish("nonRetryable")
        expect(run.status).toBe("failed")
        expect(run.error).toMatchObject({ name: "NonRetryableError", message: "do not retry me" })
        expect(probe.attempts.fatal).toEqual([1])
      }, TEST_TIMEOUT)
    })

    describe("sleep", () => {
      it("waits in step.sleep and then completes", async () => {
        const handle = host.workflow("sleeper")
        const run = await started(handle)
        if (capabilities.observeWaiting) {
          const waiting = await host.waitFor("sleeper", run.id, ["waiting", ...done], WAIT_MS)
          expect(waiting.status).toBe("waiting")
        }
        await advance(1000)
        const result = await host.waitFor("sleeper", run.id, done, WAIT_MS)
        expect(result).toMatchObject({ status: "completed", result: "awake" })
      }, TEST_TIMEOUT)

      it("waits in step.sleepUntil and then completes", async () => {
        const handle = host.workflow("sleepUntiler")
        const run = await started(handle, { at: Date.now() + 1500 })
        if (capabilities.observeWaiting) {
          const waiting = await host.waitFor("sleepUntiler", run.id, ["waiting", ...done], WAIT_MS)
          expect(waiting.status).toBe("waiting")
        }
        await advance(1500)
        const result = await host.waitFor("sleepUntiler", run.id, done, WAIT_MS)
        expect(result).toMatchObject({ status: "completed", result: "awake" })
      }, TEST_TIMEOUT)
    })

    describe("events", () => {
      it("returns the event that arrives while the run waits", async () => {
        const handle = host.workflow("waiter")
        const run = await started(handle)
        await sendWhenWaiting(handle, run.id, { type: "approved", payload: { by: "maxi" } })
        const result = await host.waitFor("waiter", run.id, done, WAIT_MS)
        expect(result).toMatchObject({ status: "completed", result: { by: "maxi" } })
      }, TEST_TIMEOUT)

      it("returns null when the wait times out", async () => {
        const run = await finish("waiterTimeout")
        expect(run).toMatchObject({ status: "completed", result: { by: null, timedOut: true } })
      }, TEST_TIMEOUT)

      it("handles an event that arrives before the run waits as the host declares", async () => {
        const handle = host.workflow("earlyWaiter")
        const run = await started(handle)
        const [error] = await handle.sendEvent(run.id, { type: "approved", payload: { by: "early" } })
        const result = await host.waitFor("earlyWaiter", run.id, done, WAIT_MS)
        if (capabilities.bufferedEvents) {
          expect(error).toBeUndefined()
          expect(result).toMatchObject({ status: "completed", result: { by: "early" } })
        }
        else {
          expect(error?.code).toBe("WORKFLOW_EVENT_NOT_WAITING")
          expect(result).toMatchObject({ status: "completed", result: { by: null } })
        }
      }, TEST_TIMEOUT)
    })

    describe("operations", () => {
      it("cancels a sleeping run", async () => {
        const handle = host.workflow("longSleeper")
        const run = await started(handle)
        const [error] = await handle.cancel(run.id)
        expect(error).toBeUndefined()
        const result = await host.waitFor("longSleeper", run.id, ["cancelled"], WAIT_MS)
        expect(result.status).toBe("cancelled")
      }, TEST_TIMEOUT)

      it("pauses and resumes a run, or reports the operation as unsupported", async () => {
        const handle = host.workflow("pausable")
        const run = await started(handle)
        await host.waitFor("pausable", run.id, ["running", "waiting"], WAIT_MS)
        const [pauseError] = await handle.pause(run.id)
        if (!capabilities.pause) {
          expect(pauseError?.code).toBe("WORKFLOW_OPERATION_UNSUPPORTED")
          const [resumeError] = await handle.resume(run.id)
          expect(resumeError?.code).toBe("WORKFLOW_OPERATION_UNSUPPORTED")
          await handle.cancel(run.id)
          return
        }
        expect(pauseError).toBeUndefined()
        const paused = await host.waitFor("pausable", run.id, ["paused"], WAIT_MS)
        expect(paused.status).toBe("paused")
        const [resumeError] = await handle.resume(run.id)
        expect(resumeError).toBeUndefined()
        const result = await host.waitFor("pausable", run.id, done, WAIT_MS)
        expect(result).toMatchObject({ status: "completed", result: "done" })
      }, TEST_TIMEOUT)

      it("restarts a finished run, or reports the operation as unsupported", async () => {
        const handle = host.workflow("counted")
        const first = await finish("counted")
        expect(first.status).toBe("completed")
        const [error, restarted] = await handle.restart(first.id)
        if (!capabilities.restart) {
          expect(error?.code).toBe("WORKFLOW_OPERATION_UNSUPPORTED")
          return
        }
        expect(error).toBeUndefined()
        const result = await host.waitFor("counted", restarted?.id ?? first.id, done, WAIT_MS)
        expect(result).toMatchObject({ status: "completed", result: "counted" })
        expect(probe.stepRuns.count).toBe(2)
      }, TEST_TIMEOUT)

      it("starts a batch and reports the invalid item by index", async () => {
        const handle = host.workflow("typed")
        const [error, batch] = await handle.startBatch([
          { payload: { email: "a@example.com", at: "2027-01-01T00:00:00.000Z" } },
          { payload: { email: 1 } },
          { payload: { email: "b@example.com", at: "2027-01-02T00:00:00.000Z" } },
        ])
        expect(error).toBeUndefined()
        expect(batch?.created).toHaveLength(2)
        expect(batch?.errors).toHaveLength(1)
        expect(batch?.errors[0]?.index).toBe(1)
        expect(typeof batch?.errors[0]?.code).toBe("string")
        for (const created of batch?.created ?? []) {
          const result = await host.waitFor("typed", created.id, done, WAIT_MS)
          expect(result.status).toBe("completed")
        }
      }, TEST_TIMEOUT)
    })

    describe("schema", () => {
      it("rejects an invalid payload at start with an error code", async () => {
        const [error, run] = await host.workflow("typed").start({ email: "not an address", at: "2027-01-01" })
        expect(run).toBeUndefined()
        expect(typeof error?.code).toBe("string")
        expect(error?.code).toBeTruthy()
        expect(probe.stepRuns.read).toBeUndefined()
      })

      it("gives the run the transformed payload", async () => {
        const run = await finish("typed", { email: "a@example.com", at: "2027-01-01T00:00:00.000Z" })
        expect(run).toMatchObject({ status: "completed", result: { isDate: true, iso: "2027-01-01T00:00:00.000Z" } })
      }, TEST_TIMEOUT)
    })

    describe("start options", () => {
      it("sets the run id, and does not run the same id twice, or reports it as unsupported", async () => {
        const handle = host.workflow("counted")
        const id = `conformance-${Date.now().toString(36)}`
        const [error, run] = await handle.start({}, { id })
        if (!capabilities.customId) {
          expect(error?.code).toBe("WORKFLOW_RUN_ID_UNSUPPORTED")
          return
        }
        expect(error).toBeUndefined()
        expect(run?.id).toBe(id)
        const [secondError, second] = await handle.start({}, { id })
        if (secondError) expect(typeof secondError.code).toBe("string")
        else expect(second?.id).toBe(id)
        const result = await host.waitFor("counted", id, done, WAIT_MS)
        expect(result.status).toBe("completed")
        expect(probe.stepRuns.count).toBe(1)
      }, TEST_TIMEOUT)

      it("delays the start", async () => {
        const handle = host.workflow("counted")
        const before = Date.now()
        const run = await started(handle, {}, { delay: "1 second" })
        if (capabilities.observeQueued) {
          const [, queued] = await handle.get(run.id)
          expect(queued?.status).toBe("queued")
          expect(probe.stepRuns.count).toBeUndefined()
        }
        await advance(1000)
        const result = await host.waitFor("counted", run.id, done, WAIT_MS)
        expect(result.status).toBe("completed")
        if (!host.clock) expect(Date.now() - before).toBeGreaterThanOrEqual(900)
      }, TEST_TIMEOUT)
    })
  })
}
