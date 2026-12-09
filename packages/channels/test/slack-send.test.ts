import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { installChannelKV } from "../src/runtime/optional-kv.ts"

const store = new Map<string, unknown>()

const kvModule = {
  kv: {
    get: async (key: string) => [null, store.get(key) ?? null],
    set: async (key: string, value: unknown) => {
      store.set(key, value)
      return [null, undefined]
    },
    delete: async (key: string) => {
      store.delete(key)
      return [null, undefined]
    },
  },
}

function createAdapter() {
  let next = 100
  const ts = () => `1700000000.${next++}`
  return {
    decodeThreadId: vi.fn((threadId: string) => {
      const [, channel = "", threadTs = ""] = threadId.split(":")
      return { channel, threadTs }
    }),
    encodeThreadId: vi.fn(({ channel, threadTs }: { channel: string, threadTs: string }) => `slack:${channel}:${threadTs}`),
    openDM: vi.fn(async (userId: string) => `slack:D${userId}:`),
    postChannelMessage: vi.fn(async (channelId: string) => {
      const id = ts()
      return { id, raw: { ts: id }, threadId: `slack:${channelId.split(":")[1]}:${id}` }
    }),
    postMessage: vi.fn(async (threadId: string) => ({ id: ts(), raw: {}, threadId })),
    editMessage: vi.fn(async (threadId: string, messageId: string) => ({ id: messageId, raw: {}, threadId })),
    deleteMessage: vi.fn(async (_threadId: string, _messageId: string) => {}),
  }
}

const channel = "slack:C123"

beforeEach(() => {
  store.clear()
  installChannelKV(kvModule as never)
})

afterEach(() => {
  installChannelKV(undefined)
})

async function setup() {
  const adapter = createAdapter()
  const { slack } = await import("../src/adapters.ts")
  return { adapter, connector: slack({ adapter: adapter as never }) }
}

describe("slack() send", () => {
  it.each([undefined, { key: "paced", root: "Topic" }])("spaces new posts but not receipt replays or message edits (thread: %j)", async (thread) => {
    const adapter = createAdapter()
    const { slack } = await import("../src/adapters.ts")
    const { createChannel } = await import("../src/index.ts")
    const client = createChannel(thread ? "paced-thread" : "paced-recipient", { adapter: slack({ adapter: adapter as never }) })
    const options = { recipient: channel, thread, idempotencyKey: "one", interval: "1s" } as const
    vi.useFakeTimers()
    try {
      const [, first] = await client.send("First", options)
      expect(first?.id).toBeDefined()
      const message = client.message(String(first?.id), { recipient: String(first?.recipient) })
      const [, edited] = await message.update("Edited")
      expect(edited?.id).toBe(first?.id)
      expect(adapter.editMessage).toHaveBeenCalledOnce()
      const [paced] = await client.send("Second", { ...options, idempotencyKey: "two" })
      expect(paced?.code).toBe("CHANNEL_SEND_PACED")
      expect(adapter.postMessage).toHaveBeenCalledOnce()

      vi.advanceTimersByTime(1001)
      expect((await client.send("Replay", options))[1]?.id).toBe(first?.id)
      expect((await client.send("Second", { ...options, idempotencyKey: "two" }))[0]).toBeUndefined()
      expect((await message.delete())[0]).toBeUndefined()
      expect(adapter.postMessage).toHaveBeenCalledTimes(2)
      expect(adapter.deleteMessage).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("posts to a channel and opens direct messages for user recipients", async () => {
    const { adapter, connector } = await setup()
    await expect(connector.send("Hello", { recipient: channel })).resolves.toEqual({ id: "1700000000.100", recipient: channel })
    await connector.send("Hi", { recipient: "user:U1" })
    expect(adapter.openDM).toHaveBeenCalledWith("U1")
    expect(adapter.postMessage.mock.calls).toEqual([[channel, { markdown: "Hello" }], ["slack:DU1:", { markdown: "Hi" }]])
  })

  it("opens a direct message for a { user } recipient", async () => {
    const { adapter, connector } = await setup()
    await connector.send("Your report is ready.", { recipient: { user: "U2" } })
    expect(adapter.openDM).toHaveBeenCalledWith("U2")
    expect(adapter.postMessage.mock.calls).toEqual([["slack:DU2:", { markdown: "Your report is ready." }]])
  })

  it("returns the stored receipt for a repeated idempotency key", async () => {
    const { adapter, connector } = await setup()
    const results = await Promise.all([
      connector.send("Once", { recipient: channel, idempotencyKey: "event-1" }),
      connector.send("Once", { recipient: channel, idempotencyKey: "event-1" }),
    ])
    expect(results[0]).toEqual(results[1])
    expect(adapter.postMessage).toHaveBeenCalledOnce()
    expect([...store.keys()]).toEqual([expect.stringMatching(/^slack:messages:/)])
  })

  it("replies under one root per thread key and edits and deletes through the root ts", async () => {
    const { adapter, connector } = await setup()
    const thread = { key: "ticket:1", root: "*Ticket 1*" }
    const first = await connector.send("First", { recipient: channel, thread, idempotencyKey: "m1" })
    await connector.update(String(first.id), "First, edited", { recipient: first.recipient })
    await connector.send("Second", { recipient: channel, thread })
    await connector.delete(String(first.id), { recipient: first.recipient })
    const rootThread = "slack:C123:1700000000.100"
    expect(first.recipient).toBe(rootThread)
    expect(adapter.postChannelMessage).toHaveBeenCalledOnce()
    expect(adapter.postMessage.mock.calls).toEqual([[rootThread, { markdown: "First" }], [rootThread, { markdown: "Second" }]])
    expect(adapter.editMessage.mock.calls).toEqual([[rootThread, first.id, { markdown: "First, edited" }]])
    expect(adapter.deleteMessage.mock.calls).toEqual([[rootThread, first.id]])
  })

  it("treats a Slack message_not_found as deleted", async () => {
    const { adapter, connector } = await setup()
    const working = await connector.send("Working", { recipient: channel })
    adapter.deleteMessage.mockRejectedValueOnce(Object.assign(new Error("An API error occurred: message_not_found"), { code: "slack_webapi_platform_error", data: { error: "message_not_found" } }))
    await expect(connector.delete(String(working.id), { recipient: working.recipient })).resolves.toBeUndefined()
    adapter.deleteMessage.mockRejectedValueOnce(new Error("Slack is unavailable"))
    await expect(connector.delete(String(working.id), { recipient: working.recipient })).rejects.toThrow("Slack is unavailable")
  })

  it("rejects a thread recipient and a send without an adapter", async () => {
    const { connector } = await setup()
    await expect(connector.send("x", { recipient: "slack:C123:1700000000.1", thread: { key: "k" } })).rejects.toThrow("channel recipient without a message ID")
    const { slack } = await import("../src/adapters.ts")
    await expect(slack().send("x", { recipient: "slack:C123:" })).rejects.toThrow("requires an adapter")
  })

  it("reports unsupported outbound operations on a receive-only Channel", async () => {
    const { slack } = await import("../src/adapters.ts")
    const { createChannel } = await import("../src/index.ts")
    const channel = createChannel("receive-only", { adapter: slack() })
    expect(channel.capabilities).toEqual({ send: false, thread: false, pull: false, firehose: false, update: false, delete: false, react: false })
    const options = { recipient: "slack:C123:" }
    const handle = channel.message("one", options)
    const outcomes = await Promise.all([channel.send("Hi", options), handle.update("Hello"), handle.delete(), handle.react("thumbs_up")])
    for (const [error] of outcomes) {
      expect(error).toMatchObject({ code: "CHANNEL_OPERATION_UNSUPPORTED", data: { driver: "slack", reason: expect.stringContaining("slack({ adapter })") } })
    }
    const [receiveError] = await channel.receive({ name: "mention", id: "one", data: { author: { id: "U123", isBot: false, name: "Visitor" }, direct: false, id: "one", text: "Hi", thread: options.recipient } })
    expect(receiveError).toBeUndefined()
    const { connector } = await setup()
    expect(createChannel("outbound", { adapter: connector }).capabilities.send).toBe(true)
  })
})
