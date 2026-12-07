import { unwrapCloudflareQueueBody } from "../src/internal/cloudflare-envelope.ts"
import * as v from "valibot"
import { afterEach, expect, it, vi } from "vitest"

import { queueCapabilities } from "../src/internal/capabilities.ts"

import { defineQueue } from "../src/definition.ts"
import { normalizeQueueEnqueueInput } from "../src/enqueue.ts"
import { createCloudflareQueueClient } from "../src/providers/cloudflare.ts"
import { createLocalQueueClient, localQueueDeliveryRules, type LocalQueueEngine } from "../src/providers/local.ts"
import { createPostgresQueueClient, createPostgresQueueEngine, type PostgresQueueEngine } from "../src/providers/postgres.ts"
import { createVercelQueueClient } from "../src/providers/vercel.ts"
import { namedQueueHandle } from "../src/runtime/client.ts"
import { setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import type { QueueDefinition, QueueEnqueueOptions, QueueTransaction } from "../src/types.ts"

afterEach(() => {
  setQueueRuntimeConfig(undefined)
  setQueueRuntimeRegistry(undefined)
})

it.each(["cloudflare", "local", "postgres", "vercel"] as const)("rejects removed timing keys before dispatching a %s batch", async (provider) => {
  const dispatch = vi.fn()
  const client = provider === "cloudflare"
    ? createCloudflareQueueClient({ driver: provider, binding: { send: vi.fn(), sendBatch: dispatch } })
    : provider === "vercel"
      ? await createVercelQueueClient({ driver: provider, topic: "audit", client: { send: vi.fn(), sendBatch: dispatch, handleCallback: vi.fn() } })
      : provider === "postgres"
        ? createPostgresQueueClient({ enqueue: dispatch } as unknown as PostgresQueueEngine, "audit")
        : createLocalQueueClient({ enqueue: dispatch, rules: localQueueDeliveryRules.local } as unknown as LocalQueueEngine, "audit")

  for (const key of ["delaySeconds", "retentionSeconds"]) {
    const item = { payload: {}, [key]: 60 }
    const options = { delay: "1m" as const, [key]: 60 }
    for (const result of [await client.sendBatch([{ payload: {} }, item]), await client.sendBatch([{ payload: {} }], options)]) {
      expect(result).toMatchObject([{ code: "QUEUE_UNSUPPORTED_OPTION", fix: expect.stringContaining("Rename `delaySeconds` to `delay`"), why: expect.stringContaining(key) }, undefined])
    }
  }
  const item = { body: {}, transaction }
  const options = { delay: "1m", transaction }
  for (const result of [await Reflect.apply(client.sendBatch, client, [[item]]), await Reflect.apply(client.sendBatch, client, [[{ payload: {} }], options])]) {
    expect(result).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED", why: expect.stringContaining("`transaction`") }, undefined])
  }
  expect(dispatch).not.toHaveBeenCalled()
})

it.each(["cloudflare", "vercel"] as const)("preserves business option names through %s enqueue", async (provider) => {
  const sent: { payload: unknown, options: unknown }[] = []
  const client = provider === "cloudflare"
    ? createCloudflareQueueClient({
        driver: provider,
        binding: {
          send: async (payload, options) => { sent.push({ payload, options }) },
          sendBatch: vi.fn(async () => {}),
        },
      })
    : await createVercelQueueClient({
        driver: provider,
        topic: "audit",
        client: {
          send: async (_topic, payload, options) => {
            sent.push({ payload, options })
            return { messageId: "provider-id" }
          },
          handleCallback: vi.fn(),
        },
      })
  setQueueRuntimeConfig({ driver: provider }, async () => client)
  setQueueRuntimeRegistry({ audit: async () => defineQueue({ run: () => {} }) })

  const payloads = [
    { payload: "event" },
    { payload: "event", region: "business-region", id: "business-id" },
    { payload: "event", region: "business-region", id: "business-id", kind: "audit" },
  ]
  for (const payload of payloads) {
    expect((await namedQueueHandle("audit").send(payload, { delay: "5s" }))[0]).toBeUndefined()
  }
  expect(sent.map(call => provider === "cloudflare" ? unwrapCloudflareQueueBody(call.payload).payload : call.payload)).toEqual(payloads)
  for (const call of sent) {
    expect(call.options).toMatchObject({ delaySeconds: 5 })
    expect(call.options).not.toMatchObject({ region: "business-region" })
  }
  if (provider === "vercel") {
    expect(sent[0]?.options).toMatchObject({ idempotencyKey: expect.any(String) })
    await expect(client.send(payloads[0], { contentType: "json" })).resolves.toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
  }
  else {
    await expect(client.send(payloads[0], { region: "iad1" })).resolves.toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
  }
})

it.each(["cloudflare", "vercel"] as const)("rejects a caller message id through %s before the provider call", async (provider) => {
  const send = vi.fn(async () => ({ messageId: "provider-id" }))
  const client = provider === "cloudflare"
    ? createCloudflareQueueClient({ driver: provider, binding: { send, sendBatch: vi.fn(async () => {}) } })
    : await createVercelQueueClient({ driver: provider, topic: "audit", client: { send, handleCallback: vi.fn() } })

  const [error, result] = await client.send("event", { id: "own-id" } as QueueEnqueueOptions)
  expect(result).toBeUndefined()
  expect(error).toMatchObject({
    code: "QUEUE_UNSUPPORTED_OPTION",
    fix: "Remove `id`. ViteHub generates the message ID. To deduplicate sends, pass `idempotencyKey` on a provider that supports it.",
  })
  expect(send).not.toHaveBeenCalled()
})

it("returns the message id that the Cloudflare envelope carries to the handler", async () => {
  const client = createCloudflareQueueClient({ driver: "cloudflare", binding: { send: vi.fn(async () => {}), sendBatch: vi.fn(async () => {}) } })

  expect(await client.send("event")).toEqual([undefined, { messageId: expect.any(String), status: "queued" }])
})

it("generates the message id and ignores an inherited id", () => {
  const inherited = Object.create({ id: "inherited-id" }) as QueueEnqueueOptions
  const input = normalizeQueueEnqueueInput("event", inherited)

  expect(input.id).toMatch(/^queue_/)
  expect(input.options).toEqual({})
})

const transaction: QueueTransaction = {
  $query: vi.fn(async () => []),
  rollback: () => { throw new Error("rollback") },
}

it("forwards a transaction to the Postgres engine without accepting other unsupported options", async () => {
  const engine = createPostgresQueueEngine({
    connection: { url: "postgres://localhost/test" },
    load: async () => undefined,
    missing: vi.fn(),
    queues: () => [],
  })
  const enqueue = vi.spyOn(engine, "enqueue").mockResolvedValue(["job-id"])
  const client = createPostgresQueueClient(engine, "audit")
  try {
    await expect(client.send("event", { transaction })).resolves.toEqual([undefined, { messageId: "job-id", status: "queued" }])
    expect(enqueue).toHaveBeenCalledWith("audit", [expect.objectContaining({ payload: "event" })], transaction)
    await expect(client.send("event", { region: "iad1", transaction })).resolves.toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED" }, undefined])
    expect(enqueue).toHaveBeenCalledTimes(1)
  }
  finally {
    await engine.close()
  }
})

it.each(["cloudflare", "local", "vercel", "postgres"] as const)("rejects a Database transaction without Postgres persistence under %s rules", async (provider) => {
  const send = vi.fn(async () => ({ messageId: "provider-id" }))
  const enqueue = vi.fn()
  const client = provider === "cloudflare"
    ? createCloudflareQueueClient({ driver: provider, binding: { send, sendBatch: vi.fn() } })
    : provider === "vercel"
      ? await createVercelQueueClient({ driver: provider, topic: "audit", client: { send, handleCallback: vi.fn() } })
      : createLocalQueueClient({ enqueue, rules: localQueueDeliveryRules[provider] } as unknown as LocalQueueEngine, "audit")

  const [error] = await client.send("event", { transaction })
  expect(error).toMatchObject({ code: "QUEUE_OPERATION_UNSUPPORTED", why: expect.stringContaining("`transaction`"), fix: expect.stringContaining("capabilities.transaction") })
  expect(send).not.toHaveBeenCalled()
  expect(enqueue).not.toHaveBeenCalled()
})

it("reports a deferred send with a transaction to onDispatchError and sends nothing", async () => {
  const send = vi.fn(async () => ({ messageId: "provider-id" }))
  const onDispatchError = vi.fn()
  setQueueRuntimeConfig({ driver: "vercel" }, async () => createVercelQueueClient({ driver: "vercel", topic: "audit", client: { send, handleCallback: vi.fn() } }))
  setQueueRuntimeRegistry({ audit: async () => defineQueue({ run: () => {}, onDispatchError }) })
  vi.spyOn(console, "error").mockImplementation(() => {})

  const audit = namedQueueHandle("audit")
  Reflect.apply(audit.defer, audit, ["event", { transaction }])
  await vi.waitFor(() => expect(onDispatchError).toHaveBeenCalledWith(expect.objectContaining({ code: "QUEUE_OPERATION_UNSUPPORTED" }), { name: "audit" }))
  expect(send).not.toHaveBeenCalled()
})

it("checks the payload with the schema of the Queue Definition and sends nothing when it fails", async () => {
  const send = vi.fn(async () => ({ messageId: "provider-id" }))
  const sendBatch = vi.fn(async () => [{ messageId: "provider-id", status: "sent" as const }])
  setQueueRuntimeConfig({ driver: "vercel" }, async () => createVercelQueueClient({ driver: "vercel", topic: "audit", client: { send, sendBatch, handleCallback: vi.fn() } }))
  const audit = defineQueue({ schema: v.object({ email: v.pipe(v.string(), v.trim()) }), run: () => {} })
  setQueueRuntimeRegistry({ audit: async () => audit as QueueDefinition })

  const handle = namedQueueHandle("audit")
  const [invalid] = await handle.send({ email: 1 })
  expect(invalid).toMatchObject({ code: "QUEUE_PAYLOAD_INVALID", data: { issues: [{ path: "email" }], queue: "audit" } })
  const [invalidBatch, invalidResult] = await handle.sendBatch([{ payload: {} }])
  expect(invalidBatch).toBeUndefined()
  expect(invalidResult).toMatchObject({ errors: [{ code: "QUEUE_PAYLOAD_INVALID", index: 0 }], sent: [] })
  expect(send).not.toHaveBeenCalled()
  expect(sendBatch).not.toHaveBeenCalled()

  expect((await handle.send({ email: " ada@example.com " }))[0]).toBeUndefined()
  expect(send).toHaveBeenCalledWith("audit", { email: "ada@example.com" }, expect.anything())
})

it("sends with a Date delay as the seconds until that time", async () => {
  vi.useFakeTimers({ now: 0, toFake: ["Date"] })
  try {
    const send = vi.fn(async () => undefined)
    const client = createCloudflareQueueClient({ driver: "cloudflare", binding: { send, sendBatch: vi.fn() } })
    expect((await client.send("event", { delay: new Date(90_000) }))[0]).toBeUndefined()
    expect(send).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ delaySeconds: 90 }))
    expect((await client.send("event", { delay: new Date(Number.NaN) }))[0]).toMatchObject({ code: "RUNTIME_DELAY_INVALID" })
  }
  finally {
    vi.useRealTimers()
  }
})

it("tells the longest delay of each driver", () => {
  expect(queueCapabilities("cloudflare").delay).toEqual({ max: "24h" })
  expect(queueCapabilities("vercel").delay).toEqual({ max: "7d" })
  expect(queueCapabilities("local").delay).toEqual({ max: false })
  expect(queueCapabilities("postgres").delay).toEqual({ max: false })
})
