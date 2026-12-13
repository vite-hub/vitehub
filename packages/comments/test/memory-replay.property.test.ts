import fc from "fast-check"
import { expect, it } from "vitest"

import { hostileKey, propertyRuns } from "../../internal/test-utils/property.ts"
import { createMemoryTransport } from "../src/testing.ts"

it.each(["create", "reply"] as const)("replays a %s after restoring the memory transport (#6953)", async (kind) => {
  const user = { id: "ana" }
  const subject = { kind: "page", id: "/pricing" }
  const anchor = { kind: "page" } as const
  const keys = fc.oneof(fc.uuid(), hostileKey.filter(key => key.length > 0))
  await fc.assert(fc.asyncProperty(keys, async (requestId) => {
    const original = createMemoryTransport({ user })
    const draft = { subject, anchor, body: "First", requestId }
    const thread = await original.create(draft)
    const reply = { threadId: thread.id, body: "Second", requestId }
    const saved = await original.reply(reply)
    const restored = createMemoryTransport({ user, threads: original.threads })
    let changes = 0
    restored.subscribe(() => changes++)
    const retry = kind === "create"
      ? await restored.create({ ...draft, body: "Retry" })
      : await restored.reply({ ...reply, body: "Retry" })
    expect(retry).toEqual(saved)
    expect(restored.threads).toEqual([saved])
    expect(changes).toBe(0)
  }), propertyRuns())
})
