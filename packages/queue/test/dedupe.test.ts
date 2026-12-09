import { describe, expect, it, vi } from "vitest"

import { createVercelQueueClient } from "../src/drivers/vercel.ts"
import { queueCapabilities } from "../src/internal/capabilities.ts"
import { queueUnsupportedOptionsError } from "../src/errors.ts"

describe("dedupeFor", () => {
  async function vercel() {
    const send = vi.fn(async () => ({ messageId: "provider-id" }))
    const client = await createVercelQueueClient({ driver: "vercel", topic: "audit", client: { send, handleCallback: vi.fn() } })
    return { client, send }
  }

  it("lets Vercel hold the key, up to 24 hours and no longer than retention", async () => {
    const { client, send } = await vercel()

    expect((await client.send({}, { dedupeFor: "12h", idempotencyKey: "k" }))[0]).toBeUndefined()
    expect(send).toHaveBeenLastCalledWith("audit", {}, expect.objectContaining({ idempotencyKey: "k", retentionSeconds: 86400 }))
    expect((await client.send({}, { dedupeFor: "24h", idempotencyKey: "k", retention: "48h" }))[0]).toBeUndefined()
    send.mockClear()

    expect((await client.send({}, { dedupeFor: "25h", idempotencyKey: "k", retention: "48h" }))[0]).toMatchObject({ code: "QUEUE_DEDUPE_WINDOW_TOO_LONG" })
    expect((await client.send({}, { dedupeFor: "2h", idempotencyKey: "k", retention: "1h" }))[0]).toMatchObject({ code: "QUEUE_DEDUPE_WINDOW_TOO_LONG" })
    expect((await client.send({}, { dedupeFor: "1h" }))[0]).toMatchObject({ code: "QUEUE_DEDUPE_NEEDS_KEY" })
    expect((await client.send({}, { dedupeFor: "1h", idempotencyKey: "" }))[0]).toMatchObject({ code: "QUEUE_DEDUPE_NEEDS_KEY" })
    expect(send).not.toHaveBeenCalled()
  })

  it("is unsupported where idempotencyKey is", () => {
    expect(queueUnsupportedOptionsError({ dedupeFor: "1h", idempotencyKey: "k" }, "netlify", queueCapabilities("netlify"))).toMatchObject({ code: "QUEUE_OPERATION_UNSUPPORTED" })
    expect(queueUnsupportedOptionsError({ dedupeFor: "1h", idempotencyKey: "k" }, "postgres", queueCapabilities("postgres"))).toBeUndefined()
  })
})
