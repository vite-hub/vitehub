import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate } from "node:timers/promises"

import { ViteHubError } from "@vite-hub/runtime"
import { onRunFailed } from "@vite-hub/runtime/internal/run-failed"
import { registerRunScope } from "@vite-hub/runtime/internal/run-scope"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { normalizeQueueOptions } from "../src/config.ts"
import { queueErrorDiagnostics } from "../src/error-diagnostics.ts"
import { closeLocalQueues, startLocalQueue, useLocalQueueEngine } from "../src/internal/runtime/local-client.ts"
import { missingQueueDefinitionError, setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import { createLocalQueueClient, createLocalQueueEngine as newLocalQueueEngine, localQueueDeadLimit, localQueueDeliveryRules } from "../src/drivers/local.ts"
import { defaultQueueRetries } from "../src/internal/retries.ts"
import { namedQueueHandle } from "../src/runtime/client.ts"
import { createQueueClient } from "../src/internal/runtime/create-client.ts"
import { listQueues } from "../src/runtime/operations.ts"
import { createLocalQueueRuntimeClient } from "../src/internal/runtime/local-client.ts"

import type { RunFailedEvent } from "@vite-hub/runtime/internal/run-failed"
import type { QueueDefinition, QueueJob } from "../src/types.ts"

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return { ...actual, rename: vi.fn(actual.rename), readFile: vi.fn(actual.readFile), rm: vi.fn(actual.rm), writeFile: vi.fn(actual.writeFile) }
})

let base: string
const engines = new Set<ReturnType<typeof newLocalQueueEngine>>()

function createLocalQueueEngine(options: Parameters<typeof newLocalQueueEngine>[0]) {
  const engine = newLocalQueueEngine(options)
  engines.add(engine)
  return engine
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "vitehub-queue-local-"))
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(async () => {
  closeLocalQueues()
  for (const engine of engines) engine.close()
  engines.clear()
  setQueueRuntimeConfig(undefined)
  setQueueRuntimeRegistry(undefined)
  vi.restoreAllMocks()
  await rm(base, { force: true, recursive: true })
})

async function storedJobs() {
  const names = (await readdir(base)).filter(name => name.endsWith(".json"))
  return await Promise.all(names.map(async name => JSON.parse(await readFile(join(base, name), "utf8")) as { attempts: number, state: string, error?: { code?: string } }))
}

const defaultMaxAttempts = defaultQueueRetries.limit + 1

function engineFor(definitions: Record<string, QueueDefinition>, retryDelayMs = () => 0) {
  return createLocalQueueEngine({
    base,
    load: async name => definitions[name],
    missing: missingQueueDefinitionError,
    retryDelayMs,
  })
}

function gate<T = void>() {
  let release!: (value: T) => void
  const promise = new Promise<T>(resolve => { release = resolve })
  return { promise, release }
}

function install(definitions: Record<string, QueueDefinition>) {
  setQueueRuntimeConfig(normalizeQueueOptions({ base }, { hosting: "node-server" })!, createLocalQueueRuntimeClient)
  setQueueRuntimeRegistry(Object.fromEntries(Object.entries(definitions).map(([name, definition]) => [name, async () => definition])))
  startLocalQueue(normalizeQueueOptions({ base }, { hosting: "node-server" })!)
}

describe("local queue provider config", () => {
  it.each([true, false])("rejects a different disclosure mode for a cached directory (development: %s)", async (development) => {
    const config = { base, development, driver: "local" } as const
    const engine = useLocalQueueEngine(config)
    expect(useLocalQueueEngine({ ...config, development: development ? true : undefined })).toBe(engine)
    await expect(createLocalQueueRuntimeClient({ ...config, base: join(base, "."), development: !development, queue: "welcome" })).rejects.toMatchObject({ code: "QUEUE_LOCAL_MODE_MISMATCH" })
    expect(() => startLocalQueue({ ...config, development: !development })).toThrow(expect.objectContaining({ code: "QUEUE_LOCAL_MODE_MISMATCH" }))
  })

  it("ignores a development flag passed to the public client", async () => {
    const options = { base, development: true, driver: "local", queue: "welcome", rules: "vercel" } as const
    setQueueRuntimeRegistry({ welcome: async () => ({ run: async () => { throw new Error("SMTP down") } }) })
    const client = await createQueueClient(options)
    const engine = useLocalQueueEngine({ base, driver: "local", rules: "vercel" })!

    await client.send({})

    await vi.waitFor(async () => expect((await engine.jobs())[0]?.error).toEqual({ message: "[vitehub] Queue Delivery failed.", name: "Error" }))
    await vi.waitFor(async () => expect((await engine.status()).queues.welcome?.running).toBe(0))
    expect(console.error).toHaveBeenCalledWith("[vitehub:queue] Queue Delivery failed.", expect.objectContaining({ error: { message: "[vitehub] Queue Delivery failed.", name: "Error" } }))
  })

  it("is the default provider for a Node server", () => {
    expect(normalizeQueueOptions(undefined, { hosting: "node-server" })).toEqual({ base: ".vitehub/data/queue", driver: "local" })
    expect(normalizeQueueOptions({ driver: "local", base: " data/jobs " })).toEqual({ base: "data/jobs", driver: "local" })
  })
})

describe("local queue delivery", () => {
  it("runs each job inside the run scopes, such as the Workspace scope that drops a failed job's writes", async () => {
    const events: string[] = []
    registerRunScope(async (run) => {
      events.push("enter")
      try {
        await run()
      }
      finally {
        events.push("leave")
      }
    })
    install({ welcome: { run: async () => { events.push("handler") } } })

    await namedQueueHandle("welcome").send({})

    await vi.waitFor(() => expect(events).toEqual(["enter", "handler", "leave"]))
  })

  it("fails the run scope when the handler's HTTP response or its timeout fails the attempt", async () => {
    const failed: unknown[] = []
    registerRunScope(async (run) => {
      try {
        await run()
      }
      catch (error) {
        failed.push(error)
        throw error
      }
    })
    const engine = engineFor({
      retry: { run: () => new Response(null, { status: 503 }) },
      stuck: { run: () => new Promise(() => {}), timeout: "50ms" },
    }, () => 60_000)

    await engine.enqueue("retry", [{ id: "retry-1", payload: {} }])
    await engine.enqueue("stuck", [{ id: "stuck-1", payload: {} }])

    await vi.waitFor(() => expect(failed).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 503 }),
      expect.objectContaining({ code: "QUEUE_JOB_TIMEOUT" }),
    ])))
  })

  it("runs the Queue Definition after namedQueueHandle().send() accepts the job", async () => {
    const handler = vi.fn(async (_job: QueueJob) => {})
    install({ welcome: { run: handler } })

    const [error, result] = await namedQueueHandle("welcome").send({ at: new Date(0), email: "ada@example.com" })

    expect(error).toBeUndefined()
    expect(result).toEqual({ messageId: expect.stringMatching(/^queue_/), status: "queued" })
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    expect(handler).toHaveBeenCalledWith({ attempts: 1, enqueuedAt: expect.any(Date), id: result?.messageId, payload: { at: "1970-01-01T00:00:00.000Z", email: "ada@example.com" }, retry: expect.any(Function), signal: expect.any(AbortSignal) })
    await vi.waitFor(async () => expect(await storedJobs()).toEqual([]))
  })

  it("logs once where it stores the jobs", () => {
    install({ welcome: { run: async () => {} } })

    expect(console.warn).toHaveBeenCalledOnce()
    expect(vi.mocked(console.warn).mock.calls[0]![0]).toContain(`stores jobs in ${base}`)
    expect(vi.mocked(console.warn).mock.calls[0]![0]).toContain("not a move to another host or a new container")
  })

  it("waits for delay", async () => {
    const handler = vi.fn(async () => {})
    install({ welcome: { run: handler } })
    const queue = namedQueueHandle("welcome")

    const started = Date.now()
    await queue.send({}, { delay: "300ms" })
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(handler).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    expect(Date.now() - started).toBeGreaterThanOrEqual(290)
  })

  it("keeps the delayed queue timer across other deliveries and an early retry", async () => {
    const delivered: string[] = []
    const run = async ({ id }: QueueJob) => { delivered.push(id) }
    const engine = engineFor({ mail: { run }, reports: { run } })
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    try {
      await engine.enqueue("reports", [
        { delaySeconds: 30, id: "later", payload: null },
        { delaySeconds: 60, id: "retry", payload: null },
      ])
      await engine.enqueue("mail", [{ id: "now", payload: null }])
      await vi.waitFor(async () => expect(await engine.job("now")).toBeUndefined())
      await engine.retry("retry")
      await vi.waitFor(async () => expect(await engine.job("retry")).toBeUndefined())
      expect(delivered).toEqual(["now", "retry"])
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(async () => expect(await engine.job("later")).toBeUndefined())
      expect(delivered).toEqual(["now", "retry", "later"])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("runs a job again after the job.retry delay, counts the attempt, and logs no error", async () => {
    const handler = vi.fn(async (job: QueueJob) => job.attempts === 1 ? job.retry({ delay: "1s" }) : undefined)
    const onError = vi.fn()
    const engine = engineFor({ welcome: { run: handler, onError } })

    const started = Date.now()
    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    await vi.waitFor(async () => expect((await engine.jobs())[0]).toMatchObject({ attempts: 1, state: "pending" }))
    expect((await engine.jobs())[0]?.error).toBeUndefined()

    await vi.waitFor(async () => expect(await storedJobs()).toEqual([]), { timeout: 5_000 })
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_000)
    expect(handler.mock.calls.map(([job]) => job.attempts)).toEqual([1, 2])
    expect(onError).not.toHaveBeenCalled()
    expect(console.error).not.toHaveBeenCalledWith("[vitehub:queue] Queue Delivery failed.", expect.anything())
  }, 10_000)

  it.each([
    ["QUEUE_RETRY_EXHAUSTED", { delay: "0s" }, [1, 2]],
    ["QUEUE_RETRY_DELAY_TOO_LONG", { delay: "61m" }, [1]],
  ] as const)("keeps a job as a dead job with %s after job.retry(%j)", async (code, options, attempts) => {
    const handler = vi.fn(async (job: QueueJob) => job.retry(options))
    const engine = engineFor({ welcome: { run: handler, retries: { limit: 1 } } })

    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])

    await vi.waitFor(async () => expect(await storedJobs()).toEqual([expect.objectContaining({ error: expect.objectContaining({ code }), state: "dead" })]), { timeout: 5_000 })
    expect(handler.mock.calls.map(([job]) => job.attempts)).toEqual(attempts)
  })

  it("keeps a job for a missing Queue Definition as a dead job", async () => {
    const engine = engineFor({})

    await engine.enqueue("gone", [{ id: "job-1", payload: {} }])

    await vi.waitFor(async () => expect((await engine.status()).queues.gone?.dead).toBe(1))
  })

  it("fails an attempt at its timeout, aborts the signal, and runs the next job", async () => {
    const ran: unknown[] = []
    let aborted: unknown
    const handler = (job: QueueJob) => {
      if (job.payload !== "stuck") return void ran.push(job.payload)
      job.signal.addEventListener("abort", () => { aborted = job.signal.reason })
      return new Promise(() => {})
    }
    const engine = engineFor({ welcome: { run: handler, timeout: "50ms" } }, () => 60_000)

    await engine.enqueue("welcome", [{ id: "stuck", payload: "stuck" }, { id: "next", payload: "next" }])

    await vi.waitFor(() => expect(ran).toEqual(["next"]))
    expect(aborted).toMatchObject({ code: "QUEUE_JOB_TIMEOUT" })
    expect(await storedJobs()).toEqual([expect.objectContaining({ attempts: 1, error: expect.objectContaining({ code: "QUEUE_JOB_TIMEOUT" }), state: "pending" })])
  })

  it("runs one job at a time unless the definition sets concurrency", async () => {
    let active = 0
    let peak = 0
    const handler = async () => {
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setTimeout(resolve, 20))
      active--
    }
    const engine = engineFor({ one: { run: handler }, three: { run: handler, concurrency: 3 } })

    await engine.enqueue("one", [1, 2, 3, 4].map(n => ({ id: `job-${n}`, payload: n })))
    await vi.waitFor(async () => expect((await engine.status()).queues).toEqual({}))
    expect(peak).toBe(1)

    peak = 0
    await engine.enqueue("three", [1, 2, 3, 4, 5, 6].map(n => ({ id: `job-${n}`, payload: n })))
    await vi.waitFor(async () => expect((await engine.status()).queues).toEqual({}))
    expect(peak).toBe(3)
  })

  it("loads the Queue Definition once per delivered job", async () => {
    const handler = vi.fn(async () => {})
    const load = vi.fn(async () => ({ run: handler }))
    const engine = createLocalQueueEngine({
      base,
      load,
      missing: missingQueueDefinitionError,
    })

    await engine.enqueue("welcome", [1, 2, 3].map(n => ({ id: `once-${n}`, payload: n })))
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(3))
    expect(load).toHaveBeenCalledTimes(3)
  })
})

describe("local queue.failed", () => {
  const eventually = { timeout: 20_000 }
  let events: RunFailedEvent[]
  let stop: () => void
  beforeEach(() => {
    events = []
    stop = onRunFailed(event => { events.push(event) })
  })
  afterEach(() => stop())

  it("sends queue.failed once, after the last attempt, and not for an attempt that runs again", async () => {
    const handler = vi.fn(async () => { throw new ViteHubError("SMTP_DOWN", "SMTP down.") })
    const engine = engineFor({ welcome: { retries: { limit: 2 }, run: handler } })
    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])

    await vi.waitFor(async () => expect((await engine.status()).queues.welcome?.dead).toBe(1), eventually)
    expect(handler).toHaveBeenCalledTimes(3)
    expect(events).toEqual([{ error: { code: "SMTP_DOWN", message: "SMTP down." }, event: "queue.failed", failedAt: expect.any(String), jobId: "job-1", queue: "welcome" }])
    expect(events[0]!.failedAt).toBe((await engine.job("job-1"))!.failedAt!.toISOString())
  })

  it("sends queue.failed after one attempt for a non-retryable error, with the stored safe message", async () => {
    const engine = engineFor({ welcome: { run: async () => { throw Object.assign(new Error("bad payload for ada@example.com"), { isRetryable: false }) } } })
    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])

    await vi.waitFor(() => expect(events).toHaveLength(1), eventually)
    expect(events[0]).toMatchObject({ error: { message: "[vitehub] Queue Delivery failed." }, jobId: "job-1" })
    expect((await storedJobs())[0]).toMatchObject({ attempts: 1, state: "dead" })
  })

  it("sends queue.failed when the process stopped during the last attempt", async () => {
    const first = engineFor({ welcome: { retries: { limit: 0 }, run: async () => {} } })
    await first.enqueue("welcome", [{ delaySeconds: 60, id: "job-1", payload: {} }])
    first.close()
    const [stored] = await readdir(base).then(names => names.filter(name => name.endsWith(".json")))
    const job = JSON.parse(await readFile(join(base, stored!), "utf8")) as Record<string, unknown>
    await writeFile(join(base, stored!), JSON.stringify({ ...job, attempts: 1, availableAt: 0 }))

    const handler = vi.fn(async () => {})
    await engineFor({ welcome: { retries: { limit: 0 }, run: handler } }).start()

    await vi.waitFor(() => expect(events).toMatchObject([{ error: { message: "[vitehub] The process stopped during the last attempt of this job." }, jobId: "job-1" }]), eventually)
    expect(handler).not.toHaveBeenCalled()
  })

  it("sends queue.failed when a job expires", async () => {
    const engine = createLocalQueueEngine({ base, load: async () => ({ run: async () => {} }), missing: missingQueueDefinitionError, rules: localQueueDeliveryRules.vercel })
    await engine.enqueue("welcome", [{ delaySeconds: 120, id: "job-1", payload: {}, retentionSeconds: 60 }])
    const [stored] = await readdir(base).then(names => names.filter(name => name.endsWith(".json")))
    const job = JSON.parse(await readFile(join(base, stored!), "utf8")) as Record<string, unknown>
    engine.close()
    await writeFile(join(base, stored!), JSON.stringify({ ...job, expiresAt: Date.now() - 1 }))

    await engineFor({}).start()

    await vi.waitFor(() => expect(events).toMatchObject([{ error: { message: "[vitehub] The job expired at the end of its retention period." }, jobId: "job-1", queue: "welcome" }]), eventually)
  })

  it("keeps the job dead when a listener throws", async () => {
    stop()
    stop = onRunFailed(() => { throw new Error("alert down") })
    const engine = engineFor({ welcome: { retries: { limit: 0 }, run: async () => { throw new Error("SMTP down") } } })
    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])

    await vi.waitFor(async () => expect((await engine.status()).queues.welcome).toEqual({ dead: 1, pending: 0, running: 0 }), eventually)
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith("[vitehub] A listener of queue.failed failed.", expect.any(Error)), eventually)
  })
})

describe("local queue durability", () => {
  it("delivers a job that was waiting when the process stopped", async () => {
    const first = engineFor({ welcome: { run: async () => { throw new Error("the first process must not deliver it") } } })
    await first.enqueue("welcome", [{ delaySeconds: 0.2, id: "job-1", payload: { email: "ada@example.com" } }])
    first.close()

    const handler = vi.fn(async () => {})
    const second = engineFor({ welcome: { run: handler } })
    expect((await second.status()).queues.welcome).toEqual({ dead: 0, pending: 1, running: 0 })

    await vi.waitFor(() => expect(handler).toHaveBeenCalledWith({ attempts: 1, enqueuedAt: expect.any(Date), id: "job-1", payload: { email: "ada@example.com" }, retry: expect.any(Function), signal: expect.any(AbortSignal) }))
    await vi.waitFor(async () => expect(await storedJobs()).toEqual([]))
  })

  it.each(["dead", "pending"] as const)("redacts recovered %s handler errors outside development", async (state) => {
    const error = new TypeError("SMTP down for ada@example.com")
    if (state === "pending") error.stack = undefined
    const options = {
      base,
      load: async () => ({ run: async () => { throw error }, retries: { limit: state === "dead" ? 0 : 3 } }),
      missing: missingQueueDefinitionError,
      retryDelayMs: () => 60_000,
    }
    const first = createLocalQueueEngine({ ...options, development: true })
    try {
      await first.enqueue("welcome", [{ id: "job-1", payload: { email: "ada@example.com" } }])
      await vi.waitFor(async () => expect((await first.status()).queues.welcome).toEqual({ dead: state === "dead" ? 1 : 0, pending: state === "pending" ? 1 : 0, running: 0 }))
    }
    finally {
      first.close()
    }

    const dev = createLocalQueueEngine({ ...options, development: true })
    try {
      expect((await dev.job("job-1"))?.error).toEqual({ message: error.message, name: error.name, ...(error.stack ? { stack: error.stack } : {}) })
    }
    finally {
      dev.close()
    }

    const production = createLocalQueueEngine(options)
    try {
      const redacted = { message: "[vitehub] Queue Delivery failed.", name: "Error" }
      expect(await production.jobs()).toMatchObject([{ error: redacted, state }])
      const job = await production.job("job-1")
      expect(job?.error).toEqual(redacted)
      expect(job?.payload).toEqual({ email: "ada@example.com" })
      expect(await storedJobs()).toEqual([expect.objectContaining({ error: redacted, payload: { email: "ada@example.com" }, state })])
    }
    finally {
      production.close()
    }
  })

  it.each([
    queueErrorDiagnostics.QUEUE_DISABLED(),
    new ViteHubError("WELCOME_REJECTED", "Mailer rejected the address."),
  ])("keeps a coded handler error after production reopens a dev store (%s)", async (error) => {
    const first = createLocalQueueEngine({
      base,
      development: true,
      load: async () => ({ run: async () => { throw error }, retries: { limit: 0 } }),
      missing: missingQueueDefinitionError,
    })
    try {
      await first.enqueue("welcome", [{ id: "job-1", payload: {} }])
      await vi.waitFor(async () => expect((await first.status()).queues.welcome).toEqual({ dead: 1, pending: 0, running: 0 }))
    }
    finally {
      first.close()
    }

    const second = engineFor({})
    try {
      expect((await second.job("job-1"))?.error).toEqual((await first.job("job-1"))?.error)
      expect((await second.job("job-1"))?.error?.code).toBe(error.code)
    }
    finally {
      second.close()
    }
  })
})

describe("local queue client", () => {
  describe("dedupeFor", () => {
    it("rejects a send when its window cannot be saved and lets the caller retry", async () => {
      const first = engineFor({})
      const client = createLocalQueueClient(first, "welcome")
      const key = { dedupeFor: "1h", delay: "1m", idempotencyKey: "once" } as const
      const { writeFile: write } = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")
      vi.mocked(writeFile).mockImplementationOnce(write).mockRejectedValueOnce(Object.assign(new Error("Disk full"), { code: "ENOSPC" }))

      expect((await client.send({}, key))[0]).toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })
      expect(await first.jobs()).toEqual([])
      expect(await storedJobs()).toEqual([])
      const [, retry] = await client.send({}, key)
      expect(retry?.status).toBe("queued")
      first.close()

      const second = engineFor({})
      expect(await second.jobs()).toHaveLength(1)
      expect((await createLocalQueueClient(second, "welcome").send({}, key))[1]).toEqual({ ...retry, status: "duplicate" })
    })

    it("holds the accepted ID when a live job gains a dedupe window", async () => {
      const engine = engineFor({ welcome: { run: () => {} } })
      const client = createLocalQueueClient(engine, "welcome")
      const key = { idempotencyKey: "existing" }
      const [error, first] = await client.send({}, { ...key, delay: "1h" })
      expect(error).toBeUndefined()
      expect(first?.messageId).toBeDefined()
      expect(await client.send({}, { ...key, dedupeFor: "1h" })).toEqual([undefined, { ...first, status: "duplicate" }])
      await engine.clear({ state: "pending" })
      expect(await client.send({}, key)).toEqual([undefined, { ...first, status: "duplicate" }])
      expect(await engine.jobs()).toEqual([])
    })

    afterEach(() => vi.useRealTimers())

    it("keeps a key taken after the job has run, until the window ends", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
      const handler = vi.fn(async () => {})
      const engine = engineFor({ welcome: { run: handler } })
      const client = createLocalQueueClient(engine, "welcome")

      const [, first] = await client.send({ n: 1 }, { dedupeFor: "24h", idempotencyKey: "capture:a.com" })
      await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1))
      await vi.waitFor(async () => expect(await storedJobs()).toEqual([]))

      vi.setSystemTime(new Date("2026-01-01T23:00:00Z"))
      const [, again] = await client.send({ n: 2 }, { idempotencyKey: "capture:a.com" })
      expect(again?.messageId).toBe(first?.messageId)
      const [, otherKey] = await client.send({ n: 3 }, { dedupeFor: "24h", idempotencyKey: "capture:b.com" })
      expect(otherKey?.messageId).not.toBe(first?.messageId)

      vi.setSystemTime(new Date("2026-01-02T00:00:01Z"))
      const [, next] = await client.send({ n: 4 }, { dedupeFor: "24h", idempotencyKey: "capture:a.com" })
      expect(next?.messageId).not.toBe(first?.messageId)
      await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(3))
      await vi.waitFor(async () => expect(await storedJobs()).toEqual([]))
    })

    it("keeps the window after a restart and forgets it on clear()", async () => {
      const first = engineFor({ welcome: { run: async () => {} } })
      const [, sent] = await createLocalQueueClient(first, "welcome").send({}, { dedupeFor: "1h", idempotencyKey: "k" })
      await vi.waitFor(async () => expect(await storedJobs()).toEqual([]))
      first.close()

      const second = engineFor({ welcome: { run: async () => {} } })
      const client = createLocalQueueClient(second, "welcome")
      expect((await client.send({}, { idempotencyKey: "k" }))[1]?.messageId).toBe(sent?.messageId)
      await second.clear()
      expect((await client.send({}, { idempotencyKey: "k" }))[1]?.messageId).not.toBe(sent?.messageId)
      await vi.waitFor(async () => expect(await storedJobs()).toEqual([]))
    })

    it("needs an idempotencyKey and a duration", async () => {
      const client = createLocalQueueClient(engineFor({}), "welcome")
      expect((await client.send({}, { dedupeFor: "1h" }))[0]).toMatchObject({ code: "QUEUE_DEDUPE_NEEDS_KEY" })
      // @ts-expect-error A number is not a Duration.
      expect((await client.send({}, { dedupeFor: 60, idempotencyKey: "k" }))[0]).toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
      expect(await storedJobs()).toEqual([])
    })
  })

  it("rejects options that only a hosted provider has", async () => {
    const client = createLocalQueueClient(engineFor({}), "welcome")

    const [error] = await client.send({}, { contentType: "json", region: "iad1" })

    expect(error).toMatchObject({ code: "QUEUE_OPERATION_UNSUPPORTED", why: "The local driver cannot run `contentType`. The local driver keeps payloads as JSON. `contentType` is a Cloudflare option." })
    expect(await storedJobs()).toEqual([])
  })

  it("returns QUEUE_PROVIDER_FAILED for a payload that is not JSON", async () => {
    const client = createLocalQueueClient(engineFor({}), "welcome")

    const [error] = await client.send({ id: 1n })

    expect(error).toMatchObject({ code: "QUEUE_PROVIDER_FAILED", why: "The local queue provider failed during send." })
  })

  it("sends a batch", async () => {
    const handler = vi.fn(async () => {})
    const client = createLocalQueueClient(engineFor({ welcome: { run: handler } }), "welcome")

    const [error, results] = await client.sendBatch([{ payload: 1 }, { payload: 2, delay: "0s" }])

    expect(error).toBeUndefined()
    expect(results).toEqual([{ messageId: expect.stringMatching(/^queue_/), status: "queued" }, { messageId: expect.stringMatching(/^queue_/), status: "queued" }])
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2))
  })

  it("needs a queue name for a direct client", async () => {
    await expect(createQueueClient({ driver: "local", base })).rejects.toMatchObject({ code: "QUEUE_MISSING_QUEUE" })
    await expect(createQueueClient({ driver: "local", base, queue: "welcome" })).resolves.toMatchObject({ driver: "local", queue: "welcome" })
  })
})

describe("local queue inspection", () => {
  it("reserves dead jobs and their keys against concurrent retries and sends", async () => {
    const handler = vi.fn<(job: QueueJob) => unknown>(() => { throw new Error("offline") })
    const engine = engineFor({ welcome: { run: handler } })
    await engine.enqueue("welcome", [{ id: "dead", idempotencyKey: "same", payload: "original" }])
    await vi.waitFor(async () => expect((await engine.jobs())[0]?.state).toBe("dead"))
    const entered = gate()
    const write = gate()
    const delivery = gate()
    const delivered = gate<unknown>()
    handler.mockImplementation(async (job) => {
      delivered.release(job.payload)
      await delivery.promise
    })
    const actual = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).writeFile
    vi.mocked(writeFile).mockImplementationOnce(async (path, data, options) => {
      entered.release()
      await write.promise
      return actual(path, data, options)
    })
    const first = engine.retryDead("welcome")
    await entered.promise
    const readCount = vi.mocked(readFile).mock.calls.length
    const second = engine.retryDead("welcome")
    const sent = engine.enqueue("welcome", [{ delaySeconds: 3600, id: "duplicate", idempotencyKey: "same", payload: "duplicate" }])
    const results = Promise.all([first, second, sent])
    try {
      await setImmediate()
      write.release()
      await expect(results).resolves.toEqual([{ retried: 1, skipped: [] }, { retried: 0, skipped: [] }, ["dead"]])
      await expect(delivered.promise).resolves.toBe("original")
      expect(vi.mocked(readFile).mock.calls.length).toBeGreaterThan(readCount)
    }
    finally {
      write.release()
      delivery.release()
      await results.catch(() => {})
    }
    await vi.waitFor(async () => expect(await readdir(base)).toEqual([]))
  })

  it("pages stored jobs with a cursor, keeps jobs of one batch in one order, and ends without a cursor", async () => {
    const engine = engineFor({ welcome: { run: async () => undefined }, other: { run: async () => undefined } })
    const ids = Array.from({ length: 7 }, (_, index) => `batch-${index}`)
    await engine.enqueue("welcome", ids.map(id => ({ delaySeconds: 3600, id, payload: id })))
    await engine.enqueue("other", [{ delaySeconds: 3600, id: "later", payload: "later" }])

    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = await engine.jobsPage({ cursor, limit: 3 })
      expect(page.jobs.length).toBeLessThanOrEqual(3)
      seen.push(...page.jobs.map(job => job.id))
      cursor = page.cursor
      pages += 1
    } while (cursor)

    expect(pages).toBe(3)
    expect(seen).toHaveLength(8)
    expect(seen.toSorted()).toEqual([...ids, "later"].toSorted())
    expect((await engine.jobsPage({ limit: 8 })).cursor).toBeUndefined()
    expect((await engine.jobsPage({ limit: 3, queue: "welcome", state: "pending" })).jobs).toHaveLength(3)
    expect((await engine.jobsPage({ queue: "other" })).jobs.map(job => job.id)).toEqual(["later"])
    await expect(engine.jobsPage({ cursor: "not-a-cursor" })).rejects.toMatchObject({ code: "QUEUE_JOBS_CURSOR_INVALID" })
    const invalidPosition = Buffer.from(JSON.stringify({ at: "not-a-timestamp", id: "some-key" })).toString("base64url")
    await expect(engine.jobsPage({ cursor: invalidPosition })).rejects.toMatchObject({ code: "QUEUE_JOBS_CURSOR_INVALID" })
  })

  it("shows a job as running until its dead state is in the job file", async () => {
    let fail = true
    const engine = engineFor({ welcome: { run: async () => { if (fail) throw new Error("SMTP down") } } })
    const actual = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).writeFile
    let reached!: () => void
    const writingDead = new Promise<void>(resolve => { reached = resolve })
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    vi.mocked(writeFile).mockImplementation(async (path, data, options) => {
      if ((JSON.parse(String(data)) as { state: string }).state === "dead") {
        reached()
        await held
      }
      return await actual(path, data, options)
    })

    try {
      await engine.enqueue("welcome", [{ id: "job-1", idempotencyKey: "same", payload: {} }])
      await writingDead
      await expect(engine.jobs()).resolves.toMatchObject([{ id: "job-1", state: "running" }])
      await expect(engine.jobsPage({ state: "running" })).resolves.toMatchObject({ jobs: [{ id: "job-1", state: "running" }] })
      await expect(engine.jobsPage({ state: "dead" })).resolves.toEqual({ jobs: [] })
      await expect(engine.status()).resolves.toMatchObject({ queues: { welcome: { dead: 0, running: 1 } } })
      await expect(engine.retry("job-1")).resolves.toBe("running")

      await expect(engine.enqueue("welcome", [{ id: "job-2", idempotencyKey: "same", payload: {} }])).resolves.toEqual(["job-1"])

      release()
      await vi.waitFor(async () => expect(await engine.jobs()).toMatchObject([{ id: "job-1", state: "dead" }]))
      await expect(engine.jobsPage({ state: "running" })).resolves.toEqual({ jobs: [] })
      await expect(engine.jobsPage({ state: "dead" })).resolves.toMatchObject({ jobs: [{ id: "job-1", state: "dead" }] })
      fail = false
      await expect(engine.retry("job-1")).resolves.toMatchObject({ attempts: 0, id: "job-1" })
      await vi.waitFor(async () => expect(await engine.jobs()).toEqual([]))
    }
    finally {
      release()
      engine.close()
      vi.mocked(writeFile).mockImplementation(actual)
    }
  })

  it("counts jobs in a queue named constructor", async () => {
    install({ constructor: { run: async () => {} } })
    const queue = namedQueueHandle("constructor")
    await expect(queue.stats()).resolves.toEqual([undefined, { dead: 0, pending: 0, running: 0 }])
    await queue.send({}, { delay: "1m" })
    await expect(queue.stats()).resolves.toEqual([undefined, { dead: 0, pending: 1, running: 0 }])
    await expect(listQueues()).resolves.toMatchObject({ queues: [{ name: "constructor", pending: 1 }] })
  })

  it("lists the storage, its durability, and the job counts", async () => {
    install({ digest: { run: async () => {} }, welcome: { concurrency: 3, run: async () => {} } })
    await namedQueueHandle("welcome").send({}, { delay: "1m" })

    await expect(listQueues()).resolves.toEqual({
      driver: "local",
      queues: [
        { concurrency: { limit: 1, scope: "process" }, dead: 0, name: "digest", pending: 0, running: 0 },
        { concurrency: { limit: 3, scope: "process" }, dead: 0, name: "welcome", pending: 1, running: 0 },
      ],
      storage: { base, deadLimit: 100, durability: "single-host" },
    })
  })
})

describe("local queue review regressions", () => {
  it("waits for a failed reservation before accepting an overlapping idempotent send", async () => {
    const handler = vi.fn(async () => {})
    const engine = engineFor({ welcome: { run: handler } })
    const client = createLocalQueueClient(engine, "welcome")
    await engine.start()
    let rejectWrite!: (error: Error) => void
    let writing!: () => void
    const started = new Promise<void>(resolve => { writing = resolve })
    vi.mocked(writeFile).mockImplementationOnce(() => {
      writing()
      return new Promise((_, reject) => { rejectWrite = reject })
    })

    const first = client.send(1, { idempotencyKey: "signup-ada" })
    await started
    let accepted = false
    const second = client.send(2, { idempotencyKey: "signup-ada" }).then(result => {
      accepted = !result[0]
      return result
    })
    await setImmediate()
    const acceptedBeforePersistence = accepted
    rejectWrite(new Error("ENOSPC: no space left on device"))

    const [[firstError], [secondError, sent]] = await Promise.all([first, second])
    expect(firstError).toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })
    expect(acceptedBeforePersistence).toBe(false)
    expect(secondError).toBeUndefined()
    expect(sent?.status).toBe("queued")
    await vi.waitFor(() => expect(handler).toHaveBeenCalledWith(expect.objectContaining({ payload: 2 })))
    await vi.waitFor(async () => expect(await storedJobs()).toEqual([]))
    engine.close()
  })

  it("does not consume attempts when the pre-handler write fails", async () => {
    const handler = vi.fn(async () => {})
    const engine = engineFor({ welcome: { run: handler } })
    const actual = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).writeFile
    let failures = 0
    vi.mocked(writeFile).mockImplementation(async (path, data, options) => {
      const job = JSON.parse(String(data)) as { attempts: number, state: string }
      if (job.state === "pending" && job.attempts > 0 && failures < defaultMaxAttempts + 1) {
        failures++
        throw new Error("ENOSPC: no space left on device")
      }
      return await actual(path, data, options)
    })

    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])

    await vi.waitFor(() => expect(handler).toHaveBeenCalledWith(expect.objectContaining({ attempts: 1 })), { timeout: 5_000 })
    expect(failures).toBe(defaultMaxAttempts + 1)
    await vi.waitFor(async () => expect(await storedJobs()).toEqual([]))
    engine.close()
  })

  it("does not recover half a batch after a stop between job renames", async () => {
    const engine = engineFor({})
    const client = createLocalQueueClient(engine, "welcome")
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")
    const snapshot = join(base, "snapshot")
    await actual.mkdir(snapshot)
    const copied = gate()
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      try {
        await actual.rename(from, to)
        for (const name of await readdir(base)) {
          if (name !== "snapshot") await actual.copyFile(join(base, name), join(snapshot, name))
        }
      }
      finally {
        copied.release()
      }
    }).mockImplementationOnce(async (from, to) => {
      await copied.promise
      return actual.rename(from, to)
    })
    const [error] = await client.sendBatch([{ payload: 1, delay: "1m" }, { payload: 2, delay: "1m" }])
    expect(error).toBeUndefined()
    engine.close()
    expect(await engineFor({}).jobs()).toHaveLength(2)

    const recovered = createLocalQueueEngine({ base: snapshot, load: async () => undefined, missing: missingQueueDefinitionError })
    expect(await recovered.jobs()).toEqual([])
    expect(await readdir(snapshot)).toEqual([])
  })

  it.each(["job", "marker"])("delivers healthy jobs when an unfinished batch %s cannot be deleted", async (blocked) => {
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")
    const batch = "batch-00000000-0000-4000-8000-000000000000"
    const marker = `${batch}.pending`
    const stuck = blocked === "job" ? `${batch}.0.json` : marker
    await actual.writeFile(join(base, marker), "")
    for (const key of [`${batch}.0`, `${batch}.1`, "healthy"]) {
      await actual.writeFile(join(base, `${key}.json`), JSON.stringify({ attempts: 0, availableAt: 0, enqueuedAt: 0, id: key, key, payload: key, queue: "welcome", state: "pending" }))
    }
    const error = Object.assign(new Error("File busy"), { code: "EBUSY" })
    vi.mocked(rm).mockImplementation(async (path, options) => {
      if (path === join(base, stuck)) throw error
      return actual.rm(path, options)
    })
    const handler = vi.fn(async () => {})
    const first = engineFor({ welcome: { run: handler } })
    try {
      await first.start()
      const remaining = blocked === "job" ? [stuck, marker] : [marker]
      await vi.waitFor(async () => expect((await readdir(base)).sort()).toEqual(remaining))
      expect(await first.jobs()).toEqual([])
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({ id: "healthy" }))
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining(stuck), error)
    }
    finally {
      first.close()
      vi.mocked(rm).mockImplementation(actual.rm)
    }
    const second = engineFor({ welcome: { run: handler } })
    await second.start()
    expect(await readdir(base)).toEqual([])
    expect(handler).toHaveBeenCalledOnce()
  })

  it("stores no job of a batch when one file cannot be written", async () => {
    const handler = vi.fn(async () => {})
    const engine = engineFor({ welcome: { run: handler } })
    const client = createLocalQueueClient(engine, "welcome")
    await engine.start()
    const actual = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).writeFile
    vi.mocked(writeFile)
      .mockImplementationOnce(actual)
      .mockImplementationOnce(async () => { throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }) })

    const items = [
      { payload: 1, idempotencyKey: "ada" },
      { payload: 2 },
      { payload: 3, idempotencyKey: "ada" },
    ]
    const [error] = await client.sendBatch(items)

    expect(error).toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })
    expect(await readdir(base)).toEqual([])
    expect((await engine.status()).queues).toEqual({})

    const [retryError, sent] = await client.sendBatch(items)
    expect(retryError).toBeUndefined()
    expect(sent?.map(job => job.status)).toEqual(["queued", "queued", "duplicate"])
    expect(sent?.[2].messageId).toBe(sent?.[0].messageId)
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2))
  })

  it("does not run a finished job again when its file cannot be deleted", async () => {
    const handler = vi.fn(async () => {})
    const engine = engineFor({ welcome: { run: handler } })
    await engine.start()
    const actual = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).rm
    let failed = false
    vi.mocked(rm).mockImplementation(async (path, options) => {
      if (!failed && String(path).endsWith(".json")) {
        failed = true
        throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" })
      }
      return await actual(path, options)
    })

    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])

    await vi.waitFor(async () => expect(await storedJobs()).toEqual([expect.objectContaining({ state: "done" })]))
    expect(handler).toHaveBeenCalledOnce()
    expect((await engine.status()).queues).toEqual({})
    engine.close()
    vi.mocked(rm).mockImplementation(actual)

    const again = vi.fn(async () => {})
    const second = engineFor({ welcome: { run: again } })
    await second.start()

    expect(await readdir(base)).toEqual([])
    expect(again).not.toHaveBeenCalled()
  })

  it("keeps the newest dead jobs up to the limit", async () => {
    const engine = engineFor({ welcome: { run: async () => { throw queueErrorDiagnostics.QUEUE_DISABLED() } } })

    await engine.enqueue("welcome", Array.from({ length: localQueueDeadLimit + 5 }, (_, n) => ({ id: `job-${n}`, payload: n })))

    await vi.waitFor(async () => expect((await engine.status()).queues.welcome).toEqual({ dead: localQueueDeadLimit, pending: 0, running: 0 }), { timeout: 10_000 })
    await vi.waitFor(async () => expect((await storedJobs()).length).toBe(localQueueDeadLimit))
    engine.close()

    expect((await engineFor({}).status()).queues.welcome?.dead).toBe(localQueueDeadLimit)
  })

  it("redelivers after restart when neither completion operation can reach disk", async () => {
    const handler = vi.fn(async () => {})
    const engine = engineFor({ welcome: { run: handler } })
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")
    let completionFailed = false
    vi.mocked(rm).mockImplementation(async (path, options) => {
      if (String(path).endsWith(".json")) throw new Error("EIO: cannot delete job")
      return await actual.rm(path, options)
    })
    vi.mocked(writeFile).mockImplementation(async (path, data, options) => {
      if ((JSON.parse(String(data)) as { state: string }).state === "done") {
        completionFailed = true
        throw new Error("EIO: cannot save completion")
      }
      return await actual.writeFile(path, data, options)
    })

    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])
    await vi.waitFor(() => expect(completionFailed).toBe(true))
    expect(handler).toHaveBeenCalledOnce()
    expect(await storedJobs()).toEqual([expect.objectContaining({ attempts: 1, state: "pending" })])
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith(expect.stringContaining("done either. The job runs again after a restart."), expect.objectContaining({ message: "EIO: cannot save completion" })))
    engine.close()
    vi.mocked(rm).mockImplementation(actual.rm)
    vi.mocked(writeFile).mockImplementation(actual.writeFile)

    const second = engineFor({ welcome: { run: handler } })
    await second.start()
    await vi.waitFor(() => expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({ attempts: 2 })))
    await vi.waitFor(async () => expect(await storedJobs()).toEqual([]))
    second.close()
  })
})

describe("local queue delivery with hosted provider rules", () => {
  const causeMessage = (error: { cause?: unknown } | undefined) => error?.cause instanceof Error ? error.cause.message : undefined

  function rulesEngine(rules: "cloudflare" | "local" | "vercel", definitions: Record<string, QueueDefinition>) {
    return createLocalQueueEngine({
      base,
      load: async name => definitions[name],
      missing: missingQueueDefinitionError,
      rules: localQueueDeliveryRules[rules],
    })
  }

  it.each(["cloudflare", "local", "vercel"] as const)("handles an empty batch with %s rules", async (rules) => {
    const handler = vi.fn(async () => {})
    const engine = rulesEngine(rules, { welcome: { run: handler } })
    const client = createLocalQueueClient(engine, "welcome")

    const [error, result] = await client.sendBatch([])

    if (rules === "vercel") {
      expect(error).toMatchObject({ code: "QUEUE_PROVIDER_FAILED", cause: expect.objectContaining({ code: "QUEUE_LOCAL_LIMIT_EXCEEDED" }) })
      expect(causeMessage(error)).toBe("Vercel requires at least one job in a `sendBatch()`.")
      expect(result).toBeUndefined()
    }
    else {
      expect(error).toBeUndefined()
      expect(result).toEqual([])
    }
    expect(await engine.jobs()).toEqual([])
    expect(await storedJobs()).toEqual([])
    expect(handler).not.toHaveBeenCalled()
  })

  it("preserves the original Vercel retention across repeated dead-job retries and a restart", async () => {
    const handler = vi.fn(async () => { throw queueErrorDiagnostics.QUEUE_DISABLED() })
    let engine = rulesEngine("vercel", { welcome: { run: handler } })
    const client = createLocalQueueClient(engine, "welcome")

    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const enqueuedAt = Date.now()
      const [error, sent] = await client.send({}, { retention: "60s" })
      expect(error).toBeUndefined()
      const id = sent!.messageId!
      for (let cycle = 1; cycle <= 2; cycle++) {
        await vi.waitFor(async () => expect((await engine.status()).queues.welcome).toEqual({ dead: 1, pending: 0, running: 0 }))
        engine.close()
        vi.setSystemTime(enqueuedAt + cycle * 61_000)
        engine = rulesEngine("vercel", { welcome: { run: handler } })

        expect(await engine.retry(id)).toMatchObject({
          enqueuedAt: new Date(enqueuedAt),
          expiresAt: new Date(Date.now() + 60_000),
        })
      }
      await vi.waitFor(async () => expect((await engine.status()).queues.welcome).toEqual({ dead: 1, pending: 0, running: 0 }))
    }
    finally {
      engine.close()
      vi.useRealTimers()
      await vi.waitFor(async () => expect((await engine.status()).queues.welcome?.running).toBe(0))
    }
  })

  it.each(["0s", "12h"] as const)("retries job file writes independently of the handler delay %s", async (delay) => {
    const handler = vi.fn(async () => {})
    const engine = rulesEngine("cloudflare", { welcome: { run: handler, retries: { delay } } })
    const actual = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).writeFile
    let failures = 0
    vi.mocked(writeFile).mockImplementation(async (path, data, options) => {
      const job = JSON.parse(String(data)) as { attempts: number }
      if (job.attempts === 0) return await actual(path, data, options)
      failures++
      return await actual(join(base, "removed", "job.json.tmp"), data, options)
    })

    try {
      await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(failures).toBeGreaterThan(1)
      expect(failures).toBeLessThan(10)
      expect(handler).not.toHaveBeenCalled()
    }
    finally {
      engine.close()
      vi.mocked(writeFile).mockImplementation(actual)
    }
  })

  it("rejects what Cloudflare rejects, with the Cloudflare provider in the error", async () => {
    const engine = rulesEngine("cloudflare", { welcome: { run: async () => {} } })
    const client = createLocalQueueClient(engine, "welcome")

    const [unsupported] = await client.send({}, { idempotencyKey: "once" })
    expect(unsupported).toMatchObject({ code: "QUEUE_IDEMPOTENCY_NEEDS_DATABASE" })
    expect(await client.sendBatch([{ payload: {}, idempotencyKey: "once" }])).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
    const withDatabase = createLocalQueueClient(engine, "welcome", true)
    expect(await withDatabase.send({}, { idempotencyKey: "once" })).toMatchObject([undefined, { status: "queued" }])
    const [accepted] = await client.send({}, { contentType: "json" })
    expect(accepted).toBeUndefined()

    const [large] = await client.send({ text: "x".repeat(128 * 1024) })
    expect(large).toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })
    expect(causeMessage(large)).toContain("payload of up to")
    const [delayed] = await client.send({}, { delay: "86401s" })
    expect(causeMessage(delayed)).toBe("Cloudflare accepts a `delay` of up to 86400 seconds, got 86401 seconds.")
    const [number] = await client.send({}, { delay: 60 as never })
    expect(number).toMatchObject({ code: "RUNTIME_DURATION_INVALID", fix: expect.stringContaining('60 milliseconds is "60ms"'), why: expect.stringContaining("`delay` is 60") })
    const [batch] = await client.sendBatch(Array.from({ length: 101 }, () => ({ payload: {} })))
    expect(causeMessage(batch)).toBe("Cloudflare accepts up to 100 jobs in one `sendBatch()`, got 101.")
    const [bytes] = await client.sendBatch([{ payload: "x".repeat(100 * 1024) }, { payload: "x".repeat(100 * 1024) }, { payload: "x".repeat(100 * 1024) }])
    expect(causeMessage(bytes)).toContain("bytes in one `sendBatch()`")
    await vi.waitFor(async () => expect(await readdir(base)).toEqual([]))
  })

  it("retries after the default 10 seconds with Vercel rules", async () => {
    const handler = vi.fn(async (_job: QueueJob) => { throw new Error("SMTP down") })
    const engine = rulesEngine("vercel", { welcome: { run: handler } })

    const before = Date.now()
    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])

    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    await vi.waitFor(async () => expect((await engine.jobs())[0]).toMatchObject({ attempts: 1, error: { message: "[vitehub] Queue Delivery failed." }, state: "pending" }))
    expect((await engine.jobs())[0]!.availableAt.getTime()).toBeGreaterThanOrEqual(before + 10_000)
  })

  it("keeps the message and stack of a plain Error in development, in the job and in the log", async () => {
    const error = new Error("SMTP down")
    const engine = createLocalQueueEngine({
      base,
      development: true,
      load: async () => ({ run: async () => { throw error } }),
      missing: missingQueueDefinitionError,
      rules: localQueueDeliveryRules.vercel,
    })

    await engine.enqueue("welcome", [{ id: "job-1", payload: {} }])

    await vi.waitFor(async () => expect((await engine.jobs())[0]?.error).toEqual({ message: "SMTP down", name: "Error", stack: error.stack }))
    engine.close()
    expect(console.error).toHaveBeenCalledWith("[vitehub:queue] Queue Delivery failed.", expect.objectContaining({ error: { message: "SMTP down", name: "Error", stack: error.stack } }))
  })

  it("expires a Vercel job at the end of its retention", async () => {
    const handler = vi.fn(async () => {})
    const engine = rulesEngine("vercel", { welcome: { run: handler } })
    const client = createLocalQueueClient(engine, "welcome")

    await engine.start()
    let late = ""
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    try {
      const [error, sent] = await client.sendBatch([{ body: {}, delay: "2m", retention: undefined } as never], { retention: "59.9s" } as never)
      expect(error).toBeUndefined()
      late = sent![0]!.messageId!
      await vi.advanceTimersByTimeAsync(61_000)
    }
    finally {
      vi.useRealTimers()
    }
    await vi.waitFor(async () => expect(await engine.job(late)).toMatchObject({ error: { message: "[vitehub] The job expired at the end of its retention period." }, state: "dead" }))
    expect(handler).not.toHaveBeenCalled()

    const [range] = await client.send({}, { retention: "30s" })
    expect(causeMessage(range)).toBe("Vercel accepts a `retention` from 60 to 604800 seconds, got 30 seconds.")
    const [unsupported] = await client.send({}, { contentType: "json" })
    expect(unsupported).toMatchObject({ code: "QUEUE_OPERATION_UNSUPPORTED", why: "The vercel driver cannot run `contentType`. Vercel Queues sends payloads as JSON. `contentType` is a Cloudflare option." })
  })

  it.each([undefined, "10s"] as const)("expires a Vercel job waiting for a delivery slot (delay: %s)", async (delay) => {
    const entered = gate()
    const blocked = gate()
    const handler = vi.fn(async () => {
      entered.release()
      await blocked.promise
    })
    const engine = rulesEngine("vercel", { welcome: { run: handler } })
    const client = createLocalQueueClient(engine, "welcome")
    const [startError, running] = await client.send({})
    expect(startError).toBeUndefined()
    await entered.promise

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    try {
      const options = { delay, idempotencyKey: "waiting", retention: "1m" } as const
      const [sendError, waiting] = await client.send({}, options)
      expect(sendError).toBeUndefined()
      await vi.advanceTimersByTimeAsync(60_000)

      await engine.enqueue("welcome", [{ delaySeconds: 120, id: "unrelated", payload: null }])
      const [resendError, replacement] = await client.send({}, options)
      expect(resendError).toBeUndefined()
      expect(replacement?.messageId).not.toBe(waiting!.messageId)
      expect(await engine.job(waiting!.messageId!)).toMatchObject({ attempts: 0, state: "dead" })
      expect(handler).toHaveBeenCalledTimes(1)
    }
    finally {
      engine.close()
      vi.useRealTimers()
      blocked.release()
      await vi.waitFor(async () => expect(await engine.job(running!.messageId!)).toBeUndefined())
    }
  })

  it("recovers valid jobs in enqueuedAt order alongside corrupted files and maintains deadByQueue across pruneDead, retryDead, and clear", async () => {
    const now = Date.now()
    const actualWrite = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).writeFile
    await actualWrite(join(base, "corrupted-1.json"), "{not valid json", "utf8")
    await actualWrite(join(base, "corrupted-2.json"), JSON.stringify({ notAJob: true }), "utf8")

    const pendingOrder = [7, 2, 14, 0, 9, 4, 12, 1, 10, 5, 13, 3, 11, 6, 8]
    await Promise.all(pendingOrder.map(async (rank) => {
      const key = `pending-${String(rank).padStart(2, "0")}`
      await actualWrite(join(base, `${key}.json`), JSON.stringify({
        attempts: 0,
        availableAt: now + 3_600_000,
        enqueuedAt: now - 10_000 + rank * 10,
        id: key,
        ...(rank === 0 ? { idempotencyKey: "held-key" } : {}),
        key,
        payload: { rank },
        queue: "ordered",
        state: "pending",
      }), "utf8")
    }))

    await Promise.all(Array.from({ length: 115 }, async (_, index) => {
      const key = `dead-${String(index).padStart(3, "0")}`
      await actualWrite(join(base, `${key}.json`), JSON.stringify({
        attempts: 2,
        availableAt: now - 5_000,
        enqueuedAt: now - 20_000 + index,
        error: { message: "boom", name: "Error" },
        failedAt: now - 10_000 + index * 10,
        id: key,
        ...(index === 114 ? { idempotencyKey: "held-key" } : {}),
        key,
        payload: { index },
        queue: "ordered",
        state: "dead",
      }), "utf8")
    }))

    const delivered: string[] = []
    const engine = engineFor({
      ordered: {
        concurrency: 1,
        run: async (job) => { delivered.push(job.id) },
      },
    })
    await engine.start()

    const status = await engine.status()
    expect(status.queues.ordered).toEqual({ dead: localQueueDeadLimit, pending: 15, running: 0 })

    const pendingPage = await engine.jobsPage({ limit: 20, queue: "ordered", state: "pending" })
    expect(pendingPage.jobs.map(job => job.id)).toEqual(
      Array.from({ length: 15 }, (_, index) => `pending-${String(14 - index).padStart(2, "0")}`),
    )

    const retryResult = await engine.retryDead("ordered")
    expect(retryResult).toEqual({ retried: 99, skipped: ["dead-114"] })

    await vi.waitFor(() => expect(delivered).toHaveLength(99), { timeout: 10_000 })
    expect(await engine.clear({ queue: "ordered", state: "dead" })).toBe(1)
    expect(await engine.clear({ queue: "ordered", state: "pending" })).toBe(15)
    expect((await engine.status()).queues.ordered).toBeUndefined()
  })
})
