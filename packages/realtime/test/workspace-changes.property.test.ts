import fc from "fast-check"
import { afterEach, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { connectRealtimeRoom } from "../src/client.ts"
import { messageWorkspaceChange } from "../src/protocol.ts"

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("keeps queued and live changes within 100 messages per second (#6954)", () => {
  vi.useFakeTimers()
  const burst = fc.integer({ min: 1, max: 120 })
  fc.assert(fc.property(burst, burst, fc.integer({ min: 0, max: 1_200 }), (queued, live, delay) => {
    const sent: number[] = []
    const open: Array<() => void> = []
    vi.stubGlobal("WebSocket", class {
      readonly OPEN = 1
      readyState = 1
      onopen?: () => void
      constructor() { open.push(() => this.onopen?.()) }
      send(bytes: Uint8Array) {
        if (bytes[0] === messageWorkspaceChange) sent.push(Date.now())
      }
      close() {}
    })
    const room = connectRealtimeRoom("docs", "page", { changes: true, origin: "https://site.test" })
    try {
      const notify = () => room.notify({ operation: "update", path: "page.md" })
      for (let i = 0; i < queued; i++) notify()
      for (const connect of open) connect()
      vi.advanceTimersByTime(delay)
      for (let i = 0; i < live; i++) notify()
      vi.advanceTimersByTime(3_000)
      expect(sent).toHaveLength(queued + live)
      for (let i = 100; i < sent.length; i++) expect(sent[i]! - sent[i - 100]!).toBeGreaterThanOrEqual(1_000)
    }
    finally {
      room.destroy()
    }
  }), propertyRuns())
}, 30_000)
