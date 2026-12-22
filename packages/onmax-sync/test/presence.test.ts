import { expect, it, vi } from "vitest"

import { connect } from "../src/index.ts"
import { createPresence } from "../src/presence.ts"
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
  const send = vi.fn(() => true)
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
  deliver(["b", 2, "visible"])
  vi.advanceTimersByTime(200)
  expect(send).toHaveBeenLastCalledWith("cursors", ["a", 1, 42])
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
  expect(send).toHaveBeenLastCalledWith("cursors", ["a", 2, null])
  expect(vi.getTimerCount()).toBe(0)
})

it("shows a peer that rejoins on the same channel and ignores frames from its previous lifetime", ({ onTestFinished }) => {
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
  alice.destroy()
})
