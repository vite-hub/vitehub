import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createMemoryLeaseStore } from "@vite-hub/runtime"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { defineDaemon } from "../src/index.ts"
import { createFileDaemonStore, getDaemon, installDaemonHost, listDaemons, restartDaemon, startDaemonHost, startDaemons, startVercelDaemons } from "../src/runtime.ts"
import { applyDaemonPatch } from "../src/store.ts"

import type { LeaseStore } from "@vite-hub/runtime"
import type { DaemonDefinition } from "../src/index.ts"
import type { DaemonHost, DaemonStore } from "../src/runtime.ts"
import type { DaemonRecord } from "../src/store.ts"

const timing = { leaseTtlMs: 400, leaseIntervalMs: 50, heartbeatMs: 50, backoffMs: 40, maxBackoffMs: 160, healthyMs: 10_000 }
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const untilAborted = (signal: AbortSignal) => new Promise(resolve => signal.aborted ? resolve(undefined) : signal.addEventListener("abort", resolve, { once: true }))

let directory: string
let store: DaemonStore
let leases: LeaseStore
const hosts: DaemonHost[] = []

function host(owner: string, definition: DaemonDefinition, options: { enabled?: boolean, name?: string } = {}): DaemonHost {
  const started = startDaemonHost({ name: options.name ?? "reader", definition, store, leases, owner, timing, enabled: options.enabled, onError: () => {} })
  hosts.push(started)
  return started
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "vitehub-daemon-"))
  store = createFileDaemonStore(directory)
  leases = createMemoryLeaseStore()
})

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(started => started.stop()))
  await rm(directory, { force: true, recursive: true })
})

it("rejects a malformed Daemon record from disk", async () => {
  await writeFile(join(directory, "reader.json"), '{"status":"running","restarts":"0"}')
  await expect(store.read("reader")).rejects.toThrow()
})

describe("one holder", () => {
  it("runs run() on one of two servers, and the other takes over when the holder stops", async () => {
    const events: string[] = []
    const daemon = (owner: string) => defineDaemon({
      async run({ signal, onStop }) {
        events.push(`run ${owner}`)
        onStop(async () => {
          await sleep(30)
          events.push(`stopped ${owner}`)
        })
        await untilAborted(signal)
      },
    })
    const first = host("a", daemon("a"))
    const second = host("b", daemon("b"))
    await vi.waitFor(() => expect(events).toEqual(["run a"]))
    await sleep(200)
    expect(events).toEqual(["run a"])
    expect([first.role(), second.role()]).toEqual(["holder", "standby"])
    expect(second.holder()).toBe("a")
    expect(await store.read("reader")).toMatchObject({ status: "running", holder: "a", restarts: 0 })

    await first.stop()
    const stopped = await store.read("reader")
    expect(stopped?.status).toBe("stopped")
    expect(stopped?.holder).toBeUndefined()
    await vi.waitFor(() => expect(events).toEqual(["run a", "stopped a", "run b"]))
    expect(second.role()).toBe("holder")
    expect(await store.read("reader")).toMatchObject({ status: "running", holder: "b", restarts: 1 })
  })

  it("renews through cleanup and hands the final cursor to the standby", async () => {
    const clean = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const cursor = vi.fn()
    const first = host("a", defineDaemon<{ cursor: number }>({
      async run({ signal, onStop, state }) {
        onStop(async () => {
          clean.resolve()
          await finish.promise
          await state.set({ cursor: 9 })
        })
        await untilAborted(signal)
      },
    }))
    host("b", defineDaemon({
      async run({ signal, state }) {
        cursor(await state.get())
        await untilAborted(signal)
      },
    }))
    try {
      await vi.waitFor(async () => expect(await store.read("reader")).toMatchObject({ holder: "a" }))
      const stopped = first.stop()
      await clean.promise
      await sleep(timing.leaseTtlMs + 2 * timing.leaseIntervalMs)
      expect(cursor).not.toHaveBeenCalled()
      finish.resolve()
      await stopped
      await vi.waitFor(() => expect(cursor).toHaveBeenCalledWith({ cursor: 9 }))
    }
    finally {
      finish.resolve()
    }
  })

  it("rejects cleanup writes after ownership is taken away", async () => {
    const cleanupStarted = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const cleanupWrite = vi.fn()
    const acquire = vi.spyOn(leases, "acquire")
    const first = host("a", defineDaemon({
      async run({ signal, onStop, state }) {
        onStop(async () => {
          cleanupStarted.resolve()
          await finish.promise
          await state.set("stale").catch(cleanupWrite)
        })
        await untilAborted(signal)
      },
    }))
    host("b", defineDaemon({
      async run({ signal, state }) {
        await state.set("current")
        await untilAborted(signal)
      },
    }))
    try {
      await vi.waitFor(async () => expect(await store.read("reader")).toMatchObject({ holder: "a" }))
      const [, lease] = await acquire.mock.results[0]!.value
      const stopped = first.stop()
      await cleanupStarted.promise
      await lease!.release()
      await vi.waitFor(async () => {
        expect(first.role()).toBe("standby")
        expect(await store.read("reader")).toMatchObject({ holder: "b", status: "running", state: '"current"' })
      })
      finish.resolve()
      await stopped
      expect(cleanupWrite).toHaveBeenCalledWith(expect.objectContaining({ code: "DAEMON_STATE_CLOSED" }))
      expect(await store.read("reader")).toMatchObject({ holder: "b", status: "running", state: '"current"' })
    }
    finally {
      finish.resolve()
    }
  })

  it("never runs on a server with Daemons off", async () => {
    const run = vi.fn()
    const off = host("a", defineDaemon({ run }), { enabled: false })
    await sleep(150)
    expect(run).not.toHaveBeenCalled()
    expect(off.role()).toBe("off")
  })

  it("never runs a Daemon that declares 0 instances", async () => {
    const run = vi.fn()
    const idle = host("a", defineDaemon({ instances: 0, run }))
    await sleep(150)
    expect(run).not.toHaveBeenCalled()
    expect(idle.role()).toBe("off")
    expect(() => defineDaemon({ instances: 2 as 1, run })).toThrow(expect.objectContaining({ code: "DAEMON_DEFINITION_INVALID" }))
  })
})

describe("stop", () => {
  it("aborts the signal, then runs the onStop callbacks one at a time in reverse order", async () => {
    const events: string[] = []
    const started = host("a", defineDaemon({
      async run({ signal, onStop }) {
        signal.addEventListener("abort", () => events.push("abort"))
        onStop(() => events.push("first"))
        onStop(async () => {
          await sleep(20)
          events.push("second")
        })
        await untilAborted(signal)
      },
    }))
    await vi.waitFor(() => expect(started.role()).toBe("holder"))
    await started.stop()
    expect(events).toEqual(["abort", "second", "first"])
  })

  it("runs onStop callbacks registered while run() finishes acquiring a resource during shutdown", async () => {
    const events: string[] = []
    const acquiring = Promise.withResolvers<void>()
    const acquired = Promise.withResolvers<void>()
    const started = host("a", defineDaemon({
      async run({ signal, onStop }) {
        onStop(() => {
          events.push("early")
        })
        acquiring.resolve()
        await untilAborted(signal)
        await acquired.promise
        onStop(() => {
          events.push("late-first")
        })
        onStop(async () => {
          await sleep(10)
          events.push("late-second")
        })
      },
    }))
    await acquiring.promise
    const stopped = started.stop()
    await vi.waitFor(() => expect(events).toEqual(["early"]))
    acquired.resolve()
    await stopped
    expect(events).toEqual(["early", "late-second", "late-first"])
  })

  it("wakes an idle cleanup drain before run() finishes", async () => {
    const running = Promise.withResolvers<void>()
    const closed = Promise.withResolvers<void>()
    const cleanup = vi.fn(() => closed.resolve())
    const finished = vi.fn()
    const started = host("a", defineDaemon({
      shutdownTimeout: "100ms",
      async run({ signal, onStop }) {
        running.resolve()
        await untilAborted(signal)
        await Promise.resolve()
        onStop(cleanup)
        await closed.promise
        finished()
      },
    }))

    await running.promise
    await started.stop()
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(finished).toHaveBeenCalledTimes(1)
  })

  it("stops waiting after shutdownTimeout, and closes the state", async () => {
    let set: ((value: number) => Promise<void>) | undefined
    const errors: unknown[] = []
    const started = startDaemonHost({
      name: "slow",
      definition: defineDaemon<number>({
        shutdownTimeout: "100ms",
        async run({ state, onStop }) {
          set = value => state.set(value)
          onStop(() => new Promise(() => {}))
          await new Promise(() => {})
        },
      }),
      store,
      leases,
      owner: "a",
      timing,
      onError: error => errors.push(error),
    })
    await vi.waitFor(() => expect(set).toBeDefined())
    const begin = performance.now()
    await started.stop()
    expect(performance.now() - begin).toBeLessThan(1_000)
    expect(String(errors.at(-1))).toContain("did not stop within its shutdownTimeout")
    await expect(set!(1)).rejects.toMatchObject({ code: "DAEMON_STATE_CLOSED" })
  })

  it("continues draining registered callbacks after stop times out", async () => {
    const running = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const cleanup = vi.fn()
    const tooLate = vi.fn()
    const started = host("a", defineDaemon({
      shutdownTimeout: "100ms",
      async run({ signal, onStop }) {
        onStop(cleanup)
        onStop(async () => {
          await release.promise
          onStop(tooLate)
        })
        running.resolve()
        await untilAborted(signal)
      },
    }))

    await running.promise
    await started.stop()
    expect(cleanup).not.toHaveBeenCalled()
    release.resolve()
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce())
    expect(tooLate).not.toHaveBeenCalled()
  })
})

describe("restart", () => {
  it("starts run() again with a backoff that doubles up to the limit", async () => {
    let record: DaemonRecord | undefined
    store = {
      async read() { return record },
      async write(_name, patch) { record = applyDaemonPatch(record, patch) },
    }
    const starts: number[] = []
    vi.useFakeTimers()
    const started = host("a", defineDaemon({
      run() {
        starts.push(Date.now())
        throw new Error("lost the stream")
      },
    }))
    try {
      await vi.advanceTimersByTimeAsync(440)
      expect(starts.map(at => at - starts[0]!)).toEqual([0, 40, 120, 280, 440])
      expect(record).toMatchObject({ restarts: 5, lastError: { message: "lost the stream" } })
    }
    finally {
      await started.stop()
      vi.useRealTimers()
    }
  })

  it("treats a run() that returns before the stop as a failure", async () => {
    const run = vi.fn(async () => {})
    host("a", defineDaemon({ run }))
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    expect((await store.read("reader"))?.lastError?.message).toContain("returned before ViteHub aborted its signal")
  })

  it("keeps the state across a restart and a new server", async () => {
    const seen: (number | undefined)[] = []
    const daemon = defineDaemon<{ cursor: number }>({
      async run({ signal, state }) {
        const saved = await state.get()
        await state.set({ cursor: (saved?.cursor ?? 0) + 1 })
        seen.push(saved?.cursor)
        await untilAborted(signal)
      },
    })
    const first = host("a", daemon)
    await vi.waitFor(() => expect(seen).toEqual([undefined]))
    expect(await first.restart()).toBe("now")
    await vi.waitFor(() => expect(seen).toEqual([undefined, 1]))
    await first.stop()
    host("b", daemon)
    await vi.waitFor(() => expect(seen).toEqual([undefined, 1, 2]))
    expect(await store.read("reader")).toMatchObject({ holder: "b", restarts: 2, state: "{\"cursor\":3}" })
  })

  it("asks the holder to restart when another server gets the request", async () => {
    const run = vi.fn(({ signal }: { signal: AbortSignal }) => untilAborted(signal))
    host("a", defineDaemon({ run }))
    const standby = host("b", defineDaemon({ run }))
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    expect(await standby.restart()).toBe("requested")
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
  })
})

describe("state", () => {
  it("rejects a value over 64 KB and a value that is not JSON", async () => {
    let state: { set(value: unknown): Promise<void> } | undefined
    host("a", defineDaemon({
      async run(context) {
        state = context.state
        await untilAborted(context.signal)
      },
    }))
    await vi.waitFor(() => expect(state).toBeDefined())
    await expect(state!.set("x".repeat(70_000))).rejects.toMatchObject({ code: "DAEMON_STATE_TOO_LARGE" })
    await expect(state!.set(undefined)).rejects.toMatchObject({ code: "DAEMON_STATE_INVALID" })
    await expect(state!.set(1n)).rejects.toMatchObject({ code: "DAEMON_STATE_INVALID" })
  })
})

describe("disabled", () => {
  it("keeps a Daemon off when its reason is an empty string", async () => {
    const disabled = vi.fn(() => "")
    const run = vi.fn()
    const started = host("a", defineDaemon({ disabled, run }))
    await vi.waitFor(() => expect(disabled).toHaveBeenCalledOnce())
    expect(started.role()).toBe("off")
    expect(run).not.toHaveBeenCalled()
    installDaemonHost(started)
    expect(await getDaemon("reader")).toMatchObject({ disabled: "", server: { role: "off" } })
  })

  it("does not run a Daemon that is off, logs why once, and shows it in inspection", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    const run = vi.fn()
    const started = host("a", defineDaemon({ disabled: async () => "Set READER_TOKEN to turn it on.", run }))
    await vi.waitFor(() => expect(info).toHaveBeenCalledWith("[vitehub:daemon] reader is off. Set READER_TOKEN to turn it on."))
    await sleep(200)
    expect(run).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalledTimes(1)
    expect(started.role()).toBe("off")
    installDaemonHost(started)
    expect(await getDaemon("reader")).toMatchObject({ disabled: "Set READER_TOKEN to turn it on.", server: { role: "off" } })
    info.mockRestore()
  })
})

describe("operations", () => {
  it("lists, gets, and restarts the Daemons of the server", async () => {
    const closes: (() => unknown)[] = []
    const app = { hooks: { hook: (_name: "close", callback: () => unknown) => void closes.push(callback) } }
    const run = vi.fn(async ({ signal, state }: { signal: AbortSignal, state: { set(value: unknown): Promise<void> } }) => {
      await state.set({ cursor: 7 })
      await untilAborted(signal)
    })
    vi.stubEnv("DAEMONS", "")
    const started = startDaemons(app, { daemons: { reader: defineDaemon({ run, memory: "512MB" }) }, database: () => ({ store, leases }), timing })
    hosts.push(...started)
    await vi.waitFor(async () => expect((await getDaemon("reader")).status).toBe("running"))
    await vi.waitFor(async () => expect((await getDaemon("reader")).state).toEqual({ cursor: 7 }))
    expect(await getDaemon("reader")).toMatchObject({ name: "reader", holder: started[0]!.owner, gracefulStop: true, memory: "512MB", shutdownTimeout: "25s", server: { role: "holder" } })
    expect(await listDaemons()).toEqual([expect.not.objectContaining({ state: expect.anything() })])
    expect(await restartDaemon("reader")).toEqual({ name: "reader", restart: "now" })
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    await expect(getDaemon("missing")).rejects.toMatchObject({ code: "DAEMON_NOT_FOUND" })
    vi.unstubAllEnvs()
  })
})

describe("startVercelDaemons", () => {
  const app = () => ({ hooks: { hook: () => undefined } })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it("runs no Daemon in the server Function", async () => {
    vi.stubEnv("VITEHUB_DAEMON", "")
    const run = vi.fn(async ({ signal }: { signal: AbortSignal }) => untilAborted(signal))
    hosts.push(...startVercelDaemons(app(), { daemons: { reader: defineDaemon({ run }) }, database: () => ({ store, leases }), timing }))
    await sleep(150)
    expect(run).not.toHaveBeenCalled()
    expect(await getDaemon("reader")).toMatchObject({ server: { role: "off" } })
  })

  it("shows in the server Function why a Daemon is off", async () => {
    vi.stubEnv("VITEHUB_DAEMON", "")
    hosts.push(...startVercelDaemons(app(), { daemons: { reader: defineDaemon({ disabled: () => "Set READER_TOKEN to turn it on.", run: vi.fn() }) }, database: () => ({ store, leases }), timing }))
    expect(await getDaemon("reader")).toMatchObject({ disabled: "Set READER_TOKEN to turn it on.", server: { role: "off" } })
    expect(await listDaemons()).toEqual([expect.objectContaining({ name: "reader", disabled: "Set READER_TOKEN to turn it on." })])
  })

  it("runs only the named Daemon in its container and stops it on SIGTERM", async () => {
    vi.stubEnv("VITEHUB_DAEMON", "reader")
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never)
    const onStop = vi.fn(async () => {})
    let readerSignal: AbortSignal | undefined
    const reader = vi.fn(async ({ signal, onStop: register }: { signal: AbortSignal, onStop(callback: () => unknown): void }) => {
      readerSignal = signal
      register(onStop)
      await untilAborted(signal)
    })
    const other = vi.fn(async ({ signal }: { signal: AbortSignal }) => untilAborted(signal))
    hosts.push(...startVercelDaemons(app(), { daemons: { reader: defineDaemon({ run: reader }), other: defineDaemon({ run: other }) }, database: () => ({ store, leases }), timing }))
    await vi.waitFor(async () => expect((await getDaemon("reader")).status).toBe("running"))
    expect(other).not.toHaveBeenCalled()
    process.emit("SIGTERM", "SIGTERM")
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(onStop).toHaveBeenCalledOnce()
    expect(readerSignal?.aborted).toBe(true)
  })
})

describe("idle query efficiency", () => {
  it("avoids calling leases.get() on every standby tick and refreshes holder() on demand", async () => {
    const getSpy = vi.spyOn(leases, "get")
    const acquireSpy = vi.spyOn(leases, "acquire")
    const daemon = defineDaemon({ run: ({ signal }) => untilAborted(signal) })

    const first = host("a", daemon)
    await vi.waitFor(() => expect(first.role()).toBe("holder"))

    const second = host("b", daemon)
    await vi.waitFor(() => expect(getSpy).toHaveBeenCalledTimes(1))
    const acquiresAfterStart = acquireSpy.mock.calls.length

    await sleep(timing.leaseIntervalMs * 5)
    expect(acquireSpy.mock.calls.length).toBeGreaterThanOrEqual(acquiresAfterStart + 3)
    expect(getSpy).toHaveBeenCalledTimes(1)
    expect(second.holder()).toBe("a")

    await vi.waitFor(() => expect(getSpy).toHaveBeenCalledTimes(2))
    await sleep(timing.leaseIntervalMs * 3)
    expect(getSpy).toHaveBeenCalledTimes(2)

    const third = host("c", daemon)
    await first.stop()
    await vi.waitFor(() => expect([second.role(), third.role()]).toContain("holder"))
    const standby = second.role() === "standby" ? second : third
    const active = standby === second ? third : second
    await vi.waitFor(() => expect(standby.holder()).toBe(active.owner))
  })

  it("uses heartbeat() and readMetadata() instead of store.read() on beats, startup, and listDaemons()", async () => {
    let record: DaemonRecord | undefined
    const read = vi.fn(async () => record)
    const readMetadata = vi.fn(async () => {
      if (!record) return undefined
      const { state: _state, ...metadata } = record
      return metadata
    })
    const write = vi.fn(async (_name: string, patch: Parameters<DaemonStore["write"]>[1]) => {
      record = applyDaemonPatch(record, patch)
    })
    const writeHeld = vi.fn(async (_name: string, patch: Parameters<DaemonStore["write"]>[1]) => {
      record = applyDaemonPatch(record, patch)
      return true
    })
    const heartbeat = vi.fn(async (_name: string, heartbeatAt: number) => {
      record = applyDaemonPatch(record, { heartbeatAt })
      return { written: true, restartRequestedAt: record.restartRequestedAt }
    })
    store = { read, readMetadata, write, writeHeld, heartbeat }

    const runs = vi.fn(async ({ signal, state }: { signal: AbortSignal, state: { set(value: unknown): Promise<void> } }) => {
      await state.set({ blob: "x".repeat(64_000) })
      await untilAborted(signal)
    })
    const first = host("a", defineDaemon({ run: runs }))
    const standby = host("b", defineDaemon({ run: runs }))
    await vi.waitFor(() => expect(runs).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(heartbeat.mock.calls.length).toBeGreaterThanOrEqual(3))

    expect(read).not.toHaveBeenCalled()
    expect(readMetadata).toHaveBeenCalledTimes(1)

    installDaemonHost(first)
    const listed = await listDaemons()
    expect(listed).toEqual([expect.objectContaining({ name: "reader", status: "running" })])
    expect(listed[0]).not.toHaveProperty("state")
    expect(read).not.toHaveBeenCalled()
    expect(readMetadata).toHaveBeenCalledTimes(2)

    expect(await standby.restart()).toBe("requested")
    await vi.waitFor(() => expect(runs).toHaveBeenCalledTimes(2))
    expect(read).not.toHaveBeenCalled()
  })
})
