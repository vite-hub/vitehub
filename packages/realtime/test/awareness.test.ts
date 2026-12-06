import { afterEach, describe, expect, it } from "vitest"
import * as encoding from "lib0/encoding"
import * as awarenessProtocol from "y-protocols/awareness"
import * as Y from "yjs"

import { applyRealtimeAwarenessUpdate, compactRealtimeAwareness, createRealtimeAwarenessOwners } from "../src/awareness.ts"

const rooms: awarenessProtocol.Awareness[] = []

function roomAwareness() {
  const room = new awarenessProtocol.Awareness(new Y.Doc())
  room.setLocalState(null)
  rooms.push(room)
  return room
}

function update(clients: number[], state: unknown = { cursor: 1 }, clock = 1): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, clients.length)
  for (const client of clients) {
    encoding.writeVarUint(encoder, client)
    encoding.writeVarUint(encoder, clock)
    encoding.writeVarString(encoder, JSON.stringify(state))
  }
  return encoding.toUint8Array(encoder)
}

function entriesUpdate(entries: Array<[number, number, string]>): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, entries.length)
  for (const [client, clock, state] of entries) {
    encoding.writeVarUint(encoder, client)
    encoding.writeVarUint(encoder, clock)
    encoding.writeVarString(encoder, state)
  }
  return encoding.toUint8Array(encoder)
}

afterEach(() => {
  for (const room of rooms.splice(0)) {
    room.destroy()
    room.doc.destroy()
  }
})

describe("realtime awareness ownership", () => {
  it("does not let a newer-clock echo rebind a remote user's identity", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const remote = {}
    const relay = {}
    const ada = { color: "#2563EB", id: "ada", name: "Ada" }
    const ben = { color: "#059669", id: "ben", name: "Ben" }
    owners.apply(room, remote, update([1], { user: ada, cursor: 1 }), undefined, true)
    expect(owners.apply(room, relay, update([1], { user: ada, cursor: 2 }, 2), ben)).toEqual([])
    expect(owners.apply(room, remote, update([1], { user: ada, cursor: 3 }, 3), undefined, true)).toEqual([1])
    expect(room.getStates().get(1)).toEqual({ user: ada, cursor: 3 })
    expect(owners.release(relay)).toEqual([])
  })

  it("checks the authenticated identity on an explicit local handoff", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const remote = {}
    const moved = {}
    const ada = { color: "#2563EB", id: "ada", name: "Ada" }
    const ben = { color: "#059669", id: "ben", name: "Ben" }
    owners.apply(room, remote, update([1], { user: ada, cursor: 1 }), undefined, true)
    expect(owners.claim(room, {}, 1, ben)).toBe(false)
    expect(owners.claim(room, moved, 1, ada)).toBe(true)
    owners.apply(room, moved, update([1], { user: ada, cursor: 1 }), ada)
    expect(owners.apply(room, remote, update([1], null, 1), undefined, true)).toEqual([])
    expect(owners.apply(room, {}, update([1], null, 1))).toEqual([])
    expect(room.getStates().get(1)).toEqual({ user: ada, cursor: 1 })
    expect(owners.apply(room, moved, update([1], { cursor: 2 }, 2), ada)).toEqual([1])
    expect(room.getStates().get(1)).toEqual({ user: ada, cursor: 2 })
    expect(owners.release(moved)).toEqual([1])
  })

  it("lets the socket that claimed a client at open take it back from a remote owner", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const remote = {}
    const live = {}
    expect(owners.claim(room, live, 1)).toBe(true)
    owners.claim(room, remote, 1, undefined, true)
    expect(owners.applyLocal(room, live, update([1], { cursor: 2 }, 2))).toEqual({ clients: [1], reclaimed: 1 })
    expect(owners.ownsLocally(1)).toBe(true)
    expect(owners.apply(room, remote, update([1], { cursor: 9 }, 9), undefined, true)).toEqual([])
    expect(room.getStates().get(1)).toEqual({ cursor: 2 })
    expect(owners.applyLocal(room, live, update([1], { cursor: 3 }, 3)).reclaimed).toBeUndefined()
  })

  it("does not let a socket that did not claim the client at open take it back", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const remote = {}
    const other = {}
    owners.apply(room, remote, update([1]), undefined, true)
    expect(owners.apply(room, other, update([1], { cursor: 2 }, 2))).toEqual([])
    expect(owners.ownsLocally(1)).toBe(false)
  })

  it("does not take a client back after the socket released it", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const remote = {}
    const live = {}
    owners.claim(room, live, 1)
    owners.release(live)
    owners.claim(room, remote, 1, undefined, true)
    expect(owners.apply(room, live, update([1], { cursor: 2 }, 2))).toEqual([])
  })

  it("does not take a client back from another local socket", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const first = {}
    const second = {}
    owners.claim(room, first, 1)
    owners.claim(room, second, 1)
    expect(owners.apply(room, first, update([1], { cursor: 2 }, 2))).toEqual([])
    expect(owners.apply(room, second, update([1], { cursor: 2 }, 2))).toEqual([1])
  })

  it("keeps a remote owner when the authenticated identity does not match", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const remote = {}
    const live = {}
    const ada = { color: "#2563EB", id: "ada", name: "Ada" }
    const ben = { color: "#059669", id: "ben", name: "Ben" }
    owners.claim(room, live, 1, ada)
    owners.claim(room, remote, 1, undefined, true)
    owners.apply(room, remote, update([1], { user: ben, cursor: 1 }), undefined, true)
    expect(owners.apply(room, live, update([1], { cursor: 2 }, 2), ada)).toEqual([])
    expect(room.getStates().get(1)).toEqual({ user: ben, cursor: 1 })
  })

  it("moves a client between remote owners on a newer clock, and drops a late older update from the old owner", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const old = {}
    const current = {}
    owners.apply(room, old, update([1], { cursor: 1 }, 1), undefined, true)
    expect(owners.apply(room, current, update([1], { cursor: 2 }, 2), undefined, true)).toEqual([1])
    expect(room.getStates().get(1)).toEqual({ cursor: 2 })
    expect(owners.apply(room, old, update([1], { cursor: 1 }, 1), undefined, true)).toEqual([])
    expect(owners.apply(room, old, update([1], { cursor: 2 }, 2), undefined, true)).toEqual([])
    expect(owners.apply(room, current, update([1], { cursor: 3 }, 3), undefined, true)).toEqual([1])
    expect(owners.release(old)).toEqual([])
    expect(room.getStates().get(1)).toEqual({ cursor: 3 })
  })

  it("lets a remote instance take a client after the old owner's late claim and removal", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const old = {}
    const current = {}
    owners.claim(room, current, 1, undefined, true)
    owners.apply(room, current, update([1], { cursor: 1 }, 1), undefined, true)
    owners.claim(room, old, 1, undefined, true)
    owners.apply(room, old, update([1], null, 2), undefined, true)
    owners.apply(room, current, update([1], { cursor: 3 }, 3), undefined, true)
    expect(room.getStates().get(1)).toEqual({ cursor: 3 })
  })

  it("does not let a remote update take a client from a remote owner on a null state", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const current = {}
    const old = {}
    owners.apply(room, current, update([1], { cursor: 1 }, 1), undefined, true)
    expect(owners.apply(room, old, update([1], null, 2), undefined, true)).toEqual([])
    expect(room.getStates().get(1)).toEqual({ cursor: 1 })
  })

  it("does not let a remote update take a client from a local owner", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const live = {}
    const remote = {}
    owners.claim(room, live, 1)
    owners.apply(room, live, update([1], { cursor: 1 }, 1))
    expect(owners.apply(room, remote, update([1], { cursor: 5 }, 5), undefined, true)).toEqual([])
    expect(owners.ownsLocally(1)).toBe(true)
    expect(room.getStates().get(1)).toEqual({ cursor: 1 })
  })

  it("does not claim an unowned client from a redundant null echo", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const remote = {}
    const relay = {}
    owners.apply(room, remote, update([1]), undefined, true)
    owners.apply(room, remote, update([1], null, 2), undefined, true)
    owners.releaseRemote([1])
    expect(owners.apply(room, relay, update([1], null, 2))).toEqual([])
    expect(owners.apply(room, remote, update([1], { cursor: 3 }, 3), undefined, true)).toEqual([1])
    expect(owners.release(relay)).toEqual([])
  })

  it.each([[1], [2, 1], [1, 2]])("rejects every truncated prefix of clients %j without changing ownership", (...clients) => {
    const frame = update(clients)
    for (let length = 0; length < frame.length; length++) {
      const owners = createRealtimeAwarenessOwners()
      const room = roomAwareness()
      const first = {}
      const second = {}
      owners.apply(room, first, update([1]))
      owners.apply(room, second, update([3]))
      const states = [...room.getStates()]

      expect(() => owners.apply(room, second, frame.slice(0, length))).toThrow()
      expect([...room.getStates()]).toEqual(states)
      expect(owners.release(second)).toEqual([3])
      expect(owners.release(first)).toEqual([1])
      expect(owners.apply(room, {}, update([2]))).toEqual([2])
    }
  })

  it("checks the input count before filtering foreign clients or decoding missing entries", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const first = {}
    const second = {}
    owners.apply(room, first, update([1]))
    const frame = update(Array.from({ length: 1025 }, () => 1))

    for (const input of [frame, frame.slice(0, 2)]) {
      expect(() => owners.apply(room, second, input)).toThrow(expect.objectContaining({ code: "REALTIME_TOO_MANY_AWARENESS_CLIENTS" }))
    }
    expect([...room.getStates()]).toEqual([[1, { cursor: 1 }]])
    expect(owners.release(second)).toEqual([])
    expect(owners.release(first)).toEqual([1])
  })

  it("preserves entry order, clocks and states while filtering foreign clients", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const first = {}
    const second = {}
    owners.apply(room, first, update([1]))
    const frame = entriesUpdate([[2, 2, '{"cursor":2}'], [1, 9, "null"], [3, 1, '{"cursor":3}'], [2, 3, '{"cursor":4}']])

    expect(owners.apply(room, second, frame)).toEqual([2, 3, 2])
    expect([...room.getStates()]).toEqual([[1, { cursor: 1 }], [2, { cursor: 4 }], [3, { cursor: 3 }]])
    expect(owners.apply(room, second, update([2], { cursor: 0 }, 2))).toEqual([2])
    expect(room.getStates().get(2)).toEqual({ cursor: 4 })
    expect(owners.release(second)).toEqual([2, 3])
    expect(owners.release(first)).toEqual([1])
  })

  it.each([undefined, { color: "#2563EB", id: "user", name: "Max" }])("rolls back a malformed later retained state with identity %j", (identity) => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const peer = {}
    owners.apply(room, peer, update([1]))
    const frame = entriesUpdate([[1, 2, '{"cursor":2}'], [2, 1, "{}"], [3, 1, "{"]])

    expect(() => owners.apply(room, peer, frame, identity)).toThrow(SyntaxError)
    expect([...room.getStates()]).toEqual([[1, { cursor: 1 }]])
    expect(owners.apply(room, {}, update([2, 3]))).toEqual([2, 3])
    expect(owners.release(peer)).toEqual([1])
  })

  it("validates later binary entries before parsing an earlier retained JSON state", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const peer = {}
    const frame = entriesUpdate([[1, 1, "{"], [2, 1, "{}"]]).slice(0, -1)

    expect(() => owners.apply(room, peer, frame)).toThrow("Unexpected end of array")
    expect(room.getStates().size).toBe(0)
    expect(owners.release(peer)).toEqual([])
    expect(owners.apply(room, {}, update([1, 2]))).toEqual([1, 2])
  })

  it("accepts empty frames and ignores the JSON content of foreign states", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const first = {}
    const second = {}
    owners.apply(room, first, update([1]))

    expect(owners.apply(room, second, update([]))).toEqual([])
    expect(owners.apply(room, second, entriesUpdate([[1, 2, "{"]]))).toEqual([])
    expect(owners.apply(room, second, entriesUpdate([[1, 2, "{"], [2, 1, "{}"]]))).toEqual([2])
    expect([...room.getStates()]).toEqual([[1, { cursor: 1 }], [2, {}]])
    expect(owners.release(second)).toEqual([2])
    expect(owners.release(first)).toEqual([1])
  })

  it("keeps a peer's accumulated clients and releases them together", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const peer = {}
    owners.apply(room, peer, update([1, 2]))
    owners.apply(room, peer, update([2, 3], { cursor: 2 }, 2))

    expect(owners.release(peer)).toEqual([1, 2, 3])
    expect(owners.release(peer)).toEqual([])
    expect(() => owners.apply(room, {}, update([1]))).not.toThrow()
  })

  it("drops another peer's clients from an update, as stock y-websocket clients echo them, and keeps its own", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const first = {}
    const second = {}
    owners.apply(room, first, update([1]))

    expect(owners.apply(room, second, update([2, 1]))).toEqual([2])
    expect(owners.apply(room, second, update([1]))).toEqual([])
    expect(owners.release(second)).toEqual([2])
    expect(owners.release(first)).toEqual([1])
  })

  it("rolls back failed new claims and preserves previous claims", () => {
    const owners = createRealtimeAwarenessOwners({ maxStateBytes: 512 })
    const room = roomAwareness()
    const peer = {}
    owners.apply(room, peer, update([1]))

    expect(() => owners.apply(room, peer, update([1, 2], { payload: "x".repeat(1024) }, 2))).toThrow("room quota")
    expect(room.getStates().has(2)).toBe(false)
    expect(owners.release(peer)).toEqual([1])
    expect(owners.apply(room, {}, update([2]))).toEqual([2])
  })

  it("binds identity before committing an update and frees malformed claims", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const peer = {}
    const identity = { color: "#2563EB", id: "user", name: "Max" }
    owners.apply(room, peer, update([1], { user: { id: "forged" }, cursor: 2 }), identity)
    expect(room.getStates().get(1)).toEqual({ user: identity, cursor: 2 })

    expect(() => owners.apply(room, peer, update([2], "invalid"), identity)).toThrow(expect.objectContaining({ code: "REALTIME_INVALID_AWARENESS" }))
    expect(owners.apply(room, {}, update([2]), identity)).toEqual([2])
    expect(owners.release(peer)).toEqual([1])
  })

  it("enforces the cumulative client quota before reserving another client", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const peer = {}
    owners.apply(room, peer, update(Array.from({ length: 1024 }, (_, index) => index)))

    expect(() => owners.apply(room, peer, update([1024]))).toThrow(expect.objectContaining({ code: "REALTIME_TOO_MANY_AWARENESS_CLIENTS" }))
    expect(owners.apply(room, {}, update([1024]))).toEqual([1024])
    expect(owners.release(peer)).toHaveLength(1024)
  })

  it.each([false, 0, "invalid", []])("rejects non-object identity state %j and releases its claim", (state) => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const peer = {}
    const identity = { color: "#2563EB", id: "user", name: "Max" }

    expect(() => owners.apply(room, peer, update([1], state), identity)).toThrow(expect.objectContaining({ code: "REALTIME_INVALID_AWARENESS" }))
    expect(room.getStates().size).toBe(0)
    expect(owners.release(peer)).toEqual([])
    expect(owners.apply(room, {}, update([1]), identity)).toEqual([1])
  })

  it("preserves null identity state used to remove awareness", () => {
    const owners = createRealtimeAwarenessOwners()
    const room = roomAwareness()
    const peer = {}
    const identity = { color: "#2563EB", id: "user", name: "Max" }
    owners.apply(room, peer, update([1]), identity)

    owners.apply(room, peer, update([1], null, 2), identity)
    expect(room.getStates().has(1)).toBe(false)
    expect(owners.release(peer)).toEqual([1])
  })
})

describe("awareness quota", () => {
  function fullSize(room: awarenessProtocol.Awareness): number {
    const clients = [...room.getStates().keys()]
    return clients.length ? awarenessProtocol.encodeAwarenessUpdate(room, clients).byteLength : 0
  }

  it("accepts and rejects the same updates as a full re-encode of the room", () => {
    const failingSend = ({ removed }: { removed: number[] }, origin: unknown) => {
      if (removed.length && origin === "timeout") throw new Error("send failed")
    }
    let room = roomAwareness()
    let twin = roomAwareness()
    room.on("update", failingSend)
    const limit = 400
    let seed = 7
    const next = (bound: number) => Math.floor((seed = (seed * 1103515245 + 12345) % 2147483648) / 65536) % bound
    const clocks = new Map<number, number>()
    let rejected = 0
    let timedOut = 0
    for (let step = 0; step < 600; step++) {
      const present = [...room.getStates().keys()]
      if (present.length && next(6) === 0) {
        const gone = present.filter(() => next(3) === 0)
        if (gone.length) {
          expect(() => awarenessProtocol.removeAwarenessStates(room, gone, "timeout")).toThrow("send failed")
          awarenessProtocol.removeAwarenessStates(twin, gone, "timeout")
          timedOut += gone.length
          if (next(2) === 0) for (const client of gone) clocks.set(client, (clocks.get(client) ?? 0) + 1)
        }
      }
      if (step % 150 === 149) {
        room = compactRealtimeAwareness(room)
        twin = compactRealtimeAwareness(twin)
        rooms.push(room, twin)
        room.on("update", failingSend)
      }
      const clients = Array.from(new Set(Array.from({ length: 1 + next(3) }, () => 1 + next(40))))
      const remove = next(5) === 0
      const stale = next(7) === 0
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, clients.length)
      for (const client of clients) {
        const clock = stale ? Math.max(0, (clocks.get(client) ?? 0) - 1) : (clocks.get(client) ?? 0) + 1
        if (!stale) clocks.set(client, clock)
        encoding.writeVarUint(encoder, client)
        encoding.writeVarUint(encoder, clock)
        encoding.writeVarString(encoder, JSON.stringify(remove ? null : { note: "n".repeat(next(30)) }))
      }
      const input = encoding.toUint8Array(encoder)
      const candidate = roomAwareness()
      if (twin.getStates().size) awarenessProtocol.applyAwarenessUpdate(candidate, awarenessProtocol.encodeAwarenessUpdate(twin, [...twin.getStates().keys()]), "twin")
      awarenessProtocol.applyAwarenessUpdate(candidate, input, "twin")
      const expected = fullSize(candidate) <= limit
      let accepted = true
      try {
        applyRealtimeAwarenessUpdate(room, input, "peer", limit)
      }
      catch {
        accepted = false
        rejected++
      }
      expect(accepted).toBe(expected)
      if (expected) awarenessProtocol.applyAwarenessUpdate(twin, input, "twin")
      expect(Object.fromEntries(room.getStates())).toEqual(Object.fromEntries(twin.getStates()))
    }
    expect(rejected).toBeGreaterThan(10)
    expect(rejected).toBeLessThan(590)
    expect(timedOut).toBeGreaterThan(10)
  })
})
