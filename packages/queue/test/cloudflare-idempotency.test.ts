import { PGlite } from "@electric-sql/pglite"
import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { withIdempotency } from "../../database/src/idempotency.ts"
import { createCloudflareQueueClient } from "../src/providers/cloudflare.ts"

import type { IdempotencyDatabase } from "../../database/src/runtime/idempotency.ts"
import type { CloudflareQueueIdempotency } from "../src/types.ts"

const registry = vi.hoisted(() => ({ db: undefined as unknown }))
vi.mock("@vite-hub/database/runtime/registry", () => ({ useDatabase: () => ({ db: registry.db }) }))

// Same wiring as the generated Nitro plugin.
const idempotency: CloudflareQueueIdempotency = async (key, send) => { await withIdempotency(key, send, { ttl: 86_400 }) }

const worker = new Miniflare({ compatibilityDate: "2026-07-14", d1Databases: ["DB"], modules: true, script: "export default { fetch() { return new Response('queue idempotency test') } }" })
const pglite = new PGlite()
afterAll(async () => {
  await worker.dispose()
  await pglite.close()
})
beforeAll(() => worker.ready)

const databases: [string, () => Promise<IdempotencyDatabase>][] = [
  ["D1", async () => drizzleD1(await worker.getD1Database("DB"))],
  ["Postgres", async () => {
    await pglite.exec("DROP TABLE IF EXISTS vitehub_idempotency_keys")
    return drizzlePglite({ client: pglite })
  }],
]

describe.each(databases)("Cloudflare idempotencyKey on %s", (_name, fresh) => {
  function createClient(queue = "detect") {
    const send = vi.fn(async () => {})
    const client = createCloudflareQueueClient({ binding: { send, sendBatch: vi.fn(async () => {}) }, driver: "cloudflare", idempotency, queue })
    return { client, send }
  }

  it("sends one message for two sends with the same key", async () => {
    registry.db = await fresh()
    const { client, send } = createClient()

    expect(await client.send({ id: 1 }, { idempotencyKey: "a" })).toEqual([undefined, { status: "queued" }])
    expect(await client.send({ id: 1 }, { idempotencyKey: "a" })).toEqual([undefined, { status: "queued" }])
    expect(send).toHaveBeenCalledTimes(1)

    await client.send({ id: 2 }, { idempotencyKey: "b" })
    expect(send).toHaveBeenCalledTimes(2)
  })

  it("sends once for two sends at the same time", async () => {
    registry.db = await fresh()
    const { client, send } = createClient()

    const results = await Promise.all([client.send({}, { idempotencyKey: "race" }), client.send({}, { idempotencyKey: "race" })])
    expect(results).toEqual([[undefined, { status: "queued" }], [undefined, { status: "queued" }]])
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("keeps the same key in two Queues apart", async () => {
    registry.db = await fresh()
    const first = createClient("first")
    const second = createClient("second")

    await first.client.send({}, { idempotencyKey: "same" })
    await second.client.send({}, { idempotencyKey: "same" })
    expect(first.send).toHaveBeenCalledTimes(1)
    expect(second.send).toHaveBeenCalledTimes(1)
  })

  it("frees the key when the send fails", async () => {
    registry.db = await fresh()
    const { client, send } = createClient()
    send.mockRejectedValueOnce(new Error("binding down"))

    expect(await client.send({}, { idempotencyKey: "retry" })).toMatchObject([{ code: "QUEUE_PROVIDER_FAILED" }, undefined])
    expect(await client.send({}, { idempotencyKey: "retry" })).toEqual([undefined, { status: "queued" }])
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
    expect(await client.send({})).toEqual([undefined, { status: "queued" }])
  })
})
