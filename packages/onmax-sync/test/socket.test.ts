import { expect, it, vi } from "vitest"

import { connect } from "../src/index.ts"
import { createSocket } from "../src/socket.ts"

it("routes callback-based messages and ends pending requests when the host closes", async () => {
  const peer = { send: vi.fn(), close: vi.fn() }
  const socket = createSocket(peer)
  const connection = connect(socket)
  const event = vi.fn()
  connection.on("cursor", event)
  socket.receive('[0,"cursor",1]')
  const response = connection.request("hello", null)
  const [, id] = JSON.parse(peer.send.mock.calls[0][0])
  socket.receive(JSON.stringify([2, id, true, "world"]))
  await expect(response).resolves.toBe("world")
  const pending = connection.request("later", null)
  socket.closed(1001)
  await expect(pending).rejects.toThrow("Disconnected")
  socket.receive('[0,"cursor",2]')
  expect(event.mock.calls).toEqual([[1]])
  expect(connection.status()).toBe("disconnected")
  expect(peer.close).not.toHaveBeenCalled()
})

it("closes a callback peer once on teardown", () => {
  const peer = { send: vi.fn(), close: vi.fn() }
  const socket = createSocket(peer)
  connect(socket).destroy()
  socket.close()
  expect(socket.readyState).toBe(3)
  expect(peer.close).toHaveBeenCalledTimes(1)
})
