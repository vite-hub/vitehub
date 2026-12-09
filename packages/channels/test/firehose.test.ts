import { afterEach, describe, expect, it, vi } from "vitest"

import { bluesky } from "../src/adapters.ts"
import { createChannel, defineChannel } from "../src/index.ts"

import type { ChannelFirehoseConnectOptions, ChannelStore } from "../src/index.ts"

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
  const adapter = {
    kind: "ticker",
    async* firehose({ cursor, signal }: ChannelFirehoseConnectOptions): AsyncIterable<{ cursor: string, event: Tick }> {
      opened.push(cursor)
      const script = connections[opened.length - 1]
      if (!script) {
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))
        return
      }
      for (const step of script(Number(cursor ?? 0))) {
        if (step instanceof Error) throw step
        yield { cursor: String(step), event: { n: step } }
      }
    },
  }
  return { adapter, opened }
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
  it("subscribes to Jetstream with the collections and cursor, and skips events at or before the cursor", async () => {
    FakeSocket.opened = []
    vi.stubGlobal("WebSocket", FakeSocket)
    const now = Date.now() * 1000
    const adapter = bluesky({ connection: "bluesky", jetstream: "wss://jetstream.test/subscribe" })
    const controller = new AbortController()
    const seen: unknown[] = []
    const reading = (async () => {
      for await (const item of adapter.firehose({ collections: ["app.bsky.feed.post", "app.bsky.feed.like"], cursor: String(now - 10), signal: controller.signal })) seen.push(item)
    })()

    await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1))
    const socket = FakeSocket.opened[0]!
    const url = new URL(socket.url)
    expect(url.origin + url.pathname).toBe("wss://jetstream.test/subscribe")
    expect(url.searchParams.getAll("wantedCollections")).toEqual(["app.bsky.feed.post", "app.bsky.feed.like"])
    expect(url.searchParams.get("cursor")).toBe(String(now - 10))

    socket.emit(post(now - 10))
    socket.emit({ did: "did:plc:alice", time_us: now - 5, kind: "identity", identity: {} })
    socket.emit(post(now - 1))
    socket.emit("not json")
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    controller.abort()
    await reading

    expect(seen).toEqual([{ cursor: String(now - 1), event: post(now - 1) }])
    expect(socket.closed).toBe(true)
  })

  it("reads no further back than maxReplay, and starts at the live tail without a cursor", async () => {
    FakeSocket.opened = []
    vi.stubGlobal("WebSocket", FakeSocket)
    const adapter = bluesky({ connection: "bluesky", maxReplay: "30m" })
    for (const cursor of ["1", undefined]) {
      const controller = new AbortController()
      const reading = (async () => {
        for await (const _ of adapter.firehose({ collections: ["app.bsky.feed.post"], cursor, signal: controller.signal })) break
      })()
      await vi.waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(cursor ? 0 : 1))
      controller.abort()
      await reading
    }

    const [old, live] = FakeSocket.opened.map(socket => new URL(socket.url))
    expect(old!.host).toBe("jetstream2.us-east.bsky.network")
    expect(Date.now() * 1000 - Number(old!.searchParams.get("cursor"))).toBeLessThanOrEqual(30 * 60 * 1_000_000 + 5_000_000)
    expect(live!.searchParams.has("cursor")).toBe(false)
  })
})
