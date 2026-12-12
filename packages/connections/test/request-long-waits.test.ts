import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { apiKey } from "../src/api-key.ts"
import { defineConnection } from "../src/definition.ts"
import { createRequestScheduler } from "../src/requests.ts"
import { createConnectionTransport } from "../src/transport.ts"

const delayMs = 2 ** 31

describe("fake timers", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

it.each(["response", "network"])("preserves long retry backoff after a %s failure", async (failure) => {
  const scheduler = createRequestScheduler()
  const policy = scheduler.resolve("items", { retry: { attempts: 2, delay: `${delayMs}ms` } })
  const starts: number[] = []
  const sent = scheduler.send(policy, {}, async () => {
    starts.push(Date.now())
    if (starts.length === 1 && failure === "network") throw new TypeError("fetch failed")
    return new Response("ok", { status: starts.length === 1 ? 503 : 200 })
  })
  await vi.advanceTimersByTimeAsync(1)
  expect(starts).toEqual([0])
  await vi.advanceTimersByTimeAsync(delayMs - 2)
  expect(starts).toEqual([0])
  await vi.advanceTimersByTimeAsync(1)
  expect((await sent).status).toBe(200)
  expect(starts).toEqual([0, delayMs])
})

it("preserves a rate interval longer than one timer", async () => {
  const scheduler = createRequestScheduler()
  const policy = scheduler.resolve("items", { rate: { interval: `${delayMs}ms` } })
  const starts: number[] = []
  const dispatch = async () => {
    starts.push(Date.now())
    return new Response("ok")
  }
  await scheduler.send(policy, {}, dispatch)
  const sent = scheduler.send(policy, {}, dispatch)
  await vi.advanceTimersByTimeAsync(1)
  expect(starts).toEqual([0])
  await vi.advanceTimersByTimeAsync(delayMs - 1)
  await sent
  expect(starts).toEqual([0, delayMs])
})

it.each([
  { wait: "retry", clockJumpMs: 60_000 },
  { wait: "retry", clockJumpMs: -60_000 },
  { wait: "rate", clockJumpMs: 60_000 },
  { wait: "rate", clockJumpMs: -60_000 },
])("preserves a long $wait wait when the wall clock jumps by $clockJumpMs ms", async ({ wait, clockJumpMs }) => {
  const scheduler = createRequestScheduler()
  const waitMs = delayMs * 2
  const policy = scheduler.resolve("items", wait === "retry"
    ? { retry: { attempts: 2, delay: `${waitMs}ms` } }
    : { rate: { interval: `${waitMs}ms` } })
  const starts: number[] = []
  const dispatch = async () => {
    starts.push(performance.now())
    return new Response("ok", { status: wait === "retry" && starts.length === 1 ? 503 : 200 })
  }
  if (wait === "rate") await scheduler.send(policy, {}, dispatch)
  const sent = scheduler.send(policy, {}, dispatch)
  await vi.advanceTimersByTimeAsync(delayMs - 1)
  expect(starts).toEqual([0])
  vi.setSystemTime(Date.now() + clockJumpMs)
  await vi.advanceTimersByTimeAsync(delayMs - 1)
  expect(starts).toEqual([0])
  await vi.advanceTimersByTimeAsync(1)
  expect(starts).toEqual([0])
  await vi.advanceTimersByTimeAsync(1)
  expect(starts).toEqual([0, waitMs])
  expect((await sent).status).toBe(200)
})

it("cancels a long retry wait without sending another request", async () => {
  const scheduler = createRequestScheduler()
  const policy = scheduler.resolve("items", { retry: { attempts: 2, delay: `${delayMs}ms` } })
  const caller = new AbortController()
  const dispatch = vi.fn(async () => new Response("retry", { status: 503 }))
  const sent = scheduler.send(policy, { signal: caller.signal }, dispatch)
  const outcome = sent.then(() => "completed", error => error)
  await vi.advanceTimersByTimeAsync(delayMs - 1)
  caller.abort("stopped")
  expect(await outcome).toBe("stopped")
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it("preserves a 30d request timeout across chained timers without firing early", async () => {
  const scheduler = createRequestScheduler()
  const policy = scheduler.resolve("items", { timeout: "30d" })
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000
  let aborted = false
  const sent = scheduler.send(policy, {}, async (init) => {
    return await new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => {
        aborted = true
        reject(init.signal?.reason)
      }, { once: true })
    })
  })
  const outcome = sent.then(() => "completed", error => error)
  await vi.advanceTimersByTimeAsync(thirtyDaysMs - 1)
  expect(aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  const error = await outcome
  expect(aborted).toBe(true)
  expect(error).toBeInstanceOf(DOMException)
  expect((error as DOMException).name).toBe("TimeoutError")
  expect(vi.getTimerCount()).toBe(0)
})

it("clears the rearmed request timeout when the request completes", async () => {
  const scheduler = createRequestScheduler()
  const policy = scheduler.resolve("items", { timeout: "30d" })
  let resolve!: (response: Response) => void
  const pendingResponse = new Promise<Response>(done => { resolve = done })
  const sent = scheduler.send(policy, {}, () => pendingResponse)

  await vi.advanceTimersByTimeAsync(delayMs)
  expect(vi.getTimerCount()).toBe(1)

  resolve(new Response(null, { status: 204 }))
  expect((await sent).status).toBe(204)
  expect(vi.getTimerCount()).toBe(0)
})
})

describe("real timers", () => {
  it("succeeds against a 30ms local server with requests.timeout set to 30d and emits no TimeoutOverflowWarning", async () => {
    const server = createServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { "content-type": "text/plain" })
        res.end("ok")
      }, 30)
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()))
    const { port } = server.address() as AddressInfo
    const origin = `http://127.0.0.1:${port}`
    const warnings: Error[] = []
    const onWarning = (warning: Error) => warnings.push(warning)
    process.on("warning", onWarning)
    try {
      const definition = defineConnection({
        provider: apiKey({
          origins: [origin],
          requests: { timeout: "30d" },
        }),
      })
      const transport = createConnectionTransport("items", definition, fetch, createRequestScheduler())
      const response = await transport.send(`${origin}/items`, { accessToken: "key-1", tokenType: "bearer" }, { method: "GET" })
      expect(response.status).toBe(200)
      expect(await response.text()).toBe("ok")
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(warnings.filter(warning => warning.name === "TimeoutOverflowWarning")).toEqual([])
    }
    finally {
      process.off("warning", onWarning)
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
