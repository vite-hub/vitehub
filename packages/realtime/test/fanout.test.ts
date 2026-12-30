import { describe, expect, it, vi } from "vitest"
import * as awarenessProtocol from "y-protocols/awareness"
import * as Y from "yjs"

import type { RealtimeDocumentDefinition, RealtimeDocumentAdapter, RealtimeDocumentContext, RealtimeDocumentSnapshot, RealtimeSaveOptions } from "../src/types.ts"
import { realtimeRoomKey } from "../src/internal/server.ts"
import { appendParagraph, awarenessFrame, createClientAwareness, createMemoryAdapter, createMemoryBusNetwork, createStubEditor, createTestServer, paragraphs, presence, settle } from "./harness.ts"

import type { RealtimeBusMessage } from "../src/bus-protocol.ts"
import type { MemoryBus } from "./harness.ts"

vi.mock("@vite-hub/auth/server", () => ({
  assertAuthOrigin: vi.fn(async () => {
    throw new Error("Fan-out tests do not use Auth.")
  }),
}))

vi.hoisted(() => {
  vi.useFakeTimers()
})

async function flush(ms = 60): Promise<void> {
  for (let round = 0; round < 5; round++) {
    await settle()
    await vi.advanceTimersByTimeAsync(ms / 5)
  }
}

type CrosswsPeerClient = { peer: object, response: Response }
type TestServer = ReturnType<typeof createTestServer>

const pageKey = realtimeRoomKey("docs", "page")

const sendFrame = (client: CrosswsPeerClient, frame: Uint8Array) =>
  (client.response as Response & { crossws: { message(peer: object, message: { uint8Array(): Uint8Array }): void } }).crossws.message(client.peer, { uint8Array: () => frame })

function sendAwarenessStates(client: CrosswsPeerClient, awareness: awarenessProtocol.Awareness, clientId: number, states: readonly Record<string, unknown>[]) {
  for (const state of states) {
    awareness.setLocalState(state)
    sendFrame(client, awarenessFrame(awareness, clientId))
  }
}

const resetControls = (...clients: Array<{ controls: Array<{ type: string }> }>) =>
  clients.flatMap(client => client.controls).filter(control => control.type === "reset")

type PublishedBusMessage = Parameters<MemoryBus["publish"]>[0]
type PublicDefinitionOverrides = Partial<Omit<Extract<RealtimeDocumentDefinition, { access: "public" }>, "access" | "document" | "editor">>

function dropPublished(bus: MemoryBus, shouldDrop: (message: PublishedBusMessage) => boolean) {
  const publish = bus.publish.bind(bus)
  return vi.spyOn(bus, "publish").mockImplementation(message => shouldDrop(message) ? Promise.resolve() : publish(message))
}

function holdPublished(bus: MemoryBus, shouldHold: (message: PublishedBusMessage) => boolean) {
  const held: Array<() => Promise<void>> = []
  const publish = bus.publish.bind(bus)
  vi.spyOn(bus, "publish").mockImplementation(message => shouldHold(message) ? (held.push(() => publish(message)), Promise.resolve()) : publish(message))
  return async () => { for (const release of held.splice(0)) await release() }
}

function spyWriteRoom(bus: MemoryBus, onWrite: (record: Parameters<MemoryBus["writeRoom"]>[1], write: () => ReturnType<MemoryBus["writeRoom"]>) => ReturnType<MemoryBus["writeRoom"]>) {
  const write = bus.writeRoom.bind(bus)
  return vi.spyOn(bus, "writeRoom").mockImplementation((room, record, ifEpoch) => onWrite(record, () => write(room, record, ifEpoch)))
}

const definition = (adapter: RealtimeDocumentDefinition["document"], overrides: PublicDefinitionOverrides = {}): RealtimeDocumentDefinition =>
  ({ access: "public", document: adapter, editor: createStubEditor().editor, ...overrides })

function twoInstances(options: { definition?: PublicDefinitionOverrides, initial?: Record<string, { body: string }> } = {}) {
  const network = createMemoryBusNetwork()
  const memory = createMemoryAdapter(options.initial ?? { page: { body: "Start" } })
  const buses: MemoryBus[] = [network.bus(), network.bus()]
  const [a, b] = buses.map(bus => createTestServer(definition(memory.adapter, options.definition), { handler: { bus: () => bus } }))
  return { a: a!, b: b!, busA: buses[0]!, busB: buses[1]!, memory, network }
}

async function connect(server: TestServer, options?: Parameters<TestServer["connect"]>[1]) {
  const client = await server.connect("page", options)
  await flush()
  return client
}

async function connectPair(a: TestServer, b: TestServer) {
  const onA = await a.connect("page")
  const onB = await b.connect("page")
  await flush()
  return [onA, onB] as const
}

async function edit(client: { doc: Y.Doc }, text: string, ms?: number) {
  appendParagraph(client.doc, text)
  await flush(ms)
}

async function setAdaPresence(client: Parameters<typeof createClientAwareness>[0], state: Record<string, unknown>) {
  const awareness = createClientAwareness(client)
  awareness.set(state)
  await flush()
  return awareness
}

describe("rooms shared across instances", () => {
  it("repairs a missed reset without persistence or a later save", async () => {
    const { a, b, busA, memory } = twoInstances({ definition: { persistence: false } })
    const [onA, onB] = await connectPair(a, b)
    dropPublished(busA, message => message.type === "reset")
    memory.write("page", "External")
    expect((await a.post("page", "refresh")).status).toBe(200)
    await flush()
    expect(onA.closed?.code).toBe(4409)
    const fresh = await connect(a)
    appendParagraph(fresh.doc, "New epoch edit")
    await edit(onB, "Old epoch edit", 20_000)
    expect(onB.closed?.code).toBe(4409)
    const recovered = await connect(b)
    expect(paragraphs(recovered.doc)).toEqual(["External", "New epoch edit"])
    expect(memory.adapter.save).not.toHaveBeenCalled()
  })

  it.each([false, true])("follows a missed reset after the other instance stops (read-only: %s)", async (readOnly) => {
    const network = createMemoryBusNetwork()
    const memory = createMemoryAdapter({ page: { body: "Start" } })
    const busA = network.bus()
    const a = createTestServer(definition(memory.adapter, { persistence: false }), { handler: { bus: () => busA } })
    const b = createTestServer({ authorize: ({ mode }) => !readOnly || mode === "read", document: memory.adapter, editor: createStubEditor().editor, persistence: false }, { handler: { bus: () => network.bus() } })
    const [, stale] = await connectPair(a, b)
    dropPublished(busA, message => message.type === "reset")
    memory.write("page", "External")
    expect((await a.post("page", "refresh")).status).toBe(200)
    await busA.close()
    await flush(20_000)
    expect(stale.closed?.code).toBe(4409)
    const fresh = await connect(b)
    expect(paragraphs(fresh.doc)).toEqual(["External"])
    expect(memory.adapter.save).not.toHaveBeenCalled()
  })

  it("sends an edit on instance A to a client on instance B, and starts B from the same Yjs history", async () => {
    const { a, b, network } = twoInstances()
    const onA = await connect(a)
    const onB = await connect(b)

    expect(network.records.get(pageKey)).toMatchObject({ digest: "v1" })
    expect(paragraphs(onB.doc)).toEqual(["Start"])
    await edit(onA, "From A")
    expect(paragraphs(onB.doc)).toEqual(["Start", "From A"])

    await edit(onB, "From B")
    expect(paragraphs(onA.doc)).toEqual(["Start", "From A", "From B"])
    expect(resetControls(onA, onB)).toEqual([])
    expect(onA.controls[0]).toMatchObject({ type: "session" })
    expect(onB.controls[0]).toMatchObject({ type: "session", epoch: onA.controls[0]!.type === "session" ? onA.controls[0]!.epoch : undefined })
  })

  it.each([[false, false], [true, false], [false, true], [true, true]])("repairs a lost update (later update: %s, failed publish: %s)", async (later, throws) => {
    const { a, b, busA } = twoInstances()
    const [onA, onB] = await connectPair(a, b)
    const publish = busA.publish.bind(busA)
    let lost = false
    vi.spyOn(busA, "publish").mockImplementation(async (message) => {
      if (message.type === "update" && !lost) {
        lost = true
        if (throws) throw new Error("Publish failed")
        return
      }
      await publish(message)
    })
    await edit(onA, "Lost")
    if (later) appendParagraph(onA.doc, "After")
    await flush(later ? 500 : 15_000)
    expect(paragraphs(onB.doc)).toEqual(paragraphs(onA.doc))
    await edit(onB, "Still writable")
    expect(onB.closed).toBeUndefined()
    const newcomer = await connect(b)
    expect(newcomer.closed).toBeUndefined()
    expect(paragraphs(onA.doc)).toContain("Still writable")
  })

  it("does not transfer remote awareness ownership on a stock client's echo", async () => {
    const { a, b } = twoInstances()
    const onA = await a.connect("page")
    const onB = await b.connect("page")
    const watcher = await connect(b)
    const ada = await setAdaPresence(onA, { user: { name: "Ada" }, cursor: 1 })
    sendFrame(onB, awarenessFrame(ada.awareness, onA.doc.clientID))
    await flush()
    ada.set({ user: { name: "Ada" }, cursor: 2 })
    await flush()
    expect(presence(watcher).get(onA.doc.clientID)).toMatchObject({ cursor: 2 })
    onA.close()
    await flush()
    expect(presence(watcher).has(onA.doc.clientID)).toBe(false)
  })

  it("gives an instance that opens a room later the edits of the instances that have it open", async () => {
    const { a, b } = twoInstances()
    const onA = await connect(a)
    await edit(onA, "Unsaved on A")
    const onB = await connect(b)
    expect(paragraphs(onB.doc)).toEqual(["Start", "Unsaved on A"])
  })

  it("seeds one Yjs history when two instances open a new room at the same time", async () => {
    const { a, b } = twoInstances()
    const [onA, onB] = await Promise.all([a.connect("page"), b.connect("page")])
    await flush()
    await edit(onA, "A")
    expect(paragraphs(onB.doc)).toEqual(["Start", "A"])
    expect(paragraphs(onA.doc)).toEqual(["Start", "A"])
  })

  it("saves the edits of both instances without a conflict or a lost update", async () => {
    const { a, b, memory } = twoInstances()
    const [onA, onB] = await connectPair(a, b)
    appendParagraph(onA.doc, "A")
    await edit(onB, "B")

    await flush(3_000)
    const stored = memory.store.get("page")!
    expect(stored.body.split("\n\n").sort()).toEqual(["A", "B", "Start"])
    expect(resetControls(onA, onB)).toEqual([])
    expect(memory.adapter.save).toHaveBeenCalledTimes(1)

    await edit(onB, "After the save", 3_000)
    expect(memory.store.get("page")!.body).toContain("After the save")
    expect(resetControls(onA, onB)).toEqual([])
  })

  it("re-seeds every instance when the stored document changed outside the room", async () => {
    const { a, b, memory } = twoInstances()
    const [onA, onB] = await connectPair(a, b)
    memory.write("page", "Written by an Agent")
    await edit(onA, "Edit", 3_000)

    expect(onA.controls.at(-1)).toMatchObject({ type: "reset", reason: "source-changed" })
    expect(onB.controls.at(-1)).toMatchObject({ type: "reset", reason: "source-changed" })
    const [resetA, resetB] = [onA.controls.at(-1), onB.controls.at(-1)]
    expect(resetA?.type === "reset" && resetB?.type === "reset" && resetA.epoch === resetB.epoch).toBe(true)

    const again = await connect(b, { epoch: resetA?.type === "reset" ? resetA.epoch : undefined })
    expect(paragraphs(again.doc)).toEqual(["Written by an Agent"])
  })

  it("shares presence, and removes it on the other instance when an instance stops", async () => {
    const { a, b, busA } = twoInstances()
    const [onA, onB] = await connectPair(a, b)
    await setAdaPresence(onA, { user: { name: "Ada" } })
    expect(presence(onB).get(onA.doc.clientID)).toEqual({ user: { name: "Ada" } })

    const late = await connect(b)
    expect(presence(late).get(onA.doc.clientID)).toEqual({ user: { name: "Ada" } })

    await busA.close()
    await flush()
    expect(presence(onB).has(onA.doc.clientID)).toBe(false)
  })

  it("expires the presence of an instance that stopped without a goodbye", async () => {
    const { a, b, busA } = twoInstances()
    const [onA, onB] = await connectPair(a, b)
    await setAdaPresence(onA, { user: { name: "Ada" } })
    expect(presence(onB).has(onA.doc.clientID)).toBe(true)

    busA.crash()
    await flush(35_000)
    expect(presence(onB).has(onA.doc.clientID)).toBe(false)
  })

  it("removes presence on the other instance when a peer leaves", async () => {
    const { a, b } = twoInstances()
    const [onA, onB] = await connectPair(a, b)
    await setAdaPresence(onA, { user: { name: "Ada" } })
    onA.close()
    await flush()
    expect(presence(onB).has(onA.doc.clientID)).toBe(false)
  })

  it("lets a client that moved to another instance keep its presence", async () => {
    const { a, b } = twoInstances()
    const [onA, watcher] = await connectPair(a, b)
    await setAdaPresence(onA, { user: { name: "Ada" } })

    const moved = await connect(b, { doc: onA.doc, clientId: true })
    const awareness = new awarenessProtocol.Awareness(onA.doc)
    awareness.setLocalState({ user: { name: "Ada" } })
    awareness.setLocalState({ user: { name: "Ada", moved: true } })
    sendFrame(moved, awarenessFrame(awareness, onA.doc.clientID))
    awareness.destroy()
    await flush()
    expect(moved.closed).toBeUndefined()
    expect(presence(watcher).get(onA.doc.clientID)).toEqual({ user: { name: "Ada", moved: true } })
  })

  it("shows a client that moved to another instance, even when its old claim reaches that instance late", async () => {
    const { a, b, busA } = twoInstances()
    const releaseHeld = holdPublished(busA, message => message.type === "claim")
    const watcher = await a.connect("page")
    const onA = await connect(a, { clientId: true })
    const ada = await setAdaPresence(onA, { user: { name: "Ada" }, n: 1 })
    onA.close()
    const moved = await connect(b, { doc: onA.doc, clientId: true })
    await releaseHeld()
    await flush()
    sendAwarenessStates(moved, ada.awareness, onA.doc.clientID, [{ user: { name: "Ada" }, n: 2 }, { user: { name: "Ada" }, n: 3 }])
    await flush()
    expect(presence(watcher).get(onA.doc.clientID)).toEqual({ user: { name: "Ada" }, n: 3 })
    expect(moved.closed).toBeUndefined()
    moved.close()
    await flush()
    expect(presence(watcher).has(onA.doc.clientID)).toBe(false)
  })

  it("sends the moved client a removal frame when its old claim and removal reach the new instance late", async () => {
    const { a, b, busA } = twoInstances()
    let leaving = false
    const releaseHeld = holdPublished(busA, message => message.type === "claim" || (leaving && message.type === "awareness"))
    await b.connect("page")
    const onA = await connect(a, { clientId: true })
    await setAdaPresence(onA, { user: { name: "Ada" }, n: 1 })
    leaving = true
    onA.close()
    const moved = await connect(b, { doc: onA.doc, clientId: true })
    expect(presence(moved).has(onA.doc.clientID)).toBe(true)
    await releaseHeld()
    await flush()
    expect(presence(moved).has(onA.doc.clientID)).toBe(false)
  })

  it("shows a moved client on a third instance when the old claim and removal arrive after the new claim", async () => {
    const { a, b, busA, memory, network } = twoInstances()
    const busR = network.bus()
    const r = createTestServer(definition(memory.adapter), { handler: { bus: () => busR } })
    const listeners: Array<(message: RealtimeBusMessage) => void | Promise<void>> = []
    const held: RealtimeBusMessage[] = []
    const subscribe = busR.subscribe.bind(busR)
    busR.subscribe = (listener) => {
      listeners.push(listener)
      return subscribe(message => message.instance === busA.instance && (message.type === "claim" || message.type === "awareness") ? void held.push(message) : listener(message))
    }
    const watcher = await r.connect("page")
    const onA = await connect(a, { clientId: true })
    const ada = createClientAwareness(onA)
    ada.set({ user: { name: "Ada" }, n: 1 })
    onA.close()
    const moved = await connect(b, { doc: onA.doc, clientId: true })
    expect(held.map(message => message.type)).toEqual(["claim", "awareness", "awareness"])
    for (const message of [held[0]!, held[2]!]) {
      for (const listener of listeners) await listener(message)
    }
    await flush()
    sendAwarenessStates(moved, ada.awareness, onA.doc.clientID, [{ user: { name: "Ada" }, n: 2 }, { user: { name: "Ada" }, n: 3 }])
    await flush()
    expect(presence(watcher).get(onA.doc.clientID)).toEqual({ user: { name: "Ada" }, n: 3 })
  })

  it("keeps unchanged-clock presence when a client hands off before its old socket closes", async () => {
    const { a, b, memory, network } = twoInstances()
    const c = createTestServer(definition(memory.adapter), { handler: { bus: () => network.bus() } })
    const onC = await c.connect("page")
    const onA = await a.connect("page", { clientId: true })
    const watcher = await connect(b)
    const ada = await setAdaPresence(onA, { user: { name: "Ada" }, cursor: 1 })
    const moved = await b.connect("page", { doc: onA.doc, clientId: true })
    sendFrame(moved, awarenessFrame(ada.awareness, onA.doc.clientID))
    await flush()
    ada.set(null)
    await flush()
    expect(presence(watcher).get(onA.doc.clientID)).toEqual({ user: { name: "Ada" }, cursor: 1 })
    onA.close()
    await flush()
    expect(presence(watcher).get(onA.doc.clientID)).toEqual({ user: { name: "Ada" }, cursor: 1 })
    expect(presence(onC).get(onA.doc.clientID)).toEqual({ user: { name: "Ada" }, cursor: 1 })
    moved.close()
    await flush()
    expect(presence(watcher).has(onA.doc.clientID)).toBe(false)
    expect(presence(onC).has(onA.doc.clientID)).toBe(false)
  })

  it("keeps the remote claim when a reclaim update exceeds the awareness quota", async () => {
    const { a, b, busA } = twoInstances()
    const onA = await a.connect("page", { clientId: true })
    const onB = await connect(b, { doc: onA.doc, clientId: true })
    for (let index = 0; index < 8; index++) {
      const peer = await a.connect("page")
      createClientAwareness(peer).set({ payload: "x".repeat(1000 * 1024) })
      expect(peer.closed).toBeUndefined()
    }
    await flush()
    const publishedBefore = busA.published.length

    await setAdaPresence(onA, { payload: "x".repeat(256 * 1024) })
    expect(onA.closed).toEqual({ code: 4400, reason: "Invalid awareness update." })
    expect(busA.published.slice(publishedBefore).some(message => message.type === "claim")).toBe(false)

    await setAdaPresence(onB, { user: { name: "Ada" } })
    const watcher = await a.connect("page")
    expect(presence(watcher).get(onA.doc.clientID)).toEqual({ user: { name: "Ada" } })
  })

  it("ignores updates from another Yjs history", async () => {
    const { a, b, busA } = twoInstances()
    const onB = await connect(b)
    const foreign = new Y.Doc()
    foreign.getXmlFragment("body").push([new Y.XmlElement("paragraph")])
    await busA.publish({ type: "update", room: pageKey, epoch: "another-epoch", data: Y.encodeStateAsUpdate(foreign) })
    await flush()
    expect(paragraphs(onB.doc)).toEqual(["Start"])
    void a
  })

  it("uses readRoomEpoch and avoids idle awareness broadcast amplification on 10s sync heartbeats", async () => {
    const { a, b, busA, busB, network } = twoInstances()
    let epochReads = 0
    let fullReads = 0
    for (const bus of [busA, busB]) {
      const origRead = bus.readRoom.bind(bus)
      bus.readRoom = async (room) => {
        fullReads++
        return await origRead(room)
      }
      bus.readRoomEpoch = async (room) => {
        epochReads++
        return network.records.get(room)?.epoch
      }
    }
    const [onA, onB] = await connectPair(a, b)
    await setAdaPresence(onA, { user: { name: "Ada" } })
    const awarenessBefore = busA.published.filter(m => m.type === "awareness").length + busB.published.filter(m => m.type === "awareness").length
    fullReads = 0
    epochReads = 0

    await flush(11_000)

    const awarenessAfter = busA.published.filter(m => m.type === "awareness").length + busB.published.filter(m => m.type === "awareness").length
    expect(epochReads).toBeGreaterThan(0)
    expect(fullReads).toBe(0)
    expect(awarenessAfter).toBe(awarenessBefore)
    void onB
  })
})

function controllable(adapter: RealtimeDocumentAdapter) {
  let saveGate: Promise<void> | undefined
  let loadGate: Promise<void> | undefined
  let crashed = false
  const hold = () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    return { gate, release }
  }
  return {
    adapter: {
      kind: "controllable",
      async load(context: RealtimeDocumentContext) {
        const loaded = await adapter.load(context)
        await loadGate
        return loaded
      },
      async save(context: RealtimeDocumentContext, document: RealtimeDocumentSnapshot, options: RealtimeSaveOptions) {
        await saveGate
        if (crashed) throw new Error("This instance stopped.")
        return await adapter.save(context, document, options)
      },
    } satisfies RealtimeDocumentAdapter,
    crash() {
      crashed = true
    },
    holdLoad() {
      const { gate, release } = hold()
      loadGate = gate
      return () => {
        loadGate = undefined
        release()
      }
    },
    holdSave() {
      const { gate, release } = hold()
      saveGate = gate
      return () => {
        saveGate = undefined
        release()
      }
    },
  }
}

function controlledInstances(options: Parameters<typeof createMemoryAdapter>[1] = {}) {
  const network = createMemoryBusNetwork()
  const memory = createMemoryAdapter({ page: { body: "Start" } }, options)
  const [controlA, controlB] = [controllable(memory.adapter), controllable(memory.adapter)]
  const [busA, busB] = [network.bus(), network.bus()]
  const a = createTestServer(definition(controlA.adapter), { handler: { bus: () => busA } })
  const b = createTestServer(definition(controlB.adapter), { handler: { bus: () => busB } })
  return { a, b, busA, controlA, controlB, memory, network }
}

describe("saves across instances", () => {
  it("adopts a no-op save's deletion after the saving room closes", async () => {
    const { a, b, busA, memory } = twoInstances({ definition: { persistence: false } })
    const [onA, onB] = await connectPair(a, b)
    await edit(onA, "Undone")
    dropPublished(busA, message => message.type === "update")
    onA.doc.getXmlFragment("body").delete(1, 1)
    await flush()
    expect((await a.post("page", "save", { state: Y.encodeStateAsUpdate(onA.doc) })).status).toBe(200)
    onA.close()
    await flush()
    expect((await b.post("page", "save", { state: Y.encodeStateAsUpdate(onB.doc) })).status).toBe(200)
    expect(memory.store.get("page")).toMatchObject({ body: "Start", digest: "v1" })
    expect(memory.adapter.save).not.toHaveBeenCalled()
    expect(paragraphs(onB.doc)).toEqual(["Start"])
  })

  it.each([false, true])("restores the current status digest for a clean checkpoint (interrupted: %s)", async (interrupted) => {
    const network = createMemoryBusNetwork()
    const memory = createMemoryAdapter({ page: { body: "Start" } })
    const checkpoint = vi.fn(async (_context: RealtimeDocumentContext, options: { digest: string }) => {
      if (options.digest !== memory.store.get("page")!.digest) throw new Error("Stale checkpoint digest")
      return { id: "checkpoint", createdAt: new Date(), entries: {} }
    })
    const busA = network.bus()
    const [a, b] = [busA, network.bus()].map(bus => createTestServer(definition({ ...memory.adapter, checkpoint }, { history: { checkpoint: true }, persistence: false }), { handler: { bus: () => bus } }))
    const onA = await connect(a!)
    if (interrupted) {
      spyWriteRoom(busA, (record, write) => record.digest === "v2" ? Promise.reject(new Error("Record unavailable")) : write())
    }
    await edit(onA, "Saved")
    expect((await a!.post("page", "save", { state: Y.encodeStateAsUpdate(onA.doc) })).status).toBe(interrupted ? 500 : 200)
    await busA.close()
    const onB = await connect(b!)
    const response = await b!.post("page", "checkpoint", { state: Y.encodeStateAsUpdate(onB.doc) })
    expect(response.status).toBe(200)
    expect(checkpoint).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ digest: "v2" }))
  })

  it.each([false, true])("clears an unfinished save when a retry finds that the edits cancelled out (record failure: %s)", async (recordFailure) => {
    const { a, b, busA, memory, network } = controlledInstances()
    const onA = await connect(a)
    memory.adapter.save.mockImplementationOnce(async () => { throw new Error("Store unavailable") })
    await edit(onA, "Deleted later", 2_100)
    expect(network.records.get(pageKey)).toMatchObject({ digest: "v1", pending: true })
    let failures = 0
    spyWriteRoom(busA, async (record, write) => {
      if (recordFailure && !record.pending && failures < 3) {
        failures++
        throw new Error("Record write failed")
      }
      return await write()
    })

    onA.doc.getXmlFragment("body").delete(1, 1)
    await flush(7_000)
    expect(memory.adapter.save).toHaveBeenCalledTimes(1)
    expect(memory.store.get("page")).toMatchObject({ body: "Start", digest: "v1" })
    onA.close()
    await flush()
    const onB = await b.connect("page")
    await flush(3_000)
    expect(paragraphs(onB.doc)).toEqual(["Start"])
    expect(network.records.get(pageKey)?.pending).not.toBe(true)
    expect(memory.store.get("page")).toMatchObject({ body: "Start", digest: "v1" })
  })

  it.each(["throw", "reject"])("retries the exact normalized record before its next save: %s", async (failure) => {
    const { a, b, busA, memory, network } = controlledInstances({
      normalize: document => ({ ...document, body: document.body.replace("saved by A", "Saved by A") }),
    })
    const [onA, onB] = await connectPair(a, b)
    const epoch = network.records.get(pageKey)!.epoch
    let failures = 0
    spyWriteRoom(busA, async (record, write) => {
      if (record.digest === "v2" && failures < 3) {
        failures++
        if (failure === "reject") return false
        throw new Error("Record write failed")
      }
      return await write()
    })
    await edit(onA, "saved by A", 2_100)
    expect(failures).toBe(3)
    expect(memory.store.get("page")!.body).toBe("Start\n\nSaved by A")
    expect(network.records.get(pageKey)).toMatchObject({ digest: "v1", pending: true })
    await edit(onB, "Typed on B", 6_000)

    expect(memory.store.get("page")!.body).toBe("Start\n\nSaved by A\n\nTyped on B")
    expect(paragraphs(onA.doc)).toEqual(["Start", "Saved by A", "Typed on B"])
    expect(paragraphs(onB.doc)).toEqual(paragraphs(onA.doc))
    expect(resetControls(onA, onB)).toEqual([])
    expect(network.records.get(pageKey)).toMatchObject({ epoch, digest: memory.store.get("page")!.digest })
    expect(network.records.get(pageKey)?.pending).not.toBe(true)
  })

  it.each(["stopped saver", "outside write"])("re-seeds an unmatched pending save after a %s", async (scenario) => {
    const { a, b, busA, controlA, memory, network } = controlledInstances({
      normalize: document => ({ ...document, body: document.body.replace("saved by A", "Saved by A") }),
    })
    const [onA, onB] = await connectPair(a, b)
    const epoch = network.records.get(pageKey)!.epoch
    spyWriteRoom(busA, async (record, write) => {
      if (record.digest === "v2") throw new Error("Record write failed")
      return await write()
    })
    await edit(onA, "saved by A", 2_100)
    if (scenario === "stopped saver") {
      busA.crash()
      controlA.crash()
    }
    else memory.write("page", "Changed outside the room")
    await edit(onB, "Typed on B", 16_000)

    expect(onB.controls.at(-1)).toMatchObject({ type: "reset", reason: "source-changed" })
    expect(onB.closed).toMatchObject({ code: 4409 })
    expect(paragraphs(onB.doc)).toContain("Typed on B")
    const fresh = await connect(b)
    expect(paragraphs(fresh.doc)).toEqual(scenario === "stopped saver" ? ["Start", "Saved by A"] : ["Changed outside the room"])
    expect(network.records.get(pageKey)!.epoch).not.toBe(epoch)
    expect(network.records.get(pageKey)?.pending).not.toBe(true)
  })

  it("keeps an edit that arrived during another instance's save unsaved, so it is saved when that instance crashes", async () => {
    const { a, b, busA, controlA, memory } = controlledInstances()
    const [onA, onB] = await connectPair(a, b)

    const releaseSave = controlA.holdSave()
    await edit(onA, "Edit 1")
    await flush(2_000)
    await edit(onA, "Edit 2")
    expect(paragraphs(onB.doc)).toEqual(["Start", "Edit 1", "Edit 2"])

    releaseSave()
    await settle()
    busA.crash()
    controlA.crash()
    await flush(10_000)

    expect(memory.store.get("page")!.body.split("\n\n")).toEqual(["Start", "Edit 1", "Edit 2"])
  })

  it.each(["throw", "reject", "crash", "open"])("recovers a saved document when the final record write fails: %s", async (failure) => {
    const { a, b, busA, controlA, memory, network } = controlledInstances()
    const [onA, onB] = await connectPair(a, b)
    const epoch = network.records.get(pageKey)!.epoch
    let failed = false
    spyWriteRoom(busA, async (record, write) => {
      if (record.digest === "v2" && (!failed || failure === "crash" || failure === "open")) {
        failed = true
        if (failure === "reject") return false
        throw new Error("Record write failed")
      }
      return await write()
    })
    const release = controlA.holdSave()
    await edit(onA, "Saved by A", 2_100)
    await edit(onB, "Typed on B")
    release()
    await settle()
    if (failure === "crash" || failure === "open") {
      busA.crash()
      controlA.crash()
    }
    if (failure === "open") {
      const c = createTestServer(definition(memory.adapter), { handler: { bus: () => network.bus() } })
      const onC = await connect(c)
      expect(onC.closed).toBeUndefined()
      expect(paragraphs(onC.doc)).toContain("Typed on B")
    }
    await flush(10_000)
    expect(failed).toBe(true)
    expect(memory.store.get("page")!.body).toBe("Start\n\nSaved by A\n\nTyped on B")
    expect(resetControls(onA, onB)).toEqual([])
    expect(network.records.get(pageKey)).toMatchObject({ epoch, digest: memory.store.get("page")!.digest })
  })

  it("restores an unfinished pending save when its instance stops before the adapter writes", async () => {
    const { a, b, busA, controlA, memory, network } = controlledInstances()
    const onA = await connect(a)
    const release = controlA.holdSave()
    await edit(onA, "Pending", 2_100)
    const record = network.records.get(pageKey)!
    expect(record).toMatchObject({ pending: true, digest: "v1" })
    controlA.crash()
    busA.crash()
    release()
    await flush()
    const onB = await b.connect("page")
    await flush(3_000)
    expect(paragraphs(onB.doc)).toEqual(["Start", "Pending"])
    expect(onB.closed).toBeUndefined()
    expect(memory.store.get("page")!.body).toBe("Start\n\nPending")
    expect(network.records.get(pageKey)).toMatchObject({ epoch: record.epoch, digest: "v2" })
  })

  it("does not re-seed when a room opens while another instance saves", async () => {
    const { a, b, controlA, controlB, network } = controlledInstances()
    const onA = await connect(a)
    const epoch = network.records.get(pageKey)!.epoch

    const releaseSave = controlA.holdSave()
    await edit(onA, "Edit", 2_100)
    const releaseLoad = controlB.holdLoad()
    const opening = b.connect("page")
    await flush()
    releaseSave()
    await flush()
    releaseLoad()
    const onB = await opening
    await flush()

    expect(resetControls(onA)).toEqual([])
    expect(network.records.get(pageKey)).toMatchObject({ digest: "v2", epoch })
    expect(paragraphs(onB.doc)).toEqual(["Start", "Edit"])
  })
})

describe("refresh across instances", () => {
  it("does not replace a newer shared record with a load from before another instance's reseed and save", async () => {
    const { a, b, controlB, memory, network } = controlledInstances()
    await connectPair(a, b)

    memory.write("page", "Written by an Agent")
    const releaseLoad = controlB.holdLoad()
    const refreshingB = b.post("page", "refresh")
    await flush()
    const refreshingA = a.post("page", "refresh")
    await flush()
    const writer = await connect(a)
    await edit(writer, "Saved on A", 3_000)

    releaseLoad()
    await Promise.all([refreshingA, refreshingB])
    await flush(5_000)

    const digests = network.writes.map(write => write.digest).filter((digest, index, all) => digest !== all[index - 1])
    expect(digests).toEqual([...new Set(digests)])
    expect(network.records.get(pageKey)!.digest).toBe(memory.store.get("page")!.digest)
  })
})

describe("awareness clocks", () => {
  it("does not throw on a client's first awareness update, or when that client leaves", async () => {
    const memory = createMemoryAdapter({ page: { body: "Start" } })
    const server = createTestServer(definition(memory.adapter))
    const client = await server.connect("page")
    const other = await server.connect("page")
    await flush()

    const awareness = new awarenessProtocol.Awareness(client.doc)
    const frame = awarenessFrame(awareness, client.doc.clientID)
    expect(() => sendFrame(client, frame)).not.toThrow()
    awareness.destroy()
    expect(client.closed).toBeUndefined()

    expect(() => client.close()).not.toThrow()
    await flush()
    expect(other.closed).toBeUndefined()
  })
})
