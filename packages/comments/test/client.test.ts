// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest"

import { createCommentsClient, replyMessageId, type CommentThread, type CommentUser } from "../src/client.ts"
import { createMemoryTransport } from "../src/testing.ts"

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const ana: CommentUser = { id: "ana", name: "Ana Ruiz" }
const ben: CommentUser = { id: "ben", name: "Ben Soto" }
const subject = { kind: "page", id: "/pricing" }
const anchor = { kind: "element", selector: "#cta", x: 500, y: 500 } as const

function setup() {
  const store = createMemoryTransport({ user: ana, users: [ana, ben] })
  const client = createCommentsClient({ transport: store, user: ana, query: { page: "/pricing" } })
  return { client, store }
}

afterEach(() => vi.restoreAllMocks())

describe("createCommentsClient", () => {
  it("drops the Agent of an earlier resolution in the memory transport", async () => {
    const seeded = await createMemoryTransport({ user: ana }).create({ subject, anchor, body: "First" })
    const thread = { ...seeded, status: "resolved" as const, resolvedBy: ana, resolvedActor: { id: "claude", name: "Claude" }, resolvedAt: 1 }
    const store = createMemoryTransport({ user: ben, threads: [thread] })
    const byBen = await store.resolve({ threadId: thread.id })
    expect(byBen.resolvedBy).toEqual(ben)
    expect(byBen).not.toHaveProperty("resolvedActor")
    expect(await createMemoryTransport({ user: ben, threads: [thread] }).reopen({ threadId: thread.id })).not.toHaveProperty("resolvedActor")
  })

  it("preserves independent metadata copies in the memory transport", async () => {
    const { store } = setup()
    const metadata = { version: 3, emptyBody: true, category: "feedback" }
    const created = await store.create({ subject, anchor, body: "First", metadata })
    expect(created.metadata).toEqual(metadata)
    metadata.version = 4
    created.metadata!.category = "changed"
    const stored = await store.get({ threadId: created.id })
    expect(stored!.metadata).toEqual({ version: 3, emptyBody: true, category: "feedback" })
    expect((await store.list({}))[0]!.metadata).toEqual(stored!.metadata)
  })

  it.each(["mine", "mentions"] as const)("keeps transport-owned %s membership authoritative", async filter => {
    const store = createMemoryTransport({ user: ana });
    const included = await store.create({ subject, anchor, body: "Included", mentions: [ana.id] });
    const excluded = await store.as(ben).create({ subject, anchor, body: "Excluded" });
    const client = createCommentsClient({ transport: store });
    await client.refresh();
    expect(client.threads).toHaveLength(2);
    client.query = { [filter]: true };
    expect(client.threads).toEqual([]);
    await client.refresh();
    expect(client.threads.map(item => item.id)).toEqual([included.id]);
    await client.reply({ threadId: excluded.id, body: "Still excluded" });
    expect(client.threads.map(item => item.id)).not.toContain(excluded.id);
    await client.refresh();
    expect(client.threads.map(item => item.id)).toEqual([included.id]);
  });

  it("keeps linked authors from the mine list when the client has a primary user", async () => {
    const store = createMemoryTransport({ user: ana })
    const linkedAuthor = store.as({ id: "ana-linked" })
    const linked = await linkedAuthor.create({ subject, anchor, body: "Linked" })
    const unrelated = await store.as(ben).create({ subject, anchor, body: "Unrelated" })
    const transport = { ...store, list: (query: Parameters<typeof store.list>[0]) => query.mine ? linkedAuthor.list(query) : store.list(query) }
    const client = createCommentsClient({ transport, user: ana, query: { mine: true } })

    expect(await client.refresh()).toEqual([linked])
    await client.reply({ threadId: unrelated.id, body: "Still unrelated" })
    expect(client.threads).toEqual([linked])
  })

  it("copies message arrays on create and reply", async () => {
    const store = createMemoryTransport({ user: ana });
    const mentions = [ben.id];
    const attachments = ["attachment"];
    const first = await store.create({ subject, anchor, body: "First", mentions, attachments });
    await store.reply({ threadId: first.id, body: "Reply", mentions, attachments });
    mentions.push("unexpected");
    attachments.length = 0;
    for (const message of store.threads[0]!.messages) {
      expect(message.mentions).toEqual([ben.id]);
      expect(message.attachments).toEqual(["attachment"]);
    }
  });

  it("without an outbox, sends picked files with the deferred ones once they arrive", async () => {
    const { client, store } = setup()
    const create = vi.spyOn(store, "create")
    const later = deferred<Blob[]>()
    const sending = client.create({ subject, anchor, body: "Both", files: [new Blob(["picked"])], deferredFiles: later.promise })
    await Promise.resolve()
    expect(create).not.toHaveBeenCalled()
    later.resolve([new Blob(["later"])])
    await sending
    expect(await Promise.all(create.mock.calls[0]![0].files!.map(file => file.text()))).toEqual(["picked", "later"])
  })

  it("without an outbox, a reply waiting its turn reports a failed deferred file only through its own promise", async () => {
    const { client } = setup()
    const thread = await client.create({ subject, anchor, body: "First" })
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)
    try {
      const first = deferred<Blob[]>()
      const earlier = client.reply({ threadId: thread.id, body: "Earlier", deferredFiles: first.promise })
      const later = client.reply({ threadId: thread.id, body: "Later", deferredFiles: Promise.reject(new Error("no picture")) })
      await new Promise(resolve => setTimeout(resolve, 0))
      first.resolve([])
      await earlier
      await expect(later).rejects.toThrow("no picture")
      expect(unhandled).not.toHaveBeenCalled()
    }
    finally {
      process.off("unhandledRejection", unhandled)
    }
  })

  it("numbers threads, keeps them in the cache, and tells listeners", async () => {
    const { client } = setup()
    const changes = vi.fn()
    client.onChange(changes)

    const first = await client.create({ subject, anchor, body: "  Too small  " })
    const second = await client.create({ subject, anchor, body: "Wrong color" })

    expect([first.n, second.n]).toEqual([1, 2])
    expect(first.messages[0]).toMatchObject({ body: "Too small", author: ana })
    expect(client.threads.map(thread => thread.n)).toEqual([1, 2])
    expect(changes).toHaveBeenCalledTimes(2)
  })

  it("replies, edits, resolves, reopens, and deletes", async () => {
    const { client } = setup()
    const thread = await client.create({ subject, anchor, body: "First" })

    const replied = await client.reply({ threadId: thread.id, body: "Second", mentions: ["ben"] })
    expect(replied.messages.map(message => message.body)).toEqual(["First", "Second"])

    const edited = await client.edit({ threadId: thread.id, messageId: replied.messages[1]!.id, body: "Second, edited" })
    expect(edited.messages[1]).toMatchObject({ body: "Second, edited", editedAt: expect.any(Number) })

    expect(await client.resolve({ threadId: thread.id })).toMatchObject({ status: "resolved", resolvedBy: ana })
    expect(await client.reopen({ threadId: thread.id })).toMatchObject({ status: "open" })
    expect((await client.reopen({ threadId: thread.id })).resolvedBy).toBeUndefined()

    const afterReply = await client.delete({ threadId: thread.id, messageId: replied.messages[1]!.id })
    expect(afterReply?.messages).toHaveLength(1)
    expect(await client.delete({ threadId: thread.id })).toBeNull()
    expect(client.threads).toEqual([])
  })

  it("only lets authors edit and delete their own messages", async () => {
    const { client, store } = setup()
    const thread = await client.create({ subject, anchor, body: "Mine" })
    const other = createCommentsClient({ transport: store.as(ben), user: ben })

    await expect(other.edit({ threadId: thread.id, messageId: thread.messages[0]!.id, body: "Hacked" })).rejects.toMatchObject({
      code: "COMMENTS_R0004",
    })
    await expect(other.delete({ threadId: thread.id })).rejects.toMatchObject({ code: "COMMENTS_R0004" })
    expect(await other.resolve({ threadId: thread.id })).toMatchObject({ status: "resolved", resolvedBy: ben })
  })

  it.each([false, true])("preserves other authors' replies when deleting a thread (first message: %s)", async (firstMessage) => {
    const { client, store } = setup()
    const thread = await client.create({ subject, anchor, body: "Mine" })
    const replied = await store.as(ben).reply({ threadId: thread.id, body: "Ben's reply" })
    await expect(client.delete({ threadId: thread.id, ...(firstMessage ? { messageId: thread.messages[0]!.id } : {}) })).rejects.toMatchObject({ code: "COMMENTS_R0004" })
    expect((await store.get({ threadId: thread.id }))?.messages).toHaveLength(2)
    await store.as(ben).delete({ threadId: thread.id, messageId: replied.messages[1]!.id })
    expect(await client.delete({ threadId: thread.id })).toBeNull()
  })

  it("rejects an empty comment and an unknown thread with a coded error", async () => {
    const { client } = setup()
    await expect(client.create({ subject, anchor, body: "   " })).rejects.toMatchObject({ code: "COMMENTS_R0005" })
    const shot = await client.create({ subject, anchor, body: "", attachments: ["shots/a.png"] })
    expect(shot.messages[0]).toMatchObject({ attachments: ["shots/a.png"], body: "" })
    await expect(client.reply({ threadId: "nope", body: "Hi" })).rejects.toMatchObject({ code: "COMMENTS_R0002" })
  })

  it("lists by page, status, mine, and mentions, and gets by number", async () => {
    const { client, store } = setup()
    const a = await client.create({ subject, anchor, body: "A" })
    await client.create({ subject: { kind: "page", id: "/about" }, anchor, body: "B" })
    const benClient = createCommentsClient({ transport: store.as(ben), user: ben })
    await benClient.create({ subject, anchor, body: "C @ana", mentions: ["ana"] })
    await client.resolve({ threadId: a.id })

    const list = (query: Parameters<typeof store.list>[0]) => store.list(query).then(threads => threads.map(thread => thread.n))
    expect(await list({ page: "/pricing" })).toEqual([1, 3])
    expect(await list({ subject })).toEqual([1, 3])
    expect(await list({ status: "resolved" })).toEqual([1])
    expect(await list({ mine: true })).toEqual([1, 2])
    expect(await list({ mentions: true })).toEqual([3])
    expect(await client.get({ n: 3, scope: "site" })).toMatchObject({ id: expect.any(String), n: 3 })
    expect(await client.get({ n: 9, scope: "site" })).toBeNull()
  })

  it("finds users for mentions", async () => {
    const { client } = setup()
    expect(await client.users({ query: "be" })).toEqual([ben])
  })

  it("refreshes with its query and ignores a stale answer", async () => {
    const { client, store } = setup()
    await client.create({ subject, anchor, body: "Here" })
    await store.create({ subject: { kind: "page", id: "/about" }, anchor, body: "There" })

    expect((await client.refresh()).map(thread => thread.subject.id)).toEqual(["/pricing"])
    expect(client.status).toBe("ready")

    client.query = {}
    expect((await client.refresh()).map(thread => thread.subject.id)).toEqual(["/pricing", "/about"])
  })

  it("reports a failed refresh in status and error", async () => {
    const failing = createMemoryTransport({ user: ana })
    const failure = new Error("offline")
    failing.list = () => Promise.reject(failure)
    const client = createCommentsClient({ transport: failing })

    await expect(client.refresh()).rejects.toBe(failure)
    expect(client.status).toBe("error")
    expect(client.error).toBe(failure)
  })

  it("starts with a refresh and applies pushed events until stopped", async () => {
    const { client, store } = setup()
    const stop = client.start()
    await vi.waitFor(() => expect(client.status).toBe("ready"))

    const theirs = await createCommentsClient({ transport: store.as(ben), user: ben }).create({ subject, anchor, body: "Live" })
    expect(client.threads.map(thread => thread.id)).toEqual([theirs.id])
    await store.as(ben).delete({ threadId: theirs.id })
    expect(client.threads).toEqual([])

    stop()
    await store.as(ben).create({ subject, anchor, body: "After stop" })
    expect(client.threads).toEqual([])
  })

  it("refreshes on window focus when the transport cannot push", async () => {
    const store = createMemoryTransport({ user: ana })
    const { subscribe: _subscribe, ...pull } = store
    const client = createCommentsClient({ transport: pull, query: {} })
    const stop = client.start()
    await vi.waitFor(() => expect(client.status).toBe("ready"))

    await store.create({ subject, anchor, body: "Elsewhere" })
    expect(client.threads).toHaveLength(0)
    window.dispatchEvent(new Event("focus"))
    await vi.waitFor(() => expect(client.threads).toHaveLength(1))
    stop()
  })

  describe("races", () => {
    function slowList() {
      const store = createMemoryTransport({ user: ana })
      const pending: Array<{ answer: () => void }> = []
      const transport = {
        ...store,
        list: (query: Parameters<typeof store.list>[0]) =>
          store.list(query).then(
            threads => new Promise<CommentThread[]>(resolve => pending.push({ answer: () => resolve(threads) })),
          ),
      }
      return { pending, store, transport }
    }

    it("keeps a thread that was created while the list was on its way", async () => {
      const { pending, transport } = slowList()
      const client = createCommentsClient({ transport })
      const loading = client.refresh()
      await vi.waitFor(() => expect(pending).toHaveLength(1))

      const created = await client.create({ subject, anchor, body: "Made during the list" })
      pending[0]!.answer()
      await loading

      expect(client.threads.map(thread => thread.id)).toEqual([created.id])
    })

    it("does not bring back a thread that was deleted while the list was on its way", async () => {
      const { pending, store, transport } = slowList()
      const old = await store.create({ subject, anchor, body: "Old" })
      const client = createCommentsClient({ transport })
      const loading = client.refresh()
      await vi.waitFor(() => expect(pending).toHaveLength(1))
      pending[0]!.answer()
      await loading
      expect(client.threads).toHaveLength(1)

      const again = client.refresh()
      await vi.waitFor(() => expect(pending).toHaveLength(2))
      await client.delete({ threadId: old.id })
      pending[1]!.answer()
      await again
      expect(client.threads).toEqual([])
    })

    it("keeps the local thread when the list holds an older copy", async () => {
      const { pending, store, transport } = slowList()
      const thread = await store.create({ subject, anchor, body: "First" })
      const client = createCommentsClient({ transport })
      const loading = client.refresh()
      await vi.waitFor(() => expect(pending).toHaveLength(1))

      await new Promise(resolve => setTimeout(resolve, 5))
      await client.reply({ threadId: thread.id, body: "Second" })
      pending[0]!.answer()
      await loading
      expect(client.threads[0]!.messages.map(message => message.body)).toEqual(["First", "Second"])
    })

    it("applies an event that arrives while start() is still listing, and ignores an older one", async () => {
      const { pending, store, transport } = slowList()
      const client = createCommentsClient({ transport })
      const stop = client.start()
      await vi.waitFor(() => expect(pending).toHaveLength(1))

      const theirs = await store.as(ben).create({ subject, anchor, body: "While listing" })
      expect(client.threads.map(thread => thread.id)).toEqual([theirs.id])

      pending[0]!.answer()
      await vi.waitFor(() => expect(client.status).toBe("ready"))
      expect(client.threads.map(thread => thread.id)).toEqual([theirs.id])

      const newer = await store.as(ben).reply({ threadId: theirs.id, body: "Newer" })
      expect(client.threads[0]!.messages).toHaveLength(2)
      const stale: CommentThread = { ...newer, messages: newer.messages.slice(0, 1), updatedAt: newer.updatedAt - 1000 }
      const listeners: Array<(event: { type: "thread", thread: CommentThread }) => void> = []
      const pushing = createCommentsClient({
        transport: { ...store, subscribe: listener => { listeners.push(listener); return () => undefined } },
      })
      pushing.start()
      await vi.waitFor(() => expect(pushing.status).toBe("ready"))
      listeners[0]!({ type: "thread", thread: newer })
      listeners[0]!({ type: "thread", thread: stale })
      expect(pushing.threads[0]!.messages).toHaveLength(2)
      stop()
    })

    it.each(["reply", "edit"] as const)("orders same-millisecond %s mutations when the first response is delayed", async action => {
      const store = createMemoryTransport({ user: ana, now: () => 1000 })
      const gate = deferred<void>()
      const firstApplied = deferred<void>()
      const delay = async (result: CommentThread, body: string) => {
        if (body === "Second") {
          firstApplied.resolve()
          await gate.promise
        }
        return { ...result, updatedAt: 1000 }
      }
      const client = createCommentsClient({ transport: {
        ...store,
        subscribe: undefined,
        reply: async input => delay(await store.reply(input), input.body),
        edit: async input => delay(await store.edit(input), input.body),
      } })
      const thread = await client.create({ subject, anchor, body: "First" })
      const mutate = (body: string) => action === "reply"
        ? client.reply({ threadId: thread.id, body })
        : client.edit({ threadId: thread.id, messageId: thread.messages[0]!.id, body })
      const first = mutate("Second")
      await firstApplied.promise
      const second = mutate("Third")
      await new Promise(resolve => setTimeout(resolve, 0))
      gate.resolve()
      await Promise.all([first, second])
      expect(client.threads[0]!.messages.map(message => message.body)).toEqual(action === "reply" ? ["First", "Second", "Third"] : ["Third"])
    })

    it("continues after a failed mutation without blocking other threads", async () => {
      const store = createMemoryTransport({ user: ana })
      const gate = deferred<void>()
      const reply = vi.fn(async (input: Parameters<typeof store.reply>[0]) => {
        if (input.body === "Fail") {
          await gate.promise
          throw new Error("Offline")
        }
        return store.reply(input)
      })
      const client = createCommentsClient({ transport: { ...store, reply, subscribe: undefined } })
      const first = await client.create({ subject, anchor, body: "First" })
      const other = await client.create({ subject, anchor, body: "Other" })
      const failing = client.reply({ threadId: first.id, body: "Fail" }).catch(error => error)
      const queued = client.reply({ threadId: first.id, body: "Retry" })
      await client.reply({ threadId: other.id, body: "Independent" })
      expect(reply.mock.calls.map(([input]) => input.body)).toEqual(["Fail", "Independent"])
      gate.resolve()
      expect(await failing).toEqual(new Error("Offline"))
      await queued
      expect(client.threads.find(thread => thread.id === first.id)?.messages.map(message => message.body)).toEqual(["First", "Retry"])
    })

    it("keeps a local reply when a pending list has the same timestamp", async () => {
      vi.spyOn(Date, "now").mockReturnValue(1000)
      const { pending, transport } = slowList()
      const client = createCommentsClient({ transport })
      const thread = await client.create({ subject, anchor, body: "First" })
      const loading = client.refresh()
      await vi.waitFor(() => expect(pending).toHaveLength(1))
      await client.reply({ threadId: thread.id, body: "Second" })
      pending[0]!.answer()
      await loading
      expect(client.threads[0]!.messages.map(message => message.body)).toEqual(["First", "Second"])
    })

    it("reconciles equal-timestamp events without rolling back a local reply", async () => {
      vi.spyOn(Date, "now").mockReturnValue(1000)
      const store = createMemoryTransport({ user: ana })
      const old = await store.create({ subject, anchor, body: "First" })
      const listeners: Array<(event: { type: "thread", thread: CommentThread }) => void> = []
      const client = createCommentsClient({ transport: {
        ...store,
        subscribe: listener => { listeners.push(listener); return () => undefined },
      } })
      const stop = client.start()
      await vi.waitFor(() => expect(client.status).toBe("ready"))
      await client.reply({ threadId: old.id, body: "Second" })
      listeners[0]!({ type: "thread", thread: old })
      expect(client.threads[0]!.messages).toHaveLength(2)
      await vi.waitFor(() => expect(client.status).toBe("ready"))
      expect(client.threads[0]!.messages).toHaveLength(2)
      const remote = await store.as(ben).reply({ threadId: old.id, body: "Third" })
      listeners[0]!({ type: "thread", thread: remote })
      await vi.waitFor(() => expect(client.threads[0]!.messages).toHaveLength(3))
      stop()
    })

    it("lists again once after the transport reconnects", async () => {
      const store = createMemoryTransport({ user: ana })
      const list = vi.spyOn(store, "list")
      const client = createCommentsClient({ transport: store })
      const stop = client.start()
      await vi.waitFor(() => expect(client.status).toBe("ready"))
      expect(list).toHaveBeenCalledTimes(1)

      await store.create({ subject, anchor, body: "Missed while offline" })
      store.reconnect()
      await vi.waitFor(() => expect(client.threads).toHaveLength(1))
      expect(list).toHaveBeenCalledTimes(2)
      stop()
    })
  })
})

describe("query reconciliation", () => {
  it("keeps pushed threads within the subject kind and revision query", async () => {
    const store = createMemoryTransport({ user: ana })
    const client = createCommentsClient({ transport: store, user: ana, query: { subjectKind: "page", revision: { lte: 2 } } })
    const stop = client.start()
    try {
      await vi.waitFor(() => expect(client.status).toBe("ready"))
      const included = await store.create({ subject, anchor, body: "Included", revision: 2 })
      const older = await store.create({ subject, anchor, body: "Older", revision: 0 })
      await store.create({ subject, anchor, body: "Too new", revision: 3 })
      await store.create({ subject, anchor, body: "No revision" })
      await store.create({ subject: { kind: "content", id: "about" }, anchor, body: "Other kind", revision: 1 })
      expect(client.threads.map(thread => thread.id)).toEqual([included.id, older.id])
      expect((await store.list(client.query)).map(thread => thread.id)).toEqual([included.id, older.id])
      await client.refresh()
      expect(client.threads.map(thread => thread.id)).toEqual([included.id, older.id])
      client.query = { subjectKind: "page", revision: { lte: 0 } }
      expect(client.threads.map(thread => thread.id)).toEqual([older.id])
      await store.reply({ threadId: included.id, body: "Still excluded" })
      expect(client.threads.map(thread => thread.id)).toEqual([older.id])
    } finally {
      stop()
    }
  })

  it.each(["mine", "mentions"] as const)("preserves listed %s membership when mutation reconciliation fails", async filter => {
    const store = createMemoryTransport({ user: ana })
    const thread = await store.create({ subject, anchor, body: "Here @Ana", mentions: [ana.id] })
    const client = createCommentsClient({ transport: store, query: { [filter]: true } })
    await client.refresh()
    expect(client.threads.map(item => item.id)).toEqual([thread.id])

    const failure = new Error("offline")
    for (const mutate of [client.resolve, client.reopen]) {
      const pending = deferred<CommentThread[]>()
      store.list = () => pending.promise.then(() => { throw failure })
      const updated = await mutate({ threadId: thread.id })
      const whilePending = [...client.threads]
      pending.resolve([])
      await vi.waitFor(() => expect(client.status).toBe("error"))
      expect(client.error).toBe(failure)
      expect(whilePending).toEqual([updated])
      expect(client.threads).toEqual([updated])
    }
  })

  it("removes listed mention membership after successful mutation reconciliation", async () => {
    const store = createMemoryTransport({ user: ana })
    const thread = await store.create({ subject, anchor, body: "Here @Ana", mentions: [ana.id] })
    const client = createCommentsClient({ transport: store, query: { mentions: true } })
    await client.refresh()
    const list = store.list
    const pending = deferred<CommentThread[]>()
    store.list = () => pending.promise

    const edited = await client.edit({ threadId: thread.id, messageId: thread.messages[0]!.id, body: "Here", mentions: [] })
    expect(client.threads).toEqual([edited])
    pending.resolve(await list(client.query))
    await vi.waitFor(() => expect(client.status).toBe("ready"))
    expect(client.threads).toEqual([])
  })

  it.each([{ mine: true }, { mentions: true }])("uses transport membership for %j without a client user", async query => {
    const store = createMemoryTransport({ user: ana })
    const matching = await store.create({ subject, anchor, body: "Here @Ana", mentions: [ana.id] })
    const client = createCommentsClient({ transport: store, query })
    const stop = client.start()
    try {
      await vi.waitFor(() => expect(client.status).toBe("ready"))
      const list = deferred<CommentThread[]>()
      store.list = () => list.promise
      await store.as(ben).create({ subject, anchor, body: "Someone else's comment" })
      expect(client.threads.map(thread => thread.id)).toEqual([matching.id])
      list.resolve([matching])
      await vi.waitFor(() => expect(client.status).toBe("ready"))
      expect(client.threads.map(thread => thread.id)).toEqual([matching.id])
    } finally {
      stop()
    }
  })

  it.each([
    { page: "/pricing" },
    { subject },
    { status: "open" as const },
    { mine: true },
    { mentions: true },
  ])("keeps pushed and local changes within %j", async query => {
    let now = 1_000
    const store = createMemoryTransport({ user: ana, now: () => ++now })
    const client = createCommentsClient({ transport: store, user: ana, query })
    const stop = client.start()
    try {
      await vi.waitFor(() => expect(client.status).toBe("ready"))
      const other = store.as(ben)
      const elsewhere = await other.create({ subject: { kind: "page", id: "/about" }, anchor, body: "Elsewhere" })
      await other.resolve({ threadId: elsewhere.id })
      await client.refresh()
      await other.reply({ threadId: elsewhere.id, body: "Still elsewhere" })
      expect(client.threads).toEqual([])
      const matching = await client.create({ subject, anchor, body: "Here @Ana", mentions: [ana.id] })
      expect(client.threads.map(thread => thread.id)).toEqual([matching.id])
      await client.resolve({ threadId: matching.id })
      await client.edit({ threadId: matching.id, messageId: matching.messages[0]!.id, body: "Here", mentions: [] })
      expect(client.threads.map(thread => thread.id)).toEqual(query.status || query.mentions ? [] : [matching.id])
      await client.reopen({ threadId: matching.id })
      await client.edit({ threadId: matching.id, messageId: matching.messages[0]!.id, body: "Here @Ana", mentions: [ana.id] })
      expect(client.threads.map(thread => thread.id)).toEqual([matching.id])
    } finally {
      stop()
    }
  })
})

it("loads every page before marking the cache ready", async () => {
  const store = createMemoryTransport({ user: ana })
  const sample = await store.create({ subject, anchor, body: "First" })
  const all = Array.from({ length: 201 }, (_, i) => ({ ...sample, id: `thread-${i}`, n: i + 1, updatedAt: 201 - i }))
  const list = vi.fn(async (query: Parameters<typeof store.list>[0]) => {
    const start = query.before ? all.findIndex(thread => thread.id === query.before?.id) + 1 : 0
    return all.slice(start, start + (query.limit ?? 200))
  })
  const client = createCommentsClient({ transport: { ...store, list }, query: { page: subject.id } })
  await client.refresh()
  expect(client.status).toBe("ready")
  expect(client.threads).toHaveLength(201)
  expect(list).toHaveBeenCalledTimes(4)
  expect(list.mock.calls[1]?.[0]).toMatchObject({ before: { id: "thread-199", updatedAt: 2 }, page: subject.id })
})

it.each(["reply below", "reply above", "delete above", "resolve above"] as const)("reconciles a %s the cursor between refresh pages", async mutation => {
  const sample = await createMemoryTransport({ user: ana }).create({ subject, anchor, body: "First" })
  const seeded = Array.from({ length: 201 }, (_, i) => ({ ...sample, id: `thread-${i}`, n: i + 1, updatedAt: 1_000 + i }))
  const store = createMemoryTransport({ user: ana, threads: seeded, now: () => 10_000 })
  const target = mutation === "reply below" ? seeded[0]! : seeded.at(-1)!
  let pendingMutation = false
  const list = vi.fn(async (query: Parameters<typeof store.list>[0]) => {
    if (query.before && pendingMutation) {
      pendingMutation = false
      if (mutation === "delete above") await store.delete({ threadId: target.id })
      else if (mutation === "resolve above") await store.resolve({ threadId: target.id })
      else await store.reply({ threadId: target.id, body: "Changed between pages" })
    }
    return store.list(query)
  })
  const { subscribe: _subscribe, ...pull } = store
  const client = createCommentsClient({ transport: { ...pull, list }, query: { page: subject.id, status: "open" } })
  await client.refresh()
  pendingMutation = true
  await client.refresh()
  expect(client.status).toBe("ready")
  expect(client.threads).toEqual((await store.list({ page: subject.id, status: "open", limit: 500 })).sort((a, b) => a.n - b.n))
})

it("bounds refresh retries and preserves the cache while pages keep changing", async () => {
  const sample = await createMemoryTransport({ user: ana }).create({ subject, anchor, body: "First" })
  const seeded = Array.from({ length: 201 }, (_, i) => ({ ...sample, id: `thread-${i}`, n: i + 1, updatedAt: 1_000 + i }))
  const store = createMemoryTransport({ user: ana, threads: seeded, now: () => 10_000 })
  let changing = false
  const list = vi.fn(async (query: Parameters<typeof store.list>[0]) => {
    if (query.before && changing) {
      const oldest = (await store.list({ limit: 500 })).at(-1)!
      await store.reply({ threadId: oldest.id, body: "Changed between pages" })
    }
    return store.list(query)
  })
  const client = createCommentsClient({ transport: { ...store, list } })
  await client.refresh()
  const previous = client.threads
  list.mockClear()
  changing = true
  await expect(client.refresh()).rejects.toMatchObject({ code: "COMMENTS_R0015" })
  expect(client.status).toBe("error")
  expect(client.threads).toBe(previous)
  expect(list).toHaveBeenCalledTimes(6)
  changing = false
  await client.refresh()
  expect(client.status).toBe("ready")
  expect(client.error).toBeUndefined()
  expect(client.threads).toEqual(store.threads.sort((a, b) => a.n - b.n))
})

describe("replyMessageId", () => {
  it("exports the id that a reply with a retry key gets, so a waiting copy finds its server copy", async () => {
    const { client, store } = setup()
    const thread = await client.create({ subject, anchor, body: "Wrong price" })
    const replied = await store.reply({ threadId: thread.id, body: "Yearly too", requestId: "draft-1" })
    expect(replied.messages.at(-1)!.id).toBe(await replyMessageId(thread.id, "draft-1"))
    expect(await replyMessageId(thread.id, "draft-1")).toMatch(/^message_[0-9a-f]{32}$/)
  })
})
