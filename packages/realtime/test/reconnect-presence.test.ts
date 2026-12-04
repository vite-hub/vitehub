import * as encoding from "lib0/encoding"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { RealtimePresenceDefinition } from "../src/types.ts"
import { connectRealtimeRoom } from "../src/client.ts"
import { messageAwareness } from "../src/protocol.ts"
import { createClientAwareness, createTestServer, settle } from "./harness.ts"
import type { TestClient } from "./harness.ts"

class FakeSocket {
  static readonly OPEN = 1
  static readonly sockets: FakeSocket[] = []
  readonly OPEN = 1
  binaryType = ""
  readyState = 0
  onclose: ((event: { code: number, reason: string }) => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null
  onopen: (() => void) | null = null
  constructor() { FakeSocket.sockets.push(this) }
  close() { this.readyState = 3 }
  send() {}
  open() {
    this.readyState = 1
    this.onopen?.()
  }

  receiveServerAwareness(client: TestClient, handler = this.onmessage) {
    for (const update of client.awareness) {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, messageAwareness)
      encoding.writeVarUint8Array(encoder, update)
      const bytes = encoding.toUint8Array(encoder)
      handler?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer })
    }
  }

  dropConnection() { this.onclose?.({ code: 1006, reason: "" }) }
}

const definition = { authorize: () => true, document: false } satisfies RealtimePresenceDefinition

beforeEach(() => {
  FakeSocket.sockets.length = 0
  vi.useFakeTimers()
  vi.stubGlobal("window", { location: { protocol: "https:", host: "site.test" } })
  vi.stubGlobal("WebSocket", FakeSocket)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("presence after a reconnect", () => {
  it("shows the people already in the room as soon as the socket opens again", async () => {
    const server = createTestServer(definition)
    const other = await server.connect("page", { clientId: true })
    createClientAwareness(other).set({ n: 1 })
    const room = connectRealtimeRoom("docs", "page")
    try {
      const first = await server.connect("page", { clientId: true })
      FakeSocket.sockets[0]!.open()
      FakeSocket.sockets[0]!.receiveServerAwareness(first)
      expect(room.awareness.getStates().get(other.doc.clientID)).toEqual({ n: 1 })
      const clock = room.awareness.meta.get(room.clientId)!.clock

      FakeSocket.sockets[0]!.dropConnection()
      expect(room.awareness.getStates().has(other.doc.clientID)).toBe(false)
      expect(room.awareness.meta.get(room.clientId)!.clock).toBeGreaterThanOrEqual(clock)
      expect(room.awareness.getStates().has(room.clientId)).toBe(true)

      await vi.advanceTimersByTimeAsync(1000)
      const again = await server.connect("page", { clientId: true })
      await settle()
      FakeSocket.sockets[1]!.open()
      FakeSocket.sockets[1]!.receiveServerAwareness(again)

      expect(room.awareness.getStates().get(other.doc.clientID)).toEqual({ n: 1 })
    }
    finally {
      room.destroy()
    }
  })

  it("ignores an update from the closed socket and takes the new state after the reconnect", async () => {
    const server = createTestServer(definition)
    const other = await server.connect("page", { clientId: true })
    const otherAwareness = createClientAwareness(other)
    otherAwareness.set({ n: 1 })
    const room = connectRealtimeRoom("docs", "page")
    try {
      const first = await server.connect("page", { clientId: true })
      const socket = FakeSocket.sockets[0]!
      socket.open()
      socket.receiveServerAwareness(first)
      const late = socket.onmessage
      expect(late).toBeTypeOf("function")

      socket.dropConnection()
      socket.receiveServerAwareness(first, late)
      expect(room.awareness.getStates().has(other.doc.clientID)).toBe(false)

      otherAwareness.set({ n: 2 })
      await vi.advanceTimersByTimeAsync(1000)
      const again = await server.connect("page", { clientId: true })
      await settle()
      FakeSocket.sockets[1]!.open()
      FakeSocket.sockets[1]!.receiveServerAwareness(again)

      expect(room.awareness.getStates().get(other.doc.clientID)).toEqual({ n: 2 })
    }
    finally {
      room.destroy()
    }
  })
})
