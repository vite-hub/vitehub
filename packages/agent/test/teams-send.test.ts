import { createHash } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"

interface TeamsThread { conversationId: string, serviceUrl: string }

const store = vi.hoisted(() => new Map<string, unknown>())

const kvModule = vi.hoisted(() => ({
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
}))

vi.mock("@vite-hub/channels/server/internal", async importOriginal => ({ ...await importOriginal<typeof import("@vite-hub/channels/server/internal")>(), importOptionalKV: async () => kvModule }))

function encode(thread: TeamsThread): string {
  return `teams:${Buffer.from(thread.conversationId).toString("base64url")}:${Buffer.from(thread.serviceUrl).toString("base64url")}`
}

function decode(threadId: string): TeamsThread {
  const [, conversationId = "", serviceUrl = ""] = threadId.split(":")
  return { conversationId: Buffer.from(conversationId, "base64url").toString(), serviceUrl: Buffer.from(serviceUrl, "base64url").toString() }
}

function createAdapter() {
  let next = 100
  return {
    decodeThreadId: vi.fn(decode),
    encodeThreadId: vi.fn(encode),
    openDM: vi.fn(async (userId: string) => encode({ conversationId: `a:${userId}`, serviceUrl: "https://smba.example" })),
    postChannelMessage: vi.fn(async (channelId: string) => ({ id: String(next++), raw: {}, threadId: channelId })),
    postMessage: vi.fn(async (threadId: string) => ({ id: String(next++), raw: {}, threadId })),
    editMessage: vi.fn(async (threadId: string, messageId: string) => ({ id: messageId, raw: {}, threadId })),
    deleteMessage: vi.fn(async (_threadId: string, _messageId: string) => {}),
    addReaction: vi.fn(async (_threadId: string, _messageId: string, _emoji: string) => {}),
  }
}

const channel = encode({ conversationId: "19:general@thread.tacv2", serviceUrl: "https://smba.example" })

beforeEach(() => {
  store.clear()
})

async function setup() {
  const adapter = createAdapter()
  const { teams } = await import("../src/channels.ts")
  return { adapter, connector: teams({ adapter: adapter as never }) }
}

const rootThread = encode({ conversationId: "19:general@thread.tacv2;messageid=100", serviceUrl: "https://smba.example" })

describe("teams() send", () => {
  it("posts to a thread and opens direct messages for user recipients", async () => {
    const { adapter, connector } = await setup()
    await expect(connector.send("Hello", { recipient: channel })).resolves.toEqual({ id: "100", recipient: channel })
    await expect(connector.send("Hi", { recipient: "user:29:abc" })).resolves.toEqual({ id: "101", recipient: "user:29:abc" })
    expect(adapter.openDM).toHaveBeenCalledWith("29:abc")
    expect(adapter.postMessage).toHaveBeenLastCalledWith(encode({ conversationId: "a:29:abc", serviceUrl: "https://smba.example" }), { markdown: "Hi" })
  })

  it("edits a message using the typed receipt from a Channel send", async () => {
    const { createChannel } = await import("@vite-hub/channels")
    const { adapter, connector } = await setup()
    const teams = createChannel("teams", { adapter: connector })
    const [sendError, sent] = await teams.send("Build running", { recipient: channel })
    if (sendError) throw sendError
    if (!sent.id) throw new Error("Teams returned no message ID")
    const [updateError] = await teams.message(sent.id, { recipient: sent.recipient }).update("Build finished")
    expect(updateError).toBeUndefined()
    expect(adapter.editMessage).toHaveBeenCalledWith(channel, "100", { markdown: "Build finished" })
  })

  it("passes a raw Adaptive Card to the adapter as is", async () => {
    const { adapter, connector } = await setup()
    const message = { adaptiveCard: { type: "AdaptiveCard", version: "1.5", body: [{ type: "Badge", text: "Draft" }] }, fallbackText: "Draft" }
    await connector.send(message, { recipient: channel })
    expect(adapter.postMessage).toHaveBeenLastCalledWith(channel, message)
  })

  it("passes a card to the adapter as is for posts, edits, and thread roots", async () => {
    const { adapter, connector } = await setup()
    const card = { card: { type: "card" as const, title: "Build 7", children: [] }, fallbackText: "Build 7 failed" }
    const done = { card: { type: "card" as const, title: "Build 7", children: [] }, fallbackText: "Build 7 passed" }

    await connector.send(card, { recipient: "user:29:abc" })
    const first = await connector.send(card, { recipient: channel, thread: { key: "build:7", root: card }, idempotencyKey: "status" })
    await expect(connector.update(String(first.id), done, { recipient: first.recipient })).resolves.toEqual({ id: "102" })

    const buildThread = encode({ conversationId: "19:general@thread.tacv2;messageid=101", serviceUrl: "https://smba.example" })
    expect(adapter.postMessage.mock.calls).toEqual([
      [encode({ conversationId: "a:29:abc", serviceUrl: "https://smba.example" }), card],
      [buildThread, card],
    ])
    expect(adapter.postChannelMessage).toHaveBeenCalledWith(channel, card)
    expect(adapter.editMessage.mock.calls).toEqual([[buildThread, "102", done]])
  })

  it("returns the stored receipt for a repeated idempotency key", async () => {
    const { adapter, connector } = await setup()
    const results = await Promise.all([
      connector.send("Once", { recipient: channel, idempotencyKey: "event-1" }),
      connector.send("Once", { recipient: channel, idempotencyKey: "event-1" }),
    ])
    expect(results).toEqual([{ id: "100", recipient: channel }, { id: "100", recipient: channel }])
    expect(adapter.postMessage).toHaveBeenCalledOnce()
  })

  it("stores a message posted without an ID, so a repeated key posts nothing", async () => {
    const { adapter, connector } = await setup()
    adapter.postMessage.mockImplementation(async (threadId: string) => ({ id: "", raw: {}, threadId }))
    const thread = { key: "ticket:2", root: "Ticket 2" }
    await expect(connector.send("Two images", { recipient: channel, thread, idempotencyKey: "m1" })).resolves.toEqual({ recipient: rootThread })
    await expect(connector.send("Two images", { recipient: channel, thread, idempotencyKey: "m1" })).resolves.toEqual({ recipient: rootThread })
    await expect(connector.send("Hi", { recipient: "user:29:abc", idempotencyKey: "dm" })).resolves.toEqual({ recipient: "user:29:abc" })
    await expect(connector.send("Hi", { recipient: "user:29:abc", idempotencyKey: "dm" })).resolves.toEqual({ recipient: "user:29:abc" })
    expect(adapter.postMessage).toHaveBeenCalledTimes(2)
  })

  it("does not repost a legacy empty-ID receipt after upgrade", async () => {
    const { adapter, connector } = await setup()
    const options = { recipient: channel, idempotencyKey: "legacy" }
    const hash = createHash("sha256").update(`${channel}\0${options.idempotencyKey}`).digest("hex")
    store.set(`teams:messages:${hash}`, { id: "" })

    await expect(connector.send("Already posted", options)).resolves.toEqual({ recipient: channel })
    expect(adapter.postMessage).not.toHaveBeenCalled()
  })

  it("creates one root per thread key and replies under it", async () => {
    const { adapter, connector } = await setup()
    const thread = { key: "ticket:1", root: "**Ticket 1**" }
    const [first, second] = await Promise.all([
      connector.send("First", { recipient: channel, thread, idempotencyKey: "m1" }),
      connector.send("Second", { recipient: channel, thread, idempotencyKey: "m2" }),
    ])
    await expect(connector.send("First", { recipient: channel, thread, idempotencyKey: "m1" })).resolves.toEqual(first)
    expect(adapter.postChannelMessage).toHaveBeenCalledOnce()
    expect(adapter.postChannelMessage).toHaveBeenCalledWith(channel, { markdown: "**Ticket 1**" })
    expect(adapter.postMessage.mock.calls).toEqual([[rootThread, { markdown: "First" }], [rootThread, { markdown: "Second" }]])
    expect([first, second]).toEqual([{ id: "101", recipient: rootThread }, { id: "102", recipient: rootThread }])
  })

  it("uses the first text as the root when the thread has no root text", async () => {
    const { adapter, connector } = await setup()
    await expect(connector.send("Opening", { recipient: channel, thread: { key: "topic" } })).resolves.toEqual({ id: "100", recipient: rootThread })
    await expect(connector.send("Follow-up", { recipient: channel, thread: { key: "topic" } })).resolves.toEqual({ id: "101", recipient: rootThread })
    expect(adapter.postChannelMessage).toHaveBeenCalledOnce()
    expect(adapter.postMessage).toHaveBeenCalledOnce()
  })

  it("edits, deletes, and reacts to a message through the recipient of its receipt", async () => {
    const { adapter, connector } = await setup()
    const root = await connector.send("Status: running", { recipient: channel, thread: { key: "job" } })
    const reply = await connector.send("Draft", { recipient: channel, thread: { key: "job" } })
    const dm = await connector.send("one", { recipient: { user: "29:abc" } })
    const dmThread = encode({ conversationId: "a:29:abc", serviceUrl: "https://smba.example" })

    await connector.update(String(root.id), "Status: done", { recipient: root.recipient })
    await connector.update(String(reply.id), "Draft + reply", { recipient: reply.recipient })
    await connector.update(String(dm.id), "two", { recipient: dm.recipient })
    await connector.delete(String(reply.id), { recipient: reply.recipient })
    await connector.react(String(dm.id), "thumbs_up", { recipient: { user: "29:abc" } })

    expect(adapter.editMessage.mock.calls).toEqual([
      [rootThread, "100", { markdown: "Status: done" }],
      [rootThread, "101", { markdown: "Draft + reply" }],
      [dmThread, "102", { markdown: "two" }],
    ])
    expect(adapter.deleteMessage.mock.calls).toEqual([[rootThread, "101"]])
    expect(adapter.addReaction.mock.calls).toEqual([[dmThread, "102", "thumbs_up"]])
  })

  it("treats a missing Teams message as deleted and rethrows other delete failures", async () => {
    const { adapter, connector } = await setup()
    adapter.deleteMessage.mockRejectedValueOnce(new Error("Teams is unavailable"))
    await expect(connector.delete("100", { recipient: channel })).rejects.toThrow("Teams is unavailable")
    adapter.deleteMessage.mockRejectedValueOnce(Object.assign(new Error("Resource not found"), { originalError: { innerHttpError: { statusCode: 404 } } }))
    await expect(connector.delete("100", { recipient: channel })).resolves.toBeUndefined()
    expect(adapter.deleteMessage).toHaveBeenCalledTimes(2)
  })

  it("rejects a thread for a recipient that is not a channel", async () => {
    const { connector } = await setup()
    const reply = encode({ conversationId: "19:general@thread.tacv2;messageid=5", serviceUrl: "https://smba.example" })
    await expect(connector.send("x", { recipient: reply, thread: { key: "k" } })).rejects.toThrow("channel recipient without a message ID")
    await expect(connector.send("x", { recipient: "user:1", thread: { key: "k" } })).rejects.toThrow("channel recipient without a message ID")
    await expect(connector.send("x", { recipient: "" } as never)).rejects.toThrow("requires a recipient")
  })

  it("builds the adapter from Server Env when options are omitted", async () => {
    vi.resetModules()
    const createTeamsAdapter = vi.fn(() => createAdapter())
    vi.doMock("@chat-adapter/teams", () => ({ createTeamsAdapter }))
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv: () => ({ teams: { appId: "app-id", appPassword: "secret", appTenantId: "tenant" } }) }))
    try {
      const { teams } = await import("../src/channels.ts")
      const teamsConnector = teams({ adapter: { userName: "Bot" } })
      await teamsConnector.send("a", { recipient: channel })
      await teamsConnector.send("b", { recipient: channel })
      expect(createTeamsAdapter).toHaveBeenCalledOnce()
      expect(createTeamsAdapter).toHaveBeenCalledWith({ appId: "app-id", appPassword: "secret", appTenantId: "tenant", userName: "Bot" })
    }
    finally {
      vi.doUnmock("@chat-adapter/teams")
      vi.doUnmock("#vitehub/env/server")
      vi.resetModules()
    }
  })
})
