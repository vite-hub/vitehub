import { expect, it, vi } from "vitest"

import { connect } from "../src/index.ts"
import { createPresence, createPresenceRoom } from "../src/presence.ts"
import { openPair } from "./socket.ts"

it("discovers peers on join, respects leave and restores local presence after reconnect", async () => {
  const { client, socket, next } = await openPair({ reconnect: 5 })
  const alice = createPresence<{ cursor: number }>(client, "alice")
  alice.set({ cursor: 1 })
  const server = connect(socket)
  const bob = createPresence(server, "bob")
  bob.set({ cursor: 2 })
  await expect.poll(() => bob.states().get("alice")).toEqual({ cursor: 1 })
  await expect.poll(() => alice.states().get("bob")).toEqual({ cursor: 2 })
  bob.set(null)
  await expect.poll(() => alice.states().has("bob")).toBe(false)
  bob.set({ cursor: 3 })
  await expect.poll(() => alice.states().get("bob")).toEqual({ cursor: 3 })
  const replacement = next()
  server.destroy()
  const carol = createPresence(connect(await replacement), "carol")
  await expect.poll(() => carol.states().get("alice")).toEqual({ cursor: 1 })
  expect(alice.states().has("bob")).toBe(false)
  alice.destroy()
  alice.set({ cursor: 4 })
  await expect.poll(() => carol.states().has("alice")).toBe(false)
  expect(alice.states().size).toBe(0)
})

it("refreshes heartbeats without emitting changes, ignores stale states and expires silent peers", ({ onTestFinished }) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const send = vi.fn((_topic: string, _message: unknown) => true)
  let deliver: (message: unknown) => void = () => {}
  const channel = {
    send,
    on(_topic: string, receive: (message: unknown) => void) {
      deliver = receive
      return vi.fn()
    },
    status: () => "connected" as const,
    onStatus: () => vi.fn(),
  }
  const local = createPresence(channel, "a", { timeout: 300, topic: "cursors" })
  const update = vi.fn()
  const off = local.onChange(update)
  local.set(42)
  const state = send.mock.calls.at(-1)?.[1]
  const sequence = Array.isArray(state) && state[1]
  expect(Number.isSafeInteger(sequence)).toBe(true)
  deliver(["b", 2, "visible"])
  vi.advanceTimersByTime(200)
  expect(send).toHaveBeenLastCalledWith("cursors", ["a", sequence, 42])
  deliver(["b", 2, "visible"])
  deliver(["a", 2, "forged"])
  deliver(["b", 1, "stale"])
  deliver(["b", "3", "invalid"])
  vi.advanceTimersByTime(200)
  expect(update).toHaveBeenCalledTimes(2)
  expect([...local.states()]).toEqual([["a", 42], ["b", "visible"]])
  vi.advanceTimersByTime(100)
  expect(local.states().has("b")).toBe(false)
  expect(update).toHaveBeenCalledTimes(3)
  off()
  deliver(["c", 1, 2])
  deliver(["c", 2, null])
  deliver(["c", 1, 2])
  expect(local.states().has("c")).toBe(false)
  expect(update).toHaveBeenCalledTimes(3)
  local.destroy()
  local.destroy()
  expect(send).toHaveBeenLastCalledWith("cursors", ["a", expect.any(Number), null])
  const leave = send.mock.calls.at(-1)?.[1]
  expect(Array.isArray(leave) && leave[1]).toBeGreaterThan(sequence)
  expect(vi.getTimerCount()).toBe(0)
})

it("shows a peer that rejoins on the same or a new channel and ignores frames from its previous lifetime", ({ onTestFinished }) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  let deliver: (message: unknown) => void = () => {}
  const channel = (send: (topic: string, message: unknown) => boolean, on = (_topic: string, _receive: (message: unknown) => void) => () => {}) => ({
    send,
    on,
    status: () => "connected" as const,
    onStatus: () => () => {},
  })
  const alice = createPresence<string>(channel(() => true, (_topic, receive) => {
    deliver = receive
    return () => {}
  }), "alice", { timeout: 300 })
  const frames: unknown[] = []
  const shared = channel((_topic, message) => {
    frames.push(message)
    deliver(message)
    return true
  })

  const first = createPresence<string>(shared, "bob", { timeout: 300 })
  first.set("first")
  first.destroy()
  expect(alice.states().has("bob")).toBe(false)
  const delayed = frames.slice()

  const second = createPresence<string>(shared, "bob", { timeout: 300 })
  second.set("second")
  expect(alice.states().get("bob")).toBe("second")
  vi.advanceTimersByTime(900)
  expect(alice.states().get("bob")).toBe("second")
  for (const frame of delayed) deliver(frame)
  expect(alice.states().get("bob")).toBe("second")

  second.destroy()
  expect(alice.states().has("bob")).toBe(false)
  const reloaded = createPresence<string>({ ...shared }, "bob", { timeout: 300 })
  reloaded.set("reloaded")
  expect(alice.states().get("bob")).toBe("reloaded")
  for (const frame of delayed) deliver(frame)
  vi.advanceTimersByTime(900)
  expect(alice.states().get("bob")).toBe("reloaded")
  reloaded.destroy()
  alice.destroy()
})

it("uses independent tab IDs and keeps past snapshots intact", async () => {
  const { client, socket } = await openPair()
  const a = createPresence<string>(client)
  const b = createPresence<string>(connect(socket))
  expect(a.actor).not.toBe(b.actor)
  const before = a.states()
  const changes: ReadonlyMap<string, string>[] = []
  a.onChange(states => changes.push(states))
  a.set("local")
  b.set("remote")
  await expect.poll(() => a.states().get(b.actor)).toBe("remote")
  expect(before.size).toBe(0)
  expect([...changes[0]]).toEqual([[a.actor, "local"]])
  expect(changes[1]).toBe(a.states())
  a.destroy()
  expect(a.states().size).toBe(0)
  expect(changes[1].size).toBe(2)
  b.destroy()
})

it("relays joins, changes and leaves through a room and blocks forged leaves", async () => {
  const room = createPresenceRoom()
  const a = await openPair()
  const b = await openPair()
  const first = connect(a.socket)
  const second = connect(b.socket)
  room.bind(first)
  const alice = createPresence(a.client, "alice")
  alice.set(1)
  first.handle("ready", () => true)
  await a.client.request("ready", null)
  const bob = createPresence(b.client, "bob")
  bob.set(2)
  second.handle("ready", () => true)
  await b.client.request("ready", null)
  const detach = room.bind(second)
  await expect.poll(() => bob.states().get("alice")).toBe(1)
  await expect.poll(() => alice.states().get("bob")).toBe(2)
  const c = await openPair()
  room.bind(connect(c.socket))
  const observer = createPresence(c.client, "observer")
  await expect.poll(() => observer.states().get("bob")).toBe(2)
  a.client.send("presence", ["bob", Number.MAX_SAFE_INTEGER, null])
  alice.set(3)
  await expect.poll(() => observer.states().get("alice")).toBe(3)
  expect(observer.states().get("bob")).toBe(2)
  alice.set(null)
  await expect.poll(() => bob.states().has("alice")).toBe(false)
  alice.set(4)
  await expect.poll(() => bob.states().get("alice")).toBe(4)
  detach()
  await expect.poll(() => alice.states().has("bob")).toBe(false)
  room.bind(second)
  await expect.poll(() => alice.states().get("bob")).toBe(2)
  b.client.destroy()
  await expect.poll(() => alice.states().has("bob")).toBe(false)
  alice.destroy()
  bob.destroy()
  observer.destroy()
})
