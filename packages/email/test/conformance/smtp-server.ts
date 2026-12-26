import { createServer } from "node:net"

import type { AddressInfo, Socket } from "node:net"

export interface FakeSmtpServer {
  readonly accepted: () => number
  readonly close: () => Promise<void>
  readonly connections: () => number
  readonly dropConnections: () => void
  readonly dropReplyNext: () => void
  readonly failNext: () => void
  readonly port: number
}

export async function startFakeSmtpServer(): Promise<FakeSmtpServer> {
  let accepted = 0
  let connections = 0
  let failing = false
  let dropping = false
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    connections++
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    let data = false
    let buffer = ""
    socket.write("220 fake ESMTP\r\n")
    socket.on("data", (chunk) => {
      buffer += chunk.toString()
      for (let end = buffer.indexOf("\r\n"); end !== -1; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        if (data) {
          if (line === ".") {
            data = false
            accepted++
            if (dropping) {
              dropping = false
              socket.destroy()
              continue
            }
            socket.write("250 2.0.0 queued\r\n")
          }
          continue
        }
        const command = line.slice(0, 4).toUpperCase()
        if (command === "EHLO" || command === "HELO") socket.write("250 fake\r\n")
        else if (command === "MAIL" && failing) {
          failing = false
          socket.write("451 4.7.0 Try again later\r\n")
        }
        else if (command === "MAIL" || command === "RCPT") socket.write("250 ok\r\n")
        else if (command === "DATA") {
          data = true
          socket.write("354 go ahead\r\n")
        }
        else if (command === "QUIT") socket.end("221 bye\r\n")
        else socket.write("250 ok\r\n")
      }
    })
    socket.on("error", () => {})
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  return {
    accepted: () => accepted,
    close: () => {
      for (const socket of sockets) socket.destroy()
      sockets.clear()
      return new Promise<void>(resolve => server.close(() => resolve()))
    },
    connections: () => connections,
    dropConnections: () => {
      for (const socket of sockets) socket.destroy()
      sockets.clear()
    },
    dropReplyNext: () => { dropping = true },
    failNext: () => { failing = true },
    port: (server.address() as AddressInfo).port,
  }
}
