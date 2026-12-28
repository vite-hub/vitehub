import { once } from "node:events"
import { expect, onTestFinished } from "vitest"
import { WebSocketServer, type WebSocket } from "ws"

import { connect, type SyncOptions } from "../src/index.ts"

export async function openPair(options?: SyncOptions) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 })
  onTestFinished(() => {
    for (const socket of server.clients) socket.terminate()
    server.close()
  })
  await once(server, "listening")
  const address = server.address()
  if (typeof address === "string" || !address) throw new Error("Missing port")
  const next = () => new Promise<WebSocket>(resolve => server.once("connection", resolve))
  const arrived = next()
  const client = connect(`ws://127.0.0.1:${address.port}`, options)
  onTestFinished(() => client.destroy())
  const socket = await arrived
  await expect.poll(client.status).toBe("connected")
  return { client, socket, next }
}
