import { createMemoryLeaseStore, createSqlLeaseStore } from "@vite-hub/runtime"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createOccurrenceClaims } from "../src/runtime/claims.ts"
import { deferred } from "./support/setup.ts"

import type { LeaseStore } from "@vite-hub/runtime"

afterEach(() => vi.useRealTimers())

function claims(leases: LeaseStore, reportError = vi.fn()) {
  return createOccurrenceClaims({ doneTtlMs: 2000, leases, reportError, ttlMs: 300 })
}

const unavailable = createSqlLeaseStore({ dialect: "postgresql", query: async () => { throw new Error("Database unavailable") } })

describe("Schedule occurrence claims", () => {
  it.each([false, true])("keeps a finished occurrence claimed when its done marker fails (handler fails: %s)", async (fails) => {
    vi.useFakeTimers()
    const leases = createMemoryLeaseStore()
    const acquire = leases.acquire.bind(leases)
    let failMarker = true
    vi.spyOn(leases, "acquire").mockImplementation(async (key, options) => {
      if (key.endsWith("/done") && failMarker) {
        failMarker = false
        return unavailable.acquire(key, options)
      }
      return acquire(key, options)
    })
    const handler = vi.fn(async () => { if (fails) throw new Error("Handler failed") })
    const onError = vi.fn()
    const first = claims(leases, onError).run("occurrence", async (markFinal) => {
      markFinal()
      await handler()
    })
    if (fails) await expect(first).rejects.toThrow("Handler failed")
    else expect(await first).toBe("ran")

    await vi.advanceTimersByTimeAsync(1000)
    expect(await claims(leases).run("occurrence", handler)).toBe("held")
    expect(handler).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "RUNTIME_LEASE_FAILED" }))
    await vi.advanceTimersByTimeAsync(1001)
    expect((await leases.get("vitehub:schedule/schedule/occurrence"))[1]).toBeNull()
  })

  it("renews the claim while it reads the done marker", async () => {
    vi.useFakeTimers()
    const leases = createMemoryLeaseStore()
    const get = leases.get.bind(leases)
    vi.spyOn(leases, "get").mockImplementationOnce(async (key) => {
      await new Promise(resolve => setTimeout(resolve, 250))
      return get(key)
    })
    const finish = deferred()
    const first = claims(leases).run("occurrence", async (markFinal) => {
      markFinal()
      await finish.promise
    })
    await vi.advanceTimersByTimeAsync(320)
    const second = vi.fn()
    expect(await claims(leases).run("occurrence", second)).toBe("held")
    expect(second).not.toHaveBeenCalled()
    finish.resolve()
    expect(await first).toBe("ran")
  })

  it("does not run an occurrence after the window of its done marker", async () => {
    vi.useFakeTimers({ now: 10_000 })
    const run = vi.fn()
    expect(await claims(createMemoryLeaseStore()).run("occurrence", run, { scheduledAt: new Date(8000) })).toBe("late")
    expect(await claims(createMemoryLeaseStore()).run("occurrence", run, { scheduledAt: new Date(8001) })).toBe("ran")
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("renews the claim until the done marker is saved", async () => {
    vi.useFakeTimers()
    const leases = createMemoryLeaseStore()
    const acquire = leases.acquire.bind(leases)
    vi.spyOn(leases, "acquire").mockImplementation(async (key, options) => {
      if (key.endsWith("/done")) await new Promise(resolve => setTimeout(resolve, 350))
      return acquire(key, options)
    })
    const first = claims(leases).run("occurrence", async (markFinal) => { markFinal() })
    await vi.advanceTimersByTimeAsync(320)
    const second = vi.fn()
    expect(await claims(leases).run("occurrence", second)).toBe("held")
    expect(second).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(30)
    expect(await first).toBe("ran")
    expect(await claims(leases).run("occurrence", second)).toBe("done")
  })

  it("ignores a renewal result after the run has ended", async () => {
    vi.useFakeTimers()
    const leases = createMemoryLeaseStore()
    const acquire = leases.acquire.bind(leases)
    const renewGate = deferred()
    vi.spyOn(leases, "acquire").mockImplementation(async (key, options) => {
      const result = await acquire(key, options)
      const lease = result[1]
      if (lease && !key.endsWith("/done")) {
        lease.renew = async () => {
          await renewGate.promise
          return [undefined, false]
        }
      }
      return result
    })
    const runGate = deferred()
    const onError = vi.fn()
    const run = claims(leases, onError).run("occurrence", (markFinal) => {
      markFinal()
      return runGate.promise
    })
    await vi.advanceTimersByTimeAsync(100)
    runGate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    renewGate.resolve()
    expect(await run).toBe("ran")
    await vi.advanceTimersByTimeAsync(0)
    expect(onError).not.toHaveBeenCalled()
  })
})
