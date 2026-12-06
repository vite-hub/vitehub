import { afterEach, describe, expect, it, vi } from "vitest"

import { defer } from "../src/defer.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("defer()", () => {
  it("runs the task now and gives its promise to the waitUntil of the Standard Context", async () => {
    const waitUntil = vi.fn()
    const task = vi.fn(() => "done")
    const promise = defer({ "~standard": { waitUntil } }, task, { label: "test" })
    expect(task).toHaveBeenCalledOnce()
    expect(waitUntil).toHaveBeenCalledWith(promise)
    await expect(promise).resolves.toBeUndefined()
  })

  it("finds waitUntil on a Cloudflare event", async () => {
    const waitUntil = vi.fn()
    await defer({ context: { cloudflare: { context: { waitUntil } } } }, async () => undefined, { label: "test" })
    expect(waitUntil).toHaveBeenCalledOnce()
  })

  it("logs a failure and calls onError, also for a task that throws at once", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const onError = vi.fn()
    const failure = new Error("boom")
    await expect(defer(undefined, () => { throw failure }, { label: "queue \"emails\" send", onError })).resolves.toBeUndefined()
    expect(onError).toHaveBeenCalledWith(failure)
    expect(log).toHaveBeenCalledWith("[vitehub] Deferred queue \"emails\" send failed", failure)
  })

  it("logs a failure of onError and does not throw", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const hookFailure = new Error("hook")
    await defer(undefined, async () => { throw new Error("boom") }, { label: "test", onError: () => { throw hookFailure } })
    expect(log).toHaveBeenLastCalledWith("[vitehub] onError of deferred test failed", hookFailure)
  })
})
