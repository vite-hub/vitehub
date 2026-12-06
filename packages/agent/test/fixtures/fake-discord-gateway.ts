import { createHash } from "node:crypto"
import { createServer } from "node:http"

import type { AddressInfo, Socket } from "node:net"

/** A Gateway payload as the fake Gateway reads and writes it. */
export interface GatewayPayload {
  op: number
  d?: unknown
  s?: number | null
  t?: string | null
}

/** One client connection to the fake Gateway. */
export interface FakeGatewayConnection {
  /** The payloads that the client sent, in order. */
  received: GatewayPayload[]
  /** The close code that the client sent, when it closed the connection. */
  closeCode?: number
  send: (payload: GatewayPayload) => void
  /** Ends the TCP connection with no close frame, as a network failure does. */
  drop: () => void
  /** Sends a close frame with `code`. */
  close: (code: number) => void
}

export interface FakeGateway {
  url: string
  connections: FakeGatewayConnection[]
  /** Resolves with the first payload that matches, from any connection. */
  next: (match: (payload: GatewayPayload, connection: FakeGatewayConnection) => boolean) => Promise<GatewayPayload>
  stop: () => Promise<void>
}

export interface FakeGatewayOptions {
  heartbeatInterval?: number
  sessionId?: string
  botUserId?: string
  /** The host in `resume_gateway_url`. Default: `127.0.0.1`. */
  resumeHost?: string
}

function frame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length
  const header = length < 126
    ? Buffer.from([0x80 | opcode, length])
    : Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xFF])
  return Buffer.concat([header, payload])
}

/**
 * A Discord Gateway on a local WebSocket server. It sends Hello, answers Identify with READY, Resume with RESUMED, and
 * each heartbeat with an ACK. Tests send dispatches and drop connections through `connections`.
 */
export async function startFakeGateway(options: FakeGatewayOptions = {}): Promise<FakeGateway> {
  const connections: FakeGatewayConnection[] = []
  const sockets = new Set<Socket>()
  const waiters: Array<{ match: (payload: GatewayPayload, connection: FakeGatewayConnection) => boolean, resolve: (payload: GatewayPayload) => void }> = []
  const server = createServer((_request, response) => response.writeHead(426).end())
  let url = ""

  server.on("upgrade", (request, socket: Socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => socket.destroy())
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    let seq = 0
    const connection: FakeGatewayConnection = {
      received: [],
      send(payload) {
        if (socket.writable) socket.write(frame(1, Buffer.from(JSON.stringify(payload))))
      },
      drop() {
        socket.destroy()
      },
      close(code) {
        const body = Buffer.alloc(2)
        body.writeUInt16BE(code)
        if (socket.writable) socket.end(frame(8, body))
      },
    }
    connections.push(connection)

    function receive(payload: GatewayPayload) {
      connection.received.push(payload)
      if (payload.op === 1) connection.send({ op: 11 })
      if (payload.op === 2) {
        connection.send({ op: 0, s: ++seq, t: "READY", d: { session_id: options.sessionId ?? "session-1", resume_gateway_url: url.replace("127.0.0.1", options.resumeHost ?? "127.0.0.1"), user: { id: options.botUserId ?? "bot-1", username: "bot" } } })
      }
      if (payload.op === 6) {
        const d = payload.d as { seq?: number }
        seq = d.seq ?? 0
        connection.send({ op: 0, s: ++seq, t: "RESUMED", d: null })
      }
      for (const waiter of waiters.slice()) {
        if (!waiter.match(payload, connection)) continue
        waiters.splice(waiters.indexOf(waiter), 1)
        waiter.resolve(payload)
      }
    }

    let buffer = Buffer.alloc(0)
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= 2) {
        const opcode = buffer[0]! & 0x0F
        let length = buffer[1]! & 0x7F
        let offset = 2
        if (length === 126) {
          if (buffer.length < 4) return
          length = buffer.readUInt16BE(2)
          offset = 4
        }
        else if (length === 127) {
          if (buffer.length < 10) return
          length = Number(buffer.readBigUInt64BE(2))
          offset = 10
        }
        if (buffer.length < offset + 4 + length) return
        const mask = buffer.subarray(offset, offset + 4)
        const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length).map((byte, index) => byte ^ mask[index % 4]!))
        buffer = buffer.subarray(offset + 4 + length)
        if (opcode === 1) receive(JSON.parse(payload.toString("utf8")) as GatewayPayload)
        if (opcode === 8) {
          connection.closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005
          if (socket.writable) socket.end(frame(8, payload.subarray(0, 2)))
        }
        if (opcode === 9 && socket.writable) socket.write(frame(10, payload))
      }
    })
    connection.send({ op: 10, d: { heartbeat_interval: options.heartbeatInterval ?? 45_000 } })
  })

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/`
  return {
    url,
    connections,
    next(match) {
      for (const connection of connections) {
        const found = connection.received.find(payload => match(payload, connection))
        if (found) return Promise.resolve(found)
      }
      return new Promise(resolve => waiters.push({ match, resolve }))
    },
    async stop() {
      for (const socket of sockets) socket.destroy()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

/** A `MESSAGE_CREATE` dispatch in a guild channel. */
export function messageCreate(seq: number, message: { id: string, content: string, authorId?: string, mentions?: string[], guildId?: string | null }): GatewayPayload {
  return {
    op: 0,
    s: seq,
    t: "MESSAGE_CREATE",
    d: {
      id: message.id,
      channel_id: "channel-1",
      ...message.guildId === null ? {} : { guild_id: message.guildId ?? "guild-1" },
      author: { id: message.authorId ?? "user-1", username: "ada", global_name: "Ada" },
      content: message.content,
      mentions: (message.mentions ?? []).map(id => ({ id })),
    },
  }
}
