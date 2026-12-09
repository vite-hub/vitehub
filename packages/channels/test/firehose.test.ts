import { afterEach, describe, expect, it, vi } from "vitest"

import { bluesky } from "../src/adapters.ts"
import { createChannel, defineChannel } from "../src/index.ts"

import type { ChannelFirehoseConnectOptions, ChannelFirehoseItem, ChannelStore } from "../src/index.ts"

type Tick = { n: number }

function cursorStore(values = new Map<string, unknown>()): ChannelStore & { values: Map<string, unknown> } {
  return {
    values,
    withIdempotency: async (_key, fn) => [undefined, await fn()],
    cursors: { get: async key => values.get(key), set: async (key, value) => void values.set(key, value) },
  }
}

function ticker(connections: Array<(cursor: number) => Array<number | Error>>) {
  const opened: Array<string | undefined> = []
  let closed = 0
  const adapter = {
    kind: "ticker",
    async* firehose({ cursor, signal }: ChannelFirehoseConnectOptions): AsyncIterable<ChannelFirehoseItem<Tick>> {
      opened.push(cursor)
      try {
        if (cursor === undefined) yield { cursor: "0" }
        const script = connections[opened.length - 1]
        if (!script) {
          await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))
          return
        }
        for (const step of script(Number(cursor ?? 0))) {
          if (step instanceof Error) throw step
          yield { cursor: String(step), event: { n: step } }
        }
      }
      finally {
        closed++
      }
    },
  }
  return { adapter, opened, closed: () => closed }
}

function run(channel: ReturnType<typeof createChannel<ReturnType<typeof ticker>["adapter"]>>, onEvents: (events: Tick[]) => unknown, options: { batchSize?: number } = {}) {
  const controller = new AbortController()
  const handled: number[] = []
  const done = channel.firehose({
    collections: ["ticks"],
    batchSize: options.batchSize ?? 2,
    signal: controller.signal,
    onEvents: async (events) => {
      await onEvents(events)
      handled.push(...events.map(event => event.n))
      if (handled.length >= 4) controller.abort()
    },
  })
  return { controller, done, handled }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("firehose()", () => {
  it("keeps the cursor after the handler resolves and resumes from it after a drop", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const store = cursorStore()
    const { adapter, opened } = ticker([
      () => [1, 2, 3, new Error("socket closed")],
      from => [from + 1, from + 2],
    ])
    const channel = createChannel("ticks", defineChannel({ adapter }), { store })
    const { done, handled } = run(channel, () => {})

    await vi.advanceTimersByTimeAsync(5_000)
    const [error, result] = await done

    expect(error).toBeUndefined()
    expect(opened).toEqual([undefined, "3"])
    expect(handled).toEqual([1, 2, 3, 4, 5])
    expect(result).toEqual({ channel: "ticks", cursor: "5" })
    expect([...store.values.values()]).toEqual(["5"])
  })

  it("does not keep the cursor of a batch whose handler throws", async () => {
    const store = cursorStore()
    const { adapter } = ticker([() => [1, 2, 3, 4]])
    const channel = createChannel("ticks", defineChannel({ adapter }), { store })
    const { done } = run(channel, (events) => {
      if (events[0]?.n === 3) throw new Error("database down")
    })

    const [error] = await done

    expect(error?.code).toBe("CHANNEL_FIREHOSE_HANDLER_FAILED")
    expect([...store.values.values()]).toEqual(["2"])
  })

  it("keeps a start position, so a first batch that fails comes again after a restart", async () => {
    const store = cursorStore()
    const first = ticker([() => [1, 2]])
    const [error] = await run(createChannel("ticks", defineChannel({ adapter: first.adapter }), { store }), () => {
      throw new Error("database down")
    }).done
    expect(error?.code).toBe("CHANNEL_FIREHOSE_HANDLER_FAILED")
    expect([...store.values.values()]).toEqual(["0"])

    const second = ticker([from => [from + 1, from + 2, from + 3, from + 4]])
    const { done, handled } = run(createChannel("ticks", defineChannel({ adapter: second.adapter }), { store }), () => {})
    await done
    expect(second.opened).toEqual(["0"])
    expect(handled.slice(0, 2)).toEqual([1, 2])
  })

  it("closes the connection and owns the next read when a handler fails or the connection drops", async () => {
    const failing = ticker([() => [1, 2, 3, 4]])
    await run(createChannel("ticks", defineChannel({ adapter: failing.adapter }), { store: cursorStore() }), () => {
      throw new Error("database down")
    }).done
    expect(failing.closed()).toBe(1)

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const dropping = ticker([() => [1, 2, new Error("socket closed")], from => [from + 1, from + 2]])
    const { done, handled } = run(createChannel("ticks", defineChannel({ adapter: dropping.adapter }), { store: cursorStore() }), () => new Promise(resolve => setTimeout(resolve, 50)))
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await done)[0]).toBeUndefined()
    expect(handled).toEqual([1, 2, 3, 4])
    expect(dropping.closed()).toBe(2)
  })

  it.each(["opening", "reading"])("reconnects after a synchronous failure while %s the adapter", async (phase) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const store = cursorStore()
    const controller = new AbortController()
    const opened: Array<string | undefined> = []
    const close = vi.fn(async () => ({ done: true as const, value: undefined }))
    const adapter = {
      kind: "ticker",
      firehose({ cursor }: ChannelFirehoseConnectOptions): AsyncIterable<ChannelFirehoseItem<Tick>> {
        opened.push(cursor)
        const first = opened.length === 1
        if (first && phase === "opening") throw new Error("open failed")
        let next = Number(cursor ?? 0)
        return {
          [Symbol.asyncIterator]() {
            return {
              next() {
                if (first && next === 1) throw new Error("read failed")
                if (next === 3) return Promise.resolve({ done: true as const, value: undefined })
                next++
                return Promise.resolve({ done: false as const, value: { cursor: String(next), event: { n: next } } })
              },
              return: close,
            }
          },
        }
      },
    }
    const handled: number[] = []
    const done = createChannel("ticks", defineChannel({ adapter }), { store }).firehose({
      collections: ["ticks"],
      batchSize: 1,
      signal: controller.signal,
      onEvents: (events) => {
        handled.push(...events.map(event => event.n))
        if (handled.length === 2) controller.abort()
      },
    })
    const [outcome] = await Promise.all([done, vi.advanceTimersByTimeAsync(1_000)])
    expect(outcome).toEqual([undefined, { channel: "ticks", cursor: "2" }])
    expect(opened).toEqual([undefined, phase === "opening" ? undefined : "1"])
    expect(handled).toEqual([1, 2])
    expect(close).toHaveBeenCalledTimes(phase === "opening" ? 1 : 2)
  })

  it("returns the handler failure even if closing the iterator fails", async () => {
    const store = cursorStore()
    const close = vi.fn(() => { throw new Error("socket close failed") })
    const adapter = {
      kind: "ticker",
      async* firehose() {
        try {
          yield { cursor: "0" }
          yield { cursor: "1", event: { n: 1 } }
          yield { cursor: "2", event: { n: 2 } }
        }
        finally {
          close()
        }
      },
    }
    const channel = createChannel("ticks", defineChannel({ adapter }), { store })
    const [error] = await channel.firehose({
      collections: ["ticks"],
      batchSize: 1,
      onEvents: () => { throw new Error("database down") },
    })

    expect(error?.code).toBe("CHANNEL_FIREHOSE_HANDLER_FAILED")
    expect(close).toHaveBeenCalledOnce()
    expect([...store.values.values()]).toEqual(["0"])
  })

  it("starts a new process at the kept cursor", async () => {
    const store = cursorStore()
    const first = ticker([() => [1, 2, 3, 4]])
    await run(createChannel("ticks", defineChannel({ adapter: first.adapter }), { store }), () => {}).done

    const second = ticker([])
    const controller = new AbortController()
    const done = createChannel("ticks", defineChannel({ adapter: second.adapter }), { store }).firehose({ collections: ["ticks"], onEvents: () => {}, signal: controller.signal })
    await vi.waitFor(() => expect(second.opened).toEqual(["4"]))
    controller.abort()
    expect(await done).toEqual([undefined, { channel: "ticks", cursor: "4" }])
  })

  it("returns CHANNEL_OPERATION_UNSUPPORTED for an adapter without a firehose", async () => {
    const channel = createChannel("hook", defineChannel({ adapter: { kind: "hook" } }))
    const [error] = await channel.firehose({ collections: ["x"], onEvents: () => {} })
    expect(error?.code).toBe("CHANNEL_OPERATION_UNSUPPORTED")
  })
})

class FakeSocket extends EventTarget {
  static opened: FakeSocket[] = []
  closed = false
  constructor(readonly url: string) {
    super()
    FakeSocket.opened.push(this)
    queueMicrotask(() => this.dispatchEvent(new Event("open")))
  }

  emit(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }))
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.dispatchEvent(new CloseEvent("close", { code: 1000 }))
  }
}

const post = (time: number, rkey = String(time)) => ({
  did: "did:plc:alice",
  time_us: time,
  kind: "commit",
  commit: { rev: "r", operation: "create", collection: "app.bsky.feed.post", rkey, cid: "bafy", record: { text: "hi" } },
})

describe("bluesky().firehose()", () => {
  async function connect(cursor: string | undefined, maxReplay?: "30m") {
    FakeSocket.opened = []
    vi.stubGlobal("WebSocket", FakeSocket)
    const adapter = bluesky({ connection: "bluesky", jetstream: "wss://jetstream.test/subscribe", ...(maxReplay ? { maxReplay } : {}) })
    const controller = new AbortController()
    const seen: unknown[] = []
    const reading = (async () => {
      for await (const item of adapter.firehose({ collections: ["app.bsky.feed.post", "app.bsky.feed.like"], cursor, signal: controller.signal })) seen.push(item)
    })()
    await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1))
    const socket = FakeSocket.opened[0]!
    return { seen, socket, url: new URL(socket.url), stop: async () => {
      controller.abort()
      await reading
    } }
  }

  it("subscribes to Jetstream with the collections and the cursor time", async () => {
    const now = Date.now() * 1000
    const { url, stop, socket } = await connect(String(now - 10))
    await stop()
    expect(url.origin + url.pathname).toBe("wss://jetstream.test/subscribe")
    expect(url.searchParams.getAll("wantedCollections")).toEqual(["app.bsky.feed.post", "app.bsky.feed.like"])
    expect(url.searchParams.get("cursor")).toBe(String(now - 10))
    expect(socket.closed).toBe(true)
  })

  it("skips only the handled events of the cursor time, so a commit split across batches is not lost", async () => {
    const at = Date.now() * 1000 - 10
    const { seen, socket, stop } = await connect(`${at} did:plc:alice/app.bsky.feed.post/a`)
    socket.emit(post(at, "a"))
    socket.emit(post(at, "b"))
    socket.emit({ did: "did:plc:alice", time_us: at + 5, kind: "identity", identity: {} })
    socket.emit(post(at + 9, "c"))
    socket.emit("not json")
    await vi.waitFor(() => expect(seen).toHaveLength(2))
    await stop()

    expect(seen).toEqual([
      { cursor: `${at} did:plc:alice/app.bsky.feed.post/a did:plc:alice/app.bsky.feed.post/b`, event: post(at, "b") },
      { cursor: `${at + 9} did:plc:alice/app.bsky.feed.post/c`, event: post(at + 9, "c") },
    ])
  })

  it("starts at now with a start position, and reads no further back than maxReplay", async () => {
    const before = Date.now() * 1000
    const live = await connect(undefined)
    await live.stop()
    const start = Number(live.url.searchParams.get("cursor"))
    expect(start).toBeGreaterThanOrEqual(before)
    expect(live.seen).toEqual([{ cursor: String(start) }])

    const old = await connect("1 did:plc:alice/app.bsky.feed.post/a", "30m")
    await old.stop()
    expect(Date.now() * 1000 - Number(old.url.searchParams.get("cursor"))).toBeLessThanOrEqual(30 * 60 * 1_000_000 + 5_000_000)
  })

  it("closes the socket when a full-batch handler fails with another event queued", async () => {
    FakeSocket.opened = []
    vi.stubGlobal("WebSocket", FakeSocket)
    const adapter = bluesky({ connection: "bluesky", jetstream: "wss://jetstream.test/subscribe" })
    const store = cursorStore()
    let rejectHandler!: (error: Error) => void
    const onEvents = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectHandler = reject }))
    const done = createChannel("posts", defineChannel({ adapter }), { store }).firehose({
      collections: ["app.bsky.feed.post"],
      batchSize: 1,
      onEvents,
    })
    await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1))
    const socket = FakeSocket.opened[0]!
    const at = Number(new URL(socket.url).searchParams.get("cursor"))
    socket.emit(post(at + 1))
    socket.emit(post(at + 2))
    await vi.waitFor(() => expect(onEvents).toHaveBeenCalledExactlyOnceWith([post(at + 1)]))
    rejectHandler(new Error("database down"))

    expect((await done)[0]?.code).toBe("CHANNEL_FIREHOSE_HANDLER_FAILED")
    expect(socket.closed).toBe(true)
    expect([...store.values.values()]).toEqual([String(at)])
  })
})
