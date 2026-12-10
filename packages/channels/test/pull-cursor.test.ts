import { describe, expect, it, vi } from "vitest"

import { createChannel, defineChannel } from "../src/index.ts"

import type { ChannelPullOptions, ChannelStore } from "../src/index.ts"

function counter() {
  const pulls: Array<string | undefined> = []
  const adapter = {
    kind: "counter",
    pull: ({ cursor }: ChannelPullOptions) => {
      pulls.push(cursor)
      return { events: [{ name: "tick", id: `tick-${pulls.length}`, data: {} }], cursor: String(pulls.length) }
    },
  }
  return { adapter, pulls }
}

function cursorStore(values = new Map<string, unknown>()): ChannelStore & { values: Map<string, unknown> } {
  return {
    values,
    withIdempotency: async (_key, fn) => [undefined, await fn()],
    cursors: { get: async key => values.get(key), set: async (key, value) => void values.set(key, value) },
  }
}

describe("pull() cursor", () => {
  it("keeps the cursor between pulls without an option", async () => {
    const { adapter, pulls } = counter()
    const channel = createChannel("ticks", defineChannel({ adapter, on: { tick: () => {} } }))

    await channel.pull()
    await channel.pull()
    await channel.pull()

    expect(pulls).toEqual([undefined, "1", "2"])
  })

  it("keeps the cursor in the store, so a new process continues where the last one stopped", async () => {
    const store = cursorStore()
    const first = counter()
    await createChannel("ticks", defineChannel({ adapter: first.adapter, on: { tick: () => {} } }), { store }).pull()
    expect([...store.values.values()]).toEqual(["1"])

    const second = counter()
    await createChannel("ticks", defineChannel({ adapter: second.adapter, on: { tick: () => {} } }), { store }).pull()
    expect(second.pulls).toEqual(["1"])
  })

  it("lets an explicit cursor win and does not keep it", async () => {
    const store = cursorStore()
    const { adapter, pulls } = counter()
    const channel = createChannel("ticks", defineChannel({ adapter, on: { tick: () => {} } }), { store })

    await channel.pull({ cursor: "manual" })
    expect(store.values.size).toBe(0)
    await channel.pull()
    expect(pulls).toEqual(["manual", undefined])
  })

  it("does not move the cursor when a handler fails", async () => {
    const store = cursorStore()
    const { adapter, pulls } = counter()
    const channel = createChannel("ticks", defineChannel({ adapter, on: { tick: () => { throw new Error("boom") } } }), { store })

    const [error] = await channel.pull()
    expect(error).toMatchObject({ code: "CHANNEL_RECEIVE_FAILED" })
    expect(store.values.size).toBe(0)
    await channel.pull()
    expect(pulls).toEqual([undefined, undefined])
  })

  it("returns CHANNEL_STORE_FAILED when the cursor store fails", async () => {
    const cause = new Error("down")
    const store: ChannelStore = { withIdempotency: async (_key, fn) => [undefined, await fn()], cursors: { get: vi.fn().mockRejectedValue(cause), set: vi.fn() } }
    const { adapter, pulls } = counter()
    const [error] = await createChannel("ticks", defineChannel({ adapter }), { store }).pull()
    expect(error).toMatchObject({ code: "CHANNEL_STORE_FAILED" })
    expect(pulls).toEqual([])
  })
})
