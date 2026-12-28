import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { isRecord } from "@vite-hub/internal/object"
import { onRunFailed } from "@vite-hub/runtime/internal/run-failed"
import { afterEach, describe, expect, it, vi } from "vitest"

import { normalizeQueueOptions } from "../src/config.ts"
import { getNetlifyQueueEventName } from "../src/integrations/netlify.ts"
import { createNetlifyQueueWorkloads, renderNetlifyQueueWorkload } from "../src/internal/vite-build.ts"
import { setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import { createNetlifyQueueClient } from "../src/drivers/netlify.ts"
import { handleHostedNetlifyQueueRequest, isNetlifyQueueDeliveryAuthorized } from "../src/runtime/hosted-netlify.ts"
import { hubQueue } from "../src/vite.ts"
import { tempDir } from "./support/temp.ts"

import type { RunFailedEvent } from "@vite-hub/runtime/internal/run-failed"
import type { NetlifyAsyncWorkloadsSDK, QueueJob } from "../src/types.ts"

afterEach(() => {
  setQueueRuntimeRegistry(undefined)
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

function netlifyClient(sendStatus: "failed" | "succeeded" = "succeeded") {
  let next = 0
  const send = vi.fn<NetlifyAsyncWorkloadsSDK["send"]>(async () => ({ eventId: `event-${++next}`, sendStatus }))
  return { client: { send }, send }
}

describe("netlify config", () => {
  it("infers the netlify driver for Netlify hosting", () => {
    expect(normalizeQueueOptions(undefined, { hosting: "netlify" })).toEqual({ driver: "netlify" })
    expect(normalizeQueueOptions({ driver: "netlify" }, { hosting: "netlify" })).toEqual({ driver: "netlify" })
  })

  it("names the Async Workloads event after the Queue Definition", () => {
    expect(getNetlifyQueueEventName("emails/digest")).toBe("vitehub-queue--656d61696c732f646967657374")
  })
})

describe("netlify provider", () => {
  it("sends one Async Workloads event and returns its ID", async () => {
    const { client, send } = netlifyClient()
    const queue = await createNetlifyQueueClient({ client, driver: "netlify", event: "vitehub-queue--77656c636f6d65" })

    expect(await queue.send({ email: "ava@example.com" })).toEqual([undefined, { messageId: "event-1", status: "queued" }])
    expect(send).toHaveBeenCalledExactlyOnceWith("vitehub-queue--77656c636f6d65", { data: { email: "ava@example.com" } })
  })

  it("maps delay to delayUntil", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-05T00:00:00.000Z") })
    const { client, send } = netlifyClient()
    const queue = await createNetlifyQueueClient({ client, driver: "netlify", event: "event" })

    await queue.send({ id: 1 }, { delay: "90s" })
    expect(send).toHaveBeenCalledWith("event", { data: { id: 1 }, delayUntil: Date.parse("2026-12-05T00:01:30.000Z") })
  })

  it("returns QUEUE_NETLIFY_SEND_REFUSED when Netlify does not accept the event", async () => {
    const { client } = netlifyClient("failed")
    const queue = await createNetlifyQueueClient({ client, driver: "netlify", event: "event" })

    const [error] = await queue.send({ id: 1 })
    expect(error).toMatchObject({ code: "QUEUE_NETLIFY_SEND_REFUSED", fix: expect.stringContaining("Async Workloads extension") })
  })

  it("returns QUEUE_PROVIDER_FAILED when the client throws", async () => {
    const queue = await createNetlifyQueueClient({ client: { send: async () => { throw new Error("offline") } }, driver: "netlify", event: "event" })

    const [error] = await queue.send({ id: 1 })
    expect(error).toMatchObject({ code: "QUEUE_PROVIDER_FAILED" })
  })

  it("rejects options that Async Workloads cannot keep", async () => {
    const { client, send } = netlifyClient()
    const queue = await createNetlifyQueueClient({ client, driver: "netlify", event: "event" })

    const [error] = await queue.send({ id: 1 }, { idempotencyKey: "once" })
    expect(error).toMatchObject({ code: "QUEUE_OPERATION_UNSUPPORTED" })
    expect(send).not.toHaveBeenCalled()
  })

  it("sends a batch one event at a time and stops at the first failure", async () => {
    const send = vi.fn<NetlifyAsyncWorkloadsSDK["send"]>()
      .mockResolvedValueOnce({ eventId: "event-1", sendStatus: "succeeded" })
      .mockResolvedValueOnce({ eventId: "", sendStatus: "failed" })
    const queue = await createNetlifyQueueClient({ client: { send }, driver: "netlify", event: "event" })

    const [error] = await queue.sendBatch([{ payload: 1 }, { payload: 2, delay: "5s" }, { payload: 3 }])
    expect(error).toMatchObject({ code: "QUEUE_NETLIFY_SEND_REFUSED" })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]?.[1]).toMatchObject({ data: 2, delayUntil: expect.any(Number) })
  })

  it("requires the event name", async () => {
    await expect(createNetlifyQueueClient({ client: netlifyClient().client, driver: "netlify" })).rejects.toMatchObject({ code: "QUEUE_MISSING_EVENT" })
  })
})

describe("netlify delivery route", () => {
  const env = { AWL_API_KEY: "key-a", AWL_API_KEY_P1: "key-b", OTHER: "key-c" }

  function delivery(body: unknown, authorization = "Bearer key-a") {
    return new Request("https://site.example/api/vitehub/queues/netlify", { body: JSON.stringify(body), headers: { authorization }, method: "POST" })
  }

  it("accepts only a bearer token equal to an AWL_API_KEY variable", () => {
    expect(isNetlifyQueueDeliveryAuthorized("Bearer key-a", env)).toBe(true)
    expect(isNetlifyQueueDeliveryAuthorized("bearer key-b", env)).toBe(true)
    expect(isNetlifyQueueDeliveryAuthorized("Bearer key-c", env)).toBe(false)
    expect(isNetlifyQueueDeliveryAuthorized("key-a", env)).toBe(false)
    expect(isNetlifyQueueDeliveryAuthorized(null, env)).toBe(false)
    expect(isNetlifyQueueDeliveryAuthorized("Bearer key-a", {})).toBe(false)
  })

  it("refuses a request without the key or with a bad body", async () => {
    vi.stubEnv("AWL_API_KEY", "key-a")
    expect((await handleHostedNetlifyQueueRequest(delivery({ attempt: 0, id: "e", queue: "welcome" }, "Bearer wrong"))).status).toBe(401)
    expect((await handleHostedNetlifyQueueRequest(delivery({ attempt: -1, id: "e", queue: "welcome" }))).status).toBe(400)
    expect((await handleHostedNetlifyQueueRequest(new Request("https://site.example/", { method: "GET" }))).status).toBe(405)
  })

  it("runs the handler and answers done, retry, or fail", async () => {
    vi.stubEnv("AWL_API_KEY", "key-a")
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const handler = vi.fn(async ({ payload, retry }: QueueJob) => {
      const mode = isRecord(payload) ? payload.mode : undefined
      if (mode === "retry") retry({ delay: "30s" })
      if (mode === "throw") throw new Error("planned")
    })
    setQueueRuntimeRegistry({ welcome: async () => ({ default: { run: handler, retries: { delay: "5s", limit: 1 } } }) })

    const run = async (attempt: number, mode: string) => await (await handleHostedNetlifyQueueRequest(delivery({ attempt, data: { mode }, id: "event-1", queue: "welcome" }))).json()
    expect(await run(0, "ok")).toEqual({ outcome: "done" })
    expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({ attempts: 1, id: "event-1", payload: { mode: "ok" } }))
    expect(await run(0, "retry")).toEqual({ delayMs: 30_000, outcome: "retry" })
    expect(await run(0, "throw")).toEqual({ delayMs: 5000, outcome: "retry" })
    expect(await run(1, "throw")).toEqual({ message: "[vitehub] Queue Delivery failed.", outcome: "fail" })
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })

  it("sends queue.failed only for the outcome fail", async () => {
    vi.stubEnv("AWL_API_KEY", "key-a")
    vi.spyOn(console, "error").mockImplementation(() => {})
    const events: RunFailedEvent[] = []
    const stop = onRunFailed(event => { events.push(event) })
    setQueueRuntimeRegistry({ welcome: async () => ({ default: { retries: { limit: 1 }, run: async () => { throw new Error("SMTP down") } } }) })

    try {
      await handleHostedNetlifyQueueRequest(delivery({ attempt: 0, id: "event-1", queue: "welcome" }))
      expect(events).toEqual([])
      await handleHostedNetlifyQueueRequest(delivery({ attempt: 1, id: "event-1", queue: "welcome" }))
      expect(events).toEqual([{ error: { message: "[vitehub] Queue Delivery failed." }, event: "queue.failed", failedAt: expect.any(String), jobId: "event-1", queue: "welcome" }])
    }
    finally {
      stop()
      vi.restoreAllMocks()
    }
  })
})

describe("netlify build", () => {
  it("renders one Async Workloads function per Queue Definition", () => {
    const [workload] = createNetlifyQueueWorkloads([{ handler: "/app/server/queues/welcome.ts", name: "welcome" }])
    expect(workload).toEqual({ event: "vitehub-queue--77656c636f6d65", file: "vitehub-queue--77656c636f6d65.mjs", name: "welcome" })
    const source = renderNetlifyQueueWorkload(workload!, "/base/api/vitehub/queues/netlify", { retriesLimit: 2 })
    expect(source).toContain(`import { asyncWorkloadFn, ErrorDoNotRetry, ErrorRetryAfterDelay } from "@netlify/async-workloads"`)
    expect(source).toContain(`new URL("/base/api/vitehub/queues/netlify", event.request.url)`)
    expect(source).toContain(`export const asyncWorkloadConfig = {"events":["vitehub-queue--77656c636f6d65"],"maxRetries":2}`)
  })

  it("registers the delivery route and writes the workloads when Nitro builds for Netlify", async () => {
    const root = await tempDir("vitehub-queue-netlify-")
    await mkdir(join(root, ".git"))
    vi.stubEnv("NETLIFY", undefined)
    vi.stubEnv("NETLIFY_LOCAL", undefined)
    await writeFile(join(root, "welcome.queue.ts"), "export default { retries: { limit: 5 }, run: async () => undefined }\n")
    const config = { build: { outDir: "dist" }, command: "build", nitro: { preset: "netlify" }, plugins: [{ name: "nitro:main" }], root }
    await (hubQueue({ driver: "netlify" }).config as unknown as (config: Record<string, unknown>) => Promise<void>)(config)

    const handlers = Reflect.get(config.nitro, "handlers") as Array<{ handler: string, meta?: object, route?: string }>
    expect(handlers.filter(handler => handler.route === "/api/vitehub/queues/netlify")).toMatchObject([{ meta: { vitehubAuthAccess: "handler" } }])
    const modules = Reflect.get(config.nitro, "modules") as Array<(nitro: unknown) => void>
    expect(modules).toHaveLength(1)

    let compiled: (() => Promise<void>) | undefined
    const options: { netlify?: { config?: Record<string, unknown> }, preset: string, rootDir: string } = { preset: "netlify", rootDir: root }
    const info = vi.fn()
    modules[0]!({ hooks: { hook: (_name: string, callback: () => Promise<void>) => { compiled = callback } }, logger: { info }, options })
    expect(options.netlify?.config).toEqual({ build: { functions: ".netlify/v1/vitehub-queue" } })

    await mkdir(join(root, ".netlify/v1/vitehub-queue"), { recursive: true })
    await writeFile(join(root, ".netlify/v1/vitehub-queue/stale.mjs"), "")
    await compiled?.()
    expect(await readdir(join(root, ".netlify/v1/vitehub-queue"))).toEqual(["vitehub-queue--77656c636f6d65.mjs"])
    expect(await readFile(join(root, ".netlify/v1/vitehub-queue/vitehub-queue--77656c636f6d65.mjs"), "utf8")).toContain(`"maxRetries":5`)
    expect(info).toHaveBeenCalledWith(expect.stringContaining("Turn on the Async Workloads extension"))
  })

  it("refuses a site with its own Netlify functions directory", async () => {
    const root = await tempDir("vitehub-queue-netlify-functions-")
    await writeFile(join(root, "welcome.queue.ts"), "export default { run: async () => undefined }\n")
    await mkdir(join(root, "netlify/functions"), { recursive: true })
    const config = { command: "build", nitro: { preset: "netlify" }, root }
    await (hubQueue({ driver: "netlify" }).config as unknown as (config: Record<string, unknown>) => Promise<void>)(config)

    const [module] = Reflect.get(config.nitro, "modules") as Array<(nitro: unknown) => void>
    expect(() => module!({ hooks: { hook: () => {} }, options: { preset: "netlify", rootDir: root } })).toThrow(expect.objectContaining({ code: "QUEUE_NETLIFY_FUNCTIONS_DIRECTORY_TAKEN" }))
  })

  it.each([
    { base: ".", functions: "apps/shop/.netlify/v1/vitehub-queue" },
    { base: "apps", functions: "shop/.netlify/v1/vitehub-queue" },
  ])("uses the Netlify base $base rather than the package directory", async ({ base, functions }) => {
    const repo = await tempDir("vitehub-queue-netlify-monorepo-")
    const root = join(repo, "apps/shop")
    await mkdir(root, { recursive: true })
    await mkdir(join(repo, ".git"))
    await writeFile(join(repo, "netlify.toml"), `[build]\nbase = "${base}"\n`)
    await writeFile(join(root, "welcome.queue.ts"), "export default { run: async () => undefined }\n")
    const config = { command: "build", nitro: { preset: "netlify" }, root }
    await (hubQueue({ driver: "netlify" }).config as unknown as (config: Record<string, unknown>) => Promise<void>)(config)

    const [module] = Reflect.get(config.nitro, "modules") as Array<(nitro: unknown) => void>
    let compiled: (() => Promise<void>) | undefined
    const nitro = {
      hooks: { hook: (_name: string, callback: () => Promise<void>) => { compiled = callback } },
      logger: { info: vi.fn() },
      options: { netlify: { config: {} }, preset: "netlify", rootDir: root },
    }
    vi.stubEnv("NETLIFY", "true")
    expect(() => module!(nitro)).toThrow(expect.objectContaining({ code: "QUEUE_NETLIFY_FUNCTIONS_DIRECTORY_TAKEN" }))
    const toml = join(root, "netlify.toml")
    await writeFile(toml, `[functions]\ndirectory = "${functions}"\n[context.production.functions]\ndirectory = "custom-functions"\n`)
    expect(() => module!(nitro)).toThrow(expect.objectContaining({ code: "QUEUE_NETLIFY_FUNCTIONS_DIRECTORY_TAKEN" }))
    await writeFile(toml, `[functions]\ndirectory = "${functions}"\n`)
    module!(nitro)
    expect(nitro.options.netlify.config).toEqual({ build: { functions } })
    await compiled!()
    expect(await readdir(join(repo, base, functions))).toEqual(["vitehub-queue--77656c636f6d65.mjs"])
  })
})
