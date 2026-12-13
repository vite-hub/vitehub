import fc from "fast-check"
import { expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createCommentsClient } from "../src/client.ts"
import { createMemoryTransport } from "../src/testing.ts"

it("keeps cached and pushed threads strictly before the query cursor (#6952)", async () => {
  const user = { id: "ana" }
  const subject = { kind: "page", id: "/pricing" }
  const sample = await createMemoryTransport({ user }).create({ subject, anchor: { kind: "page" }, body: "Question" })
  const timestamps = fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 2, maxLength: 8 })
  await fc.assert(fc.asyncProperty(timestamps, fc.nat(), async (times, index) => {
    const seeded = times.map((updatedAt, i) => ({ ...sample, id: `thread-${i}`, n: i + 1, updatedAt }))
    const store = createMemoryTransport({ user, threads: seeded, now: () => 5 })
    const client = createCommentsClient({ transport: store, user })
    const threads = await client.refresh()
    const { id, updatedAt } = threads[index % threads.length]!
    client.query = { before: { id, updatedAt } }
    const older = threads.filter(thread => thread.updatedAt < updatedAt || (thread.updatedAt === updatedAt && thread.id < id))
    expect(client.threads).toEqual(older)
    const page = await store.list(client.query)
    expect(page.sort((a, b) => a.n - b.n)).toEqual(older)
    expect(await client.refresh()).toEqual(older)

    const stop = client.start()
    try {
      await store.reply({ threadId: older[0]?.id ?? id, body: "Recent activity" })
      expect(client.threads).toEqual(older.slice(1))
    } finally {
      stop()
    }
  }), propertyRuns())
})
