import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import type { WebSocketPeer } from "h3"
import { describe, expect, it, vi } from "vitest"
import * as Y from "yjs"

import type { RealtimeAuthorizeContext, RealtimeDocumentDefinition, RealtimePresenceDefinition } from "../src/types.ts"
import { createRoomTargets, durableDocumentTag, durableRoomTag, pendingDurableSocketTags } from "../src/internal/room-targets.ts"
import { localNotifiers } from "../src/request.ts"
import { useRealtime } from "../src/server.ts"
import { FakeSql, appendParagraph, createClientAwareness, createMemoryAdapter, createMemoryBusNetwork, createStubEditor, createTestServer, paragraphs, presence, settle } from "./harness.ts"
import { useFakeTimers } from "./support/browser.ts"

async function reseeded(definition: string, id: string): Promise<boolean | string> {
  const [error, data] = await useRealtime(definition).room(id).refresh()
  return error ? error.code : data.reseeded
}


const runtime = vi.hoisted(() => ({ available: true, routeBase: "/portal" }))
vi.mock("#vitehub/realtime/availability", () => ({ default: runtime }))

function presenceDefinition() {
  return { authorize: vi.fn((_context: RealtimeAuthorizeContext) => true), document: false } satisfies RealtimePresenceDefinition
}

function userPresenceDefinition(extra?: { awareness?: false }) {
  return {
    ...presenceDefinition(),
    ...extra,
    scope: "user" as const,
    identify: ({ request }: { request: Request }) => ({ id: request.headers.get("x-person")! }),
  } satisfies RealtimePresenceDefinition
}

async function withIsolatedNotifiers(run: () => Promise<void>) {
  const registrations = [...localNotifiers()]
  localNotifiers().clear()
  try {
    await run()
  }
  finally {
    for (const registration of registrations) localNotifiers().add(registration)
  }
}

const userTopic = (user: string | null) => `vitehub:realtime:${JSON.stringify(["docs", "page", user === null ? "anonymous" : `user:${user}`])}`

function hibernatedSocket(user: string | null, id = user ?? "anonymous") {
  return {
    deserializeAttachment: () => ({ i: id, t: new Set([userTopic(user)]) }),
    send: vi.fn(),
    close: vi.fn(),
  }
}

function createDurableServer(
  definition: RealtimePresenceDefinition | RealtimeDocumentDefinition,
  options: { context?: Record<string, unknown>, onFetch?: (request: Request) => Promise<Response> | undefined } = {},
) {
  const sql = new FakeSql()
  const server = createTestServer(definition, { durable: sql })
  const context = { ...options.context, storage: { sql: sql.carrier } }
  const inside = (request: Request) => {
    Object.assign(request, { runtime: { cloudflare: { env: {}, context } } })
    return server.handler.fetch(request)
  }
  const fetch = vi.fn((request: Request) => options.onFetch?.(request) ?? inside(new Request(request.url, request)))
  const durableObjects = { idFromName: (name: string) => name, get: () => ({ fetch }) }
  return {
    fetch,
    inside,
    run: <T>(fn: () => T) => runWithActiveCloudflareEnv({ $DurableObject: durableObjects }, fn),
    server,
  }
}

function crosswsOf(response: Response) {
  return (response as Response & { crossws: { message(peer: object, message: { uint8Array(): Uint8Array }): void } }).crossws
}

describe("rooms of a definition without a document", () => {
  it("shares presence, asks only for read access, and has no document to save or refresh", async () => {
    const definition = presenceDefinition()
    const server = createTestServer(definition)
    const ada = await server.connect("drops/abc")
    const grace = await server.connect("drops/abc")
    await settle()
    expect(ada.closed).toBeUndefined()

    createClientAwareness(ada).set({ user: { name: "Ada" } })
    await settle()

    expect(presence(grace).get(ada.doc.clientID)).toEqual({ user: { name: "Ada" } })
    expect(ada.controls).toEqual([])
    expect(definition.authorize.mock.calls.map(([context]) => [context.documentId, context.mode])).toEqual([["drops/abc", "read"], ["drops/abc", "read"]])
    for (const action of ["save", "refresh", "checkpoint"] as const) {
      expect((await server.post("drops/abc", action, { state: Y.encodeStateAsUpdate(new Y.Doc()) })).status).toBe(404)
    }
    expect(await reseeded("docs", "drops/abc")).toBe(false)
  })

  it("closes a client that sends a document update", async () => {
    const client = await createTestServer(presenceDefinition()).connect("drops/abc")
    await settle()
    appendParagraph(client.doc, "Edit")
    await settle()

    expect(client.closed).toEqual({ code: 4400, reason: "This Realtime Definition has no document." })
  })

  it("keeps nothing in Durable Object storage", async () => {
    const sql = new FakeSql()
    const server = createTestServer(presenceDefinition(), { durable: sql })
    const ada = await server.connect("drops/abc")
    const grace = await server.connect("drops/abc")
    await settle()
    expect(ada.closed).toBeUndefined()

    createClientAwareness(ada).set({ user: { name: "Ada" } })
    await settle()
    expect(presence(grace).get(ada.doc.clientID)).toEqual({ user: { name: "Ada" } })
    ada.close()
    grace.close()

    expect(sql.exec).not.toHaveBeenCalled()
  })

  it("shares presence across instances without a room record", async () => {
    const network = createMemoryBusNetwork()
    const a = createTestServer(presenceDefinition(), { handler: { bus: () => network.bus() } })
    const b = createTestServer(presenceDefinition(), { handler: { bus: () => network.bus() } })
    const onA = await a.connect("drops/abc")
    const onB = await b.connect("drops/abc")
    await settle()
    expect(onA.closed).toBeUndefined()

    createClientAwareness(onA).set({ user: { name: "Ada" } })
    await settle()

    expect(presence(onB).get(onA.doc.clientID)).toEqual({ user: { name: "Ada" } })
    expect(network.writes).toEqual([])
    onA.close()
    await settle()
    expect(presence(onB).has(onA.doc.clientID)).toBe(false)
  })

  it("sends a server notice to every browser in the room, and to no other room", async () => {
    const server = createTestServer(presenceDefinition())
    const ada = await server.connect("drops/abc")
    const grace = await server.connect("drops/abc")
    const elsewhere = await server.connect("drops/other")
    await settle()

    await useRealtime("docs").room("drops/abc").notify({ type: "threads" })

    expect(ada.notices).toEqual([{ type: "threads" }])
    expect(grace.notices).toEqual([{ type: "threads" }])
    expect(elsewhere.notices).toEqual([])
    expect(ada.closed).toBeUndefined()
  })

  it("publishes from a writer with no local sockets or prior Realtime requests", async () => {
    const network = createMemoryBusNetwork()
    const reader = createTestServer(presenceDefinition(), { handler: { bus: () => network.bus() } })
    const page = await reader.connect("drops/abc")
    await settle()

    await withIsolatedNotifiers(async () => {
      const writer = createTestServer(presenceDefinition(), { handler: { bus: () => network.bus() } })
      await useRealtime("docs").room("drops/abc").notify("changed")
      expect(writer.handler).toBeDefined()
    })
    await settle()

    expect(page.notices).toEqual(["changed"])
  })

  it("sends notices without sharing awareness in a notice-only room", async () => {
    const server = createTestServer({ ...presenceDefinition(), awareness: false })
    const ada = await server.connect("drops/abc")
    const grace = await server.connect("drops/abc?notices=1")
    createClientAwareness(ada).set({ user: { name: "Ada" } })
    await settle()

    await useRealtime("docs").room("drops/abc").notify("changed")

    expect(presence(grace).has(ada.doc.clientID)).toBe(false)
    expect(grace.notices).toEqual(["changed"])
  })

  it("refuses notice subscriptions to request rooms without restricting ordinary clients", async () => {
    const server = createTestServer({ ...presenceDefinition(), requests: true })
    const subscriber = await server.connect("drops/abc?notices=1")
    const client = await server.connect("drops/abc")

    expect(subscriber.closed).toEqual({ code: 400, reason: "rejected" })
    expect(client.closed).toBeUndefined()
    client.close()
  })

  it("reaches the Durable Object below the app base for every room call", async () => {
    const durable = createDurableServer(presenceDefinition(), {
      onFetch: request => new URL(request.url).pathname.startsWith("/portal/_vitehub/realtime/") ? undefined : Promise.resolve(new Response(null, { status: 404 })),
    })
    const page = await durable.server.connect("drops/abc")
    await settle()

    const room = useRealtime("docs").room("drops/abc")
    await durable.run(() => room.notify({ type: "threads" }))

    expect(page.notices).toEqual([{ type: "threads" }])
    await expect(durable.run(() => room.people())).resolves.toEqual([undefined, []])
    await expect(durable.run(() => room.refresh())).resolves.toEqual([undefined, { reseeded: false }])
    const [requestError] = await durable.run(() => room.request({}, { wait: "0ms" }))
    expect(requestError?.code).toBe("REALTIME_ROOM_REQUESTS_OFF")
  })

  it("refuses a client request that names the internal headers in the Durable Object, and still takes the server's own calls", async () => {
    const durable = createDurableServer(presenceDefinition())
    const page = await durable.server.connect("drops/abc")
    await settle()
    const forged = (origin: string, headers: Record<string, string>) => durable.inside(new Request(`${origin}/portal/_vitehub/realtime/docs/drops/abc?notice=1`, {
      method: "POST",
      headers: { "content-type": "application/json", "upgrade": "websocket", ...headers },
      body: JSON.stringify({ body: { type: "forged" } }),
    }))

    for (const origin of ["https://app.example.com", "https://vitehub.internal"]) {
      expect((await forged(origin, { "x-vitehub-realtime-request": "1" })).status).toBe(403)
      expect((await forged(origin, { "x-vitehub-realtime-refresh": "1" })).status).toBe(403)
    }
    const noUpgrade = new Request("https://app.example.com/portal/_vitehub/realtime/docs/drops/abc?notice=1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-vitehub-realtime-request": "1" },
      body: JSON.stringify({ body: { type: "forged" } }),
    })
    expect((await durable.inside(noUpgrade)).status).toBe(403)
    await settle()
    expect(page.notices).toEqual([])

    await expect(durable.run(() => useRealtime("docs").room("drops/abc").notify({ type: "threads" }))).resolves.toEqual([undefined, { delivered: 1 }])
    expect(page.notices).toEqual([{ type: "threads" }])
  })

  it("notifies only the listed user rooms on Node", async () => {
    const server = createTestServer(userPresenceDefinition())
    const [ada, grace, bob] = await Promise.all(["ada", "grace", "bob"].map(user => server.connect("page", { headers: { "x-person": user } })))
    await settle()

    await useRealtime("docs").room("page").notify("changed", { users: ["ada", "grace", "ada"] })

    expect(ada!.notices).toEqual(["changed"])
    expect(grace!.notices).toEqual(["changed"])
    expect(bob!.notices).toEqual([])
  })

  it("counts the open connections of a room and of each user scope, notice-only clients included", async () => {
    const server = createTestServer(userPresenceDefinition({ awareness: false }))
    const ada = await server.connect("counted?notices=1", { headers: { "x-person": "ada" } })
    await server.connect("counted?notices=1", { headers: { "x-person": "ada" } })
    await server.connect("counted?notices=1", { headers: { "x-person": "grace" } })
    await settle()

    await server.connect("elsewhere?notices=1", { headers: { "x-person": "bob" } })
    const room = useRealtime("docs").room("counted")
    expect(await room.connectedUsers()).toEqual([undefined, ["ada", "grace"]])
    expect(await useRealtime("docs").room("counted", { user: "ada" }).connectedUsers()).toEqual([undefined, ["ada"]])
    expect(await useRealtime("docs").room("counted", { user: "ada" }).connections()).toEqual([undefined, 2])
    expect(await useRealtime("docs").room("counted", { user: "grace" }).connections()).toEqual([undefined, 1])
    expect(await useRealtime("docs").room("counted", { user: "bob" }).connections()).toEqual([undefined, 0])
    expect(await useRealtime("docs").room("counted", { user: "ada" }).people()).toEqual([undefined, []])

    ada.close()
    await settle()
    expect(await useRealtime("docs").room("counted", { user: "ada" }).connections()).toEqual([undefined, 1])
  })

  it.each(["tagged", "untagged", "changed room"])("handles CrossWS hook resolution on open (%s)", async (scenario) => {
    const tagged = scenario !== "untagged"
    let user = "ada"
    const getWebSockets = vi.fn((_tag?: string) => [] as ReturnType<typeof hibernatedSocket>[])
    const durable = createDurableServer({ ...userPresenceDefinition({ awareness: false }), identify: () => ({ id: user }) }, {
      context: { getWebSockets, getTags: () => [] },
    })
    const count = () => durable.run(() => useRealtime("docs").room("page", { user: "ada" }).connections())
    await count()
    expect(getWebSockets).toHaveBeenCalledWith()
    getWebSockets.mockClear()

    const request = new Request("https://example.com/_vitehub/realtime/docs/page", { headers: { upgrade: "websocket" } })
    const resolve = async () => (await durable.inside(request) as Response & {
      crossws: { upgrade(request: Request): void, open(peer: object): void }
    }).crossws
    const pending = pendingDurableSocketTags()
    const hooks = await resolve()
    hooks.upgrade(request)
    expect(pending.has(request)).toBe(true)
    if (tagged) pending.delete(request)
    if (scenario === "changed room") user = "grace"
    const opened = await resolve()
    expect(pending.has(request)).toBe(!tagged)
    const peer = { request, id: "live", subscribe: vi.fn(), send: vi.fn(), close: vi.fn() }
    opened.open(peer)
    if (scenario === "changed room") {
      expect(peer.close).toHaveBeenCalledWith(1013, expect.any(String))
      expect(peer.subscribe).not.toHaveBeenCalled()
      return
    }
    expect(peer.subscribe).toHaveBeenCalled()
    expect(pending.has(request)).toBe(false)
    await count()
    expect(getWebSockets.mock.calls.some(args => args.length === 0)).toBe(!tagged)
  })

  it("counts the sockets that stayed open while the Durable Object hibernated", async () => {
    const sockets = ["ada", "ada", "grace", null].map((id, index) => hibernatedSocket(id, `${id}-${index}`))
    const durable = createDurableServer({ ...presenceDefinition(), scope: "user" }, { context: { getWebSockets: () => sockets } })

    const count = (user: string) => durable.run(() => useRealtime("docs").room("page", { user }).connections())

    expect(await durable.run(() => useRealtime("docs").room("page").connectedUsers())).toEqual([undefined, ["ada", "grace", null]])
    expect(await count("ada")).toEqual([undefined, 2])
    expect(await count("grace")).toEqual([undefined, 1])
    expect(await count("bob")).toEqual([undefined, 0])
    expect(sockets.every(socket => socket.send.mock.calls.length === 0)).toBe(true)
  })

  it("counts only the sockets seen in the last 45 seconds", async () => {
    useFakeTimers({ toFake: ["Date"] })
    const server = createTestServer({ ...presenceDefinition(), awareness: false })
    const live = await server.connect("alive?notices=1")
    await server.connect("alive?notices=1")
    await settle()
    vi.setSystemTime(Date.now() + 30_000)
    crosswsOf(live.response).message(live.peer, { uint8Array: () => new TextEncoder().encode("ping") })
    expect(await useRealtime("docs").room("alive").connections()).toEqual([undefined, 2])

    vi.setSystemTime(Date.now() + 20_000)
    expect(await useRealtime("docs").room("alive").connections()).toEqual([undefined, 1])
  })

  it("counts only the Durable Object sockets that pinged or sent a message in the last 45 seconds", async () => {
    useFakeTimers({ toFake: ["Date"] })
    const topics = new Set([userTopic("ada")])
    const socket = (id: string, pinged: number | null) => {
      let attachment: unknown = { i: id, t: topics }
      return { pinged, deserializeAttachment: () => attachment, serializeAttachment: (value: unknown) => { attachment = value }, send: vi.fn() }
    }
    const now = Date.now()
    const sockets = [socket("pinging", now - 10_000), socket("silent", now - 60_000), socket("new", null)]
    const durable = createDurableServer({ ...presenceDefinition(), scope: "user" }, {
      context: {
        getWebSockets: () => sockets,
        getWebSocketAutoResponseTimestamp: (ws: (typeof sockets)[number]) => ws.pinged === null ? null : new Date(ws.pinged),
      },
    })
    const count = () => durable.run(() => useRealtime("docs").room("page", { user: "ada" }).connections())

    expect(await count()).toEqual([undefined, 2])
    vi.setSystemTime(now + 40_000)
    sockets[0]!.pinged = now + 30_000
    expect(await count()).toEqual([undefined, 2])
    vi.setSystemTime(now + 50_000)
    expect(await count()).toEqual([undefined, 1])

    crosswsOf((await durable.server.connect("page")).response).message({ id: "silent", send: vi.fn() }, { uint8Array: () => new Uint8Array([0]) })
    expect(await count()).toEqual([undefined, 2])

    vi.setSystemTime(now + 100_000)
    expect(await count()).toEqual([undefined, 0])
    expect(await durable.run(() => useRealtime("docs").room("page").connectedUsers())).toEqual([undefined, []])
    const restored = crosswsOf(await durable.inside(new Request("https://example.com/_vitehub/realtime/docs/page")))
    restored.message({ id: "silent", send: vi.fn() }, { uint8Array: () => new Uint8Array([0]) })
    expect(await count()).toEqual([undefined, 1])
  })

  it("closes the sockets of the listed user rooms and leaves the others open", async () => {
    const server = createTestServer(userPresenceDefinition({ awareness: false }))
    const [ada, adaAgain, grace, bob] = await Promise.all(["ada", "ada", "grace", "bob"].map(user => server.connect("closing?notices=1", { headers: { "x-person": user } })))
    await settle()

    await expect(useRealtime("docs").room("closing").close({ users: ["ada", "grace"] })).resolves.toEqual([undefined, { closed: 3 }])

    for (const client of [ada!, adaAgain!, grace!]) expect(client.closed).toEqual({ code: 4401, reason: "The server closed this room." })
    expect(bob!.closed).toBeUndefined()
    expect(await useRealtime("docs").room("closing").connectedUsers()).toEqual([undefined, ["bob"]])
    expect(await useRealtime("docs").room("closing", { user: "ada" }).connections()).toEqual([undefined, 0])
    await useRealtime("docs").room("closing").notify("changed", { users: ["ada", "bob"] })
    expect(ada!.notices).toEqual([])
    expect(bob!.notices).toEqual(["changed"])
  })

  it("closes the sockets of a user room in the Durable Object", async () => {
    const sockets = ["ada", "grace"].map(id => hibernatedSocket(id))
    const durable = createDurableServer({ ...presenceDefinition(), scope: "user" }, { context: { getWebSockets: () => sockets } })

    await expect(durable.run(() => useRealtime("docs").room("page", { user: "ada" }).close())).resolves.toEqual([undefined, { closed: 1 }])
    expect(sockets[0]!.close).toHaveBeenCalledWith(4401, "The server closed this room.")
    expect(sockets[1]!.close).not.toHaveBeenCalled()
  })

  it("delivers a list of user rooms in one Durable Object call and one scan of its sockets", async () => {
    const sockets = ["ada", "grace", "bob"].map(id => hibernatedSocket(id))
    const getWebSockets = vi.fn(() => sockets)
    const durable = createDurableServer({ ...presenceDefinition(), scope: "user" }, { context: { getWebSockets } })

    await durable.run(() => useRealtime("docs").room("page").notify("changed", { users: ["ada", "grace", "ada"] }))

    expect(durable.fetch).toHaveBeenCalledTimes(1)
    expect(getWebSockets).toHaveBeenCalledTimes(1)
    expect(sockets.map(socket => socket.send.mock.calls.length)).toEqual([1, 1, 0])
  })

  it("filters Durable Object sockets by room and document tags and caches deserialized attachments", () => {
    const encoder = new TextEncoder()
    const longAscii = JSON.stringify(["docs", `${"a".repeat(300)}.md`])
    const longUnicode = JSON.stringify(["docs", `${"🌊".repeat(80)}.md`])
    expect(encoder.encode(durableRoomTag(longAscii)).byteLength).toBeLessThanOrEqual(256)
    expect(encoder.encode(durableRoomTag(longUnicode)).byteLength).toBeLessThanOrEqual(256)
    expect(encoder.encode(durableDocumentTag("docs", "🌊".repeat(80))).byteLength).toBeLessThanOrEqual(256)
    expect(durableRoomTag(longAscii)).toBe(durableRoomTag(longAscii))
    expect(durableRoomTag(longAscii)).not.toBe(durableRoomTag(longUnicode))

    const { connectedUsers, durableTargets } = createRoomTargets(new Map(), new Map())
    let deserializeCalls = 0
    type MockDurableSocket = {
      deserializeAttachment: () => unknown
      send: (data: Uint8Array) => void
      close: (code: number, reason: string) => void
    }
    const allSockets: MockDurableSocket[] = []
    const byTag = new Map<string, MockDurableSocket[]>()
    const socketTags = new WeakMap<object, string[]>()

    for (let roomIndex = 0; roomIndex < 100; roomIndex++) {
      const documentId = `room-${roomIndex}`
      const docTag = durableDocumentTag("docs", documentId)
      for (let userIndex = 0; userIndex < 5; userIndex++) {
        const user = `u-${userIndex}`
        const key = JSON.stringify(["docs", documentId, `user:${user}`])
        const roomTag = durableRoomTag(key)
        const topic = `vitehub:realtime:${key}`
        const socket: MockDurableSocket = {
          deserializeAttachment: () => {
            deserializeCalls++
            return { i: `${roomIndex}-${userIndex}`, s: Date.now(), t: new Set([topic]) }
          },
          send: vi.fn<(data: Uint8Array) => void>(),
          close: vi.fn<(code: number, reason: string) => void>(),
        }
        const tags = [roomTag, docTag]
        socketTags.set(socket, tags)
        allSockets.push(socket)
        for (const tag of tags) {
          const list = byTag.get(tag) ?? []
          list.push(socket)
          byTag.set(tag, list)
        }
      }
    }

    const getWebSockets = vi.fn((tag?: string) => tag ? (byTag.get(tag) ?? []) : allSockets)
    const durable = {
      getWebSockets,
      getTags: (ws: object) => socketTags.get(ws) ?? [],
    }

    const targetKey = JSON.stringify(["docs", "room-42", "user:u-3"])
    for (let i = 0; i < 50; i++) {
      const matches = durableTargets([targetKey], durable)
      expect(matches).toHaveLength(1)
      expect(matches[0]!.id).toBe("42-3")
    }
    expect(deserializeCalls).toBe(1)

    const multi = durableTargets(
      [JSON.stringify(["docs", "room-42", "user:u-1"]), JSON.stringify(["docs", "room-42", "user:u-4"])],
      durable,
      durableDocumentTag("docs", "room-42"),
    )
    expect(multi.map(target => target.id)).toEqual(["42-1", "42-4"])
    expect(deserializeCalls).toBe(5)

    expect(connectedUsers("docs", "room-42", undefined, durable)).toEqual(["u-0", "u-1", "u-2", "u-3", "u-4"])
    expect(connectedUsers("docs", "room-42", "u-2", durable)).toEqual(["u-2"])
    expect(deserializeCalls).toBe(5)
  })

  it("falls back safely for legacy untagged realtime sockets while ignoring unrelated untagged sockets", () => {
    const { durableTargets, invalidateSocketScan } = createRoomTargets(new Map(), new Map())
    const key = JSON.stringify(["docs", "page", "user:ada"])
    const roomTag = durableRoomTag(key)
    const socket = (id: string, topic: string) => ({
      deserializeAttachment: vi.fn(() => ({ i: id, t: new Set([topic]) })),
      send: vi.fn<(data: Uint8Array) => void>(),
      close: vi.fn<(code: number, reason: string) => void>(),
    })
    const tagged = socket("tagged", `vitehub:realtime:${key}`)
    const legacy = socket("legacy", `vitehub:realtime:${key}`)
    const unrelated = socket("other", "app:chat:lobby")

    const active: typeof tagged[] = []
    const tags = new WeakMap<object, string[]>([[tagged, [roomTag]], [legacy, []], [unrelated, []]])
    const getWebSockets = vi.fn((tag?: string) => tag ? active.filter(ws => (tags.get(ws) ?? []).includes(tag)) : active)
    const durable = { getWebSockets, getTags: (ws: object) => tags.get(ws) ?? [] }

    expect(durableTargets([key], durable)).toEqual([])
    active.push(tagged, legacy, unrelated)
    expect(durableTargets([key], { getWebSockets }).map(target => target.id)).toEqual(["tagged", "legacy"])
    invalidateSocketScan()
    expect(durableTargets([key], durable).map(target => target.id)).toEqual(["tagged", "legacy"])

    active.splice(active.indexOf(legacy), 1)
    getWebSockets.mockClear()
    expect(durableTargets([key], durable).map(target => target.id)).toEqual(["tagged"])
    getWebSockets.mockClear()
    expect(durableTargets([key], durable).map(target => target.id)).toEqual(["tagged"])
    expect(getWebSockets).toHaveBeenCalledExactlyOnceWith(roomTag)
  })

  it("caches deserializeAttachment across calls even when a mock Durable Object ignores tags", () => {
    const { durableTargets } = createRoomTargets(new Map(), new Map())
    const key = JSON.stringify(["docs", "page", "user:ada"])
    const sockets = Array.from({ length: 10 }, (_, index) => ({
      deserializeAttachment: vi.fn(() => ({ i: `p-${index}`, t: new Set([index === 0 ? `vitehub:realtime:${key}` : `vitehub:realtime:other-${index}`]) })),
      send: vi.fn<(data: Uint8Array) => void>(),
      close: vi.fn<(code: number, reason: string) => void>(),
    }))
    const durable = { getWebSockets: () => sockets }

    for (let i = 0; i < 20; i++) {
      expect(durableTargets([key], durable)).toHaveLength(1)
    }
    expect(sockets.every(socket => socket.deserializeAttachment.mock.calls.length === 1)).toBe(true)
  })

  it("indexes open rooms and durable sockets by document and removes entries on room cleanup", () => {
    const now = Date.now()
    const openRooms = new Map<string, { peers: Set<WebSocketPeer> }>()
    const peerSeen = new Map<string, number>()
    const { connectedUsers, indexOpenRoom, unindexOpenRoom } = createRoomTargets(openRooms, peerSeen)

    for (let i = 0; i < 200; i++) {
      const key = JSON.stringify(["docs", `doc-${i}`, `user:u-${i}`])
      const peer = { id: `p-${i}` } as WebSocketPeer
      openRooms.set(key, { peers: new Set([peer]) })
      peerSeen.set(peer.id, now)
      indexOpenRoom(key)
    }
    expect(connectedUsers("docs", "doc-42", undefined)).toEqual(["u-42"])
    expect(connectedUsers("docs", "doc-42", "u-42")).toEqual(["u-42"])

    const removedKey = JSON.stringify(["docs", "doc-42", "user:u-42"])
    openRooms.delete(removedKey)
    unindexOpenRoom(removedKey)
    expect(connectedUsers("docs", "doc-42", undefined)).toEqual([])

    const active = [
      {
        deserializeAttachment: () => ({ i: "d-1", s: now, t: new Set([`vitehub:realtime:${removedKey}`]) }),
        send: vi.fn<(data: Uint8Array) => void>(),
        close: vi.fn<(code: number, reason: string) => void>(),
      },
      {
        deserializeAttachment: () => ({ i: "d-2", s: now, t: new Set([`vitehub:realtime:${JSON.stringify(["docs", "other", "user:bob"])}`]) }),
        send: vi.fn<(data: Uint8Array) => void>(),
        close: vi.fn<(code: number, reason: string) => void>(),
      },
    ]
    const durable = { getWebSockets: () => active }
    expect(connectedUsers("docs", "doc-42", undefined, durable)).toEqual(["u-42"])
    active.splice(0, 1)
    expect(connectedUsers("docs", "doc-42", undefined, durable)).toEqual([])
    expect(connectedUsers("docs", "other", undefined, durable)).toEqual(["bob"])
  })
})

function documentDefinition(memory = createMemoryAdapter({ page: { body: "Start" } })) {
  const load = vi.spyOn(memory.adapter, "load")
  const definition = {
    authorize: vi.fn((_context: RealtimeAuthorizeContext) => true),
    document: memory.adapter,
    editor: createStubEditor().editor,
  } satisfies RealtimeDocumentDefinition
  return { definition, load }
}

describe("notices to rooms of a document definition", () => {
  it("reach every browser in the room without a re-seed or a new authorize", async () => {
    const { definition, load } = documentDefinition()
    const server = createTestServer(definition)
    const ada = await server.connect("page")
    const grace = await server.connect("page")
    const elsewhere = await server.connect("other")
    await settle()
    const authorized = definition.authorize.mock.calls.length
    const loaded = load.mock.calls.length
    const controls = [...ada.controls]

    await useRealtime("docs").room("page").notify({ type: "draft", rev: 1 })
    await useRealtime("docs").room("page").notify({ type: "draft", rev: 2 })
    await settle()

    expect(ada.notices).toEqual([{ type: "draft", rev: 1 }, { type: "draft", rev: 2 }])
    expect(grace.notices).toEqual([{ type: "draft", rev: 1 }, { type: "draft", rev: 2 }])
    expect(elsewhere.notices).toEqual([])
    expect(ada.controls).toEqual(controls)
    expect(ada.closed).toBeUndefined()
    expect(paragraphs(ada.doc)).toEqual(["Start"])
    expect(definition.authorize.mock.calls.length).toBe(authorized)
    expect(load.mock.calls.length).toBe(loaded)
  })

  it("reach browsers on the other instances through the bus", async () => {
    const network = createMemoryBusNetwork()
    const memory = createMemoryAdapter({ page: { body: "Start" } })
    const reader = createTestServer(documentDefinition(memory).definition, { handler: { bus: () => network.bus() } })
    const page = await reader.connect("page")
    await settle()
    const controls = [...page.controls]

    await withIsolatedNotifiers(async () => {
      createTestServer(documentDefinition(memory).definition, { handler: { bus: () => network.bus() } })
      await useRealtime("docs").room("page").notify("changed")
    })
    await settle()

    expect(page.notices).toEqual(["changed"])
    expect(page.controls).toEqual(controls)
  })

  it("reach the room through the Durable Object", async () => {
    const durable = createDurableServer(documentDefinition().definition)
    const page = await durable.server.connect("page")
    await settle()
    const controls = [...page.controls]

    await durable.run(() => useRealtime("docs").room("page").notify({ type: "draft", rev: 3 }))

    expect(page.notices).toEqual([{ type: "draft", rev: 3 }])
    expect(page.controls).toEqual(controls)
  })
})
