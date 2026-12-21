import { once } from "node:events"
import { expect, it, vi } from "vitest"
import { WebSocket, WebSocketServer } from "ws"

import { connect } from "../src/index.ts"
import { openPair } from "./socket.ts"

it("sends events and answers concurrent requests over a real WebSocket", async () => {
  const { client, socket } = await openPair()
  const peer = connect(socket)
  expect(peer.status()).toBe("connected")
  const event = Promise.withResolvers<unknown>()
  peer.on("cursor", event.resolve)
  expect(client.send("cursor", { x: 2 })).toBe(true)
  expect(await event.promise).toEqual({ x: 2 })
  const slow = Promise.withResolvers<string>()
  peer.handle("slow", () => slow.promise)
  peer.handle("echo", value => value)
  const pending = client.request("slow", 1)
  expect(await client.request("echo", 2)).toBe(2)
  slow.resolve("done")
  expect(await pending).toBe("done")
})

it("unsubscribes events and handlers, including replaced handlers", async () => {
  const { client, socket } = await openPair()
  const peer = connect(socket)
  const listener = vi.fn()
  const off = client.on("ping", listener)
  const replaced = client.handle("echo", () => "old")
  const current = client.handle("echo", value => value)
  replaced()
  peer.send("ping", 1)
  await expect(peer.request("echo", 2)).resolves.toBe(2)
  off()
  current()
  peer.send("ping", 2)
  await expect(peer.request("echo", 3)).rejects.toThrow("Unknown method")
  expect(listener.mock.calls).toEqual([[1]])
  client.handle("fail", () => { throw new Error("private") })
  await expect(peer.request("fail", {})).rejects.toThrow("Request failed")
})

it("ignores invalid frames and rejects malformed error replies without coercing them", async () => {
  const { client, socket } = await openPair()
  const listener = vi.fn()
  client.on("ping", listener)
  const result = client.request("echo", 0)
  for (const frame of ["{", "null", "[0,1,1]", '[0,"ping"]', '[2,1,"ok",true]', '[2,1,false,{"toString":null}]']) {
    socket.send(frame)
  }
  await expect(result).rejects.toThrow("Request failed")
  expect(listener).not.toHaveBeenCalled()
})

it("rejects pending requests on timeout and teardown", async () => {
  const { client } = await openPair({ timeout: 30 })
  await expect(client.request("slow", 1)).rejects.toThrow("timed out")
  const pending = client.request("slow", 2)
  client.destroy()
  client.destroy()
  await expect(pending).rejects.toThrow("Disconnected")
  expect(client.send("ping", 1)).toBe(false)
  await expect(client.request("echo", 1)).rejects.toThrow("Disconnected")
})

it("closes a supplied ws socket during the handshake without leaking listeners", async ({ onTestFinished }) => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 })
  onTestFinished(() => { server.close() })
  await once(server, "listening")
  const address = server.address()
  if (typeof address === "string" || !address) throw new Error("Missing port")
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}`)
  const closed = new Promise<void>(resolve => socket.once("close", () => resolve()))
  const client = connect(socket)
  expect(client.status()).toBe("connecting")
  client.destroy()
  await closed
  expect(client.status()).toBe("disconnected")
  expect(socket.listenerCount("error")).toBe(0)
  expect(socket.listenerCount("close")).toBe(0)
})

it("reconnects without replaying requests or forwarding stale answers", async () => {
  const { client, socket, next } = await openPair({ reconnect: 5 })
  const slow = Promise.withResolvers<string>()
  const started = Promise.withResolvers<void>()
  client.handle("slow", () => {
    started.resolve()
    return slow.promise
  })
  const status = vi.fn()
  client.onStatus(status)
  socket.send('[1,1,"slow",null]')
  await started.promise
  const pending = client.request("echo", 2)
  const replacement = next()
  socket.terminate()
  await expect(pending).rejects.toThrow("Disconnected")
  const peer = connect(await replacement)
  await expect.poll(client.status).toBe("connected")
  expect(status.mock.calls.flat()).toEqual(["disconnected", "connecting", "connected"])
  const fresh = Promise.withResolvers<string>()
  client.handle("slow", () => fresh.promise)
  const result = peer.request("slow", 1)
  slow.resolve("old")
  fresh.resolve("new")
  await expect(result).resolves.toBe("new")
})
