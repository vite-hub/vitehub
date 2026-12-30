import { expect, it, onTestFinished, vi } from "vitest"

import { stubBrowser } from "./support/browser.ts"

vi.useFakeTimers()
const { connectRealtimeRoom } = await import("../src/client.ts")

it("keeps idle sockets open past y-websocket's 30 second silence limit while the server answers pings", async () => {
  const sockets: Array<{ closed: boolean, pings: number }> = []
  stubBrowser({ protocol: "https:", host: "site.test" }, class {
    OPEN = 1
    readyState = 0
    onmessage: ((event: { data: unknown }) => void) | null = null
    onopen: (() => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    state = { closed: false, pings: 0 }
    constructor() {
      sockets.push(this.state)
      setTimeout(() => {
        this.readyState = 1
        this.onopen?.()
      })
    }

    close() { this.state.closed = true }
    send(data: unknown) {
      if (data !== "ping") return
      this.state.pings++
      setTimeout(() => this.onmessage?.({ data: "pong" }))
    }
  })
  const room = connectRealtimeRoom("latest", "drop", { changes: true })
  onTestFinished(() => {
    room.destroy()
    vi.useRealTimers()
  })
  await vi.advanceTimersByTimeAsync(65_000)
  expect(sockets).toEqual([{ closed: false, pings: 4 }, { closed: false, pings: 4 }])
  expect(room.status()).toBe("connected")
})
