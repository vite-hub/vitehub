import fc from "fast-check"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import postgres from "postgres"
import { describe, expect, it, vi } from "vitest"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"

import type { RealtimeBus, RealtimeBusMessage, RealtimeBusMessageType, RealtimeRoomRecord } from "../src/bus-protocol.ts"
import type { RealtimeDocumentDefinition } from "../src/types.ts"
import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createRealtimeAwarenessOwners } from "../src/awareness.ts"
import { createPostgresRealtimeBus } from "../src/bus.ts"
import { decodeRealtimeBusMessage, encodeRealtimeBusMessage, realtimeBusMessageTypes } from "../src/bus-protocol.ts"
import { applyRealtimeSyncMessage, encodeSyncStep1, encodeSyncUpdate, realtimeRoomKey } from "../src/internal/server.ts"
import { decodeRealtimeControlPayload, messageAwareness, messageRealtimeControl } from "../src/protocol.ts"
import { createRealtimeHandler } from "../src/internal/server.ts"
import { appendParagraph, awarenessFrame, createClientAwareness, createMemoryAdapter, createMemoryBusNetwork, createStubEditor, createTestServer, paragraphs, presence, registryOf, settle } from "./harness.ts"

vi.hoisted(() => {
  vi.useFakeTimers()
})

const optInRuns = Boolean(process.env.VITEHUB_PROPERTY_RUNS)
const soakTimeout = optInRuns ? 3_600_000 : 60_000

function runsFor(slow: boolean): { numRuns: number, seed: number } {
  const runs = propertyRuns()
  return { ...runs, numRuns: optInRuns || !slow ? runs.numRuns : 15 }
}

async function microtasks(rounds = 20): Promise<void> {
  for (let round = 0; round < rounds; round++) await Promise.resolve()
}

async function release(scheduler: fc.Scheduler): Promise<void> {
  do {
    await scheduler.waitAll()
    await microtasks()
  } while (scheduler.count() > 0)
}

const messageTypes = Object.keys(realtimeBusMessageTypes) as RealtimeBusMessageType[]

const busMessage: fc.Arbitrary<RealtimeBusMessage> = fc.record({
  type: fc.constantFrom(...messageTypes),
  instance: fc.oneof(fc.uuid(), fc.string({ unit: "grapheme", maxLength: 12 })),
  room: fc.oneof(
    fc.tuple(fc.string({ unit: "binary", maxLength: 8 }), fc.string({ unit: "binary", maxLength: 8 })).map(([definition, document]) => realtimeRoomKey(definition, document)),
    fc.string({ unit: "grapheme", maxLength: 12 }),
  ),
  epoch: fc.oneof(fc.uuid(), fc.constant("")),
  data: fc.uint8Array({ maxLength: 64 }),
})

describe("Realtime bus protocol", () => {
  it("decodes every encoded message to the same message", () => {
    fc.assert(fc.property(busMessage, (message) => {
      expect(decodeRealtimeBusMessage(encodeRealtimeBusMessage(message))).toEqual(message)
    }), propertyRuns())
  })

  it("rejects every strict prefix of an encoded message", () => {
    fc.assert(fc.property(busMessage, fc.nat(), (message, cut) => {
      const bytes = encodeRealtimeBusMessage(message)
      expect(decodeRealtimeBusMessage(bytes.subarray(0, cut % bytes.byteLength))).toBeUndefined()
    }), propertyRuns())
  })

  it("never throws on arbitrary bytes, and what it accepts encodes back to the same message", () => {
    const envelope = fc.tuple(fc.constantFrom(0, 1, 2), fc.nat({ max: 9 }), fc.uint8Array({ maxLength: 48 }))
      .map(([version, type, rest]) => Uint8Array.from([version, type, ...rest]))
    fc.assert(fc.property(fc.oneof(fc.uint8Array({ maxLength: 64 }), envelope), (bytes) => {
      const message = decodeRealtimeBusMessage(bytes)
      if (message) expect(decodeRealtimeBusMessage(encodeRealtimeBusMessage(message))).toEqual(message)
    }), propertyRuns())
  })
})

interface FakeListener {
  active: boolean
  channel: string
  onnotify: (payload: string) => void
  pending: string[]
}

function createFakePostgres(scheduler: Pick<fc.Scheduler, "schedule">) {
  const rows = new Map<string, Uint8Array>()
  const listeners = new Set<FakeListener>()
  let nextId = 0
  function result<T extends object>(rows: T[]): T[] & { count: number } {
    return Object.assign(rows, { count: rows.length })
  }
  function run(text: string, values: unknown[]): Array<Record<string, unknown>> & { count: number } {
    if (text.startsWith("select pg_notify(")) {
      const [channel, payload] = values
      for (const listener of listeners) {
        if (listener.channel !== channel || typeof payload !== "string") continue
        listener.pending.push(payload)
        void scheduler.schedule(Promise.resolve(), "notify").then(() => {
          const next = listener.pending.shift()
          if (listener.active && next !== undefined) listener.onnotify(next)
        })
      }
      return result([])
    }
    if (text.startsWith("insert into vitehub_realtime_messages")) {
      const id = String(++nextId)
      rows.set(id, Uint8Array.from(values[0] as Uint8Array))
      return result([{ id }])
    }
    if (text.startsWith("select payload from vitehub_realtime_messages")) return result([{ payload: rows.get(String(values[0])) }])
    return result([])
  }
  const query = (strings: TemplateStringsArray, ...values: unknown[]) => scheduler.schedule(Promise.resolve(), strings[0]!.slice(0, 32)).then(() => run(strings.join("?"), values))
  const transaction = Object.assign(query, {
    savepoint: (task: (inner: typeof query) => Promise<void>) => task(query),
  })
  const sql = Object.assign(
    transaction,
    {
      begin: async <T>(task: (tx: typeof transaction) => Promise<T>) => await task(transaction),
      end: async () => {},
      async listen(channel: string, onnotify: (payload: string) => void, onlisten?: () => void) {
        const listener: FakeListener = { active: true, channel, onnotify, pending: [] }
        listeners.add(listener)
        onlisten?.()
        return {
          async unlisten() {
            listener.active = false
            listeners.delete(listener)
          },
        }
      },
      options: postgres().options,
    },
  )
  return sql
}

type DeliveryCommand =
  | { kind: "publish", from: number, large: boolean }
  | { kind: "deliver", count: number }
  | { kind: "close", bus: number }

const deliveryCommands: fc.Arbitrary<DeliveryCommand[]> = fc.array(fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("publish"), from: fc.nat({ max: 2 }), large: fc.boolean() }), weight: 6 },
  { arbitrary: fc.record({ kind: fc.constant("deliver"), count: fc.integer({ min: 1, max: 6 }) }), weight: 3 },
  fc.record({ kind: fc.constant("close"), bus: fc.nat({ max: 2 }) }),
), { maxLength: 30 })

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

function createStepper() {
  const waiting: Array<{ label: string, resume(): void }> = []
  let free = true
  return {
    hold() {
      free = false
    },
    schedule<T>(value: Promise<T>, label = ""): Promise<T> {
      if (free) return value
      return new Promise<void>(resume => waiting.push({ label, resume })).then(() => value)
    },
    async step(until: (label: string) => boolean = () => false) {
      await settle()
      while (waiting.length && !until(waiting[0]!.label)) {
        waiting.shift()!.resume()
        await settle()
      }
    },
  }
}

describe("Realtime Postgres bus delivery", () => {
  it("drops a large message that a bus was still reading when it closed", async () => {
    const stepper = createStepper()
    const client = createFakePostgres(stepper)
    const [sender, receiver] = await Promise.all([0, 1].map(() => createPostgresRealtimeBus({ client, namespace: "model" })))
    const received: RealtimeBusMessage[] = []
    await receiver!.subscribe(message => void received.push(message))
    stepper.hold()
    const sent = sender!.publish({ type: "frame", room: "room", epoch: "", data: textEncoder.encode("x".repeat(9_000)) })
    await stepper.step(label => label.startsWith("select payload"))
    await receiver!.close()
    await stepper.step()
    await sent
    expect(received).toEqual([])
    await sender!.close()
  })


  it("delivers each message of another instance once and in publish order, and nothing after close", async () => {
    await fc.assert(fc.asyncProperty(fc.scheduler(), deliveryCommands, async (scheduler, commands) => {
      const client = createFakePostgres(scheduler)
      const buses = await scheduler.waitFor(Promise.all([0, 1, 2].map(() => createPostgresRealtimeBus({ client, namespace: "model" }))))
      const published: number[][] = [[], [], []]
      const received: Array<Array<{ from: number, seq: number }>> = [[], [], []]
      const closed = [false, false, false]
      const late: string[] = []
      for (const [index, bus] of buses.entries()) {
        await bus.subscribe((message) => {
          if (closed[index]) late.push(`bus ${index} got a message after close`)
          const { from, seq } = JSON.parse(textDecoder.decode(message.data)) as { from: number, seq: number }
          received[index]!.push({ from, seq })
        })
      }
      const sends: Array<Promise<void>> = []
      for (const command of commands) {
        if (command.kind === "publish") {
          if (closed[command.from]) continue
          const seq = published[command.from]!.length
          published[command.from]!.push(seq)
          const data = textEncoder.encode(JSON.stringify({ from: command.from, seq, pad: command.large ? "x".repeat(6_000) : "" }))
          sends.push(buses[command.from]!.publish({ type: "frame", room: "room", epoch: "", data }))
        }
        else if (command.kind === "deliver") {
          for (let step = 0; step < command.count && scheduler.count() > 0; step++) await scheduler.waitOne()
        }
        else if (!closed[command.bus]) {
          await buses[command.bus]!.close()
          closed[command.bus] = true
        }
      }
      await release(scheduler)
      await scheduler.waitFor(Promise.all(sends))
      await release(scheduler)
      expect(late).toEqual([])
      for (const [to, messages] of received.entries()) {
        for (const from of [0, 1, 2]) {
          const seqs = messages.filter(message => message.from === from).map(message => message.seq)
          if (from === to) expect(seqs).toEqual([])
          else if (closed[to]) expect(seqs).toEqual(published[from]!.slice(0, seqs.length))
          else expect(seqs).toEqual(published[from])
        }
      }
    }), runsFor(false))
  }, soakTimeout)
})

interface Member {
  inboxes: Map<string, RealtimeBusMessage[]>
  instance: string
  listeners: Array<(message: RealtimeBusMessage) => void | Promise<void>>
  resubscribers: Array<() => void>
  up: boolean
}

interface Delivery {
  duplicate: boolean
  reorder: boolean
}

interface ModelBus extends RealtimeBus {
  isUp(): boolean
  toggle(): void
}

function createScheduledBusNetwork(scheduler: fc.Scheduler, delivery: Delivery) {
  const records = new Map<string, RealtimeRoomRecord>()
  const locks = new Map<string, Promise<void>>()
  const members: Member[] = []
  const errors: unknown[] = []

  function receive(member: Member, message: RealtimeBusMessage) {
    if (!member.up) return
    for (const listener of member.listeners) {
      try {
        const result = listener(message)
        if (result) result.catch((error: unknown) => errors.push(error))
      }
      catch (error) {
        errors.push(error)
      }
    }
  }

  function send(from: Member, to: Member, message: RealtimeBusMessage) {
    const label = `${members.indexOf(from)}>${members.indexOf(to)} ${message.type}`
    if (delivery.reorder) {
      void scheduler.schedule(Promise.resolve(), label).then(() => receive(to, message))
      return
    }
    let inbox = to.inboxes.get(from.instance)
    if (!inbox) to.inboxes.set(from.instance, inbox = [])
    inbox.push(message)
    void scheduler.schedule(Promise.resolve(), label).then(() => {
      const next = inbox.shift()
      if (next) receive(to, next)
    })
  }

  function bus(): ModelBus {
    const member: Member = { inboxes: new Map(), instance: crypto.randomUUID(), listeners: [], resubscribers: [], up: true }
    members.push(member)
    const hooks: Array<() => Promise<void>> = []
    return {
      authority: "redis",
      instance: member.instance,
      async publish(message) {
        const sent: RealtimeBusMessage = { ...message, instance: member.instance, data: Uint8Array.from(message.data) }
        for (const to of members) {
          if (to === member) continue
          send(member, to, sent)
          if (delivery.duplicate) send(member, to, sent)
        }
      },
      async subscribe(listener, resubscribed) {
        member.listeners.push(listener)
        if (resubscribed) member.resubscribers.push(resubscribed)
      },
      async readRoom(room) {
        const record = records.get(room)
        return record && { ...record, state: Uint8Array.from(record.state) }
      },
      async writeRoom(room, record, ifEpoch) {
        if ((records.get(room)?.epoch ?? null) !== ifEpoch) return false
        records.set(room, { ...record, state: Uint8Array.from(record.state) })
        return true
      },
      async withRoomLock(room, task) {
        const previous = locks.get(room) ?? Promise.resolve()
        let unlock = () => {}
        const held = new Promise<void>((resolve) => {
          unlock = resolve
        })
        locks.set(room, previous.then(() => held))
        await previous
        try {
          return await task()
        }
        finally {
          unlock()
        }
      },
      onClose(hook) {
        hooks.push(hook)
      },
      async close() {
        for (const hook of hooks) await hook()
        member.up = false
      },
      isUp: () => member.up,
      toggle() {
        member.up = !member.up
        if (member.up) for (const hook of member.resubscribers) hook()
      },
    }
  }

  return { bus, errors }
}

interface Hooks {
  close(peer: object): void
  message(peer: object, message: { uint8Array(): Uint8Array }): void
  open(peer: object): void
  upgrade?(request: Request): Response | void | Promise<Response | void>
}

interface Connection {
  closed?: { code: number, reason: string }
  hooks: Hooks
  instance: number
  peer: object
  serverClosed: boolean
}

interface ModelClient {
  awareness: awarenessProtocol.Awareness
  connection?: Connection
  doc: Y.Doc
  edits: number
  id: number
  unsent: string[]
}

type Channels = Map<string, Set<{ send(data: Uint8Array): void }>>

function sendTo(client: ModelClient, data: Uint8Array) {
  const connection = client.connection
  if (connection && !connection.closed) connection.hooks.message(connection.peer, { uint8Array: () => data })
}

function ownAwareness(client: ModelClient): Uint8Array {
  return awarenessFrame(client.awareness, client.doc.clientID)
}

function createModelClient(id: number): ModelClient {
  const doc = new Y.Doc()
  const client: ModelClient = { awareness: new awarenessProtocol.Awareness(doc), doc, edits: 0, id, unsent: [] }
  client.awareness.setLocalState(null)
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "server") sendTo(client, encodeSyncUpdate(update))
  })
  client.awareness.on("update", ({ added, removed, updated }: { added: number[], removed: number[], updated: number[] }) => {
    if ([...added, ...updated, ...removed].includes(doc.clientID)) sendTo(client, ownAwareness(client))
  })
  return client
}

function receiveFrame(client: ModelClient, connection: Connection, data: Uint8Array | string) {
  if (connection.closed || typeof data === "string") return
  const decoder = decoding.createDecoder(data)
  const type = decoding.readVarUint(decoder)
  if (type === 0) {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    syncProtocol.readSyncMessage(decoder, encoder, client.doc, "server")
    if (encoding.length(encoder) > 1) sendTo(client, encoding.toUint8Array(encoder))
  }
  else if (type === messageAwareness) {
    awarenessProtocol.applyAwarenessUpdate(client.awareness, decoding.readVarUint8Array(decoder), "server")
  }
  else if (type === messageRealtimeControl) {
    const control = decodeRealtimeControlPayload(decoder)
    if (control?.type === "reset") connection.serverClosed = true
  }
}

async function connect(handler: ReturnType<typeof createRealtimeHandler>, channels: Channels, client: ModelClient, instance: number, retry?: () => void): Promise<Connection> {
  const response = await handler.fetch(new Request(`https://example.com/_vitehub/realtime/docs/page?clientId=${client.doc.clientID}`, { headers: { upgrade: "websocket" } })) as Response & { crossws?: Hooks }
  const hooks = response.crossws
  const refusal = await hooks?.upgrade?.(new Request("https://example.com", { headers: { upgrade: "websocket" } }))
  if (!hooks || refusal instanceof Response) throw new Error(`instance ${instance} refused client ${client.id}`)
  const subscriptions = new Set<string>()
  const leave = () => {
    for (const channel of subscriptions) channels.get(channel)?.delete(peer)
    subscriptions.clear()
  }
  const connection: Connection = { hooks, instance, peer: {}, serverClosed: false }
  const peer = {
    id: crypto.randomUUID(),
    close(code: number, reason: string) {
      if (connection.closed) return
      connection.closed = { code, reason }
      leave()
      hooks.close(peer)
      if (code !== 1013 || !retry) {
        connection.serverClosed = true
        return
      }
      forgetOthers(client)
      setTimeout(() => {
        if (client.connection === connection) retry()
      }, 100)
    },
    publish(channel: string, data: Uint8Array) {
      for (const other of channels.get(channel) ?? []) {
        if (other !== peer) other.send(data)
      }
    },
    send(data: Uint8Array | string) {
      receiveFrame(client, connection, data)
    },
    subscribe(channel: string) {
      subscriptions.add(channel)
      let set = channels.get(channel)
      if (!set) channels.set(channel, set = new Set())
      set.add(peer)
    },
    unsubscribe(channel: string) {
      subscriptions.delete(channel)
      channels.get(channel)?.delete(peer)
    },
  }
  connection.peer = peer
  client.connection = connection
  hooks.open(peer)
  sendTo(client, encodeSyncStep1(client.doc))
  if (client.awareness.getLocalState() !== null) sendTo(client, ownAwareness(client))
  return connection
}

function forgetOthers(client: ModelClient) {
  const others = [...client.awareness.getStates().keys()].filter(other => other !== client.doc.clientID)
  awarenessProtocol.removeAwarenessStates(client.awareness, others, "connection")
}

function disconnect(client: ModelClient) {
  const connection = client.connection
  client.connection = undefined
  if (!connection || connection.closed) return
  connection.closed = { code: 1000, reason: "client closed" }
  connection.hooks.close(connection.peer)
  forgetOthers(client)
}

function live(client: ModelClient): boolean {
  return !!client.connection && !client.connection.closed
}

type ServerCommand =
  | { kind: "connect", client: number, instance: number }
  | { kind: "disconnect", client: number }
  | { kind: "edit", client: number }
  | { kind: "presence", client: number, value: number | null }
  | { kind: "deliver", count: number }
  | { kind: "tick", ms: number }
  | { kind: "outage", instance: number }

const instances = 3
const clientSlots = 3

function serverCommands(outages: boolean): fc.Arbitrary<ServerCommand[]> {
  const client = fc.nat({ max: clientSlots - 1 })
  const instance = fc.nat({ max: instances - 1 })
  const start = fc.array(fc.tuple(instance, fc.option(fc.nat({ max: 9 }), { freq: 4 })), { minLength: clientSlots, maxLength: clientSlots })
    .map(placements => placements.flatMap(([at, value], index): ServerCommand[] => [{ kind: "connect", client: index, instance: at }, { kind: "presence", client: index, value }]))
  const steps = fc.array(fc.oneof(
    { arbitrary: fc.record({ kind: fc.constant("connect"), client, instance }), weight: 3 },
    { arbitrary: fc.record({ kind: fc.constant("disconnect"), client }), weight: 1 },
    { arbitrary: fc.record({ kind: fc.constant("edit"), client }), weight: 4 },
    { arbitrary: fc.record({ kind: fc.constant("presence"), client, value: fc.option(fc.nat({ max: 9 }), { freq: 4 }) }), weight: 2 },
    { arbitrary: fc.record({ kind: fc.constant("deliver"), count: fc.integer({ min: 1, max: 8 }) }), weight: 3 },
    { arbitrary: fc.record({ kind: fc.constant("tick"), ms: fc.constantFrom(10, 60, 600) }), weight: 1 },
    { arbitrary: fc.record({ kind: fc.constant("outage"), instance }), weight: outages ? 1 : 0 },
  ), { maxLength: 24 })
  return fc.tuple(start, steps).map(([first, rest]) => [...first, ...rest])
}

function definition(adapter: RealtimeDocumentDefinition["document"]): RealtimeDocumentDefinition {
  return { access: "public", document: adapter, editor: createStubEditor().editor }
}

async function drain(scheduler: fc.Scheduler, ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 500) {
    await release(scheduler)
    await vi.advanceTimersByTimeAsync(500)
  }
  await release(scheduler)
}

function view(client: ModelClient, moved: ReadonlySet<number>): Record<number, unknown> {
  return Object.fromEntries([...client.awareness.getStates()].filter(([id]) => id !== client.doc.clientID && !moved.has(id)).map(([id, state]) => [id, state.n]))
}

function expectConverged(clients: ModelClient[], accepted: ReadonlySet<string>) {
  const [first, ...rest] = clients
  if (!first) return
  const text = paragraphs(first.doc)
  expect(text.toSorted()).toEqual(["Start", ...accepted].toSorted())
  for (const other of rest) {
    expect(paragraphs(other.doc), `client ${other.id} differs from client ${first.id}`).toEqual(text)
    expect(Y.decodeStateVector(Y.encodeStateVector(other.doc))).toEqual(Y.decodeStateVector(Y.encodeStateVector(first.doc)))
  }
}

async function runServerModel(scheduler: fc.Scheduler, delivery: Delivery, commands: ServerCommand[]) {
  const outages = commands.some(command => command.kind === "outage")
  const network = createScheduledBusNetwork(scheduler, delivery)
  const memory = createMemoryAdapter({ page: { body: "Start" } })
  const buses = Array.from({ length: instances }, () => network.bus())
  const servers = buses.map(bus => ({ channels: new Map() as Channels, handler: createRealtimeHandler(registryOf(definition(memory.adapter)) as never, { bus: () => bus }) }))
  const clients = Array.from({ length: clientSlots }, (_, id) => createModelClient(id))
  const accepted = new Set<string>()
  const connections: Connection[] = []
  const failures: unknown[] = []
  const placed = new Map<ModelClient, number>()
  const moved = new Set<number>()
  const open = async (client: ModelClient, instance: number) => {
    if ((placed.get(client) ?? instance) !== instance) moved.add(client.doc.clientID)
    placed.set(client, instance)
    const server = servers[instance]!
    connections.push(await connect(server.handler, server.channels, client, instance, () => {
      open(client, instance).catch((error: unknown) => failures.push(error))
    }))
    for (const edit of client.unsent.splice(0)) accepted.add(edit)
  }
  try {
    for (const command of commands) {
      switch (command.kind) {
        case "connect": {
          const client = clients[command.client]!
          if (live(client)) break
          await open(client, command.instance)
          break
        }
        case "disconnect":
          disconnect(clients[command.client]!)
          break
        case "edit": {
          const client = clients[command.client]!
          const text = `c${client.id}e${++client.edits}`
          appendParagraph(client.doc, text)
          if (live(client)) accepted.add(text)
          else client.unsent.push(text)
          break
        }
        case "presence":
          clients[command.client]!.awareness.setLocalState(command.value === null ? null : { n: command.value })
          break
        case "deliver":
          for (let step = 0; step < command.count && scheduler.count() > 0; step++) await scheduler.waitOne()
          break
        case "tick":
          await vi.advanceTimersByTimeAsync(command.ms)
          break
        case "outage":
          buses[command.instance]!.toggle()
          break
      }
    }
    for (const bus of buses) {
      if (!bus.isUp()) bus.toggle()
    }
    const check = (settled: boolean) => {
      const online = clients.filter(live)
      expect(failures).toEqual([])
      expect(network.errors).toEqual([])
      expect(connections.filter(connection => connection.serverClosed).map(connection => connection.closed)).toEqual([])
      expectConverged(online, accepted)
      for (const client of online) {
        const expected = Object.fromEntries(online.filter(other => other !== client && !moved.has(other.doc.clientID) && other.awareness.getLocalState() !== null).map(other => [other.doc.clientID, other.awareness.getLocalState()!.n]))
        if (settled) expect(view(client, moved), `presence seen by client ${client.id}`).toEqual(expected)
        else expect(expected, `stale presence seen by client ${client.id}`).toMatchObject(view(client, moved))
      }
    }
    await drain(scheduler, 3_000)
    if (!outages && !delivery.reorder) check(false)
    await drain(scheduler, 60_000)
    check(true)
    for (const client of clients) disconnect(client)
    for (const client of clients) client.awareness.destroy()
    await drain(scheduler, 35_000)
    expect(vi.getTimerCount(), "timers left after every client left").toBeLessThanOrEqual(instances)
    const stored = memory.store.get("page")?.body
    const fresh = Array.from({ length: instances }, (_, index) => createModelClient(clientSlots + index))
    for (const [index, client] of fresh.entries()) connections.push(await connect(servers[index]!.handler, servers[index]!.channels, client, index))
    await drain(scheduler, 2_000)
    expectConverged(fresh, accepted)
    expect(stored).toBe(paragraphs(fresh[0]!.doc).join("\n\n"))
    for (const client of fresh) {
      disconnect(client)
      client.awareness.destroy()
    }
  }
  finally {
    for (const client of clients) client.awareness.destroy()
    for (const bus of buses) await bus.close()
    await release(scheduler)
    vi.clearAllTimers()
  }
}

describe("Realtime rooms across instances against one model", () => {
  it("converges documents and presence when the bus keeps per-instance order", async () => {
    await fc.assert(fc.asyncProperty(fc.scheduler(), serverCommands(false), async (scheduler, commands) => {
      await runServerModel(scheduler, { duplicate: false, reorder: false }, commands)
    }), runsFor(true))
  }, soakTimeout)

  it("converges documents, and presence once the room settles, when the bus reorders and repeats messages", async () => {
    await fc.assert(fc.asyncProperty(fc.scheduler(), serverCommands(false), async (scheduler, commands) => {
      await runServerModel(scheduler, { duplicate: true, reorder: true }, commands)
    }), runsFor(true))
  }, soakTimeout)

  it("converges documents and presence after an instance loses its bus subscription for a while", async () => {
    await fc.assert(fc.asyncProperty(fc.scheduler(), serverCommands(true), async (scheduler, commands) => {
      await runServerModel(scheduler, { duplicate: false, reorder: false }, commands)
    }), runsFor(true))
  }, soakTimeout)
})

function awarenessEntry(client: number, clock: number, state: unknown): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 1)
  encoding.writeVarUint(encoder, client)
  encoding.writeVarUint(encoder, clock)
  encoding.writeVarString(encoder, JSON.stringify(state))
  return encoding.toUint8Array(encoder)
}

async function flush(ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) {
    await settle()
    await vi.advanceTimersByTimeAsync(100)
  }
  await settle()
}

describe("Realtime presence counterexamples", () => {
  it("#6252 shows a client that moved to another instance at once, even when its old claim reaches that instance late", async () => {
    const network = createMemoryBusNetwork()
    const memory = createMemoryAdapter({ page: { body: "Start" } })
    const [busA, busB] = [network.bus(), network.bus()]
    const [a, b] = [busA, busB].map(bus => createTestServer(definition(memory.adapter), { handler: { bus: () => bus } }))
    const held: Array<Parameters<RealtimeBus["publish"]>[0]> = []
    const publish = busA.publish.bind(busA)
    vi.spyOn(busA, "publish").mockImplementation(async (message) => {
      if (message.type === "claim") held.push(message)
      else await publish(message)
    })
    const watcher = await a!.connect("page", { clientId: true })
    const doc = new Y.Doc()
    const before = await a!.connect("page", { clientId: true, doc })
    await flush(200)
    before.close()
    const moved = await b!.connect("page", { clientId: true, doc })
    const state = createClientAwareness(moved)
    state.set({ n: 1 })
    await flush(200)
    for (const message of held.splice(0)) await publish(message)
    await flush(200)
    state.set({ n: 2 })
    await flush(200)
    expect(presence(watcher).get(doc.clientID)).toMatchObject({ n: 2 })
    state.awareness.destroy()
  })
})

describe("Realtime awareness owners across instances", () => {
  it("#6253 lets the instance that now holds a client show it after the old instance's claim and removal arrive late", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = new awarenessProtocol.Awareness(new Y.Doc())
    room.setLocalState(null)
    const before = {}
    const after = {}
    owners.apply(room, before, awarenessEntry(1, 2, { n: 1 }), undefined, true)
    owners.claim(room, after, 1, undefined, true)
    owners.claim(room, before, 1, undefined, true)
    owners.apply(room, before, awarenessEntry(1, 2, null), undefined, true)
    owners.apply(room, after, awarenessEntry(1, 3, { n: 2 }), undefined, true)
    owners.apply(room, after, awarenessEntry(1, 4, { n: 3 }), undefined, true)
    expect(room.getStates().get(1)).toEqual({ n: 3 })
    room.destroy()
    room.doc.destroy()
  })
})

describe("Realtime writes while a room waits for bus updates", () => {
  it("accepts a browser edit while the room holds an update from another instance that waits for an earlier one", () => {
    const remote = new Y.Doc()
    const updates: Uint8Array[] = []
    remote.on("update", (update: Uint8Array) => void updates.push(update))
    remote.getText("body").insert(0, "a")
    remote.getText("body").insert(1, "b")
    const room = new Y.Doc()
    Y.applyUpdate(room, updates[1]!)
    expect(room.store.pendingStructs).not.toBeNull()
    const browser = new Y.Doc()
    Y.applyUpdate(browser, Y.encodeStateAsUpdate(room))
    const before = Y.encodeStateVector(browser)
    browser.getText("notes").insert(0, "mine")
    expect(() => applyRealtimeSyncMessage(encodeSyncUpdate(Y.encodeStateAsUpdate(browser, before)), room, "browser")).not.toThrow()
    expect(room.getText("notes").toString()).toBe("mine")
    const gap = Y.encodeStateVector(browser)
    browser.getText("notes").insert(4, "!")
    const skipped = Y.encodeStateVector(browser)
    browser.getText("notes").insert(5, "?")
    expect(() => applyRealtimeSyncMessage(encodeSyncUpdate(Y.encodeStateAsUpdate(browser, skipped)), room, "browser")).toThrow("depends on state")
    applyRealtimeSyncMessage(encodeSyncUpdate(Y.encodeStateAsUpdate(browser, gap)), room, "browser")
    expect(room.getText("notes").toString()).toBe("mine!?")
    Y.applyUpdate(room, updates[0]!)
    expect(room.getText("body").toString()).toBe("ab")
  })

  function remoteUpdates(...changes: ((text: Y.Text) => void)[]) {
    const remote = new Y.Doc()
    const updates: Uint8Array[] = []
    remote.on("update", (update: Uint8Array) => void updates.push(update))
    for (const change of changes) change(remote.getText("body"))
    return updates
  }

  it("accepts a sync reply with a duplicate pending struct and a browser edit", () => {
    const [first, second] = remoteUpdates(text => text.insert(0, "a"), text => text.insert(1, "b"))
    const remote = new Y.Doc()
    Y.applyUpdate(remote, first!)
    Y.applyUpdate(remote, second!)
    const before = Y.encodeStateVector(remote)
    remote.getText("body").insert(2, "c")
    const room = new Y.Doc()
    Y.applyUpdate(room, Y.encodeStateAsUpdate(remote, before))
    const browser = new Y.Doc()
    Y.applyUpdate(browser, Y.encodeStateAsUpdate(room))
    Y.applyUpdate(browser, first!)
    browser.getText("notes").insert(0, "mine")
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    syncProtocol.writeSyncStep2(encoder, browser, Y.encodeStateVector(room))

    applyRealtimeSyncMessage(encoding.toUint8Array(encoder), room, "browser")
    expect(room.getText("notes").toString()).toBe("mine")
    expect(room.getText("body").toString()).toBe("a")
    Y.applyUpdate(room, second!)
    expect(room.getText("body").toString()).toBe("abc")
  })

  it("accepts an update that satisfies only part of a pending delete range", () => {
    const [first, second, remove] = remoteUpdates(text => text.insert(0, "ab"), text => text.insert(2, "c"), text => text.delete(1, 2))
    const room = new Y.Doc()
    Y.applyUpdate(room, remove!)
    const frame = encodeSyncUpdate(first!)

    expect(() => applyRealtimeSyncMessage(frame, room, "browser", { readOnly: true })).toThrow("read-only")
    applyRealtimeSyncMessage(frame, room, "browser")
    expect(room.getText("body").toString()).toBe("a")
    expect(room.store.pendingDs).not.toBeNull()
    Y.applyUpdate(room, second!)
    expect(room.getText("body").toString()).toBe("a")
    expect(room.store.pendingDs).toBeNull()
  })

  it("rejects new pending structs inside a gap but accepts updates that resolve existing structs", () => {
    const updates = remoteUpdates(...["a", "b", "c", "d"].map((char, index) => (text: Y.Text) => text.insert(index, char)))
    const room = new Y.Doc()
    Y.applyUpdate(room, Y.mergeUpdates([updates[1]!, updates[3]!]))
    const gap = encodeSyncUpdate(updates[2]!)

    expect(() => applyRealtimeSyncMessage(gap, room, "browser")).toThrow("depends on state")
    applyRealtimeSyncMessage(encodeSyncUpdate(updates[0]!), room, "browser")
    expect(room.getText("body").toString()).toBe("ab")
    expect(room.store.pendingStructs).not.toBeNull()
    applyRealtimeSyncMessage(gap, room, "browser")
    expect(room.getText("body").toString()).toBe("abcd")
  })

  it.each([true, false])("rejects a later update from another instance while the room waits for an earlier one (readOnly %s)", (readOnly) => {
    const updates = remoteUpdates(text => text.insert(0, "a"), text => text.insert(1, "b"), text => text.insert(2, "c"))
    const room = new Y.Doc()
    Y.applyUpdate(room, updates[1]!)
    expect(() => applyRealtimeSyncMessage(encodeSyncUpdate(updates[2]!), room, "browser", { readOnly })).toThrow("depends on state")
    Y.applyUpdate(room, updates[0]!)
    expect(room.getText("body").toString()).toBe("ab")
  })

  it.each([true, false])("rejects an update that skips a clock while the room waits for an earlier one (readOnly %s)", (readOnly) => {
    const updates = remoteUpdates(...["a", "b", "c", "d"].map((char, index) => (text: Y.Text) => text.insert(index, char)))
    const room = new Y.Doc()
    Y.applyUpdate(room, updates[1]!)
    expect(() => applyRealtimeSyncMessage(encodeSyncUpdate(updates[3]!), room, "browser", { readOnly })).toThrow("depends on state")
    Y.applyUpdate(room, updates[0]!)
    Y.applyUpdate(room, updates[2]!)
    expect(room.getText("body").toString()).toBe("abc")
  })

  it.each([true, false])("rejects a delete of unknown text while the room waits to apply another delete (readOnly %s)", (readOnly) => {
    const updates = remoteUpdates(text => text.insert(0, "abcd"), text => text.delete(0, 1), text => text.delete(2, 1))
    const room = new Y.Doc()
    Y.applyUpdate(room, updates[1]!)
    expect(room.store.pendingDs).not.toBeNull()
    expect(() => applyRealtimeSyncMessage(encodeSyncUpdate(updates[2]!), room, "browser", { readOnly })).toThrow("depends on state")
    Y.applyUpdate(room, updates[0]!)
    expect(room.getText("body").toString()).toBe("bcd")
  })

  it("rejects a browser edit that depends on state the room does not have", () => {
    const browser = new Y.Doc()
    browser.getText("body").insert(0, "a")
    const before = Y.encodeStateVector(browser)
    browser.getText("body").insert(1, "b")
    const room = new Y.Doc()
    expect(() => applyRealtimeSyncMessage(encodeSyncUpdate(Y.encodeStateAsUpdate(browser, before)), room, "browser")).toThrow("depends on state")
    expect(room.getText("body").toString()).toBe("")
  })
})

describe("Realtime rooms that close while a browser connects", () => {
  it("sends later edits from other instances to a browser that opens a room while the room closes", async () => {
    const closed: number[] = []
    for (let ticks = 0; ticks < 80; ticks++) {
      const network = createMemoryBusNetwork()
      const memory = createMemoryAdapter({ page: { body: "Start" } })
      const [a, b] = [network.bus(), network.bus()].map(bus => createTestServer(definition(memory.adapter), { handler: { bus: () => bus } }))
      const watcher = await b!.connect("page")
      const doc = new Y.Doc()
      const first = await a!.connect("page", { doc })
      await flush(200)
      let open!: () => void
      const gate = new Promise<void>(resolve => open = resolve)
      const save = memory.adapter.save.getMockImplementation()!
      memory.adapter.save.mockImplementationOnce(async (...args) => {
        await gate
        return save(...args)
      })
      appendParagraph(doc, "first")
      await flush(200)
      first.close()
      open()
      for (let tick = 0; tick < ticks; tick++) await Promise.resolve()
      const connecting = a!.connect("page", { doc })
      const again = await connecting
      if (again.closed) closed.push(again.closed.code)
      const current = again.closed ? await a!.connect("page", { doc }) : again
      await flush(200)
      appendParagraph(watcher.doc, `later ${ticks}`)
      await flush(200)
      expect(paragraphs(doc)).toEqual(["Start", "first", `later ${ticks}`])
      current.close()
      watcher.close()
      vi.clearAllTimers()
    }
    expect(closed.length).toBeGreaterThan(0)
    expect(new Set(closed)).toEqual(new Set([1013]))
  })
})

describe("Postgres bus message index and bounded retention delete", () => {
  function createRecordingPostgres(options: { indexError?: unknown } = {}) {
    const queries: Array<{ text: string, values: unknown[] }> = []
    let nextId = 0
    const run = async (text: string, values: unknown[]) => {
      queries.push({ text, values })
      if (options.indexError && text.startsWith("select to_regclass")) {
        return Object.assign([{ rooms: true, messages: true }], { count: 1 })
      }
      if (text.startsWith("create index if not exists vitehub_realtime_messages_created_at") && options.indexError) {
        throw options.indexError
      }
      if (text.startsWith("insert into vitehub_realtime_messages")) {
        return Object.assign([{ id: String(++nextId) }], { count: 1 })
      }
      return Object.assign([], { count: 0 })
    }
    const query = (strings: TemplateStringsArray, ...values: unknown[]) => run(strings.join("?"), values)
    const sql = Object.assign(
      query,
      {
        begin: async (task: (transaction: typeof query) => Promise<void>) => {
          let failed: unknown
          const transactionQuery = Object.assign(
            (strings: TemplateStringsArray, ...values: unknown[]) => query(strings, ...values).catch((error: unknown) => {
              failed = error
              throw error
            }),
            { savepoint: (inner: (sql: typeof query) => Promise<void>) => inner(query) },
          )
          await task(transactionQuery)
          if (failed) throw failed
        },
        end: async () => {},
        listen: async () => ({ unlisten: async () => {} }),
        options: postgres().options,
      },
    )
    return { queries, sql }
  }

  it("creates vitehub_realtime_messages_created_at inside a savepoint and bounds retention deletes to 500 rows", async () => {
    const { queries, sql } = createRecordingPostgres()
    const bus = await createPostgresRealtimeBus({ client: sql, namespace: "retention-test" })
    try {
      expect(queries.map(entry => entry.text)).toContain("create index if not exists vitehub_realtime_messages_created_at on vitehub_realtime_messages (created_at)")

      const large = new Uint8Array(9_000).fill(7)
      await bus.publish({ type: "update", room: "docs:a", epoch: "e1", data: large })
      await bus.publish({ type: "update", room: "docs:a", epoch: "e1", data: large })

      const deletes = queries.filter(entry => entry.text.startsWith("delete from vitehub_realtime_messages"))
      expect(deletes).toHaveLength(1)
      expect(deletes[0]!.text).toContain("where id = any(array(select id from vitehub_realtime_messages where created_at < now() - make_interval(secs => ?) limit ?))")
      expect(deletes[0]!.values).toEqual([300, 500])
    }
    finally {
      await bus.close()
    }
  })

  it.each([
    { label: "direct 42501", error: Object.assign(new Error("must be owner of table"), { code: "42501" }) },
    { label: "nested cause 42501", error: new Error("query failed", { cause: Object.assign(new Error("permission denied"), { code: "42501" }) }) },
  ])("tolerates DML-only roles when creating the message index ($label)", async ({ error }) => {
    const { queries, sql } = createRecordingPostgres({ indexError: error })
    const bus = await createPostgresRealtimeBus({ client: sql, namespace: "dml-only" })
    await bus.close()
    expect(queries.some(entry => entry.text.startsWith("create table"))).toBe(false)
    expect(queries.some(entry => entry.text.startsWith("create index"))).toBe(true)
  })

  it("rethrows non-permission errors when creating the message index", async () => {
    const { sql } = createRecordingPostgres({ indexError: Object.assign(new Error("disk full"), { code: "53100" }) })
    await expect(createPostgresRealtimeBus({ client: sql, namespace: "index-error" })).rejects.toThrow("disk full")
  })
})
