import { afterEach, describe, expect, it, vi } from "vitest"

import { bluesky } from "../src/adapters.ts"
import { createChannel, defineChannel } from "../src/index.ts"
import { cursorStore, useFakeTimers } from "./support/runtime.ts"

import type { ChannelFirehoseConnectOptions, ChannelFirehoseItem } from "../src/index.ts"

type Tick = { n: number }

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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("firehose()", () => {
  it("keeps the cursor after the handler resolves and resumes from it after a drop", async () => {
    useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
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

    useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const dropping = ticker([() => [1, 2, new Error("socket closed")], from => [from + 1, from + 2]])
    const { done, handled } = run(createChannel("ticks", defineChannel({ adapter: dropping.adapter }), { store: cursorStore() }), () => new Promise(resolve => setTimeout(resolve, 50)))
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await done)[0]).toBeUndefined()
    expect(handled).toEqual([1, 2, 3, 4])
    expect(dropping.closed()).toBe(2)
  })

  it.each(["opening", "reading"])("reconnects after a synchronous failure while %s the adapter", async (phase) => {
    useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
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

  it("does not schedule a batch timer when batchSize is 1", async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout")
    const single = ticker([() => [1, 2, 3, 4]])
    const singleController = new AbortController()
    let singleCount = 0
    const singleDone = createChannel("ticks-single", defineChannel({ adapter: single.adapter }), { store: cursorStore() }).firehose({
      collections: ["ticks"],
      batchSize: 1,
      batchWait: "1s",
      signal: singleController.signal,
      onEvents: () => {
        singleCount++
        if (singleCount === 4) singleController.abort()
      },
    })
    expect((await singleDone)[0]).toBeUndefined()
    expect(setTimeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 1000)
  })

  it("clears batch timers on full batches, batchWait flush, and abort", async () => {
    useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const store = cursorStore()
    const full = ticker([() => Array.from({ length: 20 }, (_, i) => i + 1)])
    const fullController = new AbortController()
    let batches = 0
    let timersAtLastBatch = -1
    const fullDone = createChannel("ticks", defineChannel({ adapter: full.adapter }), { store }).firehose({
      collections: ["ticks"],
      batchSize: 2,
      batchWait: "30s",
      signal: fullController.signal,
      onEvents: () => {
        batches++
        if (batches === 10) {
          timersAtLastBatch = vi.getTimerCount()
          fullController.abort()
        }
      },
    })
    expect((await fullDone)[0]).toBeUndefined()
    expect(timersAtLastBatch).toBe(1)
    expect(vi.getTimerCount()).toBe(0)

    let pushEvent!: (n: number) => void
    const liveAdapter = {
      kind: "ticker",
      async* firehose({ signal }: ChannelFirehoseConnectOptions): AsyncIterable<ChannelFirehoseItem<Tick>> {
        const queued: number[] = []
        let wake: (() => void) | undefined
        pushEvent = (n) => {
          queued.push(n)
          wake?.()
          wake = undefined
        }
        const onAbort = () => {
          wake?.()
          wake = undefined
        }
        signal.addEventListener("abort", onAbort, { once: true })
        try {
          while (!signal.aborted) {
            const next = queued.shift()
            if (next !== undefined) yield { cursor: String(next), event: { n: next } }
            else await new Promise<void>(resolve => wake = resolve)
          }
        }
        finally {
          signal.removeEventListener("abort", onAbort)
        }
      },
    }
    const partialController = new AbortController()
    const flushed: number[][] = []
    const partialDone = createChannel("ticks-partial", defineChannel({ adapter: liveAdapter }), { store: cursorStore() }).firehose({
      collections: ["ticks"],
      batchSize: 10,
      batchWait: "500ms",
      signal: partialController.signal,
      onEvents: (events) => {
        flushed.push(events.map(event => event.n))
      },
    })
    await vi.waitFor(() => expect(pushEvent).toBeTypeOf("function"))
    pushEvent(1)
    pushEvent(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(flushed).toEqual([[1, 2]])
    expect(vi.getTimerCount()).toBe(0)

    pushEvent(3)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    partialController.abort()
    expect((await partialDone)[0]).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("keeps the first event cursor immediately and checkpoints the next during silence", async () => {
    useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    const store = cursorStore()
    const setSpy = vi.spyOn(store.cursors!, "set")
    const adapter = {
      kind: "ticker",
      async* firehose({ signal }: ChannelFirehoseConnectOptions): AsyncIterable<ChannelFirehoseItem<Tick>> {
        yield { cursor: "1", event: { n: 1 } }
        yield { cursor: "2", event: { n: 2 } }
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))
      },
    }
    const controller = new AbortController()
    const done = createChannel("ticks", defineChannel({ adapter }), { store }).firehose({
      collections: ["ticks"],
      batchSize: 1,
      signal: controller.signal,
      onEvents: () => {},
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(setSpy.mock.calls.map(([, value]) => value)).toEqual(["1"])
    await vi.advanceTimersByTimeAsync(29_999)
    expect(setSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(setSpy.mock.calls.map(([, value]) => value)).toEqual(["1", "2"])
    expect(vi.getTimerCount()).toBe(0)
    controller.abort()
    expect((await done)[0]).toBeUndefined()
    expect(setSpy).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("checkpoints the previous batch while a slow handler is pending", async () => {
    useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    const store = cursorStore()
    const setSpy = vi.spyOn(store.cursors!, "set")
    const { adapter } = ticker([() => [1, 2]])
    const channel = createChannel("ticks", defineChannel({ adapter }), { store })
    let resolvePending!: () => void
    const pending = new Promise<void>((resolve) => {
      resolvePending = resolve
    })
    const { controller, done } = run(channel, events => events[0]!.n === 2 ? pending : undefined, { batchSize: 1 })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(setSpy.mock.calls.map(([, value]) => value)).toEqual(["0", "1"])
    controller.abort()
    resolvePending()
    expect((await done)[0]).toBeUndefined()
    expect(setSpy.mock.calls.map(([, value]) => value)).toEqual(["0", "1", "2"])
  })

  it("coalesces rapid replay cursor writes and flushes periodically and on abort", async () => {
    useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    const store = cursorStore(new Map([['channel-firehose:["ticks"]', "0"]]))
    const setSpy = vi.spyOn(store.cursors!, "set")

    const replay = ticker([() => Array.from({ length: 500 }, (_, i) => i + 1)])
    const replayController = new AbortController()
    let handledCount = 0
    const replayDone = createChannel("ticks", defineChannel({ adapter: replay.adapter }), { store }).firehose({
      collections: ["ticks"],
      batchSize: 10,
      batchWait: "1s",
      signal: replayController.signal,
      onEvents: (events) => {
        handledCount += events.length
        if (handledCount === 500) replayController.abort()
      },
    })
    const [replayError, replayResult] = await replayDone
    expect(replayError).toBeUndefined()
    expect(replayResult).toEqual({ channel: "ticks", cursor: "500" })
    expect(setSpy).toHaveBeenCalledTimes(1)
    expect(setSpy).toHaveBeenCalledWith('channel-firehose:["ticks"]', "500")

    setSpy.mockClear()
    let pushEvent!: (n: number) => void
    const liveAdapter = {
      kind: "ticker",
      async* firehose({ signal }: ChannelFirehoseConnectOptions): AsyncIterable<ChannelFirehoseItem<Tick>> {
        const queued: number[] = []
        let wake: (() => void) | undefined
        pushEvent = (n) => {
          queued.push(n)
          wake?.()
          wake = undefined
        }
        const onAbort = () => {
          wake?.()
          wake = undefined
        }
        signal.addEventListener("abort", onAbort, { once: true })
        try {
          while (!signal.aborted) {
            const next = queued.shift()
            if (next !== undefined) yield { cursor: String(next), event: { n: next } }
            else await new Promise<void>(resolve => wake = resolve)
          }
        }
        finally {
          signal.removeEventListener("abort", onAbort)
        }
      },
    }
    const steadyController = new AbortController()
    let steadyBatches = 0
    const steadyDone = createChannel("ticks", defineChannel({ adapter: liveAdapter }), { store }).firehose({
      collections: ["ticks"],
      batchSize: 10,
      batchWait: "1s",
      signal: steadyController.signal,
      onEvents: () => { steadyBatches++ },
    })
    await vi.advanceTimersByTimeAsync(100)

    for (let sec = 1; sec <= 60; sec++) {
      pushEvent(500 + sec)
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(steadyBatches).toBe(60)
    expect(setSpy).toHaveBeenCalledTimes(2)
    expect(setSpy.mock.calls.map(([, value]) => value)).toEqual(["529", "559"])

    steadyController.abort()
    const [steadyError, steadyResult] = await steadyDone
    expect(steadyError).toBeUndefined()
    expect(steadyResult).toEqual({ channel: "ticks", cursor: "560" })
    expect(setSpy.mock.calls.map(([, value]) => value)).toEqual(["529", "559", "560"])
  })

  it("flushes unpersisted cursor on connection drop, handler failure, and store errors on abort", async () => {
    useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    const dropStore = cursorStore(new Map([['channel-firehose:["ticks"]', "0"]]))
    const dropSetSpy = vi.spyOn(dropStore.cursors!, "set")
    const dropping = ticker([
      () => [1, 2, new Error("socket closed")],
      () => [],
    ])
    const dropController = new AbortController()
    const dropDone = createChannel("ticks", defineChannel({ adapter: dropping.adapter }), { store: dropStore }).firehose({
      collections: ["ticks"],
      batchSize: 2,
      signal: dropController.signal,
      onEvents: () => {},
    })
    await vi.waitFor(() => expect(dropSetSpy).toHaveBeenCalledWith('channel-firehose:["ticks"]', "2"))
    expect(dropSetSpy).toHaveBeenCalledTimes(1)
    dropController.abort()
    expect((await dropDone)[0]).toBeUndefined()
    expect(dropSetSpy).toHaveBeenCalledTimes(1)

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const failingStore = cursorStore(new Map([['channel-firehose:["ticks"]', "0"]]))
    vi.spyOn(failingStore.cursors!, "set").mockRejectedValue(new Error("kv down"))
    const failing = ticker([() => [1, 2, 3, 4]])
    const [handlerError] = await createChannel("ticks", defineChannel({ adapter: failing.adapter }), { store: failingStore }).firehose({
      collections: ["ticks"],
      batchSize: 2,
      onEvents: (events) => {
        if (events[0]?.n === 3) throw new Error("handler boom")
      },
    })
    expect(handlerError?.code).toBe("CHANNEL_FIREHOSE_HANDLER_FAILED")
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not keep the firehose cursor of Channel "ticks"'), expect.any(Error))

    const abortStore = cursorStore(new Map([['channel-firehose:["ticks"]', "0"]]))
    vi.spyOn(abortStore.cursors!, "set").mockRejectedValue(new Error("kv down"))
    const abortController = new AbortController()
    const aborting = ticker([() => [1, 2]])
    const [abortError] = await createChannel("ticks", defineChannel({ adapter: aborting.adapter }), { store: abortStore }).firehose({
      collections: ["ticks"],
      batchSize: 2,
      signal: abortController.signal,
      onEvents: () => abortController.abort(),
    })
    expect(abortError?.code).toBe("CHANNEL_STORE_FAILED")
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

  emitRaw(data: string) {
    this.dispatchEvent(new MessageEvent("message", { data }))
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

  it("compacts the socket queue during sustained replay without dropping or reordering events", async () => {
    FakeSocket.opened = []
    vi.stubGlobal("WebSocket", FakeSocket)
    const adapter = bluesky({ connection: "bluesky", jetstream: "wss://jetstream.test/subscribe" })
    const controller = new AbortController()
    const total = 2_500
    const received: string[] = []
    const at = Date.now() * 1000 - 10
    const iterator = adapter.firehose({ collections: ["app.bsky.feed.post"], cursor: String(at), signal: controller.signal })[Symbol.asyncIterator]()
    let pending = iterator.next()
    await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1))
    const socket = FakeSocket.opened[0]!

    let sent = 0
    const emitChunk = (count: number) => {
      const end = Math.min(sent + count, total)
      for (let i = sent; i < end; i++) socket.emit(post(at + i + 1, `k${i}`))
      sent = end
    }
    emitChunk(1_200)
    while (received.length < total) {
      const step = await pending
      if (step.done) break
      if ("event" in step.value) received.push(step.value.event.commit.rkey)
      if (received.length % 500 === 0) emitChunk(600)
      if (received.length < total) pending = iterator.next()
    }
    controller.abort()
    socket.emit(post(at + total + 1, "after-abort"))
    expect((await iterator.next()).done).toBe(true)
    expect(received).toHaveLength(total)
    expect(received[0]).toBe("k0")
    expect(received[1_024]).toBe("k1024")
    expect(received[total - 1]).toBe(`k${total - 1}`)
    expect(socket.closed).toBe(true)
  })

  it("skips JSON.parse for non-commit frames while parsing whitespace and unicode-escaped commits", async () => {
    const at = Date.now() * 1000 - 10
    const { seen, socket, stop } = await connect(String(at))
    const parseSpy = vi.spyOn(JSON, "parse")
    socket.emit({ did: "did:plc:alice", time_us: at + 1, kind: "identity", identity: { handle: "alice.bsky.social" } })
    socket.emit({ did: "did:plc:alice", time_us: at + 2, kind: "account", account: { active: true } })
    socket.emitRaw("not json at all")
    socket.emitRaw(` { "did" : "did:plc:alice" , "time_us" : ${at + 3} , "kind" : "commit" , "commit" : { "rev" : "r" , "operation" : "create" , "collection" : "app.bsky.feed.post" , "rkey" : "ws" , "cid" : "bafy" , "record" : { "text" : "spaced" } } } `)
    socket.emitRaw(`{"did":"did:plc:alice","time_us":${at + 4},"kind":"\\u0063ommit","\\u0063ommit":{"rev":"r","operation":"create","collection":"app.bsky.feed.post","rkey":"uni","cid":"bafy","record":{"text":"escaped"}}}`)
    socket.emit(post(at + 5, "plain"))
    await vi.waitFor(() => expect(seen).toHaveLength(3))
    await stop()

    expect(parseSpy).toHaveBeenCalledTimes(3)
    expect(seen).toEqual([
      { cursor: `${at + 3} did:plc:alice/app.bsky.feed.post/ws`, event: { ...post(at + 3, "ws"), commit: { ...post(at + 3, "ws").commit, record: { text: "spaced" } } } },
      { cursor: `${at + 4} did:plc:alice/app.bsky.feed.post/uni`, event: { ...post(at + 4, "uni"), commit: { ...post(at + 4, "uni").commit, record: { text: "escaped" } } } },
      { cursor: `${at + 5} did:plc:alice/app.bsky.feed.post/plain`, event: post(at + 5, "plain") },
    ])
  })

  it("preserves exact cursor format across same-timestamp commits and dropped-socket reconnects", async () => {
    const at = Date.now() * 1000 - 10
    const multi = await connect(`${at} did:plc:alice/app.bsky.feed.post/a did:plc:alice/app.bsky.feed.post/b`)
    multi.socket.emit(post(at, "a"))
    multi.socket.emit(post(at, "b"))
    multi.socket.emit(post(at, "c"))
    multi.socket.emit(post(at + 1, "d"))
    multi.socket.emit(post(at + 1, "d"))
    multi.socket.emit(post(at + 1, "e"))
    multi.socket.emit(post(at + 1, "f"))
    multi.socket.emit(post(at + 2, "g"))
    await vi.waitFor(() => expect(multi.seen).toHaveLength(5))
    await multi.stop()

    expect(multi.seen).toEqual([
      { cursor: `${at} did:plc:alice/app.bsky.feed.post/a did:plc:alice/app.bsky.feed.post/b did:plc:alice/app.bsky.feed.post/c`, event: post(at, "c") },
      { cursor: `${at + 1} did:plc:alice/app.bsky.feed.post/d`, event: post(at + 1, "d") },
      { cursor: `${at + 1} did:plc:alice/app.bsky.feed.post/d did:plc:alice/app.bsky.feed.post/e`, event: post(at + 1, "e") },
      { cursor: `${at + 1} did:plc:alice/app.bsky.feed.post/d did:plc:alice/app.bsky.feed.post/e did:plc:alice/app.bsky.feed.post/f`, event: post(at + 1, "f") },
      { cursor: `${at + 2} did:plc:alice/app.bsky.feed.post/g`, event: post(at + 2, "g") },
    ])

    const exact = await connect(String(at))
    exact.socket.emit(post(at, "same"))
    exact.socket.emit(post(at, "same"))
    exact.socket.emit(post(at, "second"))
    await vi.waitFor(() => expect(exact.seen).toHaveLength(2))
    await exact.stop()
    expect(exact.seen).toEqual([
      { cursor: `${at} did:plc:alice/app.bsky.feed.post/same`, event: post(at, "same") },
      { cursor: `${at} did:plc:alice/app.bsky.feed.post/same did:plc:alice/app.bsky.feed.post/second`, event: post(at, "second") },
    ])

    useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    FakeSocket.opened = []
    vi.stubGlobal("WebSocket", FakeSocket)
    const adapter = bluesky({ connection: "bluesky", jetstream: "wss://jetstream.test/subscribe" })
    const store = cursorStore()
    store.values.set('channel-firehose:["posts"]', "1")
    const controller = new AbortController()
    const rkeys: string[] = []
    const done = createChannel("posts", defineChannel({ adapter }), { store }).firehose({
      collections: ["app.bsky.feed.post"],
      batchSize: 2,
      batchWait: "30s",
      signal: controller.signal,
      onEvents: (events) => {
        rkeys.push(...events.map(event => event.commit.rkey))
        if (rkeys.length >= 4) controller.abort()
      },
    })
    await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1))
    const first = FakeSocket.opened[0]!
    const startAt = Number(new URL(first.url).searchParams.get("cursor"))
    for (let i = 0; i < 4094; i++) first.emit(post(startAt + 1, "a"))
    first.emit(post(startAt + 2, "b"))
    expect(first.closed).toBe(false)
    first.emit(post(startAt + 3, "c"))
    expect(first.closed).toBe(true)
    first.emit(post(startAt + 3, "d"))

    await vi.waitFor(() => {
      expect(rkeys).toEqual(["a", "b", "c"])
      expect(vi.getTimerCount()).toBe(1)
    })
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(2))
    const second = FakeSocket.opened[1]!
    expect(new URL(second.url).searchParams.get("cursor")).toBe(String(startAt + 3))
    for (let i = 0; i < 4096; i++) second.emit(post(startAt + 3, "c"))
    expect(second.closed).toBe(false)
    second.emit(post(startAt + 3, "d"))
    second.emit(post(startAt + 4, "e"))

    const [error, result] = await done
    expect(error).toBeUndefined()
    expect(rkeys).toEqual(["a", "b", "c", "d", "e"])
    expect(result).toEqual({ channel: "posts", cursor: `${startAt + 4} did:plc:alice/app.bsky.feed.post/e` })
    expect(vi.getTimerCount()).toBe(0)
  })

  it("skips JSON.parse for non-matching collections while supporting wildcards and unicode escapes", async () => {
    FakeSocket.opened = []
    vi.stubGlobal("WebSocket", FakeSocket)
    const at = Date.now() * 1000 - 10
    const adapter = bluesky({ connection: "bluesky", jetstream: "wss://jetstream.test/subscribe" })
    const controller = new AbortController()
    const seen: unknown[] = []
    const reading = (async () => {
      for await (const item of adapter.firehose({ collections: ["app.bsky.feed.post"], cursor: String(at), signal: controller.signal })) seen.push(item)
    })()
    await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1))
    const socket = FakeSocket.opened[0]!
    const parseSpy = vi.spyOn(JSON, "parse")

    socket.emit({
      did: "did:plc:alice",
      time_us: at + 1,
      kind: "commit",
      commit: {
        rev: "r",
        operation: "create",
        collection: "app.bsky.feed.like",
        rkey: "like1",
        cid: "bafy",
        record: { subject: { uri: "at://did:plc:bob/app.bsky.feed.post/3k1", cid: "bafyp" } },
      },
    })
    socket.emit({
      did: "did:plc:alice",
      time_us: at + 2,
      kind: "commit",
      commit: { rev: "r", operation: "create", collection: "app.bsky.feed.repost", rkey: "repost1", cid: "bafy", record: {} },
    })
    socket.emit({
      did: "did:plc:alice",
      time_us: at + 3,
      kind: "commit",
      commit: {
        rev: "r",
        operation: "create",
        collection: "app.bsky.feed.like",
        rkey: "quoted",
        cid: "bafy",
        record: { note: "app.bsky.feed.post" },
      },
    })
    socket.emitRaw(`{"did":"did:plc:alice","time_us":${at + 4},"kind":"commit","commit":{"rev":"r","operation":"create","collection":"\\u0061pp.bsky.feed.post","rkey":"uni","cid":"bafy","record":{"text":"escaped"}}}`)
    socket.emit({
      did: "did:plc:alice",
      time_us: at + 5,
      kind: "commit",
      commit: { rev: "r", operation: "delete", collection: "app.bsky.feed.post", rkey: "del1" },
    })
    socket.emit(post(at + 6, "ok"))

    await vi.waitFor(() => expect(seen).toHaveLength(3))
    controller.abort()
    await reading

    expect(parseSpy).toHaveBeenCalledTimes(4)
    expect(seen.map(item => (item as { event: { commit: { rkey: string } } }).event.commit.rkey)).toEqual(["uni", "del1", "ok"])

    FakeSocket.opened = []
    parseSpy.mockClear()
    const wildcardController = new AbortController()
    const wildcardSeen: string[] = []
    const wildcardReading = (async () => {
      for await (const item of adapter.firehose({ collections: ["app.bsky.feed.*"], cursor: String(at), signal: wildcardController.signal })) {
        if ("event" in item) wildcardSeen.push(item.event.commit.collection)
      }
    })()
    await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1))
    const wildcardSocket = FakeSocket.opened[0]!
    wildcardSocket.emit({ did: "did:plc:alice", time_us: at + 1, kind: "commit", commit: { rev: "r", operation: "create", collection: "app.bsky.graph.follow", rkey: "f1" } })
    wildcardSocket.emit({ did: "did:plc:alice", time_us: at + 2, kind: "commit", commit: { rev: "r", operation: "create", collection: "app.bsky.feed.like", rkey: "l1" } })
    wildcardSocket.emit(post(at + 3, "p1"))
    await vi.waitFor(() => expect(wildcardSeen).toHaveLength(2))
    wildcardController.abort()
    await wildcardReading
    expect(parseSpy).toHaveBeenCalledTimes(2)
    expect(wildcardSeen).toEqual(["app.bsky.feed.like", "app.bsky.feed.post"])
  })
})
