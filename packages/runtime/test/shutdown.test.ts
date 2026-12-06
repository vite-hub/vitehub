import { EventEmitter } from "node:events"
import { afterEach, describe, expect, it, vi } from "vitest"

import { onShutdown, onShutdownRelease, runShutdownDrains, shutdownState } from "../src/internal/shutdown.ts"
import type { ShutdownApp, ShutdownRuntime, ShutdownSignal } from "../src/internal/shutdown.ts"

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function fakeRuntime(env: Record<string, string | undefined> = {}) {
  const emitter = new EventEmitter()
  const exit = vi.fn<(code: number) => void>()
  const runtime: ShutdownRuntime = {
    env,
    exit,
    listeners: signal => emitter.listeners(signal),
    off: (signal, listener) => emitter.off(signal, listener),
    on: (signal, listener) => emitter.on(signal, listener),
    release: { name: "node" },
  }
  return { emitter, exit, runtime }
}

function fakeApp() {
  const closeHooks: (() => unknown)[] = []
  const app: ShutdownApp = { hooks: { hook: (_name, callback) => closeHooks.push(callback) } }
  const close = async () => {
    for (const hook of closeHooks) await hook()
  }
  return { app, close, closeHooks }
}

const nextTimer = () => new Promise(resolve => setTimeout(resolve, 0))

function addServerShutdown(emitter: EventEmitter, close: (signal: ShutdownSignal) => unknown) {
  async function gracefulClose(signal: ShutdownSignal) {
    console.info("Stopping server gracefully (test)")
    try {
      await close(signal)
    } catch (error) {
      console.info("Graceful shutdown timed out.")
      throw error
    }
  }
  emitter.on("SIGINT", gracefulClose)
  emitter.on("SIGTERM", gracefulClose)
  return gracefulClose
}

describe("onShutdown", () => {
  it("runs every drain with one budget before the server closes HTTP, then exits once", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { emitter, exit, runtime } = fakeRuntime({ VITEHUB_SHUTDOWN_DRAIN_MS: "45000" })
    const { app, close } = fakeApp()
    const order: string[] = []
    const releases: (() => void)[] = []
    const budgets: number[] = []
    const drain = (name: string) => vi.fn(({ timeoutMs }: { timeoutMs: number }) => {
      order.push(`${name} start`)
      budgets.push(timeoutMs)
      return new Promise<void>((resolve) => {
        releases.push(() => {
          order.push(`${name} done`)
          resolve()
        })
      })
    })
    const chat = drain("chat")
    const queue = drain("queue")
    const prior = vi.fn()
    emitter.on("SIGTERM", prior)
    onShutdown(app, "agent.chat", chat, runtime)
    onShutdown(app, "agent.queue", queue, runtime)
    const closeServer = vi.fn(async (_signal: ShutdownSignal) => {
      order.push("server")
      await close()
    })
    const applicationSignal = vi.fn()
    const host = addServerShutdown(emitter, closeServer)
    emitter.on("SIGTERM", applicationSignal)
    await nextTimer()

    expect(shutdownState(runtime)).toMatchObject({ signals: true, status: "running", trap: "installed" })
    expect(emitter.listeners("SIGTERM")).toContain(prior)
    expect(emitter.listeners("SIGTERM")).not.toContain(host)
    expect(emitter.listeners("SIGTERM")).toContain(applicationSignal)

    emitter.emit("SIGTERM", "SIGTERM")
    emitter.emit("SIGTERM", "SIGTERM")
    await nextTimer()
    expect(order).toEqual(["chat start", "queue start"])
    expect(applicationSignal).toHaveBeenCalledWith("SIGTERM")
    expect(budgets).toEqual([45_000, 45_000])
    expect(closeServer).not.toHaveBeenCalled()

    for (const release of releases) release()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(order).toEqual(["chat start", "queue start", "chat done", "queue done", "server"])
    expect(closeServer).toHaveBeenCalledWith("SIGTERM")
    expect(chat).toHaveBeenCalledOnce()
    expect(queue).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledOnce()
    expect(shutdownState(runtime)).toMatchObject({
      results: [{ name: "agent.chat", status: "drained" }, { name: "agent.queue", status: "drained" }],
      signal: "SIGTERM",
      status: "exited",
    })
  })

  it("runs releases after the drains and every Nitro close hook, then exits", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { emitter, exit, runtime } = fakeRuntime()
    const { app, close, closeHooks } = fakeApp()
    const order: string[] = []
    onShutdownRelease("database.postgres", async () => {
      await nextTimer()
      order.push("release")
    }, runtime)
    onShutdown(app, "queue", () => { order.push("drain") }, runtime)
    closeHooks.push(async () => {
      await nextTimer()
      order.push("close hook")
    })
    addServerShutdown(emitter, async () => {
      order.push("server")
      await close()
    })
    await nextTimer()

    emitter.emit("SIGTERM", "SIGTERM")
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(order).toEqual(["drain", "server", "close hook", "release"])
    expect(exit).toHaveBeenCalledOnce()
  })

  it("handles stop signals for a release without any drain, and exits after a failed release", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const failed = vi.spyOn(console, "error").mockImplementation(() => {})
    const { emitter, exit, runtime } = fakeRuntime()
    const healthy = vi.fn()
    onShutdownRelease("broken", () => { throw new Error("end failed") }, runtime)
    onShutdownRelease("healthy", healthy, runtime)
    const closeServer = vi.fn(async (_signal: ShutdownSignal) => {})
    const host = addServerShutdown(emitter, closeServer)
    await nextTimer()

    expect(shutdownState(runtime)).toMatchObject({ entries: new Set(), signals: true, trap: "installed" })
    expect(emitter.listeners("SIGTERM")).not.toContain(host)
    emitter.emit("SIGTERM", "SIGTERM")
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(healthy).toHaveBeenCalledOnce()
    expect(healthy).toHaveBeenCalledAfter(closeServer)
    expect(failed).toHaveBeenCalledWith("[vitehub] Shutdown release \"broken\" failed.", expect.any(Error))
  })

  it("waits for a slow server close, then releases resources and exits", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "info").mockImplementation(() => {})
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const { emitter, exit, runtime } = fakeRuntime()
    const release = vi.fn()
    let finishClose!: () => void
    const pendingClose = new Promise<void>(resolve => { finishClose = resolve })
    onShutdownRelease("database.postgres", release, runtime)
    addServerShutdown(emitter, () => pendingClose)
    await vi.advanceTimersByTimeAsync(0)

    emitter.emit("SIGTERM", "SIGTERM")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(release).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()

    finishClose()
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(0))
    expect(release).toHaveBeenCalledOnce()
    expect(error).not.toHaveBeenCalled()
  })

  it("does not wait more than 5 seconds for a release", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { emitter, exit, runtime } = fakeRuntime()
    onShutdownRelease("stuck", () => new Promise(() => {}), runtime)
    addServerShutdown(emitter, async () => {})
    await vi.advanceTimersByTimeAsync(0)

    emitter.emit("SIGTERM", "SIGTERM")
    await vi.advanceTimersByTimeAsync(4_999)
    expect(exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
  })

  it("does not run releases where it does not handle signals", async () => {
    const { emitter, runtime } = fakeRuntime()
    const workerd = { ...runtime, release: { name: "workerd" } }
    const release = vi.fn()
    onShutdownRelease("database.postgres", release, workerd)
    expect(emitter.listenerCount("SIGTERM")).toBe(0)
    expect(shutdownState(workerd)).toMatchObject({ trap: "skipped" })
    expect(release).not.toHaveBeenCalled()
  })

  it("keeps the default signal behavior when no server owns stop signals", async () => {
    const { emitter, exit, runtime } = fakeRuntime()
    const { app, close } = fakeApp()
    const drain = vi.fn()
    const cleanup = vi.fn()
    function shutdown() { cleanup() }
    emitter.on("SIGTERM", shutdown)
    emitter.on("SIGINT", shutdown)
    onShutdown(app, "schedule", drain, runtime)
    await nextTimer()

    expect(emitter.listeners("SIGTERM")).toEqual([shutdown])
    expect(emitter.listeners("SIGINT")).toEqual([shutdown])
    expect(shutdownState(runtime)).toMatchObject({ signals: false, trap: "skipped" })
    emitter.emit("SIGTERM", "SIGTERM")
    expect(cleanup).toHaveBeenCalledOnce()
    expect(drain).not.toHaveBeenCalled()

    await close()
    await close()
    expect(drain).toHaveBeenCalledOnce()
    expect(exit).not.toHaveBeenCalled()
    expect(shutdownState(runtime).entries.size).toBe(0)
  })

  it("preserves application handlers that resemble server callbacks", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { emitter, exit, runtime } = fakeRuntime()
    const { app, close } = fakeApp()
    onShutdown(app, "queue", async () => {}, runtime)
    const application = vi.fn()
    Object.defineProperty(application, "name", { value: "stopMetrics" })
    emitter.on("SIGTERM", application)
    const httpServer = { close: vi.fn() }
    const host = addServerShutdown(emitter, async () => { httpServer.close(); await close() })
    await nextTimer()

    expect(emitter.listeners("SIGTERM")).toContain(application)
    expect(emitter.listeners("SIGTERM")).not.toContain(host)
    emitter.emit("SIGTERM", "SIGTERM")
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(application).toHaveBeenCalledWith("SIGTERM")
    expect(httpServer.close).toHaveBeenCalled()
  })

  it("drains and exits when the first drain registers after the server added its stop listener", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const { emitter, exit, runtime } = fakeRuntime()
    const { app, close } = fakeApp()
    const closeServer = vi.fn(async (_signal: ShutdownSignal) => { await close() })
    const cleanup = vi.fn()
    function stop() { cleanup() }
    emitter.on("SIGTERM", stop)
    emitter.on("SIGINT", stop)
    const host = addServerShutdown(emitter, closeServer)
    const drain = vi.fn()
    onShutdown(app, "agent.process-hosts", drain, runtime)
    await nextTimer()

    expect(shutdownState(runtime)).toMatchObject({ signals: true, trap: "installed" })
    expect(emitter.listeners("SIGTERM")).toContain(stop)
    expect(emitter.listeners("SIGTERM")).not.toContain(host)
    expect(emitter.listeners("SIGINT")).not.toContain(host)
    emitter.emit("SIGTERM", "SIGTERM")
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(drain).toHaveBeenCalledOnce()
    expect(drain).toHaveBeenCalledBefore(closeServer)
    expect(cleanup).toHaveBeenCalledOnce()
    expect(closeServer).toHaveBeenCalledOnce()
  })

  it("does not handle signals outside a Node-compatible process", async () => {
    const { emitter, runtime } = fakeRuntime()
    const { app } = fakeApp()
    onShutdown(app, "queue", vi.fn(), { ...runtime, release: { name: "workerd" } })
    expect(emitter.listenerCount("SIGTERM")).toBe(0)
  })

  it("aborts drains when the budget ends and reports a drain that does not settle", async () => {
    vi.useFakeTimers()
    const { runtime } = fakeRuntime({ VITEHUB_SHUTDOWN_DRAIN_MS: "1000" })
    const { app } = fakeApp()
    let aborted = false
    onShutdown(app, "stuck", ({ signal }) => {
      signal.addEventListener("abort", () => { aborted = true })
      return new Promise(() => {})
    }, runtime)
    onShutdown(app, "broken", () => { throw new Error("close failed") }, runtime)

    const results = runShutdownDrains(app, runtime)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(results).resolves.toEqual([
      expect.objectContaining({ name: "stuck", status: "timeout" }),
      expect.objectContaining({ error: "close failed", name: "broken", status: "failed" }),
    ])
  })

  it("gives a drain its own time when it is longer than the shared budget", async () => {
    vi.useFakeTimers()
    const { runtime } = fakeRuntime()
    const { app } = fakeApp()
    let budget: number | undefined
    onShutdown(app, "daemon", ({ timeoutMs }) => {
      budget = timeoutMs
      return new Promise(resolve => setTimeout(resolve, 25_000))
    }, runtime, { timeoutMs: 30_000 })

    const results = runShutdownDrains(app, runtime)
    await vi.advanceTimersByTimeAsync(25_000)
    await expect(results).resolves.toEqual([expect.objectContaining({ name: "daemon", status: "drained" })])
    expect(budget).toBe(30_000)
  })

  it.each([
    { name: "null prototype", create: () => Object.create(null) as unknown },
    { name: "throwing conversion", create: () => ({ toString() { throw new Error("conversion failed") } }) },
    { name: "throwing message", create: () => Object.defineProperty(new Error(), "message", { get() { throw new Error("message failed") } }) },
  ])("records a failed drain with an unprintable $name value and cleans up", async ({ create }) => {
    vi.useFakeTimers()
    const { runtime } = fakeRuntime({ VITEHUB_SHUTDOWN_DRAIN_MS: "1000" })
    const { app } = fakeApp()
    let drainSignal: AbortSignal | undefined
    onShutdown(app, "broken", ({ signal }) => {
      drainSignal = signal
      throw create()
    }, runtime)
    onShutdown(app, "healthy", () => {}, runtime)
    await vi.advanceTimersByTimeAsync(0)

    await expect(runShutdownDrains(app, runtime)).resolves.toEqual([
      expect.objectContaining({ name: "broken", status: "failed", error: "Unknown shutdown drain error." }),
      expect.objectContaining({ name: "healthy", status: "drained" }),
    ])
    expect(drainSignal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(shutdownState(runtime).results).toHaveLength(2)
  })

  it("still closes the server after a drain throws an unprintable value", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { emitter, exit, runtime } = fakeRuntime()
    const { app, close } = fakeApp()
    onShutdown(app, "broken", () => { throw Object.create(null) }, runtime)
    const closeServer = vi.fn(async () => { await close() })
    addServerShutdown(emitter, closeServer)
    await nextTimer()

    emitter.emit("SIGTERM", "SIGTERM")
    await vi.waitFor(() => expect(exit).toHaveBeenCalled())

    expect(closeServer).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
    expect(shutdownState(runtime)).toMatchObject({
      results: [{ name: "broken", status: "failed", error: "Unknown shutdown drain error." }],
      status: "exited",
    })
  })

  it("reports a server close error and exits without releasing resources", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const { emitter, exit, runtime } = fakeRuntime()
    const { app } = fakeApp()
    const release = vi.fn()
    onShutdown(app, "host", async () => {}, runtime)
    onShutdownRelease("database.postgres", release, runtime)
    addServerShutdown(emitter, () => { throw new Error("server close failed") })
    await nextTimer()

    emitter.emit("SIGINT", "SIGINT")
    await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(1))
    expect(release).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith("[vitehub] Shutdown failed.", new Error("server close failed"))
  })
})
