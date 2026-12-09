import { afterAll, beforeEach, expect, it, vi } from "vitest"

import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import { setQueueRuntimeConfig, setQueueRuntimeEventDefaults, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import { namedQueueHandle } from "../src/runtime/client.ts"

import type { QueueEnqueueOptions, QueueDriver } from "../src/types.ts"

const mode = enableViteHubTestMode()
const handler = vi.fn()
const createClient = vi.fn()

beforeEach(async () => {
  await mode.reset()
  vi.clearAllMocks()
  setQueueRuntimeConfig({ driver: "local" }, createClient)
  setQueueRuntimeRegistry({ welcome: async () => ({ run: handler }), digest: async () => ({ run: handler }) })
})

afterAll(async () => {
  await mode.reset()
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
  setQueueRuntimeConfig(undefined)
  setQueueRuntimeRegistry(undefined)
})

it("records valid sends and deferred sends without a provider or handler, and reset empties the list", async () => {
  const pending: Promise<unknown>[] = []
  setQueueRuntimeEventDefaults({ waitUntil: (promise: Promise<unknown>) => pending.push(promise) })
  const [sendError, first] = await namedQueueHandle("welcome").send({ userId: 1 }, { delay: "1m" })
  expect(sendError).toBeUndefined()
  namedQueueHandle("welcome").defer({ userId: 2 })
  await Promise.all(pending)
  const queue = namedQueueHandle("digest")
  const [error, sent] = await queue.sendBatch([{ payload: { day: 1 }, delay: undefined }], { delay: "5s" })

  expect(error).toBeUndefined()
  expect(sent?.sent).toHaveLength(1)
  expect(mode.peek("queue")).toMatchObject([
    { id: first?.messageId, options: { delay: "1m" }, payload: { userId: 1 }, queue: "welcome" },
    { options: {}, payload: { userId: 2 }, queue: "welcome" },
    { options: { delay: "5s" }, payload: { day: 1 }, queue: "digest" },
  ])
  expect(handler).not.toHaveBeenCalled()
  expect(createClient).not.toHaveBeenCalled()

  await mode.reset()
  expect(mode.peek("queue")).toBeUndefined()
})

it("returns a client before the runtime config exists, and reads the config on the first send", async () => {
  setQueueRuntimeConfig(false)
  const queue = namedQueueHandle("welcome")
  setQueueRuntimeConfig({ driver: "vercel" }, createClient)

  expect(queue.driver).toBe("local")
  expect(queue.capabilities).toMatchObject({ jobs: false, stats: false })
  await expect(queue.jobs.list()).resolves.toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
  await expect(queue.stats()).resolves.toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
  const [error, sent] = await queue.send({ userId: 1 })

  expect(error).toBeUndefined()
  expect(mode.peek("queue")).toMatchObject([{ id: sent?.messageId, payload: { userId: 1 }, queue: "welcome" }])
})

it("does not record transactional sends with Postgres rules", async () => {
  setQueueRuntimeConfig({ driver: "postgres" }, createClient)
  const transaction = { $query: async () => [], rollback: () => { throw new Error("rollback") } }
  const queue = namedQueueHandle("welcome")
  await expect(queue.send({}, { transaction })).resolves.toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
  await expect(Reflect.apply(queue.sendBatch, queue, [[{ payload: {}, transaction }]])).resolves.toMatchObject([undefined, { errors: [{ code: "QUEUE_OPERATION_UNSUPPORTED", index: 0 }], sent: [] }])
  expect(mode.peek("queue")).toBeUndefined()
  expect(createClient).not.toHaveBeenCalled()
})

it("rejects disabled Queues and unknown Definitions", async () => {
  setQueueRuntimeConfig(false)
  expect(() => namedQueueHandle("welcome").driver).toThrow(expect.objectContaining({ code: "QUEUE_DISABLED" }))
  await expect(namedQueueHandle("welcome").send({})).rejects.toMatchObject({ code: "QUEUE_DISABLED" })
  await expect(namedQueueHandle("welcome").send({})).rejects.toMatchObject({ code: "QUEUE_DISABLED" })
  setQueueRuntimeConfig({ driver: "cloudflare" })
  await expect(namedQueueHandle("misspelled").send({})).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NOT_FOUND" })
  const misspelled = namedQueueHandle("misspelled")
  await expect(misspelled.sendBatch([{ payload: {} }])).rejects.toMatchObject({ code: "QUEUE_DEFINITION_NOT_FOUND" })
  expect(mode.peek("queue")).toBeUndefined()
})

it.each<QueueDriver>(["local", "vercel"])("deduplicates %s sends and batches by Queue and idempotency key until reset", async (provider) => {
  setQueueRuntimeConfig({ driver: provider })
  const queue = namedQueueHandle("welcome")
  const [error, first] = await queue.send({ userId: 1 }, { idempotencyKey: "signup" })
  expect(error).toBeUndefined()
  expect(first).toEqual({ messageId: expect.any(String), status: "queued" })
  expect(await queue.send({ userId: 2 }, { idempotencyKey: "signup" })).toEqual([undefined, { ...first, status: "duplicate" }])
  const [batchError, batch] = await queue.sendBatch([
    { payload: { userId: 3 }, idempotencyKey: "signup" },
    { payload: { userId: 4 }, idempotencyKey: "digest" },
    { payload: { userId: 5 }, idempotencyKey: "digest" },
  ])
  expect(batchError).toBeUndefined()
  expect(batch?.sent).toEqual([
    { ...first, index: 0, status: "duplicate" },
    { index: 1, messageId: expect.any(String), status: "queued" },
    { index: 2, messageId: batch?.sent[1]?.messageId, status: "duplicate" },
  ])

  const otherQueue = namedQueueHandle("digest")
  await otherQueue.send({ userId: 6 }, { idempotencyKey: "signup" })
  await queue.send({ userId: 7 })
  await queue.send({ userId: 7 })
  expect(mode.peek("queue")).toMatchObject([
    { id: first?.messageId, queue: "welcome", payload: { userId: 1 } },
    { queue: "welcome", payload: { userId: 4 } },
    { queue: "digest", payload: { userId: 6 } },
    { queue: "welcome", payload: { userId: 7 } },
    { queue: "welcome", payload: { userId: 7 } },
  ])

  await mode.reset()
  const [, afterReset] = await queue.send({ userId: 8 }, { idempotencyKey: "signup" })
  expect(afterReset?.messageId).not.toBe(first?.messageId)
  expect(mode.peek("queue")).toMatchObject([{ id: afterReset?.messageId, payload: { userId: 8 } }])
})

it.each<[QueueDriver, Omit<QueueEnqueueOptions, "idempotencyKey" | "transaction">]>([
  ["cloudflare", { region: "iad1" }],
  ["cloudflare", { retention: "60s" }],
  ["vercel", { contentType: "json" }],
  ["local", { region: "iad1" }],
])("preserves %s option validation in sends and batches (%j)", async (provider, options) => {
  setQueueRuntimeConfig({ driver: provider })
  const queue = namedQueueHandle("welcome")
  expect(await queue.send({}, options)).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
  expect(await Reflect.apply(queue.sendBatch, queue, [[{ payload: {} }], options])).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
  expect(mode.peek("queue")).toBeUndefined()
})

it.each([{ driver: "cloudflare" }, { driver: "local", rules: "cloudflare" }] as const)("checks the Cloudflare Database prerequisite in $driver test mode", async (config) => {
  setQueueRuntimeConfig(config)
  const queue = namedQueueHandle("welcome")
  const options = { idempotencyKey: "key" }
  expect(queue.capabilities.idempotency).toBe(false)
  expect(await queue.send({}, options)).toMatchObject([{ code: "QUEUE_IDEMPOTENCY_NEEDS_DATABASE" }, undefined])
  expect(await queue.sendBatch([{ payload: {} }], options as never)).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
  expect(mode.peek("queue")).toBeUndefined()
  setQueueRuntimeConfig({ ...config, defaultDatabase: true })
  expect(queue.capabilities.idempotency).toBe(true)
  const first = await queue.send({ first: true }, queue.capabilities.idempotency ? options : {})
  expect(first).toMatchObject([undefined, { status: "queued" }])
  expect(await queue.send({}, options)).toEqual([undefined, { ...first[1], status: "duplicate" }])
  expect(mode.peek("queue")).toMatchObject([{ payload: { first: true } }])
})

it("rejects only the batch item with an explicitly undefined legacy timing key", async () => {
  const queue = namedQueueHandle("welcome")
  expect(await queue.sendBatch([{ payload: {} }, { payload: {}, delaySeconds: undefined } as never])).toMatchObject([undefined, { errors: [{ code: "QUEUE_OPERATION_UNSUPPORTED", index: 1 }], sent: [{ index: 0 }] }])
  expect(mode.peek("queue")).toHaveLength(1)
})

it("reports a deferred validation failure through the host task and dispatch-error hook", async () => {
  const pending: Promise<unknown>[] = []
  const onDispatchError = vi.fn()
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  setQueueRuntimeConfig({ driver: "cloudflare" })
  setQueueRuntimeRegistry({ welcome: async () => ({ run: handler, onDispatchError }) })
  setQueueRuntimeEventDefaults({ waitUntil: (promise: Promise<unknown>) => pending.push(promise) })
  try {
    namedQueueHandle("welcome").defer({}, { region: "iad1" })
    await Promise.all(pending)
    expect(onDispatchError).toHaveBeenCalledWith(expect.objectContaining({ code: "QUEUE_OPERATION_UNSUPPORTED" }), { name: "welcome" })
    expect(mode.peek("queue")).toBeUndefined()
  }
  finally {
    log.mockRestore()
  }
})
