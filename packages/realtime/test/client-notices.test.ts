import { createServer } from "node:http"

import { afterEach, describe, expect, it, vi } from "vitest"

import { connectRealtimeNotices } from "../src/client/notices.ts"
import { encodeRealtimeRequestFrame, encodeWorkspaceChange, realtimeKeepalivePing, realtimeKeepalivePong } from "../src/protocol.ts"

class FakeNoticeSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 3
  static sockets: FakeNoticeSocket[] = []
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSED = 3
  readyState = 0
  binaryType = "blob"
  sent: Array<string | Uint8Array> = []
  closed = false
  deferClose = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null

  constructor(readonly url: string) {
    FakeNoticeSocket.sockets.push(this)
  }

  send(data: string | Uint8Array): void {
    this.sent.push(data)
  }

  open(): void {
    this.readyState = this.OPEN
    this.onopen?.()
  }

  receive(data: unknown): void {
    this.onmessage?.({ data })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.readyState = 2
    if (this.deferClose) return
    this.finishClose()
  }

  finishClose(): void {
    this.readyState = this.CLOSED
    this.onclose?.()
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  FakeNoticeSocket.sockets = []
})

describe("connectRealtimeNotices", () => {
  it("connects to the realtime room route and delivers JSON notice frames", async () => {
    vi.stubGlobal("window", { location: { protocol: "https:", host: "site.example" } })
    vi.stubGlobal("WebSocket", FakeNoticeSocket)

    const statuses: string[] = []
    const received: unknown[] = []
    const room = connectRealtimeNotices("hosted-comments", "projects/p 1", {
      baseURL: "/console/",
      origin: "https://app.example",
      params: { token: "tok-1", notices: "0" },
    })
    room.onStatus(status => statuses.push(status))
    room.onNotice(body => received.push(body))

    try {
      const socket = FakeNoticeSocket.sockets[0]!
      expect(socket.url).toBe("wss://app.example/console/_vitehub/realtime/hosted-comments/projects/p%201?token=tok-1&notices=1")
      expect(socket.binaryType).toBe("arraybuffer")
      expect(room.status()).toBe("connecting")

      socket.open()
      expect(room.status()).toBe("connected")
      expect(statuses).toEqual(["connected"])

      socket.receive(new Uint8Array([0, 0, 1, 0]).buffer)
      socket.receive(encodeWorkspaceChange({ operation: "update", path: "docs/a.md" }).slice().buffer)
      socket.receive(encodeRealtimeRequestFrame({ kind: "request", id: "r1", body: { ok: true } }).slice().buffer)
      socket.receive(realtimeKeepalivePong)
      expect(received).toEqual([])

      const largeNotice = { type: "comments", subject: { kind: "page", id: "/guide" }, detail: "x".repeat(200) }
      socket.receive(encodeRealtimeRequestFrame({ kind: "notice", body: largeNotice }).slice().buffer)
      expect(received).toEqual([largeNotice])

      const blobNotice = { type: "ended", emoji: "ok" }
      const blobFrame = encodeRealtimeRequestFrame({ kind: "notice", body: blobNotice })
      socket.receive(new Blob([blobFrame.slice()]))
      await vi.waitFor(() => expect(received).toEqual([largeNotice, blobNotice]))
    }
    finally {
      room.destroy()
    }
  })

  it("sends handshake headers from Node, where there is no window", async () => {
    const handshakes: Array<{ url?: string, authorization?: string }> = []
    const server = createServer()
    server.on("upgrade", (request, socket) => {
      handshakes.push({ url: request.url, authorization: request.headers.authorization })
      socket.destroy()
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    const port = typeof address === "object" && address ? address.port : 0
    const room = connectRealtimeNotices("agent", "owner-1", {
      origin: `http://127.0.0.1:${port}`,
      params: { id: "machine-1" },
      headers: { authorization: "Bearer token-1" },
    })
    try {
      await vi.waitFor(() => expect(handshakes.length).toBeGreaterThan(0))
      expect(handshakes[0]).toEqual({ url: "/_vitehub/realtime/agent/owner-1?id=machine-1&notices=1", authorization: "Bearer token-1" })
    }
    finally {
      room.destroy()
      server.close()
    }
  })

  it("sends keepalive pings, reconnects after silence, and stops cleanly on destroy", () => {
    vi.useFakeTimers()
    vi.stubGlobal("window", { location: { protocol: "http:", host: "localhost:3000" } })
    vi.stubGlobal("WebSocket", FakeNoticeSocket)

    const room = connectRealtimeNotices("hosted-comments", "p-1")
    try {
      const first = FakeNoticeSocket.sockets[0]!
      first.deferClose = true
      expect(first.url).toBe("ws://localhost:3000/_vitehub/realtime/hosted-comments/p-1?notices=1")
      first.open()

      vi.advanceTimersByTime(15_000)
      expect(first.sent).toEqual([realtimeKeepalivePing])
      first.receive(realtimeKeepalivePong)

      vi.advanceTimersByTime(15_000)
      expect(first.sent).toEqual([realtimeKeepalivePing, realtimeKeepalivePing])
      expect(first.closed).toBe(false)

      vi.advanceTimersByTime(30_000)
      expect(first.closed).toBe(true)
      expect(room.status()).toBe("disconnected")

      vi.advanceTimersByTime(100)
      expect(FakeNoticeSocket.sockets).toHaveLength(2)
      const second = FakeNoticeSocket.sockets[1]!
      second.open()
      first.finishClose()
      expect(room.status()).toBe("connected")

      room.destroy()
      expect(second.closed).toBe(true)
      expect(room.status()).toBe("disconnected")

      vi.advanceTimersByTime(10_000)
      expect(FakeNoticeSocket.sockets).toHaveLength(2)
    }
    finally {
      room.destroy()
    }
  })
})
