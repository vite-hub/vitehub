import fc from "fast-check"
import { afterEach, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { connectRealtimeRoom } from "../src/client.ts"
import { FakeSocket } from "./client-socket.ts"

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("reports each interrupted join and retry even when the socket never opened (#6955)", async () => {
  vi.useFakeTimers()
  vi.stubGlobal("WebSocket", FakeSocket)
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }), async (attempts) => {
    FakeSocket.sockets = []
    const room = connectRealtimeRoom("docs", "page", { origin: "https://site.test" })
    const updates: string[] = []
    room.onUpdate(() => updates.push(room.status()))
    try {
      for (const opened of attempts) {
        const socket = FakeSocket.sockets.at(-1)!
        if (opened) {
          socket.open()
          expect(updates.at(-1)).toBe("connected")
        }
        updates.length = 0
        socket.onclose?.({ code: 1006, reason: "" })
        await Promise.resolve()
        expect(room.status()).toBe("disconnected")
        expect(updates.at(-1)).toBe("disconnected")
        vi.advanceTimersByTime(2_500)
        expect(updates.at(-1)).toBe("connecting")
      }
    }
    finally {
      room.destroy()
    }
    expect(room.status()).toBe("disconnected")
    const count = FakeSocket.sockets.length
    vi.advanceTimersByTime(3_000)
    expect(FakeSocket.sockets).toHaveLength(count)
  }), propertyRuns())
})
