import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ViteHubError } from "@vite-hub/runtime"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as v from "valibot"

import { queueErrorDiagnostics } from "../src/error-diagnostics.ts"
import { queueOperations } from "../src/operations.ts"
import { closeLocalQueues, createLocalQueueRuntimeClient, startLocalQueue } from "../src/internal/runtime/local-client.ts"
import { setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import { createVercelQueueClient } from "../src/drivers/vercel.ts"

import { operationCliOptions, operationCliPath, parseOperationInput } from "@vite-hub/internal/operations"

import type { OperationContext } from "@vite-hub/internal/operations"

const context: OperationContext = { access: { mode: "local", sections: "all" }, surface: "cli", user: null }
const registry = { welcome: async () => ({ run: async () => {} }), digest: async () => ({ run: async () => {} }) }

function operation(name: string) {
  const found = queueOperations.find(candidate => candidate.name === name)
  if (!found) throw new TypeError(`No operation ${name}.`)
  return found
}

function run(name: string, input: unknown): unknown {
  return Promise.resolve((operation(name).run as (input: unknown, context: OperationContext) => unknown)(input, context))
}

afterEach(() => {
  setQueueRuntimeConfig(undefined)
  setQueueRuntimeRegistry(undefined)
})

describe("queue operations", () => {
  it("names the list, send, and job operations in the queues section", () => {
    expect(queueOperations.map(({ invoke, kind, name, section }) => ({ invoke, kind, name, section }))).toEqual([
      { invoke: undefined, kind: "read", name: "queue.list", section: "queues" },
      { invoke: true, kind: "write", name: "queue.send", section: "queues" },
      { invoke: undefined, kind: "read", name: "queue.jobs-list", section: "queues" },
      { invoke: undefined, kind: "read", name: "queue.jobs-show", section: "queues" },
      { invoke: true, kind: "write", name: "queue.jobs-retry", section: "queues" },
      { invoke: undefined, kind: "destructive", name: "queue.jobs-clear", section: "queues" },
      { invoke: undefined, kind: "read", name: "queue.outbox-list", section: "queues" },
      { invoke: true, kind: "write", name: "queue.outbox-sweep", section: "queues" },
      { invoke: true, kind: "write", name: "queue.outbox-retry", section: "queues" },
    ])
  })

  it("keeps the CLI commands under `vitehub queue`", () => {
    expect(queueOperations.map(operation => operationCliPath(operation))).toEqual([
      { command: "list", namespace: "queue" },
      { command: "send", namespace: "queue" },
      { command: "jobs list", namespace: "queue" },
      { command: "jobs get", namespace: "queue" },
      { command: "jobs retry", namespace: "queue" },
      { command: "jobs clear", namespace: "queue" },
      { command: "outbox list", namespace: "queue" },
      { command: "outbox sweep", namespace: "queue" },
      { command: "outbox retry", namespace: "queue" },
    ])
  })

  it("prints the jobs storage driver separately from the delivery rules", () => {
    const format = operationCliOptions(operation("queue.jobs-list"))?.format
    expect(format?.({ base: "/jobs", driver: "local", jobs: [], rules: "cloudflare" } as never)).toBe(
      "Jobs in /jobs (cloudflare rules)\n  driver: local\nNo jobs.\n",
    )
  })

  it("lists the Queue Definitions, the provider, and the concurrency of each queue in the deployment", async () => {
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" } as never, vi.fn())
    setQueueRuntimeRegistry({ ...registry, welcome: async () => ({ concurrency: 2, run: async () => {} }) })

    await expect(run("queue.list", {})).resolves.toEqual({
      driver: "vercel",
      queues: [
        { concurrency: { scope: "deployment" }, name: "digest" },
        { concurrency: { limit: 2, scope: "deployment" }, name: "welcome" },
      ],
    })
  })

  it("fails to list when Queue is disabled", async () => {
    setQueueRuntimeConfig(false)

    await expect(run("queue.list", {})).rejects.toMatchObject({ code: "QUEUE_DISABLED", status: 409, fix: queueErrorDiagnostics.QUEUE_DISABLED().fix })
  })

  it("sends one job through the provider client", async () => {
    const send = vi.fn(async () => ({ messageId: "message-1" }))
    setQueueRuntimeConfig(
      { driver: "vercel", region: "iad1" } as never,
      async () => await createVercelQueueClient({ client: { handleCallback: () => async () => new Response(), send }, driver: "vercel", topic: "welcome" }),
    )
    setQueueRuntimeRegistry(registry)

    await expect(run("queue.send", { delay: "5s", payload: { userId: 7 }, queue: "welcome" })).resolves.toEqual({
      messageId: "message-1",
      driver: "vercel",
      queue: "welcome",
      status: "queued",
    })
    expect(send).toHaveBeenCalledWith("welcome", { userId: 7 }, expect.objectContaining({ delaySeconds: 5 }))
  })

  it("fails with status 400 for a delay that is not a duration", async () => {
    const send = vi.fn(async () => ({ messageId: "message-1" }))
    setQueueRuntimeConfig(
      { driver: "vercel", region: "iad1" } as never,
      async () => await createVercelQueueClient({ client: { handleCallback: () => async () => new Response(), send }, driver: "vercel", topic: "welcome" }),
    )
    setQueueRuntimeRegistry(registry)

    await expect(run("queue.send", { delay: "soon", payload: {}, queue: "welcome" })).rejects.toMatchObject({ code: "RUNTIME_DURATION_INVALID", status: 400 })
    expect(send).not.toHaveBeenCalled()
  })

  it("fails with status 400 for a payload that the schema rejects", async () => {
    const send = vi.fn(async () => ({ messageId: "message-1" }))
    setQueueRuntimeConfig(
      { driver: "vercel", region: "iad1" } as never,
      async () => await createVercelQueueClient({ client: { handleCallback: () => async () => new Response(), send }, driver: "vercel", topic: "welcome" }),
    )
    setQueueRuntimeRegistry({ welcome: async () => ({ run: async () => {}, schema: v.object({ userId: v.number() }) }) })

    await expect(run("queue.send", { payload: { userId: "7" }, queue: "welcome" })).rejects.toMatchObject({ code: "QUEUE_PAYLOAD_INVALID", status: 400 })
    expect(send).not.toHaveBeenCalled()
  })

  it("fails for a Queue Definition that does not exist", async () => {
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" } as never, vi.fn())
    setQueueRuntimeRegistry(registry)

    await expect(run("queue.send", { payload: {}, queue: "missing" })).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NOT_FOUND", status: 404 })
  })

  it("reports a provider failure with its code", async () => {
    const send = vi.fn(async () => { throw new Error("provider down") })
    setQueueRuntimeConfig(
      { driver: "vercel", region: "iad1" } as never,
      async () => await createVercelQueueClient({ client: { handleCallback: () => async () => new Response(), send }, driver: "vercel", topic: "welcome" }),
    )
    setQueueRuntimeRegistry(registry)

    await expect(run("queue.send", { payload: {}, queue: "welcome" })).rejects.toMatchObject({ code: "QUEUE_PROVIDER_FAILED", status: 502 })
  })

  it("rejects a name that is not a safe identifier", async () => {
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" } as never, vi.fn())
    setQueueRuntimeRegistry(registry)

    await expect(run("queue.send", { payload: {}, queue: "../welcome" })).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NAME_INVALID", status: 400 })
  })
})

describe("queue job operations", () => {
  let base: string | undefined
  const deliveryWait = { timeout: 5_000 }

  afterEach(async () => {
    closeLocalQueues()
    vi.restoreAllMocks()
    if (base) await rm(base, { force: true, recursive: true })
    base = undefined
  })

  async function installDev(handler: (job: { attempts: number, payload: unknown }) => unknown, { development = true, retryLimit = 3 } = {}) {
    base = await mkdtemp(join(tmpdir(), "vitehub-queue-jobs-"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const config = { base, ...(development ? { development } : {}), driver: "local", rules: "cloudflare" } as const
    setQueueRuntimeConfig(config, createLocalQueueRuntimeClient)
    setQueueRuntimeRegistry({ welcome: async () => ({ run: handler, retries: { delay: "0s", limit: retryLimit } }) })
    startLocalQueue(config)
  }

  it("lists a dead job with its error, shows its payload, retries it, and clears jobs", { timeout: 15_000 }, async () => {
    let fail = true
    const handler = vi.fn(async () => {
      if (fail) throw new ViteHubError("WELCOME_REJECTED", "Mailer rejected the address.")
    })
    await installDev(handler)

    const sent = await run("queue.send", { payload: { email: "ada@example.com" }, queue: "welcome" }) as { messageId: string, driver: string }
    expect(sent).toMatchObject({ messageId: expect.stringMatching(/^queue_/), driver: "local" })
    const id = sent.messageId
    await vi.waitFor(async () => {
      expect(await run("queue.jobs-list", {})).toMatchObject({ jobs: [{ attempts: 4, id, state: "dead" }] })
    }, deliveryWait)
    expect(handler).toHaveBeenCalledTimes(4)
    await expect(run("queue.list", {})).resolves.toMatchObject({ driver: "local", queues: [{ dead: 1, name: "welcome" }], rules: "cloudflare" })
    await expect(run("queue.jobs-list", { state: "pending" })).resolves.toMatchObject({ jobs: [], driver: "local", rules: "cloudflare" })
    await expect(run("queue.jobs-show", { id })).resolves.toMatchObject({
      job: { error: { code: "WELCOME_REJECTED", message: "Mailer rejected the address." }, id, payload: { email: "ada@example.com" }, queue: "welcome", state: "dead" },
    })

    fail = false
    await expect(run("queue.jobs-retry", { id })).resolves.toMatchObject({ job: { attempts: 0, id } })
    await vi.waitFor(async () => {
      expect(await run("queue.jobs-list", {})).toMatchObject({ jobs: [] })
    }, deliveryWait)
    expect(handler).toHaveBeenCalledTimes(5)
    expect(handler).toHaveBeenLastCalledWith({ attempts: 1, enqueuedAt: expect.any(String), id, payload: { email: "ada@example.com" }, retry: expect.any(Function), signal: expect.any(AbortSignal) })

    const { messageId: later } = await run("queue.send", { delay: "1h", payload: {}, queue: "welcome" }) as { messageId: string }
    await expect(run("queue.jobs-list", {})).resolves.toMatchObject({ jobs: [{ id: later, state: "pending" }] })
    await expect(run("queue.jobs-clear", { state: "dead" })).resolves.toEqual({ cleared: 0 })
    await expect(run("queue.jobs-clear", {})).resolves.toEqual({ cleared: 1 })
    await expect(run("queue.jobs-show", { id: later })).rejects.toMatchObject({ code: "QUEUE_JOB_NOT_FOUND", status: 404 })
  })

  it("shows the message and stack of a plain Error in `vite dev`", async () => {
    await installDev(async () => { throw new Error("SMTP down") })

    const { messageId: id } = await run("queue.send", { payload: {}, queue: "welcome" }) as { messageId: string }
    await vi.waitFor(async () => {
      expect(await run("queue.jobs-list", {})).toMatchObject({ jobs: [{ id, state: "dead" }] })
    })
    const shown = await run("queue.jobs-show", { id }) as { job: { error?: { message: string, stack?: string } } }
    expect(shown.job.error).toMatchObject({ message: "SMTP down", name: "Error" })
    expect(shown.job.error?.stack).toContain("operations.test.ts")
    const format = (operation("queue.jobs-show").cli || undefined)?.format as (result: unknown) => string
    expect(format(shown)).toContain("Error: SMTP down\nStack:\nError: SMTP down\n    at ")
  })

  it("keeps the fixed message for a plain Error outside `vite dev`", async () => {
    await installDev(async () => { throw new Error("SMTP down for ada@example.com") }, { development: false })

    const { messageId: id } = await run("queue.send", { payload: {}, queue: "welcome" }) as { messageId: string }
    await vi.waitFor(async () => {
      expect(await run("queue.jobs-list", {})).toMatchObject({ jobs: [{ id, state: "dead" }] })
    })
    const shown = await run("queue.jobs-show", { id }) as { job: { error?: unknown } }
    expect(shown.job.error).toEqual({ message: "[vitehub] Queue Delivery failed.", name: "Error" })
  })

  it("runs a delayed job now on retry", async () => {
    const handler = vi.fn(async () => {})
    await installDev(handler)

    const { messageId: id } = await run("queue.send", { delay: "1h", payload: {}, queue: "welcome" }) as { messageId: string }
    await run("queue.jobs-retry", { id })
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1))
  })

  it("retries every dead job of a queue with `queue` and `state: dead`, and prints the skipped jobs", { timeout: 15_000 }, async () => {
    let fail = true
    const handler = vi.fn(async () => {
      if (fail) throw new Error("boom")
    })
    await installDev(handler, { retryLimit: 0 })

    const ids: string[] = []
    for (const payload of [1, 2, 3]) ids.push((await run("queue.send", { payload, queue: "welcome" }) as { messageId: string }).messageId)
    await vi.waitFor(async () => {
      expect(await run("queue.jobs-list", { state: "dead" })).toMatchObject({ jobs: [{ state: "dead" }, { state: "dead" }, { state: "dead" }] })
    }, deliveryWait)

    fail = false
    const result = await run("queue.jobs-retry", { queue: "welcome", state: "dead" })
    expect(result).toEqual({ retried: 3, skipped: [] })
    await vi.waitFor(async () => expect(await run("queue.jobs-list", {})).toMatchObject({ jobs: [] }), deliveryWait)
    const format = (operation("queue.jobs-retry").cli || undefined)?.format as (result: unknown) => string
    expect(format(result)).toBe("Retried 3 dead jobs.\n")
    expect(format({ retried: 1, skipped: [ids[0]] })).toBe(`Retried 1 dead job.\nSkipped 1 dead job whose idempotency key a newer job holds:\n${ids[0]}\n`)
  })

  it("pages `queue.jobs-list` with `cursor` and `limit`, and returns the next cursor until the last page", async () => {
    await installDev(() => undefined)
    for (const id of ["a", "b", "c", "d", "e"]) await run("queue.send", { delay: "1h", payload: id, queue: "welcome" })

    const first = await run("queue.jobs-list", { limit: 2 }) as { cursor?: string, jobs: { id: string }[] }
    const second = await run("queue.jobs-list", { cursor: first.cursor, limit: 2 }) as { cursor?: string, jobs: { id: string }[] }
    const last = await run("queue.jobs-list", { cursor: second.cursor, limit: 2 }) as { cursor?: string, jobs: { id: string }[] }

    expect([first.jobs.length, second.jobs.length, last.jobs.length]).toEqual([2, 2, 1])
    expect(new Set([...first.jobs, ...second.jobs, ...last.jobs].map(job => job.id)).size).toBe(5)
    expect(first.cursor).toEqual(expect.any(String))
    expect(last.cursor).toBeUndefined()
    const cli = operation("queue.jobs-list").cli
    expect(cli && cli.format?.(first as never)).toContain(`Keep any --queue and --state filters unchanged.\nNext page: --cursor ${first.cursor}\n`)
    await expect(run("queue.jobs-list", { cursor: "nope" })).rejects.toMatchObject({ code: "QUEUE_JOBS_CURSOR_INVALID", status: 400 })
    const emptyCursor = await parseOperationInput(operation("queue.jobs-list"), { cursor: "" })
    await expect(run("queue.jobs-list", emptyCursor)).rejects.toMatchObject({ code: "QUEUE_JOBS_CURSOR_INVALID", status: 400 })
    await expect(parseOperationInput(operation("queue.jobs-list"), { limit: 1001 })).rejects.toMatchObject({ status: 400 })
  })

  it.each([{}, { queue: "welcome" }, { state: "dead" }, { id: "job-1", queue: "welcome" }, { id: "job-1", state: "dead" }, { queue: "welcome", state: "pending" }])("rejects the retry input %j", async (input) => {
    await expect(parseOperationInput(operation("queue.jobs-retry"), input)).rejects.toMatchObject({ status: 400 })
  })

  it("fails with a reason on a hosted provider, which does not let the app read its jobs", async () => {
    setQueueRuntimeConfig({ driver: "vercel", region: "iad1" } as never, vi.fn())

    await expect(run("queue.jobs-list", {})).rejects.toMatchObject({ code: "QUEUE_JOBS_UNAVAILABLE", status: 409 })
    await expect(run("queue.jobs-retry", { id: "job-1" })).rejects.toMatchObject({ code: "QUEUE_JOBS_UNAVAILABLE", status: 409 })
  })
})
