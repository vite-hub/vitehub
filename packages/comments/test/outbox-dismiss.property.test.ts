import fc from "fast-check"
import { afterEach, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createCommentsClient, createMemoryOutboxStore, type CommentsOutboxStore } from "../src/client.ts"
import { createMemoryTransport } from "../src/testing.ts"

afterEach(() => {
  vi.unstubAllGlobals()
})

it("dismisses every reply to a draft even when some saves failed (#6951)", async () => {
  vi.stubGlobal("navigator", { onLine: false })
  vi.stubGlobal("BroadcastChannel", undefined)
  const user = { id: "ana" }
  const subject = { kind: "page", id: "/pricing" }
  const anchor = { kind: "page" } as const
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }), async (failures) => {
    const memory = createMemoryOutboxStore()
    let full = false
    const store: CommentsOutboxStore = {
      ...memory,
      async update(account, change) {
        if (full) throw new DOMException("Full", "QuotaExceededError")
        return memory.update(account, change)
      },
    }
    const client = createCommentsClient({ transport: createMemoryTransport({ user }), user, query: { subject }, outbox: { account: user.id, store } })
    const keep = await client.create({ subject, anchor, body: "Keep", requestId: "keep" })
    const draft = await client.create({ subject, anchor, body: "Discard", requestId: "discard" })
    for (const [index, fail] of failures.entries()) {
      full = fail
      await client.reply({ threadId: draft.id, body: "Reply", requestId: String(index) })
    }
    full = false
    expect(client.outbox.failures).toHaveLength(failures.filter(Boolean).length)
    await client.delete({ threadId: draft.id })
    expect(client.outbox.entries.map(entry => entry.id)).toEqual([keep.id])
    expect((await store.list(user.id)).map(entry => entry.id)).toEqual([keep.id])
  }), propertyRuns())
})
