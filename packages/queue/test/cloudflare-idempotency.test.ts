import { PGlite } from "@electric-sql/pglite"
import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { runIdempotent } from "../../database/src/runtime/idempotency.ts"
import { createCloudflareQueueClient } from "../src/drivers/cloudflare.ts"

import type { IdempotencyDatabase } from "../../database/src/runtime/idempotency.ts"
import type { CloudflareQueueIdempotency } from "../src/types.ts"

const registry = {} as { db: IdempotencyDatabase }
const idempotency: CloudflareQueueIdempotency = (key, send, options) => runIdempotent(registry.db, key, send, { ttl: options?.ttl ?? "1d" })

let worker: Miniflare | undefined
const pglite = new PGlite()
afterAll(async () => {
  await worker?.dispose()
  await pglite.close()
})

const databases: [string, () => Promise<IdempotencyDatabase>][] = [
  ["D1", async () => {
    worker ??= new Miniflare({ compatibilityDate: "2026-07-14", d1Databases: ["DB"], modules: true, script: "export default { fetch() { return new Response('queue idempotency test') } }" })
    return drizzleD1(await worker.getD1Database("DB"))
  }],
  ["Postgres", async () => {
    await pglite.waitReady
    return drizzlePglite({ client: pglite })
  }],
]

it.each([{}, { idempotencyKey: "" }])("rejects dedupeFor without a non-empty key (%j)", async (options) => {
  const send = vi.fn(async () => {})
  const claim = vi.fn(idempotency)
  const client = createCloudflareQueueClient({ binding: { send, sendBatch: vi.fn(async () => {}) }, driver: "cloudflare", idempotency: claim })
  expect(await client.send({}, { ...options, dedupeFor: "1h" })).toMatchObject([{ code: "QUEUE_DEDUPE_NEEDS_KEY" }, undefined])
  expect(claim).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

describe.each(databases)("Cloudflare idempotencyKey on %s", (_name, connect) => {
  beforeAll(async () => { registry.db = await connect() })

  function createClient(queue = "detect") {
    const send = vi.fn(async () => {})
    const client = createCloudflareQueueClient({ binding: { send, sendBatch: vi.fn(async () => {}) }, driver: "cloudflare", idempotency, queue })
    return { client, send }
  }

  it("sends one message for two sends with the same key", async () => {
    const { client, send } = createClient()

    const first = await client.send({ id: 1 }, { idempotencyKey: "a" })
    expect(first).toEqual([undefined, { messageId: expect.any(String), status: "queued" }])
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: first[1]?.messageId, payload: { id: 1 } }), expect.anything())
    expect(await client.send({ id: 1 }, { idempotencyKey: "a" })).toEqual([undefined, { status: "duplicate" }])
    expect(send).toHaveBeenCalledTimes(1)

    await client.send({ id: 2 }, { idempotencyKey: "b" })
    expect(send).toHaveBeenCalledTimes(2)
  })

  it("holds the key for dedupeFor instead of one day", async ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    onTestFinished(() => { vi.useRealTimers() })
    const { client, send } = createClient("dedupe-for")
    const options = { dedupeFor: "1s", idempotencyKey: "short" } as const

    await client.send({ id: 1 }, options)
    await client.send({ id: 1 }, options)
    expect(send).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1100)
    await client.send({ id: 1 }, options)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(expect.anything(), {})
  })

  it("does not report acceptance while another send holds the key and then fails", async () => {
    const { client, send } = createClient()

    let start = () => {}
    const started = new Promise<void>(resolve => { start = resolve })
    let fail = () => {}
    const held = new Promise<void>((_, reject) => { fail = () => reject(new Error("send failed")) })
    send.mockImplementationOnce(() => { start(); return held })
    const first = client.send({}, { idempotencyKey: "race" })
    try {
      await started
      expect(await client.send({}, { idempotencyKey: "race" })).toMatchObject([
        { code: "QUEUE_PROVIDER_FAILED", cause: { code: "DATABASE_IDEMPOTENCY_IN_PROGRESS" } }, undefined,
      ])
    }
    finally {
      fail()
      expect(await first).toMatchObject([{ code: "QUEUE_PROVIDER_FAILED" }, undefined])
    }
    expect(send).toHaveBeenCalledTimes(1)
    expect(await client.send({}, { idempotencyKey: "race" })).toEqual([undefined, { messageId: expect.any(String), status: "queued" }])
    expect(send).toHaveBeenCalledTimes(2)
  })

  it("keeps the same key in two Queues apart", async () => {
    const first = createClient("first")
    const second = createClient("second")

    await first.client.send({}, { idempotencyKey: "same" })
    await second.client.send({}, { idempotencyKey: "same" })
    expect(first.send).toHaveBeenCalledTimes(1)
    expect(second.send).toHaveBeenCalledTimes(1)
  })

  it("frees the key when the send fails", async () => {
    const { client, send } = createClient()
    send.mockRejectedValueOnce(new Error("binding down"))

    expect(await client.send({}, { idempotencyKey: "retry" })).toMatchObject([{ code: "QUEUE_PROVIDER_FAILED" }, undefined])
    expect(await client.send({}, { idempotencyKey: "retry" })).toEqual([undefined, { messageId: expect.any(String), status: "queued" }])
    expect(send).toHaveBeenCalledTimes(2)
  })
})

describe("Cloudflare idempotencyKey without a Database", () => {
  it("returns QUEUE_IDEMPOTENCY_NEEDS_DATABASE and sends nothing", async () => {
    const send = vi.fn(async () => {})
    const client = createCloudflareQueueClient({ binding: { send, sendBatch: vi.fn(async () => {}) }, driver: "cloudflare" })

    const [error] = await client.send({}, { idempotencyKey: "a" })
    expect(error).toMatchObject({
      code: "QUEUE_IDEMPOTENCY_NEEDS_DATABASE",
      fix: expect.stringContaining("Default Database"),
    })
    expect(send).not.toHaveBeenCalled()
    expect(await client.send({})).toEqual([undefined, { messageId: expect.any(String), status: "queued" }])
  })
})
