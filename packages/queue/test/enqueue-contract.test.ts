import { unwrapCloudflareQueueBody } from "../src/internal/cloudflare-envelope.ts"
import * as v from "valibot"
import { afterEach, expect, it, vi } from "vitest"

import { queueCapabilities } from "../src/internal/capabilities.ts"

import { defineQueue } from "../src/definition.ts"
import { normalizeQueueEnqueueInput } from "../src/enqueue.ts"
import { createCloudflareQueueClient } from "../src/drivers/cloudflare.ts"
import { createLocalQueueClient, localQueueDeliveryRules, type LocalQueueEngine } from "../src/drivers/local.ts"
import { createPostgresQueueClient, createPostgresQueueEngine, type PostgresQueueEngine } from "../src/drivers/postgres.ts"
import { createNetlifyQueueClient } from "../src/drivers/netlify.ts"
import { createVercelQueueClient } from "../src/drivers/vercel.ts"
import { namedQueueHandle, sendToNamedQueue } from "../src/runtime/client.ts"
import { setQueueRuntimeConfig, setQueueRuntimeIdempotency, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import type { CloudflareQueueBinding, QueueDefinition, QueueEnqueueOptions, QueueTransaction } from "../src/types.ts"

afterEach(() => {
  setQueueRuntimeConfig(undefined)
  setQueueRuntimeIdempotency(undefined)
  setQueueRuntimeRegistry(undefined)
})

it("advertises Cloudflare idempotency only when installed and returns only IDs present in the delivery", async () => {
  const send = vi.fn<CloudflareQueueBinding["send"]>().mockResolvedValue(undefined)
  const sendBatch = vi.fn<CloudflareQueueBinding["sendBatch"]>().mockResolvedValue(undefined)
  setQueueRuntimeConfig({ driver: "cloudflare" }, (options) => {
    if (options.driver !== "cloudflare") throw new Error("Expected Cloudflare configuration")
    return createCloudflareQueueClient({ ...options, binding: { send, sendBatch } })
  })
  setQueueRuntimeRegistry({ audit: async () => defineQueue({ run: () => {} }) })
  const queue = namedQueueHandle("audit")
  const options = () => queue.capabilities.idempotency ? { idempotencyKey: "once" } : {}
  expect(options()).toEqual({})
  const [, unkeyed] = await queue.send("without Database", options())
  expect(unkeyed?.messageId).toBe(unwrapCloudflareQueueBody(send.mock.calls[0]?.[0]).id)
  const seen = new Set<string>()
  setQueueRuntimeIdempotency(async (key, dispatch) => {
    if (!seen.has(key)) {
      await dispatch()
      seen.add(key)
    }
    return [undefined, undefined]
  })
  expect(options()).toEqual({ idempotencyKey: "once" })
  const [, first] = await queue.send("first", options())
  expect(first).toEqual({ messageId: expect.any(String), status: "queued" })
  expect(unwrapCloudflareQueueBody(send.mock.calls[1]?.[0])).toEqual({ id: first?.messageId, payload: "first" })
  expect(await queue.send("duplicate", options())).toEqual([undefined, { status: "duplicate" }])
  expect(send).toHaveBeenCalledTimes(2)

  expect(await queue.send("text", { contentType: "text" })).toEqual([undefined, { status: "queued" }])
  expect(send.mock.calls[2]?.[0]).toBe("text")
  const bytes = new Uint8Array([1, 2])
  const [, batch] = await queue.sendBatch([{ payload: "json" }, { contentType: "bytes", payload: bytes }, { payload: "not sent", idempotencyKey: "item" }])
  const messages = Array.from(sendBatch.mock.calls[0]?.[0] ?? [])
  expect(batch).toMatchObject({ errors: [{ code: "QUEUE_OPERATION_UNSUPPORTED", index: 2 }], sent: [{ index: 0, messageId: expect.any(String) }, { index: 1 }] })
  expect(batch?.sent[0]?.messageId).toBe(unwrapCloudflareQueueBody(messages[0]?.body).id)
  expect(batch?.sent[1]).toEqual({ index: 1, status: "queued" })
  expect(messages[1]?.body).toBe(bytes)
})

it("sends valid Vercel batch items despite bad item timing or region, and rejects bad defaults", async () => {
  const sendBatch = vi.fn(async () => [{ messageId: "provider-id", status: "sent" as const }])
  setQueueRuntimeConfig({ driver: "vercel" }, async () => createVercelQueueClient({ driver: "vercel", topic: "audit", client: { send: vi.fn(), sendBatch, handleCallback: vi.fn() } }))
  setQueueRuntimeRegistry({ audit: async () => defineQueue({ run: () => {} }) })
  const queue = namedQueueHandle("audit")
  const items = [{ payload: "ok", idempotencyKey: "stable" }, { payload: "retention", retention: 50 as never }, { payload: "region", region: "iad1" } as never, { payload: "dedupe", dedupeFor: "1h" } as never]
  for (const [options, code] of [[{ idempotencyKey: "batch" }, "QUEUE_OPERATION_UNSUPPORTED"], [{ region: "iad1" }, "QUEUE_OPERATION_UNSUPPORTED"], [{ dedupeFor: "1h" }, "QUEUE_OPERATION_UNSUPPORTED"], [{ retention: 50 }, "RUNTIME_DURATION_INVALID"]] as const) {
    expect(await queue.sendBatch(items, options as never)).toMatchObject([{ code }, undefined])
  }
  expect(sendBatch).not.toHaveBeenCalled()
  expect(await queue.sendBatch(items, { retention: "1h" })).toMatchObject([undefined, {
    errors: [{ code: "RUNTIME_DURATION_INVALID", index: 1 }, { code: "QUEUE_OPERATION_UNSUPPORTED", index: 2 }, { code: "QUEUE_OPERATION_UNSUPPORTED", index: 3 }],
    sent: [{ index: 0, messageId: "provider-id" }],
  }])
  expect(sendBatch).toHaveBeenCalledExactlyOnceWith("audit", [{ payload: "ok", idempotencyKey: "stable", retentionSeconds: 3600 }])
})

it.each(["cloudflare", "local", "postgres", "vercel"] as const)("rejects unsupported options before dispatching a %s batch", async (provider) => {
  const dispatch = vi.fn()
  const client = provider === "cloudflare"
    ? createCloudflareQueueClient({ driver: provider, binding: { send: vi.fn(), sendBatch: dispatch } })
    : provider === "vercel"
      ? await createVercelQueueClient({ driver: provider, topic: "audit", client: { send: vi.fn(), sendBatch: dispatch, handleCallback: vi.fn() } })
      : provider === "postgres"
        ? createPostgresQueueClient({ enqueue: dispatch } as unknown as PostgresQueueEngine, "audit")
        : createLocalQueueClient({ enqueue: dispatch, rules: localQueueDeliveryRules.local } as unknown as LocalQueueEngine, "audit")

  const window = { dedupeFor: "1h" }
  for (const result of [await client.sendBatch([{ payload: {}, ...window } as never]), await client.sendBatch([{ payload: {} }], window as never)]) {
    expect(result).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED", why: expect.stringContaining("`dedupeFor`") }, undefined])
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
  const enqueue = vi.spyOn(engine, "enqueue").mockImplementation(async (_queue, entries) => entries.map(entry => entry.id))
  const client = createPostgresQueueClient(engine, "audit")
  try {
    await expect(client.send("event", { transaction })).resolves.toEqual([undefined, { messageId: expect.any(String), status: "queued" }])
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

it.each([
  ["BadRequestError", false],
  ["UnauthorizedError", false],
  ["ForbiddenError", false],
  ["PayloadTooLargeError", false],
  ["TooManyRequestsError", true],
  ["InternalServerError", true],
  ["Error", true],
] as const)("tells if a second send can work after a Vercel send fails with %s: %s", async (name, retryable) => {
  const cause = Object.assign(new Error("network"), { name })
  const fail = vi.fn(async () => { throw cause })
  setQueueRuntimeConfig({ driver: "vercel" }, async () => createVercelQueueClient({ driver: "vercel", topic: "audit", client: { send: fail, sendBatch: fail, handleCallback: vi.fn() } }))
  setQueueRuntimeRegistry({ audit: async () => defineQueue({ run: () => {} }) })
  const queue = namedQueueHandle("audit")
  const expected = { cause, code: "QUEUE_PROVIDER_FAILED", retryable }

  const [error] = await queue.send("job", { idempotencyKey: "turn-1" })
  expect(error).toMatchObject(expected)
  expect(error?.toJSON()).toMatchObject({ code: "QUEUE_PROVIDER_FAILED", retryable })
  expect(JSON.parse(JSON.stringify(error))).toMatchObject({ code: "QUEUE_PROVIDER_FAILED", fix: expect.any(String), retryable })
  expect(await queue.sendBatch([{ payload: "job" }])).toMatchObject([expected, undefined])
  expect(await sendToNamedQueue("audit", "job")).toMatchObject([expected, undefined])
})

it("says that a second send cannot help when the call or the configuration causes the error", async () => {
  const send = vi.fn(async () => ({ messageId: "" }))
  setQueueRuntimeConfig({ driver: "vercel" }, async () => createVercelQueueClient({ driver: "vercel", topic: "audit", client: { send, handleCallback: vi.fn() } }))
  const audit = defineQueue({ schema: v.object({ email: v.string() }), run: () => {} })
  setQueueRuntimeRegistry({ audit: async () => audit as QueueDefinition })
  const queue = namedQueueHandle("audit")
  const job = { email: "ada@example.com" }

  expect(await queue.send({ email: 1 })).toMatchObject([{ code: "QUEUE_PAYLOAD_INVALID", retryable: false }, undefined])
  expect(await queue.send(job, { contentType: "json" })).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED", retryable: false }, undefined])
  expect(await queue.send(job, { delay: "soon" as never })).toMatchObject([{ code: "RUNTIME_DURATION_INVALID", retryable: false }, undefined])
  expect(await queue.send(job, { delay: "8d" })).toMatchObject([{ code: "QUEUE_DELAY_TOO_LONG", retryable: false }, undefined])
  expect(await queue.send(job, { dedupeFor: "1h" })).toMatchObject([{ code: "QUEUE_DEDUPE_NEEDS_KEY", retryable: false }, undefined])
  expect(await queue.sendBatch([{ payload: job }], { region: "iad1" } as never)).toMatchObject([{ code: "QUEUE_OPERATION_UNSUPPORTED", retryable: false }, undefined])
  expect(await queue.sendBatch([{ payload: job }])).toMatchObject([{ cause: { code: "QUEUE_VERCEL_SEND_BATCH_UNAVAILABLE" }, code: "QUEUE_PROVIDER_FAILED", retryable: false }, undefined])
  expect(send).not.toHaveBeenCalled()

  expect(await queue.send(job)).toMatchObject([{ code: "QUEUE_PROVIDER_INVALID_RESPONSE", retryable: true }, undefined])
})

it("says that a second send cannot help a batch job that the call refuses", async () => {
  const sendBatch = vi.fn(async () => [{ messageId: "provider-id", status: "sent" as const }])
  setQueueRuntimeConfig({ driver: "vercel" }, async () => createVercelQueueClient({ driver: "vercel", topic: "audit", client: { send: vi.fn(), sendBatch, handleCallback: vi.fn() } }))
  const audit = defineQueue({ schema: v.object({ email: v.string() }), run: () => {} })
  setQueueRuntimeRegistry({ audit: async () => audit as QueueDefinition })
  const job = { email: "ada@example.com" }

  const [error, result] = await namedQueueHandle("audit").sendBatch([{ payload: { email: 1 } }, { payload: job }, { contentType: "json", payload: job }, { delay: "8d", payload: job }])
  expect(error).toBeUndefined()
  expect(result?.errors).toEqual([
    { code: "QUEUE_PAYLOAD_INVALID", index: 0, message: expect.any(String), retryable: false },
    { code: "QUEUE_OPERATION_UNSUPPORTED", index: 2, message: expect.any(String), retryable: false },
    { code: "QUEUE_DELAY_TOO_LONG", index: 3, message: expect.any(String), retryable: false },
  ])
  expect(result?.sent).toEqual([{ index: 1, messageId: "provider-id", status: "queued" }])
})

it.each([
  [503, true],
  [413, false],
] as const)("tells if a second send can work for a batch job that Vercel fails with %s: %s", async (statusCode, retryable) => {
  const sendBatch = vi.fn(async () => [{ messageId: "provider-id", status: "sent" as const }, { error: "Not accepted", retryable, status: "failed" as const, statusCode }])
  setQueueRuntimeConfig({ driver: "vercel" }, async () => createVercelQueueClient({ driver: "vercel", topic: "audit", client: { send: vi.fn(), sendBatch, handleCallback: vi.fn() } }))
  setQueueRuntimeRegistry({ audit: async () => defineQueue({ run: () => {} }) })

  const [error, result] = await namedQueueHandle("audit").sendBatch([{ idempotencyKey: "turn-1", payload: "first" }, { idempotencyKey: "turn-2", payload: "second" }])
  expect(error).toBeUndefined()
  expect(result).toEqual({ errors: [{ code: "QUEUE_PROVIDER_FAILED", index: 1, message: "Not accepted", retryable }], sent: [{ index: 0, messageId: "provider-id", status: "accepted" }] })
})

it("honors a provider error that says a retry cannot help, and does not retry an event that Netlify refuses", async () => {
  const cause = Object.assign(new Error("Queue is deleted"), { retryable: false })
  setQueueRuntimeConfig({ driver: "cloudflare" }, () => createCloudflareQueueClient({ driver: "cloudflare", binding: { send: async () => { throw cause }, sendBatch: vi.fn() } }))
  setQueueRuntimeRegistry({ audit: async () => defineQueue({ run: () => {} }) })
  expect(await namedQueueHandle("audit").send("job")).toMatchObject([{ cause, code: "QUEUE_PROVIDER_FAILED", retryable: false }, undefined])

  setQueueRuntimeConfig({ driver: "netlify" }, async () => createNetlifyQueueClient({ driver: "netlify", event: "audit", client: { send: async () => ({ eventId: "", sendStatus: "failed" }) } }))
  expect(await namedQueueHandle("audit").send("job")).toMatchObject([{ code: "QUEUE_NETLIFY_SEND_REFUSED", retryable: false }, undefined])
})
