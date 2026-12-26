import { expect, it, onTestFinished, vi } from "vitest"

import { runQueueJob } from "../src/internal/run-handler.ts"
import { QueueRetryLater } from "../src/internal/retry-later.ts"

const job = { attempts: 1, id: "job", payload: {} }

it("rejects a late result before the timer callback runs", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0)
  onTestFinished(() => clock.mockRestore())
  const onAbort = vi.fn()
  await expect(runQueueJob({
    timeout: "10ms",
    run: ({ signal }) => {
      signal.addEventListener("abort", () => onAbort(signal.reason))
      clock.mockReturnValue(11)
    },
  }, job, "test")).rejects.toMatchObject({ code: "QUEUE_JOB_TIMEOUT" })
  expect(onAbort).toHaveBeenCalledWith(expect.objectContaining({ code: "QUEUE_JOB_TIMEOUT" }))
})

it("aborts the job signal with the claim's reason and fails the attempt", async () => {
  const claim = new AbortController()
  const lost = new Error("claim lost")
  let signal: AbortSignal | undefined
  await expect(runQueueJob({
    run: (job) => {
      signal = job.signal
      claim.abort(lost)
      return new Promise(() => {})
    },
  }, job, "test", claim.signal)).rejects.toBe(lost)
  expect(signal?.reason).toBe(lost)
})

it("still forwards claim abort to job.signal if claim aborts after return", async () => {
  const claim = new AbortController()
  const lost = new Error("claim lost late")
  let signal: AbortSignal | undefined
  await expect(runQueueJob({
    run: (job) => {
      signal = job.signal
      return "ok"
    },
  }, job, "test", claim.signal)).resolves.toBeUndefined()
  claim.abort(lost)
  expect(signal?.aborted).toBe(true)
  expect(signal?.reason).toBe(lost)
})

it("does not call the handler when the claim is already lost", async () => {
  const reason = new Error("claim lost")
  const handler = vi.fn()

  await expect(runQueueJob({ run: handler }, job, "test", AbortSignal.abort(reason))).rejects.toBe(reason)
  expect(handler).not.toHaveBeenCalled()
})

it("does not keep Node alive while waiting for a job", async () => {
  const schedule = vi.spyOn(globalThis, "setTimeout")
  onTestFinished(() => schedule.mockRestore())
  await runQueueJob({
    run: () => {
      expect(schedule.mock.results.at(-1)?.value.hasRef()).toBe(false)
    },
  }, job, "test")
})

it.each([["0s", 0], ["30s", 30], ["1200ms", 2], ["90s", 90], ["1h", 3600]] as const)("returns a retry request for job.retry({ delay: %j })", async (delay, delaySeconds) => {
  const result = await runQueueJob({
    run: ({ retry }) => {
      retry({ delay })
      return new Response(null, { status: 500 })
    },
  }, job, "test")
  expect(result).toEqual(new QueueRetryLater(delaySeconds))
})

it("returns nothing when the handler does not call job.retry", async () => {
  await expect(runQueueJob({ run: () => {} }, job, "test")).resolves.toBeUndefined()
})

it.each([["2h", "2h"], ["3601s", "3601s"]] as const)("rejects job.retry({ delay: %j }) with QUEUE_RETRY_DELAY_TOO_LONG", async (delay, shown) => {
  await expect(runQueueJob({ run: ({ retry }) => retry({ delay }) }, job, "send-email")).rejects.toMatchObject({
    code: "QUEUE_RETRY_DELAY_TOO_LONG",
    why: `A "send-email" job called \`job.retry()\` with a delay of ${shown}. The longest delay is 1 hour, the Vercel limit, so a job waits the same time on every host.`,
  })
})

it("returns a retry request for job.retry() with a Date", async () => {
  vi.useFakeTimers({ now: 0, toFake: ["Date"] })
  onTestFinished(() => { vi.useRealTimers() })
  await expect(runQueueJob({ run: ({ retry }) => retry({ delay: new Date(90_000) }) }, job, "test")).resolves.toEqual(new QueueRetryLater(90))
})

it.each([60, "-1s", "soon"])("rejects job.retry({ delay: %j }) with RUNTIME_DURATION_INVALID", async (delay) => {
  // @ts-expect-error The test passes a number, which is not a Duration.
  await expect(runQueueJob({ run: ({ retry }) => retry({ delay }) }, job, "test")).rejects.toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
})

it("rejects job.retry() with an invalid Date with RUNTIME_DELAY_INVALID", async () => {
  await expect(runQueueJob({ run: ({ retry }) => retry({ delay: new Date(Number.NaN) }) }, job, "test")).rejects.toMatchObject({ code: "RUNTIME_DELAY_INVALID" })
})

it.each([[{ limit: 0 }, 1], [undefined, 4]] as const)("fails job.retry with retries %j in attempt %s with QUEUE_RETRY_EXHAUSTED", async (retries, attempts) => {
  await expect(runQueueJob({ retries, run: ({ retry }) => retry({ delay: "1m" }) }, { ...job, attempts }, "test")).rejects.toMatchObject({
    code: "QUEUE_RETRY_EXHAUSTED",
  })
})
