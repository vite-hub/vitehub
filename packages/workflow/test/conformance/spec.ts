import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"
import { definitions } from "./definitions.ts"
import type { WorkflowStartOptions } from "../../src/index.ts"
import type { ConformanceHandle, ConformanceHost, ConformanceResult, ConformanceRun, ConformanceStatus } from "./host.ts"
import { probe, resetProbe } from "./probe.ts"

const TEST_TIMEOUT = 30_000
const WAIT_MS = 20_000

export function defineConformanceSuite(host: ConformanceHost): void {
  const { behavior, capabilities } = host
  const done: ConformanceStatus[] = ["completed", "failed", "cancelled"]

  async function started(handle: ConformanceHandle, payload: unknown = {}, options?: WorkflowStartOptions): Promise<ConformanceRun> {
    const [error, run] = await handle.start(payload, options)
    expect(error).toBeUndefined()
    if (!run) throw new Error("start() returned no run")
    return run
  }

  async function finish(name: string, payload: unknown = {}, options?: WorkflowStartOptions): Promise<ConformanceRun> {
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

  async function onLongRun(call: (handle: ConformanceHandle, id: string) => Promise<ConformanceResult<unknown>>, options?: WorkflowStartOptions): Promise<ConformanceResult<unknown>> {
    const handle = host.workflow("longSleeper")
    const [startError, run] = await handle.start({}, options)
    if (!run) return [startError, undefined]
    const result = await call(handle, run.id)
    await handle.cancel(run.id)
    return result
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
    beforeEach(async () => {
      resetProbe()
      await host.resetProbe?.()
    })

    defineCapabilityConformance({
      capabilities,
      facts: ["backoffs", "concurrency", "durable", "retryMaxDelay", "stepInspection"],
      operations: {
        cancel: async () => await onLongRun(async (handle, id) => await handle.cancel(id)),
        customId: async () => await onLongRun(async () => [undefined, undefined], { id: `conformance-flag-${Date.now().toString(36)}` }),
        delay: async () => await onLongRun(async () => [undefined, undefined], { delay: "1 hour" }),
        list: async () => await host.workflow("counted").list(),
        pause: async () => await onLongRun(async (handle, id) => await handle.pause(id)),
        restart: async () => await onLongRun(async (handle, id) => await handle.restart(id)),
        resume: async () => await onLongRun(async (handle, id) => await handle.resume(id)),
        sendEvent: async () => await onLongRun(async (handle, id) => await handle.sendEvent(id, { type: "flag" })),
        startBatch: async () => {
          const [error, batch] = await host.workflow("longSleeper").startBatch([{ payload: {} }])
          for (const created of batch?.created ?? []) await host.workflow("longSleeper").cancel(created.id)
          return [error, batch]
        },
      },
      primitive: "WORKFLOW",
    })

    describe("handle", () => {
      it("reports the capabilities of the host", () => {
        expect(host.workflow("memo").capabilities).toEqual(capabilities)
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
        if (behavior.nonRetryableMessage === false) expect(run.error?.message).toBeTruthy()
        else expect(run.error).toMatchObject({ name: "NonRetryableError", message: "exploded" })
        expect(run.result).toBeUndefined()
      })
    })

    describe("steps", () => {
      it("runs a step once and replays it from memory", async () => {
        const run = await finish("memo")
        expect(run).toMatchObject({ status: "completed", result: { a: "A", b: "B" } })
        expect(probe.stepRuns).toEqual({ a: 1, b: 1 })
        if (behavior.observeRunBody !== false) expect(probe.runStarts.memo).toBeGreaterThanOrEqual(1)
      }, TEST_TIMEOUT)

      it("keeps each step of a loop that reuses one name", async () => {
        const run = await finish("loop")
        expect(run).toMatchObject({ status: "completed", result: { seen: [0, 1, 2] } })
        expect(probe.stepRuns.item).toBe(3)
      }, TEST_TIMEOUT)

      it("keeps a literal label apart from the numbered call of a repeated label", async () => {
        const run = await finish("collide")
        expect(run).toMatchObject({ status: "completed", result: [1, 2, 3] })
        expect(probe.stepRuns).toEqual({ "send": 2, "send#2": 1 })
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

      it.each(["timeout", "timeoutShort"])("aborts the signal of a step at the timeout (%s)", async (name) => {
        const run = await finish(name)
        expect(run.status).toBe("failed")
        expect(probe.aborted).toEqual(["slow"])
      }, TEST_TIMEOUT)

      it("returns a step result as JSON, so a Date comes back as its ISO string", async () => {
        const run = await finish("dated")
        expect(run).toMatchObject({ status: "completed", result: { at: "2027-01-01T00:00:00.000Z", type: "string" } })
      }, TEST_TIMEOUT)

      it("reads short duration strings in sleep, waitForEvent and retries", async () => {
        const run = await finish("durations")
        expect(run).toMatchObject({ status: "completed", result: { attempts: 2, waits: [null, null] } })
        expect(probe.attempts.retried).toEqual([1, 2])
      }, TEST_TIMEOUT)

      it("caps the retry wait with maxDelay, or reports it as unsupported", async () => {
        const run = await finish("retryCapped")
        if (capabilities.retryMaxDelay) {
          expect(run).toMatchObject({ status: "completed", result: 3 })
          expect(probe.attempts.capped).toEqual([1, 2, 3])
          return
        }
        expect(run.status).toBe("failed")
        expect(run.error?.message).toContain("retryMaxDelay")
        expect(probe.attempts.capped).toBeUndefined()
      }, TEST_TIMEOUT)

      it("fails the run at once on NonRetryableError", async () => {
        const run = await finish("nonRetryable")
        expect(run.status).toBe("failed")
        if (behavior.nonRetryableMessage === false) expect(run.error?.message).toBeTruthy()
        else expect(run.error).toMatchObject({ name: "NonRetryableError", message: "do not retry me" })
        expect(probe.attempts.fatal).toEqual([1])
      }, TEST_TIMEOUT)
    })

    describe("sleep", () => {
      it("waits in step.sleep and then completes", async () => {
        const handle = host.workflow("sleeper")
        const run = await started(handle)
        if (behavior.observeWaiting) {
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
        if (behavior.observeWaiting) {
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

      it("matches an untyped wait to the event whose type is the step name", async () => {
        const handle = host.workflow("untypedWaiter")
        const run = await started(handle)
        await sendWhenWaiting(handle, run.id, { type: "approval", payload: { by: "maxi" } })
        const result = await host.waitFor("untypedWaiter", run.id, done, WAIT_MS)
        expect(result).toMatchObject({ status: "completed", result: { by: "maxi", timedOut: false } })
      }, TEST_TIMEOUT)

      it("does not resolve an untyped wait with an event of another type", async () => {
        const handle = host.workflow("untypedWaiterTimeout")
        const run = await started(handle)
        await sendWhenWaiting(handle, run.id, { type: "other", payload: { by: "wrong" } })
        const result = await host.waitFor("untypedWaiterTimeout", run.id, done, WAIT_MS)
        expect(result).toMatchObject({ status: "completed", result: { by: null, timedOut: true } })
      }, TEST_TIMEOUT)

      it.each([["first", "second"], ["second", "first"]])("resolves two parallel waits when the events come as %s then %s", async (...order) => {
        const handle = host.workflow("parallelWaiter")
        const run = await started(handle)
        for (const type of order) await sendWhenWaiting(handle, run.id, { type, payload: { by: type } })
        const result = await host.waitFor("parallelWaiter", run.id, done, WAIT_MS)
        expect(result).toMatchObject({ status: "completed", result: { first: "first", second: "second" } })
      }, TEST_TIMEOUT)

      it("keeps an event that arrives before the run waits", async () => {
        const handle = host.workflow("earlyWaiter")
        const run = await started(handle)
        const [error] = await handle.sendEvent(run.id, { type: "approved", payload: { by: "early" } })
        const result = await host.waitFor("earlyWaiter", run.id, done, WAIT_MS)
        expect(error).toBeUndefined()
        expect(result).toMatchObject({ status: "completed", result: { by: "early" } })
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
        expect(restarted?.id).toBe(first.id)
        const result = await host.waitFor("counted", first.id, done, WAIT_MS)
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

    describe("list", () => {
      it("lists the runs of a Workflow newest first, a page at a time, or reports the operation as unsupported", async () => {
        const handle = host.workflow("counted")
        expect(handle.capabilities.list).toBe(capabilities.list)
        if (!capabilities.list) {
          const [error] = await handle.list()
          expect(error?.code).toBe("WORKFLOW_OPERATION_UNSUPPORTED")
          return
        }
        const first = await finish("counted")
        const second = await finish("counted")
        const [error, page] = await handle.list({ limit: 1 })
        expect(error).toBeUndefined()
        expect(page?.items).toEqual([expect.objectContaining({ id: second.id, status: "completed" })])
        expect(typeof page?.cursor).toBe("string")
        const [nextError, next] = await handle.list({ cursor: page?.cursor ?? undefined, limit: 1 })
        expect(nextError).toBeUndefined()
        expect(next?.items[0]?.id).toBe(first.id)
        const [, completed] = await handle.list({ limit: 100, status: "completed" })
        expect(completed?.items.map(run => run.id)).toEqual(expect.arrayContaining([first.id, second.id]))
        const [, failed] = await handle.list({ status: "failed" })
        expect(failed?.items.map(run => run.id)).not.toContain(first.id)
      }, TEST_TIMEOUT)

      it.runIf(capabilities.list && capabilities.customId)("lists a run by the id that start() set", async () => {
        const id = `conformance-list-${Date.now().toString(36)}`
        await finish("counted", {}, { id })
        const [error, page] = await host.workflow("counted").list({ limit: 5 })
        expect(error).toBeUndefined()
        expect(page?.items.map(run => run.id)).toContain(id)
      }, TEST_TIMEOUT)

      it.runIf(capabilities.list && behavior.validatesCursor)("rejects a cursor that the host did not issue", async () => {
        const [error] = await host.workflow("memo").list({ cursor: "not-a-cursor" })
        expect(error?.code).toBe("WORKFLOW_LIST_OPTIONS_INVALID")
      })

      it("rejects an invalid limit", async () => {
        const [error] = await host.workflow("memo").list({ limit: 0 })
        expect(error?.code).toBe("WORKFLOW_LIST_OPTIONS_INVALID")
      })
    })

    describe("schema", () => {
      it("rejects an invalid payload at start with an error code", async () => {
        const [error, run] = await host.workflow("typed").start({ email: "not an address", at: "2027-01-01" })
        expect(run).toBeUndefined()
        expect(typeof error?.code).toBe("string")
        expect(error?.code).toBeTruthy()
        expect(probe.stepRuns.read).toBeUndefined()
      })

      it("reports the schema output as the payload of a run, or no payload", async () => {
        const handle = host.workflow("typed")
        const run = await started(handle, { email: "a@example.com", at: "2027-01-01T00:00:00.000Z" })
        const [error, read] = await handle.get(run.id)
        expect(error).toBeUndefined()
        const expected = { email: "a@example.com", at: new Date("2027-01-01T00:00:00.000Z") }
        for (const view of [run, read]) if (view?.payload !== undefined) expect(view.payload).toEqual(expected)
        await host.waitFor("typed", run.id, done, WAIT_MS)
      }, TEST_TIMEOUT)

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
          expect(error?.code).toBe("WORKFLOW_OPERATION_UNSUPPORTED")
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

      it("rejects a number as the delay", async () => {
        const [error, run] = await host.workflow("counted").start({}, { delay: 1000 as never })
        expect(run).toBeUndefined()
        expect(error?.code).toBe("RUNTIME_DURATION_INVALID")
        expect(probe.stepRuns.count).toBeUndefined()
      })

      it.each(["1 second", "1s"] as const)("delays the start by %j", async (delay) => {
        const handle = host.workflow("counted")
        const before = Date.now()
        const run = await started(handle, {}, { delay })
        if (behavior.observeQueued) {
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
