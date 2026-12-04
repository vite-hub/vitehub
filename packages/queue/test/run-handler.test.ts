import { expect, it, vi } from "vitest"

import { runQueueJob } from "../src/internal/run-handler.ts"

const job = { attempts: 1, id: "job", payload: {} }

it("rejects a late result before the timer callback runs", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0)
  const onAbort = vi.fn()
  try {
    await expect(runQueueJob({
      timeout: "10ms",
      handler: ({ signal }) => {
        signal.addEventListener("abort", () => onAbort(signal.reason))
        clock.mockReturnValue(11)
      },
    }, job, "test")).rejects.toMatchObject({ code: "QUEUE_JOB_TIMEOUT" })
    expect(onAbort).toHaveBeenCalledWith(expect.objectContaining({ code: "QUEUE_JOB_TIMEOUT" }))
  }
  finally {
    clock.mockRestore()
  }
})

it("aborts the job signal with the claim's reason and fails the attempt", async () => {
  const claim = new AbortController()
  const lost = new Error("claim lost")
  let signal: AbortSignal | undefined
  await expect(runQueueJob({
    handler: (job) => {
      signal = job.signal
      claim.abort(lost)
      return new Promise(() => {})
    },
  }, job, "test", claim.signal)).rejects.toBe(lost)
  expect(signal?.reason).toBe(lost)
})

it("does not call the handler when the claim is already lost", async () => {
  const reason = new Error("claim lost")
  const handler = vi.fn()

  await expect(runQueueJob({ handler }, job, "test", AbortSignal.abort(reason))).rejects.toBe(reason)
  expect(handler).not.toHaveBeenCalled()
})

it("does not keep Node alive while waiting for a job", async () => {
  const schedule = vi.spyOn(globalThis, "setTimeout")
  try {
    await runQueueJob({
      handler: () => {
        expect(schedule.mock.results.at(-1)?.value.hasRef()).toBe(false)
      },
    }, job, "test")
  }
  finally {
    schedule.mockRestore()
  }
})
